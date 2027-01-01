/**
 * Live integration tests — require real gateway credentials.
 *
 * These tests run against the managed Axemere AI Gateway and are skipped
 * automatically when AXEMERE_GATEWAY_TOKEN is not set. To run them:
 *
 *   source tests/.env
 *   cd node && pnpm --filter @axemere/gateway test
 *
 * The gateway URL defaults to https://us.gw.axemere.ai unless
 * AXEMERE_GATEWAY_URL is set.
 */

import { AiGatewayClient, AiGatewayConfig, GatewayError, PolicyDeniedError } from "./index";
import { aiGatewayHeaders, PLACEHOLDER_API_KEY } from "./headers";

const GATEWAY_TOKEN = process.env["AXEMERE_GATEWAY_TOKEN"];
const GATEWAY_URL = process.env["AXEMERE_GATEWAY_URL"] ?? "https://us.gw.axemere.ai";
const LIVE = !!GATEWAY_TOKEN;

const describeLive = LIVE ? describe : describe.skip;
const PROVIDER = "anthropic";
const MODEL = "claude-haiku-4-5-20251001";

function makeClient(token?: string): AiGatewayClient {
    const cfg = new AiGatewayConfig({
        gateway_url: GATEWAY_URL,
        gateway_token: token ?? GATEWAY_TOKEN ?? "",
    });
    return new AiGatewayClient(cfg);
}

function makeClientWithLabels(labels: Record<string, string>): AiGatewayClient {
    const cfg = new AiGatewayConfig({
        gateway_url: GATEWAY_URL,
        gateway_token: GATEWAY_TOKEN ?? "",
        labels,
    });
    return new AiGatewayClient(cfg);
}

// Substrings of a PolicyDeniedError reason that mean "this gateway test
// account's environment doesn't have this provider set up" rather than a
// real regression (axemere-sdks#65) -- seen in practice: "credential not
// available: ..." (no credential stored) and "no route configured for this
// target host" (no route/connector wired up at all, distinct from a
// missing credential).
const ENV_GAP_REASON_MARKERS = ["credential", "no route configured"];

function isEnvGapError(err: unknown): err is PolicyDeniedError {
    return err instanceof PolicyDeniedError
        && ENV_GAP_REASON_MARKERS.some((marker) => err.reason.includes(marker));
}

describeLive("Live: basic completion", () => {
    it("returns non-empty content from the managed gateway", async () => {
        const client = makeClient();
        const result = await client.execute({
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "Reply with the single word: pong" }],
            max_tokens: 10,
        });

        expect(result.content).toBeTruthy();
        expect(result.record_id).toBeTruthy();
        expect(result.metering).toBeDefined();
        expect(result.metering.tokens_out).toBeGreaterThan(0);
    }, 30000);
});

describeLive("Live: basic completion across providers", () => {
    // Exercises providers beyond Anthropic — the request/response shaping
    // fixed in axemere-sdks#14 (Gemini's "contents" shape, Anthropic's
    // system-message split) and axemere-sdks#12 (Gemini content extraction)
    // only matter once something actually calls those providers live;
    // Anthropic alone doesn't catch provider-specific shaping bugs since it
    // was already correct before those fixes landed.
    const cases: Array<{ provider: string; model: string; maxTokens: number; targetHost?: string }> = [
        { provider: "openai", model: "gpt-4o-mini", maxTokens: 10 },
        // gemini-3.8-flash spends part of its token budget on invisible
        // "thinking" tokens before producing visible output; 10 is consumed
        // entirely by thinking, leaving nothing for the actual reply.
        { provider: "gemini", model: "gemini-3.8-flash", maxTokens: 200 },
        { provider: "cohere", model: "command-a-03-2025", maxTokens: 10 },
        // azure_openai has no static host and no gateway-side path rewriting
        // (internal/connectors/azure_openai/connector.go just concatenates
        // host+TargetPath verbatim) — this is the one case that exercises
        // PROVIDER_ROUTES' Azure-specific deployment path, not just a bare
        // model name in a generic path.
        { provider: "azure_openai", model: "gpt-4o", maxTokens: 10, targetHost: "mvgc-provider-testing.openai.azure.com" },
    ];

    for (const { provider, model, maxTokens, targetHost } of cases) {
        it(`returns non-empty content for provider=${provider}`, async () => {
            const client = makeClient();
            try {
                const result = await client.execute({
                    provider,
                    model,
                    target_host: targetHost,
                    messages: [{ role: "user", content: "Reply with the single word: pong" }],
                    max_tokens: maxTokens,
                });
                expect(result.content).toBeTruthy();
                expect(result.record_id).toBeTruthy();
            } catch (err) {
                // This gateway test account may have no credential or no
                // route at all for some providers. That's an
                // account/environment-configuration gap, not a code
                // regression — skip rather than fail. A real
                // request/response shaping bug would surface as a different
                // error (an upstream 4xx) once the provider is actually set up.
                if (isEnvGapError(err)) {
                    console.warn(`skipping ${provider}: environment gap — ${err.reason}`);
                    return;
                }
                throw err;
            }
        }, 30000);
    }
});

