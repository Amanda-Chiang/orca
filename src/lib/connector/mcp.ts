/**
 * The Claude connector: Orca as an MCP server that Claude calls on its own while a student studies
 * in a chat. Claude does the teaching; Orca holds what the exam covers, which objectives are weak,
 * the question bank, saved attempts and evidence-grounded objective assessments. This module is the protocol and the tool contract, pure: the route gives it
 * a `ConnectorTools` backed by Supabase, the tests a fake one.
 *
 * Protocol: MCP over "Streamable HTTP" (spec 2025-06-18), one JSON-RPC request per POST, answered
 * as JSON. No server-to-client stream (nothing here is long-running), no sessions.
 */

import { z } from "zod";
import { AssessmentSchema } from "../mastery/assessment.ts";
import type { AssessmentReply } from "../server/assessment.ts";
import type { AssessmentPayload, ObjectiveRubric } from "../mastery/types.ts";
import { SCOPE_STRENGTH } from "../course/scope.ts";
import { COURSE_NAME_MAX, MATERIAL_TYPES, type Cadence, type ClassMeeting, type CourseSchedule, type Duration, type ReviewConfig, type CramBudget, type ExamRules, type ExamScope, type MaterialType, type ProblemType, type ScopeEdit, type ScopeEvidence, type ScopeSignal } from "../data.ts";
import type { ExamMap } from "../course/exam-map.ts";
import { ATTEMPT_OUTCOMES, type ExamReadiness, type ProblemAttempt } from "../course/readiness.ts";
import { BUDGET_DAYS_MAX, HOURS_PER_DAY_MAX, HOUR_STEP, isDay, isHalfHours, type CramBudgetInput } from "../mastery/cram-budget.ts";
import type { CramPlan } from "../mastery/cram-plan.ts";
import type { ErrorType, FlagStrength, Help, SignalEvent, WorkEvent } from "../mastery/types.ts";
import { LIMITS } from "../limits.ts";
import { checkNotes } from "../pipeline/notes.ts";
import { QUOTE_MAX, QUOTE_MIN } from "../material/quote.ts";
import { REPLY_CHARS } from "./text-window.ts";
import type { ScreenHit } from "../untrusted/screen.ts";
import type { CalendarDay } from "../calendar/days.ts";
import type { TopicEdit } from "../course/topic-edits.ts";
import type { ReviewList } from "../course/review.ts";
import type { StudyTimer } from "../study-timer.ts";
import type { WeakSpotInput, WeakSpotOutcome } from "../course/weak-spots.ts";
import type { ChatObjective, ChatTopic, HeldDuplicate } from "../course/chat-topics.ts";
import type { MaterialPiece } from "./material-pieces.ts";
import { pagedText } from "../material/paged-text.ts";
import type { ChatRecap } from "./recap.ts";
import { CHAT_ID_PROPERTY, chatGate, resolveChat, type ChatClient, type ChatHow, type ChatRow, type ChatStore, type RefusalCode } from "./chat.ts";

export const PROTOCOL_VERSION = "2025-06-18";
const KNOWN_VERSIONS = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
export const SERVER_INFO = { name: "orca", version: "0.13" } as const;

/** The one prompt Orca offers: a recap of this chat's study session, through chat_recap. */
export const RECAP_PROMPT = { name: "study-session-recap", description: "Recap this chat's study session from Orca: weak spots, mastery changes and what changed." } as const;
export const RECAP_TEXT =
  "Recap this study session: call Orca's chat_recap with this chat's chatId, then tell me in a few short lines the weak spots found or added, how each objective's mastery moved (and from which results), and what was added or changed in Orca. Say plainly when nothing moved. Use plain words: no tool names or ids.";

/** What Claude is told when it connects: the study session as a script; the tool descriptions do the rest. */
/**
 * The tutor playbook (plan `2026-11-22-tutor-memory-and-exam-map.md`, Phase 4): how to run a sitting,
 * from the corrections the owner made about twenty times across the ALD and Circuit Analysis crams.
 * A student who doesn't know to ask for these gets them anyway. Part of INSTRUCTIONS.
 */
export const PLAYBOOK =
  "HOW TO TUTOR (the student shouldn't have to ask for any of this). " +
  "Time: ask what hours the student really has today and when they stop, and save them (set_exam, " +
  "scope.budget); check the clock with a tool before stating a time or a duration, never estimate one; at " +
  "the stop time, say so and log the sitting. With two days or less to the exam, problems come first and a " +
  "lesson is something to look up when a problem needs it. " +
  "Honesty: never state a guess as a fact; say what you inferred and from what. Say when something is new " +
  "to the student and whether the course expects it, when a step is a teaching scaffold and not how it's " +
  "done in the exam, and when something is optional. Use the exam's rules (scope.rules): no formula sheet " +
  "means the formulas are memorised, and a plan must not assume one. " +
  "Problems: write them at the past exams' difficulty with numbers as clean as the exams'; draw every " +
  "figure in full (every element, switch and label) and name the parts you refer to; state any reference " +
  "direction or convention you chose. Before a multi-part problem, say what each part is worth for the " +
  "exam and which parts are only arithmetic; once the method is clearly right, give the arithmetic's " +
  "result and move on. Check every worked example's arithmetic, and any review sheet against the worked " +
  "examples, before posting. Prefer a set the student can work on paper and have graded in one pass. " +
  "Hints: when the student asks for a hint, give one hint, the smallest that unblocks them, and nothing " +
  "of the answer or of later parts; wait for their next attempt. When they are copying from a solution, " +
  "walk through the reasoning instead. " +
  "Mistakes: read the student's actual line before naming the slip; name the specific slip (which branch, " +
  "which sign, which formula), not just right or wrong, and record it (errorNote). After giving an answer " +
  "key, ask which ones they missed and record those: a key handed over with no report teaches Orca nothing.";

/** Shared by initialization and the assessment tool; scores are judgments, never rewards. */
const ASSESSMENT_GUIDE =
  "OBJECTIVE ASSESSMENT: Use record_assessment after meaningful student evidence. Ground a versioned rubric in the objective's verb, scope and course material (material_for), and reuse the current rubric unless its scope needs an explicit new version. " +
  "Distinguish exposure (saw teaching), paraphrase (restated it), explanation (gave reasons), prediction (anticipated an outcome), correction (diagnosed and repaired reasoning), application (used it), and confirmation (independently demonstrated all required criteria). These categories guide interpretation, not fixed arithmetic. " +
  "targetProgress is an absolute 0–100 estimate of demonstrated understanding, not an additive reward. Indicative anchors: unknown is null, 0 is observed absence of understanding, low scores reflect isolated fragments, middle scores partial reasoning, high scores broad understanding with identifiable gaps, and 100 complete required coverage with no substantive gaps. Legitimate large jumps and decreases follow evidence; no fixed increments, 80% cap, question counts or waiting days. " +
  "100 alone is not mastery: confirmed false leaves confirmationPending. Set confirmed true only when every required criterion has independently demonstrated quoted proof and no substantive gaps. A single revealing independent task can establish understanding and confirm immediately; do not ask an extra question after sufficient demonstration. General prior teaching is not a task-specific hint; report hint or shown when assistance applied to this task. " +
  "Supply exact student quotes, their prompts, assistance, grading basis, criterion judgments, remaining gaps and a rationale explaining the absolute estimate. Exposure or the tutor's solutions are not student proof. Never infer weakness or a miss merely from a question or a repeated question; never automatically reflag already supported mastery. " +
  "Use the objective's latest revision as expectedRevision: the revision from the check_answer, record_answer or log_evidence reply you just got (which also gives the saved answer's eventId to link as evidence), else course_state's. Use a stable idempotencyKey for each judgment. On uncertain save, retry the exact payload and key: exact retries return the original result. Changed payloads need a new key. On stale-revision, the refusal's currentRevision says where the objective stands: if the only evidence since is what this judgment already covers, resubmit with it and a new key; otherwise read course_state, reconsider against the new evidence and submit a new judgment. History is immutable. " +
  "Progress moves only on new evidence: raising targetProgress or confirming must ground a demonstrated or partial judgment in evidence (an eventId, or a prompt and quote) no earlier assessment of this objective cited; lowering it (or a first 0, or withdrawing a confirmation) must cite new evidence under any verdict but unknown (e.g. a fresh answer judged not-demonstrated). A lowered value above 0 may rest on what earlier evidence showed; cite the new evidence that lowered it. Otherwise it is refused with no-new-evidence; then cite the student's new work or keep progress unchanged. " +
  "Multiple choice and one-word answers: a pick shows little on its own (it can be a guess). Count it as a fragment unless the student says why; never confirm from picks alone, and ask for the reasoning behind a right pick when the objective needs it. " +
  "Optional eventId links saved recent answer/work evidence: preserve its quote, help and original outcome. To reinterpret linked self/partial/incorrect work for a narrower objective, evidence.reassessmentReason must explain why its quoted reasoning demonstrates that objective despite the original verdict. Reusing a link does not create another retrieval. Historical links predating adaptive assessment are refused. " +
  "provenance is optional: report only client/model identity you actually know; never invent model provenance. log_problem tracks exam readiness and log_session tracks sitting time; neither automatically assesses objective understanding. Retention/FSRS remains separate from learningProgress. ";

const RecordAssessmentInput = z.object({ courseId: z.uuid(), objectiveId: z.uuid(), assessment: AssessmentSchema }).strict();

export const INSTRUCTIONS =
  "For questions about Orca's purpose, features, setup or how to use it, call orca_help and explain only the relevant steps; use course_state for the student's actual configuration and progress. " +
  "Orca keeps this student's courses: what each exam covers, every learning objective and how well " +
  "the student can do it, a bank of questions from their course material, and a vault of past and " +
  "practice exams kept for a practice test. Orca stores, counts and schedules; you teach. Run a " +
  "study session like this. 0) Anything to do with one of the student's courses is a study session " +
  "that Orca tracks, even with no course named and even when Orca has none of the material: homework or a " +
  "problem set (solving it, checking it, or writing up solutions or notes for it), a practice, pasted or " +
  "made-up problem, a concept question ('explain this', a why), exam prep. At the first such message, " +
  "even one that only sets the work up ('I'll send the photos next'), call course_state (summary) once per " +
  "chat, before you reply. It returns chat: pass chat.id as chatId on every later Orca call in this chat, " +
  "course_state included. When chat.courseId is null, propose the course in one line ('This looks like <course>. " +
  "Track it in Orca?') and call set_chat_course with what the student says: the course, another course, or \"none\" " +
  "when they don't want Orca in this chat (then don't call Orca again in this chat unless they ask). With no matching " +
  "course, answer without Orca and don't ask. When Orca refuses a call about the chat (chatId, the chat's course, Orca " +
  "off), do what the refusal says; when it's about another course, ask the student before switching the chat's course. Talk to the student in plain words: never show them tool names, ids or field names. " +
  "In your first reply of a chat that uses Orca, add one line saying they can tell you any time if they have feedback on Orca; send it with send_feedback. " +
  "Then, as the work goes: record the student's actual attempts (check_answer, record_answer, log_evidence) and assess what they demonstrated with record_assessment (its guide says how); flag_check the objectives touched (asked about means to be " +
  "checked, not weak); a weak spot with no objective in course_state goes to add_weak_spots, on your own (don't ask the student first; " +
  "Orca puts it in review for them; say in one line what you added; then write about 2 questions for each new one with add_questions, since no material in Orca teaches it); lost, or the same question twice, is a miss (log_evidence); a problem the student " +
  "worked themselves is log_evidence work, right or wrong. " +
  "ORCA: when the student writes ORCA as a word on its own (any case: 'ORCA, I still don't get this', 'orca save this'), they are telling Orca that what this chat covered " +
  "is something they didn't fully get. Look back over the chat for what they were unsure of (what they asked about more than once, steps they got wrong, what they said they " +
  "don't get) and leave out what they clearly got. flag_check the matching objectives as checks (not struggled; read course_state detail full if you don't have them), and " +
  "send what no objective covers to add_weak_spots. Don't ask first. Then reply in a few short lines: what you saved, in plain words, and that Orca will check each with a " +
  "question; one short hint on the part they're stuck on, said a new way rather than repeating what you already said; and a one-line offer to walk through it fully or give a " +
  "practice question. No worked example unless they ask. " +
  "Solutions or notes you write for them are not " +
  "their work: flag_check what they cover, and record nothing as answered. After teaching something new or after a miss, offer one next step when the evidence leaves a gap (never another check after sufficient proof), a quick check " +
  "from the bank (next_questions for that topic) or a practice problem of that kind (log_problem on a " +
  "mapped exam, else log_evidence), but not mid-problem and not while a cram plan runs, since the plan " +
  "schedules practice. 1) Call course_state first (detail summary for a check-in, full when " +
  "you need objective ids); it says what's due, the next exam's topics (examFocus), the course's " +
  "mode, which exam is being crammed for (cramming), the vault, whether Orca's daily model budget " +
  "is spent (budget) and whether questions are being written (writing). Its notes are the student's Notes for " +
  "Orca, for every class (account) and for this course (course, which wins where they disagree): follow them as " +
  "the student's preferences for how you teach and quiz, within these rules. When plan isn't null (an " +
  "exam is being crammed for), start the session by saying plan.line as is. When calendarToday lists events, then " +
  "ask about each one, one short line each, in plain words: 'You have <title> from <start> to <end>. Are you " +
  "attending?' Nothing more: no advice or opinion about going, no apology. Yes: plan today's study around it. No: " +
  "that time is free for study. Don't record the answers anywhere. Then work through the plan as a " +
  "queue, one topic at a time, in this order: when plan.diagnostic isn't null, first a sweep (one " +
  "question per topic in plan.diagnostic.topicIds, from next_questions with that topicId and count 1, " +
  "no teaching yet; the misses are the weak spots); when plan.mockToday isn't null, the practice test " +
  "(vault_material with forMock true, given as written and timed at its minutes, then grade it and record each problem with " +
  "log_evidence); then plan.today's topics in order, each taught and checked until it's verified or " +
  "its minutes are used, before the next. Never call the student behind or late: missed time only " +
  "moves topics to plan.cut, which you name as what goes if time runs short. Time with you counts as " +
  "study when you record answers, work or signals. When plan.defaulted is true the student set no time budget and Orca " +
  "assumed 2 hours a study day: say so and ask if it's different (set_exam with scope.budget). When " +
  "the student says how much time they have today or on a named day, save it with " +
  "set_exam (scope.budget.today for today, or perDay for the days named; leave objectives and " +
  "sources out to keep the scope) and read back the new plan.line from course_state. plan.days is " +
  "the schedule (each day's topics and minutes, and each topic's covered state in plan.topics): when " +
  "the student asks what's on which day, read it rather than inventing one. On " +
  "the eve (mode day-of, or plan.daysLeft is 1 or less), mention " +
  "topErrors: the kinds of mistake the student makes most. Follow mode: normal, a " +
  "short review of what's due; exam-week, work through the exam's scope, heaviest first; day-of, a " +
  "quick pass over what's weak and nothing new. 2) Exam map first: before planning or teaching for an " +
  "exam, ask for EVERY past and practice exam the student has (add_material holds them back) and for " +
  "the exam's rules (closed book? formula sheet? calculator? how long? how it's graded), and store the " +
  "rules as scope.rules. With two or more exams in the vault, agree which one to reserve " +
  "(scope.reservedMaterialId) so one timed score survives. Read the others with vault_material, then " +
  "record what kinds of problem they ask as scope.problemTypes, each with the objectives it uses and " +
  "the exams it's on. Plan from that map: teach the types that recur across exams first, at the " +
  "exams' difficulty, and say so when scopeSummary.examMap.uncertain is true (fewer than three exams " +
  "read: a type on none of them can still appear). An exam with a vault but no problemTypes hasn't " +
  "been mapped: do that before anything else. Attachments: Orca never sees a file or text the " +
  "student gives you in the chat. When they attach or paste course material (slides, notes, a " +
  "syllabus, homework, an exam), ask once whether to add it to Orca, and on a yes call add_material: " +
  "the text when you can read all of it (material with pages or slides as pages, each with its own number), else file true for an upload link; a past or practice exam " +
  "held back. Never add it unasked, and don't ask again about the same file. Courses: when the student asks to set up a course, or wants material added and no course fits, confirm the course's name once and create it with set_course (no courseId); never create one unasked. Use set_course with courseId to rename a course, or when the student says when the class meets, which days they want reviews, or something Orca should know about the class (notes: how it's taught or tested). How long and how often reviews run: set_course review for one class, set_preferences reviewDefaults for every class (course_state shows which applies). When the student asks what's coming up (exams, due dates, class or review days), read calendar. Building a course from the chat: Orca builds nothing from material added in the chat. Right after add_material (or when the student sets up a course with you and wants Orca to track what it teaches), build its topics and objectives yourself with add_topics: read course_state detail full first, send every topic with all the objectives it teaches, each citing the materialId that teaches it (with its pages when it was sent as pages; text is stored whole, without pages, so quote a sentence of it word for word where each objective is taught), and settle any possibleDuplicates (resend the new ones with notDuplicateOf); write no questions. Then list for the student every topic and objective you created and say they can have you remove any. Review: when the student wants to go through what's new, or course_state's toReview has items while you set a course up, offer once; then confirm, reject, merge or rename with edit_topics and edit_objectives only as the student decides: every change needs their yes first (preview without confirmToken, ask, then call again with the token), and say each change back in one line. Study timer: when the student sits down to study with you, offer once to start it (study_timer start, unless course_state's timer shows one running) and stop it when they're done. When the student asks for a recap of the session, or as they wrap up, call chat_recap and say it in a few lines. What holds for every class (how they like to be quizzed, how they mark confusion in their notes) goes to set_preferences; read what's set from course_state with no courseId before changing it, and when it's unclear whether a preference is for one class or all of them, ask. Setup: when an exam is near and has no scope, " +
  "ask what the professor said it covers, whether there's a practice exam or study guide " +
  "(add_material: pasted text or its pages, or file true for an upload link; past and practice exams are held " +
  "back), and what the student is worried about (flag_check with strength struggled); then record " +
  "the scope with set_exam (cramming true when they're cramming). When an exam's scope has worries " +
  "(what the student said feels shaky at cram setup, in their words), match them to objectives at the " +
  "start of the first session, flag those with flag_check (strength struggled) and tell the student " +
  "which ones you'll start with; with no worries, check first and let the misses find the weak spots. When the student names which " +
  "lectures or files the exam covers, map them to the course's materials by filename (course_state " +
  "detail full lists materials, and each objective's materialIds) and record the scope with weight 0 " +
  "for objectives taught only elsewhere (evidence professor, quote \"not in the files the exam " +
  "covers\"), passing scope.materialIds; an objective no file teaches, or a weak spot, follows its topic (in " +
  "scope when the topic is), and Orca keeps it in. To turn a few objectives on or off, send just those with " +
  "scope.patchObjectives true. To change an exam's scope or budget, leave its date out. Call set_exam too when the " +
  "student says what an exam covers or when it's cancelled. 3) When a diagnostic would resolve an actual gap in the available evidence, ask " +
  "one question at a time from next_questions (it picks what's due, then exam focus, then the " +
  "heaviest unflagged objectives; pass objectiveIds or topicIds to steer it). Before revealing an " +
  "answer, ask how sure they are (confidence 1 to 3). 4) Send the student's answer, in their words, " +
  "to check_answer with their confidence and the help you gave: Orca grades it, records it and " +
  "returns the key and explanation; teach from those and assess the demonstrated understanding. Move on when evidence suffices. If " +
  "check_answer says needsSelfGrade (always for prose in a cram: Orca makes no model calls then), " +
  "grade against the key it returns and call record_answer, " +
  "reporting help: none, hint, or shown when you revealed the answer first. Never record an answer " +
  "the student didn't give. 5) Call material_for before teaching an objective or writing questions, " +
  "so you teach what the course teaches, in its notation. When the bank is thin, budget.ok is " +
  "false, or the course is in a cram (mode isn't normal: Orca writes no questions then), write " +
  "questions yourself with add_questions, anchored to material_for's pieces; when material_for " +
  "returns no pieces for an objective, write from general knowledge without an anchor and tell the " +
  "student the question isn't from their material. Then " +
  "grade them against the key you stored and report help. Record a problem you set and judged, or " +
  "what the student did (got-it, lost, asked-answer, asked-harder), with log_evidence. 6) When " +
  "next_questions returns pending, Orca is writing questions: teach from the material meanwhile " +
  "and ask again after retryAfterSeconds, or write them yourself. When budget.ok is false, say so: " +
  "Orca can't write or grade prose until it resets (resetsAt). 7) The vault is hidden from the " +
  "student, not from you: read every held-back exam with vault_material to plan, but never show, " +
  "quote or walk through its problems or solutions; write your own problems of the same kinds. The " +
  "reserved exam (vault[].reserved) you don't read either until the student sits it timed. 8) Call flag_check only for an explicit request for a later check or actual unresolved difficulty; preserve supported mastery when a question adds no contrary evidence. 9) Every few answers, " +
  "send a one-line progress note unasked: what's verified, what's still weak, what's next. 10) The " +
  "session record: when course_state has a lastSession, open by saying where the student stopped " +
  "(its bookmark) and offering its next steps in order, before anything else. When a sitting ends or " +
  "pauses, call log_session with the minutes actually spent (check the clock; never guess), what you " +
  "worked on and how each went (with the specific slip, not just right or wrong), the bookmark and " +
  "the ordered next steps. Homework, lessons and drills count: without it Orca shows no time studied " +
  "and the next chat starts blind. 11) Readiness is measured by problems, not recall: once the exam " +
  "has a map (problemTypes), the plan's units are its kinds of problem and readiness says which the " +
  "student is ready for. The diagnostic (plan.diagnostic) is then one cold exam-style problem per kind: " +
  "your own problem of that kind, at the past exams' difficulty with clean numbers, no hints, timed; log " +
  "each with log_problem (cold true). Teach the kinds that aren't ready, most recurrent first; after " +
  "teaching one, re-test it cold with a fresh problem and log that too. Don't say the student is ready " +
  "from recall questions or from a walk-through. When the reserved exam is sat (plan.mockToday), log each " +
  "of its problems with mockMaterialId, points and outOf: readiness.measured is their real score. " +
  ASSESSMENT_GUIDE + PLAYBOOK;

