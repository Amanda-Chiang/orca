"use client";

import type { SlideFlagsReply } from "@/lib/server/slide-flags";

/**
 * The app's state, on Supabase (Phase 4, plan decisions 1, 4 and 5).
 *
 * `OrcaProvider` loads everything the signed-in student has once (`my_data()`, one consistent
 * read) into the same state screens read before, and every action is an optimistic local update
 * plus a save, run one at a time in order (a course is saved before its upload, an upload's
 * material before its run). A save that fails shows "Couldn't save: …", cancels the saves queued
 * behind it (they may build on it), and reads everything again from the database, so the screen
 * matches what was saved; an answer that couldn't be saved isn't counted.
 *
 * Where each kind of data is saved:
 * - course structure (topics, objectives, questions, relations, runs): `save_structure`, only the
 *   rows that changed;
 * - evidence (answers and reflections' confusion): `POST /api/evidence`, which stamps the time and
 *   returns the objective's new snapshot;
 * - everything else (courses, settings, materials, calendar, finished sessions, the profile):
 *   direct inserts and updates under row-level security.
 *
 * Objective state comes from the server's snapshots (`objective_state`, rebuilt by
 * `GET /api/state` when stale); the streak, last seen, poor sessions and deep-review cadence are
 * computed from the loaded events, with day boundaries in the profile's timezone.
 *
 * Uploaded files go to Storage and are read on the server (`src/lib/uploads.ts`); the server's jobs
 * build their topics, objectives and questions and top up the stock after sessions, and the
 * screens that follow a job call `refresh()` when it finishes. Run records are the server's: the
 * store reads them, never writes them. The bring-your-own model setting is kept in memory only (it
 * holds a key; Settings no longer shows it). Older localStorage state (`orca:v3`–`orca:v8`
 * and the page text uploads used to keep, `orca:materialPages`) is removed.
 */
import { withHistory } from "@/lib/course/scope-history";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import {
  type CalendarEvent,
  type Exam,
  type FeedbackReason,
  type QuestionRating,
  type SessionProgress,
  type Course,
  type ExamScope,
  type Material,
  type QuizResult,
  type Objective,
  type PipelineRun,
  type Relation,
  type CourseSchedule,
  type ReviewConfig,
  DEFAULT_CONFIG,
  NO_SCHEDULE,
  shortName,
  trailTopics,
  slugify,
} from "./data";
import type { LlmConfig } from "./llm";
import { type AvatarId, DEFAULT_AVATAR } from "./avatars";
import type { QuizQuestion } from "./data";
import type { AnswerEvent, ConfusionEvent, EvidenceEvent, MarkEvent, UnflagEvent } from "./mastery/types";
import type { CourseStructure } from "./course/ops";
import { type CourseMastery, courseMastery } from "./mastery/course-mastery";
import { type TodoCard, todoCards } from "./mastery/todo";
import { warmUpCandidates } from "./mastery/warmup";
import { assembleQuickReview, durationSeconds, lastSeenOf, sessionCandidates } from "./mastery/session";
import { askableQuestions } from "./askable";
import { type CourseAgenda, agendaWeights, courseAgenda, examInWindow, survivingTopic } from "./mastery/agenda";
import { type ObjectiveAccumulator, dayKeyIn, stateAt } from "./mastery/objective-state";
import { masteryPercent } from "./mastery/percent";
import { isUsable } from "./mastery/snapshots";
import { courseObjectiveWeights, examScopeWeights } from "./course/weights";
import { laidOut } from "./course/layout";
import { VARIANT_CYCLE, placeIslands } from "./course/islands";
import { crammingExam, examTopicIds } from "./course/exam-card";
import { streakDays } from "./mastery/streak";
import { browserSupabase } from "./supabase/browser";
import { type MyData, type StructureState, calendarToRow, courseToRow, defaultsToRow, examToRow, isEmpty, progressKey, progressToRow, loadedState, materialInsertRow, sessionFromRow, sessionToRow, structureRows } from "./supabase/app-rows";
import { snapshotFromRow } from "./supabase/rows";
import { confusionEventId } from "./mastery/ids";
import { resolveObjectiveId } from "./mastery/catalogue";
import type { Json } from "./supabase/database.types";
import { type OnboardingState, TIPS_OFF, mergeOnboarding, onboardingFromProfile, withSeen } from "./onboarding/state";
import { useNow } from "@/hooks/useNow";
import { type ClientReport, errorOf, pagePattern, reportClient } from "@/lib/client-log";

interface OrcaState {
  courses: Course[];
  events: CalendarEvent[];
  /** Each course's exams (their dates and the topics they cover). */
  exams: Exam[];
  /** questionId → the student's thumbs up or down; a thumbs-down question isn't asked again. */
  feedback: Record<string, QuestionRating>;
  /** Unfinished sessions, by `progressKey(courseId, kind)`. */
  progress: Record<string, SessionProgress>;
  materials: Material[];
  configs: Record<string, ReviewConfig>;
  /** Explicit course settings, if any. Null inherits the account default. */
  configOverrides: Record<string, ReviewConfig | null>;
  /** When each course meets and its review weekdays (course-only); null = not set. Saved with the course's settings, then `refresh()`. */
  schedules: Record<string, CourseSchedule | null>;
  /** Notes for Orca for all classes, and per course; null = none. Saved through their routes, then `refresh()`. */
  accountNotes: string | null;
  courseNotes: Record<string, string | null>;
  /** How the student marks confusion in their handwritten notes (Settings); null = not described. Saved through its route, then `refresh()`. */
  markerNotes: string | null;
  /** Account defaults, used by every course without an explicit override. */
  defaultConfig: ReviewConfig;
  results: QuizResult[];
  onboarded: boolean;
  /** Whether this student is an admin (`profiles.is_admin`); the home page then links to /admin. */
  isAdmin: boolean;
  /** The onboarding tips: which were seen, whether all were skipped (off until the student's data is in). */
  onboarding: OnboardingState;
  /** The student's IANA timezone (profile); every day boundary uses it. */
  timezone: string;
  /** The student's sea-buddy avatar (profile), shown in the top bar. */
  avatar: AvatarId;
  /** The name given at sign-up (profile); null when none. */
  name: string | null;
  /** The student's own model connection (bring-your-own-LLM). In memory only: it holds a key. */
  llm: LlmConfig | null;
  /** Generated questions: courseId → topicId → questions. */
  questionBank: Record<string, Record<string, QuizQuestion[]>>;
  /** Course structure: courseId → objectiveId → objective. Created once, at upload; archived or merged, never deleted. */
  objectives: Record<string, Record<string, Objective>>;
  /** courseId → relations between topics (used-in, has-a-kind, alternative-to, related), from uploads. */
  relations: Record<string, Relation[]>;
  /** Every upload's pipeline run, oldest first. */
  runs: PipelineRun[];
  /** Append-only answer log. Every learner-facing state is computed from it (objective state through snapshots). */
  evidence: EvidenceEvent[];
  /** courseId → objectiveId → the server's snapshot of that objective's fold. No entry: unseen. */
  snapshots: Record<string, Record<string, ObjectiveAccumulator>>;
  /**
   * Ids of `evidence` events posted but not yet confirmed by the server. Objective state folds them
   * onto the snapshots meanwhile (`withPending`), so the screen moves the moment an answer is given;
   * the server's reply replaces the guess. A reload starts empty.
   */
  pendingEvidence: string[];
}

/** Where the provider is with the signed-in student's data. */
export type LoadStatus = "loading" | "signed-out" | "ready" | "failed";

const LEGACY_KEYS = ["orca:v3", "orca:v4", "orca:v5", "orca:v6", "orca:v7", "orca:v8", "orca:materialPages"];

