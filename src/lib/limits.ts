/**
 * Limits (Phase 4 plan, decision 10). Each is checked on the server before any work that costs
 * something; the browser may check them too, but only to say so sooner. The budgets and rate limits
 * live here so there is one place to read what Orca allows; the code that enforces them is in
 * `src/lib/jobs/budget.ts` (decisions), `src/lib/server/usage.ts` (metering and the daily sums),
 * `src/lib/server/rate-limit.ts` (the counters) and `src/lib/llm-server.ts` (bounded calls).
 */
export const LIMITS = {
  /** Largest file a student can upload (the `materials` bucket enforces the same). */
  uploadBytes: 50 * 1024 * 1024,
  /** Most pages (or slides) read from one file. */
  pagesPerFile: 150,
  /**
   * Longest page of material sent page by page (the connector's add_material pages): pasted text is cut
   * into pages this size (`CHAT_PAGE_CHARS`), so material either way is bounded alike; a printed page
   * holds about 3,000 to 5,000 characters.
   */
  pageChars: 12_000,
  /** Longest the server spends reading one file (the process route may run 60 s). */
  readMs: 40_000,
  /** A read that started longer ago than this died (its function was stopped): another request may take it over. */
  staleReadingMs: 5 * 60_000,
  /** Longest reflection note and prose answer sent to the model. */
  noteChars: 2000,
  answerChars: 2000,
  /** Longest Notes for Orca, per account and per course (the columns' check says the same). */
  notesChars: 1000,
  /** Longest description of how the student marks confusion in their notes (profiles.marker_notes; the column's check says the same). */
  markerChars: 300,
  /** Weekly class meetings a course's schedule may list. */
  classMeetings: 14,

  /** User actions have no count quota. Only background polling and telemetry are throttled. */
  rate: {
    reflect: null,
    grade: null,
    topUp: null,
    relink: null,
    canvasImport: null,
    text: null,
    web: null,
    canvasConnect: null,
    canvasFiles: null,
    connector: null,
    timer: null,
    feedback: null,
    calendarFeed: null,
    google: null,
    notionConnect: null,
    notionPages: null,
    notionImport: null,
    googleConnect: null,
    googleEvents: null,
    googleToken: null,
    heartbeat: { max: 6, windowSeconds: 300 },
    runsCheck: { max: 20, windowSeconds: 300 },
    clientError: { max: 60, windowSeconds: 3600 },
    clientMilestone: { max: 300, windowSeconds: 3600 },
  },

  /** The longest feedback note, from the app's prompts or the chat (send_feedback). */
  feedbackNoteChars: 1000,

  /** A feedback prompt stops asking at a spot after this many dismissals (2026-11-25). */
  feedbackDismissals: 2,

  /** One model call: the longest it may take, and how often a transient failure is retried. */
  modelTimeoutMs: 10 * 60_000,
  modelRetries: 2,
} as const;

export type RateAction = keyof typeof LIMITS.rate;

/**
 * The service-wide ceiling for one UTC day, USD (`ORCA_DAILY_BUDGET_USD`). Past it every new model
 * call waits until tomorrow, for everyone: the backstop against many new accounts (decision 10).
 * Unset means no ceiling, which is only right for local development; production sets it.
 */
export function globalDailyBudgetUsd(): number | null {
  const raw = process.env.ORCA_DAILY_BUDGET_USD;
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`ORCA_DAILY_BUDGET_USD must be a non-negative number of dollars (it is "${raw}")`);
  return n;
}
