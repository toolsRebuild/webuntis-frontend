package webui

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

var site = fstest.MapFS{
	"index.html":        {Data: []byte("<html><head><title>x</title></head><body></body></html>")},
	"assets/app-1a2.js": {Data: []byte("console.log(1)")},
}

func get(t *testing.T, h http.Handler, method, path string) *http.Response {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, nil))
	return rec.Result()
}

func body(res *http.Response) string {
	b, _ := io.ReadAll(res.Body)
	return string(b)
}

func TestIndex(t *testing.T) {
	h := Handler(site)
	for _, p := range []string{"/", "/index.html"} {
		res := get(t, h, "GET", p)
		if b := body(res); b != string(site["index.html"].Data) {
			t.Errorf("%s: got %s, want the embedded page unchanged", p, b)
		}
		if res.Header.Get("Cache-Control") != "no-store" || res.Header.Get("X-Frame-Options") != "DENY" {
			t.Errorf("%s: headers %v", p, res.Header)
		}
	}
}

func TestAssetsAndMisses(t *testing.T) {
	h := Handler(site)
	res := get(t, h, "GET", "/assets/app-1a2.js")
	if res.StatusCode != 200 || body(res) != "console.log(1)" || !strings.Contains(res.Header.Get("Cache-Control"), "immutable") {
		t.Errorf("asset: %d %v", res.StatusCode, res.Header)
	}
	if res := get(t, h, "GET", "/nope"); res.StatusCode != 404 {
		t.Errorf("unknown path: %d", res.StatusCode)
	}
	if res := get(t, h, "GET", "/../../etc/passwd"); res.StatusCode != 404 {
		t.Errorf("traversal: %d", res.StatusCode)
	}
	if res := get(t, h, "POST", "/"); res.StatusCode != 405 {
		t.Errorf("POST: %d", res.StatusCode)
	}
}

func TestSecurityHeaders(t *testing.T) {
	h := Handler(site)
	for _, r := range [][2]string{{"GET", "/"}, {"GET", "/assets/app-1a2.js"}, {"GET", "/nope"}, {"POST", "/"}} {
		res := get(t, h, r[0], r[1])
		if got := res.Header.Get("Content-Security-Policy"); got != contentPolicy {
			t.Errorf("%s %s: got policy %q, want %q", r[0], r[1], got, contentPolicy)
		}
		if got := res.Header.Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%s %s: got X-Content-Type-Options %q, want nosniff", r[0], r[1], got)
		}
	}
}

// The desktop app and the web edition run the same frontend, so what one
// policy allows the other has to allow too. Only the way to the API differs,
// and what only matters in a browser is added.
//
// Go does not see a change of tauri.conf.json when it reuses a test result.
// CI runs with -count=1.
func TestPolicyMatchesTheDesktopApp(t *testing.T) {
	data, err := os.ReadFile("../../../desktop/src-tauri/tauri.conf.json")
	if err != nil {
		t.Fatal(err)
	}
	var conf struct {
		App struct{ Security struct{ CSP string } }
	}
	if err := json.Unmarshal(data, &conf); err != nil {
		t.Fatal(err)
	}
	want := regexp.MustCompile(`connect-src [^;]*`).ReplaceAllString(conf.App.Security.CSP, "connect-src 'self'") +
		"; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
	if contentPolicy != want {
		t.Errorf("got policy %q, want that of the desktop app %q", contentPolicy, want)
	}
}

func TestPlaceholderWithoutFrontend(t *testing.T) {
	empty := fstest.MapFS{".keep": {}}
	if Available(empty) {
		t.Error("empty fs reported as available")
	}
	if b := body(get(t, Handler(empty), "GET", "/")); !strings.Contains(b, "make web") {
		t.Errorf("placeholder: %s", b)
	}
	if !Available(site) {
		t.Error("site not available")
	}
	_ = Files() // the embedded tree is always valid, even without a build
}
