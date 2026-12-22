// Package instance keeps two untisd from using the same settings file. Each
// has the whole document in memory and writes all of it, so they would undo
// each other's changes, and both would log in and report the same changes.
package instance

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"time"
)

// Info is what a running untisd tells the next one.
type Info struct {
	// Page is the link to the web edition with its token, or empty for the
	// desktop app, which has no page for a browser. The lock file is as private
	// as the settings, which let everyone who can write them run programs.
	Page string `json:"page,omitempty"`
	// Version is empty while untisd starts and while it ends.
	Version string `json:"version,omitempty"`
}

// HeldError means that another untisd uses the file.
type HeldError struct{ Info }

func (*HeldError) Error() string { return "another untisd uses these settings" }

// Lock is held until Release or the end of the process, however it ends.
type Lock struct{ f *os.File }

// Acquire locks the settings file at path with a lock file next to it. If
// another untisd holds it, Acquire waits: that one may just be ending. It
// returns a HeldError after wait, or as soon as stop says that it knows enough.
// Any other error says that the folder cannot hold a lock.
func Acquire(path string, wait time.Duration, stop func(Info) bool) (*Lock, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	name := path + ".lock"
	var last Info
	for end := time.Now().Add(wait); ; time.Sleep(50 * time.Millisecond) {
		f, err := tryLock(name)
		if err == nil {
			l := &Lock{f}
			return l, l.Tell(Info{}) // not what the one before has told
		}
		if !errors.Is(err, errHeld) {
			return nil, err
		}
		// Seen twice, so that it is not what one that crashed has left.
		info := read(name)
		if info == last && stop(info) || time.Now().After(end) {
			return nil, &HeldError{info}
		}
		last = info
	}
}

// Tell stores what the next untisd gets to know. A nil Lock does nothing.
func (l *Lock) Tell(info Info) error {
	if l == nil {
		return nil
	}
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	if err := l.f.Truncate(0); err != nil {
		return err
	}
	_, err = l.f.WriteAt(data, 0)
	return err
}

// Release lets the next untisd start. The file stays: another process may
// already wait for it.
func (l *Lock) Release() {
	if l == nil {
		return
	}
	_ = l.f.Truncate(0)
	_ = l.f.Close()
}

// read returns nothing while the other untisd is still writing.
func read(name string) Info {
	var info Info
	f, err := os.Open(name)
	if err != nil {
		return info
	}
	defer f.Close()
	if data, err := io.ReadAll(io.LimitReader(f, 4096)); err == nil {
		_ = json.Unmarshal(data, &info)
	}
	return info
}

var errHeld = errors.New("held by another process")
