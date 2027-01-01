import { AiGatewayClient } from "./client";
import { AiGatewayConfig } from "./config";
import {
    GatewayError,
    PolicyDeniedError,
    QuotaExceededError,
    GatewayTimeoutError,
} from "./errors";

// ---------------------------------------------------------------------------
// fetch mock helpers
// ---------------------------------------------------------------------------

// Mocks may resolve synchronously (return Response) or asynchronously
// (return Promise<Response>); accept both so test callbacks need no `async`.
// Param types derive from the global fetch signature to stay portable across
// the @types/node / DOM lib differences (no reliance on a global RequestInfo).
type MockFetchImpl = (
    url: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
) => Response | Promise<Response>;

function mockFetch(impl: MockFetchImpl): jest.SpyInstance {
    return jest.spyOn(globalThis, "fetch").mockImplementation(impl as typeof fetch);
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json", ...extraHeaders },
    });
}

// ---------------------------------------------------------------------------

afterEach(() => jest.restoreAllMocks());

const baseConfig = new AiGatewayConfig({
    gateway_url: "http://localhost:7080",
    gateway_token: "test_tok",
});

describe("AiGatewayClient — validation", () => {
    const client = new AiGatewayClient(baseConfig);

    it("throws GatewayError when provider is missing", async () => {
        await expect(
            client.execute({ messages: [{ role: "user", content: "hi" }] }),
        ).rejects.toThrow(GatewayError);
    });

    it("throws GatewayError when model is missing", async () => {
        await expect(
            client.execute({
                messages: [{ role: "user", content: "hi" }],
                provider: "openai",
            }),
        ).rejects.toThrow(GatewayError);
    });

    it("throws GatewayError for unknown provider", async () => {
        await expect(
            client.execute({
                messages: [{ role: "user", content: "hi" }],
                provider: "unknown_provider",
                model: "some-model",
            }),
        ).rejects.toThrow(GatewayError);
    });

    it("throws GatewayError for azure_openai without target_host", async () => {
        await expect(
            client.execute({
                messages: [{ role: "user", content: "hi" }],
                provider: "azure_openai",
                model: "gpt-4o",
            }),
        ).rejects.toThrow(GatewayError);
    });
});

describe("AiGatewayClient — target_host override", () => {
    it("uses the caller-supplied target_host for azure_openai", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_azure",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "azure_openai",
            model: "gpt-4o",
            target_host: "my-resource.openai.azure.com",
        });
        const action = capturedBody["action"] as Record<string, unknown>;
        expect(action["target_host"]).toBe("my-resource.openai.azure.com");
        expect(action["type"]).toBe("ai.infer");
    });

    it("overrides the registry host for a provider that already has a default", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_override",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            target_host: "custom.proxy.internal",
        });
        const action = capturedBody["action"] as Record<string, unknown>;
        expect(action["target_host"]).toBe("custom.proxy.internal");
    });

    it("needs no target_host for the custom provider — unlike azure_openai, it has a placeholder", async () => {
        // custom's real destination is resolved server-side from the
        // credential, like bedrock/vertex, not from anything the SDK sends
        // (axemere-sdks#41).
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_custom",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
            });
        });

        const client = new AiGatewayClient(baseConfig);
        const result = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "custom",
            model: "whatever-the-byoc-endpoint-calls-it",
        });
        expect(result.content).toBe("ok");
        const action = capturedBody["action"] as Record<string, unknown>;
        expect(action["target_host"]).toBe("custom.proxy.mvgc.internal");
        expect(action["target_path"]).toBe("");
    });
});

describe("AiGatewayClient — successful response (OpenAI)", () => {
    it("extracts content from OpenAI choices", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_1",
                record_hash: "abc123",
                metering: { cost_usd: "0.001", tokens_in: 10, tokens_out: 20 },
                result: {
                    status_code: 200,
                    body: {
                        model: "gpt-4o",
                        choices: [{ message: { content: "Hello!" } }],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.content).toBe("Hello!");
        expect(res.record_id).toBe("rec_1");
        expect(res.record_hash).toBe("abc123");
        expect(res.provider).toBe("openai");
        expect(res.metering.tokens_in).toBe(10);
    });

    it("extracts the text block and skips the thinking block when content is list-shaped (axemere-sdks#56)", async () => {
        // Reasoning models (e.g. mistral-large-latest) send message.content as
        // a list of typed blocks instead of a plain string.
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_1",
                metering: { cost_usd: "0.001", tokens_in: 10, tokens_out: 20 },
                result: {
                    status_code: 200,
                    body: {
                        model: "mistral-large-latest",
                        choices: [{
                            message: {
                                content: [
                                    { type: "thinking", thinking: [{ type: "text", text: "reasoning..." }] },
                                    { type: "text", text: "Hello there!" },
                                ],
                            },
                        }],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "mistral",
            model: "mistral-large-latest",
        });

        expect(res.content).toBe("Hello there!");
    });
});

