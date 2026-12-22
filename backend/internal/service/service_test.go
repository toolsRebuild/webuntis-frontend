package service

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/seesee010/webuntis-frontend/backend/internal/changes"
	"github.com/seesee010/webuntis-frontend/backend/internal/domain"
	"github.com/seesee010/webuntis-frontend/backend/internal/events"
	"github.com/seesee010/webuntis-frontend/backend/internal/provider"
	"github.com/seesee010/webuntis-frontend/backend/internal/settings"
)

// countingProvider returns a snapshot whose lessons can be changed
// between calls and counts how often it is asked.
type countingProvider struct {
	name  string
	calls atomic.Int32
	delay time.Duration
	mu    sync.Mutex
	room  string
	err   error
	// sectionErr fails the timetable only, like a partial error of the CLI.
	sectionErr string
	// gate, when set, holds back calls that are not fresh until it is closed.
	// They answer with what was known when they started, like the CLI does
	// from its cache.
	gate chan struct{}
	// holdFresh holds back the fresh ones too.
	holdFresh bool
}

func (p *countingProvider) Name() string { return p.name }

func (p *countingProvider) Snapshot(ctx context.Context, q provider.Query) (*domain.Snapshot, error) {
	p.mu.Lock()
	gate, room, err := p.gate, p.room, p.err
	p.mu.Unlock()
	p.calls.Add(1)
	if gate != nil && (!q.Fresh || p.holdFresh) {
		<-gate
	}
	time.Sleep(p.delay)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if err != nil {
		return nil, err
	}
	d := q.From.Format("2006-01-02")
	if p.sectionErr != "" {
		return (&domain.Snapshot{
			Meta:   domain.Meta{Provider: p.name, From: d, To: q.To.Format("2006-01-02")},
			Errors: map[string]string{"timetable": p.sectionErr},
		}).Ensure(), nil
	}
	return (&domain.Snapshot{
		Meta: domain.Meta{Provider: p.name, From: d, To: q.To.Format("2006-01-02")},
		Lessons: []domain.Lesson{{ID: "1", Date: d, Start: "08:00",
			Subjects: []domain.Element{{Short: "MATH"}}, Rooms: []domain.Element{{Short: room}}}},
	}).Ensure(), nil
}

func (p *countingProvider) Who(context.Context, string) ([]domain.Lookup, error) { return nil, nil }

func setup(t *testing.T, providers map[string]*countingProvider) (*Service, *settings.Store) {
	t.Helper()
	store, err := settings.Open(filepath.Join(t.TempDir(), "s.json"))
	if err != nil {
		t.Fatal(err)
	}
	f := func(b settings.Backend) provider.Provider { return providers[b.Provider] }
	return New(store, f, events.NewBus(), slog.New(slog.NewTextHandler(io.Discard, nil))), store
}

func TestSnapshotIsCachedAndCoalesced(t *testing.T) {
	p := &countingProvider{name: "sample", delay: 20 * time.Millisecond, room: "R1"}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	q := svc.OverviewQuery(false)

	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() { defer wg.Done(); _, _ = svc.Snapshot(context.Background(), q) }()
	}
	wg.Wait()
	_, _ = svc.Snapshot(context.Background(), q)
	if n := p.calls.Load(); n != 1 {
		t.Errorf("provider called %d times, want 1", n)
	}
	q.Fresh = true
	_, _ = svc.Snapshot(context.Background(), q)
	if n := p.calls.Load(); n != 2 {
		t.Errorf("fresh query must bypass the cache (calls = %d)", n)
	}
}

func TestCancelledCallerDoesNotFailJoinedRequests(t *testing.T) {
	p := &countingProvider{name: "sample", delay: 50 * time.Millisecond}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	q := svc.OverviewQuery(false)

	ctx1, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _, _ = svc.Snapshot(ctx1, q) }()
	// let the first caller start the shared call, then abandon it
	time.Sleep(10 * time.Millisecond)
	cancel()

	snap, err := svc.Snapshot(context.Background(), q)
	<-done
	if err != nil {
		t.Fatalf("joined caller failed: %v", err)
	}
	if snap == nil || len(snap.Lessons) != 1 {
		t.Errorf("snapshot = %+v", snap)
	}
	if n := p.calls.Load(); n != 1 {
		t.Errorf("provider called %d times, want 1", n)
	}
}

