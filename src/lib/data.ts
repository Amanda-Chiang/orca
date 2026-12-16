/**
 * Orca data model + seed data for the v1 prototype.
 *
 * Everything here is client-side mock data persisted to localStorage by
 * `store.tsx`. When a backend lands (Supabase), these types become the
 * table shapes and the seed becomes a migration.
 */


/** Path canvas layout: first node y and vertical gap between nodes (854-wide canvas). */
export const PATH_NODE_GAP = 120;
export const PATH_TOP = 240;

export type IslandVariant = "ald" | "circuit" | "signals" | "linear" | "stats";

/**
 * Review status of anything extraction creates. `proposed` is usable everywhere with an
 * "Unreviewed" tag; `archived` (rejected) is never quizzed but kept, so later uploads don't
 * propose it again and the rejection can be undone.
 */
export type Review = "proposed" | "confirmed" | "archived";

export interface Topic {
  /** Random UUID, never derived from the name. */
  id: string;
  name: string;
  review: Review;
  /** Set when this topic was merged into another; it is then also archived. */
  mergedInto?: string;
  /** Archived because the material that created it was removed, not rejected: a later upload may create it afresh. */
  archivedWithMaterial?: true;
  /** The upload that created it. */
  materialId?: string;
  /** Reconciliation couldn't tell whether this duplicates topic `candidateId`; the student decides. */
  uncertain?: { candidateId: string; reasoning: string };
  /** Node centre in the 854-wide path canvas. */
  pos: { x: number; y: number };
  /** One-paragraph summary (from extracted course material). */
  summary?: string;
  /** Every page range it's taught on, across uploads (none recorded when absent). */
  source?: TopicPlace[];
  /** Made by the AI connector with its first weak spot (add_weak_spots); proposed until the student keeps or deletes it. */
  addedBy?: "connector";
}

/** A run of pages in one material that teaches a topic (`topics.source`). */
export interface TopicPlace {
  materialId: string;
  from: number;
  to: number;
}

export interface Course {
  id: string;
  slug: string;
  name: string;
  /** Short label shown on the island pill and due cards, e.g. "ALD". */
  short: string;
  variant: IslandVariant;
  /** Top-left of the 280×230 island frame in the 854×834 map canvas. */
  pos: { x: number; y: number };
  topics: Topic[];
  /** Optional hand-tuned trail path. Generated from topic positions if absent. */
  trail?: string;
}

export type Cadence = "Daily" | "3 times a week" | "Twice a week" | "Weekly" | "1 wk before exam" | "Never";
export type Duration = "5 min" | "10 min" | "15 min" | "30 min" | "1 hour" | "3 hours" | "10 hours";

export interface ReviewRow {
  duration: Duration;
  cadence: Cadence;
}

export interface ReviewConfig {
  quick: ReviewRow;
  deep: ReviewRow;
  exam: ReviewRow;
}

/** 0 = Sunday … 6 = Saturday, as `Date.getUTCDay()` counts them. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** One weekly class meeting: its weekday and local start and end times ("HH:MM", 24-hour). */
export interface ClassMeeting {
  day: Weekday;
  start: string;
  end: string;
}

/**
 * When a course meets, and on which weekdays its "3 times a week", "Twice a week" or "Weekly" quick review and dive
 * fall. Days null: the day before class (see `reviewWeekdays`). Course-only; never inherited.
 */
export interface CourseSchedule {
  meetings: ClassMeeting[];
  quickDays: Weekday[] | null;
  deepDays: Weekday[] | null;
}

export const NO_SCHEDULE: CourseSchedule = { meetings: [], quickDays: null, deepDays: null };

/** "dive" is only ever derived (a course's Dive in day), never stored. */
export type EventKind = "hw" | "lab" | "rev" | "dive" | "exam";

