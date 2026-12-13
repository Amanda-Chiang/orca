/**
 * Learner-evidence types. Evidence is append-only; every learner-facing state
 * (objective status, topic progress, island level) is computed from it.
 */
import type { Objective, QuestionTier } from "../data.ts";

export type Outcome = "correct" | "partial" | "incorrect";

/**
 * How an answer was judged. "self" = the student marked it without a grader; it counts as assisted.
 * "claude" = Claude graded it against the stored key through the connector; it counts as graded, not self.
 */
export type Grader = "choice" | "exact" | "rubric" | "self" | "claude";

/** How much help Claude gave before the answer: none = full credit, hint = half credit (rated Hard), shown = a miss (rated Again). */
export type Help = "none" | "hint" | "shown";

/** The kind of mistake behind a wrong or partly right answer, from a fixed list. */
export type ErrorType = "arithmetic" | "units" | "sign" | "misread" | "notation" | "concept";

/** Where the answer happened: a topic quiz, one of the scheduled sessions, or a question Claude asked through the connector (graded as self-marked). */
export type EvidenceSource = "quiz" | "quick-review" | "deep-review" | "requiz" | "connector";

/** One graded answer to one question. */
export interface AnswerEvent {
  kind: "answer";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
  questionId: string;
  /** Absent/1 replays historical credit rules; 2 requires objective-level assessment. */
  policyVersion?: 1 | 2;
  tier: QuestionTier | null;
  outcome: Outcome;
  grader: Grader;
  source: EvidenceSource;
  /** One quiz run. A review check missed in a session can only be passed in a later session. */
  sessionId: string;
  /** The student's own words, when they came through the connector (stored for audit; never read by the fold). */
  response?: string;
  /** How much help Claude gave (connector answers); absent = none. */
  help?: Help;
  /** The student's confidence before the answer was revealed, 1 to 3 (connector answers). */
  confidence?: 1 | 2 | 3;
  /** The kind of mistake, when one was named. */
  errorType?: ErrorType;
  /** What the rubric grader said about a prose answer (shown in the List view's History; never read by the fold). */
  graderNote?: GraderNote;
}

/** The rubric grader's verdict as the student saw it: its sentence, the required ideas it found, a misconception it named. Any part may be missing. */
export interface GraderNote {
  feedback?: string;
  satisfied: string[];
  misconception: string | null;
}

/**
 * A problem Claude set and judged during a cram (no question in the bank): folds like an answer
 * with the event's own id as the question. `basis` says what the judgement rested on: an official
 * solution or a known answer count as graded; Claude alone counts as assisted (half credit).
 */
export interface WorkEvent {
  policyVersion?: 1 | 2;
  kind: "work";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
  /** The problem as the student saw it. */
  problem: string;
  /** The student's own words (stored for audit; never read by the fold). */
  response?: string;
  basis: "official-solution" | "known-answer" | "claude";
  outcome: Outcome;
  source: "connector";
  sessionId: string;
  help?: Help;
  confidence?: 1 | 2 | 3;
  errorType?: ErrorType;
}

/**
 * What the student did in a cram chat. lost: as a struggled flag. got-it: opens a check on an
 * objective not in rotation and not mastered. asked-answer and asked-harder: read by the plan and
 * the recap only. Signals never add credit.
 */
export interface SignalEvent {
  kind: "signal";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
  signal: "got-it" | "lost" | "asked-answer" | "asked-harder";
  note: string | null;
  source: "connector";
  sessionId: string;
}

/**
 * The student marked a weak spot mastered by hand (the course's List view; owner, 2026-11-22:
 * "trust the student"). Mastered at once, shown as marked by them, with a spaced check
 * MASTERY_RULES.markedCheckDays later; the next answer or flag takes over as usual. Never credit.
 */
export interface MarkEvent {
  kind: "mark";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
}

/**
 * The student took a weak spot off their list (the List view's or Review's filled flag, confirmed;
 * owner, 2026-12-13). Out of rotation at once: unseen, or verified if Orca once saw it answered fully
 * right, and never due until the next miss or flag. Nothing else changes (credit and FSRS's memory
 * estimate stay as history). Never credit.
 */
export interface UnflagEvent {
  kind: "unflag";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
}

/** Where a struggle flag came from (`evidence_events.flag_source`). */
export type FlagSource = "homework" | "handwritten-marker" | "connector" | "connector-struggled" | "slide" | "manual";

/** struggled: back to learning and the full mastery bar. check: one question (src/lib/mastery/flags.ts). */
export type FlagStrength = "struggled" | "check";

