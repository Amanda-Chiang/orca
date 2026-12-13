import test from "node:test";
import assert from "node:assert/strict";
import { POST } from "../../src/app/api/evidence/slides/route.ts";
import { stableUuid } from "../../src/lib/mastery/ids.ts";
import { EMPTY_ACCUMULATOR, RULES_VERSION } from "../../src/lib/mastery/objective-state.ts";
import type { SlideFlagsInput, SlideFlagsReply } from "../../src/lib/server/slide-flags.ts";

const owner = stableUuid("http-owner"), courseId = stableUuid("http-course"), materialId = stableUuid("http-material"), topic = stableUuid("http-topic");
const objectives = Array.from({ length: 10 }, (_, i) => stableUuid("http-objective", String(i)));
const input: SlideFlagsInput = { submissionId: stableUuid("http-submission"), courseId, materialId, items: objectives.map((objectiveId) => ({ objectiveId, page: 1 })) };
type Write = { event: Record<string, unknown>; objective: string; accumulator: unknown; expected_version: number };

/** Real route + real Supabase HTTP client; only its network boundary is stubbed. SQL rollback is
 * covered separately by pgTAP, including an error on the final item and statement cancellation.
 */
async function backend(run: (b: ReturnType<typeof fixture>) => Promise<void>) {
  const saved = { ...process.env }, fetchWas = globalThis.fetch;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  const b = fixture();
  globalThis.fetch = b.fetch as typeof fetch;
  try { await run(b); }
  finally {
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
function fixture() {
  const context = {
    revision: 1, structure: { timezone: "UTC", topics: [{ id: topic, review: "confirmed", sort_order: 0, merged_into: null }], objectives: objectives.map((id) => ({ id, topic_id: topic, name: id, review: "confirmed", merged_into: null })), questions: [] },
    snapshots: objectives.map((id) => ({ objective_id: id, accumulator: EMPTY_ACCUMULATOR, rules_version: RULES_VERSION, version: 1, stale: false })), pages: [1],
  };
  const b = {
    context, signedIn: true, missing: false, topUpFails: false,
    events: [] as Record<string, unknown>[], commits: [] as Write[][], contextReads: 0, topUpReads: 0,
    commitError: null as { code: string; message: string } | null,
    contextError: false, loseCommitResponse: false, abortCommit: false,
    async fetch(resource: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const url = new URL(typeof resource === "string" ? resource : resource instanceof URL ? resource.href : resource.url);
      assert.equal(url.origin, "http://supabase.test", "no real database or model is reachable");
      if (url.pathname === "/auth/v1/user") return b.signedIn
        ? Response.json({ id: owner, aud: "authenticated", role: "authenticated", email: "test@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-12-13T00:00:00Z" })
        : Response.json({ message: "signed out" }, { status: 401 });
      if (url.pathname.endsWith("/rpc/slide_flags_context")) {
        b.contextReads++;
        if (b.contextError) throw new TypeError("fetch failed");
        const args = JSON.parse(String(init?.body));
        assert.equal(args.owner, owner, "owner comes from verified auth");
        return Response.json(b.missing ? null : { ...context, existing: b.events.filter((e) => args.event_ids.includes(e.id)) });
      }
      if (url.pathname.endsWith("/rpc/commit_slide_flags")) {
        const args = JSON.parse(String(init?.body));
        b.commits.push(args.writes);
        if (b.commitError) return Response.json(b.commitError, { status: 500 });
        if (b.abortCommit) throw new DOMException("The request timed out", "AbortError");
        b.events.push(...args.writes.map((w: Write) => ({ ...w.event, owner_id: owner })));
        if (b.loseCommitResponse) throw new TypeError("connection lost after COMMIT");
        return new Response(null, { status: 204 });
      }
      if (url.pathname.endsWith("/objectives") || url.pathname.endsWith("/questions")) {
        b.topUpReads++;
        if (b.topUpFails) return Response.json({ message: "queue unavailable" }, { status: 500 });
        // These objectives already have stock: the scheduling helper finishes without model work.
        return Response.json(objectives.map((id) => ({ id, objective_id: id, merged_into: null })));
      }
      throw new Error(`Unexpected request: ${url}`);
    },
    post: (body: unknown = input) => POST(new Request("http://orca.test/api/evidence/slides", { method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify(body) })),
  };
  return b;
}

test("happy path: ten weak spots, one commit, one batch scheduling check, and no-store JSON", async () => backend(async (b) => {
  const res = await b.post();
  assert.equal(res.status, 201);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json() as SlideFlagsReply;
  assert.equal(body.records.length, 10);
  assert.equal(body.replayed, false);
  assert.equal(b.commits.length, 1);
  assert.equal(b.events.length, 10);
  assert.equal(b.contextReads, 1);
  assert.equal(b.topUpReads, 2, "one helper reads objectives and stock once, not once per event");
}));

test("invalid JSON and selections are rejected before any database read", async () => backend(async (b) => {
  const invalid = [null, {}, { ...input, items: [] }, { ...input, items: [...input.items, input.items[0]] }, { ...input, items: Array(1001).fill(input.items[0]) }, { ...input, items: [{ objectiveId: objectives[0], page: 0 }] }];
  for (const body of invalid) assert.equal((await b.post(body)).status, 400);
  assert.equal((await POST(new Request("http://orca.test/api/evidence/slides", { method: "POST", headers: { authorization: "Bearer test-token" }, body: "{" }))).status, 400);
  assert.equal(b.contextReads, 0);
  assert.equal(b.commits.length, 0);
}));

test("signed-out callers and foreign/missing courses cannot commit", async () => backend(async (b) => {
  b.signedIn = false;
  assert.equal((await b.post()).status, 401);
  assert.equal(b.contextReads, 0);
  b.signedIn = true;
  b.missing = true;
  assert.equal((await b.post()).status, 404);
  assert.equal(b.commits.length, 0);
}));

test("missing configuration returns 503 without a network request", async () => backend(async (b) => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  assert.equal((await b.post()).status, 503);
  assert.equal(b.contextReads, 0);
}));

test("one invalid final objective rejects the entire selection before commit", async () => backend(async (b) => {
  const items = [...input.items.slice(0, -1), { objectiveId: stableUuid("foreign-objective"), page: 1 }];
  assert.equal((await b.post({ ...input, items })).status, 400);
  assert.equal(b.commits.length, 0);
  assert.equal(b.events.length, 0);
  assert.equal(b.topUpReads, 0);
}));

for (const failure of [{ code: "57014", message: "canceling statement due to statement timeout" }, { code: "23514", message: "last item violates a check constraint" }]) {
  test(`${failure.code}: failed commit returns retryable JSON and never schedules questions`, async () => backend(async (b) => {
    b.commitError = failure;
    const failed = await b.post();
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error, /Couldn't confirm/);
    assert.equal(b.events.length, 0);
    assert.equal(b.topUpReads, 0);
    b.commitError = null;
    assert.equal((await b.post()).status, 201);
    assert.equal(b.events.length, 10);
  }));
}

test("failed context HTTP request returns 503 without a write", async () => backend(async (b) => {
  b.contextError = true;
  assert.equal((await b.post()).status, 503);
  assert.equal(b.commits.length, 0);
  assert.equal(b.topUpReads, 0);
}));

test("lost HTTP reply after commit: retry returns 200 and never writes a second time", async () => backend(async (b) => {
  b.loseCommitResponse = true;
  assert.equal((await b.post()).status, 503);
  assert.equal(b.events.length, 10, "commit succeeded even though the transport failed");
  b.loseCommitResponse = false;
  const retry = await b.post();
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).replayed, true);
  assert.equal(b.events.length, 10);
  assert.equal(b.commits.length, 1, "retry only discovers the original commit");
}));

