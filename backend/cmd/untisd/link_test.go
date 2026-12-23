package main

import (
	"net"
	"os"
	"runtime"
	"strings"
	"testing"
)

func TestWebBase(t *testing.T) {
	for want, ip := range map[string]net.IP{
		"http://127.0.0.2:8080/": net.IPv4(127, 0, 0, 2),
		"http://[::1]:8080/":     net.IPv6loopback,
		"http://127.0.0.1:8080/": net.IPv4(10, 0, 0, 5),
	} {
		if got := webBase(&net.TCPAddr{IP: ip, Port: 8080}); got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}

func TestPageLink(t *testing.T) {
	if got, want := pageLink("http://127.0.0.1:1/", "a&b"), "http://127.0.0.1:1/#token=a%26b"; got != want {
		t.Errorf("got %s, want %s", got, want)
	}
}

// Other users can see the command line of the browser, so the token must
// not be on it, and they must not be able to read the file that is.
func TestLinkTargetHidesTheToken(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	const link = "http://127.0.0.1:1/#token=secret"
	for _, goos := range []string{"linux", "darwin", "freebsd"} {
		target, cleanup, err := linkTarget(goos, link)
		if err != nil {
			t.Fatalf("%s: %v", goos, err)
		}
		if strings.Contains(target, "secret") {
			t.Errorf("%s: the token is in the target %s", goos, target)
		}
		info, err := os.Stat(target)
		if err != nil {
			t.Fatalf("%s: %v", goos, err)
		}
		if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
			t.Errorf("%s: got mode %o, want 600", goos, info.Mode().Perm())
		}
		if page, err := os.ReadFile(target); err != nil || !strings.Contains(string(page), "url="+link+`"`) {
			t.Errorf("%s: the file does not lead to the link: %s (%v)", goos, page, err)
		}
		cleanup()
		if _, err := os.Stat(target); !os.IsNotExist(err) {
			t.Errorf("%s: the file is still there: %v", goos, err)
		}
	}
	if target, _, err := linkTarget("windows", link); err != nil || target != link {
		t.Errorf("windows: got %s (%v), want the link itself", target, err)
	}
}
