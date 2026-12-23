package changes

import (
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/seesee010/webuntis-frontend/backend/internal/domain"
)

func lesson(date, start, subj, teacher, room string) domain.Lesson {
	return domain.Lesson{
		ID: date + start + subj, Date: date, Start: start,
		Subjects: []domain.Element{{Short: subj}},
		Teachers: []domain.Element{{Short: teacher}},
		Rooms:    []domain.Element{{Short: room}},
	}
}

func snap(from, to string, ls ...domain.Lesson) *domain.Snapshot {
	return &domain.Snapshot{Meta: domain.Meta{From: from, To: to}, Lessons: ls}
}

// Diff lists the changes between two snapshots.
func Diff(old, cur *domain.Snapshot) []Change {
	var b Baseline
	b.Advance(old)
	return b.Advance(cur)
}

func kinds(cs []Change) map[string]Change {
	m := map[string]Change{}
	for _, c := range cs {
		m[c.Kind] = c
	}
	return m
}

func TestLessonChanges(t *testing.T) {
	old := snap("2026-10-05", "2026-10-09",
		lesson("2026-10-05", "08:00", "MATH", "AMB", "R101"),
		lesson("2026-10-05", "09:00", "ENG", "BRO", "R101"),
		lesson("2026-10-06", "08:00", "GER", "CAS", "R101"),
		lesson("2026-10-06", "09:00", "HIST", "DUN", "R101"),
		lesson("2026-10-07", "08:00", "ART", "HOL", "ARTS"),
	)
	cancelled := lesson("2026-10-05", "08:00", "MATH", "AMB", "R101")
	cancelled.Cancelled = true
	cur := snap("2026-10-05", "2026-10-09",
		cancelled,
		lesson("2026-10-05", "09:00", "ENG", "IVE", "R101"),
		lesson("2026-10-06", "08:00", "GER", "CAS", "AULA"),
		lesson("2026-10-07", "08:00", "ART", "HOL", "ARTS"),
		lesson("2026-10-08", "14:00", "CS", "GRE", "CS2"),
	)
	got := kinds(Diff(old, cur))
	if len(got) != 5 {
		t.Fatalf("changes = %+v", Diff(old, cur))
	}
	if got[Substitution].Detail != "BRO → IVE" {
		t.Errorf("substitution = %+v", got[Substitution])
	}
	if got[RoomChange].Detail != "R101 → AULA" {
		t.Errorf("room change = %+v", got[RoomChange])
	}
	if got[Cancelled].Subject != "MATH" || got[LessonDropped].Subject != "HIST" || got[LessonAdded].Subject != "CS" {
		t.Errorf("changes = %+v", got)
	}
}

// The frontend filters by the subjects, which Subject alone does not allow: a
// filter can name a subject by its long name.
func TestChangesCarryTheirSubjects(t *testing.T) {
	subjects := []domain.Element{{Short: "MATH", Long: "Mathematics"}}
	l := lesson("2026-10-05", "08:00", "MATH", "AMB", "R101")
	l.Subjects = subjects
	full := snap("2026-10-05", "2026-10-09", l)
	full.Exams = []domain.Exam{{ID: "e", Date: "2026-10-06", Subjects: subjects}}
	full.Homework = []domain.Homework{{ID: "h", Date: "2026-10-06", Subjects: subjects}}
	empty := snap("2026-10-05", "2026-10-09")

	got := append(Diff(empty, full), Diff(full, empty)...)
	if len(got) != 5 {
		t.Fatalf("changes = %+v, want 5", got)
	}
	for _, c := range got {
		if len(c.Subjects) != 1 || c.Subjects[0] != subjects[0] {
			t.Errorf("%s: got subjects %+v, want %+v", c.Kind, c.Subjects, subjects)
		}
	}
}

