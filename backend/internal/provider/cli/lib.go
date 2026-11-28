package cli

import (
	"context"

	"github.com/toolsRebuild/webuntis-scraper/go/untis"
)

// LibRunner runs the untis code built into this program (the
// webuntis-scraper library) instead of a separate untis binary. It
// answers exactly like the program would, so the provider and the login
// treat both the same way. The program name is ignored.
type LibRunner struct {
	// Untis is the library's runner; nil uses untis.Default.
	Untis *untis.Runner
}

func (l LibRunner) runner() *untis.Runner {
	if l.Untis != nil {
		return l.Untis
	}
	return untis.Default
}

func (l LibRunner) Run(ctx context.Context, name string, args []string) (Result, error) {
	return l.RunInput(ctx, name, args, nil)
}

func (l LibRunner) RunInput(ctx context.Context, _ string, args []string, stdin []byte) (Result, error) {
	res, err := l.runner().Run(ctx, args, stdin)
	return Result{Stdout: res.Stdout, Stderr: res.Stderr, ExitCode: res.ExitCode}, err
}

// BuiltinVersion is the version of the built-in untis code.
const BuiltinVersion = untis.Version

// runnerFor picks the built-in untis for an empty binary, the program
// otherwise.
func runnerFor(binary string) interface {
	Runner
	InputRunner
} {
	if binary == "" {
		return LibRunner{}
	}
	return ExecRunner{Env: []string{"NO_COLOR=1"}}
}
