package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"
)

// editKey marks a change of a list in a patch: {"done": {"$edit": {…}}}. With
// a merge patch alone a list can only be replaced as a whole, so two windows
// that each add an entry would undo the change of the other.
const editKey = "$edit"

// ErrBadEdit means that a patch holds an edit that makes no sense.
var ErrBadEdit = errors.New("not a valid edit of a list")

// listEdit changes a list. Doing it twice gives the same result, because a
// patch is sent again when its answer got lost.
type listEdit struct {
	Remove  []any `json:"remove"`
	Prepend []any `json:"prepend"`
	Append  []any `json:"append"`
	// Keep limits the length. Entries are dropped at the end opposite to the
	// one where new ones are added.
	Keep *int `json:"keep"`
}

// parseEdit returns nil if v is no edit.
func parseEdit(v map[string]any) (*listEdit, error) {
	raw, ok := v[editKey]
	if !ok {
		return nil, nil
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return nil, err
	}
	var e listEdit
	if err := json.Unmarshal(data, &e); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrBadEdit, err)
	}
	if len(v) != 1 || e.Keep != nil && *e.Keep < 0 {
		return nil, ErrBadEdit
	}
	return &e, nil
}

// apply returns the changed list. Anything but a list counts as an empty one.
func (e *listEdit) apply(v any) []any {
	old, _ := v.([]any)
	added := slices.Concat(e.Prepend, e.Append)
	drop := slices.Concat(e.Remove, added)
	rest := slices.DeleteFunc(slices.Clone(old), func(x any) bool {
		return slices.ContainsFunc(drop, func(y any) bool { return reflect.DeepEqual(x, y) })
	})
	out := slices.Concat([]any{}, e.Prepend, rest, e.Append)
	if e.Keep == nil || len(out) <= *e.Keep {
		return out
	}
	if len(e.Prepend) > 0 {
		return out[:*e.Keep]
	}
	return out[len(out)-*e.Keep:]
}