const initialState: OrcaState = {
  courses: [],
  events: [],
  exams: [],
  feedback: {},
  progress: {},
  materials: [],
  configs: {},
  configOverrides: {},
  schedules: {},
  accountNotes: null,
  markerNotes: null,
  courseNotes: {},
  defaultConfig: DEFAULT_CONFIG,
  results: [],
  onboarded: false,
  isAdmin: false,
  onboarding: TIPS_OFF,
  timezone: "UTC",
  avatar: DEFAULT_AVATAR,
  name: null,
  llm: null,
  questionBank: {},
  objectives: {},
  relations: {},
  runs: [],
  evidence: [],
  snapshots: {},
  pendingEvidence: [],
};

interface OrcaActions {
  /** A new, empty course; `schedule` is when it meets, if the student said; `config` its own review settings (null inherits the account's). */
  addCourse: (name: string, schedule: CourseSchedule | null, config: ReviewConfig | null) => Course;
  /** Rename a course without changing its stable URL slug or compact labels elsewhere. */
  renameCourse: (courseId: string, name: string) => void;
  setConfig: (courseId: string, config: ReviewConfig) => void;
  clearConfigOverride: (courseId: string) => void;
  /** A course's exams (the exams table): add one, rename it, move it, change its topics, or remove it. */
  addExam: (courseId: string, title: string, date: string, topicIds: string[]) => void;
  updateExam: (id: string, change: { title?: string; date?: string; topicIds?: string[]; cramming?: boolean; scope?: ExamScope | null }) => void;
  removeExam: (id: string) => void;
  /** Save an unfinished session's progress (after every question), or clear it (`null`, when it finishes or is abandoned). */
  saveProgress: (courseId: string, kind: SessionProgress["kind"], progress: SessionProgress | null) => void;
  /** Thumbs up or down on a question (a later one replaces it); null clears it. */
  rateQuestion: (courseId: string, questionId: string, rating: QuestionRating["rating"] | null, reason?: FeedbackReason | null, note?: string | null) => void;
  /** Account defaults, inherited by courses without an override. */
  setDefaults: (config: ReviewConfig) => void;
  /**
   * Add a material to its course (and its due date to the calendar). `saved`: the server already
   * recorded it (an uploaded file, `src/lib/uploads.ts`); otherwise it's saved here as a record
   * without a file. The caller picks its id.
   */
  addMaterial: (m: Material, opts?: { saved?: boolean }) => void;
  recordQuiz: (r: Omit<QuizResult, "finishedAt">) => void;
  /** Append one graded answer. The only way learner state changes. Not counted if it can't be saved. */
  /** `gradeId`: what POST /api/grade returned for a rubric-graded answer, so the server records the assessment it kept. */
  recordEvidence: (e: Omit<AnswerEvent, "id" | "at" | "kind">, gradeId?: string) => void;
  /** A homework reflection: one confusion event per objective the student confirmed, and the note kept on the material. */
  recordReflection: (materialId: string, note: string, events: Array<Omit<ConfusionEvent, "id" | "at" | "kind" | "materialId" | "note" | "flagSource" | "page">>) => void;
  /** "This is hard": one struggled flag from `manual` per objective (random ids, so flagging again later is recorded again). */
  flagObjectives: (courseId: string, objectiveIds: readonly string[]) => void;
  /** The List view's "mark as mastered": one mark per objective (rules v5: mastered at once, checked later). Not counted if it can't be saved. */
  markMastered: (courseId: string, objectiveIds: readonly string[]) => void;
  /** Un-flag: take weak spots off the student's list (out of rotation; rules v6). */
  unflagObjectives: (courseId: string, objectiveIds: readonly string[]) => void;
  /** Ask for questions for flagged objectives that have none (a flag top-up); nothing when they all have some. */
  requestQuestions: (courseId: string, objectiveIds: readonly string[]) => void;
  /** "Which slides were hard?": one struggle flag (source slide) per objective, on the first selected page that names it. */
  flagSlides: (courseId: string, materialId: string, pages: ReadonlyArray<{ page: number; objectiveIds: readonly string[] }>, submissionId: string) => Promise<void>;
  setOnboarded: (v: boolean) => void;
  /** These onboarding tips were seen (or dismissed): they don't show again. */
  markTipsSeen: (ids: readonly string[]) => void;
  /** "Skip all tips": none shows again, on any device. */
  skipTips: () => void;
  /** The student's display name (profile), independent of the sign-in email. */
  setName: (name: string) => void;
  setTimezone: (timezone: string) => void;
  setAvatar: (avatar: AvatarId) => void;
  setLlm: (c: LlmConfig | null) => void;
  /**
   * Read everything again from the database, after the saves already queued (a job finished on the
   * server: its topics, objectives, questions and run are there now). Resolves when it landed.
   */
  refresh: () => Promise<void>;
  /** Resolves when every save queued so far has finished (or failed). */
  afterSaves: () => Promise<void>;
  /** Apply a review operation (`src/lib/course/ops.ts`) to one course's topics, objectives and questions. */
  editStructure: (courseId: string, op: (s: CourseStructure) => CourseStructure) => void;
  /** Hide the last save error. */
  dismissSaveError: () => void;
  /** Try loading again after a failure. */
  reload: () => void;
}

type OrcaContextValue = OrcaState &
  OrcaActions & {
    /** The load finished (or there is nobody signed in); screens show empty states only after this. */
    hydrated: boolean;
    status: LoadStatus;
    loadError: string | null;
    /** Saves still in flight. */
    saving: number;
    /** "Couldn't save: …" for the last save that failed (the state was then read again from the database). */
    saveError: string | null;
    /** The last top-up a batch of struggle flags started (`FlagTopUpWatcher` follows it); null before any. */
    flagTopUpRun: string | null;
  };

const OrcaContext = createContext<OrcaContextValue | null>(null);


/* ── Talking to Supabase ──────────────────────────────────────────────── */

/** An update's result (with `.select("id")`): it must have changed a row, or the save didn't happen. */
function mustChange(result: { data: unknown[] | null; error: { message: string } | null }): void {
  if (result.error) throw new Error(result.error.message);
  if (!result.data?.length) throw new Error("nothing was changed (it may be gone, or not yours)");
}

/** A Supabase result's data, or a thrown Error with its message. */
function must<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

/** The server already holds this event (409 with `duplicate`): the save it belongs to is done. */
class DuplicateEventError extends Error {}

/** A request the server refused: its status and request id go into the failure report. */
class HttpError extends Error {
  constructor(message: string, readonly status: number, readonly requestId: string | null) {
    super(message);
  }
}

/** Whole days from one YYYY-MM-DD day to another. */
function wholeDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A failed load, reported to the app's log (2026-11-30). */
function reportLoadFail(what: string, e: unknown) {
  reportClient({ event: "client.load-fail", route: pagePattern(window.location.pathname), error: errorOf(e), data: { what, status: null } });
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = (await res.json().catch(() => null)) as (T & { error?: string; duplicate?: boolean }) | null;
  if (res.status === 409 && out?.duplicate) throw new DuplicateEventError(out.error);
  if (!res.ok) throw new HttpError(out?.error ?? `the server answered ${res.status}`, res.status, res.headers.get("x-request-id"));
  if (out === null) throw new Error("the server sent nothing back");
  return out;
}

type Recorded = { event: EvidenceEvent; countsFor: string | null; snapshot: { objectiveId: string; accumulator: ObjectiveAccumulator } | null; assessment?: EvidenceEvent | null };

/** One course's snapshots through GET /api/state (stale ones are rebuilt there). */
async function fetchSnapshots(courseId: string): Promise<Record<string, ObjectiveAccumulator>> {
  const res = await fetch(`/api/state?course=${encodeURIComponent(courseId)}`, { cache: "no-store" });
  const out = (await res.json().catch(() => null)) as { objectives?: Array<{ objectiveId: string; accumulator: ObjectiveAccumulator }>; error?: string } | null;
  if (!res.ok || !out?.objectives) throw new Error(out?.error ?? `the server answered ${res.status}`);
  return Object.fromEntries(out.objectives.map((o) => [o.objectiveId, o.accumulator]));
}

