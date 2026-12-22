//go:build unix

package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// TestStopEndsTheCLI stops untisd while a program that stands in for untis
// runs. Nobody else would end it: it is no longer in the terminal's group.
func TestStopEndsTheCLI(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	bin := filepath.Join(t.TempDir(), "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	for name, stop := range map[string]func(p *os.Process, stdin io.Closer) error{
		"stdin closed":    func(_ *os.Process, stdin io.Closer) error { return stdin.Close() },
		"terminated":      func(p *os.Process, _ io.Closer) error { return p.Signal(syscall.SIGTERM) },
		"terminal closed": func(p *os.Process, _ io.Closer) error { return p.Signal(syscall.SIGHUP) },
		"a second signal": func(p *os.Process, _ io.Closer) error { // as from a closing bash
			_ = p.Signal(syscall.SIGHUP)
			time.Sleep(200 * time.Millisecond)
			return p.Signal(syscall.SIGHUP)
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			pidFile, fake, conf := filepath.Join(dir, "pid"), filepath.Join(dir, "untis"), filepath.Join(dir, "settings.json")
			script := "#!/bin/sh\necho $$ > '" + pidFile + ".new' && mv '" + pidFile + ".new' '" + pidFile + "'\ntrap '' TERM\nwhile :; do sleep 0.1; done\n"
			if err := os.WriteFile(fake, []byte(script), 0o700); err != nil {
				t.Fatal(err)
			}
			doc, err := json.Marshal(map[string]any{"backend": map[string]any{"provider": "cli", "cli": map[string]any{"binary": fake}}})
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(conf, doc, 0o600); err != nil {
				t.Fatal(err)
			}

			cmd := exec.Command(bin, "-watch-stdin", "-settings", conf)
			stdin, _ := cmd.StdinPipe()
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			pid := 0
			for deadline := time.Now().Add(10 * time.Second); pid == 0; time.Sleep(10 * time.Millisecond) {
				if data, err := os.ReadFile(pidFile); err == nil {
					pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
				} else if time.Now().After(deadline) {
					_ = cmd.Process.Kill()
					t.Fatal("untisd did not run the CLI")
				}
			}
			if err := stop(cmd.Process, stdin); err != nil {
				t.Fatal(err)
			}
			if err := cmd.Wait(); err != nil {
				t.Errorf("untisd: %v, want a normal end", err)
			}
			if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
				t.Errorf("the CLI outlived untisd (%v)", err)
				_ = syscall.Kill(pid, syscall.SIGKILL)
			}
		})
	}
}

// With "untisd 2>&1 | tee log" Ctrl+C ends the reader too. The log line about
// the first call that ends must not take untisd down before the second.
func TestStopWithoutAReaderOfStderr(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin, fake, pidFile, conf := filepath.Join(dir, "untisd"), filepath.Join(dir, "untis"), filepath.Join(dir, "pid"), filepath.Join(dir, "settings.json")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	// the refresh ends at once, the lookup only when it has to
	script := "#!/bin/sh\ncase \"$*\" in *--who*) ;; *) exec sleep 30 ;; esac\ntrap '' TERM\necho $$ > '" + pidFile + ".new' && mv '" + pidFile + ".new' '" + pidFile + "'\nfor i in $(seq 100); do sleep 0.1; done\n"
	if err := os.WriteFile(fake, []byte(script), 0o700); err != nil {
		t.Fatal(err)
	}
	doc, _ := json.Marshal(map[string]any{"backend": map[string]any{"provider": "cli", "cli": map[string]any{"binary": fake}}})
	if err := os.WriteFile(conf, doc, 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "-settings", conf)
	stdout, _ := cmd.StdoutPipe()
	stderr, _ := cmd.StderrPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var hello struct {
		Port  int    `json:"port"`
		Token string `json:"token"`
	}
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	if err := json.Unmarshal([]byte(line), &hello); err != nil {
		t.Fatalf("handshake %q: %v", line, err)
	}
	go func() {
		if res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/api/who?code=XX&token=%s", hello.Port, hello.Token)); err == nil {
			res.Body.Close()
		}
	}()
	pid := 0
	for deadline := time.Now().Add(10 * time.Second); pid == 0; time.Sleep(10 * time.Millisecond) {
		if data, err := os.ReadFile(pidFile); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		} else if time.Now().After(deadline) {
			_ = cmd.Process.Kill()
			t.Fatal("the lookup did not start")
		}
	}
	stderr.Close()
	if err := cmd.Process.Signal(os.Interrupt); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Errorf("untisd: %v, want a normal end", err)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("the CLI outlived untisd (%v)", err)
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
}

// An open page keeps its event stream open, and maybe a spare connection. Both
// must not hold up the end.
func TestStopClosesTheEventStream(t *testing.T) {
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
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	var hello struct {
		Port  int    `json:"port"`
		Token string `json:"token"`
	}
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	if err := json.Unmarshal([]byte(line), &hello); err != nil {
		t.Fatalf("handshake %q: %v", line, err)
	}
	res, err := http.Get(fmt.Sprintf("http://127.0.0.1:%d/api/events?token=%s", hello.Port, hello.Token))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	spare, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", hello.Port))
	if err != nil {
		t.Fatal(err)
	}
	defer spare.Close()
	time.Sleep(50 * time.Millisecond) // until it is accepted
	start := time.Now()
	stdin.Close()
	if err := cmd.Wait(); err != nil || time.Since(start) >= 2*time.Second {
		t.Errorf("got %v after %v, want a normal end at once", err, time.Since(start))
	}
}