// With an info text a cancellation is a new lesson that is cancelled.
func TestChangesCarryTheStateOfTheLesson(t *testing.T) {
	l := lesson("2026-10-05", "08:00", "MATH", "AMB", "R101")
	l.End = "08:50"
	gone := l
	gone.Cancelled, gone.Removed, gone.Info = true, true, "Training course"
	planned, cancelled := snap("2026-10-05", "2026-10-09", l), snap("2026-10-05", "2026-10-09", gone)
	got := kinds(Diff(planned, cancelled))
	if c := got[LessonAdded]; !c.Cancelled || !c.Removed || c.End != "08:50" {
		t.Errorf("added: got %+v, want it cancelled and removed, until 08:50", c)
	}
	if c := got[LessonDropped]; c.Cancelled || c.Removed {
		t.Errorf("dropped: got %+v, want the state it had", c)
	}
	// and the other way round, once the lesson takes place after all
	if c := kinds(Diff(cancelled, planned))[LessonDropped]; !c.Cancelled || !c.Removed || c.End != "08:50" {
		t.Errorf("dropped: got %+v, want it cancelled and removed, until 08:50", c)
	}
}

func TestAddedAndDroppedLessonsCarryTheirTime(t *testing.T) {
	at := func(date, start, end, subj string) domain.Lesson {
		l := lesson(date, start, subj, "AMB", "R101")
		l.End = end
		return l
	}
	mon := func(start, end, subj string) domain.Lesson { return at("2026-10-05", start, end, subj) }
	cancelled := mon("08:55", "09:40", "ENG")
	cancelled.Cancelled = true
	trip := mon("09:00", "09:30", "")
	trip.Subjects, trip.Info, trip.Removed = nil, "Trip", true
	old := []domain.Lesson{trip, mon("08:00", "09:40", "MATH"), mon("09:45", "10:30", "ART"), at("2026-10-06", "08:55", "09:40", "GEO")}
	cur := []domain.Lesson{mon("08:00", "08:55", "MATH"), mon("08:55", "09:45", "REL"), cancelled, at("2026-10-06", "08:55", "09:40", "GEO")}
	text := func(slots []Slot) string {
		var parts []string
		for _, s := range slots {
			text := s.Subject + " " + s.Start + "-" + s.End
			if s.Cancelled {
				text += " cancelled"
			}
			if s.Removed {
				text += " removed"
			}
			if s.Subject != "Trip" && (len(s.Subjects) != 1 || s.Subjects[0].Short != s.Subject) {
				t.Errorf("%s has the subjects %v", text, s.Subjects)
			}
			parts = append(parts, text)
		}
		return strings.Join(parts, ", ")
	}
	want := map[string][2]string{
		"lesson-added REL":    {"Trip 09:00-09:30 removed, MATH 08:00-09:40", "REL 08:55-09:45, ENG 08:55-09:40 cancelled"},
		"lesson-added ENG":    {"Trip 09:00-09:30 removed, MATH 08:00-09:40", "REL 08:55-09:45, ENG 08:55-09:40 cancelled"},
		"lesson-dropped ART":  {"ART 09:45-10:30", ""},
		"lesson-dropped Trip": {"Trip 09:00-09:30 removed, MATH 08:00-09:40", "REL 08:55-09:45, ENG 08:55-09:40 cancelled"},
	}
	got := map[string][2]string{}
	for _, c := range Diff(snap("2026-10-05", "2026-10-09", old...), snap("2026-10-05", "2026-10-09", cur...)) {
		got[c.Kind+" "+c.Subject] = [2]string{text(c.Before), text(c.Now)}
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got  %q\nwant %q", got, want)
	}
}

func TestOnlyOverlappingDaysCompare(t *testing.T) {
	old := snap("2026-10-05", "2026-10-06", lesson("2026-10-05", "08:00", "MATH", "AMB", "R101"))
	cur := snap("2026-10-06", "2026-10-07", lesson("2026-10-07", "08:00", "ENG", "BRO", "R101"))
	if cs := Diff(old, cur); len(cs) != 0 {
		t.Errorf("moving the window reported changes: %+v", cs)
	}
}

