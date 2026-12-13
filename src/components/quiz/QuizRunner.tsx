"use client";


import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import type { Course, FeedbackReason, NotRelevantScope, QuizQuestion, SessionMode, SessionProgress } from "@/lib/data";
import { rejectObjective } from "@/lib/course/ops";
import { liveObjectiveOf } from "@/lib/mastery/catalogue";
import type { EvidenceSource, Grader, Outcome } from "@/lib/mastery/types";
import { useDayKey, useMasteryByCourse, useOrca, useStreak, useTodos } from "@/lib/store";
import { useNow } from "@/hooks/useNow";
import { isInRotation } from "@/lib/mastery/flags";
import { isConfirmed, masteryPercent, progressNote, reviewPhrase } from "@/lib/mastery/percent";
import { todoHref } from "@/components/layout/Sidebar";
import { Feedback } from "@/components/quiz/Feedback";
import { ResultBanner } from "@/components/quiz/ResultBanner";
import { IconBack, IconClose } from "@/components/icons";
import { Screen } from "@/components/layout/Screen";
import { AnswerOption, type AnswerState } from "@/components/ui/AnswerOption";
import { MathText } from "@/components/ui/MathText";
import { Button } from "@/components/ui/Button";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { RoundButton } from "@/components/ui/RoundButton";
import { TruthTable } from "@/components/quiz/TruthTable";
import { ShortAnswer } from "@/components/quiz/ShortAnswer";
import { type GradeResult, gradeExact, graderNoteOf, isDontKnow } from "@/lib/grading";
import { useServerStatus } from "@/hooks/useServerModel";
import { type TopUpStatus, useTopUp } from "@/hooks/useTopUp";
import { goBack } from "@/lib/nav-history";
import { RateAnswered, RateUnanswered } from "./RateQuestion";
import { shuffleChoices } from "@/lib/shuffle-choices";
import { FeedbackButton } from "@/components/feedback/FeedbackButton";
import { QuizEnd } from "@/components/quiz/QuizEnd";
import { type PastAnswer, PastQuestion } from "@/components/quiz/PastQuestion";
import { Pill } from "@/components/review/parts";
import { fadeUp, stagger } from "@/lib/motion";
import { askableQuestions } from "@/lib/askable";
import { lastSeenOf } from "@/lib/mastery/session";
import { type AfterMissStage, canRetry, pickSibling, siblingSlot } from "@/lib/quiz/after-miss";
import { RetryPrompt, SpotMistake } from "@/components/quiz/AfterMiss";
import { QuestionHints } from "@/components/quiz/QuestionHints";
import type { ErrorType } from "@/lib/mastery/types";

const LETTERS = "ABCDEFGH";
/** How long after a solution opens Enter waits before it moves on (the Continue button works at once). */
const SOLUTION_HOLD_MS = 1000;

/** One question in a run, with the topic it's filed under and any lines to show above it ("Seen before", why it's due). */
export interface RunnerItem {
  question: QuizQuestion;
  topicId: string;
  notes: string[];
}

const SOURCE: Record<SessionMode, EvidenceSource> = { topic: "quiz", quick: "quick-review", deep: "deep-review", requiz: "requiz" };

export interface QuizRunnerProps {
  course: Course;
  items: RunnerItem[];
  mode: SessionMode;
  /** Shown on the end card ("Boolean Algebra is getting stronger"). */
  title: string;
  backHref: string;
  /** An end-card button that starts another session of the same kind (deep review). */
  again?: { label: string; onStart: () => void };
  /** Another question for the same objective, not one of `exclude`, to ask in place of a thumbs-down one; null when there's none. */
  replacementFor?: (item: RunnerItem, exclude: ReadonlySet<string>) => RunnerItem | null;
  /** Save the session's progress after every question under this kind (cleared when it finishes), so it can be resumed. */
  progressKind?: SessionProgress["kind"];
  /** Where an unfinished session left off (its items are `items`). */
  resume?: { sessionId: string; index: number; correct: number; skipped: number; ungraded: number; missed: RunnerItem[]; seconds: number };
}

/**
 * The quiz itself, for a topic quiz or a scheduled session: asks the items in order, grades each
 * answer, records one evidence event per graded answer, records the finished session, then tops up
 * the stock for the objectives it asked about.
 */