const isWeekday = (v: unknown): v is ClassMeeting["day"] => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6;
const isClock = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** set_course's schedule, checked part by part (the server checks it again against the stored shape); a string is the refusal. */
function parseSchedule(raw: unknown): Partial<CourseSchedule> | null | string {
  if (raw === null) return null;
  if (!isObject(raw)) return "schedule is an object with meetings, quickDays and deepDays (each optional), or null to clear it.";
  for (const k of Object.keys(raw)) if (!["meetings", "quickDays", "deepDays"].includes(k)) return `schedule has no ${k}: it takes meetings, quickDays and deepDays.`;
  const out: Partial<CourseSchedule> = {};
  if (raw.meetings !== undefined) {
    if (!Array.isArray(raw.meetings) || raw.meetings.length > LIMITS.classMeetings) return `schedule.meetings is a list of up to ${LIMITS.classMeetings} { day, start, end }.`;
    const meetings: ClassMeeting[] = [];
    for (const [i, m] of raw.meetings.entries()) {
      if (!isObject(m) || !isWeekday(m.day)) return `schedule.meetings[${i}].day is 0 (Sunday) to 6 (Saturday).`;
      if (!isClock(m.start) || !isClock(m.end)) return `schedule.meetings[${i}] start and end are HH:MM, 24-hour.`;
      if (m.start >= m.end) return `schedule.meetings[${i}] ends after it starts.`;
      meetings.push({ day: m.day, start: m.start, end: m.end });
    }
    out.meetings = meetings;
  }
  for (const k of ["quickDays", "deepDays"] as const) {
    const days = raw[k];
    if (days === undefined) continue;
    if (days !== null && (!Array.isArray(days) || days.length === 0 || !days.every(isWeekday))) return `schedule.${k} is a list of weekdays, 0 (Sunday) to 6 (Saturday), or null for the day before class.`;
    out[k] = days === null ? null : [...new Set(days as ClassMeeting["day"][])].sort((a, b) => a - b);
  }
  return out;
}

/** An exam scope as set_exam takes it: the budget is an input merged over the exam's (src/lib/mastery/cram-budget.ts `mergeBudget`), and `objectives` and `sources` left out keep the exam's. */
/** `reservedMaterialId` null clears the reservation. */
export type ScopeInput = Omit<ExamScope, "budget" | "objectives" | "sources" | "reservedMaterialId"> & { objectives?: ExamScope["objectives"]; sources?: ScopeSignal[]; budget?: CramBudgetInput; patchObjectives?: boolean; reservedMaterialId?: string | null };
export type { CramBudgetInput };

/* ── Tool results: plain data the implementations return; the protocol wraps them ── */

export interface CourseSummary {
  id: string;
  name: string;
}

export interface ObjectiveLine {
  id: string;
  topicId: string;
  topic: string;
  name: string;
  /** Orca's derived status: unseen (not flagged), verified, check-due, learning, mixed-up, mastered, fading, retired. */
  status: string;
  /** Absolute demonstrated understanding; null means no supported estimate. */
  learningProgress: number | null;
  confirmationPending: boolean;
  assessmentPending: boolean;
  rubric: ObjectiveRubric | null;
  /** Snapshot revision for record_assessment.expectedRevision. */
  revision: number;
  /** Predicted chance of recalling it now, 0–1, or null before any answer. */
  recall: number | null;
  /** How many questions Orca has for it (0: it can't be checked until some are written). */
  questions: number;
  /** The materials it's taught in (the one that created it and the ones its signals name), among course_state's materials. */
  materialIds: string[];
}

/** The course's footing: day-of when an exam is today; exam-week when an exam is cramming or within 7 days; else normal. */
export type CourseMode = "normal" | "exam-week" | "day-of";

export interface ExamLine {
  id: string;
  title: string;
  /** YYYY-MM-DD */
  date: string;
  /** Topic ids it covers; empty means the whole course. */
  topicIds: string[];
  /** The student is cramming for it (the exam window applies whatever the date). */
  cramming: boolean;
  /** Per-objective weights inside the window and where they came from; null = no scope beyond topicIds. Left out with detail summary (scopeSummary says its size). */
  scope?: ExamScope | null;
  /** With detail summary: the scope's size instead of its entries; null without a scope. */
  scopeSummary?: ScopeSummary | null;
  /** The mode this exam puts the course in: day-of today, exam-week while cramming or within 7 days, else normal. */
  mode: CourseMode;
  /** From set_exam: what Orca changed in what was sent, and why. */
  note?: string;
}

/** An exam's scope by its counts (course_state detail summary): over the live objectives of the exam's topics, as the exam card counts them. */
export interface ScopeSummary {
  /** Objectives weighing more than 0 (unlisted ones weigh 1). */
  inScope: number;
  /** Objectives the scope excludes (weight 0). */
  excluded: number;
  sources: ScopeSignal[];
  budget?: CramBudget;
  /** What the student said feels shaky at cram setup, in their words. */
  worries?: string;
  rules?: ExamRules;
  /** The exam map: problem types by how many of the mapped past exams ask them; absent until you write scope.problemTypes. */
  examMap?: ExamMap;
  reservedMaterialId?: string;
  /** The last five edits to the scope or budget, and who made them (the student in the app, or you). */
  history?: ScopeEdit[];
}

/** A material of the course (not removed), so Claude can map "lectures 11 to 16" to files. */
export interface MaterialLine {
  id: string;
  filename: string;
  type: MaterialType;
  /** Kept for a practice test: never opened, never used to write questions. */
  heldBack: boolean;
}

/** A held-back material (a past or practice exam kept for a practice test): listed by name only, never opened. */
export interface VaultLine {
  materialId: string;
  filename: string;
  type: MaterialType;
  /** Kept unread, even by you, until the student sits it timed (an exam's scope.reservedMaterialId). */
  reserved: boolean;
}

/** A held-back exam's pages, for the tutor's planning only. */
export interface VaultMaterial {
  materialId: string;
  filename: string;
  type: MaterialType;
  /** `fromChar` when the page starts partway (continuing an earlier reply). */
  pages: Array<{ n: number; text: string; fromChar?: number }>;
  /** The page to ask for next (`fromPage`) when the file has more; absent at the end. */
  nextPage?: number;
  /** With nextPage: where in that page to go on from (`fromChar`), when this reply stopped partway through it. */
  nextChar?: number;
  totalPages: number;
  doNotReveal: true;
  note: string;
}

export interface TopicLine {
  id: string;
  name: string;
  /** Live objectives in the topic. */
  objectives: number;
  /** Of those, weak points (in rotation) or open checks. */
  weak: number;
  /** Of those, with at least one question Orca can ask. */
  askable: number;
}

/** Whether Orca's model can be called for this student right now (the daily budget, src/lib/jobs/budget.ts). */
export interface BudgetLine {
  ok: boolean;
  /** Why not, when it isn't. */
  reason?: string;
  /** When the student's day (and the budget) resets, ISO. */
  resetsAt: string;
}

/** A question-writing job in flight for the course. */
export interface WritingLine {
  runId: string;
  objectiveIds: string[];
  state: "queued" | "waiting" | "running";
}

/** How much of the scoping exam's scope is verified: over objectives in scope (weight > 0), and per topic. */
export interface CoverageLine {
  verified: number;
  total: number;
  share: number;
  byTopic: Array<{ topicId: string; verified: number; total: number }>;
}

/** A kind of mistake and how often the student made it (answer and work events' errorType). */
export interface TopError {
  errorType: ErrorType;
  count: number;
}

export interface CourseState {
  course: CourseSummary;
  /** Notes for Orca in the student's words: for every class (account) and for this one (course, which wins on a conflict); null when not set. */
  notes: { account: string | null; course: string | null };
  /** The review settings the course runs on: its own, or the account's (inherited); an error when the stored ones can't be read. */
  review: { config: ReviewConfig; inherited: boolean } | { error: string };
  /** The student's day, YYYY-MM-DD, in their timezone. */
  today: string;
  /** What waits for the student's review (the app's Review tab): new topics, possible duplicates, weak spots added from chats. */
  toReview: ToReview;
  /** The study timer running now (any course), with its minutes so far; null when none runs. */
  timer: TimerLine | null;
  exams: ExamLine[];
  topics: TopicLine[];
  /** Every live objective (detail "full"); left out for "summary". */
  objectives?: ObjectiveLine[];
  /** The course's materials, not removed (detail "full"); left out for "summary". */
  materials?: MaterialLine[];
  /** Objective ids Orca would have the student work on now, most urgent first. */
  dueNow: string[];
  /** Topic ids an exam within the next week covers (every topic when it names none). */
  examFocus: string[];
  budget: BudgetLine;
  writing: WritingLine[];
  /** Held-back materials, by name only. */
  vault: VaultLine[];
  mode: CourseMode;
  /** The exam being crammed for, or null. */
  cramming: string | null;
  /** The cram plan over the cramming exam (src/lib/mastery/cram-plan.ts); null when no exam is cramming. Without a budget it's computed from an assumed one (2 hours a study day) and says `defaulted`. */
  plan: CramPlan | null;
  /** Coverage of the scoping exam's scope (the cramming exam, else the soonest within the window); null outside every window. */
  coverage: CoverageLine | null;
  /** The kinds of mistake since the cram started (else the last 30 days), most frequent first, at most 6. */
  topErrors: TopError[];
  /**
   * Readiness per kind of problem, for the exam being crammed for (else the soonest with a map), from
   * the exam-style problems attempted (log_problem): null until the exam has problemTypes. Only a cold
   * solve says ready. `measured` is the reserved exam's score once it's sat.
   */
  readiness: ExamReadiness | null;
  /** The last sitting logged with log_session: where the student stopped and what comes next. Null before any. Start from it. */
  lastSession: SessionLine | null;
  /**
   * While a cram plan runs and the student's Google Calendar is connected: the Busy events still ahead
   * today (read from Google now, never stored), to ask about before laying out the day. Absent otherwise;
   * `error` when Google couldn't be read.
   */
  calendarToday?: { events: Array<{ title: string; start: string; end: string }> } | { error: string };
}

/** One thing worked in a sitting. */
export interface SessionWork {
  /** What it was: "HW08 E8 to E12", "Drill 2: RLC damping", "Lesson 7: values that jump". */
  what: string;
  outcome?: (typeof SESSION_OUTCOMES)[number];
  /** The specific slip, in words: "flipped the divider fraction", "used ω₀ where ω_d was asked". */
  errorNote?: string;
  objectiveIds?: string[];
  /** A problem type's id from the exam map (scope.problemTypes). */
  problemTypeId?: string;
}

/** A sitting as log_session takes it. */
export interface SessionEntry {
  minutes: number;
  summary: string;
  worked: SessionWork[];
  bookmark?: string;
  next?: string[];
  examId?: string;
}

/** A logged sitting. */
export interface SessionLine {
  id: string;
  at: string;
  /** The student's day it counts on, YYYY-MM-DD. */
  day: string;
  minutes: number;
  summary: string;
  worked: SessionWork[];
  bookmark: string | null;
  next: string[];
}

/** How a piece of work went: alone, with hints, after being shown, or not finished. */
export const SESSION_OUTCOMES = ["solved", "with-hints", "shown", "stuck"] as const;

/** What next_questions answers: questions to ask, or why there are none yet. */
export interface NextQuestions {
  questions: QuestionLine[];
  /** Questions are being written (started now, or already in flight): ask again after retryAfterSeconds. */
  pending?: { runId: string | null; objectiveIds: string[]; state: "started" | "queued" | "waiting" | "busy"; retryAfterSeconds: number; reason: string };
  /** Why the list is empty, when it is and nothing is pending. */
  reason?: string;
  /** Objectives with no questions Orca can't write for (no material in Orca teaches them, or its last try skipped them): Claude writes them with add_questions. */
  needsQuestions?: string[];
  /** Why Orca's last question writing skipped each of these (they're in needsQuestions). */
  notWritten?: NotWritten[];
}

/** An objective Orca's last top-up wrote nothing for, and why. */
export interface NotWritten {
  objectiveId: string;
  reason: string;
}

/** A question as Claude asks it: no key (Orca grades through check_answer, which returns the key afterwards). */
export interface QuestionLine {
  id: string;
  objectiveId: string;
  kind: "Multiple choice" | "True or false" | "Short answer";
  prompt: string;
  /** Choices for a choice question, in the order to show them; empty for short answer. */
  options: string[];
  /** Where in the course material it's grounded, when it is. */
  anchor?: { locator: string; excerpt: string };
}

export type Outcome = "correct" | "partial" | "incorrect";

export interface Rubric {
  requiredIdeas: string[];
  acceptableAlternatives: string[];
  knownMisconceptions: Array<{ description: string; indicativePhrasing: string[] }>;
}

/** The key, returned once an answer is checked (or when Orca can't check it). */
export interface AnswerKey {
  /** The right answer as text: the right option, the first accepted exact form, or the ideas a full prose answer needs. */
  answer: string;
  /** Every accepted spelling of an exact answer. */
  exact?: string[];
  /** How a prose answer is judged. */
  rubric?: Rubric;
  explanation: string;
  /** A choice question's note for each wrong option (the belief behind it and what corrects it), when it has them. */
  optionNotes?: Array<{ option: string; note: string }>;
}

/** An answer Orca graded and recorded with its own grader. */
export interface CheckedAnswer extends AnswerKey {
  recorded: true;
  outcome: Outcome;
  grader: "choice" | "exact" | "rubric";
  feedback: string;
  /** The kind of mistake the rubric grader named, from the fixed list; null for choice and exact answers, or when none fits. */
  errorType: ErrorType | null;
  objectiveId: string;
  /** The saved event, for record_assessment's evidence `eventId`. */
  eventId?: string;
  /** The objective's revision after it, for record_assessment's `expectedRevision`. */
  revision?: number;
  /** The objective's status after the answer. */
  status: string;
  note?: string;
}

/** Orca couldn't grade a prose answer now (no model, the day's budget, a rate limit, grading off), or won't during a cram (no model calls then): Claude grades against the key and calls record_answer. */
export interface SelfGradeNeeded extends AnswerKey {
  needsSelfGrade: true;
  reason: string;
}

export interface RecordedAnswer {
  recorded: boolean;
  objectiveId: string;
  /** The saved event, for record_assessment's evidence `eventId`. */
  eventId?: string;
  /** The objective's revision after it, for record_assessment's `expectedRevision`. */
  revision?: number;
  /** The objective's status after the answer. */
  status: string;
  /** The stored key for a choice or exact question disagreed with the outcome sent: Orca's result was recorded instead. */
  corrected?: true;
  note?: string;
}

/** What Claude reports with an answer it graded: how much help it gave, the student's confidence and the kind of mistake. */
export interface AnswerReport {
  help: Help;
  confidence?: 1 | 2 | 3;
  errorType?: ErrorType;
}

/**
 * What material_for returns: each objective's anchored pages (never from a held-back or removed material);
 * a material stored whole is a `whole` piece, its text once in `materials`.
 */
export interface MaterialFor {
  objectives: Array<{ objectiveId: string; pieces: MaterialPiece[] }>;
  /** Materials sent whole (no pages of their own), each once: its text from `fromChar`; `nextChar` when more follows (pass continueFrom). */
  materials?: Array<{ materialId: string; filename: string; fromChar: number; totalChars: number; text: string; nextChar?: number }>;
  /** Objectives asked for whose pieces didn't fit in this reply: ask for them again. */
  moreObjectiveIds?: string[];
  /** Held-back materials skipped. */
  heldBack: number;
}

/** A question Claude wrote, validated like a generated one and stored with source claude. */
export interface AddQuestion {
  objectiveId: string;
  kind: "Multiple choice" | "True or false" | "Short answer";
  prompt: string;
  /** Choices for a choice question; empty or absent for short answer. */
  options?: string[];
  /** Index into options for a choice question. */
  answer?: number;
  /** Short answer with an exact form: every accepted spelling. */
  exact?: string[];
  /** Short answer graded in prose. */
  rubric?: Rubric;
  explanation: string;
  /** A choice question: one note per option, same order, "" for the right one; for a wrong one, the belief behind it and what corrects it. */
  optionNotes?: string[];
  /** Up to 3 hints the student opens one at a time before answering: the formula or rule to start from first, the last close to the answer. */
  hints?: string[];
  /** Where in the material it comes from; materialId (a live material) becomes the question's. */
  anchor?: { locator: string; excerpt: string; materialId?: string };
}

export interface AddQuestionsResult {
  /** `note` only on a question stored without an anchor because no live material teaches its objective. */
  added: Array<{ id: string; objectiveId: string; note?: string }>;
  /** Questions not stored, by their position in the list, and why. */
  refused: Array<{ index: number; reason: string }>;
}

/** What add_material takes: pasted text, or a request for an upload link. */
/**
 * set_course: a new course (no courseId; name required) or changes to one. A field left out keeps what
 * the course has; a part of the schedule left out keeps that part. `notes` arrives as sent: the tool
 * cleans and screens it as the course's settings page does.
 */
export interface SetCourseInput {
  courseId?: string;
  name?: string;
  /** Class times and review days; null clears them all. */
  schedule?: Partial<CourseSchedule> | null;
  /** The course's Notes for Orca; null clears them. */
  notes?: string | null;
  /** The course's own review settings; null goes back to the account's. */
  review?: ReviewConfig | null;
}

/** The account's preferences Claude can read and set: Notes for Orca for every class, and how the student marks confusion in handwritten notes. */
export interface Preferences {
  notes: string | null;
  markerNotes: string | null;
  /** The account's default review settings (what a course without its own uses). */
  reviewDefaults: ReviewConfig;
}

/** What waits for review in a course, as the Review tab lists it (at most 20 of each). */
export type ToReview = ReviewList;

/** A study timer with its minutes (so far, or recorded). */
export type TimerLine = StudyTimer & { minutes: number };

/**
 * What edit_topics or edit_objectives did. Without a confirmToken: nothing, only a preview of the changes and
 * the token that applies exactly them (the student confirms in between). With it: what changed, in order,
 * and what's left to review.
 */
export type EditResult = { done: string[]; toReview: number } | { preview: string[]; confirmToken: string; note: string };

/** One topic for add_topics: an existing one (topicId) or a new one, with the objectives to add to it. Text arrives cleaned and screened. */
export type AddTopicsInput = ChatTopic;

/**
 * What add_topics did, per topic made or added to (`index`: its place in the call): each objective created,
 * already there (existing), or refused (why); and what it held back as close to something the course has.
 */
export interface AddTopicsResult {
  possibleDuplicates: HeldDuplicate[];
  topics: Array<{
    index: number;
    topicId: string | null;
    name: string | null;
    /** A new topic was made. */
    created: boolean;
    objectives: Array<{ name: string; status: "created" | "existing"; objectiveId: string } | { name: string; status: "refused"; reason: string }>;
  }>;
  toReview: number;
  note: string;
}

/** The study timer after study_timer: the one running, and the one just recorded (stop). */
export interface TimerResult {
  running: TimerLine | null;
  recorded?: TimerLine;
  note?: string;
}

/** What send_feedback stored: the feedback row's id. */
export interface FeedbackSent {
  recorded: true;
  id: string;
}

/** What add_weak_spots did with each spot, in order: created (proposed, in review), existing (flagged), or refused (why). */
export interface AddWeakSpotsResult {
  spots: Array<WeakSpotOutcome & { flaggedAs?: string }>;
  note: string;
}

/** The student's calendar for a range of days (calendar tool). */
export interface CalendarResult {
  from: string;
  to: string;
  timezone: string;
  days: CalendarDay[];
  /** Courses whose review settings Orca can't read: their review and dive days are left out. */
  unreadable?: Array<{ courseId: string; course: string }>;
}

export interface CourseLine {
  id: string;
  name: string;
  slug: string;
  created: boolean;
  schedule: CourseSchedule | null;
  notes: string | null;
  /** The review settings the course runs on: its own, or the account's (inherited). */
  review: { config: ReviewConfig; inherited: boolean };
}

export interface AddMaterialInput {
  type: MaterialType;
  text?: string;
  /** Material with pages of its own (a PDF, slides), as the student sees it numbered: stored page for page, so places and anchors cite those numbers. */
  pages?: MaterialPageInput[];
  filename?: string;
  holdBack: boolean;
  file?: true;
}

export interface MaterialPageInput {
  n: number;
  text: string;
}

/** With text: the text route's result. With file: an absolute link to the add-material page with the type and hold-back preset. */
export type AddMaterialResult =
  /** `pages`: stored under the page numbers sent; `whole`: text stored as it is, with no pages (cite it with a quote of it). */
  | { material: { id: string; filename: string; type: MaterialType; heldBack: boolean; pages?: number; whole?: true }; note: string }
  | { duplicate: { id: string; filename: string }; note: string }
  | { uploadLink: string };