describe("AiGatewayClient — labels_dropped", () => {
    const okBody = {
        decision: "allow",
        record_id: "rec_labels",
        result: { status_code: 200, body: { model: "gpt-4o", choices: [{ message: { content: "hi" } }] } },
    };

    it("leaves labels_dropped undefined when the header is absent", async () => {
        mockFetch(() => jsonResponse(okBody));

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.labels_dropped).toBeUndefined();
    });

    it("parses a well-formed header", async () => {
        mockFetch(() =>
            jsonResponse(okBody, 200, { "X-MVGC-Labels-Dropped": "3; reasons=over_cap,invalid; keys=foo,bar,baz" }),
        );
        const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.labels_dropped).toEqual({
            count: 3,
            reasons: ["over_cap", "invalid"],
            keys: ["foo", "bar", "baz"],
        });
        expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    it("defaults count to 0 when unparseable, but still parses reasons/keys", async () => {
        mockFetch(() =>
            jsonResponse(okBody, 200, { "X-MVGC-Labels-Dropped": "notanumber; reasons=invalid; keys=foo" }),
        );
        jest.spyOn(console, "warn").mockImplementation(() => undefined);

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.labels_dropped).toEqual({
            count: 0,
            reasons: ["invalid"],
            keys: ["foo"],
        });
    });

    it("attaches labels_dropped only to the final streamed chunk", async () => {
        const sse =
            'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}\n\n' +
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n';
        mockFetch(
            () =>
                new Response(sse, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream", "X-MVGC-Labels-Dropped": "2; reasons=over_cap; keys=foo,bar" },
                }),
        );
        jest.spyOn(console, "warn").mockImplementation(() => undefined);

        const client = new AiGatewayClient(baseConfig);
        const stream = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            stream: true,
        });

        const chunks = [];
        for await (const chunk of stream) {
            chunks.push(chunk);
        }

        const nonFinal = chunks.filter((c) => !c.is_final);
        const final = chunks.find((c) => c.is_final);

        expect(nonFinal.every((c) => c.labels_dropped === undefined)).toBe(true);
        expect(final?.labels_dropped).toEqual({
            count: 2,
            reasons: ["over_cap"],
            keys: ["foo", "bar"],
        });
    });

    it("extracts the text block and skips the thinking block in a streamed list-shaped delta.content (axemere-sdks#56)", async () => {
        const sse =
            'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"reasoning..."}]}]},"finish_reason":null}]}\n\n' +
            'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":[]},{"type":"text","text":"Hello there!"}]},"finish_reason":"stop"}]}\n\n';
        mockFetch(
            () =>
                new Response(sse, {
                    status: 200,
                    headers: { "Content-Type": "text/event-stream" },
                }),
        );

        const client = new AiGatewayClient(baseConfig);
        const stream = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "mistral",
            model: "mistral-large-latest",
            stream: true,
        });

        let text = "";
        for await (const chunk of stream) {
            text += chunk.content;
        }

        expect(text).toBe("Hello there!");
    });

    it("raises QuotaExceededError for a streamed 429 (axemere-sdks#66)", async () => {
        mockFetch(() =>
            new Response(
                JSON.stringify({
                    error: "quota_exceeded",
                    message: "Axemere quota for organization org_x: ...",
                    upgrade_url: "https://up",
                    code: "rate_limited",
                }),
                { status: 429 },
            ),
        );

        const client = new AiGatewayClient(baseConfig);
        const stream = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o-mini",
            stream: true,
        });

        await expect(async () => {
            for await (const _chunk of stream) { /* drain */ }
        }).rejects.toBeInstanceOf(QuotaExceededError);
    });

    it("raises PolicyDeniedError for a streamed policy denial (axemere-sdks#66)", async () => {
        mockFetch(() =>
            new Response(
                JSON.stringify({ decision: "deny", reason: "budget exceeded", record_id: "rec_1" }),
                { status: 403 },
            ),
        );

        const client = new AiGatewayClient(baseConfig);
        const stream = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o-mini",
            stream: true,
        });

        let caught: unknown;
        try {
            for await (const _chunk of stream) { /* drain */ }
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(PolicyDeniedError);
        expect((caught as PolicyDeniedError).reason).toBe("budget exceeded");
    });

    it("still raises a generic GatewayError for a streamed 4xx that isn't quota/policy (axemere-sdks#66)", async () => {
        mockFetch(() => new Response(JSON.stringify({}), { status: 418 }));

        const client = new AiGatewayClient(baseConfig);
        const stream = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o-mini",
            stream: true,
        });

        let caught: unknown;
        try {
            for await (const _chunk of stream) { /* drain */ }
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(GatewayError);
        expect(caught).not.toBeInstanceOf(QuotaExceededError);
        expect(caught).not.toBeInstanceOf(PolicyDeniedError);
    });
});