/** One of a course's exams: its date and, optionally, the topics it covers (ids; ones no longer live are ignored). */
export interface Exam {
  id: string;
  courseId: string;
  title: string;
  /** ISO date, YYYY-MM-DD */
  date: string;
  topicIds: string[];
  /** The student is cramming for it (set from the exam card or `set_exam`): the exam window applies whatever the date. */
  cramming: boolean;
  /** What the exam weighs inside its window, and where that came from; null = no scope beyond topicIds. */
  scope: ExamScope | null;
}

/** Where a piece of an exam's scope came from; its strength is fixed per signal (`SCOPE_STRENGTH`, src/lib/course/scope.ts). */
export type ScopeSignal = "practice-exam" | "professor" | "study-guide" | "homework" | "lecture-emphasis" | "guess";

export interface ScopeEvidence {
  signal: ScopeSignal;
  strength: "strongest" | "strong" | "medium" | "light";
  quote?: string;
  materialId?: string;
}

/**
 * The student's time budget for a cram (cram mode contract, section 6 and its per-day addendum),
 * asked at setup day by day; the plan is derived from it, never stored. `perDay` is the source;
 * `hours` and `daysOut` are derived from it (src/lib/mastery/cram-budget.ts) so earlier readers
 * keep working.
 */
export interface CramBudget {
  /** Hours the student can put in before the exam: the sum of `perDay`. */
  hours: number;
  /** Days with no study, YYYY-MM-DD, in the student's timezone: the days of `perDay` at 0. */
  daysOut: string[];
  /** When cramming started, ISO: minutes studied since then count against the budget. */
  since: string;
  /**
   * Hours per day (half-hour steps, 0 = a day out), YYYY-MM-DD in the student's timezone, for every
   * day from the day cramming started to the day before the exam. Absent on a budget saved before
   * 2026-11-10: `perDayOf` spreads `hours` evenly over its study days.
   */
  perDay?: Record<string, number>;
}

/** An exam's scope (`exams.scope`): per-objective weights inside the exam window, the format, and the sources it was built from. */
export interface ExamScope {
  /** Per-objective weight inside the exam window; 0 = excluded. Objectives not listed weigh 1. */
  objectives: Array<{ objectiveId: string; weight: number; evidence: ScopeEvidence[] }>;
  format?: { minutes?: number; problems?: number; kinds?: Array<"Multiple choice" | "True or false" | "Short answer" | "Problem"> };
  /** Where the scope came from, for the card ("from the practice exam and your professor's words"). */
  sources: ScopeSignal[];
  /** The time budget while cramming (set at cram setup); absent until then. */
  budget?: CramBudget;
  /**
   * The materials the exam covers, as picked at cram setup (or named to Claude): objectives taught
   * only elsewhere weigh 0. Absent when nothing was picked (everything in scope).
   */
  materialIds?: string[];
  /**
   * What the student said feels shaky, in their own words, from cram setup (at most 500 characters).
   * Claude maps it to objectives in the first session and flags them; absent when nothing was said.
   */
  worries?: string;
  /** The exam's rules, from the syllabus or the professor (owner, 2026-11-22: "make a formula sheet if allowed" was planned for a closed-book exam). */
  rules?: ExamRules;
  /**
   * The exam map: the kinds of problem the past exams ask, written by the student's Claude from the
   * exams it read (plan `2026-11-22-tutor-memory-and-exam-map.md`). The unit a cram plans in.
   */
  problemTypes?: ProblemType[];
  /** The one held-back exam kept unread, even by Claude, until the student sits it timed: the cram's measured score. */
  reservedMaterialId?: string;
  /** What changed on the scope and budget, and who changed it: the last 30 edits (`src/lib/course/scope-history.ts`). */
  history?: ScopeEdit[];
}

/** One edit to an exam's scope or budget. */
export interface ScopeEdit {
  at: string;
  /** The student in the app, or their Claude through the connector. */
  by: "student" | "claude";
  /** What changed, in words: "objectives excluded 63 → 37 (of 151 listed); budget 22 h → 16 h". */
  what: string;
}

