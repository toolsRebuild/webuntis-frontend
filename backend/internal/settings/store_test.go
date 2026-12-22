package settings

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

func open(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sub", "settings.json")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return s, path
}

func TestMissingFileStartsEmpty(t *testing.T) {
	s, path := open(t)
	if len(s.Get()) != 0 {
		t.Errorf("doc = %v", s.Get())
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("Open must not create the file")
	}
}

func TestBrokenFileIsMovedAside(t *testing.T) {
	for name, content := range map[string]string{
		"array": `[]`, "string": `"x"`, "number": `1`, "empty": ``, "cut off": `{"ui": {"theme": "da`, "two documents": `{}{}`, "number out of range": `{"a": 1e999}`,
	} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "settings.json")
			must(t, os.WriteFile(path, []byte(content), 0o600))
			s, err := OpenOrReset(path)
			must(t, err)
			b := s.Broken()
			if b == nil || b.Message == "" {
				t.Fatalf("Broken() = %+v, want the file and the reason", b)
			}
			must(t, s.Patch(Document{"a": 1.0}))
			if kept, err := os.ReadFile(b.File); err != nil || string(kept) != content {
				t.Errorf("kept file = %q, %v, want %q", kept, err, content)
			}

			again, err := OpenOrReset(path)
			must(t, err)
			if again.Broken() != nil || again.Get()["a"] != 1.0 {
				t.Errorf("after a write: broken = %+v, doc = %v, want the written settings", again.Broken(), again.Get())
			}
		})
	}
}

func TestOpenLeavesABrokenFileAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.toml")
	must(t, os.WriteFile(path, []byte("x = 1\n"), 0o600))
	var broken *BrokenError
	if _, err := Open(path); !errors.As(err, &broken) || broken.File != path {
		t.Errorf("err = %v, want a BrokenError for %s", err, path)
	}
	if _, err := os.Stat(path); err != nil {
		t.Errorf("the file is gone: %v", err)
	}
}

func TestByteOrderMarkIsIgnored(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	must(t, os.WriteFile(path, []byte("\xef\xbb\xbf{\"a\": 1}"), 0o600))
	s, err := Open(path)
	must(t, err)
	if s.Get()["a"] != 1.0 {
		t.Errorf("doc = %v, want the settings of the file", s.Get())
	}
}

func TestBrokenFileWithSeveralStarts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	must(t, os.WriteFile(path, []byte("[]"), 0o600))
	errs := make(chan error)
	for range 8 {
		go func() { _, err := OpenOrReset(path); errs <- err }()
	}
	for range 8 {
		if err := <-errs; err != nil {
			t.Errorf("got %v, want every start to work", err)
		}
	}
}

func TestMoveAsideKeepsEarlierFiles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	now := time.Date(2026, 10, 5, 7, 50, 0, 0, time.UTC)
	for i, want := range []string{"", "-2", "-3"} {
		must(t, os.WriteFile(path, []byte{byte('a' + i)}, 0o600))
		got, err := moveAside(path, now)
		must(t, err)
		if want = path + ".broken-20261005-075000" + want; got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
	if first, _ := os.ReadFile(path + ".broken-20261005-075000"); string(first) != "a" {
		t.Errorf("first broken file = %q, want it untouched", first)
	}
}

func TestPatchMergesAndPersists(t *testing.T) {
	s, path := open(t)
	must(t, s.Replace(Document{"ui": map[string]any{"theme": "dark", "density": "cozy"}, "keep": 1.0}))
	must(t, s.Patch(Document{"ui": map[string]any{"theme": "light", "density": nil}, "new": []any{"a"}}))

	want := Document{"ui": map[string]any{"theme": "light"}, "keep": 1.0, "new": []any{"a"}, "$version": 1.0}
	if got := s.Get(); !reflect.DeepEqual(got, want) {
		t.Errorf("doc = %v, want %v", got, want)
	}

	again, err := Open(path)
	must(t, err)
	if !reflect.DeepEqual(again.Get(), want) {
		t.Errorf("reloaded = %v", again.Get())
	}
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", info.Mode().Perm())
	}
	dir, _ := os.Stat(filepath.Dir(path))
	if dir.Mode().Perm() != 0o700 {
		t.Errorf("dir mode = %v, want 0700", dir.Mode().Perm())
	}
}

