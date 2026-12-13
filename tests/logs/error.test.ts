import test from "node:test";
import assert from "node:assert/strict";
import { errorDetail, errorFields } from "../../src/lib/logs/error.ts";

test("an Error keeps its whole message and stack, and its cause chain to five levels", () => {
  const long = "x".repeat(5_000);
  let e: Error = new Error("root");
  for (let i = 0; i < 7; i += 1) e = new Error(`level ${i}`, { cause: e });
  const top = new TypeError(long, { cause: e });
  const d = errorDetail(top);
  assert.equal(d.name, "TypeError");
  assert.equal(d.message.length, 5_000, "never cut");
  assert.ok(d.stack?.includes("TypeError"));
  let depth = 0;
  let c = d.cause;
  while (c && !Array.isArray(c)) { depth += 1; c = c.cause; }
  assert.equal(depth, 5, "a depth cap, not a length cap");
});

test("a PostgrestError-shaped object keeps code, details and hint", () => {
  const d = errorDetail({ message: "duplicate key", code: "23505", details: "Key (id)=(1) exists.", hint: null });
  assert.deepEqual([d.name, d.message, d.code, d.details, d.hint, d.stack], ["object", "duplicate key", "23505", "Key (id)=(1) exists.", null, null]);
});

test("strings, null, undefined, circular objects and BigInt never throw", () => {
  assert.deepEqual([errorDetail("boom").name, errorDetail("boom").message], ["string", "boom"]);
  assert.deepEqual([errorDetail(null).name, errorDetail(null).message], ["null", "null"]);
  assert.deepEqual([errorDetail(undefined).name, errorDetail(undefined).message], ["undefined", "undefined"]);
  const circular: Record<string, unknown> = { a: 1 };
  circular.self = circular;
  assert.equal(errorDetail(circular).message, "[object Object]");
  assert.equal(errorDetail({ n: BigInt(10) }).message, "[object Object]");
});

test("an AggregateError lists its errors", () => {
  const d = errorDetail(new AggregateError([new Error("a"), "b"], "both"));
  assert.ok(Array.isArray(d.cause));
  assert.deepEqual((d.cause as { message: string }[]).map((x) => x.message), ["a", "b"]);
});

test("errorFields is the flat stdout form, uncut", () => {
  const f = errorFields(new RangeError("y".repeat(900)));
  assert.equal(f.errorName, "RangeError");
  assert.equal(f.error.length, 900);
  assert.equal(typeof f.stack, "string");
  assert.deepEqual(errorFields("plain"), { error: "plain", errorName: "string" });
});

test("unprintable values never throw", () => {
  const d1 = errorDetail(Object.create(null));
  assert.equal(d1.message, "[unprintable]");
  const d2 = errorDetail({ toString() { throw new Error("no"); } });
  assert.equal(d2.message, "[unprintable]");
  assert.equal(errorDetail({ get message(): string { throw new Error("no"); } }).name, "unknown");
});

test("NUL and lone surrogates are made storable in message, stack, details and hint (nothing cut)", () => {
  const e = Object.assign(new Error("a\u0000b\uD800c"), { details: "d\u0000", hint: "\uDC00h" });
  e.stack = "s\u0000t";
  const d = errorDetail(e);
  assert.equal(d.message, "a\\u0000b\uFFFDc");
  assert.equal(d.stack, "s\\u0000t");
  assert.equal(d.details, "d\\u0000");
  assert.equal(d.hint, "\uFFFDh");
  assert.doesNotThrow(() => JSON.stringify(d));
  assert.equal(errorFields(new Error("x\u0000")).error, "x\\u0000");
});

test("a plain object keeps its own name when it has one", () => {
  assert.equal(errorDetail({ name: "JobFailed", message: "m" }).name, "JobFailed");
  assert.equal(errorDetail({ name: 3, message: "m" }).name, "object");
});

test("a constraint error's quoted row (what the student wrote) is redacted from the stored details", () => {
  const pg = { name: "PostgrestError", code: "23514", message: 'new row for relation "material_pages" violates check constraint "material_pages_n_check"', details: "Failing row contains (a1, m1, 0, Amdahl's law and my private notes, text).", hint: null };
  const d = errorDetail(pg);
  assert.equal(d.details, "Failing row contains (redacted)");
  assert.equal(d.code, "23514");
  assert.match(d.message, /violates check constraint/, "the message still says which constraint");
  assert.equal(errorDetail({ ...pg, details: "Key (id)=(x) already exists." }).details, "Key (id)=(x) already exists.", "other details are kept");
});