func TestSlidingWindowDoesNotAddExamsOrHomework(t *testing.T) {
	// the window moves forward one day; the exam at the new far edge and the
	// homework that came into view with it were in WebUntis all along
	old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
		Exams:    []domain.Exam{{ID: "1", Date: "2026-10-31", Name: "Test", Subjects: []domain.Element{{Short: "MATH"}}}},
		Homework: []domain.Homework{{ID: "h1", Date: "2026-09-25", DueDate: "2026-10-31", Text: "Read"}},
	}
	cur := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-02", To: "2026-11-01"},
		Exams:    []domain.Exam{{ID: "1", Date: "2026-10-31", Name: "Test", Subjects: []domain.Element{{Short: "MATH"}}}, {ID: "2", Date: "2026-11-01", Name: "Quiz", Subjects: []domain.Element{{Short: "ENG"}}}},
		Homework: []domain.Homework{{ID: "h1", Date: "2026-09-25", DueDate: "2026-10-31", Text: "Read"}, {ID: "h2", Date: "2026-09-28", DueDate: "2026-11-01", Text: "Write"}},
	}
	if cs := Diff(old, cur); len(cs) != 0 {
		t.Errorf("sliding window reported changes: %+v", cs)
	}

	// but a real new exam inside the shared days is still reported
	cur.Exams = append(cur.Exams, domain.Exam{ID: "3", Date: "2026-10-20", Name: "Real", Subjects: []domain.Element{{Short: "CS"}}})
	got := kinds(Diff(old, cur))
	if got[ExamAdded].Detail != "Real" {
		t.Errorf("missing the new exam: %+v", Diff(old, cur))
	}

	// homework given on a shared day is new even when it is due after the
	// window ends, which is how the CLI selects it
	cur.Homework = append(cur.Homework, domain.Homework{ID: "h3", Date: "2026-10-20", DueDate: "2026-11-15", Text: "Revise"})
	if got := kinds(Diff(old, cur)); got[HomeworkAdded].Detail != "Revise" {
		t.Errorf("missing homework given inside the shared days: %+v", Diff(old, cur))
	}

	// an exam removed from a shared day while the window slides is reported
	old.Exams = append(old.Exams, domain.Exam{ID: "4", Date: "2026-10-15", Name: "Gone", Subjects: []domain.Element{{Short: "GEO"}}})
	if got := kinds(Diff(old, cur)); got[ExamRemoved].Detail != "Gone" {
		t.Errorf("missing the removed exam: %+v", Diff(old, cur))
	}
}

func TestExamMovedOntoNewDayIsAddedToo(t *testing.T) {
	math := []domain.Element{{Short: "MATH"}}
	for _, tc := range []struct {
		name   string
		oldID  string
		newID  string
		reason string
	}{
		{"same ID", "1", "1", "WebUntis kept the ID"},
		{"new ID", "h-1020", "h-1101", "the CLI's fallback ID hashes the date"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
				Exams: []domain.Exam{{ID: tc.oldID, Date: "2026-10-20", Name: "T", Subjects: math}},
			}
			cur := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-02", To: "2026-11-01"},
				Exams: []domain.Exam{{ID: tc.newID, Date: "2026-11-01", Name: "T", Subjects: math}},
			}
			got := kinds(Diff(old, cur))
			if got[ExamRemoved].Date != "2026-10-20" || got[ExamAdded].Date != "2026-11-01" {
				t.Errorf("moved exam (%s): want removed 10-20 and added 11-01, got %+v", tc.reason, Diff(old, cur))
			}
		})
	}
}

