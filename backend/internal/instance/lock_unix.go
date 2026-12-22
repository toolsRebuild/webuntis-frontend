//go:build unix

package instance

import (
	"errors"
	"io"
	"os"
	"syscall"
)

// tryLock uses fcntl instead of flock, which Solaris and illumos do not have.
// Such a lock belongs to the process: it is gone when any descriptor of the
// file is closed, so nothing else here may open it.
func tryLock(name string) (*os.File, error) {
	f, err := os.OpenFile(name, os.O_RDWR|os.O_CREATE, 0o600)
	if err != nil {
		return nil, err
	}
	err = syscall.FcntlFlock(f.Fd(), syscall.F_SETLK, &syscall.Flock_t{Type: syscall.F_WRLCK, Whence: io.SeekStart})
	if err == nil {
		return f, nil
	}
	f.Close()
	if errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.EACCES) {
		return nil, errHeld
	}
	return nil, err
}
