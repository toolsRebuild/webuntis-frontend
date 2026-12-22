//go:build unix

package cli

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"testing"
	"time"
)

// The Python version of untis runs a browser. A timeout has to end the call
// and must not leave the browser behind.
func TestTimeoutKillsWhatTheProgramStarted(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := ExecRunner{}.Run(ctx, "sh", []string{"-c", "sleep 20 & sleep 20"})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("got error %v, want the timeout", err)
	}
	// The child holds the output open for as long as it lives, so the call
	// only ends before killDelay when the child is dead.
	if took := time.Since(start); took >= killDelay {
		t.Errorf("took %v, want less than %v: the child is still running", took, killDelay)
	}
}

// Playwright closes its browser, which is not in the group, on SIGTERM.
func TestTimeoutLetsTheProgramCleanUp(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	res, err := ExecRunner{}.Run(ctx, "sh", []string{"-c", "trap 'echo cleaned; exit' TERM; while :; do sleep 0.05; done"})
	if !errors.Is(err, context.DeadlineExceeded) || strings.TrimSpace(string(res.Stdout)) != "cleaned" {
		t.Errorf("got %q, %v, want the program to clean up", res.Stdout, err)
	}
	if took := time.Since(start); took >= killDelay {
		t.Errorf("took %v, want less than %v", took, killDelay)
	}
}

func TestTimeoutKillsAProgramThatIgnoresIt(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := ExecRunner{}.Run(ctx, "sh", []string{"-c", "trap '' TERM; loop() { for i in $(seq 100); do sleep 0.05; done; }; loop & loop"})
	if took := time.Since(start); !errors.Is(err, context.DeadlineExceeded) || took >= killDelay {
		t.Errorf("got %v after %v, want the timeout in less than %v", err, took, killDelay)
	}
}

func TestChildInItsOwnGroupDoesNotHoldUpTheCall(t *testing.T) {
	if _, err := exec.LookPath("setsid"); err != nil {
		t.Skip("no setsid available:", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := ExecRunner{}.Run(ctx, "sh", []string{"-c", "setsid sleep 6 & sleep 20"})
	if took := time.Since(start); !errors.Is(err, context.DeadlineExceeded) || took >= 5*time.Second {
		t.Errorf("got %v after %v, want the timeout after about %v", err, took, killDelay)
	}
}

func TestChildThatStaysDoesNotHoldUpTheResult(t *testing.T) {
	start := time.Now()
	res, err := ExecRunner{}.Run(context.Background(), "sh", []string{"-c", "sleep 6 & echo out"})
	if err != nil || res.ExitCode != 0 || strings.TrimSpace(string(res.Stdout)) != "out" {
		t.Errorf("got %+v, %v, want the output", res, err)
	}
	if took := time.Since(start); took >= 5*time.Second {
		t.Errorf("took %v, want about %v", took, killDelay)
	}
}
