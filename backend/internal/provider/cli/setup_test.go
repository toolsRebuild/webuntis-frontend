package cli

import (
	"context"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
)

type fakeInput struct {
	res   Result
	err   error
	args  []string
	stdin []byte
}

func (f *fakeInput) RunInput(_ context.Context, _ string, args []string, stdin []byte) (Result, error) {
	f.args, f.stdin = args, stdin
	return f.res, f.err
}

func TestSchoolsRunsTheListSearch(t *testing.T) {
	f := &fakeInput{res: Result{Stdout: []byte(`[
  {"name": "Muster Schule", "address": "Beispielstadt", "server": "z", "school": "Muster Schule", "url": "https://z.webuntis.com/WebUntis/?school=Muster%20Schule"}
]`)}}
	got, err := NewSetup(Config{Binary: "/x/untis"}, f).Schools(context.Background(), "  Muster Schule ")
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.args, []string{"init", "--search", "Muster Schule", "--list"}) || f.stdin != nil {
		t.Errorf("args = %q, stdin = %q", f.args, f.stdin)
	}
	if len(got) != 1 || got[0].Name != "Muster Schule" || got[0].URL != "https://z.webuntis.com/WebUntis/?school=Muster%20Schule" {
		t.Errorf("schools = %+v", got)
	}

	f.res = Result{Stdout: []byte("[]\n")}
	if got, err := NewSetup(Config{}, f).Schools(context.Background(), "nothing"); err != nil || got == nil || len(got) != 0 {
		t.Errorf("no match: %v, %v", got, err)
	}
	if _, err := NewSetup(Config{}, f).Schools(context.Background(), " "); provider.KindOf(err) != provider.KindBadRequest {
		t.Errorf("empty query: %v", err)
	}
}

func TestSetupTellsACancelledCallFromASlowOne(t *testing.T) {
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	slow, cancel := context.WithTimeout(context.Background(), 0)
	defer cancel()
	for want, ctx := range map[string]context.Context{"was cancelled": cancelled, "did not answer in time": slow} {
		_, err := NewSetup(Config{Binary: "untis"}, &fakeInput{err: ctx.Err()}).Schools(ctx, "Muster Schule")
		if provider.KindOf(err) != provider.KindCancelled || !strings.Contains(err.Error(), want) {
			t.Errorf("got %v, want %q", err, want)
		}
	}
}

func TestSchoolsErrors(t *testing.T) {
	cases := []struct {
		res  Result
		kind provider.Kind
		msg  string
	}{
		{Result{ExitCode: 2, Stdout: []byte("untis init: too many schools match 'H'; be more specific\n")}, provider.KindBadRequest, "too many schools match 'H'; be more specific"},
		{Result{ExitCode: 4, Stdout: []byte("untis init: couldn't reach WebUntis: 503. Nothing was saved.\n")}, provider.KindUnreachable, "couldn't reach WebUntis: 503. Nothing was saved."},
		{Result{ExitCode: 2, Stderr: []byte("usage: untis init [-h]\nuntis init: error: unrecognized arguments: --list\n")}, provider.KindConfig, "1.2.0"},
		{Result{Stdout: []byte("not json")}, provider.KindInternal, "unexpected output"},
	}
	for _, c := range cases {
		_, err := NewSetup(Config{}, &fakeInput{res: c.res}).Schools(context.Background(), "H")
		if provider.KindOf(err) != c.kind || !strings.Contains(err.Error(), c.msg) {
			t.Errorf("%q: %v (%s)", c.res.Stdout, err, provider.KindOf(err))
		}
	}
	_, err := NewSetup(Config{}, &fakeInput{err: &fs.PathError{Op: "fork/exec", Path: "untis", Err: fs.ErrNotExist}}).Schools(context.Background(), "H")
	if provider.KindOf(err) != provider.KindConfig {
		t.Errorf("missing binary: %v", err)
	}
}

func TestLoginPassesThePasswordOnStdin(t *testing.T) {
	f := &fakeInput{res: Result{Stdout: []byte("→ server: z   school: muster\nTesting login…\n✓ logged in (Erika Beispiel, student)\nSaved to /h/.config/untis/ (config.json, .env with mode 600). Try: untis -s --today\n")}}
	who, err := NewSetup(Config{}, f).Login(context.Background(), Account{URL: " https://z.webuntis.com/WebUntis/?school=muster ", Username: " erika ", Password: "s3 cret"})
	if err != nil || who != "Erika Beispiel, student" {
		t.Fatalf("who = %q, err = %v", who, err)
	}
	want := []string{"init", "--url", "https://z.webuntis.com/WebUntis/?school=muster", "--username", "erika", "--force"}
	if !slices.Equal(f.args, want) || string(f.stdin) != "s3 cret\n" {
		t.Errorf("args = %q, stdin = %q", f.args, f.stdin)
	}
	for _, a := range f.args {
		if strings.Contains(a, "s3 cret") {
			t.Error("the password is in the arguments")
		}
	}
}

func TestLoginUsesTheCustomFolder(t *testing.T) {
	dir := filepath.Join("home", "u", "school")
	f := &fakeInput{}
	if _, err := NewSetup(Config{ConfigPath: filepath.Join(dir, "config.json"), EnvPath: filepath.Join(dir, ".env")}, f).
		Login(context.Background(), Account{URL: "u", Username: "a", Password: "b"}); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(f.args[len(f.args)-2:], []string{"--dir", dir}) {
		t.Errorf("args = %q", f.args)
	}
	for _, cfg := range []Config{
		{ConfigPath: "/a/my.json"},
		{EnvPath: "/a/secrets"},
		{ConfigPath: "/a/config.json", EnvPath: "/b/.env"},
	} {
		f := &fakeInput{}
		_, err := NewSetup(cfg, f).Login(context.Background(), Account{URL: "u", Username: "a", Password: "b"})
		if provider.KindOf(err) != provider.KindConfig || f.args != nil {
			t.Errorf("%+v: %v, ran %q", cfg, err, f.args)
		}
	}
}

func TestLoginErrors(t *testing.T) {
	for _, a := range []Account{{Username: "a", Password: "b"}, {URL: "u", Password: "b"}, {URL: "u", Username: "a"}, {URL: "u", Username: "a", Password: "b\nc"}} {
		f := &fakeInput{}
		if _, err := NewSetup(Config{}, f).Login(context.Background(), a); provider.KindOf(err) != provider.KindBadRequest || f.args != nil {
			t.Errorf("%+v: %v", a, err)
		}
	}
	f := &fakeInput{res: Result{ExitCode: 3, Stdout: []byte("→ server: x   school: s\nTesting login…\nuntis init: login failed: WebUntis rejected the username or password. Nothing was saved.\n")}}
	_, err := NewSetup(Config{}, f).Login(context.Background(), Account{URL: "u", Username: "a", Password: "b"})
	if provider.KindOf(err) != provider.KindLogin || !strings.HasPrefix(err.Error(), "login failed: WebUntis rejected") {
		t.Errorf("rejected: %v", err)
	}
}
