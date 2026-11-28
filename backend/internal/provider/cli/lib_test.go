package cli

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/toolsRebuild/webuntis-scraper/go/untis"
)

// schoolSearch answers WebUntis's public school search like the real one.
type schoolSearch struct{ calls int }

func (s *schoolSearch) RoundTrip(req *http.Request) (*http.Response, error) {
	s.calls++
	body := `{"result":{"schools":[{"server":"z.webuntis.com","loginName":"muster","displayName":"Musterschule","address":"Beispielstadt"}]}}`
	if req.URL.Host != "mobile.webuntis.com" {
		body = "{}"
	}
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}},
		Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
}

func sandboxed(rt http.RoundTripper, home string) LibRunner {
	env := map[string]string{"HOME": home, "XDG_CONFIG_HOME": home + "/config", "XDG_DATA_HOME": home + "/data"}
	return LibRunner{Untis: &untis.Runner{HTTP: rt, Getenv: func(k string) (string, bool) { v, ok := env[k]; return v, ok }}}
}

func TestBuiltinIsTheDefault(t *testing.T) {
	if _, ok := New(Config{}, nil).run.(LibRunner); !ok {
		t.Error("an empty binary must use the built-in untis")
	}
	if _, ok := New(Config{Binary: "/opt/untis"}, nil).run.(ExecRunner); !ok {
		t.Error("a configured binary must run that program")
	}
	if _, ok := NewSetup(Config{}, nil).run.(LibRunner); !ok {
		t.Error("the login must use the built-in untis by default")
	}
	v, err := New(Config{}, nil).Version(context.Background())
	if err != nil || v != "untis "+BuiltinVersion {
		t.Errorf("version = %q, %v", v, err)
	}
}

func TestBuiltinSchoolSearchAndMissingConfig(t *testing.T) {
	rt := &schoolSearch{}
	run := sandboxed(rt, t.TempDir())
	got, err := NewSetup(Config{}, run).Schools(context.Background(), "Muster")
	if err != nil || len(got) != 1 || got[0].URL != "https://z.webuntis.com/WebUntis/?school=muster" || rt.calls != 1 {
		t.Fatalf("schools = %+v, %v (%d requests)", got, err, rt.calls)
	}
	// Not logged in yet: the provider reports a config error, as the program would.
	_, err = New(Config{}, run).Snapshot(context.Background(), window)
	if err == nil || !strings.Contains(err.Error(), "server and school must be set") {
		t.Errorf("snapshot before login: %v", err)
	}
}
