// Package service is the backend's application layer. It owns the active
// provider, caches snapshots per date window, refreshes the overview in
// the background and turns consecutive overviews into change events.
package service

import (
	"context"
	"log/slog"
	"reflect"
	"sort"
	"sync"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/changes"
	"github.com/seesee010/webuntis-frontend/backend/internal/domain"
	"github.com/seesee010/webuntis-frontend/backend/internal/events"
	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
	"github.com/seesee010/webuntis-frontend/backend/internal/settings"
)

// Factory builds the provider for the given backend settings.
type Factory func(settings.Backend) provider.Provider

// Status describes the state of the service for the frontend.
type Status struct {
	Provider    string           `json:"provider"`
	LastRefresh *time.Time       `json:"lastRefresh"`
	NextRefresh *time.Time       `json:"nextRefresh"`
	LastError   *ErrorInfo       `json:"lastError"`
	Settings    settings.Backend `json:"backend"`
}

// ErrorInfo is a provider error in a JSON friendly form.
type ErrorInfo struct {
	Kind    provider.Kind `json:"kind"`
	Message string        `json:"message"`
	At      time.Time     `json:"at"`
}

// NewErrorInfo classifies err.
func NewErrorInfo(err error) *ErrorInfo {
	return &ErrorInfo{Kind: provider.KindOf(err), Message: err.Error(), At: time.Now()}
}

// maxCachedWindows is how many windows the cache holds besides the overview:
// enough to go back and forth between weeks without loading them again.
const maxCachedWindows = 16

type cacheEntry struct {
	snap *domain.Snapshot
	at   time.Time
	used time.Time // last read from the cache
	seq  int       // of the call that loaded snap
}

type call struct {
	done chan struct{}
	seq  int // calls are numbered in the order they start
	snap *domain.Snapshot
	err  error
}

// Service coordinates providers, caching and refreshes.
type Service struct {
	store   *settings.Store
	factory Factory
	bus     *events.Bus
	log     *slog.Logger
	now     func() time.Time

	mu          sync.Mutex
	cfg         settings.Backend
	prov        provider.Provider
	switchSeq   int // the last call of the data source before the current one
	cache       map[string]cacheEntry
	inflight    map[string]*call
	baseline    changes.Baseline // the overview the next refresh is compared with
	seq         int              // number of the last call
	overview    *domain.Snapshot
	overviewSeq int    // number of the call that loaded overview
	overviewKey string // its window
	lastRefresh time.Time
	nextRefresh time.Time
	lastErr     *ErrorInfo
	lastErrSeq  int // number of the call that failed
	kick        chan struct{}

	stopping bool
	quit     chan struct{}  // closed by Shutdown
	calls    sync.WaitGroup // running provider calls
}

// New creates the service and subscribes it to settings changes.
func New(store *settings.Store, factory Factory, bus *events.Bus, log *slog.Logger) *Service {
	s := &Service{
		store: store, factory: factory, bus: bus, log: log, now: time.Now,
		cache: map[string]cacheEntry{}, inflight: map[string]*call{},
		kick: make(chan struct{}, 1), quit: make(chan struct{}),
	}
	s.cfg = store.Backend()
	s.prov = factory(s.cfg)
	store.Subscribe(s.onSettings)
	return s
}

// Bus returns the event bus.
func (s *Service) Bus() *events.Bus { return s.bus }

func (s *Service) onSettings(doc settings.Document) {
	cfg := settings.BackendFrom(doc)
	s.bus.Publish(events.TypeSettings, nil)

	s.mu.Lock()
	if reflect.DeepEqual(cfg, s.cfg) {
		s.mu.Unlock()
		return
	}
	providerChanged := !reflect.DeepEqual(cfg.CLI, s.cfg.CLI) || cfg.Provider != s.cfg.Provider ||
		cfg.Sample != s.cfg.Sample
	s.cfg = cfg
	if providerChanged {
		s.prov = s.factory(cfg)
		s.switchSeq = s.seq
		s.cache = map[string]cacheEntry{}
		s.baseline = changes.Baseline{}
		s.inflight = map[string]*call{} // nobody may join a call of the old provider
		s.overview, s.overviewSeq, s.overviewKey = nil, 0, ""
		s.lastErr = nil
	}
	name := s.prov.Name()
	s.mu.Unlock()

	if providerChanged {
		s.log.Info("provider switched", "provider", name)
		s.bus.Publish(events.TypeProvider, map[string]string{"provider": name})
	}
	s.Kick()
}

// Kick asks the background loop to refresh now.
func (s *Service) Kick() {
	select {
	case s.kick <- struct{}{}:
	default:
	}
}

