/**
 * chat_recap's reads (owner, 2026-12-12): every row the chat wrote (`chat_id`, stamped by the database
 * from the call's x-orca-chat header) and every change it made (`connector_changes`), one course or all,
 * with mastery replayed before the chat and now (src/lib/connector/recap.ts). Every query names the owner.
 * A read that fails throws, naming what it was reading; the route logs it as connector.tool-fail `threw`.
 */
import { type ChangeRow, type ChatRecap, type MasteryMove, changeLabel, masteryMove } from "@/lib/connector/recap";
import { flagStrength, isFlaggedWeakSpot } from "@/lib/mastery/flags";
import { stateAt } from "@/lib/mastery/objective-state";
import { type CourseView, rebuild } from "@/lib/mastery/snapshots";
import type { EvidenceEvent, FlagStrength } from "@/lib/mastery/types";
import { logEvent } from "@/lib/server/log";
import { readCourseStructure, supabaseSnapshotStore } from "@/lib/server/snapshot-store";
import { timerLine } from "@/lib/study-timer";
import { eventFromRow } from "@/lib/supabase/rows";
import type { OrcaSupabase } from "@/lib/supabase/server";

const PAGE = 1000;
/** The chat's evidence read at most; past it the rest is counted into `more`. */
const EVIDENCE_CAP = 5000;
const CHANGES_CAP = 1000;
/** Entries per list; the cut ones are counted into `more`. */
const LIST_CAP = 50;

type Result<T> = { data: T | null; error: { message: string } | null };
type Counted = { count: number | null; error: { message: string } | null };

function must<T>(what: string, r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(`Couldn't read the chat's ${what}: ${r.error.message}`);
  return r.data;
}

/** Rows a page at a time up to `cap`; past it, how many more there are. */
async function readCapped<T>(what: string, cap: number, page: (from: number, to: number) => PromiseLike<Result<T[]>>, count: () => PromiseLike<Counted>): Promise<{ rows: T[]; more: number }> {
  const rows: T[] = [];
  for (let from = 0; from < cap; from += PAGE) {
    const data = must(what, await page(from, Math.min(from + PAGE, cap) - 1)) ?? [];
    rows.push(...data);
    if (data.length < Math.min(PAGE, cap - from)) return { rows, more: 0 };
  }
  const total = await count();
  if (total.error) throw new Error(`Couldn't count the chat's ${what}: ${total.error.message}`);
  if (total.count === null) throw new Error(`Couldn't count the chat's ${what}: no count returned`);
  return { rows, more: Math.max(0, total.count - rows.length) };
}

const cut = <T>(list: T[], more: { n: number }): T[] => {
  if (list.length <= LIST_CAP) return list;
  more.n += list.length - LIST_CAP;
  return list.slice(0, LIST_CAP);
};

