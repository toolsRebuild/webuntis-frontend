// TypeScript mirror of the backend's domain model (backend/internal/domain).

export type LessonStatus =
  | "regular"
  | "cancelled"
  | "removed"
  | "exam"
  | "event"
  | "substitution"
  | "additional"
  | "no-teacher";

export interface Element {
  short: string;
  long?: string;
  status?: string;
  replaces?: string;
  replacesLong?: string;
}

export interface Lesson {
  id: string;
  date: string; // YYYY-MM-DD
  start: string; // HH:MM
  end: string; // HH:MM
  status: LessonStatus;
  cancelled: boolean;
  removed: boolean;
  exam: boolean;
  event: boolean;
  substitution: boolean;
  noTeacher: boolean;
  subjects: Element[];
  teachers: Element[];
  rooms: Element[];
  classes: Element[];
  text?: string;
  info?: string;
  substitutionText?: string;
  notes?: string;
}

export interface Period {
  index: number;
  start: string;
  end: string;
}

export interface Exam {
  id: string;
  date: string; // "" if WebUntis has none
  start?: string;
  end?: string;
  name?: string;
  type?: string;
  text?: string;
  grade?: string;
  subjects: Element[];
  teachers: Element[];
  rooms: Element[];
}

export interface Attachment {
  id?: string;
  name: string;
  url?: string;
}

export interface Homework {
  id: string;
  date: string; // "" if WebUntis has none, like dueDate
  dueDate: string;
  text: string;
  remark?: string;
  completed: boolean;
  subjects: Element[];
  teachers: Element[];
  attachments: Attachment[];
}

export interface Absence {
  id: string;
  startDate: string;
  endDate: string;
  startTime?: string;
  endTime?: string;
  reason?: string;
  text?: string;
  excused: boolean;
  excuseStatus?: string;
  excuseText?: string;
}

export interface Message {
  id: string;
  subject: string;
  preview?: string;
  from?: string;
  date?: string;
  read: boolean;
  hasAttachments: boolean;
}

export interface Holiday {
  id: string;
  name: string;
  start: string;
  end: string;
}

export interface Meta {
  provider: string;
  school?: string;
  server?: string;
  user?: string;
  from: string;
  to: string;
  note?: string;
  ownClasses: string[];
  fetchedAt: string;
  timetableSource?: string;
}

export interface Snapshot {
  meta: Meta;
  timeGrid: Period[];
  lessons: Lesson[];
  exams: Exam[];
  homework: Homework[];
  absences: Absence[];
  messages: Message[];
  holidays: Holiday[];
  errors: Record<string, string>;
}

export interface Lookup {
  code: string;
  kind: "subject" | "teacher" | "room" | "class";
  name: string;
}

export type ChangeKind =
  | "cancelled"
  | "substitution"
  | "room-change"
  | "removed"
  | "lesson-added"
  | "lesson-dropped"
  | "exam-added"
  | "exam-removed"
  | "homework-added"
  | "message-new";

export interface Change {
  kind: ChangeKind;
  date?: string;
  start?: string;
  subject?: string;
  detail?: string;
  ref?: string;
  /** Only for lessons. */
  end?: string;
  /** With the long names, for the filters. Missing when there are none. */
  subjects?: Element[];
  /** The state of the lesson, whatever the change is. */
  cancelled?: boolean;
  removed?: boolean;
  /**
   * What the timetable had and has in the time of an added or dropped lesson,
   * that lesson included.
   */
  before?: Slot[];
  now?: Slot[];
}

/** A lesson in Change.before or Change.now. */
export interface Slot {
  start: string;
  end: string;
  subject: string;
  subjects: Element[] | null;
  cancelled?: boolean;
  removed?: boolean;
}

export type ErrorKind =
  | "config"
  | "login"
  | "unreachable"
  | "not-found"
  | "no-school"
  | "cancelled"
  | "internal"
  | "bad-request"
  | "unauthorized"
  | "network";

export interface ErrorInfo {
  kind: ErrorKind;
  message: string;
  at?: string;
}

export interface ServiceStatus {
  provider: string;
  lastRefresh: string | null;
  nextRefresh: string | null;
  lastError: ErrorInfo | null;
  backend: Record<string, unknown>;
}

export interface Status {
  version: string;
  settingsPath: string;
  /** The settings file was broken at start: where it is kept, and why. */
  settingsError?: { file: string; message: string };
  service: ServiceStatus;
  cliVersion?: string;
  cliError?: ErrorInfo;
}

export type SettingsDocument = Record<string, unknown>;

/** A school found by `untis init --search NAME --list`. */
export interface School {
  name: string;
  address: string;
  server: string;
  school: string;
  /** The login page; what the login sends back as url. */
  url: string;
}

/** What the login dialog sends to `untis init`. */
export interface Account {
  url: string;
  username: string;
  password: string;
}

/** How the running app was installed; decides which release file fits. */
export type InstallKind = "web" | "appimage" | "portable" | "deb" | "rpm" | "nsis" | "msi" | "dmg" | "unknown";

/** What the update button does: replace the programs in place, download
 * and open an installer, download a package, or open the release page. */
export type UpdateAction = "replace" | "run" | "save" | "page";

export interface UpdateResult {
  action: UpdateAction;
  /** The downloaded installer or package. */
  file?: string;
  /** The command that installs the package. */
  command?: string;
  /** How the installed version takes effect: the desktop app restarts,
   * the web edition restarts itself, or the user starts it again. */
  restart?: "app" | "server" | "manual";
}

/** The updater's state (GET /api/update and the "update" event). */
export interface UpdateStatus {
  /** Grows with every change in the backend; the higher number is newer. */
  seq?: number;
  current: string;
  /** False for development builds, which are never updated. */
  supported: boolean;
  /** Whether the automatic check is switched on. */
  enabled: boolean;
  state: "idle" | "available" | "downloading" | "done" | "failed";
  kind: InstallKind;
  latest?: string;
  url?: string;
  action?: UpdateAction;
  asset?: string;
  size?: number;
  done?: number;
  result?: UpdateResult;
  error?: string;
  checkedAt: string | null;
  checkError?: string;
}

export interface BackendEvent<T = unknown> {
  type: "snapshot" | "changes" | "error" | "settings" | "provider" | "update";
  at: string;
  data?: T;
  /** Set on change events: lets a client ask for what it missed (see ApiClient.events). */
  id?: string;
}
