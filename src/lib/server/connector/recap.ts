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
/** Rows of a listed table read at most (the lists are cut to LIST_CAP per course anyway); past it, counted into `more`. */
const READ_CAP = 1000;
/** Course ids of a counted table read at most; past it, each touched course is counted exactly. */
const COUNTED_CAP = 5000;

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
  const chat = must(
    "record",
    await db.from("connector_chats").select("id, first_call_at, last_call_at, client, connector_token_id, course_id, off_at").eq("owner_id", ownerId).eq("id", chatId).maybeSingle(),
  );
  if (!chat) return { error: "No such chat.", code: "no-chat" };
  // The asked course, else the chat's own. A deleted course is no course: asked, it's refused; the chat's, the
  // recap covers every course the chat touched and says the chat has none.
  const wanted = [...new Set([courseId, chat.course_id].filter((c): c is string => !!c))];
  const live = new Set(
    wanted.length ? (must("courses", await db.from("courses").select("id").eq("owner_id", ownerId).in("id", wanted).is("deleted_at", null)) ?? []).map((r) => r.id) : [],
  );
  if (courseId && !live.has(courseId)) return { error: "No such course.", code: "no-course" };
  const chatCourse = chat.course_id && live.has(chat.course_id) ? chat.course_id : null;
  const scope = courseId ?? chatCourse;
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
  /** Keeps a chat-wide query to the recap's course, when it has one. */
  const inScope = <Q extends { eq(column: "course_id", value: string): Q }>(q: Q): Q => (scope ? q.eq("course_id", scope) : q);
  // Every read below pages (PostgREST answers at most max_rows = 1000 a request) up to its cap and counts what's past it.
  const objectives = () =>
    readCapped(
      "objectives",
      READ_CAP,
      (a, b) => inScope(db.from("objectives").select("id, name, topic_id, course_id, added_by").eq("owner_id", ownerId).eq("chat_id", chatId)).order("created_at").order("id").range(a, b),
      () => inScope(db.from("objectives").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
    );
  const topics = () =>
    readCapped(
      "topics",
      READ_CAP,
      (a, b) => inScope(db.from("topics").select("id, name, course_id").eq("owner_id", ownerId).eq("chat_id", chatId)).order("created_at").order("id").range(a, b),
      () => inScope(db.from("topics").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
    );
  const materials = () =>
    readCapped(
      "materials",
      READ_CAP,
      (a, b) => inScope(db.from("materials").select("id, filename, course_id").eq("owner_id", ownerId).eq("chat_id", chatId)).order("created_at").order("id").range(a, b),
      () => inScope(db.from("materials").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
    );
  const exams = () =>
    readCapped(
      "exams",
      READ_CAP,
      (a, b) => inScope(db.from("exams").select("id, title, date, course_id").eq("owner_id", ownerId).eq("chat_id", chatId)).order("date").order("id").range(a, b),
      () => inScope(db.from("exams").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
    );
  const timers = () =>
    readCapped(
      "study timers",
      READ_CAP,
      (a, b) => inScope(db.from("study_timers").select("id, course_id, exam_id, started_at, ended_at").eq("owner_id", ownerId).eq("chat_id", chatId)).order("started_at").order("id").range(a, b),
      () => inScope(db.from("study_timers").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
    );
  const created = () =>
    readCapped(
      "courses",
      READ_CAP,
      (a, b) => {
        let q = db.from("courses").select("id, name").eq("owner_id", ownerId).eq("chat_id", chatId).is("deleted_at", null);
        if (scope) q = q.eq("id", scope);
        return q.order("created_at").order("id").range(a, b);
      },
      () => {
        let q = db.from("courses").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId).is("deleted_at", null);
        if (scope) q = q.eq("id", scope);
        return q;
      },
    );
  // Counted tables: their course ids (which courses the chat touched), then exact counts per course when the read was cut.
  const counted = (table: "questions" | "study_sessions" | "problem_attempts", what: string) => ({
    read: () =>
      readCapped(
        what,
        COUNTED_CAP,
        (a, b) => inScope(db.from(table).select("course_id").eq("owner_id", ownerId).eq("chat_id", chatId)).order("id").range(a, b),
        () => inScope(db.from(table).select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId)),
      ),
    exact: async (course: string) => {
      const r = await db.from(table).select("id", { count: "exact", head: true }).eq("owner_id", ownerId).eq("chat_id", chatId).eq("course_id", course);
      if (r.error) throw new Error(`Couldn't count the chat's ${what}: ${r.error.message}`);
      if (r.count === null) throw new Error(`Couldn't count the chat's ${what}: no count returned`);
      return r.count;
    },
  });
  const questions = counted("questions", "questions");
  const sittings = counted("study_sessions", "sittings");
  const problems = counted("problem_attempts", "problem attempts");
  const changes = () =>
    readCapped(
      "changes",
      CHANGES_CAP,
      (a, b) => {
        let q = db.from("connector_changes").select(CHANGE_COLUMNS).eq("owner_id", ownerId).eq("chat_id", chatId);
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

  const [linkName, ev, objectiveRead, topicRead, questionRead, materialRead, examRead, sittingRead, problemRead, timerRead, createdRead, changeRead] = await Promise.all([
    link(), evidence(), objectives(), topics(), questions.read(), materials(), exams(), sittings.read(), problems.read(), timers(), created(), changes(),
  ]);
  const { rows: objectiveRows } = objectiveRead;
  const { rows: topicRows } = topicRead;
  const { rows: materialRows } = materialRead;
  const { rows: examRows } = examRead;
  const { rows: timerRows } = timerRead;
  const { rows: createdRows } = createdRead;
  // Rows past a listed read's cap are entries left out; the counted tables are counted exactly below instead.
  more.n += ev.more + changeRead.more + objectiveRead.more + topicRead.more + materialRead.more + examRead.more + timerRead.more + createdRead.more;
  const chatEvents = ev.rows.map(eventFromRow);
  const changeRows: ChangeRow[] = changeRead.rows.map((r) => ({
    table: r.table_name,
    rowId: r.row_id,
    courseId: r.course_id,
    op: r.op === "delete" ? "delete" : "update",
    columns: r.columns,
    before: present({ name: r.before_name, title: r.before_title }),
    after: present({ name: r.after_name, title: r.after_title, date: r.after_date, cramming: r.after_cramming, review: r.after_review, merged_into: r.after_merged_into, topic_id: r.after_topic_id }),
    at: r.at,
    tool: r.tool,
  }));

  // Every course the chat touched (or only the chosen one, which is listed even when the chat did nothing there).
  const touched = new Set<string>(scope ? [scope] : []);
  for (const list of [chatEvents.map((e) => e.courseId), objectiveRows.map((r) => r.course_id), topicRows.map((r) => r.course_id), questionRead.rows.map((r) => r.course_id), materialRows.map((r) => r.course_id), examRows.map((r) => r.course_id), sittingRead.rows.map((r) => r.course_id), problemRead.rows.map((r) => r.course_id), timerRows.map((r) => r.course_id), createdRows.map((r) => r.id), changeRows.flatMap((c) => (c.courseId ? [c.courseId] : []))]) {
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

  // A counted table read in full counts from its rows; one cut at its cap is counted per course exactly.
  const tally = async (read: { rows: Array<{ course_id: string }>; more: number }, exact: (course: string) => Promise<number>) => {
    const by = new Map<string, number>();
    await Promise.all([...touched].map(async (course) => by.set(course, read.more > 0 ? await exact(course) : read.rows.filter((r) => r.course_id === course).length)));
    return by;
  };
  const [questionCounts, sittingCounts, problemCounts] = await Promise.all([tally(questionRead, questions.exact), tally(sittingRead, sittings.exact), tally(problemRead, problems.exact)]);

  const names = await nameRows(db, ownerId, touched, objectiveRows, changeRows, per);

  const courses: ChatRecap["courses"] = [];
  for (const course of touched) {
    const { view, log } = per.get(course)!;
    // course_structure answers null for a deleted course: the recap leaves it out.
    if (!view) continue;
    const events = chatEvents.filter((e) => e.courseId === course);
    const nowState = (id: string) => stateAt(id, rebuild(id, log, view), now);
    const countsFor = (e: EvidenceEvent) => {
      const id = view.attribution.countsFor(e) ?? null;
      return id !== null && view.attribution.objectives.has(id) ? id : null;
    };
    const objectiveName = (id: string) => view.attribution.objectives.get(id)?.name ?? names.get(id) ?? "(removed)";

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
      masteryMove(id, objectiveName(id), log, chat.first_call_at, events.filter((e) => countsFor(e) === id), now, view),
    );

    const labels = changeRows.filter((c) => c.courseId === course).map((c) => changeLabel(c, names));
    const entry = {
      courseId: course,
      name: names.get(course) ?? "(removed)",
      weakSpots: { added: cut(added, more), flagged: cut(flagged, more) },
      mastery,
      added: {
        questions: questionCounts.get(course)!,
        materials: cut(materialRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, name: r.filename })), more),
        topics: cut(topicRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, name: r.name })), more),
        exams: cut(examRows.filter((r) => r.course_id === course).map((r) => ({ id: r.id, title: r.title, date: r.date })), more),
        sittings: sittingCounts.get(course)!,
        problems: problemCounts.get(course)!,
        work: events.filter((e) => e.kind === "work").length,
        signals: events.filter((e) => e.kind === "signal").length,
      },
      changes: cut(labels, more),
    };
    courses.push(entry);
  }
  const account = { changes: cut(changeRows.filter((c) => c.courseId === null).map((c) => changeLabel(c, names)), more) };

  // Timers in a deleted course are left out, as its course entry is.
  const timerMinutes = timerRows.filter((t) => per.get(t.course_id)?.view).reduce((sum, t) => sum + timerLine({ id: t.id, courseId: t.course_id, examId: t.exam_id, startedAt: t.started_at, endedAt: t.ended_at }, now).minutes, 0);
  const recap: ChatRecap = {
    chat: {
      id: chat.id,
      startedAt: chat.first_call_at,
      lastCallAt: chat.last_call_at,
      client: chat.client === "claude" || chat.client === "chatgpt" ? chat.client : null,
      link: linkName,
      courseId: chatCourse,
      off: chat.off_at !== null,
    },
    coursesCreated: cut(createdRows.map((r) => ({ id: r.id, name: r.name })), more),
    courses,
    account,
    timerMinutes,
    more: more.n,
  };
  return recap;
}