describeLive("Live: bedrock/vertex tool calls", () => {
    // These previously failed on every request, tools or not, due to
    // mvgc#633 (neither connector built its upstream request from the
    // explicit action API's params at all). Fixed and independently
    // re-verified live; this pins the fix against a regression.
    const tools = [{
        type: "function",
        function: {
            name: "get_weather",
            description: "Get the current weather for a location",
            parameters: {
                type: "object",
                properties: { location: { type: "string", description: "City name" } },
                required: ["location"],
            },
        },
    }];

    const cases: Array<{ provider: string; model: string; plainMaxTokens: number }> = [
        { provider: "bedrock", model: "us.anthropic.claude-haiku-4-5-20251001-v1:0", plainMaxTokens: 10 },
        // gemini-3.8-flash spends part of its token budget on invisible
        // "thinking" tokens before producing visible output; 10 is consumed
        // entirely by thinking, leaving nothing for the actual reply.
        { provider: "vertex", model: "gemini-3.8-flash", plainMaxTokens: 200 },
    ];

    for (const { provider, model, plainMaxTokens } of cases) {
        it(`${provider}: returns non-empty content (plain)`, async () => {
            const client = makeClient();
            let result;
            try {
                result = await client.execute({
                    provider,
                    model,
                    messages: [{ role: "user", content: "Reply with the single word: pong" }],
                    max_tokens: plainMaxTokens,
                });
            } catch (err) {
                if (isEnvGapError(err)) {
                    console.warn(`skipping ${provider}: environment gap — ${err.reason}`);
                    return;
                }
                throw err;
            }
            expect(result.content).toBeTruthy();
        }, 30000);

        it(`${provider}: returns structured tool_calls`, async () => {
            const client = makeClient();
            let result;
            try {
                result = await client.execute({
                    provider,
                    model,
                    messages: [{ role: "user", content: "What is the weather in Boston?" }],
                    max_tokens: 200,
                    tools,
                });
            } catch (err) {
                if (isEnvGapError(err)) {
                    console.warn(`skipping ${provider}: environment gap — ${err.reason}`);
                    return;
                }
                throw err;
            }
            expect(result.tool_calls).toHaveLength(1);
            expect(result.tool_calls[0].name).toBe("get_weather");
        }, 30000);
    }
});

describeLive("Live: Cohere tool calls", () => {
    // Cohere's explicit-mode connector used to drop every param besides
    // model/messages/max_tokens, so tools/tool_choice never reached Cohere
    // at all (mvgc#624). Fixed server-side and independently re-verified
    // live against /v1/actions:execute (not proxy mode, which mvgc's own
    // fix verification used); this pins the fix against a regression.
    it("returns structured tool_calls", async () => {
        const client = makeClient();
        const result = await client.execute({
            provider: "cohere",
            model: "command-a-03-2025",
            messages: [{ role: "user", content: "What is the weather in Boston? You MUST call the get_weather function." }],
            max_tokens: 200,
            tools: [{
                type: "function",
                function: {
                    name: "get_weather",
                    description: "Get the current weather for a location",
                    parameters: {
                        type: "object",
                        properties: { location: { type: "string", description: "City name" } },
                        required: ["location"],
                    },
                },
            }],
            tool_choice: "required",
        });
        expect(result.tool_calls).toHaveLength(1);
        expect(result.tool_calls[0].name).toBe("get_weather");
    }, 30000);
});

