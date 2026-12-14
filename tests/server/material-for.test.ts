import test from "node:test";
import assert from "node:assert/strict";
import { materialFor } from "../../src/lib/server/connector/material-for.ts";
import { fakeDb } from "../support/fake-db.ts";

const OWNER = "owner-1";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const topicRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, owner_id: OWNER, course_id: COURSE, name: `Topic ${id}`, review: "confirmed", merged_into: null, material_id: null, uncertain: null, pos_x: 0, pos_y: 0, summary: null, source: null, sort_order: 0, archived_with_material: false, ...extra });
const objectiveRow = (id: string, signals: unknown[], extra: Record<string, unknown> = {}) => ({ id, owner_id: OWNER, course_id: COURSE, topic_id: "t", name: `Objective ${id}`, description: "", origin: "material", review: "confirmed", merged_into: null, material_id: "L1", run_id: null, archived_with_topic: false, archived_with_material: false, uncertain: null, signals, ...extra });
const materialRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, owner_id: OWNER, course_id: COURSE, filename: `${id}.pdf`, type: "Lecture", assigned: null, due: null, reflect: false, reflection: null, hidden_text: null, storage_path: null, status: "ready", held_back: false, created_at: "2026-11-01T00:00:00Z", ...extra });
const pageRows = (materialId: string, n: number) => Array.from({ length: n }, (_, i) => ({ owner_id: OWNER, material_id: materialId, n: i + 1, text: `${materialId} page ${i + 1}` }));
const place = (locator: string) => ({ locator, excerpt: "x" });

function db() {
  return fakeDb({
    courses: [{ id: COURSE, owner_id: OWNER, deleted_at: null }],
    topics: [topicRow("t")],
    objectives: [
      objectiveRow("a", [{ materialId: "L1", materialType: "Lecture", places: [place("slide 3")] }, { materialId: "exam", materialType: "Past exam", places: [place("page 1"), place("page 2")] }]),
      objectiveRow("b", [{ materialId: "gone", materialType: "Lecture", places: [place("slide 1")] }], { material_id: "gone" }),
      objectiveRow("merged", [], { merged_into: "a" }),
      objectiveRow("archived", [{ materialId: "L1", materialType: "Lecture", places: [place("slide 1")] }], { review: "archived" }),
      objectiveRow("other", [{ materialId: "L1", materialType: "Lecture", places: [place("slide 1")] }], { owner_id: "someone-else", course_id: "c0000000-0000-4000-8000-000000000002" }),
    ],
    materials: [materialRow("L1"), materialRow("exam", { type: "Past exam", held_back: true }), materialRow("gone", { status: "removed" })],
    material_pages: [...pageRows("L1", 5), ...pageRows("exam", 2), ...pageRows("gone", 2)],
  });
}

test("material_for returns each objective's anchored pages from live materials only, counts the held-back one, and reads no held-back or removed pages", async () => {
  const d = db();
  const got = await materialFor(d as never, OWNER, COURSE, ["a", "b", "merged", "archived", "other", "unknown"]);
  assert.ok(got && !("error" in got));
  assert.equal(got.heldBack, 1);
  const byId = Object.fromEntries(got.objectives.map((o) => [o.objectiveId, o.pieces]));
  assert.deepEqual(Object.keys(byId), ["a", "b", "merged", "archived", "other", "unknown"], "every id asked for is answered, in order");
  assert.deepEqual(byId.a.map((p) => ("page" in p ? [p.materialId, p.filename, p.page, p.text] : null)), [["L1", "L1.pdf", 2, "L1 page 2"], ["L1", "L1.pdf", 3, "L1 page 3"], ["L1", "L1.pdf", 4, "L1 page 4"]], "the past exam's pages never appear");
  assert.deepEqual(byId.b, [], "a removed material has nothing");
  assert.deepEqual(byId.merged, byId.a, "a merged objective answers with its survivor's pages");
  assert.deepEqual(byId.archived, []);
  assert.deepEqual(byId.other, [], "another student's objective is unknown here");
  assert.deepEqual(byId.unknown, []);
});

test("material_for is null for a course that isn't the student's or was deleted", async () => {
  assert.equal(await materialFor(db() as never, "someone-else", COURSE, ["a"]), null);
  const deleted = db();
  deleted.tables.courses[0].deleted_at = "2026-11-09T00:00:00Z";
  assert.equal(await materialFor(deleted as never, OWNER, COURSE, ["a"]), null);
});

/** A course whose notes came from the chat: stored whole as one page, with no pages of their own. */
function wholeDb(chars: number) {
  const throughout = [{ materialId: "N", materialType: "Typed notes", places: [{ locator: "throughout", excerpt: "" }] }];
  return fakeDb({
    courses: [{ id: COURSE, owner_id: OWNER, deleted_at: null }],
    topics: [topicRow("t")],
    objectives: [objectiveRow("x", throughout, { material_id: "N" }), objectiveRow("y", throughout, { material_id: "N" }), objectiveRow("z", [{ materialId: "L1", materialType: "Lecture", places: [place("slide 3")] }])],
    materials: [materialRow("N", { filename: "Notes", type: "Typed notes", stored_whole: true }), materialRow("L1"), materialRow("exam", { type: "Past exam", held_back: true })],
    material_pages: [{ owner_id: OWNER, material_id: "N", n: 1, text: "word ".repeat(chars / 5) }, ...pageRows("L1", 5), { owner_id: OWNER, material_id: "exam", n: 1, text: "Q1." }],
  });
}