test("reusing IDs with a changed selection is refused without writing", async () => backend(async (b) => {
  assert.equal((await b.post()).status, 201);
  const retry = await b.post({ ...input, items: input.items.map((i) => ({ ...i, page: 2 })) });
  assert.equal(retry.status, 409);
  assert.equal(b.commits.length, 1);
}));

for (const code of ["40001", "40P01", "23505"]) {
  test(`${code}: repeated races stop after three atomic attempts`, async () => backend(async (b) => {
    b.commitError = { code, message: "concurrent change" };
    assert.equal((await b.post()).status, 409);
    assert.equal(b.contextReads, 3);
    assert.equal(b.commits.length, 3);
    assert.equal(b.events.length, 0);
    assert.equal(b.topUpReads, 0);
  }));
}

test("newer mastery rules refuse the batch before commit", async () => backend(async (b) => {
  b.context.snapshots[9].rules_version = RULES_VERSION + 1;
  assert.equal((await b.post()).status, 503);
  assert.equal(b.commits.length, 0);
  assert.equal(b.events.length, 0);
}));

test("question scheduling failure cannot undo or misreport a successful save", async () => backend(async (b) => {
  b.topUpFails = true;
  const res = await b.post();
  assert.equal(res.status, 201);
  assert.equal(b.events.length, 10);
  assert.equal((await res.json()).topUpRunId, null);
}));


test("aborted HTTP request before commit can retry the same selection", async () => backend(async (b) => {
  b.abortCommit = true;
  assert.equal((await b.post()).status, 503);
  assert.equal(b.events.length, 0);
  assert.equal(b.topUpReads, 0);
  b.abortCommit = false;
  assert.equal((await b.post()).status, 201);
  assert.equal(b.events.length, 10);
}));
