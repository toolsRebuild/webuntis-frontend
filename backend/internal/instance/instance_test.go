package instance

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

const holdEnv = "INSTANCE_TEST_HOLD"

// TestMain lets the test binary stand in for another untisd, because a lock
// does not keep out its own process.
func TestMain(m *testing.M) {
	path := os.Getenv(holdEnv)
	if path == "" {
		os.Exit(m.Run())
	}
	l, err := Acquire(path, 0, func(Info) bool { return true })
	if err != nil {
		fmt.Println(err)
		os.Exit(1)
	}
	if err := l.Tell(Info{Page: "http://127.0.0.1:1/#token=x"}); err != nil {
		fmt.Println(err)
		os.Exit(1)
	}
	fmt.Println("held")
	_, _ = os.Stdin.Read(make([]byte, 1)) // until it is closed
	l.Release()
}

// hold starts another process with the lock. The returned function ends it.
func hold(t *testing.T, path string) (end func(kill bool)) {
	t.Helper()
	cmd := exec.Command(os.Args[0])
	cmd.Env = append(os.Environ(), holdEnv+"="+path)
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if line, _ := bufio.NewReader(stdout).ReadString('\n'); line != "held\n" {
		t.Fatalf("the other process: %q", line)
	}
	return func(kill bool) {
		if kill {
			_ = cmd.Process.Kill()
		}
		_ = stdin.Close()
		_ = cmd.Wait()
	}
}

func TestOnlyOneHoldsTheLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "new folder", "settings.json")
	end := hold(t, path)
	never := func(Info) bool { return false }

	_, err := Acquire(path, 100*time.Millisecond, never)
	var held *HeldError
	if !errors.As(err, &held) || held.Page != "http://127.0.0.1:1/#token=x" {
		t.Fatalf("got %v, want the page of the other one", err)
	}
	start := time.Now()
	if _, err := Acquire(path, time.Minute, func(i Info) bool { return i.Page != "" }); !errors.As(err, &held) || time.Since(start) > 10*time.Second {
		t.Errorf("got %v after %v, want no waiting for a known page", err, time.Since(start))
	}

	// it is just ending
	time.AfterFunc(200*time.Millisecond, func() { end(false) })
	l, err := Acquire(path, 10*time.Second, never)
	if err != nil {
		t.Fatal(err)
	}
	l.Release()
	if info := read(path + ".lock"); info != (Info{}) {
		t.Errorf("got %+v from the one before", info)
	}
}

func TestACrashReleasesTheLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	hold(t, path)(true)
	l, err := Acquire(path, 0, func(Info) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	l.Release()
	if info, err := os.Stat(path + ".lock"); err != nil || runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("got %v, %v, want a file for this user only", info, err)
	}
}

func TestForgetsThePageOfACrashedOne(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	hold(t, path)(true)
	if info := read(path + ".lock"); info.Page == "" {
		t.Fatal("the crashed one left nothing, so this tests nothing")
	}
	l, err := Acquire(path, 0, func(Info) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	defer l.Release()
	if info := read(path + ".lock"); info != (Info{}) {
		t.Errorf("got %+v, want nothing before the new one tells its own", info)
	}
}

func TestNoLockIsNotHeld(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	l, err := Acquire(filepath.Join(file, "settings.json"), time.Minute, func(Info) bool { return false })
	var held *HeldError
	if err == nil || errors.As(err, &held) {
		t.Errorf("got %v, want another error at once", err)
	}
	_ = l.Tell(Info{}) // does nothing
	l.Release()
}