test("material stored whole is sent once however many objectives cite it, uncut when it fits", async () => {
  const got = await materialFor(wholeDb(20_000) as never, OWNER, COURSE, ["x", "y", "z"]);
  assert.ok(got && !("error" in got));
  const byId = Object.fromEntries(got.objectives.map((o) => [o.objectiveId, o.pieces]));
  assert.deepEqual(byId.x, [{ materialId: "N", filename: "Notes", whole: true }]);
  assert.deepEqual(byId.y, byId.x);
  assert.deepEqual(byId.z.map((p) => ("page" in p ? p.page : null)), [2, 3, 4], "a paged material keeps its pages");
  assert.equal(got.materials?.length, 1, "the notes' text once");
  assert.equal(got.materials?.[0].text.length, 20_000);
  assert.equal(got.materials?.[0].nextChar, undefined);
});

test("material stored whole that's longer than a reply comes in parts: nextChar, then continueFrom reads on to the end", async () => {
  const d = wholeDb(150_000);
  const first = await materialFor(d as never, OWNER, COURSE, ["x"]);
  assert.ok(first && !("error" in first));
  const line = first.materials![0];
  assert.ok(line.nextChar && line.text.length === line.nextChar && line.totalChars === 150_000);
  let read = line.text;
  let next: number | undefined = line.nextChar;
  for (let calls = 0; next !== undefined && calls < 5; calls++) {
    const more = await materialFor(d as never, OWNER, COURSE, [], { materialId: "N", fromChar: next });
    assert.ok(more && !("error" in more));
    read += more.materials![0].text;
    next = more.materials![0].nextChar;
  }
  assert.equal(next, undefined);
  assert.equal(read, "word ".repeat(30_000), "nothing lost or repeated across the parts");
});

test("continueFrom refuses a held-back exam, a paged material and an unknown one", async () => {
  const d = wholeDb(100);
  for (const materialId of ["exam", "L1", "nope"]) {
    const got = await materialFor(d as never, OWNER, COURSE, [], { materialId, fromChar: 0 });
    assert.ok(got && "error" in got, materialId);
  }
});

test("objectives whose quoted excerpts don't fit in one reply are named in moreObjectiveIds, never cut off unsaid", async () => {
  // Ten objectives quoted far apart in long notes: each excerpt is about 8,000 characters, so a reply holds seven.
  const text = Array.from({ length: 10 }, (_, i) => `${"filler ".repeat(3_000)}MARK${i} is taught here. `).join("");
  const ids = Array.from({ length: 10 }, (_, i) => `q${i}`);
  const d = fakeDb({
    courses: [{ id: COURSE, owner_id: OWNER, deleted_at: null }],
    topics: [topicRow("t")],
    objectives: ids.map((id, i) => {
      const at = text.indexOf(`MARK${i}`);
      return objectiveRow(id, [{ materialId: "N", materialType: "Typed notes", places: [{ locator: `chars ${at}–${at + 20}`, excerpt: "" }] }], { material_id: "N" });
    }),
    materials: [materialRow("N", { filename: "Notes", type: "Typed notes", stored_whole: true })],
    material_pages: [{ owner_id: OWNER, material_id: "N", n: 1, text }],
  });
  const got = await materialFor(d as never, OWNER, COURSE, ids);
  assert.ok(got && !("error" in got));
  const sent = got.objectives.map((o) => o.objectiveId);
  const chars = got.objectives.reduce((n, o) => n + o.pieces.reduce((k, p) => k + ("text" in p ? p.text.length : 0), 0), 0);
  assert.ok(sent.length > 1 && sent.length < 10 && chars <= 60_000, `${sent.length} sent, ${chars} characters`);
  assert.deepEqual([...sent, ...(got.moreObjectiveIds ?? [])], ids, "every objective is either sent or named to ask again");
  assert.ok(got.objectives.every((o, i) => o.pieces.some((p) => "quoted" in p && p.text.includes(`MARK${i}`))));
});

test("one objective quoted in many far-apart places still fits one reply, as JSON: its excerpts keep less around each quote", async () => {
  const marks = Array.from({ length: 10 }, (_, i) => `MARK${i} is taught "here"\n`);
  const text = marks.map((m) => `${"line\n".repeat(4_000)}${m}`).join("");
  const places = marks.map((m) => ({ locator: `chars ${text.indexOf(m)}–${text.indexOf(m) + m.length}`, excerpt: "" }));
  const d = fakeDb({
    courses: [{ id: COURSE, owner_id: OWNER, deleted_at: null }],
    topics: [topicRow("t")],
    objectives: [objectiveRow("q", [{ materialId: "N", materialType: "Typed notes", places }], { material_id: "N" })],
    materials: [materialRow("N", { filename: "Notes", type: "Typed notes", stored_whole: true })],
    material_pages: [{ owner_id: OWNER, material_id: "N", n: 1, text }],
  });
  const got = await materialFor(d as never, OWNER, COURSE, ["q"]);
  assert.ok(got && !("error" in got));
  assert.ok(JSON.stringify(got).length <= 60_000, `${JSON.stringify(got).length} characters as JSON`);
  const [piece] = got.objectives[0].pieces;
  assert.ok("quoted" in piece && marks.every((m) => piece.text.includes(m.trim())), "every quote is still there");
  const past = await materialFor(d as never, OWNER, COURSE, [], { materialId: "N", fromChar: text.length + 1 });
  assert.ok(past && "error" in past, "a fromChar past the end is refused, not echoed with no text");
});
