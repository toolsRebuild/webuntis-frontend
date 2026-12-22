//go:build unix

package main

import (
	"encoding/json"
	"errors"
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
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	pidFile, fake, conf := filepath.Join(dir, "pid"), filepath.Join(dir, "untis"), filepath.Join(dir, "settings.json")
	script := "#!/bin/sh\necho $$ > '" + pidFile + ".new' && mv '" + pidFile + ".new' '" + pidFile + "'\nexec sleep 30\n"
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
	stdin.Close()
	if err := cmd.Wait(); err != nil {
		t.Errorf("untisd: %v, want a normal end", err)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Errorf("the CLI outlived untisd (%v)", err)
		_ = syscall.Kill(pid, syscall.SIGKILL)
	}
}
