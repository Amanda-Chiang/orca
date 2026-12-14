# MCP catalog releases

The runtime contract comes from the final `TOOLS` export in `src/lib/connector/mcp.ts`.
It includes `chatId` on every tool. Never register the intermediate tool definitions or copy a
subset of tools/arguments into a client configuration. Custom ChatGPT MCP connections discover
the catalog directly from their server URL; there is no separate Orca plugin manifest in this repo.

## Change and test a tool

1. Update its advertised schema, dispatch and implementation together. Add a step to the existing
   `scripts/check-connector.ts` flow that calls the tool and reads back its effect. Include nested
   argument changes, clearing/inheritance, and relevant refusals.
2. Run `npm run update:connector-contract` and review `docs/mcp-contract.json`. It contains the
   complete static tool schemas/descriptions, instructions, server version and prompts. Commit it
   with the change; do not regenerate it automatically in CI.
3. Run `npm run check:connector-contract`, `npm test`, and `npm run check:connector` against the
   local Supabase stack. The HTTP suite checks authenticated discovery before exercising tools.
   CI runs both the artifact and HTTP checks.

The comparator checks full schemas, including nested properties, required arguments, enums and
constraints. Only the server's known course-name prefix is ignored in personalized descriptions
and instructions. Reports contain difference paths, never received descriptions or student data.

## Production setup and verification

Create an empty dedicated test account and a named connector link in its Settings → Connections.
Store only the final token component of that link as the GitHub Actions secret `ORCA_MCP_CHECK_TOKEN`.
Set the repository variable `ORCA_MCP_ORIGIN` to the canonical HTTPS origin (for example
`https://orca.us.com`), without a path. Never commit or print the link or token.

Deploy checks these settings before migrations or publication. It pins the automatic release to
the CI-approved commit, then verifies production after Vercel deploys. Successful MCP responses
include `X-Orca-Release` (source commit, `local` in development) and `X-Orca-Catalog-SHA256` (the
static contract fingerprint). A local manual verification uses:

```sh
# Supply the token through your secret manager/environment; never put it on the command line.
export ORCA_MCP_ORIGIN=https://orca.us.com
export ORCA_EXPECTED_RELEASE=<full-source-commit-from-deployment>
npm run check:connector-discovery
```

The check sends only `initialize`, `tools/list` and `prompts/list`. It does not call study tools,
create chats, or write course data. Authentication housekeeping and request logs may update.
Transport failures and old-release responses retry for at most two minutes. Auth failures and
contract mismatches on the expected release fail immediately. Failure marks release verification
red; it does not roll back database migrations. The Actions summary distinguishes production
verification from client discovery verification.

## Refresh and verify ChatGPT discovery

For each catalog-changing release:

1. First obtain a passing production check. If production is stale, fix deployment before changing
   the ChatGPT connection.
2. Refresh the existing custom MCP connection using ChatGPT's available connection controls. If
   there is no refresh control, reconnect the same endpoint. Treat its URL as a credential.
3. Open a fresh conversation and inspect its imported Orca tools and argument schemas. Verify the
   whole catalog, especially newly changed tools/arguments. The baseline regression includes
   `set_chat_course`, `record_assessment`, `chat_recap`, `add_weak_spots`, `calendar`, `edit_topics`,
   `edit_objectives`, `study_timer`, `send_feedback`, `orca_help`; `chatId` on every tool;
   `set_course.review`; `set_preferences.reviewDefaults`; and `add_material.pages`.
4. When the client supports a full export, normalize it to the same shape as `docs/mcp-contract.json`
   (`serverInfo`, `instructions`, `tools`, `prompts`) and run
   `npm run check:connector-discovery -- --client /private/tmp/client-contract.json`.
   This command makes no network requests. Do not commit personalized exports.
5. Record client name, verification date, deployed release and catalog fingerprint in the release/PR
   notes. If only tool names or partial schemas can be inspected, record the unverified fields and
   manually check changed arguments. Do not label a partial inspection as full parity.

There is no supported client-refresh API available to this project. A green server check cannot
prove that an existing ChatGPT conversation refreshed its cached definitions. Do not change
`listChanged` to true without implementing the corresponding MCP notification stream.