describe("AiGatewayClient — successful response (Anthropic)", () => {
    it("extracts content from Anthropic content array", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_2",
                metering: { cost_usd: "0.002", tokens_in: 5, tokens_out: 15 },
                result: {
                    status_code: 200,
                    body: {
                        model: "claude-3-5-sonnet-20241022",
                        content: [{ type: "text", text: "Hi there!" }],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "anthropic",
            model: "claude-3-5-sonnet-20241022",
        });

        expect(res.content).toBe("Hi there!");
        expect(res.record_id).toBe("rec_2");
    });
});

describe("AiGatewayClient — successful response (Anthropic, multiple text blocks)", () => {
    it("concatenates every text block instead of reading only the first", async () => {
        // Reproduces axemere-sdks#13's root cause in Node (already handled
        // correctly here — this pins the behavior with a direct test, since
        // nothing previously exercised a multi-block response).
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_multi",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        content: [
                            { type: "thinking", thinking: "reasoning..." },
                            { type: "text", text: "a" },
                            { type: "text", text: "b" },
                        ],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "anthropic",
            model: "claude-3-5-sonnet-20241022",
        });

        expect(res.content).toBe("ab");
    });
});

describe("AiGatewayClient — successful response (Gemini)", () => {
    it("extracts content from Gemini candidates[].content.parts[]", async () => {
        // Reproduces axemere-sdks#12: there was no Gemini branch at all, so
        // this silently returned "" instead of throwing or parsing.
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_gem",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        candidates: [
                            { content: { parts: [{ text: "Hello " }, { text: "from Gemini" }] } },
                        ],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "gemini",
            model: "gemini-1.5-pro",
        });

        expect(res.content).toBe("Hello from Gemini");
    });

    it("also matches provider \"google\" (an alias for the same route)", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_gem_google",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { candidates: [{ content: { parts: [{ text: "hi" }] } }] },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "google",
            model: "gemini-1.5-pro",
        });

        expect(res.content).toBe("hi");
    });
});

describe("AiGatewayClient — successful response (Cohere)", () => {
    it("extracts content from message.content[] (fixture-verified against mvgc's captured response)", async () => {
        // Fixture-verified: this is mvgc's own captured response
        // (internal/connectors/cohere/testdata/chat_plain.json). Cohere's
        // v2 /v2/chat has NO "choices" array — message sits at the top
        // level, and its content is an array of blocks (like Anthropic),
        // not a plain string like OpenAI. Before this fix, cohere was
        // treated as OpenAI-shape for response parsing, so this silently
        // returned "".
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_cohere",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        id: "7f657b27-0a03-4b3a-bd46-a43359a8d0a7",
                        message: {
                            role: "assistant",
                            content: [{ type: "text", text: "Hello there, human!" }],
                        },
                        finish_reason: "COMPLETE",
                        usage: {
                            billed_units: { input_tokens: 7, output_tokens: 5 },
                            tokens: { input_tokens: 208, output_tokens: 6 },
                        },
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "cohere",
            model: "command-r",
        });

        expect(res.content).toBe("Hello there, human!");
    });
});

