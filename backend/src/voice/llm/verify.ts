import { assertPublicHttpsUrl } from "../../utils/publicUrl.js";

// Publish-time LLM probe: a stored agent whose LLM cannot answer is mute after
// its greeting, so a failed probe must surface as a loud publish error.
export type LlmEntry = { base_url: string; model: string; api_key: string };

// Exact hosts of the AssemblyAI LLM Gateway (US + EU). Everything else is a
// custom OpenAI-compatible provider and uses Bearer auth.
const AAI_GATEWAY_HOSTS = new Set(["llm-gateway.assemblyai.com", "llm-gateway.eu.assemblyai.com"]);
export function isAaiGateway(baseUrl: string): boolean {
  try {
    return AAI_GATEWAY_HOSTS.has(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export async function verifyGatewayLlmAccess(
  llm: LlmEntry[],
  publicUrlCheck: (url: string) => Promise<void> = assertPublicHttpsUrl,
): Promise<void> {
  // Probe every supplied entry: a configured fallback that the account cannot
  // use would otherwise fail only mid-call, after the primary had gone mute.
  for (const entry of llm) {
    const gateway = isAaiGateway(entry.base_url);
    if (!gateway) await publicUrlCheck(entry.base_url);
    const auth = gateway ? entry.api_key : `Bearer ${entry.api_key}`;
    let res: Response;
    try {
      res = await fetch(`${entry.base_url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({
          model: entry.model,
          messages: [{ role: "user", content: "ok" }],
          max_tokens: 5,
        }),
        // user-controlled URL: never follow a redirect (SSRF into the private network)
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new Error(
        `${gateway ? "LLM Gateway" : "Custom LLM"} probe for model "${entry.model}" failed to reach ${entry.base_url}: ${String((err as Error)?.message ?? err)}`,
      );
    }
    if (res.ok) continue;
    const txt = await res.text().catch(() => "");
    if (gateway) {
      throw new Error(
        `AssemblyAI account has no usable access to LLM Gateway model "${entry.model}" ` +
          `(probe ${res.status}: ${txt.slice(0, 200)}). ` +
          `Check the billing plan (Gateway is unavailable on free accounts), ` +
          `Data Controls opt-ins, and that the API key region matches ${entry.base_url}. ` +
          `The agent would otherwise be mute after its greeting.`,
      );
    }
    throw new Error(
      `Custom LLM probe for model "${entry.model}" failed against ${entry.base_url} ` +
        `(probe ${res.status}: ${txt.slice(0, 200)}). ` +
        `Check the provider API key, model id and base URL. ` +
        `The agent would otherwise be mute after its greeting.`,
    );
  }
}
