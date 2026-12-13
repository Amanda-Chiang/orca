# Named AI connector links (design, 2026-11-30)

Owner's request: a student can have any number of connector links (one for Claude, one for ChatGPT, …),
each with a name they type, listed in the AI connector tile in place of the link itself (as API keys
are listed), each disconnected on its own. Disconnecting is a soft delete.

## Why

Today `connector_tokens` has `owner_id` as its primary key: one link per student. The link is shown
once (only its sha256 is stored), so a student who set up ChatGPT and later wants Claude, without a
copy of the link, must click "Make a new link", which silently breaks ChatGPT. Nothing outside the
token plumbing depends on there being one link: the MCP route turns a token into a student id and
everything after (evidence `source: "connector"`, sessions `connector:<day>`, the rate limit, every
tool) keys off the student.

## Decisions (owner, 2026-11-30)

- **No cap** on the number of links.
- **Disconnected links are hidden** from the list. The row stays with `disconnected_at` set (audit);
  its hash never authenticates again.
- **Names are required and unique** among the student's active links, case-insensitive, 1–40
  characters after trimming. A disconnected link's name can be reused.
- **The input stops at 40 characters** (`maxLength={40}`: typing past 40 does nothing, a paste is
  cut). The server refuses longer names anyway.
- **Links can be renamed.**
- **A link that exists today is named "Unnamed"** and keeps working; the student can rename it.

## Data

Migration `20261130090000_connector_links.sql` (after the newest, `20261129090000`):

- `connector_tokens` gains `id uuid not null default gen_random_uuid()`, `name text`,
  `disconnected_at timestamptz`.
- Backfill `name = 'Unnamed'`; then `name not null`, check `char_length(name) between 1 and 40 and
  name = btrim(name)`.
- Primary key moves from `owner_id` to `id`; `owner_id` is re-asserted `not null` (it stays `references
  auth.users on delete cascade`), with an index.
- `token_hash` stays `unique` (disconnected rows included: a hash is never reused).
- Unique index `(owner_id, lower(name)) where disconnected_at is null`.
- RLS unchanged: service role only, no policies.
- `admin_users()` (defined only in `20261110120000_admin.sql`) is recreated whole with `create or
  replace`, keeping `security definer set search_path = ''` and its revoke, with `exists (… where t.owner_id = p.owner_id and t.disconnected_at
  is null)`.
- `database.types.ts` regenerated.

**Deploy and rollback.** The Deploy workflow pushes migrations before the code, so for the minutes
between them the old `upsert` (no name) fails and "Connect your AI" answers 500; existing links keep
working. Rolling the code back after this migration is unsafe: the old `.maybeSingle()` errors once a
student has two links, and the old `studentForToken` ignores `disconnected_at`, so disconnected links
would work again. Roll forward instead.

## Server (`src/lib/server/connector.ts`)

- `listConnectorLinks(db, ownerId)` → `ConnectorLink[]` (`id`, `name`, `createdAt`, `lastUsedAt`),
  active only, newest first.
- `createConnectorLink(db, ownerId, name)` → `{ link, token }`; a taken name throws
  `LinkNameTakenError`, only for a `23505` that names the partial index
  `connector_tokens_owner_name_active` (any other violation, such as `token_hash`, rethrows), so two tabs
  racing get one link and a 409, never two of the same name.
- `renameConnectorLink(db, ownerId, id, name)` → the link; unknown id, another student's id or a
  disconnected link → `null` (404); taken name → `LinkNameTakenError`.
- `disconnectConnectorLink(db, ownerId, id)` sets `disconnected_at = now()` where owner, id and
  `disconnected_at is null`; nothing updated → `false` (404, so disconnecting twice is a 404).
- `studentForToken` matches `token_hash` and `disconnected_at is null`, returns `{ id, linkId }`, and
  stamps `last_used_at` on that link's `id` only (a failed stamp is logged, not thrown).
- `connectorStatus`, `createConnectorToken` and `revokeConnectorToken` are replaced by the above.

Pure `src/lib/connector/link-name.ts`: `LINK_NAME_MAX = 40`, `parseLinkName(raw)` →
`{ name } | { error }` (trims; refuses non-strings, empty, over 40, control characters).

## Routes

- `GET /api/connector` → `{ connected: links.length > 0, links }`. `connected` stays because
  `useConnectorStatus` (`src/components/course/useCram.ts`) reads it for `CramBanner` and the cram page
  ("Connect Claude" until a link exists).
- `POST /api/connector { name }` → 201 `{ link, url }` (the URL only this once); 400 `bad-name`;
  409 `name-taken`; 503 when the link origin can't be built.
- `PATCH /api/connector/[id] { name }` → 200 `{ link }`; 400 `bad-name`; 404 `no-link` (also a
  non-UUID id, as `/api/courses/[id]` does); 409 `name-taken`.