func TestRemovedExamDoesNotAddAnotherAtTheEdge(t *testing.T) {
	// one exam gone from a shared day explains at most one exam at the edge,
	// and only one with its ID or its subject and name
	old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
		Exams: []domain.Exam{{ID: "1", Date: "2026-10-20", Name: "T", Subjects: []domain.Element{{Short: "MATH"}}}},
	}
	cur := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-02", To: "2026-11-01"},
		Exams: []domain.Exam{
			{ID: "2", Date: "2026-11-01", Name: "Quiz", Subjects: []domain.Element{{Short: "ENG"}}},
			{ID: "3", Date: "2026-11-01", Name: "T", Subjects: []domain.Element{{Short: "MATH"}}},
			{ID: "4", Date: "2026-11-01", Name: "T", Subjects: []domain.Element{{Short: "MATH"}}, Start: "10:00"},
		},
	}
	var added []string
	for _, c := range Diff(old, cur) {
		if c.Kind == ExamAdded {
			added = append(added, c.Ref)
		}
	}
	if len(added) != 1 || added[0] != "3" {
		t.Errorf("want only exam 3 added, got %v", added)
	}
}

func TestExamMovedWithinSharedDaysIsNotMovedToTheEdge(t *testing.T) {
	// T moved from 10-20 to 10-25. The T at the new edge was in WebUntis all
	// along, so it must not be reported as the moved one.
	math := []domain.Element{{Short: "MATH"}}
	old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
		Exams: []domain.Exam{{ID: "a", Date: "2026-10-20", Name: "T", Subjects: math}},
	}
	cur := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-02", To: "2026-11-01"},
		Exams: []domain.Exam{
			{ID: "b", Date: "2026-10-25", Name: "T", Subjects: math},
			{ID: "c", Date: "2026-11-01", Name: "T", Subjects: math},
		},
	}
	var added []string
	for _, c := range Diff(old, cur) {
		if c.Kind == ExamAdded {
			added = append(added, c.Date)
		}
	}
	if len(added) != 1 || added[0] != "2026-10-25" {
		t.Errorf("want only 10-25 added, got %v", added)
	}
}

func TestOnlyUndatedHomeworkIsAlwaysCompared(t *testing.T) {
	old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
		Lessons: []domain.Lesson{{ID: "l1", Start: "08:00", Subjects: []domain.Element{{Short: "MATH"}}}},
		Exams:   []domain.Exam{{ID: "1", Name: "T", Subjects: []domain.Element{{Short: "MATH"}}}},
	}
	cur := &domain.Snapshot{Meta: old.Meta,
		Homework: []domain.Homework{{ID: "h1", Text: "Read"}},
	}
	got := Diff(old, cur)
	if len(got) != 1 || got[0].Kind != HomeworkAdded {
		t.Errorf("want only the undated homework, got %+v", got)
	}
}

func TestExamsHomeworkMessages(t *testing.T) {
	old := &domain.Snapshot{Meta: domain.Meta{From: "2026-10-01", To: "2026-10-31"},
		Exams:    []domain.Exam{{ID: "1", Date: "2026-10-09", Name: "Test", Subjects: []domain.Element{{Short: "MATH"}}}},
		Homework: []domain.Homework{{ID: "h1"}},
		Messages: []domain.Message{{ID: "m1"}},
	}
	cur := &domain.Snapshot{Meta: old.Meta,
		Exams:    []domain.Exam{{ID: "2", Date: "2026-10-12", Name: "Quiz", Subjects: []domain.Element{{Short: "ENG"}}}},
		Homework: []domain.Homework{{ID: "h1"}, {ID: "h2", Text: "Read"}},
		Messages: []domain.Message{{ID: "m1"}, {ID: "m2", Subject: "Hi"}},
	}
	got := kinds(Diff(old, cur))
	for _, k := range []string{ExamAdded, ExamRemoved, HomeworkAdded, MessageNew} {
		if _, ok := got[k]; !ok {
			t.Errorf("missing %s in %+v", k, got)
		}
	}
	if got := new(Baseline).Advance(cur); len(got) != 0 {
		t.Errorf("diff against nothing must be empty, got %+v", got)
	}
}