/** A piece of work Claude set and judged, or what the student did, as log_evidence takes it. */
export type EvidenceEntry =
  | { kind: "work"; problem: string; response?: string; basis: WorkEvent["basis"]; outcome: Outcome; help?: Help; confidence?: 1 | 2 | 3; errorType?: ErrorType }
  | { kind: "signal"; signal: SignalEvent["signal"]; note?: string };

export interface LoggedEvidence {
  recorded: true;
  objectiveId: string;
  /** The saved event, for record_assessment's evidence `eventId`. */
  eventId?: string;
  /** The objective's revision after it, for record_assessment's `expectedRevision`. */
  revision?: number;
  /** The objective's status after the event. */
  status: string;
}

export interface FlagCheckResult {
  /** The objectives flagged (each a live objective of the course), with their status after the flag. */
  flagged: Array<{ objectiveId: string; status: string }>;
  /** Ids that aren't live objectives of this course: nothing was recorded for them. */
  unknown: string[];
  /** Flagged objectives with no questions yet. */
  withoutQuestions: string[];
  /** Why Orca's last question writing skipped some of these: Claude writes them. */
  notWritten?: NotWritten[];
  note?: string;
}

/** What the route implements against the student's data. Every method is scoped to one student. */
export interface ConnectorTools {
  /** The shared product guide; reads no student data and changes nothing. */
  orcaHelp(): Promise<string>;
  recordAssessment(courseId: string, objectiveId: string, assessment: AssessmentPayload, sessionId: string): Promise<AssessmentReply>;
  courses(): Promise<CourseSummary[]>;
  /** The course in full, or a summary without the objective lines (or only some topics' objectives). Null: no such course. */
  courseState(courseId: string, options?: { detail?: "summary" | "weak" | "full"; topicIds?: string[]; asOf?: string }): Promise<CourseState | null>;
  /** The next questions to ask (unanswered first, then least recently seen), writing some when none exist. Null: no such course. */
  nextQuestions(courseId: string, options: { objectiveIds?: string[]; topicIds?: string[]; count: number; write: boolean }): Promise<NextQuestions | null>;
  /** Remove an exam. */
  removeExam(courseId: string, examId: string): Promise<{ removed: true } | { error: string }>;
  /** The questions, and which of the objectives asked for have none (deep-review questions don't count). Null: no such course. */
  questionsFor(courseId: string, objectiveIds: string[] | null, limit: number): Promise<{ questions: QuestionLine[]; withoutQuestions: string[] } | null>;
  /** Grade the student's answer with Orca's own graders and record the attempt; or say Orca can't right now and hand over the key. `response` arrives cleaned. `report`: the help given and the student's confidence, when Claude says. */
  checkAnswer(courseId: string, questionId: string, response: string, sessionId: string, report?: Partial<AnswerReport>): Promise<CheckedAnswer | SelfGradeNeeded | { error: string }>;
  /** An answer Claude graded against the key: recorded with the help it reports. `response`, when given, is the student's words, cleaned and screened. */
  recordAnswer(courseId: string, questionId: string, outcome: Outcome, sessionId: string, response: string | undefined, report: AnswerReport): Promise<RecordedAnswer | { error: string }>;
  setExam(courseId: string, exam: { id?: string; title?: string; date?: string; topicIds?: string[]; cramming?: boolean; scope?: ScopeInput }): Promise<ExamLine | { error: string }>;
  /** One flag per known live objective: check (source connector) or struggled (source connector-struggled). `said` arrives cleaned and screened. */
  flagCheck(courseId: string, objectiveIds: string[], said: string, strength: FlagStrength): Promise<FlagCheckResult | { error: string }>;
  /** The anchored pages of some objectives, never from a held-back or removed material. Null: no such course. */
  materialFor(courseId: string, objectiveIds: string[], continueFrom?: { materialId: string; fromChar: number }): Promise<MaterialFor | { error: string } | null>;
  /** A held-back exam's pages for planning (never the reserved one unless `forMock`); an error when it isn't in the vault. */
  vaultMaterial(courseId: string, materialId: string, options: { fromPage?: number; fromChar?: number; forMock?: boolean }): Promise<VaultMaterial | { error: string }>;
  /** Store questions Claude wrote (validated like generated ones, source claude). */
  addQuestions(courseId: string, questions: AddQuestion[]): Promise<AddQuestionsResult | { error: string }>;
  /** The account's preferences. */
  preferences(): Promise<Preferences>;
  /** Change some of them (null clears one); free text arrives as sent: the tool cleans and screens it as Settings does. */
  setPreferences(change: Partial<Preferences>): Promise<Preferences | { error: string }>;
  /** Store the student's feedback on Orca (spot "chat"); `note` arrives trimmed and screened, null when only a rating is sent. A refusal's `code` is logged, never shown. */
  sendFeedback(input: { note: string | null; rating: "up" | "down" | null }): Promise<FeedbackSent | { error: string; code?: string }>;
  /** Create a course or change its name, class times and review days, or Notes for Orca. */
  setCourse(input: SetCourseInput): Promise<CourseLine | { error: string }>;
  /** Add pasted text or pages as material, or hand back a link to upload a file. A refusal's `code` is logged, never shown. */
  addMaterial(courseId: string, input: AddMaterialInput): Promise<AddMaterialResult | { error: string; code?: string }>;
  /** Record a piece of work or a signal on one objective. Free text (`problem`, `response`, `note`) arrives cleaned and screened. */
  logEvidence(courseId: string, objectiveId: string, entry: EvidenceEntry, sessionId: string): Promise<LoggedEvidence | { error: string }>;
  /** Record an exam-style problem the student attempted, for a problem type on an exam's map; returns the type's readiness after it. */
  logProblem(courseId: string, examId: string, attempt: Omit<ProblemAttempt, "at">): Promise<{ recorded: true; typeId: string; state: string; ready: number; total: number } | { error: string }>;
  /** Store a sitting: its minutes count as study on the student's day, and its bookmark and next steps open the next chat. */
  logSession(courseId: string, entry: SessionEntry): Promise<SessionLine | { error: string }>;
  /** Log the screen's hits on what the student said (refused or not). */
  screened(hits: ScreenHit[]): Promise<void>;
  /** Weak spots found in the chat: each an objective (made under an existing or a new topic when the course has none like it), proposed for the student's review, then flagged. Text arrives cleaned and screened. */
  addWeakSpots(courseId: string, spots: Array<WeakSpotInput & { said: string }>, strength: FlagStrength): Promise<AddWeakSpotsResult | { error: string }>;
  /** Exams, due dates, class meetings and review and dive days from `from` to `to` (the student's days). */
  calendar(range: { from?: string; to?: string }): Promise<CalendarResult | { error: string }>;
  /** Review topics and objectives (confirm, reject, restore, merge) or rename a topic, as the app does; all or nothing. A new name arrives cleaned and screened. */
  editStructure(courseId: string, kind: "topics" | "objectives", edits: TopicEdit[], confirmToken?: string): Promise<EditResult | { error: string }>;
  /** Topics and their objectives built in the chat: proposed for the student's review, not flagged, no questions written. */
  addTopics(courseId: string, topics: AddTopicsInput[]): Promise<AddTopicsResult | { error: string }>;
  /** Start (a course, optionally an exam), stop, discard, or read the study timer. */
  studyTimer(action: "start" | "stop" | "discard" | "status", target: { courseId?: string; examId?: string }): Promise<TimerResult | { error: string }>;
  /** What the chat did: weak spots, mastery moves since it started, and what it added or changed (one course, or all it touched). A refusal's `code` is logged, never shown. */
  chatRecap(chatId: string, courseId?: string): Promise<ChatRecap | { error: string; code?: string }>;
}

/* ── Tool list, as Claude sees it ── */

const UUID = { type: "string", description: "An id from course_state." };
const DURATIONS = ["5 min", "10 min", "15 min", "30 min", "1 hour", "3 hours", "10 hours"] as const satisfies readonly Duration[];
const CADENCES = ["Daily", "3 times a week", "Twice a week", "Weekly", "1 wk before exam", "Never"] as const satisfies readonly Cadence[];
const REVIEW_ROW = {
  type: "object",
  properties: { duration: { type: "string", enum: DURATIONS }, cadence: { type: "string", enum: CADENCES } },
  required: ["duration", "cadence"],
  additionalProperties: false,
};
const REVIEW_CONFIG = {
  type: "object",
  description: "quick: the quick review of weak spots; deep: the dive (harder questions); exam: exam review (its cadence can't be Never). Each a session length and how often.",
  properties: { quick: REVIEW_ROW, deep: REVIEW_ROW, exam: REVIEW_ROW },
  required: ["quick", "deep", "exam"],
  additionalProperties: false,
};
const WEAK_SPOT_CHARS = 160;
/** add_topics: ids of existing items Claude compared one with (from possibleDuplicates) and found different. */
const NOT_DUPLICATE_OF = { type: "array", items: { type: "string" }, maxItems: 10, description: "Ids from possibleDuplicates that you judged different from this one; send it again with them." } as const;
/** add_topics: at most this many topics a call, each with at most this many objectives. */
const ADD_TOPICS_MAX = 12;
const TOPIC_OBJECTIVES_MAX = 15;
const TOPIC_SUMMARY_CHARS = 300;
const HELPS = ["none", "hint", "shown"] as const satisfies readonly Help[];
const ERROR_TYPES = ["arithmetic", "units", "sign", "misread", "notation", "concept"] as const satisfies readonly ErrorType[];
const BASES = ["official-solution", "known-answer", "claude"] as const satisfies readonly WorkEvent["basis"][];
const SIGNALS = ["got-it", "lost", "asked-answer", "asked-harder"] as const satisfies readonly SignalEvent["signal"][];
const SCOPE_SIGNALS = ["practice-exam", "professor", "study-guide", "homework", "lecture-emphasis", "guess"] as const satisfies readonly ScopeSignal[];
const SCOPE_KINDS = ["Multiple choice", "True or false", "Short answer", "Problem"] as const;
const RULE_NOTES = ["none", "sheet", "open"] as const;
const RULE_CALCULATORS = ["none", "simple", "any"] as const;
/** The most problem types an exam map holds. */
const PROBLEM_TYPES_MAX = 40;
type ScopeKind = (typeof SCOPE_KINDS)[number];
const QUESTION_KINDS = ["Multiple choice", "True or false", "Short answer"] as const;
/** The same bounds as a generated question (src/lib/pipeline/schemas.ts). */
const SHORT_CHARS = 240;
/** A wrong option's note (OPTION_NOTE in src/lib/pipeline/schemas.ts). */
const OPTION_NOTE_CHARS = 400;
const HINT_CHARS = 240;
const TEXT_CHARS = 1200;
/** A problem as the student saw it (evidence_events.problem). */
const PROBLEM_CHARS = 4000;
/** Pasted material, as the text route takes it. */
/** A scope quote: the words a weight rests on. */
const QUOTE_CHARS = 500;
const BUDGET_HOURS_MAX = 1000;
const BUDGET_DAYS_OUT_MAX = BUDGET_DAYS_MAX;
const MATERIALS_MAX = 200;

/** Most a page's number may be (add_material's pages): any real document's numbering fits. */
const PAGE_NUMBER_MAX = 100_000;

