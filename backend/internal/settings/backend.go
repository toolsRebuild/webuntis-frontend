package settings

import (
	"encoding/json"
	"slices"
	"time"
)

// Backend is the part of the settings the backend itself acts on. It is
// stored under the "backend" key; missing values fall back to defaults.
type Backend struct {
	// Provider is "sample" or "cli".
	Provider string `json:"provider"`
	// RefreshMinutes is how often data is refetched in the background;
	// 0 disables automatic refreshes.
	RefreshMinutes int `json:"refreshMinutes"`
	// DaysBack / DaysAhead span the overview window used for the
	// dashboard, exams, homework and absences (relative to today).
	DaysBack  int `json:"daysBack"`
	DaysAhead int `json:"daysAhead"`
	// DetectChanges diffs consecutive snapshots and emits change events.
	DetectChanges bool `json:"detectChanges"`

	Sample SampleOptions `json:"sample"`
	CLI    CLIOptions    `json:"cli"`
}

// SampleOptions configure the sample provider.
type SampleOptions struct {
	LatencyMs int `json:"latencyMs"`
}

// CLIOptions configure the untis CLI provider.
type CLIOptions struct {
	Binary     string   `json:"binary"`
	ConfigPath string   `json:"configPath"`
	EnvPath    string   `json:"envPath"`
	Transport  string   `json:"transport"`
	MaxAge     string   `json:"maxAge"`
	Offline    bool     `json:"offline"`
	ExtraArgs  []string `json:"extraArgs"`
	TimeoutSec int      `json:"timeoutSec"`
}

// DefaultBackend returns the defaults used for every missing value.
func DefaultBackend() Backend {
	return Backend{
		Provider:       "sample",
		RefreshMinutes: 10,
		DaysBack:       30,
		DaysAhead:      60,
		DetectChanges:  true,
		CLI: CLIOptions{
			Binary:     "", // the built-in untis
			Transport:  "auto",
			MaxAge:     "5m",
			ExtraArgs:  []string{},
			TimeoutSec: 120,
		},
	}
}

// Timeout returns the CLI timeout as a duration.
func (o CLIOptions) Timeout() time.Duration { return time.Duration(o.TimeoutSec) * time.Second }

// Backend returns the backend settings merged over the defaults.
func (s *Store) Backend() Backend {
	return BackendFrom(s.Get())
}

// The largest values the backend works with, the same as in the settings page.
// A typing error in the file must not make every refresh load years of data.
const (
	maxRefreshMinutes = 24 * 60
	maxDaysBack       = 366
	maxDaysAhead      = 366
)

// BackendFrom extracts the backend settings of a document.
func BackendFrom(doc Document) Backend {
	b := DefaultBackend()
	if raw, ok := doc["backend"]; ok {
		// Decoding over the defaults keeps every field that is missing.
		if data, err := json.Marshal(raw); err == nil {
			_ = json.Unmarshal(data, &b)
		}
	}
	if b.Provider != "cli" {
		b.Provider = "sample"
	}
	b.RefreshMinutes = min(max(b.RefreshMinutes, 0), maxRefreshMinutes)
	b.DaysBack = min(max(b.DaysBack, 0), maxDaysBack)
	b.DaysAhead = min(max(b.DaysAhead, 1), maxDaysAhead)
	if b.CLI.TimeoutSec <= 0 {
		b.CLI.TimeoutSec = 120
	}
	// The settings page shows the default for values that do not fit, so use it.
	if !slices.Contains([]string{"auto", "http", "browser"}, b.CLI.Transport) {
		b.CLI.Transport = "auto"
	}
	if b.CLI.ExtraArgs == nil || !onlyTexts(doc) {
		b.CLI.ExtraArgs = []string{}
	}
	return b
}

// onlyTexts reports whether the extra arguments are all texts. Decoding leaves
// an empty one for anything else.
func onlyTexts(doc Document) bool {
	var raw struct { // decoded like Backend, which takes names in any case
		CLI struct {
			ExtraArgs []any `json:"extraArgs"`
		} `json:"cli"`
	}
	if data, err := json.Marshal(doc["backend"]); err == nil {
		_ = json.Unmarshal(data, &raw)
	}
	return !slices.ContainsFunc(raw.CLI.ExtraArgs, func(v any) bool { _, ok := v.(string); return !ok })
}

// UpdateCheck reports whether the app may ask for newer releases on its
// own ("updates.check"). It is on unless the user switched it off.
func UpdateCheck(doc Document) bool {
	if updates, ok := doc["updates"].(map[string]any); ok {
		if check, ok := updates["check"].(bool); ok {
			return check
		}
	}
	return true
}
