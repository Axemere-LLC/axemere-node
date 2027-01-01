import { AiGatewayConfig, PROVIDER_ROUTES } from "@axemere/gateway";
import { ChatAiGateway, QuotaExceededError, aiGatewayOpenAIClient, aiGatewayAnthropicClient } from "./index";

describe("ChatAiGateway — construction", () => {
    it("can be instantiated with a valid provider", () => {
        expect(
            () =>
                new ChatAiGateway({
                    provider: "openai",
                    model: "gpt-4o-mini",
                    config: new AiGatewayConfig({ gateway_url: "http://localhost:7080" }),
                }),
        ).not.toThrow();
    });

    it("throws on unsupported provider", () => {
        expect(
            () =>
                new ChatAiGateway({
                    provider: "not-a-real-provider",
                    model: "some-model",
                }),
        ).toThrow(/Unsupported provider/);
    });

    it("defaults maxTokens to 256", () => {
        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini" });
        expect(llm.maxTokens).toBe(256);
    });

    it("respects caller-supplied maxTokens", () => {
        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", maxTokens: 1024 });
        expect(llm.maxTokens).toBe(1024);
    });

    it("_llmType returns 'axemere-gateway'", () => {
        const llm = new ChatAiGateway({ provider: "anthropic", model: "claude-haiku-4-5-20251001" });
        expect(llm._llmType()).toBe("axemere-gateway");
    });

    it("supports every provider in the shared routing table", () => {
        for (const provider of Object.keys(PROVIDER_ROUTES)) {
            expect(
                () => new ChatAiGateway({ provider, model: "some-model" }),
            ).not.toThrow();
        }
    });

    it("supports the google alias for gemini", () => {
        expect(
            () => new ChatAiGateway({ provider: "google", model: "some-model" }),
        ).not.toThrow();
    });
});

describe("ChatAiGateway — _generate wire body", () => {
    function mockFetch(body: unknown, status = 200) {
        return jest.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify(body), {
                status,
                headers: { "Content-Type": "application/json" },
            }),
        );
    }

    afterEach(() => jest.restoreAllMocks());

    const cfg = new AiGatewayConfig({
        gateway_url: "http://localhost:7080",
        gateway_token: "tok_test",
    });

    it("sends correct action type and target_host for openai", async () => {
        let capturedBody: Record<string, unknown> = {};
        jest.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        decision: "allow",
                        record_id: "rec_1",
                        metering: {},
                        result: {
                            status_code: 200,
                            body: { choices: [{ message: { content: "Hello!" } }] },
                        },
                    }),
                    { status: 200 },
                ),
            );
        });

        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        await llm.invoke("hi");

        const action = capturedBody["action"] as Record<string, unknown>;
        expect(action["target_host"]).toBe("api.openai.com");
        expect(action["target_path"]).toBe("/v1/chat/completions");
        expect((action["params"] as Record<string, unknown>)["model"]).toBe("gpt-4o-mini");
    });

    it("sends correct target_host for anthropic", async () => {
        let capturedBody: Record<string, unknown> = {};
        jest.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
            capturedBody = JSON.parse(init?.body as string) as Record<string, unknown>;
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        decision: "allow",
                        record_id: "rec_2",
                        metering: {},
                        result: {
                            status_code: 200,
                            body: { content: [{ type: "text", text: "Hi!" }] },
                        },
                    }),
                    { status: 200 },
                ),
            );
        });

        const llm = new ChatAiGateway({
            provider: "anthropic",
            model: "claude-haiku-4-5-20251001",
            config: cfg,
        });
        await llm.invoke("hi");

        const action = capturedBody["action"] as Record<string, unknown>;
        expect(action["target_host"]).toBe("api.anthropic.com");
    });

    it("throws PolicyDeniedError on decision=deny", async () => {
        mockFetch({ decision: "deny", reason: "budget exceeded", record_id: "rec_3" });
        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        await expect(llm.invoke("hi")).rejects.toMatchObject({ reason: "budget exceeded" });
    });

    it("throws GatewayError on HTTP 500", async () => {
        mockFetch({ error: "internal" }, 500);
        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        await expect(llm.invoke("hi")).rejects.toBeInstanceOf(Error);
    });

    it("throws QuotaExceededError on the gateway's own HTTP 429 (axemere-sdks#72)", async () => {
        // ChatAiGateway has its own independent error handling (doesn't
        // delegate to AiGatewayClient) and never raised QuotaExceededError
        // for the gateway's own top-level 429, in either _generate or _stream.
        mockFetch(
            {
                error: "quota_exceeded",
                message: "Axemere quota for organization org_x: ...",
                upgrade_url: "https://up",
                code: "rate_limited",
            },
            429,
        );
        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        try {
            await llm.invoke("hi");
            throw new Error("expected QuotaExceededError");
        } catch (err) {
            expect(err).toBeInstanceOf(QuotaExceededError);
            expect((err as QuotaExceededError).upgrade_url).toBe("https://up");
            expect((err as QuotaExceededError).code).toBe("rate_limited");
        }
    });
});

