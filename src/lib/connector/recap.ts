/**
 * The chat recap (owner, 2026-12-12): what one connector chat did, for `chat_recap`. Mastery moves are
 * replayed the way the stored snapshots are (`rebuild` over the course's log and current structure),
 * once up to the chat's first call and once now; changes are the chat's `connector_changes` rows, labelled.
 * Pure: the server reads the rows (src/lib/server/connector/recap.ts).
 */
import type { EvidenceEvent, ObjectiveStatus } from "../mastery/types.ts";
import type { CourseView } from "../mastery/snapshots.ts";
import { rebuild } from "../mastery/snapshots.ts";
import { stateAt } from "../mastery/objective-state.ts";

/** One `connector_changes` row: an update or delete the chat made, with the kept columns before and after. */
export interface ChangeRow {
  table: string;
  rowId: string;
  courseId: string | null;
  op: "update" | "delete";
  columns: string[];
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  at: string;
  /** The connector tool whose call made it, and that call's request id (for debugging; the label shows the tool). */
  tool: string | null;
  requestId: string | null;
}

export interface Point {
  status: ObjectiveStatus;
  recall: number | null;
}

export interface MasteryMove {
  objectiveId: string;
  name: string;
  before: Point;
  after: Point;
  results: { correct: number; partial: number; incorrect: number };
}

export interface ChatRecap {
  chat: { id: string; startedAt: string; lastCallAt: string; client: "claude" | "chatgpt" | null; link: string | null; courseId: string | null; off: boolean };
  coursesCreated: Array<{ id: string; name: string }>;
  courses: Array<{
    courseId: string;
    name: string;
    weakSpots: { added: Array<{ objectiveId: string; name: string; topic: string }>; flagged: Array<{ objectiveId: string; name: string; strength: string }> };
    mastery: MasteryMove[];
    added: { questions: number; materials: Array<{ id: string; name: string }>; topics: Array<{ id: string; name: string }>; exams: Array<{ id: string; title: string; date: string }>; sittings: number; problems: number; work: number; signals: number };
    changes: string[];
  }>;
  account: { changes: string[] };
  timerMinutes: number;
  /** Entries left out: lists past their cap, and chat evidence past what was read. */
  more: number;
}

const REMOVED = "(removed)";
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);

/**
 * What a change did, in a line for the student. A row that changed several columns gets one label per
 * column; a merge is one label (its review change is part of it). Labels for columns Orca doesn't name
 * are used only when no column of the row has a label, so side effects of a known change stay quiet.
 */
export function changeLabel(c: ChangeRow, names: ReadonlyMap<string, string>): string {
  const lookup = (id: unknown) => (typeof id === "string" ? names.get(id) : undefined);
  /** The row's name as it was (renames, deletes), and as it is now. */
  const was = str(c.before.name) ?? str(c.before.title) ?? lookup(c.rowId) ?? REMOVED;
  const now = str(c.after.name) ?? str(c.after.title) ?? lookup(c.rowId) ?? str(c.before.name) ?? str(c.before.title) ?? REMOVED;
  const kind = c.table === "topics" ? "topic" : c.table === "objectives" ? "objective" : c.table === "exams" ? "exam" : c.table === "courses" ? "course" : null;
  const withTool = (label: string) => (c.tool ? `${label} (${c.tool})` : label);

  if (c.op === "delete") return withTool(kind ? `Removed ${kind} "${was}"` : `Removed a row of ${c.table}`);

  const labels: string[] = [];
  const unknown: string[] = [];
  const merged = (c.table === "topics" || c.table === "objectives") && c.columns.includes("merged_into") && str(c.after.merged_into);
  if (merged) {
    labels.push(`Merged ${kind} "${was}" into "${lookup(c.after.merged_into) ?? REMOVED}"`);
  }
  for (const column of c.columns) {
    const label = merged && (column === "merged_into" || column === "review") ? null : labelFor(c, column, kind, was, now, lookup);
    if (label === undefined) unknown.push(column);
    else if (label !== null) labels.push(label);
  }
  if (labels.length === 0) labels.push(`Changed ${c.table} (${unknown.join(", ")})`);
  return withTool(labels.join("; "));
}

/** One column's label; null when it adds nothing to the row's other labels; undefined when Orca has no label for it. */
function labelFor(c: ChangeRow, column: string, kind: string | null, was: string, now: string, lookup: (id: unknown) => string | undefined): string | null | undefined {
  switch (c.table) {
    case "exams":
      switch (column) {
        case "title":
          return `Exam renamed "${was}" → "${str(c.after.title) ?? REMOVED}"`;
        case "date":
          return `Exam "${now}" moved to ${str(c.after.date) ?? "an unknown day"}`;
        case "cramming":
          return c.after.cramming === true ? `Started cramming for "${now}"` : `Stopped cramming for "${now}"`;
        case "scope":
          return `Changed what "${now}" covers`;
        case "topic_ids":
          return `Changed the topics on "${now}"`;
      }
      return undefined;
    case "topics":
    case "objectives":
      switch (column) {
        case "review":
          if (c.after.review === "confirmed") return `Confirmed ${kind} "${now}"`;
          if (c.after.review === "archived") return `Rejected ${kind} "${now}"`;
          if (c.after.review === "proposed") return `Restored ${kind} "${now}"`;
          return undefined;
        case "name":
          return `Renamed ${kind} "${was}" → "${str(c.after.name) ?? REMOVED}"`;
        case "merged_into":
          // Cleared: a restore, which the review column names.
          return c.columns.includes("review") ? null : `Restored ${kind} "${now}"`;
        case "topic_id":
          return c.table === "objectives" ? `Moved "${now}" to topic "${lookup(c.after.topic_id) ?? REMOVED}"` : undefined;
      }
      return undefined;
    case "courses":
      switch (column) {
        case "name":
          return `Renamed course "${was}" → "${str(c.after.name) ?? REMOVED}"`;
        case "schedule":
          return `Changed "${now}"'s class times or review days`;
        case "orca_notes":
          return `Changed "${now}"'s Notes for Orca`;
        case "review_config":
          return `Changed "${now}"'s review settings`;
        case "deleted_at":
          return `Deleted course "${now}"`;
      }
      return undefined;
    case "profiles":
      switch (column) {
        case "orca_notes":
          return "Changed your Notes for Orca";
        case "marker_notes":
          return "Changed how you mark confusion in your notes";
        case "default_review_config":
          return "Changed your default review settings";
      }
      return undefined;
  }
  return undefined;
}

/**
 * How one objective moved since the chat started: its state replayed from the log up to the chat's first
 * call, and now (app answers during the chat count toward now), with the chat's own results on it.
 * `log` is the course's whole log; `chatEvents` the chat's events that count for this objective now.
 */
export function masteryMove(objectiveId: string, name: string, log: readonly EvidenceEvent[], chatStart: string, chatEvents: readonly EvidenceEvent[], now: Date, view: CourseView): MasteryMove {
  const start = Date.parse(chatStart);
  const point = (at: Date, events: readonly EvidenceEvent[]): Point => {
    const s = stateAt(objectiveId, rebuild(objectiveId, events, view), at);
    return { status: s.status, recall: s.recall ?? null };
  };
  const results = { correct: 0, partial: 0, incorrect: 0 };
  for (const e of chatEvents) if (e.kind === "answer" || e.kind === "work") results[e.outcome] += 1;
  return {
    objectiveId,
    name,
    before: point(new Date(start), log.filter((e) => Date.parse(e.at) < start)),
    after: point(now, log),
    results,
  };
}
