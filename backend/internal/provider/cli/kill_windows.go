package cli

import (
	"context"
	"os/exec"
	"strconv"
)

// killTree makes the end of cmd's context kill everything cmd has started:
// an untis.exe installed with pipx only starts Python, which runs a browser.
func killTree(cmd *exec.Cmd) {
	cmd.Cancel = func() error {
		ctx, cancel := context.WithTimeout(context.Background(), killDelay)
		defer cancel()
		// It finds the children through their parent, so it has to come first.
		err := exec.CommandContext(ctx, "taskkill", "/T", "/F", "/PID", strconv.Itoa(cmd.Process.Pid)).Run()
		if err != nil {
			return cmd.Process.Kill()
		}
		return nil
	}
}
