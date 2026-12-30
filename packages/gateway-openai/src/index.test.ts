import OpenAI, { AzureOpenAI } from "openai";
import { AiGatewayConfig } from "@axemere/gateway";
import { openaiClient, azureOpenAIClient } from "./index";

function headersOf(client: OpenAI): Record<string, string> {
    return (client as unknown as { _options: { defaultHeaders: Record<string, string> } })
        ._options.defaultHeaders;
}

describe("openaiClient()", () => {
    it("returns an OpenAI instance", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = openaiClient(cfg);
        expect(client).toBeInstanceOf(OpenAI);
    });

    it("uses the bare gateway URL + /v1 as baseURL, not a /proxy/openai/ prefix", () => {
        // header-based routing (X-MVGC-Target-Host), matching azureOpenAIClient()/
        // genaiClient() -- not cfg.proxyUrl(), which has no way to carry labels.
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
        });
        const client = openaiClient(cfg);
        expect((client as unknown as { baseURL: string }).baseURL).toBe("http://localhost:7080/v1");
    });

    it("sets X-MVGC-Target-Host to api.openai.com", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = openaiClient(cfg);
        expect(headersOf(client)["X-MVGC-Target-Host"]).toBe("api.openai.com");
    });

    it("sends workload/project/account/customer/label attribution headers", () => {
        // The exact gap axemere-sdks#31 reported for the Anthropic wrapper --
        // openaiClient() had the identical gap, not just anthropicClient().
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
            workload_id: "wl_1",
            project_id: "proj_1",
            account_id: "acc_1",
            customer_id: "cust_1",
            labels: { env: "prod" },
        });
        const client = openaiClient(cfg);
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
        const client = openaiClient(cfg, { defaultHeaders: { "X-Custom": "1" } });
        const headers = headersOf(client);
        expect(headers["X-Custom"]).toBe("1");
        expect(headers["X-MVGC-Workload-ID"]).toBe("wl_1");
    });

    it("uses the placeholder apiKey regardless of gateway_token — the real credential is held by the gateway", () => {
        const withoutToken = openaiClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "" }),
        );
        expect((withoutToken as unknown as { apiKey: string }).apiKey).toBe("axemere-proxy-managed");

        const withToken = openaiClient(
            new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "my_token" }),
        );
        expect((withToken as unknown as { apiKey: string }).apiKey).toBe("axemere-proxy-managed");
    });

    it("constructs with default config when no config passed", () => {
        delete process.env["AXEMERE_GATEWAY_URL"];
        delete process.env["AXEMERE_GATEWAY_TOKEN"];
        expect(() => openaiClient()).not.toThrow();
    });

    it("merges extra options after gateway defaults", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = openaiClient(cfg, { maxRetries: 0, timeout: 5000 });
        expect((client as unknown as { maxRetries: number }).maxRetries).toBe(0);
    });
});

describe("azureOpenAIClient()", () => {
    // Pins the fix for a real bug: Azure OpenAI has no single static host (every
    // customer gets a unique subdomain), so /proxy/azure_openai/ is NOT a
    // supported routing prefix — the gateway needs the real hostname via
    // X-MVGC-Target-Host instead. Before this factory existed, the only Node
    // example touching Azure built its own URL with cfg.proxyUrl("azure_openai"),
    // which always 404'd.
    it("returns an AzureOpenAI instance", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com");
        expect(client).toBeInstanceOf(AzureOpenAI);
    });

    it("sets baseURL to the bare gateway URL, not a /proxy/azure_openai/ prefix", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com");
        expect((client as unknown as { baseURL: string }).baseURL).toBe("http://localhost:7080/openai");
    });

    it("sets X-MVGC-Target-Host from the azureTargetHost argument", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com");
        const opts = (client as unknown as { _options: { defaultHeaders: Record<string, string> } })._options;
        expect(opts.defaultHeaders["X-MVGC-Target-Host"]).toBe("myresource.openai.azure.com");
    });

    it("falls back to AXEMERE_AZURE_ENDPOINT when azureTargetHost is omitted", () => {
        process.env["AXEMERE_AZURE_ENDPOINT"] = "env-resource.openai.azure.com";
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg);
        const opts = (client as unknown as { _options: { defaultHeaders: Record<string, string> } })._options;
        expect(opts.defaultHeaders["X-MVGC-Target-Host"]).toBe("env-resource.openai.azure.com");
        delete process.env["AXEMERE_AZURE_ENDPOINT"];
    });

    it("strips scheme and path when given a full URL instead of a bare hostname", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "https://myresource.openai.azure.com/some/path");
        const opts = (client as unknown as { _options: { defaultHeaders: Record<string, string> } })._options;
        expect(opts.defaultHeaders["X-MVGC-Target-Host"]).toBe("myresource.openai.azure.com");
    });

    it("uses the placeholder apiKey — the real credential is held by the gateway", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com");
        expect((client as unknown as { apiKey: string }).apiKey).toBe("axemere-proxy-managed");
    });

    it("merges extra options after gateway defaults", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com", { apiVersion: "2024-10-01" });
        expect((client as unknown as { apiVersion: string }).apiVersion).toBe("2024-10-01");
    });

    it("merges a caller-supplied defaultHeaders with the gateway's own instead of replacing them", () => {
        // axemere-sdks#42: defaultHeaders was spread before ...options, so any
        // caller-supplied defaultHeaders silently wiped X-MVGC-Target-Host and
        // every other gateway attribution header instead of merging with them.
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080", workload_id: "wl_1" });
        const client = azureOpenAIClient(cfg, "myresource.openai.azure.com", {
            defaultHeaders: { "X-Custom": "1" },
        });
        const opts = (client as unknown as { _options: { defaultHeaders: Record<string, string> } })._options;
        expect(opts.defaultHeaders["X-Custom"]).toBe("1");
        expect(opts.defaultHeaders["X-MVGC-Target-Host"]).toBe("myresource.openai.azure.com");
        expect(opts.defaultHeaders["X-MVGC-Workload-ID"]).toBe("wl_1");
    });
});
