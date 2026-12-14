<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## Feature map

`docs/FEATURE-MAP.md` is the shared product guide for people and the MCP `orca_help` tool.
Keep it at most 800 words, in its existing four sections. Update it when a user-facing capability
or journey changes. Edit an existing entry before adding one. Use short, plain wording.
For each connection, state its main capabilities and when to use it.
Exclude implementation details, change history, roadmap items, and repeated explanations.
Link to detailed docs instead of expanding the guide. Run `npm run check:feature-map` after edits.

## MCP contract

When changing MCP tools, parameter schemas, descriptions, server instructions, version, or prompts,
follow `docs/MCP-RELEASE.md`. Keep the advertised schema, dispatcher, and implementation aligned;
extend the connector HTTP flow to verify discovery and the resulting behavior. Run
`npm run update:connector-contract`, review the generated `docs/mcp-contract.json` diff, and commit
it with the change. Never edit the generated contract by hand. Run `npm run check:connector-contract`
and the relevant connector tests. Update the feature map too when the user-facing capability changes.
