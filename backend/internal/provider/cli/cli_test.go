package cli

import (
	"context"
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
)

// fakeRunner records calls and answers with a canned result.
type fakeRunner struct {
	res   Result
	err   error
	name  string
	calls [][]string
}

func (f *fakeRunner) Run(_ context.Context, name string, args []string) (Result, error) {
	f.name = name
	f.calls = append(f.calls, args)
	return f.res, f.err
}

var window = provider.Query{
	From: time.Date(2026, 10, 5, 0, 0, 0, 0, time.Local),
	To:   time.Date(2026, 10, 9, 0, 0, 0, 0, time.Local),
}

func TestSnapshotArgs(t *testing.T) {
	cases := []struct {
		name string
		cfg  Config
		q    provider.Query
		want string
	}{
		{"plain", Config{}, window, "--json - --from 2026-10-05 --to 2026-10-09"},
		{"all options", Config{ConfigPath: "c.json", EnvPath: ".env", Transport: "http", MaxAge: "10m", ExtraArgs: []string{"--long"}},
			window, "--config c.json --env .env --transport http --json - --from 2026-10-05 --to 2026-10-09 --max-age 10m --long"},
		{"fresh skips max-age", Config{MaxAge: "10m"}, provider.Query{From: window.From, To: window.To, Fresh: true},
			"--json - --from 2026-10-05 --to 2026-10-09"},
		{"offline wins", Config{MaxAge: "10m", Offline: true}, window,
			"--json - --from 2026-10-05 --to 2026-10-09 --offline"},
	}
	for _, c := range cases {
		got := strings.Join(New(c.cfg, &fakeRunner{}).SnapshotArgs(c.q), " ")
		if got != c.want {
			t.Errorf("%s:\n got %s\nwant %s", c.name, got, c.want)
		}
	}
}

func TestSnapshotParsesOutput(t *testing.T) {
	data, err := os.ReadFile("../../untisjson/testdata/rest_v1.json")
	if err != nil {
		t.Fatal(err)
	}
	r := &fakeRunner{res: Result{Stdout: data}}
	s, err := New(Config{Binary: "/opt/untis"}, r).Snapshot(context.Background(), window)
	if err != nil {
		t.Fatal(err)
	}
	if r.name != "/opt/untis" {
		t.Errorf("binary = %q", r.name)
	}
	if s.Meta.Provider != "cli" || len(s.Lessons) != 4 {
		t.Errorf("snapshot = %+v", s.Meta)
	}
}

func TestExitCodes(t *testing.T) {
	cases := map[int]provider.Kind{
		2: provider.KindConfig, 3: provider.KindLogin, 4: provider.KindUnreachable,
		5: provider.KindNoSchool, 6: provider.KindNotFound, 130: provider.KindCancelled, 1: provider.KindInternal,
	}
	for code, want := range cases {
		r := &fakeRunner{res: Result{ExitCode: code, Stderr: []byte("some log\nuntis: login failed: bad password\n")}}
		_, err := New(Config{}, r).Snapshot(context.Background(), window)
		if provider.KindOf(err) != want {
			t.Errorf("exit %d: kind = %v, want %v", code, provider.KindOf(err), want)
		}
		if err.Error() != "login failed: bad password" {
			t.Errorf("exit %d: message = %q", code, err.Error())
		}
	}
}

func TestMissingBinaryIsAConfigError(t *testing.T) {
	r := &fakeRunner{err: &fs.PathError{Op: "fork/exec", Path: "/nope", Err: fs.ErrNotExist}}
	_, err := New(Config{Binary: "/nope"}, r).Snapshot(context.Background(), window)
	if provider.KindOf(err) != provider.KindConfig || !strings.Contains(err.Error(), "built-in untis") {
		t.Errorf("err = %v (%v)", err, provider.KindOf(err))
	}
}

func TestBadJSON(t *testing.T) {
	r := &fakeRunner{res: Result{Stdout: []byte("not json")}}
	_, err := New(Config{}, r).Snapshot(context.Background(), window)
	if provider.KindOf(err) != provider.KindInternal {
		t.Errorf("err = %v", err)
	}
}

