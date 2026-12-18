/**
 * The log's event registry (2026-11-30, spec docs/superpowers/specs/2026-11-30-admin-logs-design.md):
 * every event the app stores, the type of its `data`, and which are milestones (stored on success).
 * Pure: loads under plain Node. `data` holds ids, codes, counts and flags only, never text the student
 * wrote. A refused or failed request on a milestone event carries `{ fields?: string[] }` instead of its data;
 * failure events (upload.fail, model.fail, ...) keep theirs.
 */
import type { StepName } from "../pipeline/schemas.ts";

export type Level = "info" | "warn" | "error";
export type Source = "api" | "job" | "connector" | "browser" | "cron" | "server";
export const PROVIDERS = ["canvas", "notion", "google", "connector", "calendar-feed", "openai", "anthropic"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const ID_KEYS = ["materialId", "topicId", "objectiveId", "questionId", "examId", "sessionId", "linkId", "feedbackId", "chatId"] as const;
export type LogIds = Partial<Record<(typeof ID_KEYS)[number], string>>;

type Via = "app" | "canvas" | "connector";
type Feature = "calendar" | "drive" | null;
type Job = "upload" | "top-up" | "deep-review" | "staged-upload";
type Phase = "prepare" | "structure" | "questions" | null;
type ModelStep = StepName | "grade";
export type MaterialVia = "file" | "paste" | "web" | "google" | "drive" | "notion" | "canvas" | "connector";
export type ConnectorClient = "claude" | "chatgpt" | "other";

export interface EventData {
  // Requests whose route has no event of its own, and the routine ones (stored only when refused or failed).
  "api.unnamed": Record<string, never>;
  "evidence.record": Record<string, never>;
  "runs.check": Record<string, never>;
  "topup.start": { trigger: "session" | "flag" };
  "dive.cancel": Record<string, never>;
  "reflect.record": Record<string, never>;
  "heartbeat.beat": Record<string, never>;
  "state.read": Record<string, never>;
  "feedback.read": Record<string, never>;
  "feedback.record": Record<string, never>;
  "metrics.read": Record<string, never>;
  "usage.read": Record<string, never>;
  "study-log.read": Record<string, never>;
  "study-time.read": Record<string, never>;
  "study-timer.record": { action?: "start" | "stop" | "discard" };
  "llm.status": Record<string, never>;
  "llm.models": Record<string, never>;
  "integration.status": Record<string, never>;
  "integration.status-all": Record<string, never>;
  "admin.read": Record<string, never>;
  "connector.call": Record<string, never>;
  "connector.list": Record<string, never>;
  "connector.create": Record<string, never>;
  "connector.rename": Record<string, never>;
  "connector.disconnect": Record<string, never>;
  "server.error": { routeType: "render" | "route" | "action" | "proxy" };
  "log.persist-failed": Record<string, never>;
  // Account
  "auth.sign-up": Record<string, never>;
  "auth.sign-in": Record<string, never>;
  "auth.sign-in-failed": Record<string, never>;
  "auth.password-reset": { step: "requested" | "completed" };
  "account.notes": Record<string, never>;
  "account.marker-notes": Record<string, never>;
  // Courses
  "course.create": { via: Via };
  "course.delete": { jobsStopped: number };
  "course.settings": { changed: string[] };
  // Uploads
  "upload.start": { kind: "pdf" | "pptx" | "docx" | "text" | null; via: MaterialVia; materialType: string; pages: number | null; bytes: number | null; heldBack: boolean; handwritten: boolean; /** "chat": stored without Orca building from it (the connector's add_material). */ build?: "chat"; /** Instruction-like passages the screen found in it (logged as security events, never blocking). */ screened?: number };
  "upload.finish": { protocol: "legacy" | "staged"; pages: number | null; topics: number | null; objectives: number | null; questions: number | null; dropped: number | null; missingPages: number | null; costUsd: number | null };
  "upload.fail": { protocol: "legacy" | "staged"; phase: Phase; step: ModelStep | null; attempt: number | null };
  "upload.pause": { scope: "run" | "course" };
  "upload.resume": { scope: "run" | "course" };
  "upload.stop": { scope: "run" | "course" };
  "upload.retry": { scope: "run" | "course" };
  "material.remove": { archivedObjectives: number | null; archivedTopics: number | null };
  "material.rename": Record<string, never>;
  // Jobs
  "job.step-fail": { job: Job; phase: Phase; step: ModelStep | null; attempt: number | null };
  "topup.finish": { trigger: "session" | "flag" | "connector" | null; objectives: number; questions: number };
  "topup.fail": { trigger: "session" | "flag" | "connector" | null; step: ModelStep | null };
  "dive.start": { scope: "course" | "topic" | null; questionsAsked: number };
  "dive.finish": { questions: number };
  "dive.fail": { step: ModelStep | null };
  "relink.finish": { links: number };
  "relink.fail": Record<string, never>;
  "run.dead": { job: Job; minutesRunning: number | null };
  "cron.runs": { killed: number; resumed: number };
  // Model
  "model.fail": { model: string; step: ModelStep; attempt: number | null };
  "model.budget-refused": { scope: "student" | "service"; step: ModelStep };
  // Study and cram
  "session.finish": { mode: string; correct: number; total: number; seconds: number };
  "grade.answer": Record<string, never>;
  "grade.fail": { model: string };
  "grade.lockout": { flaggedAnswers: number };
  /** An app prose answer was saved but the grader's objective assessment wasn't (reason says why). */
  "grade.assessment-dropped": Record<string, never>;
  "cram.enter": { via: "app" | "connector"; days: number | null; hoursTotal: number | null; materials: number | null };
  "cram.stop": { via: "app" | "connector"; daysIn: number | null };
  "exam.set": { via: "app" | "connector"; cramming: boolean; removed: boolean };
  // Integrations (the provider column says which)
  "integration.connect": { feature: Feature };
  "integration.connect-failed": { feature: Feature };
  "integration.disconnect": { feature: Feature };
  "integration.token-replaced": Record<string, never>;
  "integration.auth-lost": { feature: Feature };
  "integration.import": { items: number; remaining: number; canvasCourseId?: string; exams?: number; entries?: number };
  "integration.list": Record<string, never>;
  "integration.connect-start": { feature: Feature };
  "integration.session": { client: ConnectorClient };
  "connector.tool-fail": { tool: string; outcome: "refused" | "threw" };
  "connector.tools-list": { step: "initialize" | "tools/list" };
  // A chat started, mapped from ChatGPT's conversation id, or its course set or Orca turned off in it (2026-12-13).
  "connector.chat": { how: "started" | "external" | "course" | "off"; client: ConnectorClient };
  // A call sent chatId "none": counted per tool, so a client that never keeps the chat id shows.
  "connector.chat-none": { tool: string };
  // chat_recap answered: how many courses, mastery moves and change labels it held, and entries cut (`more`).
  "connector.recap": { courses: number; moves: number; changes: number; more: number };
  // A chat's last_call_at couldn't be moved on; the call went ahead (reason "touch").
  "connector.chat-touch": Record<string, never>;
  "connector.review-unreadable": Record<string, never>;
  "connector.edit-structure": { kind: "topics" | "objectives"; actions: string; index?: number; phase?: "preview" | "apply" };
  "connector.add-questions": { sent: number; added?: number; refused?: number };
  "connector.add-topics": { topics?: number; created?: number; existing?: number; refused?: number; held?: number; anchored?: number; quoted?: number };
  "connector.feedback": { rating: "up" | "down" | null; chars: number };
  // A structure save found the course changed since it was read (40001) and planned again; reason "structure-changed".
  "connector.structure-retry": { tool: "add_topics" | "add_weak_spots" | "edit_topics" | "edit_objectives"; attempt: number };
  "connector.weak-spots": { created: number; newTopics?: number; existing?: number; refused?: number; flagErrors?: number; today?: number };
  "calendar-feed.fetch": Record<string, never>;
  "calendar-feed.fail": Record<string, never>;
  // Admin
  "admin.denied": { signedIn: boolean };
  // Browser
  "client.report": Record<string, never>;
  "client.crash": { digest?: string };
  "client.save-fail": { operation: string; status: number | null; failedRequestId: string | null };
  "client.load-fail": { what: string; status: number | null };
}
export type EventName = keyof EventData;

/** Events stored on success (status below 400, or no status and level info). */
export const MILESTONES: ReadonlySet<EventName> = new Set<EventName>([
  "auth.sign-up", "auth.sign-in", "auth.password-reset",
  "course.create", "course.delete", "course.settings",
  "upload.start", "upload.finish", "upload.pause", "upload.resume", "upload.stop", "upload.retry", "material.remove", "material.rename",
  "topup.finish", "dive.start", "dive.finish", "relink.finish", "cron.runs",
  "session.finish", "cram.enter", "cram.stop", "exam.set",
  "integration.connect", "integration.disconnect", "integration.token-replaced", "integration.import", "integration.session",
  "connector.weak-spots", "connector.add-topics", "connector.add-questions", "connector.edit-structure", "connector.feedback", "connector.chat", "connector.recap",
]);

/** The connector's real tool names; anything else a caller names is logged as "unknown". */
export const CONNECTOR_TOOLS = ["add_material", "add_questions", "add_topics", "add_weak_spots", "calendar", "chat_recap", "check_answer", "course_state", "edit_objectives", "edit_topics", "flag_check", "log_evidence", "log_problem", "log_session", "material_for", "next_questions", "orca_help", "questions_for", "record_answer", "record_assessment", "send_feedback", "set_chat_course", "set_course", "set_exam", "set_preferences", "study_timer", "vault_material"] as const;

/** The MCP client's self-reported name, mapped to a code (it is caller-supplied, so never stored as given). */
export function connectorClient(name: unknown): ConnectorClient {
  const s = typeof name === "string" ? name.toLowerCase() : "";
  if (s.includes("claude")) return "claude";
  if (s.includes("chatgpt") || s.includes("openai")) return "chatgpt";
  return "other";
}