// Status returns the current state.
func (s *Service) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Status{Provider: s.prov.Name(), LastError: s.lastErr, Settings: s.cfg}
	if !s.lastRefresh.IsZero() {
		t := s.lastRefresh
		st.LastRefresh = &t
	}
	if !s.nextRefresh.IsZero() {
		t := s.nextRefresh
		st.NextRefresh = &t
	}
	return st
}

// ttl is how long a cached window stays valid without a refresh.
func (s *Service) ttl() time.Duration {
	if s.cfg.RefreshMinutes <= 0 {
		return 30 * time.Minute
	}
	return time.Duration(s.cfg.RefreshMinutes) * time.Minute
}

// Snapshot returns the data for a window, from the cache when possible.
// Concurrent requests for the same window share one provider call, but a
// fresh one only shares that of another fresh one.
func (s *Service) Snapshot(ctx context.Context, q provider.Query) (*domain.Snapshot, error) {
	snap, _, err := s.load(ctx, q)
	return snap, err
}

// load is Snapshot that also returns the number of the call that loaded the
// data. It starts over when the data source changes meanwhile: nobody wants the
// data of the old one.
func (s *Service) load(ctx context.Context, q provider.Query) (*domain.Snapshot, int, error) {
	for {
		snap, seq, err := s.loadOnce(ctx, q)
		s.mu.Lock()
		switched := seq <= s.switchSeq
		s.mu.Unlock()
		if !switched || ctx.Err() != nil {
			return snap, seq, err
		}
	}
}

func (s *Service) loadOnce(ctx context.Context, q provider.Query) (*domain.Snapshot, int, error) {
	key := windowKey(q)
	freshKey := key + "|fresh"

	s.mu.Lock()
	if e, ok := s.cache[key]; ok && !q.Fresh && s.now().Sub(e.at) < s.ttl() {
		e.used = s.now()
		s.cache[key] = e
		s.mu.Unlock()
		return e.snap, e.seq, nil
	}
	// A fresh call has the answer for everyone. One that is not fresh may be
	// answered from the CLI's own cache, which a fresh request must not get.
	flight := freshKey
	c, ok := s.inflight[freshKey]
	if !ok && !q.Fresh {
		flight = key
		c, ok = s.inflight[key]
	}
	if ok {
		s.mu.Unlock()
		select {
		case <-c.done:
			return c.snap, c.seq, c.err
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		}
	}
	s.seq++
	c = &call{done: make(chan struct{}), seq: s.seq}
	s.inflight[flight] = c
	prov := s.prov
	s.mu.Unlock()

	// The call is shared, so it must not die with one caller: an HTTP request
	// that goes away (window closed, reload) would otherwise cancel the CLI for
	// everyone waiting on it, including the background refresh, which then
	// reports a cancelled call for a perfectly healthy backend.
	// Values are kept; the provider applies its own timeout.
	c.snap, c.err = s.call(context.WithoutCancel(ctx), prov, q)

	s.mu.Lock()
	if c.seq > s.switchSeq {
		delete(s.inflight, flight)
		if e, ok := s.cache[key]; ok && e.seq > c.seq {
			// "Refresh now" overtook this call, so its answer is the newer one.
			c.snap, c.seq, c.err = e.snap, e.seq, nil
		} else if c.err == nil {
			now := s.now()
			s.cache[key] = cacheEntry{snap: c.snap, at: now, used: now, seq: c.seq}
		}
		s.evict()
	}
	s.mu.Unlock()
	close(c.done)
	return c.snap, c.seq, c.err
}

func windowKey(q provider.Query) string {
	return q.From.Format("2006-01-02") + ".." + q.To.Format("2006-01-02")
}

// evict drops the expired windows, which are never served again, and then the
// least recently used ones beyond maxCachedWindows. The overview stays: it is
// the most expensive window to load, and browsing must not push it out. The
// caller holds s.mu.
func (s *Service) evict() {
	now, ttl := s.now(), s.ttl()
	overview := windowKey(s.overviewWindow(now))
	var browsed []string
	for key, e := range s.cache {
		switch {
		case s.inflight[key] != nil:
			// loadOnce may still have to see that this answer is the newer one.
		case now.Sub(e.at) >= ttl:
			delete(s.cache, key)
		case key != overview:
			browsed = append(browsed, key)
		}
	}
	if len(browsed) <= maxCachedWindows {
		return
	}
	sort.Slice(browsed, func(i, j int) bool { return s.cache[browsed[i]].used.Before(s.cache[browsed[j]].used) })
	for _, key := range browsed[:len(browsed)-maxCachedWindows] {
		delete(s.cache, key)
	}
}

