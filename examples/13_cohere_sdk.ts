/**
 * Example 13: Cohere via the Axemere AI Gateway
 *
 * Demonstrates:
 * - Single chat via Cohere's /v2/chat REST API, routed through the gateway
 * - Multi-turn conversation with message history
 *
 * No @axemere/gateway-cohere wrapper exists (same as Python/Go) — raw fetch
 * plus aiGatewayHeaders() is the right tool for any HTTP API that doesn't
 * have a dedicated Axemere AI Gateway SDK wrapper. The request is sent to
 * the gateway's own URL (not a /proxy/cohere/ prefix) with
 * X-MVGC-Target-Host telling the gateway where to actually forward it —
 * the gateway injects the real Cohere credential; no Cohere API key is
 * needed in this process.
 *
 * Run:
 *   pnpm run:13
 *   # or: npx ts-node 13_cohere_sdk.ts
 */

import dotenv from "dotenv";
import { AiGatewayConfig, aiGatewayHeaders } from "@axemere/gateway";

const MODEL = "command-a-03-2025";
const COHERE_TARGET_HOST = "api.cohere.com";

type CohereResponse = {
    message?: { content?: Array<{ text?: string }> };
};

async function cohereChat(
    cfg: AiGatewayConfig,
    messages: Array<{ role: string; content: string }>,
): Promise<string> {
    const response = await fetch(`${cfg.gateway_url}/v2/chat`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            ...aiGatewayHeaders(cfg, { targetHost: COHERE_TARGET_HOST }),
        },
        body: JSON.stringify({ model: MODEL, messages, max_tokens: 64 }),
    });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    }
    const data = (await response.json()) as CohereResponse;
    return data.message?.content?.[0]?.text ?? "[no content]";
}

async function demoSingleChat(cfg: AiGatewayConfig): Promise<void> {
    console.log("\n--- Single chat ---");
    const reply = await cohereChat(cfg, [
        { role: "user", content: "What is 2 + 2? Answer in one sentence." },
    ]);
    console.log(`Response: ${reply}`);
}

async function demoMultiTurn(cfg: AiGatewayConfig): Promise<void> {
    console.log("\n--- Multi-turn conversation ---");
    const messages = [
        { role: "user", content: "Name three programming languages invented before 1990." },
    ];
    const first = await cohereChat(cfg, messages);
    console.log(`Round 1 -- Assistant: ${first}`);

    messages.push({ role: "assistant", content: first });
    messages.push({ role: "user", content: "Which of those is most commonly used today?" });

    const second = await cohereChat(cfg, messages);
    console.log(`Round 2 -- Assistant: ${second}`);
}

function isConnectionError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    return (
        msg.includes("econnrefused") ||
        msg.includes("fetch failed") ||
        msg.includes("connection refused") ||
        msg.includes("etimedout")
    );
}

async function main(): Promise<void> {
    dotenv.config();

    const cfg = new AiGatewayConfig();
    console.log(`Gateway: ${cfg.gateway_url}`);
    console.log(`Workload: ${cfg.workload_id}  Project: ${cfg.project_id}`);
    console.log("(Cohere API key is managed by the gateway — no key needed in this process)");

    try {
        await demoSingleChat(cfg);
        await demoMultiTurn(cfg);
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