func TestCacheHitKeepsTheLifetime(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	clock := time.Now()
	svc.now = func() time.Time { return clock }
	for range 3 {
		if _, err := svc.Overview(context.Background(), false); err != nil {
			t.Fatal(err)
		}
		clock = clock.Add(svc.ttl() / 2)
	}
	if n := p.calls.Load(); n != 2 {
		t.Errorf("provider called %d times, want 2", n)
	}
}

// A background refresh that takes longer than the lifetime of the cache must
// still notice that "Refresh now" was faster.
func TestEvictedWindowIsNotReplacedByAnOlderAnswer(t *testing.T) {
	gate := make(chan struct{})
	p := &countingProvider{name: "sample", room: "R1", gate: gate}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	var late atomic.Bool
	start := time.Now()
	svc.now = func() time.Time {
		if late.Load() {
			return start.Add(svc.ttl())
		}
		return start
	}
	ctx := context.Background()
	done := make(chan *domain.Snapshot, 1)
	go func() { snap, _ := svc.Overview(ctx, false); done <- snap }() // the slow background refresh
	for p.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	p.mu.Lock()
	p.room, p.gate = "R2", nil
	p.mu.Unlock()
	refreshed := make(chan error, 1)
	go func() { _, _, err := svc.Refresh(ctx, true); refreshed <- err }() // "Refresh now"
	select {
	case err := <-refreshed:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		close(gate)
		t.Fatal("refresh now waits for the background refresh, want its own call")
	}
	late.Store(true)
	week := start.AddDate(0, 0, 7)
	if _, err := svc.Snapshot(ctx, provider.Query{From: week, To: week}); err != nil { // evicts what has expired
		t.Fatal(err)
	}
	close(gate)
	if room := (<-done).Lessons[0].Rooms[0].Short; room != "R2" {
		t.Errorf("got room %s, want the newer R2", room)
	}
}

// The same when browsing would push the window out.
func TestBrowsingKeepsAWindowThatIsStillLoading(t *testing.T) {
	gate := make(chan struct{})
	p := &countingProvider{name: "sample", room: "R1", gate: gate}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	start := time.Now()
	load := func(i int, fresh bool) *domain.Snapshot {
		from := start.AddDate(0, 0, 7*i)
		snap, err := svc.Snapshot(context.Background(), provider.Query{From: from, To: from.AddDate(0, 0, 6), Fresh: fresh})
		if err != nil {
			t.Error(err)
			return nil
		}
		return snap
	}
	done := make(chan *domain.Snapshot, 1)
	go func() { done <- load(0, false) }()
	for p.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	p.mu.Lock()
	p.room, p.gate = "R2", nil
	p.mu.Unlock()
	load(0, true)
	for i := range maxCachedWindows + 1 {
		load(i+1, false)
	}
	close(gate)
	if snap := <-done; snap == nil || snap.Lessons[0].Rooms[0].Short != "R2" {
		t.Errorf("got %+v, want the newer R2", snap)
	}
	svc.mu.Lock()
	defer svc.mu.Unlock()
	if n := len(svc.cache); n > maxCachedWindows+1 {
		t.Errorf("got %d windows, want at most %d and the overview", n, maxCachedWindows)
	}
}