describeLive("Live: Anthropic tool-definition translation", () => {
    // Anthropic's real API rejects OpenAI-shaped tools outright with a 400
    // ("Input tag 'function' ... does not match any of the expected
    // tags"). This pins the fix: an OpenAI-shaped tool definition and a
    // tool_choice="required" both get translated into Anthropic's native
    // shape, and the model actually calls the tool.
    it("translates tools/tool_choice and gets a real tool call back", async () => {
        const client = makeClient();
        const result = await client.execute({
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "What is the weather in Boston?" }],
            max_tokens: 200,
            tools: [{
                type: "function",
                function: {
                    name: "get_weather",
                    description: "Get the current weather for a location",
                    parameters: {
                        type: "object",
                        properties: { location: { type: "string", description: "City name" } },
                        required: ["location"],
                    },
                },
            }],
            tool_choice: "required",
        });
        expect(result.tool_calls).toHaveLength(1);
        expect(result.tool_calls[0].name).toBe("get_weather");
    }, 30000);
});

describeLive("Live: Gemini tool_choice translation", () => {
    // Gemini's real API rejects a top-level tool_choice field outright with
    // a 400 ("Unknown name \"tool_choice\": Cannot find field."). This pins
    // the fix: tool_choice is moved into toolConfig.functionCallingConfig,
    // and "none" genuinely suppresses tool use (unlike Anthropic's
    // tool_choice="none", which doesn't).
    const weatherTool = {
        type: "function",
        function: {
            name: "get_weather",
            description: "Get the current weather for a location",
            parameters: {
                type: "object",
                properties: { location: { type: "string", description: "City name" } },
                required: ["location"],
            },
        },
    };

    it("none suppresses tool use", async () => {
        const client = makeClient();
        let result;
        try {
            result = await client.execute({
                provider: "gemini",
                model: "gemini-3.8-flash",
                messages: [{ role: "user", content: "What is the weather in Boston?" }],
                max_tokens: 200,
                tools: [weatherTool],
                tool_choice: "none",
            });
        } catch (err) {
            if (isEnvGapError(err)) {
                console.warn(`skipping gemini: environment gap — ${err.reason}`);
                return;
            }
            throw err;
        }
        expect(result.tool_calls).toHaveLength(0);
        expect(result.content).toBeTruthy();
    }, 30000);

    it("required forces tool use", async () => {
        const client = makeClient();
        let result;
        try {
            result = await client.execute({
                provider: "gemini",
                model: "gemini-3.8-flash",
                messages: [{ role: "user", content: "What is the weather in Boston?" }],
                max_tokens: 200,
                tools: [weatherTool],
                tool_choice: "required",
            });
        } catch (err) {
            if (isEnvGapError(err)) {
                console.warn(`skipping gemini: environment gap — ${err.reason}`);
                return;
            }
            throw err;
        }
        expect(result.tool_calls).toHaveLength(1);
        expect(result.tool_calls[0].name).toBe("get_weather");
    }, 30000);
});

describeLive("Live: streaming", () => {
    it("delivers content chunks and a final chunk with metering", async () => {
        const client = makeClient();
        const stream = await client.execute({
            stream: true,
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "Count to three: 1, 2, 3." }],
            max_tokens: 20,
        });

        const chunks = [];
        for await (const chunk of stream) {
            chunks.push(chunk);
        }

        const contentChunks = chunks.filter((c) => !c.is_final);
        const finalChunks = chunks.filter((c) => c.is_final);

        expect(contentChunks.length).toBeGreaterThan(0);
        const assembled = contentChunks.map((c) => c.content).join("");
        expect(assembled).toBeTruthy();

        expect(finalChunks.length).toBeGreaterThan(0);
        const final = finalChunks[finalChunks.length - 1];
        expect(final.metering).toBeDefined();
    }, 30000);
});

