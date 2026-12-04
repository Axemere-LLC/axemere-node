import OpenAI, { AzureOpenAI } from "openai";
import { AiGatewayConfig } from "@axemere/gateway";
import { openaiClient, azureOpenAIClient } from "./index";

describe("openaiClient()", () => {
    it("returns an OpenAI instance", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080" });
        const client = openaiClient(cfg);
        expect(client).toBeInstanceOf(OpenAI);
    });

    it("uses proxyUrl(openai) + v1/ as baseURL", () => {
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "tok_test",
            project_id: "",
            account_id: "",
            customer_id: "",
        });
        const client = openaiClient(cfg);
        // OpenAI stores the resolved baseURL on the instance
        expect((client as unknown as { baseURL: string }).baseURL).toBe(
            "http://localhost:7080/proxy/openai/k/tok_test/v1/",
        );
    });

    it("falls back to sentinel apiKey when gateway_token is empty", () => {
        const cfg = new AiGatewayConfig({ gateway_url: "http://localhost:7080", gateway_token: "" });
        const client = openaiClient(cfg);
        expect((client as unknown as { apiKey: string }).apiKey).toBe("axemere-gateway");
    });

    it("uses gateway_token as apiKey when set", () => {
        const cfg = new AiGatewayConfig({
            gateway_url: "http://localhost:7080",
            gateway_token: "my_token",
        });
        const client = openaiClient(cfg);
        expect((client as unknown as { apiKey: string }).apiKey).toBe("my_token");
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
});
