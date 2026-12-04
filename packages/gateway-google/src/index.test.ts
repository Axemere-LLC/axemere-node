import { GoogleGenAI } from "@google/genai";
import { AiGatewayConfig } from "@axemere/gateway";
import { genaiClient } from "./index";

// Param types derive from the global fetch signature to stay portable across
// the @types/node / DOM lib differences (no reliance on a global RequestInfo).
type ExposedHttpOptions = {
    baseUrl?: string;
    headers?: Record<string, string>;
    fetch?: (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
    ) => Promise<Response>;
};

function httpOptionsOf(client: GoogleGenAI): ExposedHttpOptions {
    return (client as unknown as { httpOptions: ExposedHttpOptions }).httpOptions;
}

describe("genaiClient()", () => {
    it("returns a GoogleGenAI instance", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = genaiClient(cfg);
        expect(client).toBeInstanceOf(GoogleGenAI);
    });

    it("constructs with default config when no config passed", () => {
        delete process.env["AXEMERE_GATEWAY_URL"];
        delete process.env["AXEMERE_GATEWAY_TOKEN"];
        expect(() => genaiClient()).not.toThrow();
    });

    it("sets baseUrl to the gateway URL", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = genaiClient(cfg);
        expect(httpOptionsOf(client).baseUrl).toBe("http://localhost:7080");
    });

    it("injects Authorization header from gateway_token", () => {
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
        });
        const client = genaiClient(cfg);
        expect(httpOptionsOf(client).headers?.["Authorization"]).toBe("Bearer tok_test");
    });

    it("sets X-MVGC-Target-Host to generativelanguage.googleapis.com", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = genaiClient(cfg);
        expect(httpOptionsOf(client).headers?.["X-MVGC-Target-Host"]).toBe(
            "generativelanguage.googleapis.com",
        );
    });

    // Pins the real bug this migration fixed: the previous @google/generative-ai
    // based implementation had no way to stop the SDK from sending the
    // placeholder apiKey as a real "x-goog-api-key" header, which the gateway
    // treats as a BYOK declaration and forwards to Google verbatim — Google
    // then rejects it as an invalid key. Live-verified against a real gateway.
    describe("x-goog-api-key stripping", () => {
        afterEach(() => jest.restoreAllMocks());

        it("removes x-goog-api-key before the request reaches fetch", async () => {
            const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
            const client = genaiClient(cfg);

            let capturedHeaders: Headers | undefined;
            jest.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
                capturedHeaders = new Headers(init?.headers);
                return new Response(JSON.stringify({}), { status: 200 });
            });

            await httpOptionsOf(client).fetch?.("http://localhost:7080/v1beta/models/x", {
                method: "POST",
                headers: { "x-goog-api-key": "axemere-proxy-managed", "content-type": "application/json" },
            });

            expect(capturedHeaders?.has("x-goog-api-key")).toBe(false);
            expect(capturedHeaders?.get("content-type")).toBe("application/json");
        });
    });
});
