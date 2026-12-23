// Package changes compares two snapshots and lists what changed, the way
// `untis --changes` does: cancellations, substitutions, room changes,
// removed or added lessons, new or removed exams and new homework.
package changes

import (
	"sort"
	"strings"

	"github.com/seesee010/webuntis-frontend/backend/internal/domain"
)

// Kinds of changes.
const (
	Cancelled     = "cancelled"
	Substitution  = "substitution"
	RoomChange    = "room-change"
	Removed       = "removed"
	LessonAdded   = "lesson-added"
	LessonDropped = "lesson-dropped"
	ExamAdded     = "exam-added"
	ExamRemoved   = "exam-removed"
	HomeworkAdded = "homework-added"
	MessageNew    = "message-new"
)

// Change is one difference between two snapshots.
type Change struct {
	Kind    string `json:"kind"`
	Date    string `json:"date,omitempty"`
	Start   string `json:"start,omitempty"`
	End     string `json:"end,omitempty"` // of a lesson
	Subject string `json:"subject,omitempty"`
	Detail  string `json:"detail,omitempty"`
	Ref     string `json:"ref,omitempty"` // ID of the lesson, exam, homework or message
	// What the frontend's filters look at: the subjects and the state of the
	// lesson, exam or homework. Subject has only the codes, or the info text of
	// an event.
	Subjects  []domain.Element `json:"subjects,omitempty"`
	Cancelled bool             `json:"cancelled,omitempty"`
	Removed   bool             `json:"removed,omitempty"`
	// What the timetable had and has in the time of an added or dropped lesson,
	// that lesson included. It shows what a lesson replaces, which can differ
	// for each filter.
	Before []Slot `json:"before,omitempty"`
	Now    []Slot `json:"now,omitempty"`
}

// Slot is a lesson in Change.Before or Change.Now.
type Slot struct {
	Start     string           `json:"start"`
	End       string           `json:"end"`
	Subject   string           `json:"subject"` // as in Change
	Subjects  []domain.Element `json:"subjects"`
	Cancelled bool             `json:"cancelled,omitempty"`
	Removed   bool             `json:"removed,omitempty"`
}

// Baseline is what the next snapshot is compared with: for every section the
// last snapshot in which untis could load it. A section that failed is empty
// only because of the error. Compared, everything in it would be reported as
// gone, and as new when it is back. The zero value compares with nothing.
//
// The CLI has a second source for the timetable and the exams when the first
// one fails, and reports no error then. The two do not agree on every detail,
// so each has its own baseline.
type Baseline struct {
	last map[string]map[string]*domain.Snapshot // by section and source
}

// Advance lists the changes from the baseline to cur and makes cur the new
// baseline, both only for the sections cur could load. Lessons, exams and
// homework are only compared on days both windows cover, so moving the window
// is not a change.
func (b *Baseline) Advance(cur *domain.Snapshot) []Change {
	if b.last == nil {
		b.last = map[string]map[string]*domain.Snapshot{}
	}
	var out []Change
	compare := func(section, source string, second bool, diff func(inBoth func(string) bool, old, cur *domain.Snapshot) []Change) {
		if _, failed := cur.Errors[section]; failed {
			return
		}
		if old := b.last[section][source]; old != nil && old != cur {
			out = append(out, diff(window(old, cur), old, cur)...)
		}
		if b.last[section] == nil || !second {
			// Forget the second source when the first one is back: compared
			// with it, the next failure would repeat every change since.
			b.last[section] = map[string]*domain.Snapshot{}
		}
		b.last[section][source] = cur
	}
	timetable, exams := cur.Meta.TimetableBy, cur.Meta.ExamsBy
	derived := exams == "timetable_fallback"
	if derived { // from whichever timetable there is
		exams += "/" + timetable
	}
	compare("timetable", timetable, timetable == "jsonrpc", diffLessons)
	compare("exams", exams, derived, diffExams)
	if derived && timetable != "jsonrpc" { // the first timetable is back, so are its exams
		delete(b.last["exams"], "timetable_fallback/jsonrpc")
	}
	compare("homework", "", false, diffHomework)
	compare("messages", "", false, diffMessages)
	sort.SliceStable(out, func(i, j int) bool {
		return out[i].Date+out[i].Start < out[j].Date+out[j].Start
	})
	return out
}

func lessonKey(l domain.Lesson) string {
	return l.Date + "|" + l.Start + "|" + shorts(l.Subjects) + "|" + l.Info
}