/** The kept values a change's label reads (src/lib/connector/recap.ts `changeLabel`), not the jsonb in full. */
const CHANGE_COLUMNS =
  "table_name, row_id, course_id, op, columns, at, tool, before_name:before->name, before_title:before->title, after_name:after->name, after_title:after->title, after_date:after->date, after_cramming:after->cramming, after_review:after->review, after_merged_into:after->merged_into, after_topic_id:after->topic_id";
/** The keys a row had: a key the jsonb lacks comes back null, and the labels read a missing key as absent. */
const present = (values: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== undefined));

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
  // A few hundred UUIDs in one .in() makes a URL some gateways refuse: ask for them 100 at a time.
  const NAME_CHUNK = 100;
  const read = async (what: string, table: "courses" | "topics" | "objectives" | "exams", col: "name" | "title", ids: string[]) => {
    const out: { id: string; label: string }[] = [];
    for (let i = 0; i < ids.length; i += NAME_CHUNK) {
      const r = await db.from(table).select(`id, ${col}`).eq("owner_id", ownerId).in("id", ids.slice(i, i + NAME_CHUNK));
      for (const row of must(what, r as { data: Record<string, string>[] | null; error: { message: string } | null }) ?? []) out.push({ id: row.id, label: row[col] });
    }
    return out;
  };
  const [courseRows, topicRows, objectiveNames, examRows] = await Promise.all([
    read("course names", "courses", "name", missing(want.courses)),
    read("topic names", "topics", "name", missing(want.topics)),
    read("objective names", "objectives", "name", missing(want.objectives)),
    read("exam names", "exams", "title", missing(want.exams)),
  ]);
  for (const r of [...courseRows, ...topicRows, ...objectiveNames, ...examRows]) names.set(r.id, r.label);
  return names;
}