/**
 * A struggle flag: the student (or Claude, through the connector) says they don't have an
 * objective. A struggled flag puts the objective in rotation, back to learning; a check flag asks
 * one question. Never credit ("I don't get it" is believed, "I get it" is not).
 */
export interface ConfusionEvent {
  kind: "confusion";
  id: string;
  /** ISO timestamp. */
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
  /** The upload it's about; null for manual and connector flags. */
  materialId: string | null;
  /** The student's own words (a reflection, a marked passage, what they said to Claude); null for slide and manual flags. */
  note: string | null;
  flagSource: FlagSource;
  /** The page in `materialId` (a .pptx: the slide); null when the flag isn't about a page. */
  page: number | null;
}

/** A course-grounded criterion. Rubric definitions are evidence, not per-learner course structure. */
export interface AssessmentCriterion {
  id: string;
  description: string;
  required: boolean;
}
export interface ObjectiveRubric {
  version: string;
  objective: string;
  criteria: AssessmentCriterion[];
}
export type CriterionVerdict = "demonstrated" | "partial" | "not-demonstrated" | "unknown";
export interface AssessmentJudgment {
  criterionId: string;
  verdict: CriterionVerdict;
  evidenceIds: string[];
  explanation: string;
}
/** The client's verbatim report; authenticity is not implied by structural validation. */
export interface AssessmentEvidence {
  id: string;
  prompt: string;
  quote: string;
  help: Help;
  basis: "official-solution" | "known-answer" | "rubric";
  /** Existing answer/work event, when the performance has already been recorded. */
  eventId?: string;
  /** Why objective-level reasoning differs from the original whole-answer verdict. */
  reassessmentReason?: string;
}
export interface AssessmentPayload {
  idempotencyKey: string;
  /** Current objective snapshot revision, checked atomically by the persistence layer. */
  expectedRevision: number;
  targetProgress: number | null;
  rubric: ObjectiveRubric;
  judgments: AssessmentJudgment[];
  evidence: AssessmentEvidence[];
  gaps: string[];
  rationale: string;
  confirmed: boolean;
  guideVersion: string;
  provenance?: { client?: string; model?: string };
}
export interface AssessmentEvent {
  kind: "assessment";
  id: string;
  at: string;
  courseId: string;
  topicId: string;
  objectiveId: string;
  source: EvidenceSource;
  sessionId: string;
  policyVersion: 2;
  assessment: AssessmentPayload;
}

/** The append-only learner log. Every learner-facing state is computed from it. */
export type EvidenceEvent = AnswerEvent | ConfusionEvent | WorkEvent | SignalEvent | MarkEvent | UnflagEvent | AssessmentEvent;

/** The part of an objective the mastery code reads. */
export type ObjectiveInfo = Pick<Objective, "id" | "topicId" | "name" | "review" | "mergedInto">;

/**
 * unseen / verified / check-due: not in rotation (never due, except check-due's one question).
 * The rest: in rotation (a struggled flag, a wrong or partly right answer, or mastered before
 * MASTERY_RULES.rotationSince), under the mastery bar and FSRS spacing.
 */
export type ObjectiveStatus = "unseen" | "verified" | "check-due" | "learning" | "mixed-up" | "mastered" | "fading" | "retired";

export interface ObjectiveState {
  /** For adaptive policy: demonstrated understanding, distinct from FSRS recall. */
  learningProgress?: number | null;
  confirmationPending?: boolean;
  assessmentPending?: boolean;
  assessmentId?: string | null;
  assessmentAt?: string | null;
  rubric?: ObjectiveRubric | null;
  /** Explicit rotation membership: adaptive mastery can be visible without being a weak point. */
  inRotation?: boolean;
  objectiveId: string;
  status: ObjectiveStatus;
  /** Credit toward mastery: 1 per first-try unaided correct question, 0.5 for self-marked or partial. */
  credit: number;
  /** Distinct calendar days on which credit was earned. */
  creditDays: number;
  /** FSRS stability (days for predicted recall to fall to 90%); null until mastered. */
  stabilityDays: number | null;
  /** ISO time the next spaced check is due; null until mastered. */
  dueAt: string | null;
  /** Successful unaided checks made at or after their due time. */
  spacedChecks: number;
  /** FSRS's predicted chance of recalling it right now (0–1); null before any answer. */
  recall: number | null;
  lastEvidenceAt: string | null;
  /** Mastered because the student marked it so (a MarkEvent), with no answer or flag since. */
  markedByStudent: boolean;
}