// window returns the days both snapshots cover. Anything outside is reported
// by the window moving, not by a change in WebUntis: the overview window slides
// forward every day, so an exam or homework entering it at the far edge is not
// new. An undated entry is outside; diffHomework makes its own exception.
func window(old, cur *domain.Snapshot) func(string) bool {
	from := max(old.Meta.From, cur.Meta.From)
	to := min(old.Meta.To, cur.Meta.To)
	return func(d string) bool { return d >= from && d <= to }
}

func diffLessons(inBoth func(string) bool, old, cur *domain.Snapshot) []Change {
	// Parallel groups can share a key (two sport groups at 08:00), so a key
	// stands for a list of lessons.
	before, after := map[string][]domain.Lesson{}, map[string][]domain.Lesson{}
	var keys []string // in the order of the timetable, for a stable result
	group := func(lessons []domain.Lesson, into map[string][]domain.Lesson) {
		for _, l := range lessons {
			if !inBoth(l.Date) {
				continue
			}
			k := lessonKey(l)
			if len(before[k])+len(after[k]) == 0 {
				keys = append(keys, k)
			}
			into[k] = append(into[k], l)
		}
	}
	group(cur.Lessons, after)
	group(old.Lessons, before)

	var out []Change
	for _, k := range keys {
		match := pairLessons(before[k], after[k])
		used := make([]bool, len(before[k]))
		for i, l := range after[k] {
			c := lessonChange(l)
			if match[i] < 0 {
				c.Kind = LessonAdded
				c.Before, c.Now = during(l, old.Lessons), during(l, cur.Lessons)
				if l.Cancelled && len(before[k]) > 0 {
					c.Kind = Cancelled // its replacement at the same time took the old lesson
				}
				out = append(out, c)
				continue
			}
			used[match[i]] = true
			prev := before[k][match[i]]
			switch {
			case l.Cancelled && !prev.Cancelled:
				c.Kind = Cancelled
			case l.Removed && !prev.Removed:
				c.Kind = Removed
			case shorts(l.Teachers) != shorts(prev.Teachers) && !l.Cancelled:
				c.Kind, c.Detail = Substitution, shorts(prev.Teachers)+" → "+shorts(l.Teachers)
			case shorts(l.Rooms) != shorts(prev.Rooms) && !l.Cancelled:
				c.Kind, c.Detail = RoomChange, shorts(prev.Rooms)+" → "+shorts(l.Rooms)
			default:
				continue
			}
			out = append(out, c)
		}
		for j, l := range before[k] {
			if !used[j] {
				c := lessonChange(l)
				c.Kind = LessonDropped
				c.Before, c.Now = during(l, old.Lessons), during(l, cur.Lessons)
				out = append(out, c)
			}
		}
	}
	return out
}

// during returns the lessons that take place in the time of l.
func during(l domain.Lesson, lessons []domain.Lesson) []Slot {
	var out []Slot
	for _, o := range lessons {
		if o.Date == l.Date && o.Start < l.End && l.Start < o.End {
			out = append(out, Slot{Start: o.Start, End: o.End, Subject: subject(o), Subjects: o.Subjects, Cancelled: o.Cancelled, Removed: o.Removed})
		}
	}
	return out
}

// lessonChange is a change of l, still without its kind.
func lessonChange(l domain.Lesson) Change {
	return Change{Date: l.Date, Start: l.Start, End: l.End, Subject: subject(l), Subjects: l.Subjects, Cancelled: l.Cancelled, Removed: l.Removed, Ref: l.ID}
}

// pairLessons pairs each lesson of cur with at most one of old, all with the
// same lessonKey, and returns its index in old, or -1 for a new one.
//
// The pairs with the best score are taken first, over all lessons and not
// lesson by lesson: a teacher who also covers the parallel group makes both
// lessons look like the one he already had. The ID counts, but does not decide
// alone: that of a grid lesson is made up from its classes and teachers, and
// when WebUntis does not say who is replaced, two groups can share it.
func pairLessons(old, cur []domain.Lesson) []int {
	match := make([]int, len(cur))
	for i := range match {
		match[i] = -1
	}
	used := make([]bool, len(old))
	for range min(len(old), len(cur)) {
		bi, bj, best := -1, -1, -1
		for i, l := range cur {
			if match[i] >= 0 {
				continue
			}
			for j, p := range old {
				if s := similarity(l, p); !used[j] && s > best {
					bi, bj, best = i, j, s
				}
			}
		}
		match[bi], used[bj] = bj, true
	}
	return match
}

// similarity says how likely two lessons with the same lessonKey are the same
// parallel group. The classes tell groups apart best, then the teachers, then
// the rooms.
func similarity(a, b domain.Lesson) int {
	n := 0
	if a.ID != "" && a.ID == b.ID {
		n += 8
	}
	if shorts(a.Classes) == shorts(b.Classes) {
		n += 4
	}
	if shorts(a.Teachers) == shorts(b.Teachers) {
		n += 2
	}
	if shorts(a.Rooms) == shorts(b.Rooms) {
		n++
	}
	return n
}

