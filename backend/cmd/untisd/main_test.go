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
	// An answer on a later connection proves that this one is accepted.
	later := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}}
	health, err := later.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", hello.Port))
	if err != nil {
		t.Fatal(err)
	}
	health.Body.Close()

	// A request that is still running, which stopping must not cut off.
	save, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", hello.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer save.Close()
	fmt.Fprintf(save, "PATCH /api/settings HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer %s\r\nContent-Type: application/json\r\nExpect: 100-continue\r\nContent-Length: 7\r\n\r\n", hello.Token)
	answer := bufio.NewReader(save)
	if line, err := answer.ReadString('\n'); err != nil || !strings.HasPrefix(line, "HTTP/1.1 100") {
		t.Fatalf("got %q, %v, want to be asked for the body", line, err)
	}

	// Closing stdin (the shell going away) must stop the process. It must not
	// wait for the event stream or an unused connection, as browsers open them.
	// The shell would wait for it in turn.
	stdin.Close()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) { // until it is stopping
		if time.Now().After(deadline) {
			cmd.Process.Kill()
			t.Fatal("untisd still accepts connections after stdin closed")
		}
		c, err := net.DialTimeout("tcp", spare.RemoteAddr().String(), 200*time.Millisecond) // Windows would try for 2 seconds
		if err != nil {
			break
		}
		c.Close()
	}
	fmt.Fprint(save, `{"a":1}`)
	_, _ = answer.ReadString('\n') // the end of the 100
	if line, err := answer.ReadString('\n'); err != nil || !strings.HasPrefix(line, "HTTP/1.1 200") {
		t.Errorf("a save during the stop: got %q, %v, want 200", line, err)
	}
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

// TestWebEditionLinkReachesTheListener: -addr accepts every loopback address,
// and the printed link has to lead to the one untisd listens on.
func TestWebEditionLinkReachesTheListener(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	for _, addr := range []string{"127.0.0.1:0", "127.0.0.2:0", "[::1]:0", "localhost:0"} {
		t.Run(addr, func(t *testing.T) {
			ln, err := net.Listen("tcp", addr)
			if err != nil {
				t.Skip("not available on this machine:", err)
			}
			ln.Close()
			cmd := exec.Command(bin, "-web", "-no-browser", "-watch-stdin", "-addr", addr, "-settings", filepath.Join(dir, "settings.json"))
			stdin, _ := cmd.StdinPipe()
			stderr, _ := cmd.StderrPipe()
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			defer func() { stdin.Close(); _ = cmd.Wait() }()

			defer time.AfterFunc(10*time.Second, func() { stdin.Close() }).Stop() // ends untisd, and with it the loop
			link, out := "", ""
			for lines := bufio.NewScanner(stderr); link == "" && lines.Scan(); {
				out += lines.Text() + "\n"
				_, link, _ = strings.Cut(lines.Text(), "web interface at ")
			}
			if link == "" {
				t.Fatalf("untisd printed no link:\n%s", out)
			}
			go func() { _, _ = io.Copy(io.Discard, stderr) }() // ends with the process
			res, err := http.Get(link)
			if err != nil {
				t.Fatalf("got no page at %q: %v", link, err)
			}
			res.Body.Close()
			if res.StatusCode != http.StatusOK {
				t.Errorf("%s: got status %d, want 200", link, res.StatusCode)
			}
		})
	}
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