// call asks the provider. Shutdown ends it.
func (s *Service) call(ctx context.Context, prov provider.Provider, q provider.Query) (*domain.Snapshot, error) {
	s.mu.Lock()
	if s.stopping {
		s.mu.Unlock()
		return nil, provider.Errorf(provider.KindCancelled, "untisd is stopping")
	}
	s.calls.Add(1)
	s.mu.Unlock()
	defer s.calls.Done()

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-s.quit:
			cancel()
		case <-ctx.Done():
		}
	}()
	return prov.Snapshot(ctx, q)
}

// Shutdown ends the running provider calls and waits until they have, but not
// longer than ctx. An untis program would otherwise outlive untisd.
func (s *Service) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	if !s.stopping {
		s.stopping = true
		close(s.quit)
	}
	s.mu.Unlock()

	done := make(chan struct{})
	go func() { s.calls.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// OverviewQuery is the window used for the dashboard and list views.
func (s *Service) OverviewQuery(fresh bool) provider.Query {
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	q := s.overviewWindow(now)
	q.Fresh = fresh
	return q
}

// overviewWindow is OverviewQuery for callers that hold s.mu.
func (s *Service) overviewWindow(now time.Time) provider.Query {
	today := day(now)
	return provider.Query{
		From: today.AddDate(0, 0, -s.cfg.DaysBack),
		To:   today.AddDate(0, 0, s.cfg.DaysAhead),
	}
}

// Overview returns the overview snapshot.
func (s *Service) Overview(ctx context.Context, fresh bool) (*domain.Snapshot, error) {
	return s.Snapshot(ctx, s.OverviewQuery(fresh))
}

// Refresh refetches the overview, diffs it against the previous one and
// publishes the result. It is what the background loop and the
// "refresh" button run.
func (s *Service) Refresh(ctx context.Context, fresh bool) (*domain.Snapshot, []changes.Change, error) {
	q := s.OverviewQuery(fresh)
	snap, seq, err := s.load(ctx, q)
	key, current := windowKey(q), windowKey(s.OverviewQuery(fresh))

	s.mu.Lock()
	// After a switch of the data source, a change of the settings or midnight
	// this is not the overview any more.
	if seq <= s.switchSeq || key != current {
		s.mu.Unlock()
		if ctx.Err() != nil { // nobody waits for it either
			return nil, nil, ctx.Err()
		}
		return s.Refresh(ctx, fresh)
	}
	if s.overviewKey == key && seq < s.overviewSeq { // another refresh already has newer data
		snap = s.overview
		s.mu.Unlock()
		return snap, nil, nil
	}
	if err != nil {
		s.lastErr, s.lastErrSeq = NewErrorInfo(err), seq
		info := s.lastErr
		s.mu.Unlock()
		s.log.Warn("refresh failed", "err", err)
		s.bus.Publish(events.TypeError, info)
		return nil, nil, err
	}
	diff := s.baseline.Advance(snap) // also when switched off, or switching it on would report old changes
	if !s.cfg.DetectChanges {
		diff = nil
	}
	s.overview, s.overviewSeq, s.overviewKey = snap, seq, key
	if seq > s.lastErrSeq {
		s.lastErr = nil // not that of a newer call
	}
	s.lastRefresh = s.now()
	s.mu.Unlock()

	s.bus.Publish(events.TypeSnapshot, map[string]any{"from": snap.Meta.From, "to": snap.Meta.To})
	if len(diff) > 0 {
		s.bus.Publish(events.TypeChanges, diff)
	}
	return snap, diff, nil
}

// Run refreshes in the background until ctx ends.
func (s *Service) Run(ctx context.Context) {
	for {
		_, _, _ = s.Refresh(ctx, false)

		s.mu.Lock()
		interval := time.Duration(s.cfg.RefreshMinutes) * time.Minute
		var timer <-chan time.Time
		if interval > 0 {
			s.nextRefresh = s.now().Add(interval)
			timer = time.After(interval)
		} else {
			s.nextRefresh = time.Time{}
		}
		s.mu.Unlock()

		select {
		case <-ctx.Done():
			return
		case <-timer:
		case <-s.kick:
		}
	}
}

// Who looks up a code with the active provider.
func (s *Service) Who(ctx context.Context, code string) ([]domain.Lookup, error) {
	s.mu.Lock()
	prov := s.prov
	s.mu.Unlock()
	return prov.Who(ctx, code)
}

// Provider returns the active provider.
func (s *Service) Provider() provider.Provider {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.prov
}

func day(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, t.Location())
}