describe("AiGatewayClient — tool_calls extraction", () => {
    it("passes through OpenAI-shaped tool_calls unchanged", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_tc_openai",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        choices: [{
                            message: {
                                content: null,
                                tool_calls: [{
                                    id: "call_abc123",
                                    type: "function",
                                    function: { name: "get_weather", arguments: '{"city":"NYC"}' },
                                }],
                            },
                        }],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "weather in NYC?" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.tool_calls).toHaveLength(1);
        expect(res.tool_calls[0]).toEqual({
            id: "call_abc123",
            name: "get_weather",
            arguments: '{"city":"NYC"}',
        });
    });

    it.each(["bedrock", "vertex"])(
        "passes through %s tool_calls (rewritten into OpenAI shape server-side)",
        async (provider) => {
            // Pins mvgc#619's fix: bedrock/vertex rewrite native (Claude-on-Bedrock,
            // Claude/Gemini-on-Vertex) responses into OpenAI chat-completion shape
            // server-side, now including tool_calls, so these route through the
            // same OpenAI-shape extraction branch as native openai. Shape taken
            // verbatim from a real gateway response and independently live-verified
            // through this SDK's own execute() (not just the proxy route) once
            // mvgc#633 (the Execute-path request-construction gap) was fixed — see
            // the "bedrock/vertex tool calls" cases in live.test.ts for the live
            // round-trip; this one just pins client-side parsing with a mock server.
            mockFetch(() =>
                jsonResponse({
                    decision: "allow",
                    record_id: "rec_tc_bedrock",
                    metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                    result: {
                        status_code: 200,
                        body: {
                            choices: [{
                                message: {
                                    content: null,
                                    tool_calls: [{
                                        id: "tooluse_UC3P3eQqEs631dzYUXuobf",
                                        type: "function",
                                        function: { name: "get_weather", arguments: '{"location":"Boston"}' },
                                    }],
                                },
                                finish_reason: "tool_calls",
                            }],
                        },
                    },
                }),
            );

            const client = new AiGatewayClient(baseConfig);
            const res = await client.execute({
                messages: [{ role: "user", content: "weather in Boston?" }],
                provider,
                model: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
            });

            expect(res.tool_calls).toHaveLength(1);
            expect(res.tool_calls[0]).toEqual({
                id: "tooluse_UC3P3eQqEs631dzYUXuobf",
                name: "get_weather",
                arguments: '{"location":"Boston"}',
            });
        },
    );

    it("extracts Cohere tool_calls from message.tool_calls (documented shape, not fixture-verified)", async () => {
        // NOT fixture-verified (no live Cohere credential was available to
        // capture a real tool-calling response) — based on Cohere's
        // documented v2 API. See axemere-sdks#11 Group C.
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_cohere_tc",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        message: {
                            role: "assistant",
                            tool_plan: "I will check the weather.",
                            tool_calls: [{
                                id: "get_weather_1",
                                type: "function",
                                function: { name: "get_weather", arguments: '{"location":"Boston"}' },
                            }],
                        },
                        finish_reason: "TOOL_CALL",
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "weather in Boston?" }],
            provider: "cohere",
            model: "command-r",
        });

        expect(res.tool_calls).toHaveLength(1);
        expect(res.tool_calls[0]).toEqual({
            id: "get_weather_1",
            name: "get_weather",
            arguments: '{"location":"Boston"}',
        });
    });

    it("extracts Anthropic tool_use blocks", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_tc_ant",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        content: [
                            { type: "text", text: "Let me check." },
                            { type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "NYC" } },
                        ],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "weather in NYC?" }],
            provider: "anthropic",
            model: "claude-3-5-sonnet-20241022",
        });

        expect(res.tool_calls).toHaveLength(1);
        expect(res.tool_calls[0].id).toBe("toolu_1");
        expect(res.tool_calls[0].name).toBe("get_weather");
        expect(JSON.parse(res.tool_calls[0].arguments)).toEqual({ city: "NYC" });
    });

    it("extracts Gemini functionCall parts and synthesizes an id when missing", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_tc_gem",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        candidates: [
                            { content: { parts: [{ functionCall: { name: "get_weather", args: { city: "NYC" } } }] } },
                        ],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "weather in NYC?" }],
            provider: "gemini",
            model: "gemini-2.0-flash",
        });

        expect(res.tool_calls).toHaveLength(1);
        expect(res.tool_calls[0].id).toMatch(/^call_/);
        expect(res.tool_calls[0].name).toBe("get_weather");
        expect(JSON.parse(res.tool_calls[0].arguments)).toEqual({ city: "NYC" });
    });

    it("preserves Gemini's own functionCall id when present", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_tc_gem_id",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: {
                        candidates: [
                            { content: { parts: [{ functionCall: { id: "gem_call_1", name: "get_weather", args: {} } }] } },
                        ],
                    },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "weather?" }],
            provider: "gemini",
            model: "gemini-2.0-flash",
        });

        expect(res.tool_calls[0].id).toBe("gem_call_1");
    });

    it("returns an empty array when there are no tool calls", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_no_tc",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "hello" } }] },
                },
            }),
        );

        const client = new AiGatewayClient(baseConfig);
        const res = await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        expect(res.tool_calls).toEqual([]);
    });
});

