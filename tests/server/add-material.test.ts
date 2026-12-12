import test from "node:test";
import assert from "node:assert/strict";
import { addMaterial, uploadLink } from "../../src/lib/server/connector/add-material.ts";
import { createHash } from "node:crypto";
import { fakeDb } from "../support/fake-db.ts";

const OWNER = "owner-1";
const COURSE = "c0000000-0000-4000-8000-000000000001";
const db = () => fakeDb({ courses: [{ id: COURSE, owner_id: OWNER, slug: "ald", deleted_at: null }] });

async function withSiteUrl<T>(value: string | undefined, run: () => Promise<T>): Promise<T> {
  const before = process.env.SITE_URL;
  if (value === undefined) delete process.env.SITE_URL;
  else process.env.SITE_URL = value;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = before;
  }
}

test("the upload link is the add-material page under the site's origin with the course, type and hold-back preset", () => {
  assert.equal(uploadLink("https://orca.example", "ald", "Past exam", true), "https://orca.example/add-material?course=ald&type=Past+exam&holdBack=1");
  assert.equal(uploadLink("https://orca.example", "ald", "Lecture", false), "https://orca.example/add-material?course=ald&type=Lecture", "not held back: the page's own default for the type applies");
  const link = new URL(uploadLink("https://orca.example", "ald", "Practice exam", true));
  assert.deepEqual([link.searchParams.get("course"), link.searchParams.get("type"), link.searchParams.get("holdBack")], ["ald", "Practice exam", "1"]);
});

test("add_material with file true hands back the link from SITE_URL (its origin only), or says why it can't", async () => {
  await withSiteUrl("https://orca.example/some/path", async () => {
    assert.deepEqual(await addMaterial(db() as never, OWNER, COURSE, { type: "Past exam", holdBack: true, file: true }), { uploadLink: "https://orca.example/add-material?course=ald&type=Past+exam&holdBack=1" });
    assert.deepEqual(await addMaterial(db() as never, "someone-else", COURSE, { type: "Past exam", holdBack: true, file: true }), { error: "No such course.", code: "no-course" });
  });
  await withSiteUrl(undefined, async () => {
    const before = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try {
      const got = await addMaterial(db() as never, OWNER, COURSE, { type: "Lecture", holdBack: false, file: true });
      assert.ok("error" in got);
      assert.match(got.error, /SITE_URL isn't set/);
    } finally {
      (process.env as Record<string, string>).NODE_ENV = before ?? "test";
    }
  });
});

test("a material and its pages are saved in one call; when it fails, the chat hears save-failed and nothing is half-saved", async () => {
  const tables = { courses: [{ id: COURSE, owner_id: OWNER, slug: "ald", deleted_at: null }], materials: [] as Array<Record<string, unknown>> };
  // The transaction fails: add_material_with_pages answers no row.
  const failing = fakeDb(tables, { hit_rate_limit: () => ({ allowed: true, count: 1, retry_after_seconds: 0 }) });
  const before = process.env.ORCA_UPLOAD_PIPELINE;
  delete process.env.ORCA_UPLOAD_PIPELINE;
  try {
    const pages = [{ n: 3, text: "SPEC benchmarks" }, { n: 7, text: "Amdahl's law" }];
    const got = await addMaterial(failing as never, OWNER, COURSE, { type: "Lecture", holdBack: false, pages });
    assert.deepEqual(got, { error: "Orca couldn't save that text. Try again.", code: "save-failed" });
    const saves = failing.rpcCalls.filter((c) => c.name === "add_material_with_pages");
    assert.equal(saves.length, 1, "one call carries the material and its pages");
    const args = saves[0].args as { material: Record<string, unknown>; pages: unknown };
    assert.deepEqual(args.pages, pages, "the pages go with the material, under their own numbers");
    assert.deepEqual([args.material.owner_id, args.material.course_id, args.material.status], [OWNER, COURSE, "ready"]);
    assert.equal(tables.materials.length, 0, "no material row is written on its own");
  } finally {
    if (before === undefined) delete process.env.ORCA_UPLOAD_PIPELINE;
    else process.env.ORCA_UPLOAD_PIPELINE = before;
  }
});

test("a database refusal behind the save is logged with its reason and code, never the student's words", async () => {
  const words = "my private notes on Amdahl's law";
  const db = fakeDb({ courses: [{ id: COURSE, owner_id: OWNER, slug: "ald", deleted_at: null }] }, { hit_rate_limit: () => ({ allowed: true, count: 1, retry_after_seconds: 0 }) });
  const refused = { code: "23514", message: 'new row for relation "material_pages" violates check constraint', details: `Failing row contains (${OWNER}, m1, 0, ${words}, text).`, hint: null };
  const failing = { ...db, rpc: async (name: string, args: unknown) => (name === "add_material_with_pages" ? (db.rpcCalls.push({ name, args }), { data: null, error: refused }) : db.rpc(name, args)) };
  const lines: string[] = [];
  const errorWas = console.error;
  console.error = (line: string) => void lines.push(line);
  const before = process.env.ORCA_UPLOAD_PIPELINE;
  delete process.env.ORCA_UPLOAD_PIPELINE;
  try {
    const got = await addMaterial(failing as never, OWNER, COURSE, { type: "Lecture", holdBack: false, pages: [{ n: 1, text: words }] });
    assert.deepEqual(got, { error: "Orca couldn't save that text. Try again.", code: "save-failed" });
  } finally {
    console.error = errorWas;
    if (before === undefined) delete process.env.ORCA_UPLOAD_PIPELINE;
    else process.env.ORCA_UPLOAD_PIPELINE = before;
  }
  const line = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === "upload.start");
  assert.ok(line, "an error line is written");
  assert.deepEqual([line.level, line.reason, line.status], ["error", "save-failed", 500]);
  assert.ok(!lines.join("\n").includes(words), "the student's words are never in the log");
});

test("a material left with no pages (before the transaction existed) isn't a duplicate: the same text is added again", async () => {
  const pages = [{ n: 2, text: "Pipelining overlaps instructions." }];
  const hash = createHash("sha256").update(pages.map((p) => `[page ${p.n}]\n${p.text}`).join("\n")).digest("hex");
  const tables = { courses: [{ id: COURSE, owner_id: OWNER, slug: "ald", deleted_at: null }], materials: [{ id: "empty-1", owner_id: OWNER, course_id: COURSE, content_hash: hash, filename: "Lecture 4", created_at: "2026-12-01" }], material_pages: [] };
  const db = fakeDb(tables, { hit_rate_limit: () => ({ allowed: true, count: 1, retry_after_seconds: 0 }) });
  const before = process.env.ORCA_UPLOAD_PIPELINE;
  delete process.env.ORCA_UPLOAD_PIPELINE;
  try {
    await addMaterial(db as never, OWNER, COURSE, { type: "Lecture", holdBack: false, pages });
  } finally {
    if (before === undefined) delete process.env.ORCA_UPLOAD_PIPELINE;
    else process.env.ORCA_UPLOAD_PIPELINE = before;
  }
  assert.equal(db.rpcCalls.filter((c) => c.name === "add_material_with_pages").length, 1, "saved anew, not answered duplicate of the empty one");
});