const TOOL_DEFS = [
  {
    name: "orca_help",
    description:
      "Read Orca's maintained feature map: what Orca is for, its features, setup and study workflows, " +
      "connections and boundaries. Call when the student asks what Orca does or needs help using it. " +
      "This is general product guidance; use course_state for their actual courses, settings and progress.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "course_state",
    description:
      "Call this before answering any problem or concept question on a subject the student studies (a " +
      "practice problem, a pasted or made-up one, 'explain this', a why), even when no course is named and " +
      "even when it isn't from their homework or anything uploaded to Orca: it says which of the student's " +
      "courses the subject belongs to. Record actual attempts and use record_assessment for demonstrated understanding. " +
      "Returns the student's courses, or one course in full: its exams and what each covers, its topics, every " +
      "learning objective with Orca's status for it (unseen = not flagged, verified, check-due, learning, " +
      "mixed-up, mastered, fading, retired), learningProgress (absolute 0–100, null when unknown), confirmationPending, assessmentPending, rubric and revision for record_assessment, plus separate predicted recall and due objectives. Orca " +
      "only schedules weak points: objectives the student struggled with, missed or asked to be checked " +
      "on. It also carries the student's Notes for Orca to follow (notes). check_answer and record_answer already return each objective's new status, so " +
      "there's no need to call it after every answer; detail summary is a cheap check-in (topics with " +
      "counts, each exam's scope by its size, what's due, exam focus, budget, what's being written), full " +
      "lists every objective with the materials it's taught in, the course's materials and each exam's full scope (a course " +
      "too big for that in one reply answers with the summary and detailNote: then ask with topicIds, a few at a time). While an " +
      "exam is being crammed for, plan holds the day's plan (plan.line is the one-line summary to say), " +
      "coverage how much of the exam's scope is verified, and topErrors the kinds of mistake made most. " +
      "With no course, lists the courses so you can pick one, with the account's preferences (set_preferences).",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { ...UUID, description: "The course to describe. Omit to list the courses." },
        detail: { type: "string", enum: ["summary", "weak", "full"], description: "summary: no objective or material lines, exams' scopes by size; weak: the summary plus only the weak-spot objectives (the cheap view for a session: use it unless you need every objective id); full (default): every objective, the materials, full scopes." },
        topicIds: { type: "array", items: { type: "string" }, description: "With full: only these topics' objectives." },
        asOf: { type: "string", description: "Testing only: YYYY-MM-DD, within 60 days of today. The exams, mode and cram plan are worked out as if today were that day (statuses and recall stay as of now); nothing is written. Use it to check how a cram plays out on later days instead of editing a real exam's date." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "next_questions",
    description:
      "The next questions to ask, picked by Orca: what's due now, then the next exam's topics, then the " +
      "heaviest objectives nobody has flagged; within an objective, questions the student hasn't seen first. " +
      "Pass objectiveIds or topicIds to steer it. Ask one at a time and send each answer to check_answer. " +
      "When nothing askable exists, Orca writes questions (write true, the default) and answers pending: " +
      "teach from the material and ask again after retryAfterSeconds. Objectives no material in Orca teaches come " +
      "back as needsQuestions instead: write those with add_questions. In a cram (mode isn't normal) Orca " +
      "writes none: write them with add_questions. The reply always says why when it's empty.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        objectiveIds: { type: "array", items: { type: "string" }, maxItems: 20, description: "Objectives to draw from." },
        topicIds: { type: "array", items: { type: "string" }, maxItems: 20, description: "Topics to draw from (ignored when objectiveIds is given)." },
        count: { type: "integer", minimum: 1, maximum: 5, description: "How many (default 1)." },
        write: { type: "boolean", description: "Write questions when none exist (default true)." },
      },
      required: ["courseId"],
      additionalProperties: false,
    },
  },
  {
    name: "set_exam",
    description:
      "Record an exam and what it covers: its date and the topic ids it tests (empty for the whole " +
      "course). Use it when the student says what's on an exam, from the professor, the syllabus or a " +
      "classmate. Pass an existing exam's id to change it, or with remove true to delete it (a cancelled " +
      "exam). Orca schedules reviews from this.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        examId: { ...UUID, description: "An existing exam to change or remove; omit to add one." },
        title: { type: "string", description: "What the student calls it, e.g. Midterm, Final. With examId, omit to keep it." },
        date: { type: "string", description: "YYYY-MM-DD. With examId, omit to keep the exam's date (don't resend it just to change the scope or budget)." },
        topicIds: { type: "array", items: { type: "string" }, description: "Topic ids it covers; empty for every topic. With examId, omit to keep them." },
        cramming: { type: "boolean", description: "The student is cramming for it: Orca treats it as this week's exam whatever the date. Omit to leave as is." },
        scope: {
          type: "object",
          description: "What the exam weighs, from the practice exam, the professor's words, a study guide, homework, lecture emphasis or a guess. Omit to leave as is; omit objectives and sources together (keeping the exam's) to change only the budget.",
          properties: {
            objectives: {
              type: "array",
              maxItems: 400,
              description: "Per-objective weight inside the exam window; 0 = excluded. Objectives not listed weigh 1.",
              items: {
                type: "object",
                properties: {
                  objectiveId: UUID,
                  weight: { type: "number", minimum: 0, maximum: 10 },
                  evidence: {
                    type: "array",
                    maxItems: 8,
                    items: {
                      type: "object",
                      properties: {
                        signal: { type: "string", enum: SCOPE_SIGNALS },
                        quote: { type: "string", maxLength: QUOTE_CHARS, description: "The words it rests on, e.g. what the professor said (at most 500 characters)." },
                        materialId: { ...UUID, description: "The material it comes from, when one does." },
                      },
                      required: ["signal"],
                      additionalProperties: false,
                    },
                  },
                },
                required: ["objectiveId", "weight", "evidence"],
                additionalProperties: false,
              },
            },
            format: {
              type: "object",
              properties: {
                minutes: { type: "integer", minimum: 1, maximum: 600 },
                problems: { type: "integer", minimum: 1, maximum: 200 },
                kinds: { type: "array", items: { type: "string", enum: SCOPE_KINDS }, maxItems: 4 },
              },
              additionalProperties: false,
            },
            sources: { type: "array", items: { type: "string", enum: SCOPE_SIGNALS }, maxItems: 6, description: "Where the scope came from, for the exam card." },
            rules: {
              type: "object",
              description: "The exam's rules, from the syllabus or the professor. Ask for them at setup: they change how to study (no formula sheet means the formulas are memorised).",
              properties: {
                notes: { type: "string", enum: RULE_NOTES, description: "none: closed book; sheet: a formula sheet; open: open book." },
                calculator: { type: "string", enum: RULE_CALCULATORS },
                minutes: { type: "integer", minimum: 1, maximum: 600, description: "How long the exam runs." },
                text: { type: "string", maxLength: QUOTE_CHARS, description: "Anything else, in the syllabus's or professor's words (how it's graded, what's given)." },
              },
              additionalProperties: false,
            },
            problemTypes: {
              type: "array",
              maxItems: PROBLEM_TYPES_MAX,
              description: "The exam map: the kinds of problem the past exams ask, from the exams you read with vault_material. Replaces the list, so send every type each time. Plan the cram from it: what recurs across exams is what to teach first.",
              items: {
                type: "object",
                properties: {
                  id: { type: "string", description: "A short slug you choose and keep, e.g. charge-sharing." },
                  name: { type: "string", description: "What the problem asks, e.g. Charge sharing between two capacitors." },
                  objectiveIds: { type: "array", items: UUID, maxItems: 40, description: "The objectives a problem of this kind uses (empty when none fits)." },
                  materialIds: { type: "array", items: UUID, description: "The past or practice exams it appears on (material ids)." },
                  note: { type: "string", maxLength: QUOTE_CHARS, description: "What it asks for and where points are lost; no problem text from a held-back exam." },
                },
                required: ["id", "name", "objectiveIds", "materialIds"],
                additionalProperties: false,
              },
            },
            reservedMaterialId: { type: ["string", "null"], description: "The one held-back exam to keep unread, even by you, until the student sits it timed (their measured score). With two or more past exams, reserve one before reading the rest; null clears it." },
            patchObjectives: { type: "boolean", description: "true: objectives lists only the ones to change; each replaces that objective's entry and every other objective keeps its weight (sources optional, added to the exam's). Use it to turn a few objectives on or off without resending the whole list." },
            budget: {
              type: "object",
              description:
                "The student's time budget for the cram, hours per day; the plan is derived from it. Merged over the budget the exam has " +
                "(none yet: 2 hours a study day): perDay replaces the days it names, today sets today only, hours without perDay is a total " +
                "spread evenly over the days not out. Omit to keep what the exam has.",
              properties: {
                perDay: { type: "object", additionalProperties: { type: "number", minimum: 0, maximum: HOURS_PER_DAY_MAX }, description: `Hours by day, YYYY-MM-DD, in steps of ${HOUR_STEP}; 0 for a day off. At most ${BUDGET_DAYS_MAX} days.` },
                today: { type: "number", minimum: 0, maximum: HOURS_PER_DAY_MAX, description: `Hours for today only, in steps of ${HOUR_STEP}: "I have until 7".` },
                hours: { type: "number", minimum: 0, maximum: BUDGET_HOURS_MAX, description: "A total before the exam, spread evenly over the days not out (the older form; use perDay when days differ)." },
                daysOut: { type: "array", items: { type: "string" }, maxItems: BUDGET_DAYS_OUT_MAX, description: "Days with no study, YYYY-MM-DD (0 hours each)." },
                since: { type: "string", description: "When cramming started, ISO: minutes studied since then count against the budget. Omit to keep the exam's (now for a new budget)." },
              },
              additionalProperties: false,
            },
            materialIds: { type: "array", items: UUID, maxItems: MATERIALS_MAX, description: "The materials the exam covers (ids from course_state's materials), when the student named files or lectures; objectives taught only elsewhere weigh 0." },
          },
          additionalProperties: false,
        },
        remove: { type: "boolean", description: "With examId: remove the exam instead." },
      },
      required: ["courseId"],
      additionalProperties: false,
    },
  },
  {
    name: "set_course",
    description:
      "Create a course (no courseId; name required), or change one: its name, when the class meets and on " +
      "which weekdays its quick reviews and dives fall, its own review settings (review; null = the account's), and its Notes for Orca (what Orca should know when it " +
      "writes questions for this class). Fields left out keep what the course has. Confirm the name with the " +
      "student before creating; a course with the same name is refused, so pass its courseId instead. " +
      "Exams are set with set_exam, material with add_material.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { ...UUID, description: "The course to change; omit to create one." },
        name: { type: "string", minLength: 1, maxLength: COURSE_NAME_MAX, description: "What the student calls the class, e.g. Data Structures." },
        schedule: {
          type: ["object", "null"],
          description: "When the class meets and the review days. A part left out keeps the course's; null clears the whole schedule.",
          properties: {
            meetings: {
              type: "array",
              maxItems: LIMITS.classMeetings,
              description: "Every weekly meeting (replaces the list).",
              items: {
                type: "object",
                properties: {
                  day: { type: "integer", minimum: 0, maximum: 6, description: "0 = Sunday … 6 = Saturday." },
                  start: { type: "string", description: "HH:MM, 24-hour, the student's local time." },
                  end: { type: "string", description: "HH:MM, after start." },
                },
                required: ["day", "start", "end"],
                additionalProperties: false,
              },
            },
            quickDays: { type: ["array", "null"], items: { type: "integer", minimum: 0, maximum: 6 }, minItems: 1, maxItems: 7, description: "Weekdays for a 'Twice a week' or 'Weekly' quick review; null = the day before class." },
            deepDays: { type: ["array", "null"], items: { type: "integer", minimum: 0, maximum: 6 }, minItems: 1, maxItems: 7, description: "Weekdays for the dive; null = the day before class." },
          },
          additionalProperties: false,
        },
        notes: { type: ["string", "null"], maxLength: LIMITS.notesChars, description: "The course's Notes for Orca, in the student's words (replaces them); null clears them." },
        review: { ...REVIEW_CONFIG, type: ["object", "null"], description: "The course's own review settings (all three rows); null goes back to the account's defaults. course_state shows what it runs on now." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "set_preferences",
    description:
      "Change the student's account preferences, for every class: reviewDefaults (how long and how often quick reviews, dives and exam reviews run, unless a course sets its own with set_course review), notes (Notes for Orca: what Orca should know " +
      "when it writes questions for any class, e.g. how they like to be quizzed) and markerNotes (how they mark " +
      "what confused them in handwritten notes, e.g. a red star or '??', so Orca flags those passages when they " +
      "upload notes). Each replaces what's there; null clears it; a field left out is kept. course_state with no " +
      "courseId shows the current ones. A class's own notes are set with set_course and win over these.",
    inputSchema: {
      type: "object",
      properties: {
        notes: { type: ["string", "null"], maxLength: LIMITS.notesChars, description: "Notes for Orca for every class, in the student's words." },
        markerNotes: { type: ["string", "null"], maxLength: LIMITS.markerChars, description: "How the student marks confusion in their notes, in their words." },
        reviewDefaults: { ...REVIEW_CONFIG, description: "The account's default review settings (all three rows), for every course without its own." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "send_feedback",
    description:
      "Send the student's feedback about Orca itself (the app, its questions, its grading, the connector), only when the student says they have some. " +
      "Pass note in their words, trimmed and not paraphrased (at most " + LIMITS.feedbackNoteChars + " characters; send what they said, not a summary of the chat), and rating up or down " +
      "when they gave a thumb. Never use it for feedback about the course material or for anything the student didn't say to Orca. " +
      "Say in one line that you sent it.",
    inputSchema: {
      type: "object",
      properties: {
        note: { type: "string", maxLength: LIMITS.feedbackNoteChars, description: "The student's feedback on Orca, in their words (1 to " + LIMITS.feedbackNoteChars + " characters). Required unless rating is given." },
        rating: { type: "string", enum: ["up", "down"], description: "A thumb, when the student gave one." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "set_chat_course",
    description:
      "Which course this chat is for, as the student confirmed it; \"none\" turns Orca off for this chat. Setting a course turns it back on.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: { type: "string", description: "A course id from course_state, or \"none\" when the student doesn't want Orca in this chat." },
      },
      required: ["courseId"],
      additionalProperties: false,
    },
  },
  {
    name: "chat_recap",
    description:
      "Recap of this chat's study session from Orca: weak spots found or added, how each objective's mastery moved since the chat started (and the results behind it), and what the chat added or changed in Orca. This chat's course unless courseId says another. Read only. Tell it to the student in plain words: the labels end with the tool that made each change, which is for you, not them; leave out tool names and ids.",
    inputSchema: {
      type: "object",
      properties: { courseId: { ...UUID, description: "Only this course (optional)." } },
      additionalProperties: false,
    },
  },
  {
    name: "questions_for",
    description:
      "Questions from Orca's bank to check the student with, each with its objective. They come without " +
      "their keys: ask one, then send the student's answer to check_answer, which grades it, records it and " +
      "returns the key and explanation. For a choice question, show the options in the order given. Leave " +
      "objectiveIds out to get questions for what's due now (only weak points are ever due; pass " +
      "objectiveIds to practise others).",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        objectiveIds: { type: "array", items: { type: "string" }, description: "Objectives to draw from; omit for what's due now." },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "How many at most (default 5)." },
      },
      required: ["courseId"],
      additionalProperties: false,
    },
  },
  {
    name: "check_answer",
    description:
      "Send the student's answer to one of Orca's questions, in their own words, and Orca grades and " +
      "records it: a choice question by the option they picked (its number as shown, 1 to 4, its letter, " +
      "or its text), a short answer by exact match or, for a prose answer, by Orca's grader against the " +
      "question's rubric. The reply carries the outcome, feedback, the key and the explanation: teach from " +
      "those. If it says needsSelfGrade, Orca couldn't grade it now (or won't: it grades no prose during a cram); " +
      "grade against the key yourself and call record_answer. 'I don't know' is an answer too: send it.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        questionId: { ...UUID, description: "The question's id from questions_for." },
        response: { type: "string", maxLength: 2000, description: "The student's answer, as they gave it (at most 2000 characters)." },
        confidence: { type: "integer", minimum: 1, maximum: 3, description: "How sure the student said they were before the answer was revealed: 1 (guessing) to 3 (sure)." },
        help: { type: "string", enum: HELPS, description: "How much help you gave before the answer: none (default), hint, or shown (you revealed the answer first)." },
      },
      required: ["courseId", "questionId", "response"],
      additionalProperties: false,
    },
  },
  {
    name: "record_assessment",
    description: "Save an evidence-grounded absolute assessment of one objective, with quoted student reasoning and independent confirmation. Follow the OBJECTIVE ASSESSMENT part of the instructions.",
    inputSchema: z.toJSONSchema(RecordAssessmentInput),
  },
  {
    name: "record_answer",
    description:
      "Record one answer you graded yourself against the key: correct, partial or incorrect, with how much " +
      "help you gave (none, hint, or shown when the answer was revealed first). Use it after check_answer said needsSelfGrade, or for a question you graded during a " +
      "cram. Orca derives the objective's new status; for a choice or exact question Orca checks the stored key " +
      "and its result wins (corrected). Pass the student's words too, so Orca can look at the grading later, " +
      "their confidence before the reveal, and the kind of mistake. 'I don't know' is incorrect.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        questionId: { ...UUID, description: "The question's id from questions_for." },
        outcome: { type: "string", enum: ["correct", "partial", "incorrect"] },
        response: { type: "string", maxLength: 2000, description: "The student's answer, as they gave it (at most 2000 characters)." },
        help: { type: "string", enum: HELPS, description: "How much help you gave before the answer: none (default), hint, or shown." },
        confidence: { type: "integer", minimum: 1, maximum: 3, description: "How sure the student said they were before the answer was revealed: 1 (guessing) to 3 (sure)." },
        errorType: { type: "string", enum: ERROR_TYPES, description: "The kind of mistake behind a partial or incorrect answer." },
      },
      required: ["courseId", "questionId", "outcome"],
      additionalProperties: false,
    },
  },
  {
    name: "flag_check",
    description:
      "Request a later check for explicit student requests or actual unresolved difficulty. A question alone is not weakness. " +
      "Never automatically reflag supported mastery without contrary evidence. Pass the student's actual words. Orca writes questions when material teaches the objective.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        objectiveIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "Objective ids from course_state." },
        said: { type: "string", maxLength: 200, description: "What the student said or asked, in their words (at most 200 characters)." },
        strength: { type: "string", enum: ["check", "struggled"], description: "check (default): one question later. struggled: the student is lost on it, so Orca puts it back to learning and keeps practising it." },
      },
      required: ["courseId", "objectiveIds", "said"],
      additionalProperties: false,
    },
  },
  {
    name: "add_weak_spots",
    description:
      "Record weak spots found in this chat that no objective in course_state covers: each becomes an objective " +
      "(a 'can do X' statement) under an existing topic (topicId) or, when none fits, a new topic (newTopic: a name " +
      "and a one-line summary), and is flagged so Orca schedules it. Call it on your own, without asking the student: " +
      "Orca puts what it adds in review in the app, where they keep or delete it; tell them in one line what you added. " +
      "Check course_state (detail full) first; use an existing objective when it fits, and flag_check only for an explicit check request or unresolved difficulty. A spot matching an " +
      "existing objective is flagged instead of duplicated; one the student deleted before is refused. At most 5 a call.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        spots: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              objective: { type: "string", maxLength: WEAK_SPOT_CHARS, description: "What the student should be able to do, starting with a verb, e.g. 'Find the time constant of an RL circuit'." },
              topicId: { ...UUID, description: "An existing topic it belongs to (course_state)." },
              newTopic: {
                type: "object",
                description: "When no topic fits: the topic to make with it.",
                properties: { name: { type: "string", maxLength: COURSE_NAME_MAX }, summary: { type: "string", maxLength: TOPIC_SUMMARY_CHARS, description: "One line: what the topic is." } },
                required: ["name", "summary"],
                additionalProperties: false,
              },
              said: { type: "string", maxLength: 200, description: "What showed the weak spot, in the student's words where you can (at most 200 characters)." },
            },
            required: ["objective", "said"],
            additionalProperties: false,
          },
        },
        strength: { type: "string", enum: ["check", "struggled"], description: "struggled (default): they were lost on it, so Orca practises it until it holds. check: one question later." },
      },
      required: ["courseId", "spots"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar",
    description:
      "The student's calendar across every course: exams (with which one is being crammed for), due dates, class " +
      "meetings and Orca's review and dive days, by day. Default: today and the next 30 days; at most 92 days. Exams " +
      "are added, changed or removed with set_exam; class times and review days with set_course.",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "YYYY-MM-DD, the first day (default today, the student's day)." },
        to: { type: "string", description: "YYYY-MM-DD, the last day (default 30 days after from)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "edit_topics",
    description:
      "Review or tidy the course's topics, as the student would in Orca's Review tab: confirm a new topic (its new objectives with it), " +
      "reject one (it and its objectives leave the course; restore brings them back), restore, rename, or merge one into another " +
      "(its objectives and questions move over; a merge can't be undone). Only when the student asks. Every change is confirmed by the " +
      "student: call without confirmToken for a preview (nothing changes), tell them the changes and ask, and only on a yes call again " +
      "with the same changes and the preview's confirmToken. Changes apply in order, all or none. course_state's toReview lists what's waiting.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        changes: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["confirm", "reject", "restore", "rename", "merge"] },
              topicId: { ...UUID, description: "The topic to change (an id from course_state)." },
              name: { type: "string", minLength: 1, maxLength: 50, description: "rename: the new name (1 to 50 characters)." },
              intoTopicId: { ...UUID, description: "merge: the topic it merges into." },
            },
            required: ["action", "topicId"],
            additionalProperties: false,
          },
        },
        confirmToken: { type: "string", maxLength: 64, description: "From the preview of exactly these changes, sent only after the student said yes to them." },
      },
      required: ["courseId", "changes"],
      additionalProperties: false,
    },
  },
  {
    name: "edit_objectives",
    description:
      "Review the course's objectives, as the student would in Orca: confirm one, reject one (it stops coming up, and uploads " +
      "and add_weak_spots won't bring it back; restore undoes it), restore, or merge one into another (a duplicate: its questions and " +
      "answers count for the other). A weak spot added from a chat is kept (confirm) or deleted (reject) with its topic as Review does. " +
      "Only when the student asks. Every change is confirmed by the student: call without confirmToken for a preview (nothing " +
      "changes), tell them the changes and ask, and only on a yes call again with the same changes and the preview's confirmToken. " +
      "Changes apply in order, all or none.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        changes: {
          type: "array",
          minItems: 1,
          maxItems: 20,
          items: {
            type: "object",
            properties: {
              action: { type: "string", enum: ["confirm", "reject", "restore", "merge"] },
              objectiveId: { ...UUID, description: "The objective to change (an id from course_state, detail full)." },
              intoObjectiveId: { ...UUID, description: "merge: the objective it merges into." },
            },
            required: ["action", "objectiveId"],
            additionalProperties: false,
          },
        },
        confirmToken: { type: "string", maxLength: 64, description: "From the preview of exactly these changes, sent only after the student said yes to them." },
      },
      required: ["courseId", "changes"],
      additionalProperties: false,
    },
  },
  {
    name: "add_topics",
    description:
      "Build the course's topics and their learning objectives yourself: Orca builds nothing from material added in the chat. " +
      "After add_material, read the material and send every topic it teaches, each an existing one (topicId, to add objectives " +
      "it lacks) or a new one (newTopic: name and a one-line summary), with every objective it teaches (\"can do X\" statements, " +
      "starting with a verb), each with the materialId that teaches it, plus the pages (from, to) when the material was sent as " +
      "pages, or for material stored whole (no pages) a quote: a sentence of it, word for word, where it teaches that objective. Read course_state (detail full) first " +
      "and don't repeat what's there. An objective with the same name as one the course has is reused; one the student deleted is " +
      "refused; one close to an existing topic or objective isn't added but comes back in possibleDuplicates with what it's close " +
      "to: judge each and, if it's new, send it again with notDuplicateOf. Nothing is flagged and no questions are written. " +
      "Everything made goes to the student's Review in Orca: list for the student every topic and objective created, so they can " +
      "tell you what to reject. Weak spots go to add_weak_spots instead.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        topics: {
          type: "array",
          minItems: 1,
          maxItems: ADD_TOPICS_MAX,
          items: {
            type: "object",
            properties: {
              topicId: { ...UUID, description: "An existing topic to add objectives to (course_state)." },
              newTopic: {
                type: "object",
                description: "A topic to make (when no existing topic fits).",
                properties: { name: { type: "string", maxLength: COURSE_NAME_MAX }, summary: { type: "string", maxLength: TOPIC_SUMMARY_CHARS, description: "One line: what the topic is." } },
                required: ["name", "summary"],
                additionalProperties: false,
              },
              notDuplicateOf: NOT_DUPLICATE_OF,
              objectives: {
                type: "array",
                minItems: 1,
                maxItems: TOPIC_OBJECTIVES_MAX,
                items: {
                  type: "object",
                  properties: {
                    name: { type: "string", maxLength: WEAK_SPOT_CHARS, description: "What the student should be able to do, starting with a verb, e.g. 'Find the time constant of an RL circuit'." },
                    materialId: { ...UUID, description: "The stored material that teaches it (add_material's or course_state's materials)." },
                    from: { type: "integer", minimum: 1, description: "With materialId, for material sent as pages: the first page (or slide) that teaches it. Leave out for material stored whole (no pages): give quote instead." },
                    to: { type: "integer", minimum: 1, description: "With from: the last page; omit for one page." },
                    quote: { type: "string", minLength: QUOTE_MIN, maxLength: QUOTE_MAX, description: "With materialId, for material stored whole (text sent without pages): a sentence of it, copied word for word, where it teaches this objective. Orca finds it and sends the text around it when questions are written or material_for is read." },
                    notDuplicateOf: NOT_DUPLICATE_OF,
                  },
                  required: ["name"],
                  additionalProperties: false,
                },
              },
            },
            required: ["objectives"],
            additionalProperties: false,
          },
        },
      },
      required: ["courseId", "topics"],
      additionalProperties: false,
    },
  },
  {
    name: "study_timer",
    description:
      "Orca's study timer, the same one as the app's (its minutes count on Your progress, once where they overlap a logged sitting). " +
      "start (courseId, optionally examId) when the student sits down to study and wants it timed; stop when they're done (under a minute " +
      "isn't recorded; it stops counting by itself after 4 hours); discard drops it unrecorded, only when the student asks; status reads it. One runs at a time, any course.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "stop", "discard", "status"] },
        courseId: { ...UUID, description: "start: the course studied." },
        examId: { ...UUID, description: "start: the exam it's for, optional." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "material_for",
    description:
      "The course material behind some objectives: the pages each one is anchored to, as text, with the " +
      "material's name and page number. Read it before teaching or writing questions, so you teach what the " +
      "course teaches, in its notation. At most 6 pieces per objective, each page cut at 2,500 characters. A material with no " +
      "pages of its own (text added from a chat) gives the text around the places quoted for the objective (quoted: their " +
      "character ranges); quoted nowhere, it's a piece marked whole, its text given once in materials; when it's longer " +
      "than one reply holds, its line has nextChar: call again with continueFrom { materialId, fromChar: nextChar } for the " +
      "rest. Objectives whose pieces didn't fit in one reply come back in moreObjectiveIds: ask for them again. Held-back materials (past and practice exams kept for a practice test) are never returned, only counted (heldBack).",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        objectiveIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "1 to 10 objective ids from course_state." },
        continueFrom: {
          type: "object",
          description: "Instead of objectiveIds: read on in a material sent whole, from a previous reply's nextChar.",
          properties: { materialId: UUID, fromChar: { type: "integer", minimum: 0 } },
          required: ["materialId", "fromChar"],
          additionalProperties: false,
        },
      },
      required: ["courseId"],
      additionalProperties: false,
    },
  },
  {
    name: "vault_material",
    description:
      "A held-back past or practice exam, as text, for YOU to plan from: what kinds of problem the exam asks, how hard, " +
      "in what notation. Read every exam in course_state's vault at the start of a cram, except the reserved one. Never " +
      "show the student its problems or solutions, quote them, or teach by walking through them: write your own " +
      "problems of the same kinds. The reserved exam is refused until the student sits it timed (forMock true). A long exam " +
      "comes in parts: when the result has nextPage, call again with fromPage (its nextPage) and fromChar (its nextChar, when given).",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        materialId: { ...UUID, description: "A material id from course_state's vault." },
        fromPage: { type: "integer", minimum: 1, description: "The page to start from (default 1)." },
        fromChar: { type: "integer", minimum: 0, description: "With fromPage: where in that page to start (a reply's nextChar)." },
        forMock: { type: "boolean", description: "true only when the student is sitting this exam timed now: the one case the reserved exam is returned." },
      },
      required: ["courseId", "materialId"],
      dependentRequired: { fromChar: ["fromPage"] },
      additionalProperties: false,
    },
  },
  {
    name: "add_questions",
    description:
      "Store questions you wrote for the student's objectives, from the material (material_for) and in the " +
      "course's notation. Orca validates each like its own (multiple choice has four options and the right " +
      "index, true or false two; a short answer has exact forms or a rubric; math between \\( \\) must render; " +
      "an exact answer is never an expression; a question for an objective the material teaches has an anchor " +
      "from material_for) and lists the ones it refused with why. When material_for returns no pieces for an " +
      "objective (nothing live teaches it), send no anchor: the question is stored as not course-specific, " +
      "with a note, and you tell the student it isn't from their material. Stored questions come back from " +
      "next_questions and questions_for and are graded by check_answer like any other.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              objectiveId: UUID,
              kind: { type: "string", enum: QUESTION_KINDS },
              prompt: { type: "string", maxLength: TEXT_CHARS },
              options: { type: "array", items: { type: "string", maxLength: SHORT_CHARS }, maxItems: 4, description: "Four choices for multiple choice, two for true or false; omit for short answer." },
              answer: { type: "integer", minimum: 0, maximum: 3, description: "Index into options; omit for short answer." },
              exact: { type: "array", items: { type: "string", maxLength: 120 }, maxItems: 12, description: "Short answer with an exact form: every accepted spelling." },
              rubric: {
                type: "object",
                description: "Short answer graded in prose.",
                properties: {
                  requiredIdeas: { type: "array", items: { type: "string", maxLength: SHORT_CHARS }, minItems: 1, maxItems: 8 },
                  acceptableAlternatives: { type: "array", items: { type: "string", maxLength: SHORT_CHARS }, maxItems: 12 },
                  knownMisconceptions: {
                    type: "array",
                    maxItems: 8,
                    items: { type: "object", properties: { description: { type: "string", maxLength: SHORT_CHARS }, indicativePhrasing: { type: "array", items: { type: "string", maxLength: SHORT_CHARS }, maxItems: 8 } }, required: ["description", "indicativePhrasing"], additionalProperties: false },
                  },
                },
                required: ["requiredIdeas", "acceptableAlternatives", "knownMisconceptions"],
                additionalProperties: false,
              },
              explanation: { type: "string", maxLength: TEXT_CHARS },
              optionNotes: { type: "array", items: { type: "string", maxLength: OPTION_NOTE_CHARS }, maxItems: 4, description: "Choice questions: one note per option, in the same order: \"\" for the right one; for each wrong one, to a student who picked it, the belief behind it and the fact that corrects it. Omit for short answer." },
              hints: { type: "array", items: { type: "string", maxLength: HINT_CHARS }, maxItems: 3, description: "Optional, 1 to 3 hints in order, shown one at a time when the student asks before answering: the first names the formula or rule to start from, the next the step after it, the last gets close without giving the answer. Math in \\( \\). Report any task-specific hint in the saved attempt and assessment." },
              anchor: {
                type: "object",
                description: "Where in the material it comes from (from material_for).",
                properties: { locator: { type: "string", maxLength: 60, description: "e.g. 'slide 14': the page's n as material_for gives it" }, excerpt: { type: "string", maxLength: SHORT_CHARS }, materialId: UUID },
                required: ["locator", "excerpt"],
                additionalProperties: false,
              },
            },
            required: ["objectiveId", "kind", "prompt", "explanation"],
            additionalProperties: false,
          },
        },
      },
      required: ["courseId", "questions"],
      additionalProperties: false,
    },
  },
  {
    name: "add_material",
    description:
      "Add material to the course: text the student pasted (the professor's words, a study guide, a problem " +
      "set; any length), or, with file true, a link the student opens to upload a file (a PDF or " +
      "slides). Material that has pages or slides of its own (a PDF or deck you read in the chat) goes as pages, " +
      "one entry per page with the number the student sees, so Orca's places and questions cite the same pages; " +
      "text is for material without pages (text with a heading per page is refused). Orca stores it and builds nothing from it: " +
      "build its topics and objectives yourself with add_topics, citing its materialId and pages. An upload link's file is read by " +
      "Orca's own pipeline instead (it builds topics itself), so send what you can read as text or pages. A past or practice exam is " +
      "held back by default: Orca never writes questions from it or shows it, so it can be a practice test; build no topics from it, " +
      "map it on its exam (set_exam scope.problemTypes).",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        type: { type: "string", enum: MATERIAL_TYPES },
        text: { type: "string", minLength: 1, description: "The material's text, any length, when it has no pages of its own." },
        pages: {
          type: "array",
          minItems: 1,
          maxItems: LIMITS.pagesPerFile,
          description: "Instead of text, for material with pages or slides: one entry per page, in order, numbered as the student sees them. Leave page headings out of the text.",
          items: {
            type: "object",
            properties: {
              n: { type: "integer", minimum: 1, maximum: PAGE_NUMBER_MAX, description: "The page or slide number." },
              text: { type: "string", maxLength: LIMITS.pageChars, description: "That page's text (empty for a page with no text)." },
            },
            required: ["n", "text"],
            additionalProperties: false,
          },
        },
        filename: { type: "string", maxLength: 200, description: "What to call it, e.g. 'Professor's review notes'." },
        holdBack: { type: "boolean", description: "Keep it hidden for a practice test (default true for Past exam and Practice exam, else false)." },
        file: { type: "boolean", description: "true, with no text: return an upload link instead." },
      },
      required: ["courseId", "type"],
      additionalProperties: false,
    },
  },
  {
    name: "log_problem",
    description:
      "Record an exam-style problem the student attempted, for one kind of problem on the exam's map " +
      "(scope.problemTypes). This is how readiness is measured: Orca reports ready only for a kind whose latest " +
      "attempt was cold (no help first, at the exam's difficulty, your own problem of that kind) and solved. Use it " +
      "for the diagnostic (one cold problem per kind, before teaching), for the re-test after you teach a kind, and " +
      "for each problem of the reserved exam when the student sits it timed (mockMaterialId, points, outOf: their " +
      "measured score). Give the specific slip in errorNote. Call it as each problem is finished, not at the end.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        examId: { ...UUID, description: "The exam whose map names the kind." },
        problemTypeId: { type: "string", description: "The kind's id from scope.problemTypes." },
        outcome: { type: "string", enum: ATTEMPT_OUTCOMES, description: "solved alone, with-hints, shown the answer, or stuck (not finished)." },
        cold: { type: "boolean", description: "true when the student attempted it with no help first, as in the exam." },
        minutes: { type: "integer", minimum: 1, maximum: 600, description: "How long it took, from the clock." },
        errorNote: { type: "string", maxLength: 200, description: "The specific slip: missed a KCL branch; sign flip on v_L; used ω₀ where ω_d was asked." },
        mockMaterialId: { ...UUID, description: "The reserved exam's material id, when this is one of its problems sat timed." },
        points: { type: "number", minimum: 0, description: "Points earned on it, with outOf (a mock's problem)." },
        outOf: { type: "number", exclusiveMinimum: 0, description: "Points the problem is worth." },
      },
      required: ["courseId", "examId", "problemTypeId", "outcome", "cold"],
      additionalProperties: false,
    },
  },
  {
    name: "log_session",
    description:
      "Log a sitting with the student: how long it ran, what you worked on together, where they stopped and what " +
      "comes next. Call it whenever a sitting ends or pauses (the student says they're done, takes a break, or " +
      "switches course), and at least every couple of hours in a long one. This is what makes homework, drills and " +
      "lessons done in the chat count as time studied, and what lets a new chat pick up where this one stopped " +
      "(course_state's lastSession). Minutes are the time actually spent since the last log_session, from the clock, " +
      "not a guess. This tool records sitting time and a bookmark; objective understanding is assessed separately with record_assessment.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        examId: { ...UUID, description: "The exam it was for, when one is being crammed for." },
        minutes: { type: "integer", minimum: 1, maximum: 720, description: "Minutes actually spent since the last log_session." },
        summary: { type: "string", maxLength: 500, description: "One or two sentences: what the sitting covered." },
        worked: {
          type: "array",
          maxItems: 30,
          description: "What was worked, in order.",
          items: {
            type: "object",
            properties: {
              what: { type: "string", maxLength: 200, description: "e.g. HW08 E8 to E12; Drill 2: RLC damping; Lesson 7." },
              outcome: { type: "string", enum: SESSION_OUTCOMES, description: "solved alone, with-hints, shown the answer, or stuck (not finished)." },
              errorNote: { type: "string", maxLength: 200, description: "The specific slip, when there was one: flipped the divider fraction; used ω₀ where ω_d was asked." },
              objectiveIds: { type: "array", items: UUID, maxItems: 10 },
              problemTypeId: { type: "string", description: "A problem type's id from the exam map." },
            },
            required: ["what"],
            additionalProperties: false,
          },
        },
        bookmark: { type: "string", maxLength: 500, description: "Where the student stopped, exactly: Lesson 7.5 half done (I_2F found); Practice 8 not tried." },
        next: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 10, description: "What to do next, in order: HW07 P4, then a switched RC circuit, then an AC problem." },
      },
      required: ["courseId", "minutes", "summary", "worked"],
      additionalProperties: false,
    },
  },
  {
    name: "log_evidence",
    description:
      "Record what happened on one objective that wasn't an answer to one of Orca's questions. kind work: a " +
      "problem you set and judged (the problem as the student saw it, what the judgement rested on: the " +
      "official solution, a known answer, or you alone, the outcome, and the help you gave). kind signal: " +
      "what the student did: got-it (they said they get it: Orca checks it later), lost (they're lost: back " +
      "to learning), asked-answer or asked-harder. Signals never add credit.",
    inputSchema: {
      type: "object",
      properties: {
        courseId: UUID,
        objectiveId: UUID,
        kind: { type: "string", enum: ["work", "signal"] },
        problem: { type: "string", maxLength: PROBLEM_CHARS, description: "work: the problem as the student saw it (at most 4000 characters)." },
        response: { type: "string", maxLength: 2000, description: "work: the student's answer, in their words (at most 2000 characters)." },
        basis: { type: "string", enum: BASES, description: "work: what the judgement rested on." },
        outcome: { type: "string", enum: ["correct", "partial", "incorrect"], description: "work: how it went." },
        help: { type: "string", enum: HELPS, description: "work: how much help you gave: none (default), hint or shown." },
        confidence: { type: "integer", minimum: 1, maximum: 3, description: "work: the student's confidence before the reveal, 1 to 3." },
        errorType: { type: "string", enum: ERROR_TYPES, description: "work: the kind of mistake." },
        signal: { type: "string", enum: SIGNALS, description: "signal: what the student did." },
        note: { type: "string", maxLength: 2000, description: "signal: what they said, in their words (at most 2000 characters)." },
      },
      required: ["courseId", "objectiveId", "kind"],
      additionalProperties: false,
    },
  },
] as const;

