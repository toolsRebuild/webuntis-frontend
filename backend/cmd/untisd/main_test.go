package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/settings"
)

func TestLoopbackOnly(t *testing.T) {
	for addr, ok := range map[string]bool{
		"127.0.0.1:0": true, "localhost:8080": true, "[::1]:0": true,
		"0.0.0.0:0": false, ":8080": false, "192.168.1.5:80": false, "nonsense": false,
	} {
		if err := loopbackOnly(addr); (err == nil) != ok {
			t.Errorf("loopbackOnly(%q) = %v, want ok=%v", addr, err, ok)
		}
	}
}

func TestNewProviderFollowsSettings(t *testing.T) {
	b := settings.DefaultBackend()
	if p := newProvider(b); p.Name() != "sample" {
		t.Errorf("default provider = %s", p.Name())
	}
	b.Provider = "cli"
	if p := newProvider(b); p.Name() != "cli" {
		t.Errorf("cli provider = %s", p.Name())
	}
}

func TestRandomToken(t *testing.T) {
	a, b := randomToken(), randomToken()
	if len(a) != 48 || a == b {
		t.Errorf("tokens %q %q", a, b)
	}
}

// TestProcess builds untisd, starts it like the desktop shell does and
// talks to it over HTTP. It uses a scratch settings file and sample data.
func TestProcess(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	cmd := exec.Command(bin, "-watch-stdin", "-settings", filepath.Join(dir, "settings.json"))
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}

	var hello struct {
		Port  int    `json:"port"`
		Token string `json:"token"`
	}
	line, err := bufio.NewReader(stdout).ReadString('\n')
	if err != nil || json.Unmarshal([]byte(line), &hello) != nil || hello.Port == 0 || hello.Token == "" {
		t.Fatalf("handshake %q: %v", line, err)
	}

	req, _ := http.NewRequest("GET", fmt.Sprintf("http://127.0.0.1:%d/api/overview", hello.Port), nil)
	req.Header.Set("Authorization", "Bearer "+hello.Token)
	res, err := http.DefaultClient.Do(req)
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("overview: %v %v", res, err)
	}
	res.Body.Close()

	events, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/api/events?token=%s", hello.Port, hello.Token))
	if err != nil || events.StatusCode != 200 {
		t.Fatalf("events: %v %v", events, err)
	}
	defer events.Body.Close()
	spare, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", hello.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer spare.Close()
	time.Sleep(50 * time.Millisecond) // until it is accepted

	// Closing stdin (the shell going away) must stop the process. It must not
	// wait for the event stream or an unused connection, as browsers open them.
	// The shell would wait for it in turn.
	stdin.Close()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("untisd ended with %v", err)
		}
	case <-time.After(5 * time.Second):
		cmd.Process.Kill()
		t.Fatal("untisd did not exit after stdin closed")
	}
}