func TestCacheIsBounded(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	start := time.Date(2026, 10, 5, 8, 0, 0, 0, time.Local)
	clock := start
	svc.now = func() time.Time { return clock }
	// load reports whether the provider had to be asked
	load := func(q provider.Query) bool {
		t.Helper()
		clock = clock.Add(time.Second)
		before := p.calls.Load()
		if _, err := svc.Snapshot(context.Background(), q); err != nil {
			t.Fatal(err)
		}
		return p.calls.Load() > before
	}
	week := func(i int) provider.Query {
		from := start.AddDate(0, 0, 7*i)
		return provider.Query{From: from, To: from.AddDate(0, 0, 6)}
	}

	load(svc.OverviewQuery(false))
	for i := range maxCachedWindows {
		load(week(i))
	}
	if load(week(0)) {
		t.Error("week 0 was loaded again, want it cached")
	}
	load(week(maxCachedWindows)) // one too many: week 1 was not used for longest
	if n := len(svc.cache); n != maxCachedWindows+1 {
		t.Errorf("got %d windows, want %d and the overview", n, maxCachedWindows)
	}
	for _, c := range []struct {
		name string
		q    provider.Query
		want bool
	}{
		{"overview", svc.OverviewQuery(false), false},
		{"week 0", week(0), false},
		{"week 2", week(2), false},
		{"week 1", week(1), true},
	} {
		if got := load(c.q); got != c.want {
			t.Errorf("%s: loaded again = %v, want %v", c.name, got, c.want)
		}
	}

	clock = clock.Add(svc.ttl())
	load(week(100))
	if n := len(svc.cache); n != 1 {
		t.Errorf("got %d windows after the others expired, want 1", n)
	}
}

// hangingProvider answers only when its context ends.
type hangingProvider struct {
	countingProvider
	started chan struct{}
}

func (p *hangingProvider) Snapshot(ctx context.Context, _ provider.Query) (*domain.Snapshot, error) {
	close(p.started)
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestShutdownEndsRunningCalls(t *testing.T) {
	p := &hangingProvider{started: make(chan struct{})}
	store, err := settings.Open(filepath.Join(t.TempDir(), "s.json"))
	if err != nil {
		t.Fatal(err)
	}
	svc := New(store, func(settings.Backend) provider.Provider { return p }, events.NewBus(), slog.New(slog.NewTextHandler(io.Discard, nil)))
	done := make(chan error, 1)
	go func() { _, _, err := svc.Refresh(context.Background(), false); done <- err }()
	<-p.started

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := svc.Shutdown(ctx); err != nil {
		t.Fatalf("the call is still running: %v", err)
	}
	if err := <-done; err == nil {
		t.Error("got no error from the call that was ended")
	}
	if _, err := svc.Overview(context.Background(), true); provider.KindOf(err) != provider.KindCancelled {
		t.Errorf("got %v after the shutdown, want no new call", err)
	}
}

func TestShutdownDoesNotWaitForever(t *testing.T) {
	p := &countingProvider{name: "sample", delay: time.Second} // does not look at its context meanwhile
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	done := make(chan struct{})
	go func() { defer close(done); _, _, _ = svc.Refresh(context.Background(), false) }()
	for p.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if err := svc.Shutdown(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("got %v, want the end of the context", err)
	}
	<-done
}

// "Refresh now" during a background refresh, which may answer from the CLI's
// cache: it needs its own call, and the older answer must not come back.
func TestRefreshNowOvertakesTheBackgroundRefresh(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error  // of the background refresh
		days int32  // that pass before "Refresh now"
		want string // kind of the change it finds
	}{
		{"older data", nil, 0, changes.RoomChange},
		{"older failure", provider.Errorf(provider.KindUnreachable, "no connection"), 0, changes.RoomChange},
		{"older window", nil, 1, changes.LessonAdded}, // the lesson is on the window's first day
		{"older failure and window", provider.Errorf(provider.KindUnreachable, "no connection"), 1, changes.LessonAdded},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &countingProvider{name: "sample", room: "R1"}
			svc, _ := setup(t, map[string]*countingProvider{"sample": p})
			ctx := context.Background()
			if _, _, err := svc.Refresh(ctx, true); err != nil {
				t.Fatal(err)
			}
			var days atomic.Int32
			expired := time.Now().Add(svc.ttl())
			svc.now = func() time.Time { return expired.AddDate(0, 0, int(days.Load())) }

			p.mu.Lock()
			p.gate, p.err = make(chan struct{}), tc.err
			p.mu.Unlock()
			type result struct {
				diff []changes.Change
				err  error
			}
			background, joined := make(chan result, 1), make(chan result, 1)
			refresh := func(fresh bool, to chan result) {
				_, diff, err := svc.Refresh(ctx, fresh)
				to <- result{diff, err}
			}
			go refresh(false, background)
			for p.calls.Load() < 2 {
				time.Sleep(time.Millisecond)
			}

			days.Store(tc.days)
			p.mu.Lock()
			p.room, p.err = "R2", nil
			p.mu.Unlock()
			go refresh(true, joined)
			select {
			case r := <-joined:
				if r.err != nil || len(r.diff) != 1 || r.diff[0].Kind != tc.want {
					t.Errorf("refresh now: got %+v, want one %s", r, tc.want)
				}
			case <-time.After(5 * time.Second):
				close(p.gate)
				t.Fatal("refresh now waits for the background refresh, want its own call")
			}

			close(p.gate)
			if r := <-background; r.err != nil || len(r.diff) != 0 {
				t.Errorf("background refresh: got %+v, want no changes", r)
			}
			if st := svc.Status(); st.LastError != nil {
				t.Errorf("status: got error %+v, want none", st.LastError)
			}
			if snap, err := svc.Overview(ctx, false); err != nil || snap.Lessons[0].Rooms[0].Short != "R2" {
				t.Errorf("overview: got %+v, %v, want R2", snap, err)
			}
			snap, diff, err := svc.Refresh(ctx, false)
			if err != nil || len(diff) != 0 || snap.Lessons[0].Rooms[0].Short != "R2" {
				t.Errorf("next refresh: got %+v, %+v, %v, want R2 and no changes", snap, diff, err)
			}
			if n := p.calls.Load(); n != 3 {
				t.Errorf("provider called %d times, want 3", n)
			}
		})
	}
}