// A section untis could not load is empty, which is not a change.
func TestFailedSectionsAreNotCompared(t *testing.T) {
	full := func(from, to string) *domain.Snapshot {
		s := snap(from, to, lesson("2026-10-07", "08:00", "MATH", "AMB", "R101"))
		s.Exams = []domain.Exam{{ID: "e1", Date: "2026-10-08", Name: "Test"}}
		s.Homework = []domain.Homework{{ID: "h1", Date: "2026-10-06"}}
		s.Messages = []domain.Message{{ID: "m1"}}
		return s
	}
	failed := func(from, to string) *domain.Snapshot {
		s := snap(from, to)
		s.Errors = map[string]string{"timetable": "503", "exams": "503", "homework": "503", "messages": "503"}
		return s
	}

	t.Run("after a good refresh", func(t *testing.T) {
		var b Baseline
		b.Advance(full("2026-10-05", "2026-10-09"))
		if got := b.Advance(failed("2026-10-05", "2026-10-09")); len(got) != 0 {
			t.Errorf("failure: got %+v, want no changes", got)
		}
		back := full("2026-10-05", "2026-10-09")
		back.Lessons[0].Cancelled = true
		if got := b.Advance(back); len(got) != 1 || got[0].Kind != Cancelled {
			t.Errorf("recovery: got %+v, want only the lesson cancelled meanwhile", got)
		}
	})
	t.Run("on the first refresh", func(t *testing.T) {
		var b Baseline
		b.Advance(failed("2026-10-05", "2026-10-09"))
		if got := b.Advance(full("2026-10-05", "2026-10-09")); len(got) != 0 {
			t.Errorf("recovery: got %+v, want no changes", got)
		}
	})
	t.Run("while the window moves", func(t *testing.T) {
		// 10-10 came into view during the failure, so it was never seen
		var b Baseline
		b.Advance(full("2026-10-05", "2026-10-09"))
		b.Advance(failed("2026-10-06", "2026-10-10"))
		back := full("2026-10-06", "2026-10-10")
		back.Lessons = append(back.Lessons, lesson("2026-10-10", "08:00", "ENG", "BRO", "R101"))
		if got := b.Advance(back); len(got) != 0 {
			t.Errorf("recovery: got %+v, want no changes", got)
		}
	})
	t.Run("next to a healthy section", func(t *testing.T) {
		var b Baseline
		b.Advance(full("2026-10-05", "2026-10-09"))
		cur := full("2026-10-05", "2026-10-09")
		cur.Lessons, cur.Errors = nil, map[string]string{"timetable": "503"}
		cur.Messages = append(cur.Messages, domain.Message{ID: "m2"})
		if got := b.Advance(cur); len(got) != 1 || got[0].Ref != "m2" {
			t.Errorf("got %+v, want only the new message", got)
		}
	})
}

// When /api/exams fails, the CLI derives the exams from the timetable, without
// their names and without an error.
func TestSourcesAreNotComparedWithEachOther(t *testing.T) {
	math := []domain.Element{{Short: "MATH"}}
	api := func(rooms string) *domain.Snapshot {
		s := snap("2026-10-05", "2026-10-09", lesson("2026-10-07", "08:00", "MATH", "AMB", rooms))
		s.Exams = []domain.Exam{{ID: "1", Date: "2026-10-07", Name: "Test 1", Subjects: math}}
		s.Meta.TimetableBy, s.Meta.ExamsBy = "rest_v1", "api"
		return s
	}
	fallback := snap("2026-10-05", "2026-10-09")
	fallback.Exams = []domain.Exam{{ID: "x", Date: "2026-10-07", Subjects: math}}
	fallback.Meta.TimetableBy, fallback.Meta.ExamsBy = "jsonrpc", "timetable_fallback"

	var b Baseline
	b.Advance(api("R101"))
	if got := b.Advance(fallback); len(got) != 0 {
		t.Errorf("fallback: got %+v, want no changes", got)
	}
	if got := b.Advance(api("AULA")); len(got) != 1 || got[0].Kind != RoomChange {
		t.Errorf("recovery: got %+v, want only the room change made meanwhile", got)
	}
}