describe("AiGatewayClient — Gemini tools request translation", () => {
    it("translates OpenAI-shaped tools into functionDeclarations", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_gem_tools" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "weather?" }],
            provider: "gemini",
            model: "gemini-2.0-flash",
            tools: [{
                type: "function",
                function: {
                    name: "get_weather",
                    description: "Get the weather",
                    parameters: {
                        type: "object",
                        properties: { city: { type: "string" } },
                        additionalProperties: false,
                    },
                },
            }],
        });

        const tools = capturedParams["tools"] as Array<{ functionDeclarations: Array<Record<string, unknown>> }>;
        expect(tools).toHaveLength(1);
        const declarations = tools[0].functionDeclarations;
        expect(declarations).toHaveLength(1);
        expect(declarations[0]["name"]).toBe("get_weather");
        expect(declarations[0]["description"]).toBe("Get the weather");
        const params = declarations[0]["parameters"] as Record<string, unknown>;
        expect(params["additionalProperties"]).toBeUndefined();
    });

    it("strips additionalProperties/strict recursively from nested schemas", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_gem_tools_nested" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "gemini",
            model: "gemini-2.0-flash",
            tools: [{
                type: "function",
                function: {
                    name: "nested",
                    parameters: {
                        type: "object",
                        additionalProperties: false,
                        strict: true,
                        properties: {
                            address: {
                                type: "object",
                                additionalProperties: false,
                                properties: { city: { type: "string" } },
                            },
                        },
                    },
                },
            }],
        });

        const tools = capturedParams["tools"] as Array<{ functionDeclarations: Array<Record<string, unknown>> }>;
        const params = tools[0].functionDeclarations[0]["parameters"] as Record<string, unknown>;
        expect(params["additionalProperties"]).toBeUndefined();
        expect(params["strict"]).toBeUndefined();
        const address = (params["properties"] as Record<string, unknown>)["address"] as Record<string, unknown>;
        expect(address["additionalProperties"]).toBeUndefined();
    });

    it("leaves native Gemini functionDeclarations tool blocks unchanged", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_gem_tools_native" });
        });

        const nativeTool = { functionDeclarations: [{ name: "already_native" }] };
        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "gemini",
            model: "gemini-2.0-flash",
            tools: [nativeTool],
        });

        expect(capturedParams["tools"]).toEqual([nativeTool]);
    });

    it.each([
        ["auto", { mode: "AUTO" }],
        ["required", { mode: "ANY" }],
        ["none", { mode: "NONE" }],
        [
            { type: "function", function: { name: "get_weather" } },
            { mode: "ANY", allowedFunctionNames: ["get_weather"] },
        ],
    ])("translates tool_choice %j into toolConfig %j", async (openaiChoice, geminiConfig) => {
        // Live-verified: Gemini's real API rejects a top-level tool_choice
        // field outright with a 400 ("Unknown name \"tool_choice\": Cannot
        // find field."). All four values live-verified to produce the
        // expected behavior, including "none" genuinely suppressing tool
        // use (unlike Anthropic's tool_choice="none", which doesn't).
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_gem_tool_choice" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "gemini",
            model: "gemini-3.8-flash",
            tool_choice: openaiChoice,
        });

        expect(capturedParams["tool_choice"]).toBeUndefined();
        expect(capturedParams["toolConfig"]).toEqual({ functionCallingConfig: geminiConfig });
    });

    it("leaves tools untouched for non-Gemini providers", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_openai_tools" });
        });

        const openaiTool = { type: "function", function: { name: "get_weather", parameters: {} } };
        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            tools: [openaiTool],
        });

        expect(capturedParams["tools"]).toEqual([openaiTool]);
    });
});