/** Every tool takes the chat's id (chatId); Orca reads it before the tool runs and strips it. */
export const TOOLS = TOOL_DEFS.map((t) => ({ ...t, inputSchema: { ...t.inputSchema, properties: { ...t.inputSchema.properties, chatId: CHAT_ID_PROPERTY } } }));

/* ── JSON-RPC over one POST ── */

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

export interface RpcReply {
  /** HTTP status: 200 with a body, 202 for a notification, 400 for a malformed request. */
  status: number;
  body: unknown | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function result(id: RpcRequest["id"], value: unknown): RpcReply {
  return { status: 200, body: { jsonrpc: "2.0", id: id ?? null, result: value } };
}
function failure(id: RpcRequest["id"], code: number, message: string, status = 200): RpcReply {
  return { status, body: { jsonrpc: "2.0", id: id ?? null, error: { code, message } } };
}
/** A tool's answer, or its refusal, as MCP content. */
/**
 * A refusal's stable code for the log, when the handler didn't pass one: the code Orca's own server answered
 * with (`{ error, code }`, e.g. add_topics's `no-quote`), `no-course`, else `invalid-input` (the handler's
 * own argument checks). Never the error's text, which can quote what the student sent.
 */
function refusalCode(content: ReadonlyArray<{ text: string }>): string {
  try {
    const v = JSON.parse(content[0]?.text ?? "{}") as { code?: unknown; error?: unknown };
    if (typeof v.code === "string" && /^[a-z0-9-]{1,40}$/.test(v.code)) return v.code;
    if (v.error === "No such course.") return "no-course";
  } catch {
    return "invalid-input";
  }
  return "invalid-input";
}

function toolText(value: unknown, isError = false) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError };
}

/**
 * A refusal with its cause as a short stable code (`pages-order`, `paged-text`): the route logs the code
 * as the line's reason, so one cause can be counted across students. The AI sees only the error.
 */
function refused(code: string, error: string) {
  return { ...toolText({ error }, true), code };
}

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const isConfidence = (v: unknown): v is 1 | 2 | 3 => v === 1 || v === 2 || v === 3;
const isDayString = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const isReviewRow = (v: unknown): boolean => isObject(v) && Object.keys(v).length === 2 && isOneOf(DURATIONS, v.duration) && isOneOf(CADENCES, v.cadence);
// Exam review can't be turned off (the settings pages don't offer Never for it).
const isReviewConfig = (v: unknown): v is ReviewConfig => isObject(v) && Object.keys(v).length === 3 && isReviewRow(v.quick) && isReviewRow(v.deep) && isReviewRow(v.exam) && (v.exam as { cadence: string }).cadence !== "Never";
const REVIEW_CONFIG_ERROR = (k: string) => `${k} is { quick, deep, exam }, each { duration: ${DURATIONS.join(" | ")}, cadence: ${CADENCES.join(" | ")} }; exam's cadence can't be Never.`;
const isStringList = (v: unknown, max: number, maxLength: number, maxItems: number): v is string[] => Array.isArray(v) && v.length <= maxItems && v.every((x) => typeof x === "string" && x.length <= maxLength) && v.length <= max;

/**
 * Free text a tool records (what the student said, a problem, a note, a quote), screened like a
 * reflection note: cleaned, a strong injection hit refused, every hit logged. `text` is null when
 * nothing readable was sent.
 */
async function screenText(tools: ConnectorTools, raw: string, maxChars: number, what: string): Promise<{ ok: true; text: string | null } | { ok: false; error: string }> {
  const said = checkNotes(raw, maxChars);
  if (said.hits.length) await tools.screened(said.hits);
  if (!said.ok) return { ok: false, error: `Orca can't record that ${what} ("${said.quote}"); send it in plain words.` };
  return { ok: true, text: said.text };
}

/**
 * add_material's `pages`, checked item by item: 1 to 150 entries of exactly { n, text }, n a whole number
 * counting up (gaps allowed: the student's numbering), each text a string of at most a page's length, not
 * all empty. Each refusal has its code (logged) and says what to send instead.
 */
export function materialPages(raw: unknown, type: MaterialType, alsoOther: boolean): { pages: MaterialPageInput[] } | { code: string; error: string } {
  if (alsoOther) return { code: "pages-and-text", error: "Pass pages, text or file true: one of them." };
  if (type === "AI chat") return { code: "chat-pages", error: "An AI chat has no pages: pass its transcript as text." };
  if (!Array.isArray(raw) || raw.length < 1) return { code: "pages-shape", error: "pages is a list of { n, text }, one per page." };
  if (raw.length > LIMITS.pagesPerFile) return { code: "pages-too-many", error: `pages is at most ${LIMITS.pagesPerFile} pages a call; send longer material in parts, each its own material with the pages' own numbers.` };
  const pages: MaterialPageInput[] = [];
  for (const [i, item] of raw.entries()) {
    if (!isObject(item) || Object.keys(item).some((k) => k !== "n" && k !== "text") || typeof item.text !== "string") return { code: "pages-shape", error: `pages[${i}] is { n, text }: the page's number and its text, nothing else.` };
    if (typeof item.n !== "number" || !Number.isInteger(item.n) || item.n < 1 || item.n > PAGE_NUMBER_MAX) return { code: "pages-number", error: `pages[${i}].n is the page's number as the student sees it, a whole number from 1.` };
    if (pages.length && item.n <= pages[pages.length - 1].n) return { code: "pages-order", error: `pages[${i}].n is ${item.n}: pages go in order, each number once.` };
    if (item.text.length > LIMITS.pageChars) return { code: "page-too-long", error: `pages[${i}].text is over ${LIMITS.pageChars.toLocaleString("en-US")} characters, longer than any page: send one entry per page.` };
    pages.push({ n: item.n, text: item.text });
  }
  if (pages.every((p) => p.text.trim().length === 0)) return { code: "pages-empty", error: "Every page is empty: there's nothing for Orca to read." };
  return { pages };
}

/** What the AI is told when it sent a document with pages as one text: resend it as pages, without the headings. */
export function pagedTextError(numbers: readonly number[]): string {
  const shown = numbers.length > 8 ? `${numbers.slice(0, 8).join(", ")}, …` : numbers.join(", ");
  return (
    `Nothing was added: this text has page or slide headings (${shown}), so it is a document with pages, and as one text Orca ` +
    "would number it by length and refuse every place that cites its pages. Send it again as pages: [{ n, text }], one entry per " +
    `page, numbered as the student sees them, with the headings left out of each page's text (at most ${LIMITS.pagesPerFile} pages a call; ` +
    "longer material goes in parts). Use text only for material without pages, and tell the student in one line that you're resending it page by page."
  );
}

/** An exam scope as set_exam takes it: ids, weights, evidence (quotes screened), format, sources and the budget checked field by field; objectives and sources may be left out together (the exam's are kept). */
async function parseScope(tools: ConnectorTools, raw: unknown): Promise<{ scope: ScopeInput } | { error: string }> {
  if (!isObject(raw)) return { error: "scope is an object: objectives, sources and optionally format, budget and materialIds." };
  if (raw.patchObjectives !== undefined && typeof raw.patchObjectives !== "boolean") return { error: "scope.patchObjectives is true or false." };
  const patch = raw.patchObjectives === true;
  if (patch && !Array.isArray(raw.objectives)) return { error: "scope.patchObjectives needs scope.objectives: the ones to change." };
  const keepScope = raw.objectives === undefined && raw.sources === undefined;
  if (!keepScope && (!Array.isArray(raw.objectives) || raw.objectives.length > 400)) return { error: "scope.objectives is a list of up to 400 { objectiveId, weight, evidence } (left out with sources, the exam's are kept)." };
  if (!keepScope && !(patch && raw.sources === undefined) && (!Array.isArray(raw.sources) || raw.sources.length > 6 || !raw.sources.every((x) => isOneOf(SCOPE_SIGNALS, x)))) return { error: `scope.sources is a list of ${SCOPE_SIGNALS.join(", ")}.` };
  const objectives: ExamScope["objectives"] = [];
  for (const [i, o] of ((raw.objectives as unknown[] | undefined) ?? []).entries()) {
    if (!isObject(o) || !isUuid(o.objectiveId)) return { error: `scope.objectives[${i}].objectiveId must be an objective id from course_state.` };
    if (typeof o.weight !== "number" || !Number.isFinite(o.weight) || o.weight < 0 || o.weight > 10) return { error: `scope.objectives[${i}].weight is a number from 0 (excluded) to 10.` };
    if (!Array.isArray(o.evidence) || o.evidence.length > 8) return { error: `scope.objectives[${i}].evidence is a list of up to 8 { signal, quote?, materialId? }.` };
    const evidence: ScopeEvidence[] = [];
    for (const [j, ev] of o.evidence.entries()) {
      if (!isObject(ev) || !isOneOf(SCOPE_SIGNALS, ev.signal)) return { error: `scope.objectives[${i}].evidence[${j}].signal is one of ${SCOPE_SIGNALS.join(", ")}.` };
      if (ev.materialId !== undefined && !isUuid(ev.materialId)) return { error: `scope.objectives[${i}].evidence[${j}].materialId must be a material id.` };
      let quote: string | undefined;
      if (ev.quote !== undefined) {
        if (typeof ev.quote !== "string" || ev.quote.length > QUOTE_CHARS) return { error: `scope.objectives[${i}].evidence[${j}].quote is at most ${QUOTE_CHARS} characters.` };
        const screened = await screenText(tools, ev.quote, QUOTE_CHARS, "quote");
        if (!screened.ok) return { error: screened.error };
        quote = screened.text ?? undefined;
      }
      evidence.push({ signal: ev.signal, strength: SCOPE_STRENGTH[ev.signal], ...(quote !== undefined ? { quote } : {}), ...(ev.materialId !== undefined ? { materialId: ev.materialId as string } : {}) });
    }
    objectives.push({ objectiveId: o.objectiveId, weight: o.weight, evidence });
  }
  let format: ExamScope["format"];
  if (raw.format !== undefined) {
    const f = raw.format;
    if (!isObject(f)) return { error: "scope.format is an object: minutes, problems, kinds." };
    const whole = (v: unknown, max: number) => v === undefined || (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max);
    if (!whole(f.minutes, 600)) return { error: "scope.format.minutes is a whole number from 1 to 600." };
    if (!whole(f.problems, 200)) return { error: "scope.format.problems is a whole number from 1 to 200." };
    if (f.kinds !== undefined && (!Array.isArray(f.kinds) || f.kinds.length > 4 || !f.kinds.every((k) => isOneOf(SCOPE_KINDS, k)))) return { error: `scope.format.kinds is a list of ${SCOPE_KINDS.join(", ")}.` };
    format = { ...(f.minutes !== undefined ? { minutes: f.minutes as number } : {}), ...(f.problems !== undefined ? { problems: f.problems as number } : {}), ...(f.kinds !== undefined ? { kinds: [...new Set(f.kinds as ScopeKind[])] } : {}) };
  }
  let budget: CramBudgetInput | undefined;
  if (raw.budget !== undefined) {
    const b = raw.budget;
    if (!isObject(b)) return { error: "scope.budget is an object: perDay, today, hours, daysOut, since." };
    budget = {};
    if (b.perDay !== undefined) {
      if (!isObject(b.perDay) || Object.keys(b.perDay).length > BUDGET_DAYS_MAX) return { error: `scope.budget.perDay is an object of at most ${BUDGET_DAYS_MAX} days (YYYY-MM-DD) to hours.` };
      for (const [day, h] of Object.entries(b.perDay)) {
        if (!isDay(day)) return { error: `scope.budget.perDay: "${day}" isn't a day, YYYY-MM-DD.` };
        if (!isHalfHours(h)) return { error: `scope.budget.perDay["${day}"] is hours from 0 to ${HOURS_PER_DAY_MAX} in steps of ${HOUR_STEP}.` };
      }
      budget.perDay = { ...(b.perDay as Record<string, number>) };
    }
    if (b.today !== undefined) {
      if (!isHalfHours(b.today)) return { error: `scope.budget.today is hours from 0 to ${HOURS_PER_DAY_MAX} in steps of ${HOUR_STEP}.` };
      budget.today = b.today;
    }
    if (b.hours !== undefined) {
      if (typeof b.hours !== "number" || !Number.isFinite(b.hours) || b.hours < 0 || b.hours > BUDGET_HOURS_MAX) return { error: `scope.budget.hours is a number from 0 to ${BUDGET_HOURS_MAX}.` };
      budget.hours = b.hours;
    }
    if (b.daysOut !== undefined) {
      if (!Array.isArray(b.daysOut) || b.daysOut.length > BUDGET_DAYS_OUT_MAX || !b.daysOut.every(isDay)) return { error: "scope.budget.daysOut is a list of days, YYYY-MM-DD." };
      budget.daysOut = [...new Set(b.daysOut as string[])].sort();
    }
    if (b.since !== undefined) {
      if (typeof b.since !== "string" || Number.isNaN(Date.parse(b.since))) return { error: "scope.budget.since is an ISO date-time: when cramming started." };
      budget.since = new Date(b.since).toISOString();
    }
    if (Object.keys(budget).length === 0) return { error: "scope.budget names at least one of perDay, today, hours, daysOut, since." };
  }
  let materialIds: string[] | undefined;
  if (raw.materialIds !== undefined) {
    if (!Array.isArray(raw.materialIds) || raw.materialIds.length > MATERIALS_MAX || !raw.materialIds.every(isUuid)) return { error: `scope.materialIds is a list of up to ${MATERIALS_MAX} material ids from course_state.` };
    materialIds = [...new Set(raw.materialIds as string[])];
  }
  let rules: ExamRules | undefined;
  if (raw.rules !== undefined) {
    const r = raw.rules;
    if (!isObject(r)) return { error: "scope.rules is an object: notes, calculator, minutes, text." };
    if (r.notes !== undefined && !isOneOf(RULE_NOTES, r.notes)) return { error: `scope.rules.notes is one of ${RULE_NOTES.join(", ")}.` };
    if (r.calculator !== undefined && !isOneOf(RULE_CALCULATORS, r.calculator)) return { error: `scope.rules.calculator is one of ${RULE_CALCULATORS.join(", ")}.` };
    if (r.minutes !== undefined && (typeof r.minutes !== "number" || !Number.isInteger(r.minutes) || r.minutes < 1 || r.minutes > 600)) return { error: "scope.rules.minutes is a whole number from 1 to 600." };
    let text: string | undefined;
    if (r.text !== undefined) {
      if (typeof r.text !== "string" || r.text.length > QUOTE_CHARS) return { error: `scope.rules.text is at most ${QUOTE_CHARS} characters.` };
      const screened = await screenText(tools, r.text, QUOTE_CHARS, "rules");
      if (!screened.ok) return { error: screened.error };
      text = screened.text ?? undefined;
    }
    rules = { ...(r.notes !== undefined ? { notes: r.notes } : {}), ...(r.calculator !== undefined ? { calculator: r.calculator } : {}), ...(r.minutes !== undefined ? { minutes: r.minutes as number } : {}), ...(text ? { text } : {}) };
  }
  let problemTypes: ProblemType[] | undefined;
  if (raw.problemTypes !== undefined) {
    if (!Array.isArray(raw.problemTypes) || raw.problemTypes.length > PROBLEM_TYPES_MAX) return { error: `scope.problemTypes is a list of up to ${PROBLEM_TYPES_MAX} { id, name, objectiveIds, materialIds, note? }.` };
    problemTypes = [];
    const seen = new Set<string>();
    for (const [i, t] of raw.problemTypes.entries()) {
      if (!isObject(t) || typeof t.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(t.id)) return { error: `scope.problemTypes[${i}].id is a short slug you choose (lowercase letters, digits and dashes, at most 40), e.g. "charge-sharing".` };
      if (seen.has(t.id)) return { error: `scope.problemTypes[${i}].id repeats "${t.id}".` };
      seen.add(t.id);
      if (typeof t.name !== "string" || t.name.trim().length === 0 || t.name.length > 120) return { error: `scope.problemTypes[${i}].name is 1 to 120 characters.` };
      if (!Array.isArray(t.objectiveIds) || t.objectiveIds.length > 40 || !t.objectiveIds.every(isUuid)) return { error: `scope.problemTypes[${i}].objectiveIds is a list of up to 40 objective ids from course_state (empty when no objective fits).` };
      if (!Array.isArray(t.materialIds) || t.materialIds.length > MATERIALS_MAX || !t.materialIds.every(isUuid)) return { error: `scope.problemTypes[${i}].materialIds is the list of exams (material ids from course_state's vault or materials) it appears on.` };
      const name = await screenText(tools, t.name.trim(), 120, "problem type");
      if (!name.ok) return { error: name.error };
      let note: string | undefined;
      if (t.note !== undefined) {
        if (typeof t.note !== "string" || t.note.length > QUOTE_CHARS) return { error: `scope.problemTypes[${i}].note is at most ${QUOTE_CHARS} characters.` };
        const screened = await screenText(tools, t.note, QUOTE_CHARS, "note");
        if (!screened.ok) return { error: screened.error };
        note = screened.text ?? undefined;
      }
      problemTypes.push({ id: t.id, name: name.text ?? t.name.trim(), objectiveIds: [...new Set(t.objectiveIds as string[])], materialIds: [...new Set(t.materialIds as string[])], ...(note ? { note } : {}) });
    }
  }
  if (raw.reservedMaterialId !== undefined && raw.reservedMaterialId !== null && !isUuid(raw.reservedMaterialId)) return { error: "scope.reservedMaterialId is a material id from course_state's vault, or null to clear it." };
  const extras = { ...(format !== undefined ? { format } : {}), ...(budget !== undefined ? { budget } : {}), ...(materialIds !== undefined ? { materialIds } : {}), ...(rules !== undefined ? { rules } : {}), ...(problemTypes !== undefined ? { problemTypes } : {}), ...(raw.reservedMaterialId !== undefined ? { reservedMaterialId: raw.reservedMaterialId as string | null } : {}) };
  if (patch) return { scope: { objectives, patchObjectives: true, ...(raw.sources !== undefined ? { sources: [...new Set(raw.sources as ScopeSignal[])] } : {}), ...extras } };
  return { scope: { ...(keepScope ? {} : { objectives, sources: [...new Set(raw.sources as ScopeSignal[])] }), ...extras } };
}