func diffExams(inBoth func(string) bool, old, cur *domain.Snapshot) []Change {
	key := func(e domain.Exam) string { return e.Date + "|" + shorts(e.Subjects) + "|" + e.Name }
	before := map[string]bool{}
	for _, e := range old.Exams {
		before[key(e)] = true
	}
	now := map[string]bool{}
	for _, e := range cur.Exams {
		now[key(e)] = true
	}
	var out []Change
	var gone []domain.Exam
	for _, e := range old.Exams {
		if !now[key(e)] && inBoth(e.Date) {
			gone = append(gone, e)
			out = append(out, Change{Kind: ExamRemoved, Date: e.Date, Start: e.Start, Subject: shorts(e.Subjects), Subjects: e.Subjects, Detail: e.Name, Ref: e.ID})
		}
	}
	var added, outside []domain.Exam
	for _, e := range cur.Exams {
		switch {
		case before[key(e)]:
		case inBoth(e.Date):
			added = append(added, e)
		default:
			outside = append(outside, e)
		}
	}
	added = append(added, moved(gone, added, outside)...)
	for _, e := range added {
		out = append(out, Change{Kind: ExamAdded, Date: e.Date, Start: e.Start, Subject: shorts(e.Subjects), Subjects: e.Subjects, Detail: e.Name, Ref: e.ID})
	}
	return out
}

// moved returns the exams outside the shared days that one of the exams gone
// from a shared day was moved to. Such an exam did not come into view with the
// window: without its exam-added the user would only read that it was removed.
// Exams are paired by ID first. A fallback ID from the CLI hashes the date, so
// a moved exam can get a new one; subject and name pair those. Each gone exam
// pairs with at most one other, and the exams added on shared days pair
// first: a gone exam they explain is not also moved to the edge.
func moved(gone, shared, outside []domain.Exam) []domain.Exam {
	cand := append(append([]domain.Exam(nil), shared...), outside...)
	used := make([]bool, len(gone))
	paired := make([]bool, len(cand))
	pair := func(same func(a, b domain.Exam) bool) {
		for i, e := range cand {
			if paired[i] {
				continue
			}
			for j, g := range gone {
				if !used[j] && same(g, e) {
					used[j], paired[i] = true, true
					break
				}
			}
		}
	}
	pair(func(a, b domain.Exam) bool { return a.ID != "" && a.ID == b.ID })
	pair(func(a, b domain.Exam) bool { return shorts(a.Subjects) == shorts(b.Subjects) && a.Name == b.Name })
	var out []domain.Exam
	for i, e := range outside {
		if paired[len(shared)+i] {
			out = append(out, e)
		}
	}
	return out
}

// diffHomework compares homework by the lesson it was given in, which is the
// day the CLI selects it by (the window is passed to /homeworks/lessons, not
// used as a due-date filter). Filtering on the due date instead would miss
// homework given today and due after the window ends. Undated homework cannot
// be placed and is always compared.
//
// This assumes the default selection. With --homework in the CLI's extra
// arguments the CLI selects by due date, and homework due on a day that just
// came into view is reported as new.
func diffHomework(inBoth func(string) bool, old, cur *domain.Snapshot) []Change {
	before := map[string]bool{}
	for _, h := range old.Homework {
		before[h.ID] = true
	}
	var out []Change
	for _, h := range cur.Homework {
		if !before[h.ID] && (h.Date == "" || inBoth(h.Date)) {
			out = append(out, Change{Kind: HomeworkAdded, Date: h.DueDate, Subject: shorts(h.Subjects), Subjects: h.Subjects, Detail: h.Text, Ref: h.ID})
		}
	}
	return out
}

// diffMessages needs no window: messages are the whole inbox.
func diffMessages(_ func(string) bool, old, cur *domain.Snapshot) []Change {
	before := map[string]bool{}
	for _, m := range old.Messages {
		before[m.ID] = true
	}
	var out []Change
	for _, m := range cur.Messages {
		if !before[m.ID] {
			out = append(out, Change{Kind: MessageNew, Detail: m.Subject, Ref: m.ID})
		}
	}
	return out
}

func subject(l domain.Lesson) string {
	if s := shorts(l.Subjects); s != "" {
		return s
	}
	return l.Info
}

func shorts(es []domain.Element) string {
	var parts []string
	for _, e := range es {
		if e.Status == "REMOVED" {
			continue
		}
		parts = append(parts, e.Short)
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}