- `DELETE /api/connector/[id]` → 200 `{ disconnected: true }`; 404 `no-link`.
- The old `DELETE /api/connector` (revoke everything) is removed.
- Signed out: 401 from `forStudent`, as every student route.
- Each route writes one `requestLog` line (`connector.list`, `connector.create`, `connector.rename`,
  `connector.disconnect`) with `studentId`, the link id, `status`, `reason` on refusals, and
  `ms_<step>` around the database calls. Never the name or the token or URL.
- `/api/mcp/[token]` gains its log line (it had none): `connector.call` with `studentId`, `linkId`,
  the JSON-RPC `method` and tool name, and `reason` on refusals (`bad-token`, `rate-limited`,
  `bad-json`). Never the token.

## UI (`src/components/settings/ClaudeConnector.tsx`)

Inside the AI connector `ConnectionTile` (the 2×2 grid on Settings → Connections must not grow):

- Status: "N links" (or "1 link"), or "Not connected."
- The list sits under the status and scrolls vertically inside the tile (`max-h` two or three rows,
  whichever keeps Settings → Connections inside 1280×680 with no page scroll, checked by hand;
  `overflow-y-auto`); `data-part="connector-links"`, one `connector-link[data-id]` per row.
- A row: the name, "Last used Nov 28" or "Not used yet", Rename and Disconnect.
  - Rename turns the name into a field (`maxLength={40}`), saved on Enter or Save, Escape cancels; a
    taken name shows "You already have a link called that." on the row.
  - Disconnect shows the inline confirm on that row only ("Disconnect <name>? It stops working at
    once." / Yes, disconnect / Keep it).
- Actions: **New link** (`connector-create`) opens the `SetupDialog` (its own open state: today it
  opens on `url !== null`): a name field (`maxLength={40}`,
  `connector-name`) and Create. On success the dialog shows the URL once with the Claude and ChatGPT
  steps (as today) and the new row appears in the list. The URL is never shown again; the list shows
  only names.

## Tests

Per `docs/TESTING.md`, the lowest layer that sees each thing:

- **Unit** `tests/connector/link-name.test.ts`: trims; refuses empty, whitespace-only, 41 characters,
  control characters, non-strings; accepts exactly 40.
- **pgTAP** `supabase/tests/15_connector.test.sql` (existing inserts gain `name`, the "one token per
  student" assertion is inverted, `plan()` recounted): two links for one student; a duplicate active name
  refused regardless of case; the same name allowed once the first is disconnected; hashes unique
  across disconnected rows; the student's own session sees no rows; a 41-character or padded name
  refused.
- **Route** `tests/server/connector-route.test.ts`: a `bad-name` refusal (41 characters, no database
  reached) logs `reason: "bad-name"` and not the name, as `tests/server/evidence-route.test.ts` does.
  `name-taken` is covered over HTTP in `check:connector` (a stubbed 23505 wouldn't count, TESTING.md §4).
- **`check:connector`** section 1 (HTTP, real Supabase), extended:
  1. Make "Claude" and "ChatGPT": both answer `initialize` on `/api/mcp`; only hashes are stored.
  2. A second "claude" → 409; a blank name → 400; a 41-character name → 400.
  3. Rename "ChatGPT" → "ChatGPT work"; rename it to "Claude" → 409.
  4. Calling one link moves only its `last_used_at`.
  5. Disconnect "Claude": its link → 401, "ChatGPT work" still answers; the list leaves it out; the row
     still exists with `disconnected_at` set.
  6. Disconnect "Claude" again → 404; rename it → 404.
  7. Another student's disconnect or rename of A's link → 404 and changes nothing.
  8. Signed out → 401 on list, create, rename, disconnect.
  9. A new link named "Claude" can be made again and works; the old "Claude" link still doesn't.
  10. Disconnect every link: status is empty, every link 401.
- **e2e** `e2e/connector.spec.ts`: make two named links in the UI; the list shows the names and never
  a URL; the name field stops at 40 characters; rename one; disconnect one (cancel first, then yes)
  and the other stays. Updates the spec's existing lookups, which already fail on `main` since the
  status moved into the Connections tile (2026-11-27).

- **Callers updated:** `mintLink` in `scripts/check-connector.ts` takes a name (distinct per call);
  `scripts/check-routes.ts` signed-out checks use `POST { name }`, `PATCH` and `DELETE
  /api/connector/<uuid>` (the bare `DELETE` is gone); `e2e/cram-immersive.spec.ts:157` posts a name.

## Docs touched

`CLAUDE.md` (the connector token sentence), `docs/SETUP-HOSTED.md` §8 (named links; also its stale
"five tools"), and a status note in `docs/superpowers/plans/2026-10-27-activity-logs-soft-delete.md`
(connector rows are now soft-deleted, not deleted, on Disconnect).
