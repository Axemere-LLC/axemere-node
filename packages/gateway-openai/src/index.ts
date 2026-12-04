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
 * @param config - AiGatewayConfig instance (reads env vars if omitted).
 * @param options - Additional OpenAI constructor options (merged after gateway defaults).
 */
export function openaiClient(
    config?: AiGatewayConfig,
    options?: ConstructorParameters<typeof OpenAI>[0],
): OpenAI {
    const cfg = config ?? new AiGatewayConfig();
    return new OpenAI({
        baseURL: cfg.proxyUrl("openai") + "v1/",
        apiKey: cfg.gateway_token || "axemere-gateway",
        ...options,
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
        defaultHeaders: headers,
        ...options,
    });
}