// A baseline of the second source from the last failure may be days old.
func TestNextFailureDoesNotRepeatChanges(t *testing.T) {
	from := func(source, room string) *domain.Snapshot {
		s := snap("2026-10-05", "2026-10-09", lesson("2026-10-07", "08:00", "MATH", "AMB", room))
		s.Exams = []domain.Exam{{ID: room, Date: "2026-10-08", Name: room}}
		s.Meta.TimetableBy, s.Meta.ExamsBy = "rest_v1", "api"
		if source == "second" {
			s.Meta.TimetableBy, s.Meta.ExamsBy = "jsonrpc", "timetable_fallback"
		}
		return s
	}
	var b Baseline
	for i, step := range []struct {
		source, room string
		want         int
	}{
		{"first", "R1", 0},
		{"second", "R1", 0},
		{"second", "R2", 3}, // room, exam removed, exam added
		{"first", "R3", 3},
		{"second", "R3", 0},
	} {
		if got := b.Advance(from(step.source, step.room)); len(got) != step.want {
			t.Errorf("step %d: got %+v, want %d changes", i, got, step.want)
		}
	}
}

func TestDerivedExamsBelongToTheirTimetable(t *testing.T) {
	from := func(timetable string, exams ...domain.Exam) *domain.Snapshot {
		s := snap("2026-10-05", "2026-10-09")
		s.Exams, s.Meta.TimetableBy, s.Meta.ExamsBy = exams, timetable, "timetable_fallback"
		return s
	}
	exam := domain.Exam{ID: "1", Date: "2026-10-07"}
	var b Baseline
	for _, s := range []*domain.Snapshot{from("rest_v1", exam), from("jsonrpc"), from("rest_v1", exam)} {
		if got := b.Advance(s); len(got) != 0 {
			t.Errorf("%s: got %+v, want no changes", s.Meta.TimetableBy, got)
		}
	}
}

func TestDerivedExamsAreNotRepeated(t *testing.T) {
	from := func(timetable, date string) *domain.Snapshot {
		s := snap("2026-10-05", "2026-10-09")
		s.Exams = []domain.Exam{{ID: date, Date: date}}
		s.Meta.TimetableBy, s.Meta.ExamsBy = timetable, "timetable_fallback"
		return s
	}
	var b Baseline
	b.Advance(from("rest_v1", "2026-10-07"))
	b.Advance(from("jsonrpc", "2026-10-07"))
	if got := b.Advance(from("rest_v1", "2026-10-08")); len(got) != 2 {
		t.Errorf("got %+v, want the old exam removed and the new one added", got)
	}
	if got := b.Advance(from("jsonrpc", "2026-10-08")); len(got) != 0 {
		t.Errorf("next failure: got %+v, want no changes", got)
	}
}

func TestExamAddedWhileTheEndpointIsDown(t *testing.T) {
	from := func(source string, exams ...domain.Exam) *domain.Snapshot {
		s := snap("2026-10-05", "2026-10-09")
		s.Exams, s.Meta.TimetableBy, s.Meta.ExamsBy = exams, "rest_v1", source
		return s
	}
	var b Baseline
	b.Advance(from("api"))
	b.Advance(from("timetable_fallback"))
	if got := b.Advance(from("api", domain.Exam{ID: "1", Date: "2026-10-07", Name: "Test 1"})); len(got) != 1 {
		t.Errorf("got %+v, want the exam added meanwhile", got)
	}
}

func TestSnapshotFromTheCacheHasNoChanges(t *testing.T) {
	s := snap("2026-10-05", "2026-10-09",
		lesson("2026-10-07", "08:00", "PE", "AMB", "GYM1"), lesson("2026-10-07", "08:00", "PE", "BRO", "GYM2"))
	var b Baseline
	b.Advance(s)
	if got := b.Advance(s); len(got) != 0 {
		t.Errorf("got %+v, want no changes", got)
	}
}