/** What an exam allows. Every field is optional: only what's known is stored. */
export interface ExamRules {
  /** Notes in the room: none (closed book), a formula sheet, or open book. */
  notes?: "none" | "sheet" | "open";
  calculator?: "none" | "simple" | "any";
  /** How long it runs. */
  minutes?: number;
  /** Anything else, in the syllabus's or professor's words (at most 500 characters). */
  text?: string;
}

/** A kind of problem the exam asks ("Charge sharing between capacitors", "Design an RLC for a damping ratio"). */
export interface ProblemType {
  id: string;
  name: string;
  /** The objectives a problem of this kind uses. */
  objectiveIds: string[];
  /** The past and practice exams (materials) it appears on. */
  materialIds: string[];
  /** What a problem of this kind asks for and where students lose points (at most 500 characters). */
  note?: string;
}

export interface CalendarEvent {
  id: string;
  /** ISO date, YYYY-MM-DD */
  date: string;
  kind: EventKind;
  title: string;
  courseId?: string;
}

export type MaterialType =
  | "Syllabus"
  | "Past exam"
  | "Practice problems"
  | "Practice exam"
  | "Homework"
  | "Lecture"
  | "Handwritten notes"
  | "Typed notes"
  | "AI chat"
  | "Other";

export interface Material {
  id: string;
  courseId: string;
  filename: string;
  type: MaterialType;
  assigned: string | null;
  due: string | null;
  reflect: boolean;
  /** The student's reflection, once given: their note and the objectives they confirmed it was about. */
  reflection?: { at: string; note: string; objectiveIds: string[] };
  /** Text hidden in the file (drawn too small to see) that the server dropped when reading it. */
  hiddenText?: { items: number; pages: number[] };
  /** Where its file is in Storage (the `materials` bucket); absent when there's no file (typed notes, a Canvas syllabus, a pasted chat). */
  storagePath?: string;
  /** Mapped to objectives but never used to write questions, never shown to Claude and never listed beyond its name (a past or practice exam kept for a practice test). */
  heldBack: boolean;
  /** Text from the chat stored whole, with no pages of its own (cited by a quote of it); absent for everything else. */
  storedWhole?: true;
  /** Added by the AI connector (stamped with a chat, or stored whole): the chat builds from it (add_topics), Orca's model doesn't. Read only. */
  fromChat?: true;
}

/** The topics a student sees: everything except archived (rejected or merged-away) ones. */
export function trailTopics(course: Pick<Course, "topics">): Topic[] {
  return course.topics.filter((t) => t.review !== "archived");
}

/* ── Sessions ──────────────────────────────────────────────────────────── */

/** `topic`: one topic's quiz from the trail. The rest are scheduled sessions (docs/MASTERY-PLAN.md §3). */
export type SessionMode = "topic" | "quick" | "deep" | "requiz";

/**
 * A finished session. Answers record evidence as they're graded; this records that the session was
 * finished, which is what "the last deep review" and quick-review cadence read.
 */
export interface QuizResult {
  courseId: string;
  /** The topic for a topic quiz; null for a scheduled session. */
  topicId: string | null;
  mode: SessionMode;
  /** The `sessionId` on this session's answer events. */
  sessionId: string;
  correct: number;
  total: number;
  seconds: number;
  /** ISO time. */
  finishedAt: string;
}

/** An upload's text, one entry per page or slide, kept so questions can be topped up later. */
/**
 * A material's pages; `source` says where a page's text comes from: its text layer (default),
 * `needs-vision` until a handwritten or scanned page is read from its image (`vision` after), or
 * `needs-figure` until a typed slide's figure is described and appended (`figure` after).
 */
export type MaterialPages = Array<{ n: number; text: string; source?: "text" | "needs-vision" | "vision" | "needs-figure" | "figure" }>;

/** Why a student gave a question a thumbs down (optional). */
export type FeedbackReason = "wrong-answer" | "unclear" | "too-easy" | "too-hard" | "not-my-course" | "not-relevant";
export const FEEDBACK_REASONS: Record<FeedbackReason, string> = {
  "wrong-answer": "Wrong answer",
  unclear: "Unclear",
  "too-easy": "Too easy",
  "too-hard": "Too hard",
  "not-my-course": "Not from my course",
  "not-relevant": "Not relevant",
};