describe("ChatAiGateway — _stream (openai format, list-shaped delta.content)", () => {
    // axemere-sdks#56: reasoning models (e.g. mistral-large-latest) send
    // delta.content as a list of typed blocks instead of a plain string.
    // Confirms the fix extracts only {type: "text"} blocks and drops
    // {type: "thinking"} blocks, instead of yielding the raw list.
    function mockSseFetch(lines: string[]) {
        const body = lines.map((l) => `data: ${l}\n\n`).join("") + "data: [DONE]\n\n";
        return jest.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
        );
    }

    afterEach(() => jest.restoreAllMocks());

    const cfg = new AiGatewayConfig({
        gateway_url: "http://localhost:7080",
        gateway_token: "tok_test",
    });

    async function collectText(llm: ChatAiGateway): Promise<string> {
        let text = "";
        for await (const chunk of llm._stream([], {} as never)) {
            text += chunk.text ?? "";
        }
        return text;
    }

    it("extracts the text block and skips the thinking block", async () => {
        mockSseFetch([
            JSON.stringify({
                choices: [{
                    delta: {
                        content: [
                            { type: "thinking", thinking: [{ type: "text", text: "reasoning..." }] },
                        ],
                    },
                }],
            }),
            JSON.stringify({
                choices: [{
                    delta: {
                        content: [
                            { type: "thinking", thinking: [{ type: "text", text: "more reasoning..." }] },
                            { type: "text", text: "Hello there!" },
                        ],
                    },
                }],
            }),
        ]);

        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        expect(await collectText(llm)).toBe("Hello there!");
    });

    it("still handles plain string content (non-reasoning models)", async () => {
        mockSseFetch([
            JSON.stringify({ choices: [{ delta: { content: "Hello" } }] }),
            JSON.stringify({ choices: [{ delta: { content: " there!" } }] }),
        ]);

        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        expect(await collectText(llm)).toBe("Hello there!");
    });
});

describe("ChatAiGateway — _stream gateway-level errors (axemere-sdks#72)", () => {
    afterEach(() => jest.restoreAllMocks());

    const cfg = new AiGatewayConfig({
        gateway_url: "http://localhost:7080",
        gateway_token: "tok_test",
    });

    it("throws QuotaExceededError on the gateway's own HTTP 429", async () => {
        jest.spyOn(globalThis, "fetch").mockResolvedValue(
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

        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini", config: cfg });
        let caught: unknown;
        try {
            for await (const _chunk of llm._stream([], {} as never)) { /* drain */ }
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(QuotaExceededError);
        expect((caught as QuotaExceededError).upgrade_url).toBe("https://up");
        expect((caught as QuotaExceededError).code).toBe("rate_limited");
    });
});

describe("proxy re-exports", () => {
    it("aiGatewayOpenAIClient is a function", () => {
        expect(typeof aiGatewayOpenAIClient).toBe("function");
    });

    it("aiGatewayAnthropicClient is a function", () => {
        expect(typeof aiGatewayAnthropicClient).toBe("function");
    });
});