// TestBrokenSettingsFile starts untisd with broken files: the app's own one
// must not stop it, one named with -settings must stay where it is.
func TestBrokenSettingsFile(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	for _, env := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(env, dir)
	}
	own, err := settings.DefaultPath()
	if err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "config.toml")
	if err := os.MkdirAll(filepath.Dir(own), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{own, other} {
		if err := os.WriteFile(path, []byte("x = 1\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	// A start that fails for another reason must not move the file: the next
	// one would use the defaults and have nothing to report.
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	if out, err := exec.Command(bin, "-watch-stdin", "-addr", taken.Addr().String()).CombinedOutput(); err == nil {
		t.Errorf("started on an address that is taken\n%s", out)
	}
	if _, err := os.Stat(own); err != nil {
		t.Errorf("moved without a start: %v", err)
	}

	// Without a stdin, -watch-stdin ends untisd as soon as it has started.
	if out, err := exec.Command(bin, "-watch-stdin").CombinedOutput(); err != nil {
		t.Errorf("own file: %v, want a normal start\n%s", err, out)
	}
	if kept, _ := filepath.Glob(own + ".broken-*"); len(kept) != 1 {
		t.Errorf("kept files = %v, want one", kept)
	}
	if out, err := exec.Command(bin, "-watch-stdin", "-settings", other).CombinedOutput(); err == nil || !strings.Contains(string(out), other) {
		t.Errorf("-settings: %v, want an error that names %s\n%s", err, other, out)
	}
	if _, err := os.Stat(other); err != nil {
		t.Errorf("the file named with -settings is gone: %v", err)
	}
}

func TestBrowserCommand(t *testing.T) {
	for goos, want := range map[string]string{"windows": "rundll32", "darwin": "open", "linux": "xdg-open", "freebsd": "xdg-open", "openbsd": "xdg-open"} {
		if name, args := browserCommand(goos, "http://x/"); name != want || args[len(args)-1] != "http://x/" {
			t.Errorf("%s: %s %v", goos, name, args)
		}
	}
}

// TestWebEdition starts untisd -web, reads the link it prints and talks to
// it like the browser does, and like another user of the machine would.
func TestWebEdition(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	cmd := exec.Command(bin, "-web", "-no-browser", "-watch-stdin", "-settings", filepath.Join(dir, "settings.json"))
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { stdin.Close(); _ = cmd.Wait() }()

	var hello struct {
		Port  int    `json:"port"`
		Token string `json:"token"`
	}
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	if err := json.Unmarshal([]byte(line), &hello); err != nil {
		t.Fatalf("handshake %q: %v", line, err)
	}
	base := fmt.Sprintf("http://127.0.0.1:%d", hello.Port)

	link, printed := base+"/#token="+hello.Token, ""
	for lines := bufio.NewScanner(stderr); printed == "" && lines.Scan(); {
		if strings.Contains(lines.Text(), "web interface at") {
			printed = lines.Text()
		}
	}
	if !strings.HasSuffix(printed, " "+link) {
		t.Errorf("got %q, want it to end in %s", printed, link)
	}
	go func() { _, _ = io.Copy(io.Discard, stderr) }() // ends with the process

	res, err := http.Get(base + "/")
	if err != nil || res.StatusCode != 200 {
		t.Fatalf("page: %v %v", res, err)
	}
	page, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if strings.Contains(string(page), hello.Token) {
		t.Errorf("anybody on this machine can read the token from the page: %s", page)
	}
	// Without the token nobody can read the data or choose a program to run.
	patch := `{"backend":{"provider":"cli","cli":{"binary":"/bin/false"}}}`
	req, _ := http.NewRequest("PATCH", base+"/api/settings", strings.NewReader(patch))
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusUnauthorized {
		t.Errorf("settings without a token: %v %v", res, err)
	}

	req, _ = http.NewRequest("GET", base+"/api/status", nil)
	req.Header.Set("Authorization", "Bearer "+hello.Token)
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != 200 {
		t.Errorf("api: %v %v", res, err)
	}

	req, _ = http.NewRequest("GET", base+"/", nil)
	req.Host = "evil.example"
	if res, err := http.DefaultClient.Do(req); err != nil || res.StatusCode != http.StatusMisdirectedRequest {
		t.Errorf("rebinding host accepted: %v %v", res, err)
	}
}

// TestSecondStart: two untisd with the same settings would undo each other's
// changes. A second web edition leads to the page of the first instead.
func TestSecondStart(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin, conf := filepath.Join(dir, "untisd"), filepath.Join(dir, "settings.json")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	// start returns what the first one prints with its handshake
	start := func(args ...string) (link string, stop func()) {
		t.Helper()
		cmd := exec.Command(bin, append(args, "-watch-stdin", "-settings", conf)...)
		stdin, _ := cmd.StdinPipe()
		stdout, _ := cmd.StdoutPipe()
		stderr, _ := cmd.StderrPipe()
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		if line, _ := bufio.NewReader(stdout).ReadString('\n'); !strings.HasPrefix(line, "{") {
			t.Fatalf("no handshake: %q", line)
		}
		if slices.Contains(args, "-web") {
			for lines := bufio.NewScanner(stderr); link == "" && lines.Scan(); {
				_, link, _ = strings.Cut(lines.Text(), "web interface at ")
			}
		}
		go func() { _, _ = io.Copy(io.Discard, stderr) }()
		return link, func() { stdin.Close(); _ = cmd.Wait() }
	}
	second := func(args ...string) (string, error) {
		out, err := exec.Command(bin, append(args, "-no-browser", "-settings", conf)...).CombinedOutput()
		return string(out), err
	}

	link, stop := start("-web", "-no-browser")
	if out, err := second("-web"); err != nil || out != "untisd: already running, web interface at "+link+"\n" {
		t.Errorf("web edition twice: got %v %q, want the link %s", err, out, link)
	}
	if out, err := second(); err == nil || !strings.Contains(out, "untisd: another untis app is using "+conf) {
		t.Errorf("desktop app beside the web edition: got %v %q, want an error", err, out)
	}
	stop()

	_, stop = start() // the desktop app has no page for a browser
	if out, err := second("-web"); err == nil || !strings.Contains(out, "untisd: another untis app is using "+conf) {
		t.Errorf("web edition beside the desktop app: got %v %q, want an error", err, out)
	}
	stop()
	_, stop = start("-web", "-no-browser") // free again
	stop()
}

// TestDevHasNoFixedToken: -dev listens on a known port, so a known token
// would let every user of the machine in.
func TestDevHasNoFixedToken(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	cmd := exec.Command(bin, "-dev", "-watch-stdin", "-settings", filepath.Join(dir, "settings.json"))
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	log := make(chan string, 1)
	go func() { b, _ := io.ReadAll(stderr); log <- string(b) }()
	var hello struct {
		Token string `json:"token"`
	}
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	stdin.Close()
	out := <-log
	_ = cmd.Wait()
	if strings.Contains(out, "address already in use") || strings.Contains(out, "Only one usage") {
		t.Skip("another untisd -dev is running")
	}
	if err := json.Unmarshal([]byte(line), &hello); err != nil || len(hello.Token) != 48 {
		t.Fatalf("got handshake %q, want a random token (%v)", line, err)
	}
	if !strings.Contains(out, devPage+"#token="+hello.Token) {
		t.Errorf("got %s, want the link to the page", out)
	}
}