func TestSubscribersSeeWritesInOrder(t *testing.T) {
	s, _ := open(t)

	var mu sync.Mutex
	var seen []string
	release := make(chan struct{})
	entered := make(chan struct{})
	// a plain flag, not sync.Once: Do holds its own lock, which would make the
	// second notification wait here as well and hide the ordering bug
	var flagMu sync.Mutex
	first := true
	s.Subscribe(func(doc Document) {
		flagMu.Lock()
		isFirst := first
		first = false
		flagMu.Unlock()
		if isFirst {
			close(entered)
			<-release
		}
		mu.Lock()
		seen = append(seen, doc["mark"].(string))
		mu.Unlock()
	})

	errs := make(chan error, 2)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); errs <- s.Patch(Document{"mark": "A"}) }()
	<-entered // A is being delivered and is held here
	wg.Add(1)
	go func() { defer wg.Done(); errs <- s.Patch(Document{"mark": "B"}) }()
	// let B finish its write and reach the notification
	time.Sleep(20 * time.Millisecond)
	close(release)
	wg.Wait()
	close(errs)
	for err := range errs {
		must(t, err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(seen) == 0 || seen[len(seen)-1] != "B" {
		t.Errorf("subscribers saw %v, the newest write must be delivered last", seen)
	}
}

func TestGetReturnsACopy(t *testing.T) {
	s, _ := open(t)
	must(t, s.Replace(Document{"ui": map[string]any{"theme": "dark"}}))
	doc := s.Get()
	doc["ui"].(map[string]any)["theme"] = "changed"
	if s.Get()["ui"].(map[string]any)["theme"] != "dark" {
		t.Error("Get leaked internal state")
	}
}

func TestResetAndSubscribe(t *testing.T) {
	s, _ := open(t)
	var seen []Document
	s.Subscribe(func(d Document) { seen = append(seen, d) })
	must(t, s.Patch(Document{"a": 1.0}))
	must(t, s.Reset())
	if len(seen) != 2 || seen[0]["a"] != 1.0 || len(seen[1]) != 1 {
		t.Errorf("notifications = %v", seen)
	}
}

func TestBrokenFileThatCannotBeMoved(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("needs a directory the user cannot write to")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	must(t, os.WriteFile(path, []byte("{oops"), 0o600))
	must(t, os.Chmod(dir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) }) // or TempDir cannot remove it
	if _, err := OpenOrReset(path); err == nil || !strings.Contains(err.Error(), path) {
		t.Errorf("err = %v, want one that names %s", err, path)
	}
}

func TestBackendDefaultsAndOverrides(t *testing.T) {
	if got := BackendFrom(Document{}); !reflect.DeepEqual(got, DefaultBackend()) {
		t.Errorf("defaults = %+v", got)
	}
	var doc Document
	must(t, json.Unmarshal([]byte(`{"backend": {"provider": "cli", "refreshMinutes": 3,
		"cli": {"binary": "/opt/untis", "extraArgs": ["--long"]}}}`), &doc))
	b := BackendFrom(doc)
	if b.Provider != "cli" || b.RefreshMinutes != 3 || b.CLI.Binary != "/opt/untis" ||
		b.CLI.Transport != "auto" || b.CLI.TimeoutSec != 120 || b.DaysAhead != 60 {
		t.Errorf("backend = %+v", b)
	}
	if BackendFrom(Document{"backend": map[string]any{"provider": "evil"}}).Provider != "sample" {
		t.Error("unknown provider must fall back to sample")
	}
}

func TestPatchEditsLists(t *testing.T) {
	entry := func(at string) map[string]any { return map[string]any{"at": at} }
	for _, c := range []struct {
		name string
		old  any
		edit map[string]any
		want []any
	}{
		{"append", []any{"a", "b"}, map[string]any{"append": []any{"c"}}, []any{"a", "b", "c"}},
		{"append what is there", []any{"a", "b"}, map[string]any{"append": []any{"a"}}, []any{"b", "a"}},
		{"remove", []any{"a", "b"}, map[string]any{"remove": []any{"a", "x"}}, []any{"b"}},
		{"keep the newest at the end", []any{"a", "b"}, map[string]any{"append": []any{"c"}, "keep": 2}, []any{"b", "c"}},
		{"keep the newest at the start", []any{entry("2"), entry("1")}, map[string]any{"prepend": []any{entry("3")}, "keep": 2}, []any{entry("3"), entry("2")}},
		{"the same entry of two windows", []any{entry("1")}, map[string]any{"prepend": []any{entry("1")}}, []any{entry("1")}},
		{"keep nothing", []any{"a"}, map[string]any{"prepend": []any{"b"}, "keep": 0}, []any{}},
		{"no list yet", nil, map[string]any{"append": []any{"a"}}, []any{"a"}},
		{"not a list", "MATH", map[string]any{"append": []any{"a"}}, []any{"a"}},
	} {
		s, _ := open(t)
		must(t, s.Replace(Document{"state": map[string]any{"list": c.old, "other": 1.0}}))
		for range 2 { // sent again because the answer got lost
			must(t, s.Patch(Document{"state": map[string]any{"list": map[string]any{"$edit": c.edit}}}))
		}
		want := map[string]any{"list": c.want, "other": 1.0}
		if got := s.Get()["state"]; !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %v, want %v", c.name, got, want)
		}
	}
}

func TestPatchRefusesABrokenEdit(t *testing.T) {
	s, _ := open(t)
	must(t, s.Replace(Document{"list": []any{"a"}}))
	for _, edit := range []map[string]any{
		{"$edit": "x"}, {"$edit": map[string]any{"append": "x"}}, {"$edit": map[string]any{"keep": -1.0}}, {"$edit": map[string]any{}, "other": 1.0},
	} {
		if err := s.Patch(Document{"changed": true, "group": map[string]any{"list": edit}}); !errors.Is(err, ErrBadEdit) {
			t.Errorf("%v: got %v, want ErrBadEdit", edit, err)
		}
	}
	if s.Get()["changed"] != nil {
		t.Error("a part of a refused patch was applied")
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func TestUpdateCheckSetting(t *testing.T) {
	for name, c := range map[string]struct {
		doc  Document
		want bool
	}{
		"default":         {Document{}, true},
		"switched off":    {Document{"updates": map[string]any{"check": false}}, false},
		"switched on":     {Document{"updates": map[string]any{"check": true}}, true},
		"wrong type":      {Document{"updates": map[string]any{"check": "no"}}, true},
		"wrong container": {Document{"updates": "off"}, true},
	} {
		if got := UpdateCheck(c.doc); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
}
