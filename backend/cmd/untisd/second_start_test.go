package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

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
	if out, err := second("-web"); err != nil || out != "untisd: version dev is already running, web interface at "+link+"\n" {
		t.Errorf("web edition twice: got %v %q, want the link %s", err, out, link)
	}
	newer := filepath.Join(dir, "newer")
	if out, err := exec.Command("go", "build", "-ldflags", "-X main.version=9.9.9", "-o", newer, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	if out, err := exec.Command(newer, "-web", "-no-browser", "-settings", conf).CombinedOutput(); err != nil || !strings.Contains(string(out), "stop it first to use version 9.9.9") {
		t.Errorf("a newer web edition: got %v %q, want a hint", err, out)
	}
	begin := time.Now()
	if out, err := second(); err == nil || !strings.Contains(out, "untisd: the web edition is using "+conf) || time.Since(begin) > instanceWait/2 {
		t.Errorf("desktop app beside the web edition: got %v %q, want an error", err, out)
	}
	stop()

	_, stop = start() // the desktop app has no page for a browser
	begin = time.Now()
	if out, err := second("-web"); err == nil || !strings.Contains(out, "untisd: another untis app is using "+conf) || time.Since(begin) > instanceWait/2 {
		t.Errorf("web edition beside the desktop app: got %v %q, want an error", err, out)
	}
	stop()

	// One that is ending has no page any more, so the next one waits for it.
	link, stop = start("-web", "-no-browser")
	addr, token, _ := strings.Cut(strings.TrimPrefix(link, "http://"), "/#token=")
	save, err := net.Dial("tcp", addr) // a request that keeps it from ending
	if err != nil {
		t.Fatal(err)
	}
	defer save.Close()
	fmt.Fprintf(save, "PATCH /api/settings HTTP/1.1\r\nHost: %s\r\nAuthorization: Bearer %s\r\nContent-Type: application/json\r\nExpect: 100-continue\r\nContent-Length: 7\r\n\r\n", addr, token)
	if line, err := bufio.NewReader(save).ReadString('\n'); err != nil || !strings.HasPrefix(line, "HTTP/1.1 100") {
		t.Fatalf("got %q, %v, want to be asked for the body", line, err)
	}
	go stop()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(time.Millisecond) { // until it is ending
		c, err := net.DialTimeout("tcp", addr, 200*time.Millisecond)
		if err != nil {
			break
		}
		c.Close()
		if time.Now().After(deadline) {
			t.Fatal("untisd still accepts connections after stdin closed")
		}
	}
	time.AfterFunc(300*time.Millisecond, func() { fmt.Fprint(save, `{"a":1}`) })
	_, stop = start("-web", "-no-browser")
	stop()
}

// TestStartsWithoutALock: on a folder that cannot hold a lock, untisd works as
// if it was alone.
func TestStartsWithoutALock(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin, conf := filepath.Join(dir, "untisd"), filepath.Join(dir, "settings.json")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	if err := os.Mkdir(conf+".lock", 0o700); err != nil { // no file can be there
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "-watch-stdin", "-settings", conf)
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if line, _ := bufio.NewReader(stdout).ReadString('\n'); !strings.HasPrefix(line, "{") {
		t.Errorf("no handshake: %q", line)
	}
	stdin.Close()
	_ = cmd.Wait()
}