/**
 * What a "Not relevant" thumbs down covers: just this question (hidden, like any thumbs down), or
 * everything on its objective (the objective is removed from the course, restorable on the
 * Objectives page). Not stored on the rating: the removal is the record.
 */
export type NotRelevantScope = "question" | "objective";

/** A student's thumbs up or down on one question; a thumbs-down question isn't asked again. */
export interface QuestionRating {
  courseId: string;
  rating: "up" | "down";
  reason: FeedbackReason | null;
  /** What was wrong, in the student's words (a thumbs down only; question writing reads it). */
  note: string | null;
}

/** An unfinished quick review or dive, saved after every question so it can be resumed. */
export interface SessionProgress {
  courseId: string;
  kind: "quick" | "deep";
  sessionId: string;
  /** Its questions in order. */
  items: Array<{ questionId: string; topicId: string }>;
  /** The next question to ask. */
  position: number;
  correct: number;
  skipped: number;
  ungraded: number;
  /** Questions missed or skipped so far ("review missed" at the end). */
  missed: string[];
  seconds: number;
  /** What the quiz is called (the course, or a dive's topic). */
  title: string;
  /** ISO time it was last saved. */
  updatedAt: string;
}

/** A question the student gave a thumbs down, as question writing reads it (cleaned; see `flaggedForWriting`). */
export interface FlaggedQuestion {
  /** Its objective (null when it had none). */
  objectiveId: string | null;
  prompt: string;
  reason: FeedbackReason | null;
  note: string | null;
}

/* ── Course structure from uploads ─────────────────────────────────────── */

/** A quote from course material: "slide 14" plus a short excerpt. */
export interface Anchor {
  locator: string;
  excerpt: string;
}

/** What one upload said about one objective. Claude records these facts; code computes the weight. */
export interface ObjectiveSignal {
  materialId: string;
  materialType: MaterialType;
  /** Places that genuinely teach or use the objective (not passing mentions). */
  places: Anchor[];
  /** Only when the material says so explicitly, quoted. */
  emphasis?: { kind: "tested" | "skipped"; quote: string };
}

/** A "can do X" statement: the unit of mastery. Questions belong to exactly one. */
export interface Objective {
  /** Random UUID, never derived from the name. */
  id: string;
  topicId: string;
  name: string;
  description: string;
  /** `material`: taught in an upload (has anchors). `inferred`: from general knowledge of the subject, no anchor. `authored`: written by hand. */
  origin: "material" | "inferred" | "authored";
  review: Review;
  /** Set when merged into another objective; its questions and answers then count for that one. */
  mergedInto?: string;
  /** The upload and pipeline run that created it (null for authored ones). */
  materialId: string | null;
  runId: string | null;
  /** Archived because its topic was rejected; restoring the topic brings it back. */
  archivedWithTopic?: true;
  /** Archived because its material was removed, not rejected by the student: a later upload may create it afresh. */
  archivedWithMaterial?: true;
  /** Reconciliation couldn't tell whether this duplicates `candidateId`; the student decides. */
  uncertain?: { candidateId: string; reasoning: string };
  signals: ObjectiveSignal[];
  /** A weak spot the AI connector added from a chat (add_weak_spots); proposed until the student keeps or deletes it. */
  addedBy?: "connector";
}

/**
 * How two topics are linked (the Concept Atlas's edges), `from` → `to`: used-in ("Boolean algebra"
 * used-in "K-maps"), has-a-kind ("Flip-flops" has-a-kind "D flip-flop"), alternative-to (either
 * does the job; one row, read both ways), related (any other link; drawn unlabelled).
 */
export type RelationType = "used-in" | "has-a-kind" | "alternative-to" | "related";