func TestWho(t *testing.T) {
	r := &fakeRunner{res: Result{Stdout: []byte("TCH1   teacher   Sample Teacher\nR101   room      Classroom, building T\nnoise\n")}}
	got, err := New(Config{}, r).Who(context.Background(), "TCH1")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Kind != "teacher" || got[1].Name != "Classroom, building T" {
		t.Errorf("lookups = %+v", got)
	}
}

func TestWhoArgs(t *testing.T) {
	cases := []struct {
		name string
		cfg  Config
		code string
		want []string
	}{
		{"plain", Config{}, "TCH1", []string{"--who=TCH1"}},
		{"extra arguments", Config{ExtraArgs: []string{"--only", "MATH ENG"}}, "TCH1", []string{"--who=TCH1", "--only", "MATH ENG"}},
		{"all options", Config{ConfigPath: "c.json", EnvPath: ".env", Transport: "http", MaxAge: "10m", Offline: true, ExtraArgs: []string{"--no-headless"}},
			"TCH1", []string{"--config", "c.json", "--env", ".env", "--transport", "http", "--who=TCH1", "--offline", "--no-headless"}},
		{"max age", Config{MaxAge: "10m"}, "TCH1", []string{"--who=TCH1"}},
		{"code like an option", Config{}, "-x", []string{"--who=-x"}},
	}
	for _, c := range cases {
		r := &fakeRunner{}
		if _, err := New(c.cfg, r).Who(context.Background(), c.code); err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := r.calls[0]; !slices.Equal(got, c.want) {
			t.Errorf("%s:\n got %q\nwant %q", c.name, got, c.want)
		}
	}
}

func TestVersionArgs(t *testing.T) {
	r := &fakeRunner{}
	if _, err := New(Config{ExtraArgs: []string{"--only", "MATH"}}, r).Version(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got, want := r.calls[0], []string{"--version"}; !slices.Equal(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// slowRunner answers after a while, unless the time is up.
type slowRunner struct{ takes time.Duration }

func (r slowRunner) RunInput(ctx context.Context, name string, args []string, _ []byte) (Result, error) {
	return r.Run(ctx, name, args)
}

func (r slowRunner) Run(ctx context.Context, _ string, _ []string) (Result, error) {
	select {
	case <-time.After(r.takes):
		return Result{Stdout: []byte("[]")}, nil
	case <-ctx.Done():
		return Result{}, ctx.Err()
	}
}

// The built-in untis does one call after the other. Waiting for the one before
// must not use up the time of the next.
func TestWaitingForTheBuiltinDoesNotCountAsTimeout(t *testing.T) {
	cfg := Config{Timeout: 400 * time.Millisecond}
	errs := make(chan error, 4)
	for range cap(errs) - 1 { // a changed setting makes a new provider
		go func() {
			_, err := New(cfg, slowRunner{250 * time.Millisecond}).Version(context.Background())
			errs <- err
		}()
	}
	go func() {
		_, err := NewSetup(cfg, slowRunner{250 * time.Millisecond}).Schools(context.Background(), "Muster Schule")
		errs <- err
	}()
	for range cap(errs) {
		if err := <-errs; err != nil {
			t.Errorf("got %v, want every call to have its own time", err)
		}
	}

	builtinTurn <- struct{}{}
	defer func() { <-builtinTurn }()
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	late, cancel := context.WithTimeout(context.Background(), 0)
	defer cancel()
	for want, ctx := range map[string]context.Context{"was cancelled": cancelled, "still running": late} {
		_, err := New(cfg, slowRunner{}).Version(ctx)
		if provider.KindOf(err) != provider.KindCancelled || !strings.Contains(err.Error(), want) {
			t.Errorf("got %v for a call that waits, want %q", err, want)
		}
	}
}

func TestExecRunnerExitCode(t *testing.T) {
	res, err := ExecRunner{}.Run(context.Background(), "sh", []string{"-c", "echo out; echo err >&2; exit 3"})
	if err != nil {
		t.Skip("no sh available:", err)
	}
	if res.ExitCode != 3 || strings.TrimSpace(string(res.Stdout)) != "out" || strings.TrimSpace(string(res.Stderr)) != "err" {
		t.Errorf("res = %+v", res)
	}
}
