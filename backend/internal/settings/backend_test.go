package settings

import (
	"encoding/json"
	"testing"
)

// The settings page shows the default for these, so untisd must not use them.
func TestBackendIgnoresValuesThatDoNotFit(t *testing.T) {
	var doc Document
	must(t, json.Unmarshal([]byte(`{"backend": {"provider": "cli", "daysAhead": "9",
		"cli": {"transport": "borwser", "extraArgs": ["--long", 5], "timeoutSec": 30}}}`), &doc))
	b := BackendFrom(doc)
	if b.CLI.Transport != "auto" || len(b.CLI.ExtraArgs) != 0 || b.DaysAhead != 60 {
		t.Errorf("got %+v, want the defaults for what does not fit", b)
	}
	if b.Provider != "cli" || b.CLI.TimeoutSec != 30 {
		t.Errorf("got %+v, want the other values", b)
	}
}

func TestBackendKeepsEveryTransport(t *testing.T) {
	for _, tr := range []string{"auto", "http", "browser"} {
		doc := Document{"backend": map[string]any{"cli": map[string]any{"transport": tr, "extraArgs": []any{"--long"}}}}
		if b := BackendFrom(doc); b.CLI.Transport != tr || len(b.CLI.ExtraArgs) != 1 {
			t.Errorf("%s: got %+v", tr, b.CLI)
		}
	}
	doc := Document{"backend": map[string]any{"cli": map[string]any{"ExtraArgs": []any{"--long", 5}}}}
	if b := BackendFrom(doc); len(b.CLI.ExtraArgs) != 0 {
		t.Errorf("another spelling: got %q, want none", b.CLI.ExtraArgs)
	}
	// null is not set, and the page gets a list
	doc = Document{"backend": map[string]any{"cli": map[string]any{"extraArgs": nil}}}
	if b := BackendFrom(doc); b.CLI.ExtraArgs == nil {
		t.Error("got no list for the extra arguments")
	}
}