export function QuizRunner({ course, items: firstItems, mode, title, backHref, again, replacementFor, progressKind, resume }: QuizRunnerProps) {
  const router = useRouter();
  const streak = useStreak();
  const { recordQuiz, recordEvidence, objectives, feedback, rateQuestion, saveProgress, editStructure, questionBank } = useOrca();
  const masteryByCourse = useMasteryByCourse();
  const todos = useTodos();
  const dayKey = useDayKey();
  const nowMs = useNow();
  const serverStatus = useServerStatus();
  const serverModel = serverStatus === undefined ? undefined : serverStatus.serverModel;
  const topUp = useTopUp(serverModel);
  const catalogue = objectives[course.id];
  // Every item, plus replacements for thumbs-down questions as they come in. Multiple-choice options
  // are put in a random order once per session, so the answer's position gives nothing away.
  const [allItems, setAllItems] = useState<RunnerItem[]>(() => firstItems.map((i) => ({ ...i, question: shuffleChoices(i.question) })));
  // null = every item; a list = the "review misses" subset.
  const [subset, setSubset] = useState<RunnerItem[] | null>(null);
  const items = subset ?? allItems;
  const questions = useMemo(() => items.map((i) => i.question), [items]);
  const [index, setIndex] = useState(resume?.index ?? 0);
  const [selected, setSelected] = useState<number | null>(null);
  const [checked, setChecked] = useState(false);
  const [grading, setGrading] = useState(false);
  /** Kept here for Deep Review, whose Check button lives in the footer. */
  const [deepResponse, setDeepResponse] = useState("");
  const [grade, setGrade] = useState<GradeResult | null>(null);
  /**
   * After a checked answer (src/lib/quiz/after-miss.ts): a miss first gets a second try ("retry",
   * practice only), then the student names what went wrong ("spot"), then the solution shows.
   */
  const [stage, setStage] = useState<AfterMissStage>("solution");
  /** The second try: the option picked, and the grade of a typed one (null until checked, or when it couldn't be graded). */
  const [retryPick, setRetryPick] = useState<number | null>(null);
  const [retryGrade, setRetryGrade] = useState<GradeResult | null>(null);
  const [spotPick, setSpotPick] = useState<ErrorType | "unknown" | null>(null);
  /** How many of this question's hints the student has opened (owner, 2026-12-01); any makes the answer helped. */
  const [hintsOpen, setHintsOpen] = useState(0);
  /** The answered questions behind this one, as they stood when the student moved on, and the one being looked at again (Back; read-only). */
  const [past, setPast] = useState<PastAnswer[]>([]);
  const [viewing, setViewing] = useState<number | null>(null);
  /** What the student answered on this question, for Back. */
  const answered = useRef<string | null>(null);
  /** When this question's solution opened: Enter doesn't move on in the first moment, so a double press can't skip it. */
  const solutionAt = useRef(0);
  /** Objectives that already got a sibling question this session (one each). */
  const siblinged = useRef(new Set<string>());
  /** The objective's display percent before the answer was recorded (Figma: Your mastery, 60% → 52%). */
  const [before, setBefore] = useState<number | null>(0);
  /** The result banner's outcome; the nonce restarts its timer for each answer. */
  const [banner, setBanner] = useState<{ outcome: Outcome; line: string | null; nonce: number }>({ outcome: "correct", line: null, nonce: 0 });
  const [correct, setCorrect] = useState(resume?.correct ?? 0);
  /** Answers that couldn't be graded (a grading outage): no evidence, and not in the score either. */
  const [ungraded, setUngraded] = useState(resume?.ungraded ?? 0);
  /** Questions skipped without an answer: they record nothing and stay out of the score. */
  const [skipped, setSkipped] = useState(resume?.skipped ?? 0);
  const [missed, setMissed] = useState<RunnerItem[]>(resume?.missed ?? []);
  const [finished, setFinished] = useState(false);
  const [seconds, setSeconds] = useState(resume?.seconds ?? 0);
  // A resumed session's clock carries on from its saved seconds.
  const [resumedAt] = useState(() => (resume ? Date.now() - resume.seconds * 1000 : null));
  const startedAt = useRef<number | null>(resumedAt);
  const bodyRef = useRef<HTMLDivElement>(null);
  const recorded = useRef(false);
  const sessionId = useRef<string | null>(resume?.sessionId ?? null);
  const secondsNow = useRef(seconds);
  useEffect(() => {
    secondsNow.current = seconds;
  }, [seconds]);

  // Save where the session is after every question, so leaving and coming back picks it up again
  // (answers themselves are evidence, saved as they're graded). Not for "review missed" at the end.
  useEffect(() => {
    if (!progressKind || finished || subset) return;
    const position = checked ? index + 1 : index;
    if (position === 0 || position >= allItems.length) return;
    sessionId.current ??= crypto.randomUUID();
    saveProgress(course.id, progressKind, {
      courseId: course.id,
      kind: progressKind,
      sessionId: sessionId.current,
      items: allItems.map((i) => ({ questionId: i.question.id, topicId: i.topicId })),
      position,
      correct,
      skipped,
      ungraded,
      missed: missed.map((i) => i.question.id),
      seconds: secondsNow.current,
      title,
      updatedAt: new Date().toISOString(),
    });
  }, [progressKind, finished, subset, checked, index, allItems, correct, skipped, ungraded, missed, title, course.id, saveProgress]);

  // Tick the clock while the quiz is live.
  useEffect(() => {
    if (finished) return;
    if (startedAt.current === null) startedAt.current = Date.now();
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - (startedAt.current ?? Date.now())) / 1000)), 500);
    return () => window.clearInterval(id);
  }, [finished]);

  // Persist the result exactly once when the set completes. Ungraded answers and skipped questions
  // are left out of the score (a grading outage or a skip would otherwise make the quiz look poor and
  // queue re-quizzes); a set with nothing graded, all skipped included, records no session at all.
  useEffect(() => {
    if (!finished || recorded.current) return;
    recorded.current = true;
    if (progressKind) saveProgress(course.id, progressKind, null);
    sessionId.current ??= crypto.randomUUID();
    const total = questions.length - ungraded - skipped;
    if (total > 0) recordQuiz({ courseId: course.id, topicId: mode === "topic" ? (allItems[0]?.topicId ?? null) : null, mode, sessionId: sessionId.current, correct, total, seconds });
  }, [finished, course, mode, allItems, correct, ungraded, skipped, questions.length, seconds, recordQuiz, progressKind, saveProgress]);

  // Then write more questions for the weak points this run asked about that the student is still
  // working on (waits for the server-model check); a mastered one gets none until it fades, and an
  // unflagged one none at all.
  const { start: startTopUp } = topUp;
  useEffect(() => {
    if (!finished) return;
    const states = masteryByCourse[course.id]?.objectives;
    const ids = allItems.flatMap((i) => {
      const o = liveObjectiveOf(i.question, catalogue ?? {});
      const status = o ? states?.get(o.id)?.status : undefined;
      return o && status !== undefined && isInRotation(status) && status !== "mastered" && status !== "retired" ? [o.id] : [];
    });
    // The session id was set when the result was recorded (the effect above).
    if (sessionId.current && ids.length) startTopUp(course.id, sessionId.current, ids);
  }, [finished, allItems, catalogue, course.id, startTopUp, masteryByCourse]);

  const item = items[index];
  const q = item?.question;
  const total = questions.length;
  const objective = q ? liveObjectiveOf(q, catalogue ?? {}) : null;
  const objectiveState = objective ? masteryByCourse[course.id]?.objectives.get(objective.id) : undefined;
  // Objectives already confirmed when the session opened: a dive over them asks every question. One
  // confirmed during the session skips its remaining questions (owner, 2026-12-13: don't slow a fast learner).
  // Taken once the course's states exist; until then nothing is skipped.
  const startStates = masteryByCourse[course.id]?.objectives;
  const [confirmedAtStart, setConfirmedAtStart] = useState<Set<string> | null>(null);
  if (confirmedAtStart === null && startStates) {
    setConfirmedAtStart(new Set([...startStates].filter(([, st]) => isConfirmed(st)).map(([id]) => id)));
  }
  const confirmedNow = !subset && objective !== null && confirmedAtStart !== null && isConfirmed(objectiveState) && !confirmedAtStart.has(objective.id);
  const leftAfter = confirmedNow ? items.slice(index + 1).filter((i) => liveObjectiveOf(i.question, catalogue ?? {})?.id !== objective!.id).length : items.length - index - 1;
  const showResult = useCallback(
    (outcome: Outcome, line: string | null) => {
      setBefore(masteryPercent(objectiveState));
      setBanner((b) => ({ outcome, line, nonce: b.nonce + 1 }));
    },
    [objectiveState],
  );
  /** The banner alone, for the second try: the mastery numbers stay those of the recorded answer. */
  const flashBanner = useCallback((outcome: Outcome, line: string | null) => setBanner((b) => ({ outcome, line, nonce: b.nonce + 1 })), []);

  // A miss brings back a different question on the same objective a few questions later (it counts
  // like any other answer); not in "review missed", and once per objective per session.
  const askable = useMemo(() => askableQuestions(course, questionBank[course.id], catalogue ?? {}, feedback), [course, questionBank, catalogue, feedback]);
  const events = masteryByCourse[course.id]?.events;
  const queueSibling = useCallback(
    (at: RunnerItem) => {
      if (subset) return;
      const o = liveObjectiveOf(at.question, catalogue ?? {});
      if (!o || siblinged.current.has(o.id)) return;
      const pick = pickSibling(askable.byObjective.get(o.id) ?? [], new Set(allItems.map((i) => i.question.id)), lastSeenOf(events ?? []));
      const place = pick ? askable.placeOf.get(pick.id) : undefined;
      if (!pick || !place) return;
      siblinged.current.add(o.id);
      const sibling: RunnerItem = { question: shuffleChoices(pick), topicId: place.topicId, notes: ["Another one on this, after the one you missed"] };
      setAllItems((xs) => {
        const at = siblingSlot(index, xs.length);
        return [...xs.slice(0, at), sibling, ...xs.slice(at)];
      });
    },
    [subset, catalogue, askable, allItems, events, index],
  );

  /** One graded answer → one evidence event. Called only after grading has finished. */
  const logAnswer = useCallback(
    (at: RunnerItem, outcome: Outcome, grader: Grader, said?: { response?: string; grade?: GradeResult & { gradeId?: string } }) => {
      // One id per run; the "review missed" restart stays in the same session.
      sessionId.current ??= crypto.randomUUID();
      const objective = liveObjectiveOf(at.question, catalogue ?? {});
      if (!objective) throw new Error(`Question ${at.question.id} belongs to an archived objective and should not have been asked`);
      recordEvidence({
        sessionId: sessionId.current,
        courseId: course.id,
        topicId: at.topicId,
        objectiveId: objective.id,
        questionId: at.question.id,
        tier: at.question.tier ?? null,
        outcome,
        grader,
        source: SOURCE[mode],
        // A hint opened before answering halves the credit (help "hint", as a connector hint).
        ...(hintsOpen > 0 ? { help: "hint" as const } : {}),
        // Kept for the List view's History (owner, 2026-11-25): what the student answered, and what the rubric grader said.
        ...(said?.response?.trim() ? { response: said.response.trim() } : {}),
        ...(grader === "rubric" && said?.grade
          ? {
              graderNote: graderNoteOf(said.grade),
              ...(said.grade.errorType ? { errorType: said.grade.errorType } : {}),
            }
          : {}),
      }, grader === "rubric" ? said?.grade?.gradeId : undefined);
    },
    [course.id, mode, catalogue, recordEvidence, hintsOpen],
  );

  const check = useCallback(() => {
    if (!item || selected === null || checked) return;
    setChecked(true);
    const ok = selected === item.question.answer;
    const retry = !ok && canRetry(item.question);
    answered.current = item.question.options[selected] ?? null;
    if (ok) setCorrect((c) => c + 1);
    else setMissed((m) => [...m, item]);
    setStage(ok ? "solution" : retry ? "retry" : "spot");
    showResult(ok ? "correct" : "incorrect", ok ? null : retry ? "Try once more before the answer shows." : `The answer is ${item.question.options[item.question.answer]}.`);
    logAnswer(item, ok ? "correct" : "incorrect", "choice", { response: item.question.options[selected] });
    if (!ok) queueSibling(item);
  }, [selected, checked, item, logAnswer, showResult, queueSibling]);

  /** The second try at a multiple-choice question: practice only, nothing recorded. */
  const checkRetry = useCallback(() => {
    if (!item || stage !== "retry" || retryPick === null) return;
    const ok = retryPick === item.question.answer;
    setRetryGrade({ outcome: ok ? "correct" : "incorrect", feedback: "" });
    flashBanner(ok ? "correct" : "incorrect", ok ? "Right this time. Practice only: your first answer is what counts." : `The answer is ${item.question.options[item.question.answer]}.`);
    setStage(ok ? "solution" : "spot");
  }, [item, stage, retryPick, flashBanner]);

  // Prose answers are graded by Orca's server (Task 8); with no model there, or model grading turned
  // off for this student (decision 13), the student self-marks. The server can also say so on a grade
  // request itself (403/503 with graded: "self"), e.g. when the status hadn't loaded yet.
  const [gradingOff, setGradingOff] = useState<string | null>(null);
  const noModel: string | null =
    gradingOff ?? (serverStatus === undefined ? null : serverStatus.serverModel === null ? "no AI connected" : serverStatus.grading === "self" ? "model grading is off for your account" : null);

  const settle = useCallback(
    (result: GradeResult & { gradeId?: string }, grader: Grader | null, gaveUp = false, response?: string) => {
      if (!item || checked) return;
      setGrade(result);
      setChecked(true);
      answered.current = response ?? null;
      const miss = result.outcome !== "correct";
      if (!miss) setCorrect((c) => c + 1);
      else setMissed((m) => [...m, item]);
      // Ungraded or self-marked answers go straight to the solution; a graded miss gets a second try first.
      // A typed "I don't know" skips the second try (as the Don't know button does).
      const next: AfterMissStage = !miss || grader === null || grader === "self" ? "solution" : !gaveUp && canRetry(item.question) ? "retry" : "spot";
      setStage(next);
      showResult(result.outcome, grader === null ? "Not counted." : grader === "self" ? result.feedback : next === "retry" ? "Try once more before the solution shows." : null);
      if (grader) logAnswer(item, result.outcome, grader, { ...(response !== undefined ? { response } : {}), grade: result });
      if (grader && miss) queueSibling(item);
    },
    [item, checked, logAnswer, showResult, queueSibling],
  );

  const submitShort = useCallback(
    async (response: string) => {
      if (!q || checked || grading) return;
      if (q.exact?.length) {
        settle(gradeExact(response, q.exact), "exact", isDontKnow(response), response);
        return;
      }
      if (!q.rubric) return;
      setGrading(true);
      try {
        // The server loads the question and its rubric by id; the request never carries them.
        const res = await fetch("/api/grade", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ questionId: q.id, response, ...(hintsOpen > 0 ? { hint: true } : {}) }),
        });
        const data = (await res.json()) as GradeResult & { gradeId?: string; error?: string; graded?: "self" };
        if (data.graded === "self") {
          // Not graded, not counted: the key is shown and the student marks it (ShortAnswer's self-report panel).
          setGradingOff(res.status === 403 ? "model grading is off for your account" : "no AI connected");
          return;
        }
        if (!res.ok || data.error) throw new Error(data.error ?? "Grading failed.");
        settle(data, "rubric", isDontKnow(response), response);
      } catch (error) {
        setUngraded((n) => n + 1);
        settle(
          {
            outcome: "incorrect",
            feedback: `Couldn't grade this one (${error instanceof Error ? error.message : "error"}), so it wasn't counted. Compare with the key below.`,
          },
          null,
        );
      } finally {
        setGrading(false);
      }
    },
    [q, checked, grading, settle, hintsOpen],
  );

  /**
   * The second try at a typed answer: graded like the first (exact on-device, prose by the server),
   * but practice only, so nothing is recorded. When it can't be graded, the solution shows.
   */
  const submitRetry = useCallback(
    async (response: string) => {
      if (!q || stage !== "retry" || grading) return;
      let result: GradeResult | null = null;
      if (q.exact?.length) result = gradeExact(response, q.exact);
      else if (q.rubric) {
        setGrading(true);
        try {
          const res = await fetch("/api/grade", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ questionId: q.id, response, practice: true }) });
          const data = (await res.json()) as GradeResult & { error?: string; graded?: "self" };
          if (res.ok && !data.error && !data.graded) result = data;
        } catch {
          result = null;
        } finally {
          setGrading(false);
        }
      }
      if (!result) {
        flashBanner("incorrect", "Couldn't check the second try. Here's the solution.");
        setStage("solution");
        return;
      }
      setRetryGrade(result);
      const ok = result.outcome === "correct";
      flashBanner(result.outcome, ok ? "Right this time. Practice only: your first answer is what counts." : null);
      setStage(ok ? "solution" : "spot");
    },
    [q, stage, grading, flashBanner],
  );

  /** Typed answers go to the first check or, after a miss, the second try. */
  const submitAnswer = useCallback((response: string) => void (stage === "retry" && checked ? submitRetry(response) : submitShort(response)), [stage, checked, submitRetry, submitShort]);

  /** "Show solution" on the second try: on to naming the mistake. */
  const giveUpRetry = useCallback(() => setStage("spot"), []);

  /**
   * "Don't know": a wrong answer, recorded as the student's own (grader "self"), so it counts fully as
   * a miss (no credit, back to learning) without suggesting a mix-up; the solution shows as for any miss.
   */
  const dontKnow = useCallback(() => {
    if (!item || checked || grading) return;
    // An option tapped before "Don't know" wasn't the answer given: it gets no "Your answer" tag and no note.
    setSelected(null);
    settle({ outcome: "incorrect", feedback: "You said you didn't know this one." }, "self");
  }, [item, checked, grading, settle]);

  /**
   * "Not relevant" for a whole objective: the objective is removed from the course (archived, as
   * rejecting it on the Objectives page does; restorable there), and its questions still to come in
   * this session, including missed ones waiting for "review missed", are dropped. Answers already
   * given stay. Returns how many questions the session now has.
   */
  const dropObjective = useCallback(
    (objectiveId: string) => {
      const other = (i: RunnerItem) => liveObjectiveOf(i.question, catalogue ?? {})?.id !== objectiveId;
      editStructure(course.id, (s) => rejectObjective(s, objectiveId));
      const next = [...items.slice(0, index + 1), ...items.slice(index + 1).filter(other)];
      if (subset) setSubset(next);
      else setAllItems(next);
      setMissed((m) => m.filter(other));
      return next.length;
    },
    [catalogue, editStructure, course.id, items, index, subset],
  );

  /** Back to an unanswered question (the next one, or a restart). */
  const clearAnswer = useCallback(() => {
    setSelected(null);
    setChecked(false);
    setGrade(null);
    setDeepResponse("");
    setStage("solution");
    setRetryPick(null);
    setRetryGrade(null);
    setSpotPick(null);
    setHintsOpen(0);
    answered.current = null;
  }, []);

  /**
   * A thumbs down before answering: the rating is saved, the question is skipped without being
   * offered again in "review missed" (nothing is recorded), and another question for the same
   * objective comes next when the stock has one; "Not relevant" for the whole objective drops it
   * instead (`dropObjective`).
   */
  const skipBad = useCallback(
    (reason: FeedbackReason | null, note: string | null, scope: NotRelevantScope) => {
      if (!item) return;
      rateQuestion(course.id, item.question.id, "down", reason, note);
      let length = total;
      if (scope === "objective" && objective) length = dropObjective(objective.id);
      else {
        const replacement = !subset && replacementFor ? replacementFor(item, new Set(allItems.map((i) => i.question.id))) : null;
        if (replacement) {
          setAllItems((xs) => [...xs.slice(0, index + 1), { ...replacement, question: shuffleChoices(replacement.question) }, ...xs.slice(index + 1)]);
          length += 1;
        }
      }
      setSkipped((n) => n + 1);
      if (index + 1 >= length) {
        setFinished(true);
        window.scrollTo(0, 0);
        return;
      }
      setIndex((i) => i + 1);
      clearAnswer();
      bodyRef.current?.scrollTo({ top: 0 });
    },
    [item, subset, replacementFor, allItems, index, total, rateQuestion, course.id, objective, dropObjective, clearAnswer],
  );

  const advance = useCallback(() => {
    if (!item) return;
    let length = total;
    if (checked) {
      const asked = item.question;
      const shown: Outcome = asked.kind === "Short answer" ? (grade?.outcome ?? "incorrect") : selected === asked.answer ? "correct" : "incorrect";
      // Built here, not in the updater: clearAnswer below empties `answered` before React runs it.
      const snapshot: PastAnswer = {
        question: asked,
        position: index + 1,
        selected: asked.kind === "Short answer" ? null : selected,
        retryPick: retryGrade !== null ? retryPick : null,
        response: asked.kind === "Short answer" ? answered.current : null,
        grade,
        outcome: shown,
        objectiveName: objective?.name ?? asked.topic,
        before,
        after: masteryPercent(objectiveState),
        reviewLine: reviewPhrase(objectiveState, new Date(nowMs), dayKey),
      };
      setPast((xs) => [...xs, snapshot]);
      if (confirmedNow && objective) {
        const other = (i: RunnerItem) => liveObjectiveOf(i.question, catalogue ?? {})?.id !== objective.id;
        const next = [...items.slice(0, index + 1), ...items.slice(index + 1).filter(other)];
        if (next.length < items.length) {
          setAllItems(next);
          length = next.length;
        }
      }
    } else {
      // Skipped: offered again in "review missed", but no answer is recorded and it isn't scored.
      setMissed((m) => [...m, item]);
      setSkipped((n) => n + 1);
    }
    if (index + 1 >= length) {
      setFinished(true);
      window.scrollTo(0, 0);
      return;
    }
    setIndex((i) => i + 1);
    clearAnswer();
    bodyRef.current?.scrollTo({ top: 0 });
  }, [checked, index, total, item, clearAnswer, grade, selected, retryGrade, retryPick, objective, before, objectiveState, nowMs, dayKey, items, catalogue, confirmedNow]);

  useEffect(() => {
    if (checked && stage === "solution") solutionAt.current = Date.now();
  }, [checked, stage]);

  // Keyboard: 1–4 / A–D pick an answer, Enter checks then continues.
  useEffect(() => {
    if (finished || !q) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      // Looking back at an answered question: ← goes further back, Enter / → / Esc come forward again.
      if (viewing !== null) {
        if (e.key === "ArrowLeft") setViewing(Math.max(0, viewing - 1));
        else if (e.key === "Enter" || e.key === "ArrowRight" || e.key === "Escape") setViewing(viewing + 1 < past.length ? viewing + 1 : null);
        else return;
        e.preventDefault();
        return;
      }
      if (e.key === "ArrowLeft" && past.length > 0) {
        e.preventDefault();
        setViewing(past.length - 1);
        return;
      }
      const retrying = checked && stage === "retry";
      if (e.key === "Enter") {
        // A held or doubled Enter doesn't skip a solution that has only just opened.
        if (checked && stage === "solution" && (e.repeat || Date.now() - solutionAt.current < SOLUTION_HOLD_MS)) {
          e.preventDefault();
          return;
        }
        if (q.kind === "Short answer" && (!checked || retrying)) return; // the input owns Enter until graded
        if (checked && stage === "spot") return; // pick what went wrong, or Skip
        e.preventDefault();
        if (retrying) checkRetry();
        else if (checked) advance();
        else if (selected !== null) check();
        return;
      }
      if (q.kind === "Short answer") return;
      if (checked && !retrying) return;
      const k = e.key.toLowerCase();
      const idx = /^[1-9]$/.test(k) ? Number(k) - 1 : /^[a-h]$/.test(k) ? k.charCodeAt(0) - 97 : -1;
      if (idx < 0 || idx >= q.options.length) return;
      if (retrying) {
        if (idx !== selected) setRetryPick(idx);
      } else setSelected(idx);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finished, checked, selected, stage, q, check, checkRetry, advance, viewing, past.length]);

  const restart = (set: RunnerItem[]) => {
    setSubset(set);
    setIndex(0);
    clearAnswer();
    setCorrect(0);
    setUngraded(0);
    setSkipped(0);
    setMissed([]);
    setPast([]);
    setViewing(null);
    setFinished(false);
    setSeconds(0);
    startedAt.current = Date.now();
    recorded.current = false;
  };

  if (finished) {
    return (
      <QuizEnd
        topicName={title}
        extra={
          <>
            <TopUpNote status={topUp.status} />
            <div className="mt-[14px] flex items-center justify-center gap-[12px] text-[14px] font-semibold text-wisteria-deep" data-part="session-feedback">
              <span>Leave feedback for Orca?</span>
              <FeedbackButton spot="session-end" />
            </div>
          </>
        }
        correct={correct}
        total={total - ungraded - skipped}
        skipped={skipped}
        seconds={seconds}
        streak={streak}
        onContinue={() => goBack(router, backHref)}
        onReview={missed.length ? () => restart(missed) : undefined}
        again={again}
        onClose={() => goBack(router, backHref)}
      />
    );
  }

  const retrying = checked && stage === "retry";
  const stateFor = (i: number): AnswerState => {
    if (!checked) return selected === i ? "selected" : "idle";
    if (retrying) return i === selected ? "wrong" : retryPick === i ? "selected" : "idle";
    if (i === q.answer) return "correct";
    if (i === selected || i === retryPick) return "wrong";
    return "dimmed";
  };
  // Figma: Option tag. The right answer is tagged "Correct answer" unless it was the student's.
  const tagFor = (i: number): string | undefined => {
    if (!checked) return undefined;
    if (i === selected) return "Your answer";
    if (retrying) return undefined;
    if (i === retryPick) return "Second try";
    if (i === q.answer) return "Correct answer";
    return undefined;
  };
  const keyText = q.kind === "Short answer" ? (q.exact?.[0] ?? q.rubric?.requiredIdeas.join(" · ") ?? "") : (q.options[q.answer] ?? "");
  const outcomeShown: Outcome = q.kind === "Short answer" ? (grade?.outcome ?? "incorrect") : selected === q.answer ? "correct" : "incorrect";
  const suggestedCard = todos.find((t) => t.courseId === course.id && t.when === "today");
  const suggested = suggestedCard ? { course: course.name, title: suggestedCard.title, detail: suggestedCard.detail, href: todoHref(suggestedCard, course), kind: suggestedCard.kind } : null;

  return (
    <Screen bg="parchment" className="h-screen-below-bar max-h-screen-below-bar">
      <ResultBanner outcome={checked && viewing === null ? banner.outcome : null} line={banner.line} nonce={banner.nonce} />
      <header className="flex shrink-0 items-center gap-[24px] px-[40px] pt-[28px]">
        <RoundButton size={48} label="Exit quiz" onClick={() => goBack(router, backHref)}>
          <IconClose size={20} />
        </RoundButton>
        {past.length > 0 && (
          <RoundButton
            size={48}
            label="Previous question"
            data-part="quiz-back"
            disabled={viewing === 0}
            className="disabled:opacity-40"
            onClick={() => setViewing((v) => (v === null ? past.length - 1 : Math.max(0, v - 1)))}
          >
            <IconBack size={22} />
          </RoundButton>
        )}
        <div className="max-w-[880px] flex-1">
          <ProgressBar value={(index + (checked ? 1 : 0)) / total} label="Quiz progress" />
        </div>
        <span className="w-[64px] text-right text-[17px] font-bold text-wisteria-deep">
          {index + 1} / {total}
        </span>
      </header>

      <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col overflow-y-auto px-[100px] pb-[24px] pt-[32px]">
        <AnimatePresence mode="wait">
          {viewing !== null && past[viewing] ? (
            <PastQuestion key={`past-${viewing}`} past={past[viewing]} />
          ) : (
          <motion.div key={q.id} variants={stagger(0.05, 0.07)} initial="hidden" animate="show" exit="exit" className="flex max-w-[800px] flex-col">
            {liveObjectiveOf(q, catalogue ?? {})?.review === "proposed" && (
              <motion.div variants={fadeUp} className="mb-[10px] flex">
                <Pill tone="strong" className="normal-case">
                  Unreviewed
                </Pill>
              </motion.div>
            )}
            <motion.h1
              variants={fadeUp}
              className={q.deep ? "whitespace-pre-line text-[18px] font-bold leading-[1.55] text-prussian" : "text-[34px] font-bold leading-tight text-prussian"}
              data-part={q.deep ? "deep-question-prompt" : "question-prompt"}
            >
              <MathText text={q.prompt} />
            </motion.h1>

            {q.figure && (
              <motion.div variants={fadeUp} className="mt-[18px] inline-flex max-w-full self-start overflow-hidden rounded-[18px] border-2 border-alice-deep bg-white p-[10px] lip-3 lip-alice">
                {/* eslint-disable-next-line @next/next/no-img-element -- figures may be data URLs rendered on-device */}
                <img src={q.figure.src} alt={q.figure.alt} className="max-h-[260px] w-auto max-w-full object-contain" />
              </motion.div>
            )}

            {q.table && (
              <div className="mt-[20px] flex justify-center">
                <TruthTable table={q.table} />
              </div>
            )}

            {q.kind === "Short answer" ? (
              <div className="mt-[24px]">
                <ShortAnswer
                  question={q}
                  grading={grading}
                  result={retrying ? null : (retryGrade ?? grade)}
                  noModel={noModel}
                  selfMarkNow={gradingOff !== null}
                  {...(q.deep ? { value: deepResponse, onValueChange: setDeepResponse, hideCheck: true } : {})}
                  onSubmit={submitAnswer}
                  onDontKnow={retrying ? giveUpRetry : dontKnow}
                  onSelfReport={(ok, response) =>
                    settle({ outcome: ok ? "correct" : "incorrect", feedback: ok ? "Marked as known." : "Marked as missed; it'll come back." }, "self", false, response)
                  }
                />
              </div>
            ) : (
              <div className="mt-[24px] flex flex-col gap-[12px]">
                {q.options.map((opt, i) => (
                  <AnswerOption
                    key={opt}
                    letter={LETTERS[i]}
                    state={stateFor(i)}
                    tag={tagFor(i)}
                    disabled={checked && (!retrying || i === selected)}
                    onClick={() => (retrying ? setRetryPick(i) : setSelected(i))}
                  >
                    <MathText text={opt} />
                  </AnswerOption>
                ))}
              </div>
            )}

            {q.hints?.length ? <QuestionHints hints={q.hints} open={hintsOpen} canOpen={!checked} onOpen={() => setHintsOpen((n) => Math.min(n + 1, q.hints?.length ?? 0))} /> : null}

            {checked && stage === "retry" && <RetryPrompt grade={grade} />}
            {checked && (stage === "spot" || spotPick !== null) && (
              <SpotMistake
                keyText={keyText}
                graderError={grade?.errorType ?? null}
                picked={spotPick}
                onPick={(p) => {
                  setSpotPick(p);
                  setStage("solution");
                }}
              />
            )}

            <AnimatePresence>
              {checked && stage === "solution" && (
                <Feedback
                  key="feedback"
                  question={q}
                  outcome={outcomeShown}
                  grade={grade}
                  objectiveName={objective?.name ?? q.topic}
                  // Only picks the student submitted: a second-try tap left by "Show solution" was never checked.
                  wrongPicks={[selected, retryGrade !== null ? retryPick : null].filter((i): i is number => i !== null && i !== q.answer)}
                  before={before}
                  after={masteryPercent(objectiveState)}
                  reviewLine={reviewPhrase(objectiveState, new Date(nowMs), dayKey)}
                  progressNote={progressNote(objectiveState)}
                  suggested={suggested}
                />
              )}
            </AnimatePresence>
            {checked && (
              <RateAnswered
                key={q.id}
                rating={feedback[q.id]}
                objectiveName={objective?.name}
                onRate={(rating, reason, note) => rateQuestion(course.id, q.id, rating, reason ?? null, note ?? null)}
                onNotRelevant={objective ? () => dropObjective(objective.id) : undefined}
              />
            )}
          </motion.div>
          )}
        </AnimatePresence>
      </div>

      {viewing !== null ? (
        <footer className="flex shrink-0 items-center justify-between border-t-2 border-alice bg-parchment px-[100px] py-[16px]" data-part="past-footer">
          <span className="text-[15px] font-medium text-wisteria-deep">
            Question {past[viewing]?.position} · answered
          </span>
          <Button size="sm" onClick={() => setViewing(null)} data-part="quiz-back-return">
            Back to question {index + 1}
          </Button>
        </footer>
      ) : (
      <footer className="flex shrink-0 items-center justify-between border-t-2 border-alice bg-parchment px-[100px] py-[16px]">
        {retrying ? (
          <Button variant="ghost" size="sm" onClick={giveUpRetry} data-part="show-solution">
            Show solution
          </Button>
        ) : checked && stage === "spot" ? (
          <span className="text-[15px] font-medium text-wisteria-deep">Name what went wrong, then the solution opens.</span>
        ) : checked ? (
          <span className="text-[15px] font-medium text-wisteria-deep">
            {correct} correct so far · <span className="text-periwinkle-deep">Enter to continue</span>
          </span>
        ) : (
          <div className="flex items-center gap-[12px]">
            <Button variant="ghost" size="sm" onClick={advance}>
              Skip
            </Button>
            <RateUnanswered key={q.id} objectiveName={objective?.name} onDown={skipBad} />
          </div>
        )}
        {retrying ? (
          q.kind !== "Short answer" ? (
            <Button size="sm" onClick={checkRetry} disabled={retryPick === null} data-part="retry-check">
              Try again
            </Button>
          ) : q.deep ? (
            <Button size="sm" data-part="deep-check" onClick={() => deepResponse.trim() && submitAnswer(deepResponse)} disabled={!deepResponse.trim() || grading}>
              {grading ? "Checking…" : "Try again"}
            </Button>
          ) : (
            <span className="text-[15px] font-medium text-periwinkle-deep">Enter to try again</span>
          )
        ) : checked && stage === "spot" ? (
          <Button variant="ghost" size="sm" onClick={() => setStage("solution")} data-part="spot-skip">
            Skip
          </Button>
        ) : checked ? (
          <Button size="sm" onClick={advance}>
            {index + 1 >= total || leftAfter === 0 ? "Finish" : "Continue"}
          </Button>
        ) : q.kind === "Short answer" && q.deep ? (
          // A dive's Check sits here, across from Skip. Once the answer is being self-marked (no AI to
          // grade it), the card shows the key and the self-report buttons instead.
          gradingOff !== null && !q.exact?.length ? null : (
            <span className="flex items-center gap-[12px]">
              <button type="button" onClick={dontKnow} disabled={grading} data-part="dont-know" className="text-[15px] font-bold text-wisteria-deep hover:underline disabled:opacity-50">
                Don&apos;t know
              </button>
              <Button
              size="sm"
              data-part="deep-check"
              onClick={() => {
                if (!deepResponse.trim()) return;
                if (!q.exact?.length && noModel !== null) setGradingOff("no AI connected");
                else submitAnswer(deepResponse);
              }}
              disabled={!deepResponse.trim() || grading}
            >
              {grading ? "Checking…" : "Check"}
              </Button>
            </span>
          )
        ) : q.kind === "Short answer" ? (
          <span className="text-[15px] font-medium text-periwinkle-deep">Enter to check</span>
        ) : (
          <span className="flex items-center gap-[12px]">
            <button type="button" onClick={dontKnow} disabled={grading} data-part="dont-know" className="text-[15px] font-bold text-wisteria-deep hover:underline disabled:opacity-50">
              Don&apos;t know
            </button>
            <Button size="sm" onClick={check} disabled={selected === null}>
              Check
            </Button>
          </span>
        )}
      </footer>
      )}
    </Screen>
  );
}

/** Only while questions are being written (Sophia, 2026-12-01): why none could be written isn't the student's concern at the end of a session. */
function TopUpNote({ status }: { status: TopUpStatus }) {
  if (status.state !== "running") return null;
  return (
    <p data-part="top-up" className="mt-[14px] text-[14px] text-wisteria-deep">
      Writing more questions…
    </p>
  );
}