describe("AiGatewayClient — Anthropic tools/tool_choice request translation", () => {
    it("translates OpenAI-shaped tools into Anthropic's custom-tool shape", async () => {
        // Live-verified: Anthropic's real API rejects OpenAI-shaped tools
        // outright with a 400 ("Input tag 'function' ... does not match any
        // of the expected tags"). This translation is what makes a real
        // tool call work at all.
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_ant_tools" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "weather?" }],
            provider: "anthropic",
            model: "claude-haiku-4-5-20251001",
            tools: [{
                type: "function",
                function: {
                    name: "get_weather",
                    description: "Get the weather",
                    parameters: { type: "object", properties: { city: { type: "string" } } },
                },
            }],
        });

        const tools = capturedParams["tools"] as Array<Record<string, unknown>>;
        expect(tools).toHaveLength(1);
        expect(tools[0]).toEqual({
            name: "get_weather",
            description: "Get the weather",
            input_schema: { type: "object", properties: { city: { type: "string" } } },
        });
    });

    it("leaves native Anthropic tool blocks unchanged", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_ant_tools_native" });
        });

        const nativeTool = { name: "already_native", input_schema: { type: "object" } };
        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "anthropic",
            model: "claude-haiku-4-5-20251001",
            tools: [nativeTool],
        });

        expect(capturedParams["tools"]).toEqual([nativeTool]);
    });

    it.each([
        ["auto", { type: "auto" }],
        ["required", { type: "any" }],
        ["none", { type: "none" }],
        [{ type: "function", function: { name: "get_weather" } }, { type: "tool", name: "get_weather" }],
    ])("translates tool_choice %j to %j", async (openaiChoice, anthropicChoice) => {
        // "auto" and "required"/force-specific are live-verified to produce
        // the expected behavior; "none" is live-verified only as
        // syntactically accepted (no 400) — see translateAnthropicToolChoice.
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_ant_tool_choice" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "anthropic",
            model: "claude-haiku-4-5-20251001",
            tool_choice: openaiChoice,
        });

        expect(capturedParams["tool_choice"]).toEqual(anthropicChoice);
    });

    it("leaves an already-native tool_choice unchanged", async () => {
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_ant_tool_choice_native" });
        });

        const nativeChoice = { type: "tool", name: "get_weather" };
        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "anthropic",
            model: "claude-haiku-4-5-20251001",
            tool_choice: nativeChoice,
        });

        expect(capturedParams["tool_choice"]).toEqual(nativeChoice);
    });
});

describe("AiGatewayClient — wire request (provider-native request shaping)", () => {
    it("builds Gemini \"contents\" instead of \"messages\", with role mapping", async () => {
        // Reproduces axemere-sdks#14: Gemini has no "messages" field at all.
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_wire_gem" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [
                { role: "user", content: "hello" },
                { role: "assistant", content: "hi there" },
            ],
            provider: "gemini",
            model: "gemini-1.5-pro",
        });

        expect(capturedParams["messages"]).toBeUndefined();
        const contents = capturedParams["contents"] as Array<{
            role: string;
            parts: Array<{ text: string }>;
        }>;
        expect(contents).toHaveLength(2);
        expect(contents[0]).toEqual({ role: "user", parts: [{ text: "hello" }] });
        expect(contents[1]).toEqual({ role: "model", parts: [{ text: "hi there" }] });
    });

    it("folds temperature/max_tokens into Gemini's generationConfig, not top-level", async () => {
        // Gemini's API 400s on unrecognized top-level fields — temperature
        // and max_tokens must never land there.
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_wire_gem_cfg" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "gemini",
            model: "gemini-1.5-pro",
            temperature: 0.7,
            max_tokens: 500,
            topP: 0.9,
        });

        expect(capturedParams["temperature"]).toBeUndefined();
        expect(capturedParams["max_tokens"]).toBeUndefined();
        expect(capturedParams["generationConfig"]).toEqual({
            temperature: 0.7,
            maxOutputTokens: 500,
        });
        expect(capturedParams["topP"]).toBe(0.9);
    });

    it("lifts a system-role message out of Anthropic's messages into a top-level \"system\" field", async () => {
        // Reproduces axemere-sdks#14: Anthropic 400s on a "system" role
        // inside messages[]; it must be split out instead.
        let capturedParams: Record<string, unknown> = {};
        mockFetch((_, init) => {
            const body = JSON.parse(init?.body as string) as Record<string, unknown>;
            capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<
                string,
                unknown
            >;
            return jsonResponse({ decision: "allow", record_id: "rec_wire_ant_system" });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [
                { role: "system", content: "be concise" },
                { role: "user", content: "hi" },
            ],
            provider: "anthropic",
            model: "claude-3-5-sonnet-20241022",
        });

        expect(capturedParams["system"]).toBe("be concise");
        const messages = capturedParams["messages"] as Array<{ role: string }>;
        expect(messages).toHaveLength(1);
        expect(messages[0].role).toBe("user");
    });
});

