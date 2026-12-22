package settings

import (
	"errors"
	"reflect"
	"testing"
)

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
