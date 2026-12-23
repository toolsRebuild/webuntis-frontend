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

func TestLessonLosesItsSecondHalf(t *testing.T) {
	at := func(start, end, subj string) domain.Lesson {
		l := lesson("2026-10-05", start, subj, "AMB", "R101")
		l.End = end
		return l
	}
	other := at("08:55", "09:40", "REL")
	other.Date = "2026-10-06"
	moved := at("08:55", "09:40", "ART")
	moved.Rooms = []domain.Element{{Short: "R102"}}
	late := at("09:45", "10:30", "ART")
	late.Rooms = moved.Rooms
	gone := at("09:45", "10:30", "REL")
	gone.Date = other.Date
	math := at("08:00", "09:40", "MATH")
	for _, tc := range []struct {
		name string
		old  []domain.Lesson // besides the double lesson
		cur  []domain.Lesson
		want string
	}{
		{"to another lesson", nil, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:40", "REL")}, "lesson-dropped MATH 08:45-09:40, lesson-added REL 08:55-09:40"},
		{"to nobody, as on a day with short lessons", nil, []domain.Lesson{at("08:00", "08:45", "MATH"), at("09:40", "10:30", "REL")}, "lesson-added REL 09:40-10:30"},
		{"and there is a new one on another day", nil, []domain.Lesson{at("08:00", "08:45", "MATH"), other}, "lesson-added REL 08:55-09:40"},
		{"nothing, there is only a parallel one", nil, []domain.Lesson{at("08:00", "09:40", "MATH"), at("08:55", "09:40", "REL")}, "lesson-added REL 08:55-09:40"},
		{"nothing, the new one is in the first half", nil, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:00", "08:45", "REL")}, "lesson-added REL 08:00-08:45"},
		{"nothing, the one there only has another room", []domain.Lesson{at("08:55", "09:40", "ART")}, []domain.Lesson{at("08:00", "08:45", "MATH"), moved}, "room-change ART 08:55-09:40"},
		{"nothing, it only became two lessons", nil, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:40", "MATH")}, "lesson-added MATH 08:55-09:40"},
		{"nothing, the day has short lessons", []domain.Lesson{at("09:45", "10:30", "REL")}, []domain.Lesson{at("08:00", "09:10", "MATH"), at("09:15", "09:50", "REL")}, "lesson-added REL 09:15-09:50, lesson-dropped REL 09:45-10:30"},
		{"to one that got longer", []domain.Lesson{at("09:45", "10:30", "REL")}, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "10:30", "REL")}, "lesson-dropped MATH 08:45-09:40, lesson-added REL 08:55-10:30, lesson-dropped REL 09:45-10:30"},
		{"to one that came from later on the day", []domain.Lesson{at("11:00", "11:45", "REL")}, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:40", "REL")}, "lesson-dropped MATH 08:45-09:40, lesson-added REL 08:55-09:40, lesson-dropped REL 11:00-11:45"},
		{"to one that comes when a third one goes", []domain.Lesson{at("09:45", "10:30", "ART")}, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:50", "REL")}, "lesson-dropped MATH 08:45-09:40, lesson-added REL 08:55-09:50, lesson-dropped ART 09:45-10:30"},
		{"to one that is also there later, in another room", []domain.Lesson{at("09:45", "10:30", "ART")}, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:50", "ART"), late}, "lesson-dropped MATH 08:45-09:40, lesson-added ART 08:55-09:50, room-change ART 09:45-10:30"},
		{"to one that goes on another day", []domain.Lesson{gone}, []domain.Lesson{at("08:00", "08:45", "MATH"), at("08:55", "09:50", "REL")}, "lesson-dropped MATH 08:45-09:40, lesson-added REL 08:55-09:50, lesson-dropped REL 09:45-10:30"},
		{"nothing, a parallel one is gone as well", []domain.Lesson{at("08:55", "09:40", "REL")}, []domain.Lesson{at("08:00", "08:45", "MATH")}, "lesson-dropped REL 08:55-09:40"},
		{"nothing, it got longer", nil, []domain.Lesson{at("08:00", "10:30", "MATH"), at("08:55", "10:45", "REL")}, "lesson-added REL 08:55-10:45"},
		{"nothing, its end is not known", nil, []domain.Lesson{at("08:00", "", "MATH"), at("08:55", "09:40", "REL")}, "lesson-added REL 08:55-09:40"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			for _, c := range Diff(snap("2026-10-05", "2026-10-09", append(tc.old, math)...), snap("2026-10-05", "2026-10-09", tc.cur...)) {
				got = append(got, c.Kind+" "+c.Subject+" "+c.Start+"-"+c.End)
			}
			if s := strings.Join(got, ", "); s != tc.want {
				t.Errorf("got %q, want %q", s, tc.want)
			}
		})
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
	if Diff(nil, cur) != nil {
		t.Error("diff against nothing must be empty")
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