// Loading and storing the overview are two steps, and "Refresh now" can come in
// between.
func TestOlderAnswerIsStoredLate(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	ctx := context.Background()
	loaded, goOn := make(chan struct{}), make(chan struct{})
	first := true
	svc.now = func() time.Time {
		// Refresh reads the clock again, without the lock, once the data is there
		if p.calls.Load() == 1 && first && svc.mu.TryLock() {
			done := len(svc.cache) == 1
			svc.mu.Unlock()
			if done {
				first = false
				close(loaded)
				<-goOn
			}
		}
		return time.Now()
	}
	background := make(chan *domain.Snapshot, 1)
	go func() { snap, _, _ := svc.Refresh(ctx, false); background <- snap }()
	<-loaded
	p.mu.Lock()
	p.room = "R2"
	p.mu.Unlock()
	if _, _, err := svc.Refresh(ctx, true); err != nil {
		t.Fatal(err)
	}
	close(goOn)
	if snap := <-background; snap.Lessons[0].Rooms[0].Short != "R2" {
		t.Errorf("background refresh: got room %s, want the newer R2", snap.Lessons[0].Rooms[0].Short)
	}
	if _, diff, _ := svc.Refresh(ctx, false); len(diff) != 0 {
		t.Errorf("next refresh: got %+v, want no changes", diff)
	}
}

func TestAnswersWithTheNewProvider(t *testing.T) {
	for name, get := range map[string]func(*Service, context.Context) (*domain.Snapshot, error){
		"refresh": func(s *Service, ctx context.Context) (*domain.Snapshot, error) {
			snap, _, err := s.Refresh(ctx, true)
			return snap, err
		},
		"overview": func(s *Service, ctx context.Context) (*domain.Snapshot, error) { return s.Overview(ctx, true) },
	} {
		t.Run(name, func(t *testing.T) {
			sample := &countingProvider{name: "sample", gate: make(chan struct{}), holdFresh: true}
			cli := &countingProvider{name: "cli"}
			svc, store := setup(t, map[string]*countingProvider{"sample": sample, "cli": cli})
			done := make(chan *domain.Snapshot, 1)
			go func() { snap, _ := get(svc, context.Background()); done <- snap }()
			for sample.calls.Load() < 1 {
				time.Sleep(time.Millisecond)
			}
			if err := store.Patch(settings.Document{"backend": map[string]any{"provider": "cli"}}); err != nil {
				t.Fatal(err)
			}
			if _, err := svc.Overview(context.Background(), false); err != nil { // fills the cache
				t.Fatal(err)
			}
			close(sample.gate)
			if snap := <-done; snap.Meta.Provider != "cli" {
				t.Errorf("got data of %s, want cli", snap.Meta.Provider)
			}
			if n := cli.calls.Load(); n != 2 {
				t.Errorf("cli called %d times, want 2: a fresh request stays fresh", n)
			}
		})
	}
}

