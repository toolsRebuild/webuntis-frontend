package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestTellsTheShellThatItStops: the shell has to know before untisd ends,
// which can take a while when a request is open.
func TestTellsTheShellThatItStops(t *testing.T) {
	if testing.Short() {
		t.Skip("builds a binary")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "untisd")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	start := func(t *testing.T) (*exec.Cmd, io.Closer, io.ReadCloser, *bufio.Reader) {
		cmd := exec.Command(bin, "-watch-stdin", "-settings", filepath.Join(dir, "settings.json"))
		cmd.Stderr = os.Stderr
		stdin, _ := cmd.StdinPipe()
		stdout, _ := cmd.StdoutPipe()
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		timer := time.AfterFunc(20*time.Second, func() { _ = cmd.Process.Kill() })
		t.Cleanup(func() { timer.Stop(); _ = cmd.Process.Kill() })
		return cmd, stdin, stdout, bufio.NewReader(stdout)
	}

	t.Run("while a request is open", func(t *testing.T) {
		cmd, stdin, _, lines := start(t)
		var hello struct {
			Port  int    `json:"port"`
			Token string `json:"token"`
		}
		if line, _ := lines.ReadString('\n'); json.Unmarshal([]byte(line), &hello) != nil {
			t.Fatalf("handshake %q", line)
		}
		save, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", hello.Port))
		if err != nil {
			t.Fatal(err)
		}
		defer save.Close()
		fmt.Fprintf(save, "PATCH /api/settings HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer %s\r\nContent-Type: application/json\r\nExpect: 100-continue\r\nContent-Length: 7\r\nConnection: close\r\n\r\n", hello.Token)
		answer := bufio.NewReader(save)
		if line, err := answer.ReadString('\n'); err != nil || !strings.HasPrefix(line, "HTTP/1.1 100") {
			t.Fatalf("got %q, %v, want to be asked for the body", line, err)
		}
		stdin.Close()
		if line, err := lines.ReadString('\n'); line != "stopping\n" {
			t.Errorf("got %q, %v, want to be told", line, err)
		}
		fmt.Fprint(save, `{"a":1}`)
		if rest, _ := io.ReadAll(answer); !strings.Contains(string(rest), "HTTP/1.1 200") {
			t.Errorf("the open request got %q, want 200", rest)
		}
		if err := cmd.Wait(); err != nil {
			t.Error(err)
		}
	})

	t.Run("when the shell is gone", func(t *testing.T) {
		cmd, stdin, stdout, lines := start(t)
		if _, err := lines.ReadString('\n'); err != nil {
			t.Fatal(err)
		}
		stdout.Close()
		stdin.Close()
		if err := cmd.Wait(); err != nil {
			t.Errorf("got %v, want a clean end", err)
		}
	})
}
