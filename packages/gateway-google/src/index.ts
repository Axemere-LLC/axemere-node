import { GoogleGenAI } from "@google/genai";
import type { Fetch } from "@google/genai";
import { AiGatewayConfig, PLACEHOLDER_API_KEY, aiGatewayHeaders } from "@axemere/gateway";

export { AiGatewayConfig };

// The underlying SDK unconditionally sets "x-goog-api-key" from the apiKey
// constructor arg on every request, with no public way to remove or
// override it via headers (unlike other provider SDKs, Google's considers
// it a reserved header). If the placeholder key reaches the gateway in that
// header, the gateway treats it as a BYOK (bring-your-own-key) declaration
// and forwards it to Google verbatim — which Google then rejects as an
// invalid key. Stripping it here, via the SDK's own httpOptions.fetch hook,
// is what lets the gateway fall back to injecting its own managed
// credential instead.
function stripGoogApiKeyFetch(): Fetch {
    return async (input, init) => {
        if (init?.headers) {
            const headers = new Headers(init.headers);
            headers.delete("x-goog-api-key");
            init = { ...init, headers };
        }
        return fetch(input, init);
    };
}

/**
 * Creates a GoogleGenAI client pre-configured to route through the Axemere AI Gateway.
 *
 * The returned client is a standard GoogleGenAI instance — use it exactly as you would
 * the official @google/genai package. All requests are proxied through the gateway,
 * which applies policy, budgets, and records usage.
 *
 * @param config - AiGatewayConfig instance (reads env vars if omitted).
 * @returns A GoogleGenAI instance with gateway routing applied to every request.
 *
 * @example
 * ```ts
 * const ai = genaiClient(new AiGatewayConfig());
 * const response = await ai.models.generateContent({
 *   model: "gemini-3.8-flash",
 *   contents: "Hello",
 * });
 * console.log(response.text);
 * ```
 */
export function genaiClient(config?: AiGatewayConfig): GoogleGenAI {
    const cfg = config ?? new AiGatewayConfig();
    const headers = aiGatewayHeaders(cfg, { targetHost: "generativelanguage.googleapis.com" });

    return new GoogleGenAI({
        apiKey: PLACEHOLDER_API_KEY,
        httpOptions: {
            baseUrl: cfg.gateway_url,
            headers,
            fetch: stripGoogApiKeyFetch(),
        },
    });
}