/** `from` <type> `to` between two topics of a course, proposed by an upload. */
export interface Relation {
  id: string;
  /** Topic id. */
  from: string;
  /** Topic id. */
  to: string;
  type: RelationType;
  anchor: Anchor | null;
  review: Review;
  /** The upload it came from; null when "Find connections" linked the whole course. */
  materialId: string | null;
  /** One sentence on why the link is there (shown on the Atlas); null for links made before reasons were kept. */
  reason: string | null;
}

/** One upload's pass through the pipeline: what it made and what it threw away. */
/** A pipeline run's job: waiting is held back by a limit (Task 7c). */
/** `paused`: an upload the student set aside from the queue (the Uploads tab); it waits until they resume it. */
export type RunStatus = "queued" | "waiting" | "running" | "paused" | "done" | "failed";

export interface PipelineRun {
  protocolVersion?: number;
  structureCommittedAt?: string;
  phase?: string;
  id: string;
  /** An upload, a post-session top-up, or a durable Dive In (absent on older records: an upload). */
  kind?: "upload" | "top-up" | "deep-review";
  courseId: string;
  /** The material it was built from. A top-up written from several materials (or none) names none. */
  materialId: string | null;
  /** ISO time. */
  at: string;
  model: string;
  /** Requested duration for a durable deep-review run. */
  deepMinutes?: number;
  /** The exact questions a durable Dive In wrote, in the order it should ask them. */
  questionIds?: string[];
  /** Where its job is (runs are written by the server's jobs): queued → running → done | failed. */
  status: RunStatus;
  /** When its job claimed it (ISO); a run still running long after this has died (`DEAD_RUN_MS`). While still queued: when it was handed to a job, if it was (`HANDOFF_MS`). Read only. */
  startedAt?: string;
  /** While running: the stage it's at (`Progress` in pipeline/run.ts). */
  progress?: { stage: string; [k: string]: unknown } | null;
  /** Why it failed, for the student. */
  error?: string;
  topicsCreated: string[];
  objectivesCreated: string[];
  objectivesAttached: string[];
  questionsAdded: number;
  /** Questions that failed validation or duplicated existing ones, with why. */
  /** What was left out and why; a top-up's skipped objective carries its id (read back by the connector, so the chat hears why). */
  dropped: Array<{ prompt: string; reason: string; objectiveId?: string }>;
  /** An upload's run: text hidden in the file (too small to see) that was dropped when it was read, and where. */
  hiddenText?: { items: number; pages: number[] };
  /**
   * What the injection checks found (decision 13): the pattern screen's hits over the material (with
   * how sure each is), the spans the model reported as addressed to an AI, how many generated items
   * the validators refused and what they were. A strong hit or a span shows a warning on the review
   * screen; every hit and refusal is logged to `security_events` by a database trigger.
   */
  security?: { screen: Array<{ check: string; quote: string; severity?: "strong" | "weak" }>; instructionsFound: string[]; refused: number; refusedItems?: Array<{ what: string; reason: string }> };
}

/* ── Quiz ─────────────────────────────────────────────────────────────── */
export interface TruthRow {
  cells: string[];
}

/** Bloom-ish tiers from the assessment blueprint: what the question asks the student to do. */
export type QuestionTier = "retrieval" | "mechanism" | "application" | "connection" | "transfer";

/** Rubric for grading a short free-text answer (never the grader's own judgement). */
export interface AnswerRubric {
  requiredIdeas: string[];
  acceptableAlternatives: string[];
  knownMisconceptions: Array<{ description: string; indicativePhrasing: string[] }>;
}