/** Everything the signed-in student has, with fresh snapshots for every course. */
/**
 * After the server's reply: if the browser's guess for the objective (its snapshot extended by this
 * one event, `withPending`) shows the student something other than the server's snapshot, say so in
 * the console, with ids only. The reply wins either way; this is how drift between the two folds gets
 * noticed. Never throws: a failure here must not fail the save.
 */
function reportGuessDrift(s: OrcaState, local: EvidenceEvent, out: Recorded) {
  if (!out.snapshot) return;
  const { objectiveId, accumulator } = out.snapshot;
  const courseId = out.event.courseId;
  try {
    const course = s.courses.find((c) => c.id === courseId);
    if (!course) return;
    const now = new Date();
    const guess = courseMastery({
      courseId,
      topicIds: trailTopics(course).map((t) => t.id),
      bank: s.questionBank[courseId] ?? {},
      catalogue: s.objectives[courseId] ?? {},
      evidence: s.evidence,
      snapshots: new Map(Object.entries(s.snapshots[courseId] ?? {})),
      // Earlier events were confirmed before this one was sent (saves run in order); later ones aren't the server's yet.
      pending: new Set([local.id]),
      now,
      dayKey: dayKeyIn(s.timezone),
    }).objectives.get(objectiveId);
    const server = stateAt(objectiveId, accumulator, now);
    if (guess && guess.status === server.status && masteryPercent(guess) === masteryPercent(server)) return;
    console.warn(
      JSON.stringify({
        level: "warn",
        event: "evidence.guess-drift",
        courseId,
        objectiveId,
        eventId: local.id,
        guessed: guess ? { status: guess.status, percent: masteryPercent(guess) } : null,
        server: { status: server.status, percent: masteryPercent(server) },
      }),
    );
  } catch (e) {
    console.warn(JSON.stringify({ level: "warn", event: "evidence.guess-drift", courseId, objectiveId, eventId: local.id, reason: "error", error: e instanceof Error ? e.message.slice(0, 500) : String(e) }));
  }
}

async function loadAll(): Promise<Omit<OrcaState, "llm">> {
  const data = must(await browserSupabase().rpc("my_data")) as unknown as MyData;
  const loaded = loadedState(data);
  const snapshots: OrcaState["snapshots"] = Object.fromEntries(loaded.courses.map((c) => [c.id, {}]));
  const staleCourses = new Set<string>();
  for (const row of loaded.snapshots) {
    const s = snapshotFromRow(row);
    if (isUsable(s)) snapshots[row.course_id][s.objectiveId] = s.accumulator;
    else staleCourses.add(row.course_id);
  }
  await Promise.all([...staleCourses].map(async (id) => (snapshots[id] = await fetchSnapshots(id))));
  const { snapshots: _rows, ...rest } = loaded;
  void _rows;
  return { ...rest, defaultConfig: loaded.defaultConfig ?? DEFAULT_CONFIG, snapshots, pendingEvidence: [] };
}

async function sessionUser(): Promise<string | null> {
  const { data, error } = await browserSupabase().auth.getSession();
  if (error) throw new Error(error.message);
  return data.session?.user.id ?? null;
}

