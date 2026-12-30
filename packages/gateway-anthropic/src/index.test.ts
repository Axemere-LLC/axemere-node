import Anthropic from "@anthropic-ai/sdk";
import { AiGatewayConfig } from "@axemere/gateway";
import { anthropicClient } from "./index";

function headersOf(client: Anthropic): Record<string, string> {
    return (client as unknown as { _options: { defaultHeaders: Record<string, string> } })
        ._options.defaultHeaders;
}

describe("anthropicClient()", () => {
    it("returns an Anthropic instance", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = anthropicClient(cfg);
        expect(client).toBeInstanceOf(Anthropic);
    });

    it("uses the bare gateway URL as baseURL, not a /proxy/anthropic/ prefix", () => {
        // header-based routing (X-MVGC-Target-Host), matching azureOpenAIClient()/
        // genaiClient() -- not cfg.proxyUrl(), which has no way to carry labels.
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
        });
        const client = anthropicClient(cfg);
        expect((client as unknown as { baseURL: string }).baseURL).toBe("http://localhost:7080");
    });

    it("sets X-MVGC-Target-Host to api.anthropic.com", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = anthropicClient(cfg);
        expect(headersOf(client)["X-MVGC-Target-Host"]).toBe("api.anthropic.com");
    });

    it("sends workload/project/account/customer/label attribution headers", () => {
        // The exact gap axemere-sdks#31 reported: proxyUrl()-based routing could
        // carry workload/project/account/customer in the URL path, but never
        // labels at all, since there's no URL-path encoding for a dict. Every
        // one of these must now actually reach the gateway as a header.
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
            workload_id: "wl_1",
            project_id: "proj_1",
            account_id: "acc_1",
            customer_id: "cust_1",
            labels: { env: "prod" },
        });
        const client = anthropicClient(cfg);
        const headers = headersOf(client);
        expect(headers["Authorization"]).toBe("Bearer tok_test");
        expect(headers["X-MVGC-Workload-ID"]).toBe("wl_1");
        expect(headers["X-MVGC-Project-ID"]).toBe("proj_1");
        expect(headers["X-MVGC-Account-ID"]).toBe("acc_1");
        expect(headers["X-MVGC-Customer-ID"]).toBe("cust_1");
        expect(headers["X-MVGC-Labels"]).toBe(JSON.stringify({ env: "prod" }));
    });

    it("merges a caller-supplied defaultHeaders with the gateway's own instead of replacing them", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080", workload_id: "wl_1" });
        const client = anthropicClient(cfg, { defaultHeaders: { "X-Custom": "1" } });
        const headers = headersOf(client);
        expect(headers["X-Custom"]).toBe("1");
        expect(headers["X-MVGC-Workload-ID"]).toBe("wl_1");
    });

    it("uses the placeholder apiKey regardless of gateway_token — the real credential is held by the gateway", () => {
        const withoutToken = anthropicClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "" }),
        );
        expect((withoutToken as unknown as { apiKey: string }).apiKey).toBe("axemere-proxy-managed");

        const withToken = anthropicClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "tok_test" }),
        );
        expect((withToken as unknown as { apiKey: string }).apiKey).toBe("axemere-proxy-managed");
    });

    it("constructs with default config when no config passed", () => {
        delete process.env["AXEMERE_GATEWAY_URL"];
        delete process.env["AXEMERE_GATEWAY_TOKEN"];
        expect(() => anthropicClient()).not.toThrow();
    });

    it("merges extra options after gateway defaults", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = anthropicClient(cfg, { maxRetries: 0 });
        expect((client as unknown as { maxRetries: number }).maxRetries).toBe(0);
    });
});