export async function chatRecap(db: OrcaSupabase, ownerId: string, chatId: string, courseId?: string, now: Date = new Date()): Promise<ChatRecap | { error: string; code: string }> {
  const started = performance.now();
  const chat = must(
    "record",
    await db.from("connector_chats").select("id, first_call_at, last_call_at, client, connector_token_id, course_id, off_at").eq("owner_id", ownerId).eq("id", chatId).maybeSingle(),
  );
  if (!chat) return { error: "No such chat.", code: "no-chat" };
  if (courseId) {
    const mine = must("course", await db.from("courses").select("id").eq("owner_id", ownerId).eq("id", courseId).maybeSingle());
    if (!mine) return { error: "No such course.", code: "no-course" };
  }
  const scope = courseId ?? chat.course_id ?? null;
  const more = { n: 0 };

  const link = async () => {
    if (!chat.connector_token_id) return null;
    const row = must("link", await db.from("connector_tokens").select("name").eq("owner_id", ownerId).eq("id", chat.connector_token_id).maybeSingle());
    return row?.name ?? null;
  };
  const evidence = () =>
    readCapped(
      "evidence",
      EVIDENCE_CAP,
      (a, b) => {
        let q = db.from("evidence_events").select("*").eq("owner_id", ownerId).eq("chat_id", chatId);
        if (scope) q = q.eq("course_id", scope);
        return q.order("at").order("id").range(a, b);
      },
      () => {
        let q = db.from("evidence_events").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId);
        if (scope) q = q.eq("course_id", scope);
        return q;
      },
    );
  const objectives = async () => {
    let q = db.from("objectives").select("id, name, topic_id, course_id, added_by").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("objectives", await q.order("created_at")) ?? [];
  };
  const topics = async () => {
    let q = db.from("topics").select("id, name, course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("topics", await q.order("created_at")) ?? [];
  };
  const questions = async () => {
    let q = db.from("questions").select("course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("questions", await q) ?? [];
  };
  const materials = async () => {
    let q = db.from("materials").select("id, filename, course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("materials", await q.order("created_at")) ?? [];
  };
  const exams = async () => {
    let q = db.from("exams").select("id, title, date, course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("exams", await q.order("date")) ?? [];
  };
  const sittings = async () => {
    let q = db.from("study_sessions").select("course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("sittings", await q) ?? [];
  };
  const problems = async () => {
    let q = db.from("problem_attempts").select("course_id").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("problem attempts", await q) ?? [];
  };
  const timers = async () => {
    let q = db.from("study_timers").select("id, course_id, exam_id, started_at, ended_at").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("course_id", scope);
    return must("study timers", await q) ?? [];
  };
  const created = async () => {
    let q = db.from("courses").select("id, name").eq("owner_id", ownerId).eq("chat_id", chatId);
    if (scope) q = q.eq("id", scope);
    return must("courses", await q.order("created_at")) ?? [];
  };
  const changes = () =>
    readCapped(
      "changes",
      CHANGES_CAP,
      (a, b) => {
        let q = db.from("connector_changes").select("table_name, row_id, course_id, op, columns, before, after, at, tool, request_id").eq("owner_id", ownerId).eq("chat_id", chatId);
        // Account changes (no course) belong to every course's recap of the chat.
        if (scope) q = q.or(`course_id.eq.${scope},course_id.is.null`);
        return q.order("at").order("id").range(a, b);
      },
      () => {
        let q = db.from("connector_changes").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId);
        if (scope) q = q.or(`course_id.eq.${scope},course_id.is.null`);
        return q;
      },
    );

  const [linkName, ev, objectiveRows, topicRows, questionRows, materialRows, examRows, sittingRows, problemRows, timerRows, createdRows, changeRead] = await Promise.all([
    link(), evidence(), objectives(), topics(), questions(), materials(), exams(), sittings(), problems(), timers(), created(), changes(),
  ]);
  more.n += ev.more + changeRead.more;
  const chatEvents = ev.rows.map(eventFromRow);
  const changeRows: ChangeRow[] = changeRead.rows.map((r) => ({
    table: r.table_name,
    rowId: r.row_id,
    courseId: r.course_id,
    op: r.op === "delete" ? "delete" : "update",
    columns: r.columns,
    before: isRecord(r.before) ? r.before : {},
    after: isRecord(r.after) ? r.after : {},
    at: r.at,
    tool: r.tool,
    requestId: r.request_id,
  }));

  // Every course the chat touched (or only the chosen one, which is listed even when the chat did nothing there).
  const touched = new Set<string>(scope ? [scope] : []);
  for (const list of [chatEvents.map((e) => e.courseId), objectiveRows.map((r) => r.course_id), topicRows.map((r) => r.course_id), questionRows.map((r) => r.course_id), materialRows.map((r) => r.course_id), examRows.map((r) => r.course_id), sittingRows.map((r) => r.course_id), problemRows.map((r) => r.course_id), timerRows.map((r) => r.course_id), createdRows.map((r) => r.id), changeRows.flatMap((c) => (c.courseId ? [c.courseId] : []))]) {
    for (const id of list) touched.add(id);
  }

  // Each touched course's structure and, where the chat left evidence, its whole log.
  const per = new Map<string, { view: CourseView | null; log: EvidenceEvent[] }>();
  await Promise.all(
    [...touched].map(async (course) => {
      const read = await readCourseStructure(db, ownerId, course);
      const needsLog = read !== null && chatEvents.some((e) => e.courseId === course);
      per.set(course, { view: read?.view ?? null, log: needsLog ? await supabaseSnapshotStore(db, ownerId, course).log() : [] });
    }),
  );

  const names = await nameRows(db, ownerId, touched, objectiveRows, changeRows, per);

  const courses: ChatRecap["courses"] = [];
  let moves = 0;
  let changeCount = 0;
  for (const course of touched) {
    const { view, log } = per.get(course)!;
    const events = chatEvents.filter((e) => e.courseId === course);
    const nowState = (id: string) => stateAt(id, rebuild(id, log, view!), now);
    const countsFor = (e: EvidenceEvent) => {
      const id = view?.attribution.countsFor(e) ?? null;
      return id !== null && view!.attribution.objectives.has(id) ? id : null;
    };
    const objectiveName = (id: string) => view?.attribution.objectives.get(id)?.name ?? names.get(id) ?? "(removed)";

    const added = objectiveRows
      .filter((o) => o.course_id === course && o.added_by === "connector")
      .map((o) => ({ objectiveId: o.id, name: o.name, topic: names.get(o.topic_id) ?? "(removed)" }));

    // Flagged in the chat and still flagged now: an unflag since (or a mark) takes it off.
    const strengths = new Map<string, FlagStrength>();
    for (const e of events) {
      const strength = e.kind === "confusion" ? flagStrength(e) : e.kind === "signal" && e.signal === "lost" ? "struggled" : null;
      const id = strength ? countsFor(e) : null;
      if (id && strength && strengths.get(id) !== "struggled") strengths.set(id, strength);
    }
    const flagged = [...strengths].filter(([id]) => isFlaggedWeakSpot(nowState(id))).map(([id, strength]) => ({ objectiveId: id, name: objectiveName(id), strength }));

    const touchedObjectives: string[] = [];
    for (const e of events) {
      if (e.kind !== "answer" && e.kind !== "work" && e.kind !== "signal") continue;
      const id = countsFor(e);
      if (id && !touchedObjectives.includes(id)) touchedObjectives.push(id);
    }
    const mastery: MasteryMove[] = cut(touchedObjectives, more).map((id) =>
      masteryMove(id, objectiveName(id), log, chat.first_call_at, events.filter((e) => countsFor(e) === id), now, view!),
    );

    const labels = changeRows.filter((c) => c.courseId === course).map((c) => changeLabel(c, names));
    const entry = {
      courseId: course,
      name: names.get(course) ?? "(removed)",
      weakSpots: { added: cut(added, more), flagged: cut(flagged, more) },
      mastery,
      added: {
        questions: questionRows.filter((r) => r.course_id === course).length,
        materials: cut(materialRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, name: r.filename })), more),
        topics: cut(topicRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, name: r.name })), more),
        exams: cut(examRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, title: r.title, date: r.date })), more),
        sittings: sittingRows.filter((r) => r.course_id === course).length,
        problems: problemRows.filter((r) => r.course_id === course).length,
        work: events.filter((e) => e.kind === "work").length,
        signals: events.filter((e) => e.kind === "signal").length,
      },
      changes: cut(labels, more),
    };
    moves += entry.mastery.length;
    changeCount += entry.changes.length;
    courses.push(entry);
  }
  const account = { changes: cut(changeRows.filter((c) => c.courseId === null).map((c) => changeLabel(c, names)), more) };
  changeCount += account.changes.length;

  const timerMinutes = timerRows.reduce((sum, t) => sum + timerLine({ id: t.id, courseId: t.course_id, examId: t.exam_id, startedAt: t.started_at, endedAt: t.ended_at }, now).minutes, 0);
  const recap: ChatRecap = {
    chat: {
      id: chat.id,
      startedAt: chat.first_call_at,
      lastCallAt: chat.last_call_at,
      client: chat.client === "claude" || chat.client === "chatgpt" ? chat.client : null,
      link: linkName,
      courseId: chat.course_id,
      off: chat.off_at !== null,
    },
    coursesCreated: cut(createdRows.map((r) => ({ id: r.id, name: r.name })), more),
    courses,
    account,
    timerMinutes,
    more: more.n,
  };
  logEvent("info", "connector.recap", {
    source: "connector",
    provider: "connector",
    userId: ownerId,
    courseId: scope,
    route: "/api/mcp/[token]",
    ids: { chatId },
    data: { courses: courses.length, moves, changes: changeCount, more: more.n, ms: Math.round(performance.now() - started) },
  });
  return recap;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Names for the labels: courses, topics, objectives and exams the chat's rows and changes name. Objectives
 * come from the course views where they hold state; the rest is one query per table for the ids left.
 */
