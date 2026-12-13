import test from "node:test";
import assert from "node:assert/strict";
import { makeThumbnails } from "../../src/lib/server/thumbnails.ts";
import { takeBufferedLogs } from "../../src/lib/server/log.ts";
import { fakeDb } from "../support/fake-db.ts";
import type { OrcaSupabase } from "../../src/lib/supabase/server.ts";

// Upload processing detects the bytes and stores the real MIME. A misleading filename must
// not make thumbnail generation send a valid Word document to a PDF renderer.
test("a Word document named .pdf skips PDF thumbnails without logging a rendering failure", async () => {
  takeBufferedLogs();
  let storageReads = 0;
  const db = {
    ...fakeDb({ materials: [{
      id: "material", owner_id: "student", filename: "notes.pdf",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      storage_path: "student/material", content_hash: "hash",
    }] }),
    storage: { from: () => { storageReads++; throw new Error("This is a Word document"); } },
  };
  await makeThumbnails(db as unknown as OrcaSupabase, "student", "material");
  assert.equal(storageReads, 0);
  assert.deepEqual(takeBufferedLogs(), []);
});
