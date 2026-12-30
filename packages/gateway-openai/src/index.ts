import OpenAI, { AzureOpenAI } from "openai";
import type { AzureClientOptions } from "openai";
import { AiGatewayConfig, PLACEHOLDER_API_KEY, aiGatewayHeaders } from "@axemere/gateway";

export { AiGatewayConfig };
export { AzureOpenAI };

/**
 * Creates an OpenAI client pre-configured to route through the Axemere AI Gateway.
 *
 * The returned client is a standard OpenAI instance — use it exactly as you would
 * the official openai package. All requests are proxied through the gateway, which
 * applies policy, budgets, and records usage.
 *
 * Uses header-based routing (`X-MVGC-Target-Host` + the gateway's own URL), matching
 * `azureOpenAIClient()`/`genaiClient()` — not `cfg.proxyUrl()`, which has no way to
 * carry attribution labels and previously meant this client sent no
 * workload/project/account/customer/label attribution at all.
 *
 * @param config - AiGatewayConfig instance (reads env vars if omitted).
 * @param options - Additional OpenAI constructor options (merged after gateway defaults).
 */
export function openaiClient(
    config?: AiGatewayConfig,
    options?: ConstructorParameters<typeof OpenAI>[0],
): OpenAI {
    const cfg = config ?? new AiGatewayConfig();
    const headers = aiGatewayHeaders(cfg, { targetHost: "api.openai.com" });
    return new OpenAI({
        baseURL: cfg.gateway_url + "/v1",
        apiKey: PLACEHOLDER_API_KEY,
        ...options,
        // Computed after ...options (not before) so a caller-supplied
        // defaultHeaders merges with the gateway's attribution headers
        // instead of silently replacing them outright.
        defaultHeaders: { ...headers, ...(options?.defaultHeaders as Record<string, string> | undefined) },
    });
}

// Every Azure OpenAI customer gets a unique subdomain, so there is no single
// static host to put in the provider registry — unlike openai/anthropic/gemini,
// /proxy/azure_openai/ is NOT a supported routing prefix (the gateway returns a
// 400 directing callers here instead). The gateway needs the real hostname via
// X-MVGC-Target-Host, set below from AXEMERE_AZURE_ENDPOINT or azureTargetHost.
function extractAzureHostname(endpoint: string): string {
    if (!endpoint) return "";
    const withoutScheme = endpoint.includes("://") ? endpoint.split("://")[1] : endpoint;
    return withoutScheme.split("/")[0];
}

/**
 * Creates an AzureOpenAI client pre-configured to route through the Axemere AI Gateway.
 *
 * The returned client is a standard AzureOpenAI instance — use it exactly as you would
 * the official openai package's AzureOpenAI. Requests are sent to the gateway's own
 * URL (not a /proxy/azure_openai/ prefix — see above), which forwards them to the
 * endpoint named by X-MVGC-Target-Host.
 *
 * @param config - AiGatewayConfig instance (reads env vars if omitted).
 * @param azureTargetHost - Azure resource hostname (e.g. "myresource.openai.azure.com").
 *   Falls back to AXEMERE_AZURE_ENDPOINT if omitted.
 * @param options - Additional AzureOpenAI constructor options (merged after gateway defaults).
 */
export function azureOpenAIClient(
    config?: AiGatewayConfig,
    azureTargetHost?: string,
    options?: AzureClientOptions,
): AzureOpenAI {
    const cfg = config ?? new AiGatewayConfig();
    const targetHost = extractAzureHostname(
        azureTargetHost || process.env["AXEMERE_AZURE_ENDPOINT"] || "",
    );
    const headers = aiGatewayHeaders(cfg, { targetHost: targetHost || "openai.azure.com" });

    return new AzureOpenAI({
        endpoint: cfg.gateway_url,
        apiKey: PLACEHOLDER_API_KEY,
        apiVersion: "2024-06-01",
        ...options,
        // Computed after ...options (not before) so a caller-supplied
        // defaultHeaders merges with the gateway's attribution headers
        // instead of silently replacing them outright (axemere-sdks#42).
        defaultHeaders: { ...headers, ...(options?.defaultHeaders as Record<string, string> | undefined) },
    });
}