async function nameRows(
  db: OrcaSupabase,
  ownerId: string,
  courses: ReadonlySet<string>,
  objectiveRows: ReadonlyArray<{ topic_id: string }>,
  changes: readonly ChangeRow[],
  per: ReadonlyMap<string, { view: CourseView | null }>,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const { view } of per.values()) for (const [id, o] of view?.attribution.objectives ?? []) names.set(id, o.name);
  const want = { courses: new Set(courses), topics: new Set(objectiveRows.map((o) => o.topic_id)), objectives: new Set<string>(), exams: new Set<string>() };
  const id = (v: unknown) => (typeof v === "string" ? [v] : []);
  for (const c of changes) {
    if (c.table === "courses") want.courses.add(c.rowId);
    if (c.table === "exams") want.exams.add(c.rowId);
    if (c.table === "topics") for (const t of [c.rowId, ...id(c.after.merged_into)]) want.topics.add(t);
    if (c.table === "objectives") {
      for (const o of [c.rowId, ...id(c.after.merged_into)]) want.objectives.add(o);
      for (const t of id(c.after.topic_id)) want.topics.add(t);
    }
  }
  const missing = (s: Set<string>) => [...s].filter((x) => !names.has(x));
  const [courseRows, topicRows, objectiveNames, examRows] = await Promise.all([
    missing(want.courses).length ? db.from("courses").select("id, name").eq("owner_id", ownerId).in("id", missing(want.courses)) : null,
    missing(want.topics).length ? db.from("topics").select("id, name").eq("owner_id", ownerId).in("id", missing(want.topics)) : null,
    missing(want.objectives).length ? db.from("objectives").select("id, name").eq("owner_id", ownerId).in("id", missing(want.objectives)) : null,
    missing(want.exams).length ? db.from("exams").select("id, title").eq("owner_id", ownerId).in("id", missing(want.exams)) : null,
  ]);
  for (const r of courseRows ? must("course names", courseRows) ?? [] : []) names.set(r.id, r.name);
  for (const r of topicRows ? must("topic names", topicRows) ?? [] : []) names.set(r.id, r.name);
  for (const r of objectiveNames ? must("objective names", objectiveNames) ?? [] : []) names.set(r.id, r.name);
  for (const r of examRows ? must("exam names", examRows) ?? [] : []) names.set(r.id, r.title);
  return names;
}