// The window can go back to one that is still cached and older than the
// overview, for example when "Look ahead" is changed back and forth.
func TestWindowChangedBack(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, store := setup(t, map[string]*countingProvider{"sample": p})
	ch, cancel := svc.Bus().Subscribe(20)
	defer cancel()
	for _, days := range []int{60, 7, 60} {
		if err := store.Patch(settings.Document{"backend": map[string]any{"daysAhead": days}}); err != nil {
			t.Fatal(err)
		}
		for len(ch) > 0 {
			<-ch
		}
		snap, _, err := svc.Refresh(context.Background(), false)
		if err != nil {
			t.Fatal(err)
		}
		if want := svc.OverviewQuery(false).To.Format("2006-01-02"); snap.Meta.To != want {
			t.Errorf("%d days: got a window up to %s, want %s", days, snap.Meta.To, want)
		}
		if len(ch) == 0 {
			t.Errorf("%d days: got no snapshot event", days)
		}
	}
}

// "Refresh now" may still run for a window that is no longer the current one.
func TestLateAnswerForAnotherWindow(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, store := setup(t, map[string]*countingProvider{"sample": p})
	ahead := func(days int) {
		t.Helper()
		if err := store.Patch(settings.Document{"backend": map[string]any{"daysAhead": days}}); err != nil {
			t.Fatal(err)
		}
	}
	refresh := func(fresh bool) string {
		snap, _, err := svc.Refresh(context.Background(), fresh)
		if err != nil {
			t.Error(err)
			return ""
		}
		return snap.Meta.To
	}
	ahead(60)
	want := refresh(false)
	ahead(7)
	p.gate, p.holdFresh = make(chan struct{}), true
	late := make(chan string, 1)
	go func() { late <- refresh(true) }()
	for p.calls.Load() < 2 {
		time.Sleep(time.Millisecond)
	}
	ahead(60)
	refresh(false) // from the cache
	close(p.gate)
	if got := <-late; got != want {
		t.Errorf("late answer: got a window up to %s, want %s", got, want)
	}
}

func TestRefreshNowWhileTheWindowChanges(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, store := setup(t, map[string]*countingProvider{"sample": p})
	ctx := context.Background()
	ahead := func(days int) {
		t.Helper()
		if err := store.Patch(settings.Document{"backend": map[string]any{"daysAhead": days}}); err != nil {
			t.Fatal(err)
		}
	}
	for _, days := range []int{30, 60} {
		ahead(days)
		if _, _, err := svc.Refresh(ctx, false); err != nil {
			t.Fatal(err)
		}
	}
	p.room, p.gate, p.holdFresh = "R2", make(chan struct{}), true
	done := make(chan struct{})
	go func() {
		defer close(done)
		snap, diff, err := svc.Refresh(ctx, true)
		if err != nil || len(diff) != 1 || snap.Lessons[0].Rooms[0].Short != "R2" {
			t.Errorf("refresh now: got %+v, %+v, %v, want R2 and one change", snap, diff, err)
		}
	}()
	for p.calls.Load() < 3 {
		time.Sleep(time.Millisecond)
	}
	ahead(30)
	if _, _, err := svc.Refresh(ctx, false); err != nil { // the background loop, from the cache
		t.Fatal(err)
	}
	close(p.gate)
	<-done
}