describe("AiGatewayClient — error mapping", () => {
    const client = new AiGatewayClient(baseConfig);
    const params = {
        messages: [{ role: "user" as const, content: "hi" }],
        provider: "openai",
        model: "gpt-4o",
    };

    it("throws PolicyDeniedError on decision=deny", async () => {
        mockFetch(() =>
            jsonResponse(
                {
                    decision: "deny",
                    reason: "policy violation",
                    record_id: "rec_deny",
                    trace: { bundle_id: "bun_1" },
                },
                200,
            ),
        );
        await expect(client.execute(params)).rejects.toThrow(PolicyDeniedError);
        try {
            await client.execute(params);
        } catch (err) {
            expect(err).toBeInstanceOf(PolicyDeniedError);
            const e = err as PolicyDeniedError;
            expect(e.reason).toBe("policy violation");
            expect(e.record_id).toBe("rec_deny");
        }
    });

    it("throws QuotaExceededError on HTTP 429 with quota_exceeded", async () => {
        mockFetch(() =>
            jsonResponse(
                { error: "quota_exceeded", upgrade_url: "https://axemere.ai/upgrade", retry_after: 60 },
                429,
            ),
        );
        await expect(client.execute(params)).rejects.toThrow(QuotaExceededError);
        try {
            await client.execute(params);
        } catch (err) {
            const e = err as QuotaExceededError;
            expect(e.upgrade_url).toBe("https://axemere.ai/upgrade");
            expect(e.retry_after).toBe(60);
        }
    });

    it("uses the gateway's real message text, not a generic placeholder", async () => {
        mockFetch(() =>
            jsonResponse(
                {
                    error: "quota_exceeded",
                    message: "Axemere quota for organization org_x: no active subscription. The request was not sent to the provider.",
                    upgrade_url: "https://axemere.ai/upgrade",
                },
                429,
            ),
        );
        try {
            await client.execute(params);
            throw new Error("expected QuotaExceededError");
        } catch (err) {
            const e = err as QuotaExceededError;
            expect(e).toBeInstanceOf(QuotaExceededError);
            expect(e.message).toBe(
                "Axemere quota for organization org_x: no active subscription. The request was not sent to the provider.",
            );
        }
    });

    it("falls back to a generic message when the gateway omits one", async () => {
        mockFetch(() => jsonResponse({ error: "quota_exceeded" }, 429));
        try {
            await client.execute(params);
            throw new Error("expected QuotaExceededError");
        } catch (err) {
            const e = err as QuotaExceededError;
            expect(e.message).toBe("Quota exceeded");
            expect(e.code).toBeUndefined();
        }
    });

    it.each(["no_subscription", "rate_limited"])(
        "exposes code=%s, distinguishing subscription-state denials from rate limits",
        async (code) => {
            // mvgc#815 follow-up (axemere-sdks#37). Exact shape confirmed
            // live against dev gateway/v0.79.111.
            mockFetch(() =>
                jsonResponse(
                    {
                        error: "quota_exceeded",
                        source: "axemere",
                        org_id: "org_x",
                        message: "Axemere quota for organization org_x: ...",
                        upgrade_url: "https://up",
                        code,
                    },
                    429,
                ),
            );
            try {
                await client.execute(params);
                throw new Error("expected QuotaExceededError");
            } catch (err) {
                const e = err as QuotaExceededError;
                expect(e.code).toBe(code);
            }
        },
    );

    it("throws GatewayTimeoutError on HTTP 504", async () => {
        mockFetch(() => new Response("gateway timeout", { status: 504 }));
        await expect(client.execute(params)).rejects.toThrow(GatewayTimeoutError);
    });

    it("throws GatewayError on non-OK HTTP status", async () => {
        mockFetch(() => jsonResponse({ message: "internal error" }, 500));
        const err = (await client.execute(params).catch((e) => e)) as GatewayError;
        expect(err).toBeInstanceOf(GatewayError);
        expect(err.status_code).toBe(500);
    });

    it("throws GatewayError when provider returns error status", async () => {
        mockFetch(() =>
            jsonResponse({
                decision: "allow",
                record_id: "rec_err",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: { status_code: 401, body: { error: "invalid api key" } },
            }),
        );
        await expect(client.execute(params)).rejects.toThrow(GatewayError);
    });
});