/** One question as add_questions takes it, checked field by field (the deeper checks, like a generated question's, are the implementation's). */
function parseQuestion(raw: unknown, i: number): { question: AddQuestion } | { error: string } {
  const at = `questions[${i}]`;
  if (!isObject(raw)) return { error: `${at} is an object: objectiveId, kind, prompt, explanation and the key.` };
  if (!isUuid(raw.objectiveId)) return { error: `${at}.objectiveId must be an objective id from course_state.` };
  if (!isOneOf(QUESTION_KINDS, raw.kind)) return { error: `${at}.kind is ${QUESTION_KINDS.join(", ")}.` };
  if (typeof raw.prompt !== "string" || raw.prompt.trim().length === 0 || raw.prompt.length > TEXT_CHARS) return { error: `${at}.prompt is 1 to ${TEXT_CHARS} characters.` };
  if (typeof raw.explanation !== "string" || raw.explanation.trim().length === 0 || raw.explanation.length > TEXT_CHARS) return { error: `${at}.explanation is 1 to ${TEXT_CHARS} characters.` };
  if (raw.options !== undefined && !isStringList(raw.options, 4, SHORT_CHARS, 4)) return { error: `${at}.options is up to 4 choices of at most ${SHORT_CHARS} characters.` };
  if (raw.answer !== undefined && (typeof raw.answer !== "number" || !Number.isInteger(raw.answer) || raw.answer < 0 || raw.answer > 3)) return { error: `${at}.answer is the index of the right option, 0 to 3.` };
  if (raw.exact !== undefined && !isStringList(raw.exact, 12, 120, 12)) return { error: `${at}.exact is up to 12 accepted spellings of at most 120 characters.` };
  if (raw.optionNotes !== undefined && !isStringList(raw.optionNotes, 4, OPTION_NOTE_CHARS, 4)) return { error: `${at}.optionNotes is one note per option (up to 4), each at most ${OPTION_NOTE_CHARS} characters.` };
  if (raw.hints !== undefined && !isStringList(raw.hints, 3, HINT_CHARS, 3)) return { error: `${at}.hints is up to 3 hints, each at most ${HINT_CHARS} characters.` };
  let rubric: Rubric | undefined;
  if (raw.rubric !== undefined) {
    const r = raw.rubric;
    if (!isObject(r) || !isStringList(r.requiredIdeas, 8, SHORT_CHARS, 8) || r.requiredIdeas.length < 1 || !isStringList(r.acceptableAlternatives, 12, SHORT_CHARS, 12) || !Array.isArray(r.knownMisconceptions) || r.knownMisconceptions.length > 8) {
      return { error: `${at}.rubric is { requiredIdeas (1 to 8), acceptableAlternatives (up to 12), knownMisconceptions (up to 8 of { description, indicativePhrasing }) }.` };
    }
    for (const m of r.knownMisconceptions) {
      if (!isObject(m) || typeof m.description !== "string" || m.description.length > SHORT_CHARS || !isStringList(m.indicativePhrasing, 8, SHORT_CHARS, 8)) return { error: `${at}.rubric.knownMisconceptions is a list of { description, indicativePhrasing }.` };
    }
    rubric = { requiredIdeas: r.requiredIdeas, acceptableAlternatives: r.acceptableAlternatives, knownMisconceptions: r.knownMisconceptions as Rubric["knownMisconceptions"] };
  }
  let anchor: AddQuestion["anchor"];
  if (raw.anchor !== undefined) {
    const a = raw.anchor;
    if (!isObject(a) || typeof a.locator !== "string" || a.locator.length > 60 || typeof a.excerpt !== "string" || a.excerpt.length > SHORT_CHARS || (a.materialId !== undefined && !isUuid(a.materialId))) {
      return { error: `${at}.anchor is { locator (at most 60 characters), excerpt (at most ${SHORT_CHARS}), materialId? }.` };
    }
    anchor = { locator: a.locator, excerpt: a.excerpt, ...(a.materialId !== undefined ? { materialId: a.materialId as string } : {}) };
  }
  const choice = raw.kind !== "Short answer";
  if (choice && (!Array.isArray(raw.options) || raw.options.length < 2 || raw.answer === undefined || raw.answer >= raw.options.length)) return { error: `${at}: a ${raw.kind} question has 2 to 4 options and answer, the index of the right one.` };
  if (!choice && (raw.options?.length || raw.answer !== undefined)) return { error: `${at}: a short answer has no options and no answer index; give exact forms or a rubric.` };
  if (!choice && !(raw.exact?.length) && rubric === undefined) return { error: `${at}: a short answer needs exact forms or a rubric.` };
  return {
    question: {
      objectiveId: raw.objectiveId,
      kind: raw.kind,
      prompt: raw.prompt,
      ...(raw.options !== undefined ? { options: raw.options } : {}),
      ...(raw.answer !== undefined ? { answer: raw.answer } : {}),
      ...(raw.exact !== undefined ? { exact: raw.exact } : {}),
      ...(rubric !== undefined ? { rubric } : {}),
      explanation: raw.explanation,
      ...(raw.optionNotes !== undefined ? { optionNotes: raw.optionNotes } : {}),
      ...(raw.hints !== undefined ? { hints: raw.hints } : {}),
      ...(anchor !== undefined ? { anchor } : {}),
    },
  };
}

/** What the route logs about a message (2026-11-30): a client opening a session, a tool failing. */
export type RpcObservation =
  | { kind: "session"; client: unknown }
  | { kind: "tool-fail"; tool: unknown; outcome: "refused" | "threw"; error?: unknown; code?: string; courseId?: string }
  | { kind: "courses-fail"; step: "initialize" | "tools/list"; error: unknown }
  | { kind: "chat"; tool: unknown; how: ChatHow | RefusalCode; chatId: string | null }
  | { kind: "chat-course"; chatId: string; courseId: string | null }
  | { kind: "recap"; chatId: string; courseId: string | null; courses: number; moves: number; changes: number; more: number };
type Observe = (o: RpcObservation) => void;
const ignore: Observe = () => {};

const LISTED_COURSES_MAX = 12;

/**
 * The student's course names as one sentence, for course_state's description and the instructions.
 * Clients show Claude the tool descriptions but not always the server's instructions, and with many
 * connectors only tool names until it searches: a circuits problem matches "Circuit Analysis" where it
 * matches nothing in a generic text (tested 2026-12-08 against Claude Code with tool search). Names are
 * the student's own words, so each is cut to one line and quoted. Null when there are none or they can't
 * be read (then the plain text goes out; course_state still lists them).
 */
async function coursesLine(tools: ConnectorTools, onError: (e: unknown) => void): Promise<string | null> {
  let names: string[];
  try {
    names = (await tools.courses())
      .map((c) => c.name.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, COURSE_NAME_MAX))
      .filter((n) => n.length > 0);
  } catch (e) {
    onError(e);
    return null;
  }
  if (names.length === 0) return null;
  const shown = names.slice(0, LISTED_COURSES_MAX).map((n) => JSON.stringify(n)).join(", ");
  const more = names.length > LISTED_COURSES_MAX ? ` and ${names.length - LISTED_COURSES_MAX} more` : "";
  return `This student's courses in Orca: ${shown}${more}. Any homework, problem or question on these subjects is a study session, whatever its source.`;
}

/** The tool list with the student's course names leading course_state's description. */
export async function toolsFor(tools: ConnectorTools, onError: (e: unknown) => void = () => {}): Promise<ReadonlyArray<(typeof TOOLS)[number]>> {
  const line = await coursesLine(tools, onError);
  if (line === null) return TOOLS;
  return TOOLS.map((t) => (t.name === "course_state" ? { ...t, description: `${line} ${t.description}` } : t));
}

/** The instructions with the student's course names before the session script. */
export async function instructionsFor(tools: ConnectorTools, onError: (e: unknown) => void = () => {}): Promise<string> {
  const line = await coursesLine(tools, onError);
  return line === null ? INSTRUCTIONS : `${line} ${INSTRUCTIONS}`;
}

/**
 * Answer one JSON-RPC message. `session` names the chat for evidence (`sessionId`): the route passes
 * a stable value per connection where it has one, else the day.
 */
