import test from "node:test";
import assert from "node:assert/strict";
import { materialFacts, priorRunStatus } from "../../src/lib/server/process-log.ts";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";

/** PATCH /api/materials/[id] refuses a body without a name before any database read, and the refusal stores its reason. */
test("a rename without a name is refused with its reason on the stored row", async () => {
  const saved = { ...process.env };
  const fetchWas = globalThis.fetch;
  const student = "10000000-0000-4000-8000-000000000002";
  const material = "20000000-0000-4000-8000-000000000002";
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "http://supabase.test", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", SUPABASE_SECRET_KEY: "sb_secret_test" });
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/auth\/v1\/user$/.test(url)) return Response.json({ id: student, aud: "authenticated", role: "authenticated", email: "s@orca.test", app_metadata: {}, user_metadata: {}, created_at: "2026-11-10T00:00:00Z" });
    throw new Error(`reached the database: ${url}`);
  }) as typeof fetch;
  const warnWas = console.warn;
  const lines: string[] = [];
  console.warn = (line: string) => void lines.push(line);
  const marker = "MARKER-9d2e-not-logged";
  try {
    const { PATCH } = await import("../../src/app/api/materials/[id]/route.ts");
    takeBufferedLogs();
    const res = await PATCH(new Request(`http://orca.test/api/materials/${material}`, { method: "PATCH", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ name: 7, note: marker }) }), { params: Promise.resolve({ id: material }) });
    assert.equal(res.status, 400);
    const rows = takeBufferedLogs();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, "material.rename");
    assert.equal(rows[0].reason, "invalid");
    assert.equal(rows[0].metadata.request?.route, "/api/materials/[id]");
    assert.ok(!JSON.stringify(rows).includes(marker), "no stored row holds what the body said");
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes(marker), "the stdout line holds nothing the body said");
  } finally {
    console.warn = warnWas;
    globalThis.fetch = fetchWas;
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

/** The reads that only name the process route's log line answer "unknown" on an error or a throw, never an exception. */
test("the process route's logging reads never throw", async () => {
  const failing = (mode: "error" | "throw") => {
    const chain: unknown = new Proxy(() => undefined, {
      get: (_t, prop) => (prop === "maybeSingle" ? () => (mode === "throw" ? Promise.reject(new Error("down")) : Promise.resolve({ data: null, error: { message: "down" } })) : () => chain),
    });
    return { from: () => chain } as never;
  };
  for (const mode of ["error", "throw"] as const) {
    assert.deepEqual(await priorRunStatus(failing(mode), "o", "m"), { known: false });
    assert.equal(await materialFacts(failing(mode), "o", "m"), null);
  }
});
