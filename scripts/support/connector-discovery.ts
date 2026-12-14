import { CATALOG_SHA256, CONNECTOR_CONTRACT, compareContract } from "../../src/lib/connector/contract.ts";

export interface DiscoveryConfig {
  origin: string;
  token: string;
  release: string;
}

/** Fail before deploying, without printing credentials or accepting a credential-bearing URL. */
export function discoveryConfig(env: Record<string, string | undefined>): DiscoveryConfig {
  const token = env.ORCA_MCP_CHECK_TOKEN;
  const release = env.ORCA_EXPECTED_RELEASE;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("ORCA_MCP_CHECK_TOKEN must be a dedicated connector token (not its URL).");
  if (!release || !/^[a-f0-9]{7,40}$/.test(release)) throw new Error("ORCA_EXPECTED_RELEASE must identify the deployed commit.");
  let url: URL;
  try { url = new URL(env.ORCA_MCP_ORIGIN ?? ""); } catch { throw new Error("ORCA_MCP_ORIGIN must be the canonical HTTPS production origin."); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("ORCA_MCP_ORIGIN must be an HTTPS origin with no credentials, path, query or fragment.");
  }
  return { origin: url.origin, token, release };
}

class RetryDiscovery extends Error {}
const record = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Discovery only: never tools/call, course_state, or any study-data write. */
export async function verifyDiscovery(config: DiscoveryConfig, options: {
  fetch?: typeof fetch;
  timeoutMs?: number;
  pause?: (ms: number) => Promise<void>;
} = {}): Promise<{ release: string; fingerprint: string; tools: number }> {
  const request = options.fetch ?? fetch;
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  const pause = options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let reason = "discovery unavailable";
  do {
    try {
      const results: Record<string, Record<string, unknown>> = {};
      for (const [i, method] of ["initialize", "tools/list", "prompts/list"].entries()) {
        let response: Response;
        try {
          response = await request(`${config.origin}/api/mcp/${config.token}`, {
            method: "POST", redirect: "error", cache: "no-store",
            signal: AbortSignal.timeout(Math.max(1, Math.min(15_000, deadline - Date.now()))),
            headers: { "content-type": "application/json", accept: "application/json", "user-agent": "orca-catalog-check" },
            body: JSON.stringify({ jsonrpc: "2.0", id: i + 1, method, ...(method === "initialize" ? { params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "orca-catalog-check", version: "1" } } } : {}) }),
          });
        } catch { throw new RetryDiscovery("transport failure"); }
        if (response.status === 401 || response.status === 403) throw new Error("MCP discovery authentication failed; check the dedicated connector token.");
        if (response.status === 429 || response.status >= 500) throw new RetryDiscovery(`HTTP ${response.status}`);
        if (!response.ok) throw new Error(`MCP discovery failed: HTTP ${response.status}.`);
        if (response.headers.get("x-orca-release") !== config.release) throw new RetryDiscovery("production has not served the expected release yet");
        if (response.headers.get("x-orca-catalog-sha256") !== CATALOG_SHA256) throw new Error("MCP catalog fingerprint differs on the expected release.");
        let raw: unknown;
        try { raw = await response.json(); } catch { throw new Error(`MCP ${method} returned invalid JSON.`); }
        if (!record(raw) || raw.jsonrpc !== "2.0" || raw.id !== i + 1 || !record(raw.result) || raw.error) throw new Error(`MCP ${method} returned an invalid RPC result.`);
        if (raw.result.nextCursor !== undefined) throw new Error(`MCP ${method} unexpectedly paginates the catalog.`);
        results[method] = raw.result;
      }
      const differences = compareContract(CONNECTOR_CONTRACT, {
        serverInfo: results.initialize.serverInfo, instructions: results.initialize.instructions,
        tools: results["tools/list"].tools, prompts: results["prompts/list"].prompts,
      });
      if (differences.length) throw new Error(`MCP production contract mismatch:\n${differences.join("\n")}`);
      return { release: config.release, fingerprint: CATALOG_SHA256, tools: CONNECTOR_CONTRACT.tools.length };
    } catch (error) {
      if (!(error instanceof RetryDiscovery)) throw error;
      reason = error.message;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await pause(Math.min(5_000, remaining));
  } while (Date.now() < deadline);
  throw new Error(`MCP production verification timed out: ${reason}.`);
}