// The page that asked is gone, so nobody needs the data of the new source.
func TestNoCallOfTheNewProviderForACancelledRefresh(t *testing.T) {
	sample := &countingProvider{name: "sample", gate: make(chan struct{}), holdFresh: true}
	cli := &countingProvider{name: "cli"}
	svc, store := setup(t, map[string]*countingProvider{"sample": sample, "cli": cli})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { _, _, err := svc.Refresh(ctx, true); done <- err }()
	for sample.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	if err := store.Patch(settings.Document{"backend": map[string]any{"provider": "cli"}}); err != nil {
		t.Fatal(err)
	}
	cancel()
	close(sample.gate)
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Errorf("got %v, want the cancellation", err)
	}
	if n := cli.calls.Load(); n != 0 {
		t.Errorf("cli called %d times, want 0", n)
	}
}

func TestOlderSuccessKeepsTheErrorOfANewerCall(t *testing.T) {
	p := &countingProvider{name: "sample", gate: make(chan struct{})}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	background := make(chan error, 1)
	go func() { _, _, err := svc.Refresh(context.Background(), false); background <- err }()
	for p.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	p.mu.Lock()
	p.err = provider.Errorf(provider.KindUnreachable, "no connection")
	p.mu.Unlock()
	if _, _, err := svc.Refresh(context.Background(), true); err == nil {
		t.Fatal("refresh now: got no error")
	}
	close(p.gate)
	if err := <-background; err != nil {
		t.Fatal(err)
	}
	if svc.Status().LastError == nil {
		t.Error("the older answer hides the error of the newer call")
	}
}