describe("AiGatewayClient — wire request", () => {
    it("sends Authorization header when gateway_token is set", async () => {
        let capturedHeaders: Record<string, string> = {};
        mockFetch((_, init) => {
            capturedHeaders = Object.fromEntries(
                Object.entries((init?.headers as Record<string, string>) ?? {}),
            );
            return jsonResponse({
                decision: "allow",
                record_id: "rec_hdr",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "my_tok" }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });
        expect(capturedHeaders["Authorization"]).toBe("Bearer my_tok");
    });

    it("omits Authorization header when gateway_token is empty", async () => {
        let capturedHeaders: Record<string, string> = {};
        mockFetch((_, init) => {
            capturedHeaders = Object.fromEntries(
                Object.entries((init?.headers as Record<string, string>) ?? {}),
            );
            return jsonResponse({
                decision: "allow",
                record_id: "rec_no_auth",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const noTokenConfig = new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "" });
        const client = new AiGatewayClient(noTokenConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });
        expect(capturedHeaders["Authorization"]).toBeUndefined();
    });

    it("sends credential_hint when provider_api_key is set", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_cred",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080" }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            provider_api_key: "sk-my-own-key",
        });
        expect(capturedBody["credential_hint"]).toBe("sk-my-own-key");
    });

    it("defaults max_tokens to 256 when not provided", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_mt",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });
        const params = (capturedBody["action"] as Record<string, unknown>)?.["params"] as Record<string, unknown>;
        expect(params["max_tokens"]).toBe(256);
    });

    it("uses caller-supplied max_tokens when provided", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_mt2",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(baseConfig);
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            max_tokens: 1024,
        });
        const params = (capturedBody["action"] as Record<string, unknown>)?.["params"] as Record<string, unknown>;
        expect(params["max_tokens"]).toBe(1024);
    });

    it("includes attribution when project_id is set", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_attr",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: {
                    status_code: 200,
                    body: { choices: [{ message: { content: "ok" } }] },
                },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080" }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            project_id: "proj_xyz",
        });
        const attribution = capturedBody["attribution"] as Record<string, unknown>;
        expect(attribution?.["project_id"]).toBe("proj_xyz");
    });

    it("merges per-call labels on top of config labels, per-call keys winning on conflict", async () => {
        // Matches the Go SDK and the sdk-interface-contract spec: per-call
        // labels are MERGED, not a full replace -- a config-only key must
        // survive, and a key present in both must take the per-call value.
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_labels_merge",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({
                gateway_url: "http://localhost:7080",
                labels: { env: "prod", team: "ml" },
            }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            labels: { team: "platform", run: "nightly" },
        });

        const attribution = capturedBody["attribution"] as Record<string, unknown>;
        expect(attribution?.["labels"]).toEqual({
            env: "prod",       // config-only key survives
            team: "platform",  // per-call key wins on conflict
            run: "nightly",    // per-call-only key included
        });
    });

    it("falls back to config labels entirely when none are passed per call", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_labels_fallback",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", labels: { env: "prod" } }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
        });

        const attribution = capturedBody["attribution"] as Record<string, unknown>;
        expect(attribution?.["labels"]).toEqual({ env: "prod" });
    });

    it("threads per-call workload_id/account_id/customer_id into the request", async () => {
        let capturedBody: Record<string, unknown> = {};
        mockFetch((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return jsonResponse({
                decision: "allow",
                record_id: "rec_attr_ids",
                metering: { cost_usd: "0", tokens_in: 0, tokens_out: 0 },
                result: { status_code: 200, body: { choices: [{ message: { content: "ok" } }] } },
            });
        });

        const client = new AiGatewayClient(
            new AiGatewayConfig({
                gateway_url: "http://localhost:7080",
                workload_id: "wl_config",
                account_id: "acc_config",
                customer_id: "cust_config",
            }),
        );
        await client.execute({
            messages: [{ role: "user", content: "hi" }],
            provider: "openai",
            model: "gpt-4o",
            workload_id: "wl_call",
            account_id: "acc_call",
            customer_id: "cust_call",
        });

        expect(capturedBody["workload_id"]).toBe("wl_call");
        const attribution = capturedBody["attribution"] as Record<string, unknown>;
        expect(attribution?.["account_id"]).toBe("acc_call");
        expect(attribution?.["customer_id"]).toBe("cust_call");
    });
});
