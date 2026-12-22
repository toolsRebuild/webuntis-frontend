package main

import (
	"bufio"
	"io"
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
	if out, err := second("-web"); err != nil || out != "untisd: already running, web interface at "+link+"\n" {
		t.Errorf("web edition twice: got %v %q, want the link %s", err, out, link)
	}
	begin := time.Now()
	if out, err := second(); err == nil || !strings.Contains(out, "untisd: the web edition is using "+conf) || time.Since(begin) > instanceWait {
		t.Errorf("desktop app beside the web edition: got %v %q, want an error", err, out)
	}
	stop()

	_, stop = start() // the desktop app has no page for a browser
	if out, err := second("-web"); err == nil || !strings.Contains(out, "untisd: another untis app is using "+conf) {
		t.Errorf("web edition beside the desktop app: got %v %q, want an error", err, out)
	}
	go stop()
	_, stop = start("-web", "-no-browser") // waits for the one that is ending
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