func TestRequestJoinsAFreshCall(t *testing.T) {
	p := &countingProvider{name: "sample", delay: 50 * time.Millisecond}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	done := make(chan struct{})
	go func() { defer close(done); _, _ = svc.Overview(context.Background(), true) }()
	for p.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	if _, err := svc.Overview(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	<-done
	if n := p.calls.Load(); n != 1 {
		t.Errorf("provider called %d times, want 1", n)
	}
}

func TestRefreshDetectsChanges(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	ch, cancel := svc.Bus().Subscribe(10)
	defer cancel()

	if _, diff, err := svc.Refresh(context.Background(), true); err != nil || len(diff) != 0 {
		t.Fatalf("first refresh: diff=%v err=%v", diff, err)
	}
	p.mu.Lock()
	p.room = "R2"
	p.mu.Unlock()
	_, diff, err := svc.Refresh(context.Background(), true)
	if err != nil || len(diff) != 1 || diff[0].Kind != "room-change" {
		t.Fatalf("second refresh: diff=%v err=%v", diff, err)
	}
	var types []string
	for len(ch) > 0 {
		types = append(types, (<-ch).Type)
	}
	want := []string{"snapshot", "snapshot", "changes"}
	if len(types) != 3 || types[2] != want[2] {
		t.Errorf("events = %v, want %v", types, want)
	}
}

// A short failure of one section must neither report its lessons as dropped
// nor hide what changed meanwhile.
func TestRefreshComparesWithTheLastGoodTimetable(t *testing.T) {
	p := &countingProvider{name: "sample", room: "R1"}
	svc, store := setup(t, map[string]*countingProvider{"sample": p})
	refresh := func(room, sectionErr string) []changes.Change {
		t.Helper()
		p.mu.Lock()
		p.room, p.sectionErr = room, sectionErr
		p.mu.Unlock()
		_, diff, err := svc.Refresh(context.Background(), true)
		if err != nil {
			t.Fatal(err)
		}
		return diff
	}
	refresh("R1", "")
	if diff := refresh("R1", "HTTP 503"); len(diff) != 0 {
		t.Errorf("failed timetable: got %+v, want no changes", diff)
	}
	if diff := refresh("R2", ""); len(diff) != 1 || diff[0].Kind != changes.RoomChange {
		t.Errorf("recovery: got %+v, want the room change", diff)
	}

	// what changes while the detection is off is not reported later
	detect := func(on bool) {
		t.Helper()
		if err := store.Patch(settings.Document{"backend": map[string]any{"detectChanges": on}}); err != nil {
			t.Fatal(err)
		}
	}
	detect(false)
	if diff := refresh("R3", ""); len(diff) != 0 {
		t.Errorf("detection off: got %+v, want no changes", diff)
	}
	detect(true)
	if diff := refresh("R3", ""); len(diff) != 0 {
		t.Errorf("detection on again: got %+v, want no changes", diff)
	}
}

func TestSwitchingTheProviderReportsNoChanges(t *testing.T) {
	svc, store := setup(t, map[string]*countingProvider{
		"sample": {name: "sample", room: "R1"}, "cli": {name: "cli", room: "R2"},
	})
	if _, _, err := svc.Refresh(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if err := store.Patch(settings.Document{"backend": map[string]any{"provider": "cli"}}); err != nil {
		t.Fatal(err)
	}
	if _, diff, err := svc.Refresh(context.Background(), true); err != nil || len(diff) != 0 {
		t.Errorf("got %+v, %v, want no changes", diff, err)
	}
}

func TestRefreshErrorIsReported(t *testing.T) {
	p := &countingProvider{name: "sample", err: provider.Errorf(provider.KindLogin, "bad password")}
	svc, _ := setup(t, map[string]*countingProvider{"sample": p})
	if _, _, err := svc.Refresh(context.Background(), true); err == nil {
		t.Fatal("expected an error")
	}
	st := svc.Status()
	if st.LastError == nil || st.LastError.Kind != provider.KindLogin {
		t.Errorf("status = %+v", st)
	}
}

func TestRequestDoesNotJoinACallOfTheOldProvider(t *testing.T) {
	sample := &countingProvider{name: "sample", gate: make(chan struct{})}
	cli := &countingProvider{name: "cli", gate: make(chan struct{})}
	svc, store := setup(t, map[string]*countingProvider{"sample": sample, "cli": cli})
	overview := func(to chan *domain.Snapshot) {
		snap, _ := svc.Overview(context.Background(), false)
		to <- snap
	}
	old, first, second := make(chan *domain.Snapshot, 1), make(chan *domain.Snapshot, 1), make(chan *domain.Snapshot, 1)
	go overview(old)
	for sample.calls.Load() < 1 {
		time.Sleep(time.Millisecond)
	}
	if err := store.Patch(settings.Document{"backend": map[string]any{"provider": "cli"}}); err != nil {
		t.Fatal(err)
	}
	go overview(first)
	for deadline := time.Now().Add(5 * time.Second); cli.calls.Load() < 1; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			close(sample.gate)
			t.Fatal("the request waits for the old provider, want a call of the new one")
		}
	}
	// the end of the old call must not hide the new one from later requests
	close(sample.gate)
	time.Sleep(20 * time.Millisecond) // the old request cannot be seen waiting for the new source
	go overview(second)
	time.Sleep(20 * time.Millisecond) // nor this one; too short only makes the test pass
	close(cli.gate)
	for _, c := range []chan *domain.Snapshot{old, first, second} {
		if snap := <-c; snap.Meta.Provider != "cli" {
			t.Errorf("got data of %s, want cli", snap.Meta.Provider)
		}
	}
	if n := cli.calls.Load(); n != 1 {
		t.Errorf("cli called %d times, want 1", n)
	}
}

func TestSwitchingProviderClearsCache(t *testing.T) {
	sample := &countingProvider{name: "sample", room: "R1"}
	cli := &countingProvider{name: "cli", room: "R9"}
	svc, store := setup(t, map[string]*countingProvider{"sample": sample, "cli": cli})
	ch, cancel := svc.Bus().Subscribe(10)
	defer cancel()

	_, _ = svc.Overview(context.Background(), false)
	if err := store.Patch(settings.Document{"backend": map[string]any{"provider": "cli"}}); err != nil {
		t.Fatal(err)
	}
	snap, err := svc.Overview(context.Background(), false)
	if err != nil || snap.Meta.Provider != "cli" {
		t.Fatalf("snapshot from %v, err %v", snap.Meta.Provider, err)
	}
	if svc.Status().Provider != "cli" {
		t.Errorf("status provider = %s", svc.Status().Provider)
	}
	seenProvider := false
	for len(ch) > 0 {
		if (<-ch).Type == events.TypeProvider {
			seenProvider = true
		}
	}
	if !seenProvider {
		t.Error("no provider event")
	}
}
