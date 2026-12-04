import { AiGatewayConfig } from "@axemere/gateway";
import { ChatAiGateway } from "./index";

/**
 * Pins a real bug: ChatAiGateway had no working tool-calling at all.
 * bindTools() didn't exist, _buildActionRequest's `tools` parameter was
 * never populated at any real call site, and the Gemini response parser
 * never looked for functionCall parts — so even with tools somehow
 * forwarded, a real Gemini tool call would still come back with an empty
 * AIMessage.tool_calls list.
 */

const weatherTool = {
    name: "get_weather",
    description: "Get the current weather for a location",
    schema: {
        type: "object",
        properties: { location: { type: "string" } },
        required: ["location"],
    },
};

function mockFetch(bodyFactory: (capturedParams: Record<string, unknown>) => unknown) {
    let capturedParams: Record<string, unknown> = {};
    jest.spyOn(globalThis, "fetch").mockImplementation((_, init) => {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        capturedParams = (body["action"] as Record<string, unknown>)["params"] as Record<string, unknown>;
        return Promise.resolve(
            new Response(JSON.stringify(bodyFactory(capturedParams)), { status: 200 }),
        );
    });
    return () => capturedParams;
}

afterEach(() => jest.restoreAllMocks());

describe("ChatAiGateway.bindTools — request shape per provider", () => {
    it("forwards OpenAI-shaped tools untouched for openai", async () => {
        const getParams = mockFetch(() => ({
            decision: "allow",
            record_id: "rec_1",
            result: { status_code: 200, body: { choices: [{ message: { content: "" } }] } },
        }));

        const llm = new ChatAiGateway({ provider: "openai", model: "gpt-4o-mini" });
        await llm.bindTools([weatherTool]).invoke("weather?");

        const tools = getParams()["tools"] as Array<Record<string, unknown>>;
        expect(tools[0]["type"]).toBe("function");
        expect((tools[0]["function"] as Record<string, unknown>)["name"]).toBe("get_weather");
    });

    it("translates tools into Anthropic's native custom-tool shape", async () => {
        const getParams = mockFetch(() => ({
            decision: "allow",
            record_id: "rec_2",
            result: { status_code: 200, body: { content: [] } },
        }));

        const llm = new ChatAiGateway({ provider: "anthropic", model: "claude-haiku-4-5-20251001" });
        await llm.bindTools([weatherTool]).invoke("weather?");

        const tools = getParams()["tools"] as Array<Record<string, unknown>>;
        expect(tools).toEqual([{
            name: "get_weather",
            description: "Get the current weather for a location",
            input_schema: weatherTool.schema,
        }]);
    });

    it("translates tools into Gemini's functionDeclarations shape (previously dropped entirely)", async () => {
        const getParams = mockFetch(() => ({
            decision: "allow",
            record_id: "rec_3",
            result: { status_code: 200, body: { candidates: [{ content: { parts: [] } }] } },
        }));

        const llm = new ChatAiGateway({ provider: "gemini", model: "gemini-3.8-flash" });
        await llm.bindTools([weatherTool]).invoke("weather?");

        const tools = getParams()["tools"] as Array<Record<string, unknown>>;
        expect(tools).toHaveLength(1);
        const declarations = tools[0]["functionDeclarations"] as Array<Record<string, unknown>>;
        expect(declarations[0]["name"]).toBe("get_weather");
    });
});

describe("ChatAiGateway — Gemini response tool_calls parsing", () => {
    it("extracts a functionCall part into AIMessage.tool_calls", async () => {
        mockFetch(() => ({
            decision: "allow",
            record_id: "rec_4",
            result: {
                status_code: 200,
                body: {
                    candidates: [{
                        content: {
                            parts: [{ functionCall: { name: "get_weather", args: { location: "Boston" } } }],
                        },
                    }],
                },
            },
        }));

        const llm = new ChatAiGateway({ provider: "gemini", model: "gemini-3.8-flash" });
        const res = await llm.bindTools([weatherTool]).invoke("weather?");

        expect(res.tool_calls).toHaveLength(1);
        expect(res.tool_calls?.[0].name).toBe("get_weather");
        expect(res.tool_calls?.[0].args).toEqual({ location: "Boston" });
    });

    it("returns no tool_calls for a text-only response", async () => {
        mockFetch(() => ({
            decision: "allow",
            record_id: "rec_5",
            result: {
                status_code: 200,
                body: { candidates: [{ content: { parts: [{ text: "hello" }] } }] },
            },
        }));

        const llm = new ChatAiGateway({ provider: "gemini", model: "gemini-3.8-flash" });
        const res = await llm.invoke("hi");

        expect(res.content).toBe("hello");
        expect(res.tool_calls ?? []).toHaveLength(0);
    });
});
