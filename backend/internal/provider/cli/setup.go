package cli

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
)

// School is one result of `untis init --search NAME --list`.
type School struct {
	Name    string `json:"name"`
	Address string `json:"address"`
	Server  string `json:"server"`
	School  string `json:"school"`
	// URL is the school's login page, what Login takes.
	URL string `json:"url"`
}

// Account is what the login dialog sends.
type Account struct {
	// URL is any WebUntis page of the school: School.URL or one the user pasted.
	URL      string `json:"url"`
	Username string `json:"username"`
	Password string `json:"password"`
}

// Setup sets untis up through `untis init`, for the GUI's login: the GUI
// never writes untis's config or credentials itself, and the password
// only passes through untis init's standard input (in-process for the
// built-in untis).
type Setup struct {
	binary  string
	dir     string
	dirErr  error
	timeout time.Duration
	run     InputRunner
}

// NewSetup uses the binary and paths of cfg. A nil runner uses the
// built-in untis for an empty Binary and runs the program otherwise.
func NewSetup(cfg Config, run InputRunner) *Setup {
	if run == nil {
		run = runnerFor(cfg.Binary)
	}
	binary := cfg.Binary
	if binary != "" {
		binary = Resolve(binary)
	}
	s := &Setup{binary: binary, run: run, timeout: cfg.Timeout}
	if s.timeout <= 0 {
		s.timeout = 2 * time.Minute
	}
	s.dir, s.dirErr = initDir(cfg.ConfigPath, cfg.EnvPath)
	return s
}

// initDir is the --dir for `untis init`: where config.json and .env go.
// Empty keeps the CLI default. untis init writes both into one folder
// under their default names, so custom paths must follow that.
func initDir(configPath, envPath string) (string, error) {
	if configPath == "" && envPath == "" {
		return "", nil
	}
	bad := &provider.Error{Kind: provider.KindConfig, Msg: "the login writes config.json and .env into one folder; " +
		"the custom config and credentials paths in the settings do not fit that. Clear them, or run untis init in a terminal"}
	if (configPath != "" && filepath.Base(configPath) != "config.json") || (envPath != "" && filepath.Base(envPath) != ".env") {
		return "", bad
	}
	if configPath != "" && envPath != "" && filepath.Dir(configPath) != filepath.Dir(envPath) {
		return "", bad
	}
	if configPath != "" {
		return filepath.Dir(configPath), nil
	}
	return filepath.Dir(envPath), nil
}

// Schools runs `untis init --search QUERY --list`.
func (s *Setup) Schools(ctx context.Context, query string) ([]School, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, provider.Errorf(provider.KindBadRequest, "type the name or town of your school")
	}
	res, err := s.exec(ctx, []string{"init", "--search", query, "--list"}, nil)
	if err != nil {
		return nil, err
	}
	schools := []School{}
	if err := json.Unmarshal(res.Stdout, &schools); err != nil {
		return nil, &provider.Error{Kind: provider.KindInternal, Msg: "unexpected output of untis init --list", Err: err}
	}
	return schools, nil
}

// Login runs `untis init --url URL --username NAME --force` with the
// password on stdin. The CLI tests the login before it saves anything;
// the result is the "Name, role" it reports.
func (s *Setup) Login(ctx context.Context, a Account) (string, error) {
	a.URL, a.Username = strings.TrimSpace(a.URL), strings.TrimSpace(a.Username)
	switch {
	case a.URL == "":
		return "", provider.Errorf(provider.KindBadRequest, "choose your school first")
	case a.Username == "" || a.Password == "":
		return "", provider.Errorf(provider.KindBadRequest, "username and password are required")
	case strings.ContainsAny(a.Password, "\r\n"):
		return "", provider.Errorf(provider.KindBadRequest, "the password must not contain line breaks")
	}
	if s.dirErr != nil {
		return "", s.dirErr
	}
	args := []string{"init", "--url", a.URL, "--username", a.Username, "--force"}
	if s.dir != "" {
		args = append(args, "--dir", s.dir)
	}
	res, err := s.exec(ctx, args, []byte(a.Password+"\n"))
	if err != nil {
		return "", err
	}
	return loggedInAs(res.Stdout), nil
}

// loggedInAs extracts "Name, role" from "✓ logged in (Name, role)".
func loggedInAs(out []byte) string {
	for _, l := range strings.Split(string(out), "\n") {
		l = strings.TrimSpace(l)
		if rest, ok := strings.CutPrefix(l, "✓ logged in ("); ok {
			return strings.TrimSuffix(rest, ")")
		}
	}
	return ""
}

func (s *Setup) exec(ctx context.Context, args []string, stdin []byte) (Result, error) {
	if s.binary == "" {
		done, err := waitForBuiltin(ctx)
		if err != nil {
			return Result{}, err
		}
		defer done()
	}
	ctx, cancel := context.WithTimeout(ctx, s.timeout)
	defer cancel()
	res, err := s.run.RunInput(ctx, s.binary, args, stdin)
	if err != nil {
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist) {
			return res, &provider.Error{Kind: provider.KindConfig, Msg: "untis CLI not found (" + s.binary + ")", Err: err}
		}
		if errors.Is(ctx.Err(), context.Canceled) {
			return res, &provider.Error{Kind: provider.KindCancelled, Msg: "the call of untis init was cancelled", Err: err}
		}
		if ctx.Err() != nil {
			return res, &provider.Error{Kind: provider.KindCancelled, Msg: "untis init did not answer in time", Err: err}
		}
		return res, &provider.Error{Kind: provider.KindInternal, Msg: "could not run untis init", Err: err}
	}
	if res.ExitCode == 0 {
		return res, nil
	}
	// untis init prints its own errors on stdout, argparse on stderr.
	msg := initMessage(res.Stdout)
	if msg == "" {
		msg = initMessage(res.Stderr)
	}
	kind := provider.KindInternal
	switch res.ExitCode {
	case exitConfig: // 2: bad URL, ambiguous school, unknown option
		kind = provider.KindBadRequest
		if strings.Contains(msg, "unrecognized arguments: --list") {
			kind = provider.KindConfig
			msg = "this untis CLI cannot list schools (it needs version 1.2.0 or newer); paste a WebUntis URL of your school instead"
		}
	case exitLogin:
		kind = provider.KindLogin
	case exitUnreachable:
		kind = provider.KindUnreachable
	case exitInterrupted:
		kind = provider.KindCancelled
	}
	if msg == "" {
		msg = "untis init failed"
	}
	return res, &provider.Error{Kind: kind, Msg: msg}
}

// initMessage is the last non-empty line without the "untis init: " prefix.
func initMessage(b []byte) string {
	l := lastLine(b)
	l = strings.TrimPrefix(l, "untis init: ")
	return strings.TrimPrefix(l, "error: ")
}
