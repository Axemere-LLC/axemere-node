/**
 * Example 14: OpenAI-Compatible Providers (Generic Pattern)
 *
 * Demonstrates:
 * - Explicit mode (AiGatewayClient.execute()) against two openai_compat providers
 * - Proxy mode (raw openai SDK) against the same two providers
 * - That both patterns are provider-agnostic: swap PROVIDER + MODEL and the
 *   same code works for any of the openai_compat providers below
 *
 * All of these share OpenAI's exact request/response shape server-side
 * (internal/connectors/openai_compat), so a single pattern covers all of
 * them rather than needing one example per provider:
 *
 *   deepseek, mistral, xai, perplexity, groq, together, fireworks,
 *   openrouter, nvidia-nim, upstage, qwen, moonshot, minimax, bytedance,
 *   stepfun, zhipu
 *
 * Run:
 *   pnpm run:14
 *   # or: npx ts-node 14_openai_compat_providers.ts
 */

import dotenv from "dotenv";
import OpenAI from "openai";
import { AiGatewayConfig, AiGatewayClient, PROVIDER_ROUTES, PLACEHOLDER_API_KEY, aiGatewayHeaders } from "@axemere/gateway";

// Pick any two from the docstring's list — the code below doesn't change.
const PROVIDERS: Array<{ provider: string; model: string }> = [
    { provider: "deepseek", model: "deepseek-chat" },
    { provider: "mistral", model: "mistral-small-latest" },
];

async function demoExplicitMode(client: AiGatewayClient, provider: string, model: string): Promise<void> {
    console.log(`\n--- Explicit mode: ${provider}/${model} ---`);
    const response = await client.execute({
        messages: [{ role: "user", content: "Say 'explicit mode works' in one sentence." }],
        provider,
        model,
        max_tokens: 64,
    });
    console.log(`Response: ${response.content}`);
}

async function demoProxyMode(cfg: AiGatewayConfig, provider: string, model: string): Promise<void> {
    console.log(`\n--- Proxy mode: ${provider}/${model} ---`);
    // No dedicated wrapper exists for openai_compat providers (same situation
    // as Cohere) — the official openai SDK works directly since these
    // providers all speak OpenAI's exact request/response shape. Point it at
    // the gateway's bare URL with X-MVGC-Target-Host set to the provider's
    // real host, the same way openaiClient() does internally for "openai".
    const targetHost = PROVIDER_ROUTES[provider].host;
    const client = new OpenAI({
        baseURL: `${cfg.gateway_url}/v1`,
        apiKey: PLACEHOLDER_API_KEY,
        defaultHeaders: aiGatewayHeaders(cfg, { targetHost }),
    });
    const response = await client.chat.completions.create({
        model,
        max_tokens: 64,
        messages: [{ role: "user", content: "Say 'proxy mode works' in one sentence." }],
    });
    console.log(`Response: ${response.choices[0].message.content}`);
}

function isConnectionError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    return (
        msg.includes("econnrefused") ||
        msg.includes("connection error") ||
        msg.includes("fetch failed") ||
        (msg.includes("connect") && msg.includes("refused"))
    );
}

async function main(): Promise<void> {
    dotenv.config();

    const cfg = new AiGatewayConfig();
    console.log(`Gateway: ${cfg.gateway_url}`);
    console.log(`Workload: ${cfg.workload_id}  Project: ${cfg.project_id}`);

    const client = new AiGatewayClient(cfg);

    try {
        for (const { provider, model } of PROVIDERS) {
            await demoExplicitMode(client, provider, model);
            await demoProxyMode(cfg, provider, model);
        }
    } catch (err) {
        if (isConnectionError(err)) {
            console.log(`\nConnectivity error: ${err instanceof Error ? err.message : err}`);
            console.log("Is the Axemere gateway running? Try: docker compose up -d");
            process.exit(0);
        }
        console.error(`\nError: ${err instanceof Error ? err.message : err}`);
        process.exit(1);
    }
}

main().catch((err) => {
    console.error("Unexpected error:", err);
    process.exit(1);
});
