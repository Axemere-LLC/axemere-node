import Anthropic from "@anthropic-ai/sdk";
import { AiGatewayConfig, PLACEHOLDER_API_KEY, aiGatewayHeaders } from "@axemere/gateway";

export { AiGatewayConfig };

/**
 * Creates an Anthropic client pre-configured to route through the Axemere AI Gateway.
 *
 * The returned client is a standard Anthropic instance — use it exactly as you would
 * the official @anthropic-ai/sdk package. All requests are proxied through the gateway,
 * which applies policy, budgets, and records usage.
 *
 * Uses header-based routing (`X-MVGC-Target-Host` + the gateway's own URL), matching
 * `azureOpenAIClient()`/`genaiClient()` and the Python SDK's Anthropic wrapper — not
 * `cfg.proxyUrl()`, which has no way to carry attribution labels and previously meant
 * this client sent no workload/project/account/customer/label attribution at all.
 *
 * @param config - AiGatewayConfig instance (reads env vars if omitted).
 * @param options - Additional Anthropic constructor options (merged after gateway defaults).
 */
export function anthropicClient(
    config?: AiGatewayConfig,
    options?: ConstructorParameters<typeof Anthropic>[0],
): Anthropic {
    const cfg = config ?? new AiGatewayConfig();
    const headers = aiGatewayHeaders(cfg, { targetHost: "api.anthropic.com" });

    // Use the environment's native fetch when available (Node.js ≥18) rather than
    // the node-fetch polyfill bundled with the SDK. node-fetch v2 emits "Premature
    // close" on streaming responses when the socket close event races the data-
    // listener teardown; native fetch does not have this bug.
    // Extract the Fetch type from Anthropic's constructor params to avoid the
    // URL-in-input-union mismatch between Node's global fetch type and the SDK's Fetch type.
    type AnthropicFetch = NonNullable<ConstructorParameters<typeof Anthropic>[0]>["fetch"];
    const nativeFetch: AnthropicFetch | undefined = typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis) as unknown as AnthropicFetch
        : undefined;

    return new Anthropic({
        baseURL: cfg.gateway_url,
        apiKey: PLACEHOLDER_API_KEY,
        ...(nativeFetch ? { fetch: nativeFetch } : {}),
        ...options,
        // Computed after ...options (not before) so a caller-supplied
        // defaultHeaders merges with the gateway's attribution headers
        // instead of silently replacing them outright.
        defaultHeaders: { ...headers, ...(options?.defaultHeaders as Record<string, string> | undefined) },
    });
}