export interface QuizQuestion {
  id: string;
  kind: "Multiple choice" | "True or false" | "Short answer";
  tier?: QuestionTier;
  topic: string;
  prompt: string;
  /** Optional inline truth table shown under the prompt. */
  table?: { headers: string[]; rows: TruthRow[] };
  /** Choices for MC/TF; empty for short answer. */
  options: string[];
  /** Index into options; -1 for short answer. */
  answer: number;
  /** Short answer: accepted exact answers (normalised before comparing). Checked on-device, no model. */
  exact?: string[];
  /** Short answer without an exact form: graded by a model against this rubric. */
  rubric?: AnswerRubric;
  explanation: string;
  /**
   * Choice questions: a note per option, aligned with `options` ("" for the right one): to a student
   * who picked that wrong option, the belief behind it and what corrects it (owner, 2026-11-29).
   * Absent on older questions and short answers; they show only the explanation.
   */
  optionNotes?: string[];
  /**
   * Up to three hints the student can open one at a time before answering (owner, 2026-12-01): the
   * formula or rule to start from, then the next step, the last close to the answer without giving
   * it. An answer given after any hint counts as helped (half credit). Absent on older questions; the
   * quiz shows no Hint button then.
   */
  hints?: string[];
  /** Where in the course material this question is grounded. */
  anchor?: { locator: string; excerpt: string };
  /** A figure the student needs to see (cropped slide or redrawn diagram). */
  figure?: { src: string; alt: string };
  /** The upload this question was extracted from; absent for hand-written questions. */
  materialId?: string;
  /** The objective this question tests; every question has one. Its topic is that objective's current topic. */
  objectiveId: string;
  /** A deep-review question (written when a deep review starts): longer and harder; only deep reviews ask it. */
  deep?: boolean;
  /** Written by Claude through the connector (`add_questions`); absent = Orca's. */
  source?: "claude";
  /** Stored without an anchor although its objective came from the material: nothing live taught it when it was written. Shown like an inferred objective's question (not course-specific). */
  unanchored?: true;
}

/* ── Defaults ─────────────────────────────────────────────────────────── */

export const DEFAULT_CONFIG: ReviewConfig = {
  quick: { duration: "10 min", cadence: "Daily" },
  deep: { duration: "30 min", cadence: "Weekly" },
  exam: { duration: "10 hours", cadence: "1 wk before exam" },
};

export const MATERIAL_TYPES: readonly MaterialType[] = ["Lecture", "Handwritten notes", "Typed notes", "Syllabus", "Homework", "Past exam", "Practice exam", "Practice problems", "AI chat", "Other"];

/** What the upload page shows for a type, where it differs from the stored value. */
export const MATERIAL_TYPE_LABELS: Partial<Record<MaterialType, string>> = { Lecture: "Lecture content" };

/* ── Dates ────────────────────────────────────────────────────────────── */
export function toISODate(d: Date) {
  const y = d.getFullYear();
  const m = (d.getMonth() + 1).toString().padStart(2, "0");
  const day = d.getDate().toString().padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatUSDate(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

/* ── Helpers ──────────────────────────────────────────────────────────── */

export function slugify(name: string) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/** Longest a course's name may be (the database enforces the same). */
export const COURSE_NAME_MAX = 50;

export function shortName(name: string) {
  const words = name.trim().split(/\s+/);
  if (words.length >= 3) return words.map((w) => w[0]?.toUpperCase() ?? "").join("");
  return name;
}

/** Smooth cubic trail through topic centres (used when a course has no hand-tuned trail). */
export function trailFromPoints(points: { x: number; y: number }[]) {
  if (points.length < 2) return "";
  let d = `M${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const dy = p1.y - p0.y;
    d += ` C${p0.x} ${p0.y + dy * 0.55} ${p1.x} ${p1.y - dy * 0.55} ${p1.x} ${p1.y}`;
  }
  return d;
}

/** Canvas height needed to show n topics (never shorter than the 834 design frame). */
export function pathCanvasHeight(n: number) {
  return Math.max(834, PATH_TOP + Math.max(0, n - 1) * PATH_NODE_GAP + 110);
}

/** Default node layout for a new course: a lazy S-curve down the canvas. */
export function defaultTopicPositions(n: number) {
  const xs = [330, 450, 330, 210, 330, 450, 330];
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) out.push({ x: xs[i % xs.length], y: PATH_TOP + i * PATH_NODE_GAP });
  return out;
}

export function formatSeconds(total: number) {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