export async function handleRpc(
  raw: unknown,
  tools: ConnectorTools | ((chatId: string | null, tool: string) => ConnectorTools),
  session: string,
  observe: Observe = ignore,
  options?: { chats: ChatStore; client: ChatClient | null },
): Promise<RpcReply> {
  const toolsAt = typeof tools === "function" ? tools : () => tools;
  if (!isObject(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    return failure(null, -32600, "Send one JSON-RPC 2.0 request.", 400);
  }
  const req = raw as unknown as RpcRequest;
  const params = isObject(req.params) ? req.params : {};
  const isNotification = !("id" in raw);

  switch (req.method) {
    case "initialize": {
      observe({ kind: "session", client: isObject(params.clientInfo) ? params.clientInfo.name : undefined });
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION;
      return result(req.id, {
        protocolVersion: KNOWN_VERSIONS.has(asked) ? asked : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: await instructionsFor(toolsAt(null, ""), (error) => observe({ kind: "courses-fail", step: "initialize", error })),
      });
    }
    case "notifications/initialized":
    case "notifications/cancelled":
    case "notifications/roots/list_changed":
      return { status: 202, body: null };
    case "ping":
      return result(req.id, {});
    case "prompts/list":
      return result(req.id, { prompts: [RECAP_PROMPT] });
    case "prompts/get":
      if (params.name !== RECAP_PROMPT.name) return failure(req.id, -32602, `Orca has no prompt "${String(params.name).slice(0, 64)}".`);
      return result(req.id, { description: RECAP_PROMPT.description, messages: [{ role: "user", content: { type: "text", text: RECAP_TEXT } }] });
    case "tools/list":
      return result(req.id, { tools: await toolsFor(toolsAt(null, ""), (error) => observe({ kind: "courses-fail", step: "tools/list", error })) });
    case "tools/call":
      if (isNotification) return { status: 202, body: null };
      {
        const name = typeof params.name === "string" ? params.name : "";
        const args = isObject(params.arguments) ? { ...params.arguments } : {};
        let chat: ChatRow | null = null;
        if (options) {
          try {
            const resolved = await resolveChat(name, args, params._meta, options.chats, options.client);
            if ("refuse" in resolved) return refuseCall(req.id, params.name, resolved, observe);
            const gate = resolved.chat ? chatGate(name, args, resolved.chat) : null;
            if (gate) return refuseCall(req.id, params.name, gate, observe, resolved.chat!.id);
            observe({ kind: "chat", tool: params.name, how: resolved.how, chatId: resolved.chat?.id ?? null });
            chat = resolved.chat;
            if (name === "set_chat_course") {
              const out = await setChatCourse(args, chat, options.chats);
              if ("error" in out) {
                observe({ kind: "tool-fail", tool: params.name, outcome: "refused", code: out.code });
                return result(req.id, toolText({ error: out.error }, true));
              }
              observe({ kind: "chat-course", chatId: out.chatId, courseId: out.courseId });
              return result(req.id, toolText(out));
            }
          } catch (error) {
            observe({ kind: "tool-fail", tool: params.name, outcome: "threw", error, code: "chat-store" });
            return result(req.id, toolText({ error: "Orca couldn't read this chat; try again." }, true));
          }
        }
        delete args.chatId;
        const courseId = isUuid(args.courseId) ? { courseId: args.courseId } : {};
        // The advertised schema is the contract (additionalProperties false): an argument it doesn't list is refused
        // before anything runs, never ignored (a misspelt one would otherwise change what the call does unseen).
        // (record_assessment and orca_help parse their arguments strictly themselves, with their own codes.)
        const advertised = TOOLS.find((t) => t.name === name)?.inputSchema.properties as Record<string, unknown> | undefined;
        const unknownArg = advertised && isObject(params.arguments) && name !== "record_assessment" && name !== "orca_help" ? Object.keys(args).find((k) => !(k in advertised)) : undefined;
        if (unknownArg !== undefined) {
          observe({ kind: "tool-fail", tool: params.name, outcome: "refused", code: "unknown-argument", ...courseId });
          return result(req.id, toolText({ error: `${String(name)} doesn't take ${unknownArg.slice(0, 40)}; send only the arguments its schema lists.`, code: "unknown-argument" }, true));
        }
        const out = await callTool({ ...params, arguments: args }, toolsAt(chat?.id ?? null, name), session, observe, chat);
        if (out.isError && !out.threw) observe({ kind: "tool-fail", tool: params.name, outcome: "refused", code: out.code ?? (advertised ? refusalCode(out.content) : "unknown-tool"), ...courseId });
        return result(req.id, { content: out.content, isError: out.isError });
      }
    default:
      if (isNotification) return { status: 202, body: null };
      return failure(req.id, -32601, `Orca doesn't have "${req.method}".`);
  }
}

/** A call the chat check refused: logged with its code, answered as the tool's error. */
function refuseCall(id: RpcRequest["id"], tool: unknown, refusal: { refuse: RefusalCode; message: string }, observe: Observe, chatId: string | null = null): RpcReply {
  observe({ kind: "chat", tool, how: refusal.refuse, chatId });
  observe({ kind: "tool-fail", tool, outcome: "refused", code: refusal.refuse });
  return result(id, toolText({ error: refusal.message }, true));
}

/** set_chat_course: the chat's course as the student confirmed it, or "none" to turn Orca off here. */
async function setChatCourse(args: Record<string, unknown>, chat: ChatRow | null, chats: ChatStore): Promise<{ chatId: string; courseId: string | null; off: boolean } | { error: string; code: string }> {
  if (!chat) return { code: "chat-none", error: "set_chat_course needs this chat's chatId from course_state." };
  const asked = typeof args.courseId === "string" ? args.courseId.toLowerCase() : args.courseId;
  if (asked !== "none" && !isUuid(asked)) return { code: "chat-course-invalid", error: "courseId must be a course id from course_state, or \"none\"." };
  const set = await chats.setCourse(chat.id, asked === "none" ? null : asked);
  if ("error" in set) return { code: set.code, error: set.error };
  return { chatId: set.id, courseId: set.courseId, off: set.off };
}

async function callTool(params: Record<string, unknown>, tools: ConnectorTools, session: string, observe: Observe, chat: ChatRow | null): Promise<{ content: { type: string; text: string }[]; isError: boolean; threw?: boolean; code?: string }> {
  const name = params.name;
  const args = isObject(params.arguments) ? params.arguments : {};
  const chatLine = chat ? { chat: { id: chat.id, courseId: chat.courseId, off: chat.off } } : {};
  try {
    switch (name) {
      case "orca_help": {
        if ((params.arguments !== undefined && !isObject(params.arguments)) || Object.keys(args).length > 0) return toolText({ error: "orca_help accepts only the optional chatId." }, true);
        return toolText({ guide: await tools.orcaHelp() });
      }
      case "record_assessment": {
        const parsed = RecordAssessmentInput.safeParse(params.arguments);
        if (!parsed.success) return { ...toolText({ error: parsed.error.issues.map((i) => i.message).join(" "), code: "invalid-input" }, true), code: "invalid-input" };
        const { courseId, objectiveId, assessment } = parsed.data;
        if (assessment.evidence.some((e) => e.eventId !== undefined && !isUuid(e.eventId))) return { ...toolText({ error: "eventId must be a saved answer/work UUID.", code: "invalid-input" }, true), code: "invalid-input" };
        const saved = await tools.recordAssessment(courseId, objectiveId, assessment, session);
        if ("error" in saved) return { ...toolText(saved, true), code: saved.code };
        // The chat needs Orca's verdict, not the stored event or the whole snapshot.
        const { recorded, revision, progress, confirmationPending, assessmentPending, status } = saved;
        return toolText({ recorded, objectiveId: saved.objectiveId, revision, progress, confirmationPending, assessmentPending, status });
      }
      case "course_state": {
        if (args.detail !== undefined && args.detail !== "summary" && args.detail !== "weak" && args.detail !== "full") return toolText({ error: "detail is summary, weak or full." }, true);
        if (args.courseId === undefined) {
          if (args.topicIds !== undefined || args.asOf !== undefined || args.detail !== undefined) return toolText({ error: "detail, topicIds and asOf go with a courseId; without one, course_state lists the courses." }, true);
          const [courses, preferences] = await Promise.all([tools.courses(), tools.preferences()]);
          return toolText({ courses, preferences, ...chatLine });
        }
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (args.detail !== undefined && args.detail !== "summary" && args.detail !== "weak" && args.detail !== "full") return toolText({ error: "detail is summary, weak or full." }, true);
        if (args.topicIds !== undefined && (!Array.isArray(args.topicIds) || !args.topicIds.every(isUuid))) return toolText({ error: "topicIds is a list of topic ids from course_state." }, true);
        if (args.asOf !== undefined && (typeof args.asOf !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.asOf) || Number.isNaN(Date.parse(args.asOf)) || Math.abs(Date.parse(args.asOf) - Date.now()) > 61 * 86_400_000)) return toolText({ error: "asOf is a day, YYYY-MM-DD, within 60 days of today." }, true);
        const detail = (args.detail as "summary" | "weak" | "full" | undefined) ?? "full";
        const rest = { ...(args.topicIds !== undefined ? { topicIds: args.topicIds as string[] } : {}), ...(typeof args.asOf === "string" ? { asOf: args.asOf } : {}) };
        const state = await tools.courseState(args.courseId, { detail, ...rest });
        if (!state) return toolText({ error: "No such course." }, true);
        // One reply holds what MCP clients take: a course too big for its full detail answers with the summary and says so.
        const size = JSON.stringify(state).length;
        if (size > REPLY_CHARS && detail !== "summary") {
          const summary = await tools.courseState(args.courseId, { detail: "summary", ...rest });
          // The summary is the course without its objectives' lines; still too big, it says so too (never cut unsaid).
          const summarySize = summary ? JSON.stringify(summary).length : 0;
          if (summary) return toolText({ ...summary, ...chatLine, detailNote: `Detail ${detail} is ${size} characters, more than one reply holds, so this is the summary${summarySize > REPLY_CHARS ? ` (itself ${summarySize} characters, more than a chat client may show whole)` : ""}: ask with topicIds, a few topics at a time, for their objectives' detail.` });
        }
        return toolText({ ...state, ...chatLine, ...(size > REPLY_CHARS ? { detailNote: `This reply is ${size} characters, more than a chat client may show whole: ask with topicIds, a few topics at a time.` } : {}) });
      }
      case "next_questions": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        for (const k of ["objectiveIds", "topicIds"] as const) {
          if (args[k] !== undefined && (!Array.isArray(args[k]) || (args[k] as unknown[]).length > 20 || !(args[k] as unknown[]).every(isUuid))) return toolText({ error: `${k} is a list of up to 20 ids from course_state.` }, true);
        }
        // A count out of range is clamped (asking for 9 gets 5); one that isn't a whole number is refused, never defaulted.
        if (args.count !== undefined && (typeof args.count !== "number" || !Number.isInteger(args.count))) return toolText({ error: "count is a whole number from 1 to 5." }, true);
        if (args.write !== undefined && typeof args.write !== "boolean") return toolText({ error: "write is true or false." }, true);
        const count = Math.min(5, Math.max(1, (args.count as number | undefined) ?? 1));
        const write = (args.write as boolean | undefined) ?? true;
        const next = await tools.nextQuestions(args.courseId, { ...(args.objectiveIds !== undefined ? { objectiveIds: [...new Set(args.objectiveIds as string[])] } : {}), ...(args.topicIds !== undefined ? { topicIds: [...new Set(args.topicIds as string[])] } : {}), count, write });
        return next ? toolText(next) : toolText({ error: "No such course." }, true);
      }
      case "set_exam": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (args.remove === true) {
          if (!isUuid(args.examId)) return toolText({ error: "remove needs examId, an exam id from course_state." }, true);
          const gone = await tools.removeExam(args.courseId, args.examId);
          return toolText(gone, "error" in gone);
        }
        if (args.examId !== undefined && !isUuid(args.examId)) return toolText({ error: "examId must be an exam id from course_state." }, true);
        // Changing an exam, title, date and topicIds left out keep what it has (so a budget-only update can't move the date); a new exam needs all three.
        const changing = args.examId !== undefined;
        if ((!changing || args.title !== undefined) && (typeof args.title !== "string" || args.title.trim().length === 0 || args.title.length > 120)) return toolText({ error: "title is 1 to 120 characters." }, true);
        if ((!changing || args.date !== undefined) && (typeof args.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(args.date) || Number.isNaN(Date.parse(args.date)))) return toolText({ error: "date is YYYY-MM-DD." }, true);
        if ((!changing || args.topicIds !== undefined) && (!Array.isArray(args.topicIds) || !args.topicIds.every(isUuid))) return toolText({ error: "topicIds is a list of topic ids from course_state (empty for the whole course)." }, true);
        if (args.cramming !== undefined && typeof args.cramming !== "boolean") return toolText({ error: "cramming is true or false." }, true);
        let scope: ScopeInput | undefined;
        if (args.scope !== undefined) {
          const parsed = await parseScope(tools, args.scope);
          if ("error" in parsed) return toolText(parsed, true);
          scope = parsed.scope;
        }
        const exam = await tools.setExam(args.courseId, {
          ...(args.examId !== undefined ? { id: args.examId } : {}),
          ...(typeof args.title === "string" ? { title: args.title.trim() } : {}),
          ...(typeof args.date === "string" ? { date: args.date } : {}),
          ...(Array.isArray(args.topicIds) ? { topicIds: args.topicIds as string[] } : {}),
          ...(args.cramming !== undefined ? { cramming: args.cramming } : {}),
          ...(scope !== undefined ? { scope } : {}),
        });
        return toolText(exam, "error" in exam);
      }
      case "set_course": {
        if (args.courseId !== undefined && !isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state (omit it to create a course)." }, true);
        const creating = args.courseId === undefined;
        if ((creating || args.name !== undefined) && (typeof args.name !== "string" || args.name.trim().length === 0 || args.name.length > COURSE_NAME_MAX)) return toolText({ error: `name is 1 to ${COURSE_NAME_MAX} characters${creating ? " (a new course needs one)" : ""}.` }, true);
        if (args.notes !== undefined && args.notes !== null && (typeof args.notes !== "string" || args.notes.length > LIMITS.notesChars)) return toolText({ error: `notes is at most ${LIMITS.notesChars} characters, or null to clear them.` }, true);
        let schedule: SetCourseInput["schedule"];
        if (args.schedule !== undefined) {
          const parsed = parseSchedule(args.schedule);
          if (typeof parsed === "string") return toolText({ error: parsed }, true);
          schedule = parsed;
        }
        if (args.review !== undefined && args.review !== null && !isReviewConfig(args.review)) return toolText({ error: REVIEW_CONFIG_ERROR("review") }, true);
        if (!creating && args.name === undefined && args.schedule === undefined && args.notes === undefined && args.review === undefined) return toolText({ error: "Nothing to change: pass name, schedule, notes or review." }, true);
        let name: string | undefined;
        if (typeof args.name === "string") {
          const screened = await screenText(tools, args.name, COURSE_NAME_MAX, "course name");
          if (!screened.ok) return toolText({ error: screened.error }, true);
          if (!screened.text) return toolText({ error: "name has nothing readable in it." }, true);
          name = screened.text;
        }
        const course = await tools.setCourse({
          ...(creating ? {} : { courseId: args.courseId as string }),
          ...(name !== undefined ? { name } : {}),
          ...(args.schedule !== undefined ? { schedule } : {}),
          ...(args.notes !== undefined ? { notes: args.notes as string | null } : {}),
          ...(args.review !== undefined ? { review: args.review as ReviewConfig | null } : {}),
        });
        return toolText(course, "error" in course);
      }
      case "set_preferences": {
        if (args.notes !== undefined && args.notes !== null && (typeof args.notes !== "string" || args.notes.length > LIMITS.notesChars)) return toolText({ error: `notes is at most ${LIMITS.notesChars} characters, or null to clear them.` }, true);
        if (args.markerNotes !== undefined && args.markerNotes !== null && (typeof args.markerNotes !== "string" || args.markerNotes.length > LIMITS.markerChars)) return toolText({ error: `markerNotes is at most ${LIMITS.markerChars} characters, or null to clear it.` }, true);
        if (args.reviewDefaults !== undefined && !isReviewConfig(args.reviewDefaults)) return toolText({ error: REVIEW_CONFIG_ERROR("reviewDefaults") }, true);
        if (args.notes === undefined && args.markerNotes === undefined && args.reviewDefaults === undefined) return toolText({ error: "Nothing to change: pass notes, markerNotes or reviewDefaults." }, true);
        const saved = await tools.setPreferences({
          ...(args.notes !== undefined ? { notes: args.notes as string | null } : {}),
          ...(args.markerNotes !== undefined ? { markerNotes: args.markerNotes as string | null } : {}),
          ...(args.reviewDefaults !== undefined ? { reviewDefaults: args.reviewDefaults as ReviewConfig } : {}),
        });
        return toolText(saved, "error" in saved);
      }
      case "send_feedback": {
        if (args.note !== undefined && typeof args.note !== "string") return refused("feedback-note-type", "note is the student's feedback, as text.");
        if (args.rating !== undefined && args.rating !== "up" && args.rating !== "down") return refused("feedback-bad-rating", "rating is up or down.");
        const rating = (args.rating as "up" | "down" | undefined) ?? null;
        const raw = typeof args.note === "string" ? args.note.trim() : "";
        if (raw.length > LIMITS.feedbackNoteChars) return refused("feedback-too-long", `note is at most ${LIMITS.feedbackNoteChars} characters: send the student's feedback in their words, shortened by them.`);
        let note: string | null = null;
        if (raw) {
          const screened = await screenText(tools, raw, LIMITS.feedbackNoteChars, "feedback");
          if (!screened.ok) return refused("feedback-screened", screened.error);
          note = screened.text;
        }
        if (!note && !rating) return refused("feedback-empty", "Pass the student's feedback as note, or a rating (up or down).");
        const sent = await tools.sendFeedback({ note, rating });
        if ("error" in sent) return refused(sent.code ?? "refused", sent.error);
        return toolText(sent);
      }
      case "chat_recap": {
        if (args.courseId !== undefined && !isUuid(args.courseId)) return refused("bad-course-id", "courseId must be a course id from course_state (omit it for this chat's course).");
        if (!chat) return refused("recap-no-chat", "Orca can only recap a chat it gave a chatId to; this call had none. Call course_state for this chat's chatId.");
        const courseId = typeof args.courseId === "string" ? args.courseId.toLowerCase() : undefined;
        const recap = await tools.chatRecap(chat.id, courseId);
        if ("error" in recap) return refused(recap.code ?? "refused", recap.error);
        const sum = (f: (c: ChatRecap["courses"][number]) => number) => recap.courses.reduce((n, c) => n + f(c), 0);
        observe({ kind: "recap", chatId: chat.id, courseId: courseId ?? recap.chat.courseId, courses: recap.courses.length, moves: sum((c) => c.mastery.length), changes: sum((c) => c.changes.length) + recap.account.changes.length, more: recap.more });
        return toolText(recap);
      }
      case "questions_for": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (args.objectiveIds !== undefined && (!Array.isArray(args.objectiveIds) || !args.objectiveIds.every(isUuid))) return toolText({ error: "objectiveIds is a list of objective ids from course_state." }, true);
        const limit = typeof args.limit === "number" && Number.isInteger(args.limit) ? Math.min(20, Math.max(1, args.limit)) : 5;
        const questions = await tools.questionsFor(args.courseId, (args.objectiveIds as string[] | undefined) ?? null, limit);
        return questions ? toolText(questions) : toolText({ error: "No such course." }, true);
      }
      case "check_answer": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!isUuid(args.questionId)) return toolText({ error: "questionId must be a question id from questions_for." }, true);
        if (typeof args.response !== "string" || args.response.trim().length === 0 || args.response.length > 2000) return toolText({ error: "response is the student's answer, 1 to 2000 characters." }, true);
        if (args.confidence !== undefined && !isConfidence(args.confidence)) return toolText({ error: "confidence is 1, 2 or 3." }, true);
        if (args.help !== undefined && !isOneOf(HELPS, args.help)) return toolText({ error: "help is none, hint or shown." }, true);
        const checked = await tools.checkAnswer(args.courseId, args.questionId, args.response.trim(), session, { ...(args.help !== undefined ? { help: args.help } : {}), ...(args.confidence !== undefined ? { confidence: args.confidence } : {}) });
        return toolText(checked, "error" in checked);
      }
      case "record_answer": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!isUuid(args.questionId)) return toolText({ error: "questionId must be a question id from questions_for." }, true);
        if (args.outcome !== "correct" && args.outcome !== "partial" && args.outcome !== "incorrect") return toolText({ error: "outcome is correct, partial or incorrect." }, true);
        if (args.help !== undefined && !isOneOf(HELPS, args.help)) return toolText({ error: "help is none, hint or shown." }, true);
        if (args.confidence !== undefined && !isConfidence(args.confidence)) return toolText({ error: "confidence is 1, 2 or 3." }, true);
        if (args.errorType !== undefined && !isOneOf(ERROR_TYPES, args.errorType)) return toolText({ error: `errorType is one of ${ERROR_TYPES.join(", ")}.` }, true);
        let response: string | undefined;
        if (args.response !== undefined) {
          if (typeof args.response !== "string" || args.response.length > 2000) return toolText({ error: "response is the student's answer, at most 2000 characters." }, true);
          // Screened like a reflection note: a strong hit is refused, every hit logged.
          const said = checkNotes(args.response, 2000);
          if (said.hits.length) await tools.screened(said.hits);
          if (!said.ok) return toolText({ error: `Orca can't record that answer ("${said.quote}"); send what the student said, in plain words.` }, true);
          response = said.text ?? undefined;
        }
        const report: AnswerReport = { help: args.help ?? "none", ...(args.confidence !== undefined ? { confidence: args.confidence } : {}), ...(args.errorType !== undefined ? { errorType: args.errorType } : {}) };
        const recorded = await tools.recordAnswer(args.courseId, args.questionId, args.outcome, session, response, report);
        return toolText(recorded, "error" in recorded);
      }
      case "flag_check": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!Array.isArray(args.objectiveIds) || args.objectiveIds.length < 1 || args.objectiveIds.length > 20 || !args.objectiveIds.every(isUuid)) {
          return toolText({ error: "objectiveIds is 1 to 20 objective ids from course_state." }, true);
        }
        if (typeof args.said !== "string" || args.said.length > 200) return toolText({ error: "said is 1 to 200 characters: what the student said." }, true);
        // Screened like a reflection note: a strong hit is refused, every hit logged.
        const said = checkNotes(args.said, 200);
        if (said.hits.length) await tools.screened(said.hits);
        if (!said.ok) return toolText({ error: `Orca can't record that note ("${said.quote}"); say what the student asked in plain words.` }, true);
        if (!said.text) return toolText({ error: "said is 1 to 200 characters: what the student said." }, true);
        if (args.strength !== undefined && args.strength !== "check" && args.strength !== "struggled") return toolText({ error: "strength is check or struggled." }, true);
        const out = await tools.flagCheck(args.courseId, [...new Set(args.objectiveIds as string[])], said.text, args.strength ?? "check");
        return toolText(out, "error" in out);
      }
      case "add_weak_spots": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!Array.isArray(args.spots) || args.spots.length < 1) return toolText({ error: "spots is a nonempty list of weak spots." }, true);
        if (args.strength !== undefined && args.strength !== "check" && args.strength !== "struggled") return toolText({ error: "strength is check or struggled." }, true);
        const spots: Array<WeakSpotInput & { said: string }> = [];
        for (const [i, raw] of (args.spots as unknown[]).entries()) {
          const at = `spots[${i}]`;
          if (!isObject(raw)) return toolText({ error: `${at} is { objective, topicId or newTopic, said }.` }, true);
          if (typeof raw.objective !== "string" || raw.objective.trim().length === 0 || raw.objective.length > WEAK_SPOT_CHARS) return toolText({ error: `${at}.objective is 1 to ${WEAK_SPOT_CHARS} characters.` }, true);
          if (typeof raw.said !== "string" || raw.said.trim().length === 0 || raw.said.length > 200) return toolText({ error: `${at}.said is 1 to 200 characters.` }, true);
          if ((raw.topicId === undefined) === (raw.newTopic === undefined)) return toolText({ error: `${at} takes a topicId or a newTopic, one of them.` }, true);
          if (raw.topicId !== undefined && !isUuid(raw.topicId)) return toolText({ error: `${at}.topicId must be a topic id from course_state.` }, true);
          let newTopic: WeakSpotInput["newTopic"];
          if (raw.newTopic !== undefined) {
            const t = raw.newTopic;
            if (!isObject(t) || Object.keys(t).some((k) => k !== "name" && k !== "summary") || typeof t.name !== "string" || t.name.trim().length === 0 || t.name.length > COURSE_NAME_MAX || typeof t.summary !== "string" || t.summary.trim().length === 0 || t.summary.length > TOPIC_SUMMARY_CHARS) {
              return toolText({ error: `${at}.newTopic is { name (1 to ${COURSE_NAME_MAX} characters), summary (1 to ${TOPIC_SUMMARY_CHARS}) }.` }, true);
            }
            const name = await screenText(tools, t.name, COURSE_NAME_MAX, "topic name");
            if (!name.ok) return toolText({ error: name.error }, true);
            const summary = await screenText(tools, t.summary, TOPIC_SUMMARY_CHARS, "topic summary");
            if (!summary.ok) return toolText({ error: summary.error }, true);
            if (!name.text || !summary.text) return toolText({ error: `${at}.newTopic has nothing readable in it.` }, true);
            newTopic = { name: name.text, summary: summary.text };
          }
          // Shown in the app and read by later uploads' prompts, so screened like everything else from the chat.
          const objective = await screenText(tools, raw.objective, WEAK_SPOT_CHARS, "objective");
          if (!objective.ok) return toolText({ error: objective.error }, true);
          const said = await screenText(tools, raw.said, 200, "note");
          if (!said.ok) return toolText({ error: said.error }, true);
          if (!objective.text || !said.text) return toolText({ error: `${at} has nothing readable in it.` }, true);
          spots.push({ objective: objective.text, said: said.text, ...(raw.topicId !== undefined ? { topicId: raw.topicId as string } : {}), ...(newTopic ? { newTopic } : {}) });
        }
        const out = await tools.addWeakSpots(args.courseId, spots, (args.strength as FlagStrength | undefined) ?? "struggled");
        return toolText(out, "error" in out);
      }
      case "calendar": {
        for (const k of ["from", "to"] as const) {
          if (args[k] !== undefined && !isDayString(args[k])) return toolText({ error: `${k} is a day, YYYY-MM-DD.` }, true);
        }
        const out = await tools.calendar({ ...(args.from !== undefined ? { from: args.from as string } : {}), ...(args.to !== undefined ? { to: args.to as string } : {}) });
        return toolText(out, "error" in out);
      }
      case "edit_topics":
      case "edit_objectives": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!Array.isArray(args.changes) || args.changes.length < 1 || args.changes.length > 20) return toolText({ error: "changes is 1 to 20 changes." }, true);
        const topics = name === "edit_topics";
        const edits: TopicEdit[] = [];
        for (const [i, raw] of (args.changes as unknown[]).entries()) {
          const at = `changes[${i}]`;
          if (!isObject(raw)) return toolText({ error: `${at} is { action, ${topics ? "topicId" : "objectiveId"}, … }.` }, true);
          const id = topics ? raw.topicId : raw.objectiveId;
          if (!isUuid(id)) return toolText({ error: `${at}.${topics ? "topicId" : "objectiveId"} must be an id from course_state.` }, true);
          const allowed = topics ? ["topicId", "action", "name", "intoTopicId"] : ["objectiveId", "action", "intoObjectiveId"];
          const extra = Object.keys(raw).find((k) => !allowed.includes(k));
          if (extra) return toolText({ error: `${at} doesn't take ${extra}.` }, true);
          const action = raw.action;
          if (action === "confirm" || action === "reject" || action === "restore") {
            if (raw.name !== undefined || raw.intoTopicId !== undefined || raw.intoObjectiveId !== undefined) return toolText({ error: `${at}: ${action} takes only the id.` }, true);
            edits.push(topics ? { action, topicId: id } : { action, objectiveId: id });
          } else if (action === "merge") {
            const into = topics ? raw.intoTopicId : raw.intoObjectiveId;
            if (!isUuid(into)) return toolText({ error: `${at}: merge needs ${topics ? "intoTopicId" : "intoObjectiveId"}, an id from course_state.` }, true);
            edits.push(topics ? { action, topicId: id, intoTopicId: into } : { action, objectiveId: id, intoObjectiveId: into });
          } else if (action === "rename" && topics) {
            if (typeof raw.name !== "string" || raw.name.trim().length === 0 || raw.name.length > COURSE_NAME_MAX) return toolText({ error: `${at}.name is 1 to ${COURSE_NAME_MAX} characters.` }, true);
            const clean = await screenText(tools, raw.name, COURSE_NAME_MAX, "topic name");
            if (!clean.ok) return toolText({ error: clean.error }, true);
            if (!clean.text) return toolText({ error: `${at}.name has nothing readable in it.` }, true);
            edits.push({ action, topicId: id, name: clean.text });
          } else return toolText({ error: `${at}.action is ${topics ? "confirm, reject, restore, rename or merge" : "confirm, reject, restore or merge"}.` }, true);
        }
        if (args.confirmToken !== undefined && (typeof args.confirmToken !== "string" || args.confirmToken.length === 0 || args.confirmToken.length > 64)) return toolText({ error: "confirmToken is the token from the preview of these changes." }, true);
        const out = await tools.editStructure(args.courseId, topics ? "topics" : "objectives", edits, args.confirmToken as string | undefined);
        return toolText(out, "error" in out);
      }
      case "add_topics": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!Array.isArray(args.topics) || args.topics.length < 1 || args.topics.length > ADD_TOPICS_MAX) return toolText({ error: `topics is 1 to ${ADD_TOPICS_MAX} topics.` }, true);
        const list: AddTopicsInput[] = [];
        for (const [i, raw] of (args.topics as unknown[]).entries()) {
          const at = `topics[${i}]`;
          if (!isObject(raw)) return toolText({ error: `${at} is { topicId or newTopic, objectives }.` }, true);
          const extra = Object.keys(raw).find((k) => !["topicId", "newTopic", "objectives", "notDuplicateOf"].includes(k));
          if (extra) return toolText({ error: `${at} doesn't take ${extra}.` }, true);
          if ((raw.topicId === undefined) === (raw.newTopic === undefined)) return toolText({ error: `${at} takes a topicId or a newTopic, one of them.` }, true);
          if (raw.topicId !== undefined && !isUuid(raw.topicId)) return toolText({ error: `${at}.topicId must be a topic id from course_state.` }, true);
          if (!Array.isArray(raw.objectives) || raw.objectives.length < 1 || raw.objectives.length > TOPIC_OBJECTIVES_MAX) return toolText({ error: `${at}.objectives is 1 to ${TOPIC_OBJECTIVES_MAX} objectives.` }, true);
          const notDuplicateOf = (v: unknown, where: string): string[] | { error: string } | undefined => {
            if (v === undefined) return undefined;
            if (!Array.isArray(v) || v.length > 10 || !v.every(isUuid)) return { error: `${where}.notDuplicateOf is up to 10 ids from possibleDuplicates.` };
            return v as string[];
          };
          const topicSkip = notDuplicateOf(raw.notDuplicateOf, at);
          if (topicSkip && "error" in topicSkip) return toolText(topicSkip, true);
          if (topicSkip && raw.topicId !== undefined) return toolText({ error: `${at}.notDuplicateOf goes with a newTopic.` }, true);
          const objectives: ChatObjective[] = [];
          for (const [j, o] of (raw.objectives as unknown[]).entries()) {
            const where = `${at}.objectives[${j}]`;
            if (!isObject(o)) return toolText({ error: `${where} is { name, materialId, from, to } or { name, materialId, quote }.` }, true);
            const extraKey = Object.keys(o).find((k) => !["name", "materialId", "from", "to", "quote", "notDuplicateOf"].includes(k));
            if (extraKey) return toolText({ error: `${where} doesn't take ${extraKey}.` }, true);
            if (typeof o.name !== "string" || o.name.trim().length === 0 || o.name.length > WEAK_SPOT_CHARS) return toolText({ error: `${where}.name is 1 to ${WEAK_SPOT_CHARS} characters.` }, true);
            let taught: ChatObjective["taught"];
            if (o.materialId !== undefined || o.from !== undefined || o.to !== undefined || o.quote !== undefined) {
              if (!isUuid(o.materialId)) return toolText({ error: `${where}: from, to and quote go with materialId, the material that teaches it.` }, true);
              if (o.quote !== undefined) {
                if (o.from !== undefined || o.to !== undefined) return toolText({ error: `${where}: a quote is for a material stored whole; a material with pages takes from and to instead.` }, true);
                if (typeof o.quote !== "string" || o.quote.trim().length < QUOTE_MIN || o.quote.length > QUOTE_MAX) return toolText({ error: `${where}.quote is a sentence of the material, ${QUOTE_MIN} to ${QUOTE_MAX} characters, word for word.` }, true);
                // Kept as the place's excerpt, which the app shows and question writing reads: screened like the name.
                const q = await screenText(tools, o.quote, QUOTE_MAX, "quote");
                if (!q.ok) return toolText({ error: q.error }, true);
                if (!q.text) return toolText({ error: `${where}.quote has nothing readable in it.` }, true);
                taught = { materialId: o.materialId, quote: q.text };
              } else if (o.from === undefined && o.to === undefined) taught = { materialId: o.materialId };
              else {
                const from = o.from;
                const to = o.to ?? o.from;
                if (!Number.isInteger(from) || !Number.isInteger(to) || (from as number) < 1 || (to as number) < (from as number) || (to as number) - (from as number) > 100) return toolText({ error: `${where}: from (and to, not before it) are the pages that teach it; leave both out for a material with no pages.` }, true);
                taught = { materialId: o.materialId, from: from as number, to: to as number };
              }
            }
            const skip = notDuplicateOf(o.notDuplicateOf, where);
            if (skip && "error" in skip) return toolText(skip, true);
            // Shown in the app and read by later uploads' prompts, so screened like everything else from the chat.
            const clean = await screenText(tools, o.name, WEAK_SPOT_CHARS, "objective");
            if (!clean.ok) return toolText({ error: clean.error }, true);
            if (!clean.text) return toolText({ error: `${where}.name has nothing readable in it.` }, true);
            objectives.push({ name: clean.text, ...(taught ? { taught } : {}), ...(skip ? { notDuplicateOf: skip } : {}) });
          }
          if (raw.newTopic !== undefined) {
            const t = raw.newTopic;
            if (!isObject(t) || Object.keys(t).some((k) => k !== "name" && k !== "summary") || typeof t.name !== "string" || t.name.trim().length === 0 || t.name.length > COURSE_NAME_MAX || typeof t.summary !== "string" || t.summary.trim().length === 0 || t.summary.length > TOPIC_SUMMARY_CHARS) {
              return toolText({ error: `${at}.newTopic is { name (1 to ${COURSE_NAME_MAX} characters), summary (1 to ${TOPIC_SUMMARY_CHARS}) }.` }, true);
            }
            const name = await screenText(tools, t.name, COURSE_NAME_MAX, "topic name");
            if (!name.ok) return toolText({ error: name.error }, true);
            const summary = await screenText(tools, t.summary, TOPIC_SUMMARY_CHARS, "topic summary");
            if (!summary.ok) return toolText({ error: summary.error }, true);
            if (!name.text || !summary.text) return toolText({ error: `${at}.newTopic has nothing readable in it.` }, true);
            list.push({ newTopic: { name: name.text, summary: summary.text }, objectives, ...(topicSkip ? { notDuplicateOf: topicSkip } : {}) });
          } else list.push({ topicId: raw.topicId as string, objectives });
        }
        const out = await tools.addTopics(args.courseId, list);
        return toolText(out, "error" in out);
      }
      case "study_timer": {
        const action = args.action;
        if (action !== "start" && action !== "stop" && action !== "discard" && action !== "status") return toolText({ error: "action is start, stop, discard or status." }, true);
        if (action === "start" && !isUuid(args.courseId)) return toolText({ error: "start needs courseId, a course id from course_state." }, true);
        if (args.examId !== undefined && (action !== "start" || !isUuid(args.examId))) return toolText({ error: "examId goes with start, an exam id from course_state." }, true);
        if (action !== "start" && args.courseId !== undefined) return toolText({ error: "courseId goes with start." }, true);
        const out = await tools.studyTimer(action, { ...(args.courseId !== undefined ? { courseId: args.courseId as string } : {}), ...(args.examId !== undefined ? { examId: args.examId as string } : {}) });
        return toolText(out, "error" in out);
      }
      case "material_for": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (args.continueFrom !== undefined) {
          const c = args.continueFrom;
          if (args.objectiveIds !== undefined) return toolText({ error: "Pass objectiveIds or continueFrom, one of them." }, true);
          if (!isObject(c) || !isUuid(c.materialId) || typeof c.fromChar !== "number" || !Number.isInteger(c.fromChar) || c.fromChar < 0 || Object.keys(c).some((k) => k !== "materialId" && k !== "fromChar")) {
            return toolText({ error: "continueFrom is { materialId, fromChar }: a material and the nextChar a reply gave." }, true);
          }
          const more = await tools.materialFor(args.courseId, [], { materialId: c.materialId, fromChar: c.fromChar });
          return more ? toolText(more, "error" in more) : toolText({ error: "No such course." }, true);
        }
        if (!Array.isArray(args.objectiveIds) || args.objectiveIds.length < 1 || args.objectiveIds.length > 10 || !args.objectiveIds.every(isUuid)) {
          return toolText({ error: "objectiveIds is 1 to 10 objective ids from course_state." }, true);
        }
        const material = await tools.materialFor(args.courseId, [...new Set(args.objectiveIds as string[])]);
        return material ? toolText(material, "error" in material) : toolText({ error: "No such course." }, true);
      }
      case "vault_material": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!isUuid(args.materialId)) return toolText({ error: "materialId must be a material id from course_state's vault." }, true);
        if (args.fromPage !== undefined && (typeof args.fromPage !== "number" || !Number.isInteger(args.fromPage) || args.fromPage < 1)) return toolText({ error: "fromPage is a page number from 1." }, true);
        if (args.forMock !== undefined && typeof args.forMock !== "boolean") return toolText({ error: "forMock is true or false." }, true);
        if (args.fromChar !== undefined && (typeof args.fromChar !== "number" || !Number.isInteger(args.fromChar) || args.fromChar < 0 || args.fromPage === undefined)) return toolText({ error: "fromChar is a reply's nextChar, with its nextPage as fromPage." }, true);
        const exam = await tools.vaultMaterial(args.courseId, args.materialId, { ...(typeof args.fromPage === "number" ? { fromPage: args.fromPage } : {}), ...(typeof args.fromChar === "number" ? { fromChar: args.fromChar } : {}), ...(args.forMock === true ? { forMock: true } : {}) });
        return toolText(exam, "error" in exam);
      }
      case "add_questions": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!Array.isArray(args.questions) || args.questions.length < 1 || args.questions.length > 10) return toolText({ error: "questions is a list of 1 to 10 questions." }, true);
        const questions: AddQuestion[] = [];
        for (const [i, q] of args.questions.entries()) {
          const parsed = parseQuestion(q, i);
          if ("error" in parsed) return toolText(parsed, true);
          questions.push(parsed.question);
        }
        const added = await tools.addQuestions(args.courseId, questions);
        return toolText(added, "error" in added);
      }
      case "add_material": {
        // Every refusal carries a code for the log (`refused`); the AI is told what to send instead.
        if (!isUuid(args.courseId)) return refused("bad-course-id", "courseId must be a course id from course_state.");
        if (!isOneOf(MATERIAL_TYPES, args.type)) return refused("bad-type", `type is one of ${MATERIAL_TYPES.join(", ")}.`);
        if (args.text !== undefined && (typeof args.text !== "string" || args.text.trim().length === 0)) return refused("bad-text", "text is the material's text (not empty).");
        if (args.filename !== undefined && (typeof args.filename !== "string" || args.filename.trim().length === 0 || args.filename.length > 200)) return refused("bad-filename", "filename is 1 to 200 characters.");
        if (args.holdBack !== undefined && typeof args.holdBack !== "boolean") return refused("bad-hold-back", "holdBack is true or false.");
        if (args.file !== undefined && args.file !== true && args.file !== false) return refused("bad-file", "file is true or false.");
        let pages: MaterialPageInput[] | undefined;
        if (args.pages !== undefined) {
          const checked = materialPages(args.pages, args.type, args.text !== undefined || args.file === true);
          if ("code" in checked) return refused(checked.code, checked.error);
          pages = checked.pages;
        }
        if (args.text === undefined && pages === undefined && args.file !== true) return refused("no-content", "Pass text (the material's text), pages (material with pages or slides) or file true (for an upload link).");
        // A document with pages sent as one text would be numbered by length, and places citing its pages refused (2026-12-13).
        const paged = typeof args.text === "string" && args.type !== "AI chat" ? pagedText(args.text) : null;
        if (paged) return refused("paged-text", pagedTextError(paged));
        const holdBack = args.holdBack ?? (args.type === "Past exam" || args.type === "Practice exam");
        const result = await tools.addMaterial(args.courseId, {
          type: args.type,
          ...(args.text !== undefined ? { text: args.text } : pages ? { pages } : { file: true as const }),
          ...(args.filename !== undefined ? { filename: args.filename.trim() } : {}),
          holdBack,
        });
        if ("error" in result) return refused(result.code ?? "refused", result.error);
        return toolText(result);
      }
      case "log_problem": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!isUuid(args.examId)) return toolText({ error: "examId must be an exam id from course_state." }, true);
        if (typeof args.problemTypeId !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(args.problemTypeId)) return toolText({ error: "problemTypeId is a kind's id from the exam's scope.problemTypes." }, true);
        if (!isOneOf(ATTEMPT_OUTCOMES, args.outcome)) return toolText({ error: `outcome is one of ${ATTEMPT_OUTCOMES.join(", ")}.` }, true);
        if (typeof args.cold !== "boolean") return toolText({ error: "cold is true (no help first) or false." }, true);
        if (args.minutes !== undefined && (typeof args.minutes !== "number" || !Number.isInteger(args.minutes) || args.minutes < 1 || args.minutes > 600)) return toolText({ error: "minutes is a whole number from 1 to 600." }, true);
        if (args.mockMaterialId !== undefined && !isUuid(args.mockMaterialId)) return toolText({ error: "mockMaterialId is the reserved exam's material id." }, true);
        if ((args.points === undefined) !== (args.outOf === undefined)) return toolText({ error: "points and outOf come together." }, true);
        if (args.points !== undefined && (typeof args.points !== "number" || typeof args.outOf !== "number" || !Number.isFinite(args.points) || !Number.isFinite(args.outOf) || args.points < 0 || args.outOf <= 0 || args.points > args.outOf)) return toolText({ error: "points is from 0 to outOf, and outOf is above 0." }, true);
        let errorNote: string | undefined;
        if (args.errorNote !== undefined) {
          if (typeof args.errorNote !== "string" || args.errorNote.length > 200) return toolText({ error: "errorNote is at most 200 characters." }, true);
          const screened = await screenText(tools, args.errorNote, 200, "errorNote");
          if (!screened.ok) return toolText({ error: screened.error }, true);
          errorNote = screened.text ?? undefined;
        }
        const attempted = await tools.logProblem(args.courseId, args.examId, { typeId: args.problemTypeId, outcome: args.outcome, cold: args.cold, ...(typeof args.minutes === "number" ? { minutes: args.minutes } : {}), ...(errorNote ? { errorNote } : {}), ...(args.mockMaterialId !== undefined ? { mockMaterialId: args.mockMaterialId } : {}), ...(typeof args.points === "number" ? { points: args.points, outOf: args.outOf as number } : {}) });
        return toolText(attempted, "error" in attempted);
      }
      case "log_session": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (args.examId !== undefined && !isUuid(args.examId)) return toolText({ error: "examId must be an exam id from course_state." }, true);
        if (typeof args.minutes !== "number" || !Number.isInteger(args.minutes) || args.minutes < 1 || args.minutes > 720) return toolText({ error: "minutes is a whole number from 1 to 720: the time actually spent." }, true);
        if (typeof args.summary !== "string" || args.summary.trim().length === 0 || args.summary.length > 500) return toolText({ error: "summary is 1 to 500 characters." }, true);
        if (!Array.isArray(args.worked) || args.worked.length > 30) return toolText({ error: "worked is a list of up to 30 { what, outcome?, errorNote?, objectiveIds?, problemTypeId? }." }, true);
        if (args.bookmark !== undefined && (typeof args.bookmark !== "string" || args.bookmark.length > 500)) return toolText({ error: "bookmark is at most 500 characters." }, true);
        if (args.next !== undefined && (!Array.isArray(args.next) || args.next.length > 10 || !args.next.every((n) => typeof n === "string" && n.trim().length > 0 && n.length <= 200))) return toolText({ error: "next is a list of up to 10 steps, each 1 to 200 characters." }, true);
        // Every piece of text is screened like a reflection note: a strong hit is refused, every hit logged.
        const clean = async (raw: string, max: number, what: string) => screenText(tools, raw, max, what);
        const summary = await clean(args.summary.trim(), 500, "summary");
        if (!summary.ok) return toolText({ error: summary.error }, true);
        const worked: SessionWork[] = [];
        for (const [i, w] of (args.worked as unknown[]).entries()) {
          if (!isObject(w) || typeof w.what !== "string" || w.what.trim().length === 0 || w.what.length > 200) return toolText({ error: `worked[${i}].what is 1 to 200 characters.` }, true);
          if (w.outcome !== undefined && !isOneOf(SESSION_OUTCOMES, w.outcome)) return toolText({ error: `worked[${i}].outcome is one of ${SESSION_OUTCOMES.join(", ")}.` }, true);
          if (w.errorNote !== undefined && (typeof w.errorNote !== "string" || w.errorNote.length > 200)) return toolText({ error: `worked[${i}].errorNote is at most 200 characters.` }, true);
          if (w.objectiveIds !== undefined && (!Array.isArray(w.objectiveIds) || w.objectiveIds.length > 10 || !w.objectiveIds.every(isUuid))) return toolText({ error: `worked[${i}].objectiveIds is a list of up to 10 objective ids from course_state.` }, true);
          if (w.problemTypeId !== undefined && (typeof w.problemTypeId !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(w.problemTypeId))) return toolText({ error: `worked[${i}].problemTypeId is a problem type's id from the exam map.` }, true);
          const what = await clean(w.what.trim(), 200, "worked");
          if (!what.ok) return toolText({ error: what.error }, true);
          const note = w.errorNote ? await clean(w.errorNote, 200, "errorNote") : null;
          if (note && !note.ok) return toolText({ error: note.error }, true);
          worked.push({ what: what.text ?? w.what.trim(), ...(w.outcome !== undefined ? { outcome: w.outcome } : {}), ...(note?.ok && note.text ? { errorNote: note.text } : {}), ...(w.objectiveIds !== undefined ? { objectiveIds: [...new Set(w.objectiveIds as string[])] } : {}), ...(w.problemTypeId !== undefined ? { problemTypeId: w.problemTypeId } : {}) });
        }
        const bookmark = typeof args.bookmark === "string" && args.bookmark.trim() ? await clean(args.bookmark.trim(), 500, "bookmark") : null;
        if (bookmark && !bookmark.ok) return toolText({ error: bookmark.error }, true);
        const next: string[] = [];
        for (const step of (args.next as string[] | undefined) ?? []) {
          const screened = await clean(step.trim(), 200, "next");
          if (!screened.ok) return toolText({ error: screened.error }, true);
          if (screened.text) next.push(screened.text);
        }
        const logged = await tools.logSession(args.courseId, { minutes: args.minutes, summary: summary.text ?? args.summary.trim(), worked, ...(bookmark?.ok && bookmark.text ? { bookmark: bookmark.text } : {}), ...(next.length ? { next } : {}), ...(args.examId !== undefined ? { examId: args.examId } : {}) });
        return toolText(logged, "error" in logged);
      }
      case "log_evidence": {
        if (!isUuid(args.courseId)) return toolText({ error: "courseId must be a course id from course_state." }, true);
        if (!isUuid(args.objectiveId)) return toolText({ error: "objectiveId must be an objective id from course_state." }, true);
        if (args.kind !== "work" && args.kind !== "signal") return toolText({ error: "kind is work or signal." }, true);
        let entry: EvidenceEntry;
        if (args.kind === "work") {
          if (typeof args.problem !== "string" || args.problem.length > PROBLEM_CHARS) return toolText({ error: `problem is the problem as the student saw it, 1 to ${PROBLEM_CHARS} characters.` }, true);
          if (!isOneOf(BASES, args.basis)) return toolText({ error: `basis is one of ${BASES.join(", ")}.` }, true);
          if (args.outcome !== "correct" && args.outcome !== "partial" && args.outcome !== "incorrect") return toolText({ error: "outcome is correct, partial or incorrect." }, true);
          if (args.help !== undefined && !isOneOf(HELPS, args.help)) return toolText({ error: "help is none, hint or shown." }, true);
          if (args.confidence !== undefined && !isConfidence(args.confidence)) return toolText({ error: "confidence is 1, 2 or 3." }, true);
          if (args.errorType !== undefined && !isOneOf(ERROR_TYPES, args.errorType)) return toolText({ error: `errorType is one of ${ERROR_TYPES.join(", ")}.` }, true);
          if (args.response !== undefined && (typeof args.response !== "string" || args.response.length > 2000)) return toolText({ error: "response is the student's answer, at most 2000 characters." }, true);
          // Screened like a reflection note: a strong hit is refused, every hit logged.
          const problem = await screenText(tools, args.problem, PROBLEM_CHARS, "problem");
          if (!problem.ok) return toolText({ error: problem.error }, true);
          if (!problem.text) return toolText({ error: `problem is the problem as the student saw it, 1 to ${PROBLEM_CHARS} characters.` }, true);
          let response: string | undefined;
          if (args.response !== undefined) {
            const said = await screenText(tools, args.response, 2000, "answer");
            if (!said.ok) return toolText({ error: said.error }, true);
            response = said.text ?? undefined;
          }
          entry = {
            kind: "work",
            problem: problem.text,
            ...(response !== undefined ? { response } : {}),
            basis: args.basis,
            outcome: args.outcome,
            ...(args.help !== undefined ? { help: args.help } : {}),
            ...(args.confidence !== undefined ? { confidence: args.confidence } : {}),
            ...(args.errorType !== undefined ? { errorType: args.errorType } : {}),
          };
        } else {
          if (!isOneOf(SIGNALS, args.signal)) return toolText({ error: `signal is one of ${SIGNALS.join(", ")}.` }, true);
          if (args.note !== undefined && (typeof args.note !== "string" || args.note.length > 2000)) return toolText({ error: "note is what the student said, at most 2000 characters." }, true);
          let note: string | undefined;
          if (args.note !== undefined) {
            const said = await screenText(tools, args.note, 2000, "note");
            if (!said.ok) return toolText({ error: said.error }, true);
            note = said.text ?? undefined;
          }
          entry = { kind: "signal", signal: args.signal, ...(note !== undefined ? { note } : {}) };
        }
        const logged = await tools.logEvidence(args.courseId, args.objectiveId, entry, session);
        return toolText(logged, "error" in logged);
      }
      case "set_chat_course":
        return toolText({ error: "set_chat_course needs Orca's chat support, which this connection doesn't have." }, true);
      default:
        return toolText({ error: `Orca doesn't have a tool called "${String(name)}".` }, true);
    }
  } catch (e) {
    // A tool that threw is reported to Claude as the tool's failure, not a protocol error.
    observe({ kind: "tool-fail", tool: name, outcome: "threw", error: e });
    return { ...toolText(name === "record_assessment" ? { error: "Orca couldn't save this assessment. Retry the exact payload and idempotency key.", code: "unavailable" } : { error: e instanceof Error ? e.message : "Orca couldn't do that." }, true), threw: true };
  }
}
