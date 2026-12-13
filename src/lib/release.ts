/**
 * The commit this build was deployed from, or null (local, CI, tests). The Deploy workflow rewrites
 * this file in its working tree right before each deploy (never committed), so a log row can say
 * which deploy it came from (2026-11-30, docs/superpowers/specs/2026-11-30-admin-logs-design.md).
 */
export const RELEASE: string | null = null;