// ---------------------------------------------------------------------------
// labels_dropped (X-MVGC-Labels-Dropped) — both ingress paths
//
// Covers the Action API (execute() non-streaming and streaming) and proxy
// mode (raw fetch via the gateway's header-based routing). over_cap is used
// as the canary for "the gateway dropped something and reported it
// correctly" — the gateway applies the identical cap/validation/reporting
// rule to invalid keys/values, which the mocked unit tests already cover
// exhaustively; a second paid live case here would duplicate that signal
// without adding confidence.
// ---------------------------------------------------------------------------

describeLive("Live: labels_dropped", () => {
    it("reports no drop for a normal label set", async () => {
        const client = makeClientWithLabels({ env: "sdk-live-test" });
        const result = await client.execute({
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "Reply with the single word: pong" }],
            max_tokens: 10,
        });
        expect(result.content).toBeTruthy();
        expect(result.labels_dropped).toBeUndefined();
    }, 30000);

    it("reports exactly one over_cap drop for 101 labels", async () => {
        const labels: Record<string, string> = {};
        for (let i = 0; i < 101; i++) labels[`label_${i}`] = `v${i}`;
        const client = makeClientWithLabels(labels);

        const result = await client.execute({
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "Reply with the single word: pong" }],
            max_tokens: 10,
        });

        expect(result.content).toBeTruthy();
        expect(result.labels_dropped).toBeDefined();
        expect(result.labels_dropped?.count).toBe(1);
        expect(result.labels_dropped?.reasons).toEqual(["over_cap"]);
        expect(result.labels_dropped?.keys.length).toBe(1);
    }, 30000);

    it("reports the same over_cap drop on the final streamed chunk", async () => {
        const labels: Record<string, string> = {};
        for (let i = 0; i < 101; i++) labels[`label_${i}`] = `v${i}`;
        const client = makeClientWithLabels(labels);

        const stream = await client.execute({
            stream: true,
            provider: PROVIDER,
            model: MODEL,
            messages: [{ role: "user", content: "Reply with the single word: pong" }],
            max_tokens: 10,
        });

        const chunks = [];
        for await (const chunk of stream) {
            chunks.push(chunk);
        }

        const nonFinal = chunks.filter((c) => !c.is_final);
        const final = chunks.filter((c) => c.is_final);

        expect(nonFinal.every((c) => c.labels_dropped === undefined)).toBe(true);
        expect(final.length).toBeGreaterThan(0);
        expect(final[final.length - 1].labels_dropped?.reasons).toEqual(["over_cap"]);
    }, 30000);

    it("reports malformed_header for invalid JSON in proxy mode", async () => {
        // Proxy mode (header-based routing, same as the wrapper packages use)
        // via a raw fetch, bypassing the SDK's own label JSON-encoding — which
        // can never itself produce invalid JSON — to reach the header this
        // package doesn't parse on its own (documented in the wrapper READMEs).
        const cfg = new AiGatewayConfig({ gateway_url: GATEWAY_URL, gateway_token: GATEWAY_TOKEN ?? "" });
        const headers: Record<string, string> = {
            ...aiGatewayHeaders(cfg, { targetHost: "api.anthropic.com" }),
            "content-type": "application/json",
            "anthropic-version": "2023-06-01",
            "x-api-key": PLACEHOLDER_API_KEY,
            "X-MVGC-Labels": "{not-valid-json",
        };

        const res = await fetch(`${GATEWAY_URL}/v1/messages`, {
            method: "POST",
            headers,
            body: JSON.stringify({
                model: MODEL,
                max_tokens: 10,
                messages: [{ role: "user", content: "Reply with the single word: pong" }],
            }),
        });

        expect(res.headers.get("X-MVGC-Labels-Dropped")).toBe("0; reasons=malformed_header");
        const body = (await res.json()) as { content: Array<{ text: string }> };
        expect(body.content[0].text).toBeTruthy();
    }, 30000);
});

describeLive("Live: error on bad token", () => {
    it("throws GatewayError when the token is invalid", async () => {
        const client = makeClient("axm_k_invalid_token_for_testing");

        await expect(
            client.execute({
                provider: PROVIDER,
                model: MODEL,
                messages: [{ role: "user", content: "hi" }],
                max_tokens: 5,
            }),
        ).rejects.toBeInstanceOf(GatewayError);
    }, 15000);
});