// Parallel groups share date, start and subject. Only the group that changes
// may be reported, whatever the order of the lessons.
func TestParallelLessonsWithTheSameSubject(t *testing.T) {
	group := func(class, teacher, room string) domain.Lesson {
		l := lesson("2026-10-05", "08:00", "PE", teacher, room)
		l.Classes = []domain.Element{{Short: class}}
		l.ID = class + "-" + teacher // made up from both, like a grid lesson's
		return l
	}
	cancelled := func(l domain.Lesson) domain.Lesson {
		l.Cancelled = true
		return l
	}
	twoClasses := []domain.Lesson{group("1A", "AMB", "GYM1"), group("1B", "BRO", "GYM2")}
	oneClass := []domain.Lesson{group("3A", "AMB", "GYM1"), group("3A", "BRO", "GYM2")}
	for _, c := range []struct {
		name     string
		old, cur []domain.Lesson
		want     []Change
	}{
		{"unchanged", twoClasses, twoClasses, nil},
		{"cancelled", twoClasses, []domain.Lesson{twoClasses[0], cancelled(twoClasses[1])},
			[]Change{{Kind: Cancelled, Ref: "1B-BRO"}}},
		{"substituted", twoClasses, []domain.Lesson{twoClasses[0], group("1B", "IVE", "GYM2")},
			[]Change{{Kind: Substitution, Detail: "BRO → IVE", Ref: "1B-IVE"}}},
		{"room change", twoClasses, []domain.Lesson{twoClasses[0], group("1B", "BRO", "AULA")},
			[]Change{{Kind: RoomChange, Detail: "GYM2 → AULA", Ref: "1B-BRO"}}},
		{"dropped", twoClasses, twoClasses[:1],
			[]Change{{Kind: LessonDropped, Ref: "1B-BRO"}}},
		{"added", twoClasses, append([]domain.Lesson{group("1C", "CAS", "GYM3")}, twoClasses...),
			[]Change{{Kind: LessonAdded, Ref: "1C-CAS"}}},
		{"one class, room change", oneClass, []domain.Lesson{oneClass[0], group("3A", "BRO", "AULA")},
			[]Change{{Kind: RoomChange, Detail: "GYM2 → AULA", Ref: "3A-BRO"}}},
		// both lessons then have BRO's ID, class and teacher
		{"one class, covered by the other teacher", oneClass, []domain.Lesson{group("3A", "BRO", "GYM1"), oneClass[1]},
			[]Change{{Kind: Substitution, Detail: "AMB → BRO", Ref: "3A-BRO"}}},
	} {
		for i := range c.want {
			c.want[i].Date, c.want[i].Start, c.want[i].Subject = "2026-10-05", "08:00", "PE"
		}
		reversed := slices.Clone(c.cur)
		slices.Reverse(reversed)
		for order, cur := range map[string][]domain.Lesson{"in order": c.cur, "reversed": reversed} {
			got := Diff(snap("2026-10-05", "2026-10-09", c.old...), snap("2026-10-05", "2026-10-09", cur...))
			for i := range got { // see TestChangesCarryTheirSubjects and the test after it for these
				got[i].Subjects, got[i].Cancelled = nil, false
			}
			if !reflect.DeepEqual(got, c.want) {
				t.Errorf("%s, %s: got %+v, want %+v", c.name, order, got, c.want)
			}
		}
	}
}

