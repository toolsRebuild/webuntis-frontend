//go:build unix

package cli

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

// killTree makes the end of cmd's context kill everything cmd has started:
// the Python version of untis runs a browser, which would stay behind. The
// program gets a process group of its own for that.
func killTree(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}