/** The next free slug for a new course ("logic", then "logic-2", …). */
function freeSlug(name: string, taken: readonly string[]): string {
  const base = slugify(name) || "course";
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

function structureOf(s: OrcaState, courseId: string): StructureState {
  const course = s.courses.find((c) => c.id === courseId);
  if (!course) throw new Error(`No course ${courseId}`);
  return { topics: course.topics, objectives: s.objectives[courseId] ?? {}, bank: s.questionBank[courseId] ?? {}, relations: s.relations[courseId] ?? [] };
}

function withStructure(s: OrcaState, courseId: string, next: StructureState): OrcaState {
  return {
    ...s,
    courses: s.courses.map((c) => (c.id === courseId ? { ...c, topics: next.topics } : c)),
    objectives: { ...s.objectives, [courseId]: next.objectives },
    questionBank: { ...s.questionBank, [courseId]: next.bank },
    relations: { ...s.relations, [courseId]: next.relations },
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function OrcaProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<OrcaState>(initialState);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const stateRef = useRef(state);
  useLayoutEffect(() => {
    stateRef.current = state;
  });
  /** Saves in flight, also on <html data-saving> right away (tests wait for it before navigating away). */
  const inFlight = useRef(0);
  /** The user the state belongs to (null: signed out), and the one a load is running for. */
  const loadedFor = useRef<string | null | undefined>(undefined);
  const queue = useRef<Promise<void>>(Promise.resolve());
  /** Moves on when a save fails (and again when the resync after it lands); saves from an older epoch are cancelled. */
  const epoch = useRef(0);
  /** True while the state is being read again after a failed save; actions meanwhile are refused (below). */
  const resyncing = useRef(false);
  /** Quiz sessions with an answer that couldn't be saved: their score is never saved as a finished session. */
  const failedSessions = useRef(new Set<string>());
  const pathname = usePathname();

  // Old local state is gone for good (accounts start fresh).
  useEffect(() => {
    try {
      for (const key of LEGACY_KEYS) window.localStorage.removeItem(key);
    } catch {
      /* storage may be unavailable */
    }
  }, []);

  const load = useCallback(async (force = false) => {
    let userId: string | null;
    try {
      userId = await sessionUser();
    } catch (e) {
      loadedFor.current = undefined;
      setState(initialState);
      setLoadError(`Couldn't load your courses: ${message(e)}`);
      reportLoadFail("session", e);
      setStatus("failed");
      return;
    }
    if (!force && loadedFor.current === userId) return;
    loadedFor.current = userId;
    if (userId === null) {
      setState(initialState);
      setLoadError(null);
      setStatus("signed-out");
      return;
    }
    setStatus("loading");
    setLoadError(null);
    try {
      const loaded = await loadAll();
      if (loadedFor.current !== userId) return; // someone else signed in meanwhile
      setState((s) => ({ ...initialState, ...loaded, llm: s.llm }));
      setStatus("ready");
    } catch (e) {
      if (loadedFor.current !== userId) return;
      setState(initialState);
      setLoadError(`Couldn't load your courses: ${message(e)}`);
      reportLoadFail("my_data", e);
      setStatus("failed");
    }
  }, []);

  // Load for whoever is signed in, and again when that changes (sign-in and sign-out navigate).
  useEffect(() => {
    // Loading from the database is what this effect is for.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, pathname]);
  useEffect(() => {
    const { data } = browserSupabase().auth.onAuthStateChange(() => void load());
    return () => data.subscription.unsubscribe();
  }, [load]);

  const count = useCallback((delta: number) => {
    inFlight.current += delta;
    document.documentElement.dataset.saving = String(inFlight.current);
    setSaving(inFlight.current);
  }, []);

  /**
   * Put the screen back in step with the database after a failed save: read everything again and
   * replace the local state (an answer that wasn't saved disappears, so it isn't counted). Runs in
   * the queue, after the saves it cancelled. Everything done on screen before it finishes is
   * replaced by what it read, so those actions' saves are cancelled too (the epoch moves on again).
   */
  const resync = useCallback(async () => {
    resyncing.current = true;
    try {
      const loaded = await loadAll();
      setState((s) => ({ ...initialState, ...loaded, llm: s.llm }));
    } catch (e) {
      loadedFor.current = undefined;
      setState(initialState);
      setLoadError(`Couldn't load your courses after a failed save: ${message(e)}`);
      reportLoadFail("my_data", e);
      setStatus("failed");
    } finally {
      epoch.current += 1;
      resyncing.current = false;
    }
  }, []);

  /**
   * Run a save after the ones before it. Nothing is retried and nothing is undone by hand: if it
   * throws, the error is shown, every save queued behind it is cancelled (they may build on it),
   * and the state is read again from the database, so the screen matches what was saved.
   */
  const save = useCallback(
    (run: () => Promise<void>, opts: { onFail?: () => void; op: string; milestone?: () => ClientReport | null }) => {
      if (resyncing.current) {
        // The screen is about to be replaced by what the database holds; a change made now would be
        // lost with no trace, so it's refused with its own message instead (its optimistic update goes
        // with the reload).
        opts.onFail?.();
        setSaveError("Orca is reloading your data after a save that failed; that change wasn't saved. Try it again in a moment.");
        return;
      }
      const mine = epoch.current;
      count(1);
      queue.current = queue.current.then(async () => {
        try {
          if (mine !== epoch.current) return; // cancelled by an earlier failure
          try {
            await run();
          } catch (e) {
            // Reported outside the queue (a keepalive fetch), so it never holds <html data-saving>.
            reportClient({ event: "client.save-fail", route: pagePattern(window.location.pathname), error: errorOf(e), data: { operation: opts.op, status: e instanceof HttpError ? e.status : null, failedRequestId: e instanceof HttpError ? e.requestId : null } });
            opts.onFail?.();
            epoch.current += 1;
            setSaveError(`Couldn't save: ${message(e)}${inFlight.current > 1 ? " (changes made after it weren't saved either)" : ""}`);
            count(1);
            queue.current = queue.current.then(resync).finally(() => count(-1));
            return;
          }
          // Saved: the milestone it is (2026-11-30). Its own try, so a bug here never reads as a failed save.
          try {
            const m = opts.milestone?.();
            if (m) reportClient(m);
          } catch {
            // Reporting never breaks a save.
          }
        } finally {
          count(-1);
        }
      });
    },
    [count, resync],
  );

  /** Re-read one course's snapshots after a change that can mark them stale (merges, re-tags, archives). */
  const refreshSnapshots = useCallback(async (courseId: string) => {
    const fresh = await fetchSnapshots(courseId);
    setState((s) => ({ ...s, snapshots: { ...s.snapshots, [courseId]: fresh } }));
  }, []);

  /** After a save landed: re-read snapshots. A failure here doesn't undo the save; it says progress may be out of date. */
  const refreshAfterSave = useCallback(async (courseIds: string[]) => {
    try {
      await Promise.all(courseIds.map((id) => refreshSnapshots(id)));
    } catch (e) {
      setSaveError(`Saved, but couldn't refresh your progress: ${message(e)}. Reload the page to see it.`);
    }
  }, [refreshSnapshots]);

  /** Save a course's structure change (the rows that changed), then fresh snapshots. */
  const saveStructure = useCallback(
    (courseId: string, before: StructureState, after: StructureState) => {
      const rows = structureRows(before, after);
      if (isEmpty(rows)) return;
      save(
        async () => {
          must(await browserSupabase().rpc("save_structure", { course: courseId, rows: rows as unknown as Json }));
          await refreshAfterSave([courseId]);
        },
        { op: "saveStructure" },
      );
    },
    [save, refreshAfterSave],
  );

  const addCourse = useCallback<OrcaActions["addCourse"]>(
    (name, schedule, config) => {
      const s = stateRef.current;
      const n = s.courses.length;
      const newId = crypto.randomUUID();
      const course: Course = {
        id: newId,
        slug: freeSlug(name, s.courses.map((c) => c.slug)),
        name,
        short: shortName(name),
        variant: VARIANT_CYCLE[n % VARIANT_CYCLE.length],
        // Its spot on the courses map (the map places islands from the course ids; this records the same spot).
        pos: placeIslands([...s.courses.map((c) => c.id), newId])[n],
        topics: [],
      };
      const id = course.id;
      setState((s) => ({
        ...s,
        courses: [...s.courses, course],
        configs: { ...s.configs, [id]: config ?? s.defaultConfig },
        configOverrides: { ...s.configOverrides, [id]: config },
        schedules: { ...s.schedules, [id]: schedule },
        courseNotes: { ...s.courseNotes, [id]: null },
        objectives: { ...s.objectives, [id]: {} },
        relations: { ...s.relations, [id]: [] },
        snapshots: { ...s.snapshots, [id]: {} },
      }));
      save(
        async () => void must(await browserSupabase().from("courses").insert(courseToRow(course, config, schedule))),
        { op: "addCourse", milestone: () => ({ event: "course.create", route: "/new-course", courseId: course.id, data: { via: "app" } }) },
      );
      return course;
    },
    [save],
  );

  const renameCourse = useCallback<OrcaActions["renameCourse"]>(
    (courseId, name) => {
      const clean = name.trim();
      if (!clean) throw new Error("A course needs a name");
      const course = stateRef.current.courses.find((c) => c.id === courseId);
      if (!course) throw new Error(`No course ${courseId}`);
      if (course.name === clean) return;
      setState((s) => ({ ...s, courses: s.courses.map((c) => (c.id === courseId ? { ...c, name: clean } : c)) }));
      save(
        async () => {
          mustChange(await browserSupabase().from("courses").update({ name: clean }).eq("id", courseId).select("id"));
        },
        { op: "renameCourse" },
      );
    },
    [save],
  );

  const setConfig = useCallback<OrcaActions["setConfig"]>(
    (courseId, config) => {
      setState((s) => ({ ...s, configs: { ...s.configs, [courseId]: config }, configOverrides: { ...s.configOverrides, [courseId]: config } }));
      const course = stateRef.current.courses.find((c) => c.id === courseId);
      if (!course) throw new Error(`No course ${courseId}`);
      save(
        async () => {
          mustChange(await browserSupabase().from("courses").update({ review_config: config as unknown as Json }).eq("id", courseId).select("id"));
        },
        { op: "setConfig", milestone: () => ({ event: "course.settings", route: pagePattern(window.location.pathname), courseId, data: { changed: ["reviewConfig"] } }) },
      );
    },
    [save],
  );

  const clearConfigOverride = useCallback<OrcaActions["clearConfigOverride"]>(
    (courseId) => {
      const fallback = stateRef.current.defaultConfig;
      setState((s) => ({ ...s, configs: { ...s.configs, [courseId]: fallback }, configOverrides: { ...s.configOverrides, [courseId]: null } }));
      save(async () => mustChange(await browserSupabase().from("courses").update({ review_config: null }).eq("id", courseId).select("id")), {
        op: "clearConfigOverride",
        milestone: () => ({ event: "course.settings", route: pagePattern(window.location.pathname), courseId, data: { changed: ["reviewConfig"] } }),
      });
    },
    [save],
  );

  const addExam = useCallback<OrcaActions["addExam"]>(
    (courseId, title, date, topicIds) => {
      const exam: Exam = { id: crypto.randomUUID(), courseId, title, date, topicIds, cramming: false, scope: null };
      setState((s) => ({ ...s, exams: [...s.exams, exam] }));
      save(async () => void must(await browserSupabase().from("exams").insert(examToRow(exam))), {
        op: "addExam",
        milestone: () => ({ event: "exam.set", route: pagePattern(window.location.pathname), courseId, examId: exam.id, data: { via: "app", cramming: exam.cramming, removed: false } }),
      });
    },
    [save],
  );

  const updateExam = useCallback<OrcaActions["updateExam"]>(
    (id, given) => {
      // A change to the scope or budget is logged on the scope, as the student's (the connector logs Claude's).
      const was = stateRef.current.exams.find((e) => e.id === id);
      const change = given.scope !== undefined && was ? { ...given, scope: withHistory(was.scope, given.scope, "student", new Date().toISOString(), { before: was.date, after: given.date ?? was.date }) } : given;
      // One cram per course (owner, 2026-11-22): starting one stops the course's others.
      const others = change.cramming && was ? stateRef.current.exams.filter((e) => e.courseId === was.courseId && e.id !== id && e.cramming).map((e) => e.id) : [];
      setState((s) => ({ ...s, exams: s.exams.map((e) => (e.id === id ? { ...e, ...change } : others.includes(e.id) ? { ...e, cramming: false } : e)) }));
      if (others.length) save(async () => mustChange(await browserSupabase().from("exams").update({ cramming: false }).in("id", others).select("id")), { op: "updateExam.stopOthers" });
      const row = {
        ...(change.title !== undefined ? { title: change.title } : {}),
        ...(change.date !== undefined ? { date: change.date } : {}),
        ...(change.topicIds !== undefined ? { topic_ids: change.topicIds } : {}),
        ...(change.cramming !== undefined ? { cramming: change.cramming } : {}),
        ...(change.scope !== undefined ? { scope: change.scope as unknown as Json } : {}),
      };
      // The milestone, from the exam as it was and the change (2026-11-30); worked out after the save, inside its guard.
      const milestone = (): ClientReport | null => {
        if (!was) return null;
        const route = pagePattern(window.location.pathname);
        const scope = change.scope !== undefined ? change.scope : was.scope;
        const dayOf = dayKeyIn(stateRef.current.timezone);
        const today = dayOf(new Date().toISOString());
        const common = { route, courseId: was.courseId, examId: id };
        if (change.cramming === true && !was.cramming) {
          const date = change.date ?? was.date;
          return { event: "cram.enter", ...common, data: { via: "app", days: date ? wholeDays(today, date) : null, hoursTotal: scope?.budget?.hours ?? null, materials: scope?.materialIds?.length ?? null } };
        }
        if (change.cramming === false && was.cramming) {
          const since = was.scope?.budget?.since;
          return { event: "cram.stop", ...common, data: { via: "app", daysIn: since ? wholeDays(dayOf(since), today) : null } };
        }
        return { event: "exam.set", ...common, data: { via: "app", cramming: change.cramming ?? was.cramming, removed: false } };
      };
      save(async () => mustChange(await browserSupabase().from("exams").update(row).eq("id", id).select("id")), { op: "updateExam", milestone });
    },
    [save],
  );

  const saveProgress = useCallback<OrcaActions["saveProgress"]>(
    (courseId, kind, progress) => {
      const key = progressKey(courseId, kind);
      setState((s) => {
        const all = { ...s.progress };
        if (progress) all[key] = progress;
        else delete all[key];
        return { ...s, progress: all };
      });
      save(async () => {
        const db = browserSupabase();
        if (!progress) return void must(await db.from("session_progress").delete().eq("course_id", courseId).eq("kind", kind));
        must(await db.from("session_progress").upsert(progressToRow(progress), { onConflict: "owner_id,course_id,kind" }));
      }, { op: "saveProgress" });
    },
    [save],
  );

  const rateQuestion = useCallback<OrcaActions["rateQuestion"]>(
    (courseId, questionId, rating, reason = null, note = null) => {
      const down = rating === "down";
      setState((s) => {
        const feedback = { ...s.feedback };
        if (rating) feedback[questionId] = { courseId, rating, reason: down ? reason : null, note: down ? note : null };
        else delete feedback[questionId];
        return { ...s, feedback };
      });
      save(async () => {
        const db = browserSupabase();
        if (!rating) return void must(await db.from("question_feedback").delete().eq("question_id", questionId));
        must(
          await db
            .from("question_feedback")
            .upsert({ question_id: questionId, course_id: courseId, rating, reason: down ? reason : null, note: down ? note : null, updated_at: new Date().toISOString() }, { onConflict: "owner_id,question_id" }),
        );
      }, { op: "rateQuestion" });
    },
    [save],
  );

  const removeExam = useCallback<OrcaActions["removeExam"]>(
    (id) => {
      const was = stateRef.current.exams.find((e) => e.id === id);
      setState((s) => ({ ...s, exams: s.exams.filter((e) => e.id !== id) }));
      save(async () => mustChange(await browserSupabase().from("exams").delete().eq("id", id).select("id")), {
        op: "removeExam",
        milestone: () => (was ? { event: "exam.set", route: pagePattern(window.location.pathname), courseId: was.courseId, examId: id, data: { via: "app", cramming: false, removed: true } } : null),
      });
    },
    [save],
  );

  const addMaterial = useCallback<OrcaActions["addMaterial"]>(
    (m, opts) => {
      const event: CalendarEvent | null = m.due
        ? {
            id: crypto.randomUUID(),
            date: m.due,
            kind: m.type === "Homework" ? "hw" : m.type === "Past exam" || m.type === "Practice exam" ? "exam" : "rev",
            title: m.filename.replace(/\.[a-z0-9]+$/i, ""),
            courseId: m.courseId,
          }
        : null;
      setState((s) => ({ ...s, materials: [...s.materials, m], events: event ? [...s.events, event] : s.events }));
      save(
        async () => {
          const db = browserSupabase();
          if (!opts?.saved) must(await db.from("materials").insert(materialInsertRow(m)));
          if (event) must(await db.from("calendar_events").insert(calendarToRow(event, m.id)));
        },
        { op: "addMaterial" },
      );
    },
    [save],
  );

  const recordQuiz = useCallback<OrcaActions["recordQuiz"]>(
    (r) => {
      const local: QuizResult = { ...r, finishedAt: new Date().toISOString() };
      const drop = () => setState((s) => ({ ...s, results: s.results.filter((x) => x !== local) }));
      setState((s) => ({ ...s, results: [...s.results, local] }));
      save(
        async () => {
          // Runs after the session's answer saves (the queue is in order). If one of them failed,
          // the score would count answers that aren't in the record: it isn't saved, and says so.
          if (failedSessions.current.has(r.sessionId)) {
            failedSessions.current.delete(r.sessionId);
            throw new Error("some answers in this quiz couldn't be saved, so its score wasn't recorded");
          }
          const { data: row, error } = await browserSupabase().from("session_results").insert(sessionToRow(r)).select().single();
          if (error) throw new Error(error.message);
          // The database stamps when it finished, on the same clock as the answers.
          const stored = sessionFromRow(row);
          setState((s) => ({ ...s, results: s.results.map((x) => (x === local ? stored : x)) }));
        },
        {
          onFail: drop,
          op: "recordQuiz",
          milestone: () => ({ event: "session.finish", route: pagePattern(window.location.pathname), courseId: r.courseId, sessionId: r.sessionId, data: { mode: r.mode, correct: r.correct, total: r.total, seconds: r.seconds } }),
        },
      );
    },
    [save],
  );

  /** Post one evidence event; on success the server's copy (its time, topic and objective) replaces the local one and its snapshot is kept. */
  const postEvidence = useCallback(async (local: EvidenceEvent, body: object) => {
    let out: Recorded;
    try {
      out = await postJson<Recorded>("/api/evidence", body);
    } catch (e) {
      // The same event again (a retried reflection sends the same ids): it's recorded; nothing to do.
      if (e instanceof DuplicateEventError) {
        setState((s) => ({ ...s, pendingEvidence: s.pendingEvidence.filter((id) => id !== local.id) }));
        return;
      }
      throw e;
    }
    // The browser can't guess the grader's assessment, so only an answer alone is compared.
    if (!out.assessment) reportGuessDrift(stateRef.current, local, out);
    setState((s) => ({
      ...s,
      evidence: [...s.evidence.map((e) => (e.id === local.id ? out.event : e)), ...(out.assessment ? [out.assessment] : [])],
      pendingEvidence: s.pendingEvidence.filter((id) => id !== local.id),
      snapshots: out.snapshot
        ? { ...s.snapshots, [out.event.courseId]: { ...s.snapshots[out.event.courseId], [out.snapshot.objectiveId]: out.snapshot.accumulator } }
        : s.snapshots,
    }));
  }, []);

  const recordEvidence = useCallback<OrcaActions["recordEvidence"]>(
    (e, gradeId) => {
      // policyVersion 2, as the server stamps every app answer, so the browser's guess folds it by the same rules.
      const event: EvidenceEvent = { ...e, kind: "answer", policyVersion: 2, id: crypto.randomUUID(), at: new Date().toISOString() };
      setState((s) => ({ ...s, evidence: [...s.evidence, event], pendingEvidence: [...s.pendingEvidence, event.id] }));
      save(
        () =>
          postEvidence(event, {
            kind: "answer",
            id: event.id,
            courseId: e.courseId,
            questionId: e.questionId,
            outcome: e.outcome,
            grader: e.grader,
            source: e.source,
            sessionId: e.sessionId,
            ...(e.response ? { response: e.response } : {}),
            ...(e.grader === "rubric" && e.graderNote ? { graderNote: e.graderNote } : {}),
            ...(e.grader === "rubric" && e.errorType ? { errorType: e.errorType } : {}),
            ...(e.help === "hint" ? { help: "hint" as const } : {}),
            ...(e.grader === "rubric" && gradeId ? { gradeId } : {}),
          }),
        { onFail: () => failedSessions.current.add(e.sessionId), op: "recordEvidence" },
      );
    },
    [save, postEvidence],
  );

  const [flagTopUpRun, setFlagTopUpRun] = useState<string | null>(null);
  /**
   * After a batch of struggle flags: questions for the flagged objectives that have none, written now
   * (POST /api/top-up without a session), once the flags are saved (the route keeps only flagged
   * objectives). Best effort: every later top-up also catches them up.
   */
  const requestFlagTopUp = useCallback((courseId: string, objectiveIds: readonly string[]) => {
    const s = stateRef.current;
    const catalogue = s.objectives[courseId] ?? {};
    // Askable questions only: a dive-only or thumbed-down question can't be asked in a quick review (owner, 2026-11-08).
    const asked = new Set(
      Object.values(s.questionBank[courseId] ?? {})
        .flat()
        .filter((q) => !q.deep && catalogue[q.objectiveId] && s.feedback[q.id]?.rating !== "down")
        .map((q) => resolveObjectiveId(q.objectiveId, catalogue)),
    );
    const missing = [...new Set(objectiveIds)].filter((id) => !asked.has(id));
    if (!missing.length) return;
    void queue.current
      .then(() => fetch("/api/top-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ courseId, objectiveIds: missing }) }))
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { runId?: string } | null;
        if (res.ok && body?.runId) setFlagTopUpRun(body.runId);
      })
      .catch(() => undefined);
  }, []);

  /** Record manual struggle flags, then ask for questions for the ones with none. */
  const saveFlags = useCallback(
    (courseId: string, objectiveIds: readonly string[]) => {
      const at = new Date().toISOString();
      const catalogue = stateRef.current.objectives[courseId] ?? {};
      const flags: ConfusionEvent[] = objectiveIds.map((objectiveId) => {
        const o = catalogue[objectiveId];
        if (!o) throw new Error(`Objective ${objectiveId} is not in course ${courseId}`);
        return { kind: "confusion", id: crypto.randomUUID(), at, courseId, topicId: o.topicId, objectiveId, materialId: null, note: null, flagSource: "manual", page: null };
      });
      if (!flags.length) return;
      const ids = new Set(flags.map((f) => f.id));
      setState((s) => ({ ...s, evidence: [...s.evidence, ...flags], pendingEvidence: [...s.pendingEvidence, ...ids] }));
      save(
        async () => {
          for (const f of flags) {
            await postEvidence(f, { kind: "confusion", id: f.id, courseId, objectiveId: f.objectiveId, flagSource: "manual" });
          }
        },
        // A flag that couldn't be saved isn't counted.
        { onFail: () => setState((s) => ({ ...s, evidence: s.evidence.filter((e) => !ids.has(e.id)), pendingEvidence: s.pendingEvidence.filter((id) => !ids.has(id)) })), op: "saveFlags" },
      );
      requestFlagTopUp(courseId, flags.map((f) => f.objectiveId));
    },
    [save, postEvidence, requestFlagTopUp],
  );

  const flagObjectives = useCallback<OrcaActions["flagObjectives"]>(
    (courseId, objectiveIds) => saveFlags(courseId, objectiveIds),
    [saveFlags],
  );

  const markMastered = useCallback<OrcaActions["markMastered"]>(
    (courseId, objectiveIds) => {
      const at = new Date().toISOString();
      const catalogue = stateRef.current.objectives[courseId] ?? {};
      const marks: MarkEvent[] = objectiveIds.map((objectiveId) => {
        const o = catalogue[objectiveId];
        if (!o) throw new Error(`Objective ${objectiveId} is not in course ${courseId}`);
        return { kind: "mark", id: crypto.randomUUID(), at, courseId, topicId: o.topicId, objectiveId };
      });
      if (!marks.length) return;
      const ids = new Set(marks.map((m) => m.id));
      setState((s) => ({ ...s, evidence: [...s.evidence, ...marks], pendingEvidence: [...s.pendingEvidence, ...ids] }));
      save(
        async () => {
          for (const m of marks) await postEvidence(m, { kind: "mark", id: m.id, courseId, objectiveId: m.objectiveId });
        },
        { onFail: () => setState((s) => ({ ...s, evidence: s.evidence.filter((e) => !ids.has(e.id)), pendingEvidence: s.pendingEvidence.filter((id) => !ids.has(id)) })), op: "markMastered" },
      );
    },
    [save, postEvidence],
  );

  const unflagObjectives = useCallback<OrcaActions["unflagObjectives"]>(
    (courseId, objectiveIds) => {
      const at = new Date().toISOString();
      const catalogue = stateRef.current.objectives[courseId] ?? {};
      const unflags: UnflagEvent[] = objectiveIds.map((objectiveId) => {
        const o = catalogue[objectiveId];
        if (!o) throw new Error(`Objective ${objectiveId} is not in course ${courseId}`);
        return { kind: "unflag", id: crypto.randomUUID(), at, courseId, topicId: o.topicId, objectiveId };
      });
      if (!unflags.length) return;
      const ids = new Set(unflags.map((u) => u.id));
      setState((s) => ({ ...s, evidence: [...s.evidence, ...unflags], pendingEvidence: [...s.pendingEvidence, ...ids] }));
      save(
        async () => {
          for (const u of unflags) await postEvidence(u, { kind: "unflag", id: u.id, courseId, objectiveId: u.objectiveId });
        },
        { onFail: () => setState((s) => ({ ...s, evidence: s.evidence.filter((e) => !ids.has(e.id)), pendingEvidence: s.pendingEvidence.filter((id) => !ids.has(id)) })), op: "unflagObjectives" },
      );
    },
    [save, postEvidence],
  );

  const flagSlides = useCallback<OrcaActions["flagSlides"]>(
    async (courseId, materialId, pages, submissionId) => {
      const seen = new Set<string>();
      const items = pages.flatMap(({ page, objectiveIds }) =>
        objectiveIds.filter((id) => !seen.has(id) && (seen.add(id), true)).map((objectiveId) => ({ objectiveId, page })),
      );
      if (!items.length) throw new Error("These slides changed. Select your weak spots again.");
      let completed = false;
      let problem: unknown;
      let replayed = false;
      save(async () => {
        try {
          const result = await postJson<SlideFlagsReply>("/api/evidence/slides", { courseId, materialId, submissionId, items });
          replayed = result.replayed;
          if (result.topUpRunId) setFlagTopUpRun(result.topUpRunId);
          setState((s) => {
            const known = new Set(s.evidence.map((e) => e.id));
            const snapshots = { ...s.snapshots[courseId] };
            // A replay can follow newer answers: refresh current state instead of applying the
            // original submission's old snapshots over them.
            if (!replayed) for (const r of result.records) if (r.objectiveId && r.accumulator) snapshots[r.objectiveId] = r.accumulator;
            return { ...s, evidence: [...s.evidence, ...result.records.map((r) => r.event).filter((e) => !known.has(e.id))], snapshots: { ...s.snapshots, [courseId]: snapshots } };
          });
          completed = true;
        } catch (error) {
          problem = error;
          throw error;
        }
      }, { op: "flagSlides" });
      await queue.current;
      if (!completed) throw problem ?? new Error("The save was interrupted by another failed change. Try again.");
      if (replayed) await refreshSnapshots(courseId);
      // Only the server schedules the batch's questions, once after the commit.
    },
    [save, refreshSnapshots],
  );

  const recordReflection = useCallback<OrcaActions["recordReflection"]>(
    (materialId, note, events) => {
      const at = new Date().toISOString();
      // One id per (material, objective): a retry after a half-failed save sends the same ids, and the
      // server refuses the ones already recorded instead of recording the confusion twice.
      const confusion: ConfusionEvent[] = events.map((e) => ({ ...e, kind: "confusion", id: confusionEventId(materialId, e.objectiveId), at, materialId, note, flagSource: "homework", page: null }));
      const reflection = { at, note, objectiveIds: events.map((e) => e.objectiveId) };
      setState((s) => {
        // A retry's events already held (saved before the failure) aren't added again: two copies of one id would be folded twice.
        const held = new Set(s.evidence.map((e) => e.id));
        const added = confusion.filter((c) => !held.has(c.id));
        return {
          ...s,
          evidence: [...s.evidence, ...added],
          pendingEvidence: [...s.pendingEvidence, ...added.map((c) => c.id)],
          materials: s.materials.map((m) => (m.id === materialId ? { ...m, reflection } : m)),
        };
      });
      save(
        async () => {
          for (const c of confusion) {
            await postEvidence(c, { kind: "confusion", id: c.id, courseId: c.courseId, objectiveId: c.objectiveId, flagSource: "homework", materialId, note });
          }
          mustChange(await browserSupabase().from("materials").update({ reflection: reflection as unknown as Json }).eq("id", materialId).select("id"));
        },
        { op: "recordReflection" },
      );
      const courseId = confusion[0]?.courseId;
      if (courseId) requestFlagTopUp(courseId, confusion.map((c) => c.objectiveId));
    },
    [save, postEvidence, requestFlagTopUp],
  );

  const setOnboarded = useCallback(
    (v: boolean) => {
      setState((s) => ({ ...s, onboarded: v }));
      save(
        async () => {
          const { data } = await browserSupabase().auth.getSession();
          if (!data.session) throw new Error("you're signed out");
          mustChange(await browserSupabase().from("profiles").update({ onboarded: v }).eq("owner_id", data.session.user.id).select("owner_id"));
        },
        { op: "setOnboarded" },
      );
    },
    [save],
  );

  // The tips' state is one value, saved whole. Changes build on the newest one, even before React
  // has rendered the last (two tips can be marked in one tick); saves run in order, so the last
  // write holds every change.
  const pendingOnboarding = useRef<OnboardingState | null>(null);
  const changeOnboarding = useCallback(
    (change: (o: OnboardingState) => OnboardingState) => {
      const before = pendingOnboarding.current ?? stateRef.current.onboarding;
      const next = change(before);
      if (next === before) return; // nothing new: nothing to save
      pendingOnboarding.current = next;
      setState((s) => ({ ...s, onboarding: next }));
      save(async () => {
        const { data } = await browserSupabase().auth.getSession();
        if (!data.session) throw new Error("you're signed out");
        // Saved over what the database holds now, not in place of it: this copy may be stale (another
        // tab, or a refresh that replaced it before the change), and a tip seen anywhere stays seen.
        const stored = must(await browserSupabase().from("profiles").select("onboarding").eq("owner_id", data.session.user.id).single());
        if (!stored) throw new Error("your profile wasn't found");
        const merged = mergeOnboarding(next, onboardingFromProfile(stored.onboarding));
        mustChange(await browserSupabase().from("profiles").update({ onboarding: merged }).eq("owner_id", data.session.user.id).select("owner_id"));
        if (pendingOnboarding.current === next) pendingOnboarding.current = null;
      }, { op: "changeOnboarding" });
    },
    [save],
  );
  const markTipsSeen = useCallback<OrcaActions["markTipsSeen"]>((ids) => changeOnboarding((o) => withSeen(o, ids)), [changeOnboarding]);
  const skipTips = useCallback<OrcaActions["skipTips"]>(() => changeOnboarding((o) => ({ ...o, skipped: true })), [changeOnboarding]);

  const setName = useCallback<OrcaActions["setName"]>(
    (name) => {
      const clean = name.trim();
      if (!clean) throw new Error("A username is required.");
      setState((s) => ({ ...s, name: clean }));
      save(async () => {
        const { data } = await browserSupabase().auth.getSession();
        if (!data.session) throw new Error("you're signed out");
        mustChange(await browserSupabase().from("profiles").update({ name: clean }).eq("owner_id", data.session.user.id).select("owner_id"));
      }, { op: "setName" });
    },
    [save],
  );

  const setTimezone = useCallback(
    (timezone: string) => {
      setState((s) => ({ ...s, timezone }));
      save(
        async () => {
          const { data } = await browserSupabase().auth.getSession();
          if (!data.session) throw new Error("you're signed out");
          mustChange(await browserSupabase().from("profiles").update({ timezone }).eq("owner_id", data.session.user.id).select("owner_id"));
          // A new timezone can move answers to other days: every snapshot is rebuilt.
          await refreshAfterSave(stateRef.current.courses.map((c) => c.id));
        },
        { op: "setTimezone" },
      );
    },
    [save, refreshAfterSave],
  );

  const setDefaults = useCallback<OrcaActions["setDefaults"]>(
    (config) => {
      setState((s) => {
        const configs = { ...s.configs };
        for (const c of s.courses) if (s.configOverrides[c.id] === null) configs[c.id] = config;
        return { ...s, defaultConfig: config, configs };
      });
      save(async () => {
        const { data } = await browserSupabase().auth.getSession();
        if (!data.session) throw new Error("you're signed out");
        mustChange(await browserSupabase().from("profiles").update(defaultsToRow(config)).eq("owner_id", data.session.user.id).select("owner_id"));
      }, { op: "setDefaults" });
    },
    [save],
  );

  const setAvatar = useCallback(
    (avatar: AvatarId) => {
      setState((s) => ({ ...s, avatar }));
      save(async () => {
        const { data } = await browserSupabase().auth.getSession();
        if (!data.session) throw new Error("you're signed out");
        mustChange(await browserSupabase().from("profiles").update({ avatar }).eq("owner_id", data.session.user.id).select("owner_id"));
      }, { op: "setAvatar" });
    },
    [save],
  );

  const refresh = useCallback<OrcaActions["refresh"]>(() => {
    const next = queue.current.then(async () => {
      try {
        const loaded = await loadAll();
        // The read may have started before a tip was marked seen on screen (uploads finishing one by
        // one refresh again and again): the tips state keeps both, or a dismissed tip comes back.
        setState((s) => ({ ...initialState, ...loaded, onboarding: s.onboarding === TIPS_OFF ? loaded.onboarding : mergeOnboarding(loaded.onboarding, s.onboarding), llm: s.llm }));
      } catch (e) {
        setSaveError(`Couldn't load the latest changes: ${message(e)}. Reload the page to see them.`);
        reportLoadFail("refresh", e);
      }
    });
    queue.current = next;
    return next;
  }, []);

  const afterSaves = useCallback<OrcaActions["afterSaves"]>(() => queue.current, []);

  const editStructure = useCallback<OrcaActions["editStructure"]>(
    (courseId, op) => {
      const before = structureOf(stateRef.current, courseId);
      const next = op({ topics: before.topics, objectives: before.objectives, bank: before.bank });
      const after: StructureState = { topics: laidOut(next.topics), objectives: next.objectives, bank: next.bank, relations: before.relations };
      setState((s) => withStructure(s, courseId, after));
      saveStructure(courseId, before, after);
    },
    [saveStructure],
  );

  const setLlm = useCallback((llm: LlmConfig | null) => setState((s) => ({ ...s, llm })), []);
  const dismissSaveError = useCallback(() => setSaveError(null), []);
  const reload = useCallback(() => void load(true), [load]);

  const hydrated = status !== "loading";
  const value = useMemo<OrcaContextValue>(
    () => ({
      ...state,
      hydrated,
      status,
      loadError,
      saving,
      saveError,
      flagTopUpRun,
      addCourse,
      renameCourse,
      setConfig,
      clearConfigOverride,
      addExam,
      updateExam,
      removeExam,
      rateQuestion,
      saveProgress,
      setDefaults,
      addMaterial,
      recordQuiz,
      recordEvidence,
      recordReflection,
      flagObjectives,
      markMastered,
      unflagObjectives,
      flagSlides,
      requestQuestions: requestFlagTopUp,
      setOnboarded,
      markTipsSeen,
      skipTips,
      setName,
      setTimezone,
      setAvatar,
      setLlm,
      refresh,
      afterSaves,
      editStructure,
      dismissSaveError,
      reload,
    }),
    [state, hydrated, status, loadError, saving, saveError, flagTopUpRun, addCourse, renameCourse, setConfig, clearConfigOverride, addExam, updateExam, removeExam, rateQuestion, saveProgress, setDefaults, addMaterial, recordQuiz, recordEvidence, recordReflection, flagObjectives, markMastered, unflagObjectives, flagSlides, requestFlagTopUp, setOnboarded, markTipsSeen, skipTips, setName, setTimezone, setAvatar, setLlm, refresh, afterSaves, editStructure, dismissSaveError, reload],
  );

  return <OrcaContext.Provider value={value}>{children}</OrcaContext.Provider>;
}

export function useOrca() {
  const ctx = useContext(OrcaContext);
  if (!ctx) throw new Error("useOrca must be used inside <OrcaProvider>");
  return ctx;
}

export function useCourse(idOrSlug: string | undefined) {
  const { courses } = useOrca();
  return courses.find((c) => c.id === idOrSlug || c.slug === idOrSlug);
}

/** Day keys (YYYY-MM-DD) in the student's timezone; every day boundary uses it. */
export function useDayKey(): (iso: string) => string {
  const { timezone } = useOrca();
  return useMemo(() => dayKeyIn(timezone), [timezone]);
}

/** Derived learner state for every course: objective states (from snapshots), topic progress, island level. */
export function useMasteryByCourse(): Record<string, CourseMastery> {
  const { courses, questionBank, objectives, evidence, snapshots, pendingEvidence } = useOrca();
  const dayKey = useDayKey();
  const nowMs = useNow();
  return useMemo(() => {
    const pending = new Set(pendingEvidence);
    return Object.fromEntries(
      courses.map((c) => [
        c.id,
        courseMastery({
          courseId: c.id,
          topicIds: trailTopics(c).map((t) => t.id),
          bank: questionBank[c.id] ?? {},
          catalogue: objectives[c.id] ?? {},
          evidence,
          snapshots: new Map(Object.entries(snapshots[c.id] ?? {})),
          pending,
          now: new Date(nowMs),
          dayKey,
        }),
      ]),
    );
  }, [courses, questionBank, objectives, evidence, snapshots, pendingEvidence, nowMs, dayKey],
  );
}

/** The sidebar's to-do cards for every course, today's first. */
export function useTodos(): TodoCard[] {
  const { courses, objectives, configs, questionBank, feedback, exams } = useOrca();
  const agenda = useAgenda();
  const mastery = useMasteryByCourse();
  const dayKey = useDayKey();
  const nowMs = useNow();
  return useMemo(
    () =>
      courses.flatMap((c) => {
        // Cram mode pauses the course's quick reviews, dives and warm-up (owner, 2026-11-22): no cards, here or in the map's count.
        if (crammingExam(exams, c.id, dayKey(new Date(nowMs).toISOString()))) return [];
        const a = agenda[c.id];
        const m = mastery[c.id];
        if (!a || !m) throw new Error(`No agenda computed for course ${c.id}`);
        const catalogue = objectives[c.id] ?? {};
        const config = configs[c.id] ?? DEFAULT_CONFIG;
        // Plan the quick review as the session will, to say how many due objectives it fits.
        let covered: number | undefined;
        let coveredTomorrow: number | undefined;
        const plannedFor = (list: typeof a.dueToday) => {
          const { byObjective } = askableQuestions(c, questionBank[c.id], catalogue, feedback);
          const plan = assembleQuickReview(sessionCandidates(list, m.objectives, byObjective), { lastSeen: lastSeenOf(m.events), now: new Date(nowMs), dayKey, budgetSeconds: durationSeconds(config.quick.duration) });
          return new Set(plan.items.map((i) => i.objectiveId)).size;
        };
        if (a.quickReviewDue) covered = plannedFor(a.dueToday);
        if (a.quickTomorrow) coveredTomorrow = plannedFor(a.upNext);
        const warmUp = a.dueToday.length === 0 && !a.quickReviewDue ? warmUpCandidates(a.ranked, askableQuestions(c, questionBank[c.id], catalogue, feedback).byObjective).length : 0;
        return todoCards(a, config, {
          objective: (id) => {
            const o = catalogue[id];
            if (!o) throw new Error(`Objective ${id} is not in course ${c.id}`);
            return o.name;
          },
          topic: (id) => {
            const t = c.topics.find((x) => x.id === id);
            if (!t) throw new Error(`Topic ${id} is not in course ${c.id}`);
            return t.name;
          },
        }, covered, coveredTomorrow, warmUp);
      }),
    [courses, objectives, configs, agenda, mastery, questionBank, feedback, exams, nowMs, dayKey],
  );
}

/** The course's cram mode: the exam it's cramming for and that exam's topics; null when it isn't (or the exam has passed). */
export function useCramming(courseId: string | undefined): { exam: Exam; topics: Set<string> } | null {
  const { exams, courses, objectives } = useOrca();
  const dayKey = useDayKey();
  const nowMs = useNow();
  return useMemo(() => {
    const course = courses.find((c) => c.id === courseId);
    if (!course) return null;
    const exam = crammingExam(exams, course.id, dayKey(new Date(nowMs).toISOString()));
    return exam ? { exam, topics: examTopicIds(exam, course.topics, objectives[course.id] ?? {}) } : null;
  }, [exams, courses, objectives, courseId, dayKey, nowMs]);
}

/** Days in a row with at least one unaided graded answer. */
export function useStreak(): number {
  const { evidence } = useOrca();
  const dayKey = useDayKey();
  const nowMs = useNow();
  return useMemo(() => streakDays(evidence, new Date(nowMs), dayKey), [evidence, nowMs, dayKey]);
}

/** What's due, per course: ranked objectives, quick and deep review, review to-dos and re-quizzes. */
export function useAgenda(): Record<string, CourseAgenda> {
  const { courses, objectives, relations, configs, schedules, results, events, exams } = useOrca();
  const mastery = useMasteryByCourse();
  const dayKey = useDayKey();
  const nowMs = useNow();
  return useMemo(
    () =>
      Object.fromEntries(
        courses.map((c) => {
          const m = mastery[c.id];
          if (!m) throw new Error(`No mastery computed for course ${c.id}`);
          const today = dayKey(new Date(nowMs).toISOString());
          // Inside an exam's window (cramming or 7 days out), its scope multiplies the course weights (contract section 5).
          const computed = examScopeWeights(exams, c.id, today, courseObjectiveWeights(objectives[c.id] ?? {}, c.topics, relations[c.id] ?? []));
          const agenda = courseAgenda({
            courseId: c.id,
            mastery: m,
            weights: agendaWeights(m.objectives.keys(), computed),
            config: configs[c.id] ?? DEFAULT_CONFIG,
            schedule: schedules[c.id] ?? NO_SCHEDULE,
            results,
            // Exams, and any uploaded exam's due date on the calendar.
            examDays: [...exams.filter((e) => e.courseId === c.id).map((e) => e.date), ...events.filter((e) => e.kind === "exam" && e.courseId === c.id).map((e) => e.date)],
            examTopics: new Set(examInWindow(exams, c.id, today, survivingTopic(c.topics))?.topicIds ?? []),
            now: new Date(nowMs),
            dayKey,
          });
          return [c.id, agenda];
        }),
      ),
    [courses, objectives, relations, configs, schedules, results, events, exams, mastery, nowMs, dayKey],
  );
}