// Without anything else in common, the ID and then the classes tell which group
// is which.
func TestPairingUsesIDAndClasses(t *testing.T) {
	pe := func(id, class, teacher, room string) domain.Lesson {
		l := lesson("2026-10-05", "08:00", "PE", teacher, room)
		l.ID, l.Classes = id, []domain.Element{{Short: class}}
		return l
	}
	for _, c := range []struct {
		name     string
		old, cur []domain.Lesson
		want     []string
	}{
		{"ID", []domain.Lesson{pe("1", "3A", "AMB", "GYM1"), pe("2", "3A", "BRO", "GYM2")},
			[]domain.Lesson{pe("1", "3A", "BRO", "GYM2"), pe("2", "3A", "AMB", "GYM1")}, []string{"AMB → BRO", "BRO → AMB"}},
		{"classes", []domain.Lesson{pe("a", "1A", "AMB", "GYM1"), pe("b", "1B", "BRO", "GYM2")},
			[]domain.Lesson{pe("c", "1B", "IVE", "GYM3"), pe("d", "1A", "JON", "GYM4")}, []string{"BRO → IVE", "AMB → JON"}},
		{"teachers", []domain.Lesson{pe("a", "3A", "AMB", "GYM1"), pe("b", "3A", "BRO", "GYM2")},
			[]domain.Lesson{pe("c", "3A", "BRO", "GYM1"), pe("d", "3A", "AMB", "GYM2")}, []string{"GYM2 → GYM1", "GYM1 → GYM2"}},
	} {
		var got []string
		for _, ch := range Diff(snap("2026-10-05", "2026-10-09", c.old...), snap("2026-10-05", "2026-10-09", c.cur...)) {
			got = append(got, ch.Detail)
		}
		if !slices.Equal(got, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

// The lesson that replaces a cancelled one can look more like the old lesson
// than the cancelled one does, whose teacher is struck out.
func TestCancelledNextToItsReplacement(t *testing.T) {
	pe := func(room string, teacher domain.Element) domain.Lesson {
		l := lesson("2026-10-05", "08:00", "PE", "", room)
		l.ID, l.Teachers = "planned", []domain.Element{teacher}
		return l
	}
	old := pe("GYM1", domain.Element{Short: "AMB"})
	gone := pe("GYM1", domain.Element{Short: "AMB", Status: "REMOVED"})
	gone.Cancelled = true
	for name, extra := range map[string]domain.Lesson{
		"other teacher": pe("GYM1", domain.Element{Short: "BRO", Status: "ADDED", Replaces: "AMB"}),
		"other room":    pe("GYM2", domain.Element{Short: "AMB"}),
	} {
		for _, cur := range [][]domain.Lesson{{gone, extra}, {extra, gone}} {
			var got []string
			for _, c := range Diff(snap("2026-10-05", "2026-10-09", old), snap("2026-10-05", "2026-10-09", cur...)) {
				got = append(got, c.Kind)
			}
			if !slices.Contains(got, Cancelled) {
				t.Errorf("%s: got %v, want %s among them", name, got, Cancelled)
			}
		}
	}
}

func TestEachLessonIsPairedOnce(t *testing.T) {
	pe := func(id, class, teacher, room string) domain.Lesson {
		l := lesson("2026-10-05", "08:00", "PE", teacher, room)
		l.ID, l.Classes = id, []domain.Element{{Short: class}}
		return l
	}
	a, b := pe("1", "3A", "AMB", "GYM1"), pe("2", "3A", "BRO", "GYM2")
	moved := pe("3", "3B", "AMB", "GYM1") // only the class of the first group changed
	if got := Diff(snap("2026-10-05", "2026-10-09", a, b), snap("2026-10-05", "2026-10-09", moved, b)); len(got) != 0 {
		t.Errorf("got %+v, want no changes", got)
	}
}

func TestDroppedLessonsKeepTheirOrder(t *testing.T) {
	var lessons []domain.Lesson
	for _, subj := range []string{"RK", "ETH", "EV", "ISL"} {
		lessons = append(lessons, lesson("2026-10-05", "08:00", subj, "AMB", "R101"))
	}
	for range 20 {
		var got []string
		for _, c := range Diff(snap("2026-10-05", "2026-10-09", lessons...), snap("2026-10-05", "2026-10-09")) {
			got = append(got, c.Subject)
		}
		if want := []string{"RK", "ETH", "EV", "ISL"}; !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
}
