/**
 * Example 12: Gemini SDK Drop-in Replacement
 *
 * Demonstrates:
 * - Using genaiClient() from @axemere/gateway-google as a drop-in for @google/genai
 * - Single generation call routed through the Axemere gateway
 * - Multi-turn conversation via chats.create()
 * - Error handling for connectivity and policy errors
 *
 * genaiClient() routes every request through the gateway by injecting the
 * gateway's base URL and auth headers automatically — no per-request
 * configuration needed.
 *
 * Run:
 *   pnpm run:12
 *   # or: npx ts-node 12_gemini_sdk.ts
 */

import dotenv from "dotenv";
import { AiGatewayConfig } from "@axemere/gateway";
import { genaiClient } from "@axemere/gateway-google";

const MODEL = "gemini-3.8-flash";

async function demoSingleGeneration(ai: ReturnType<typeof genaiClient>): Promise<void> {
    console.log("\n--- Single generation ---");
    const response = await ai.models.generateContent({
        model: MODEL,
        contents: "What is 2 + 2? Answer in one sentence.",
    });
    console.log(`Response: ${response.text}`);
}

async function demoMultiTurn(ai: ReturnType<typeof genaiClient>): Promise<void> {
    console.log("\n--- Multi-turn conversation ---");
    const chat = ai.chats.create({ model: MODEL });

    const first = await chat.sendMessage({ message: "Name the three primary colors." });
    console.log(`Round 1 -- Model: ${first.text}`);

    const second = await chat.sendMessage({
        message: "Which of those do you get by mixing red and blue?",
    });
    console.log(`Round 2 -- Model: ${second.text}`);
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

    const ai = genaiClient(cfg);

    try {
        await demoSingleGeneration(ai);
        await demoMultiTurn(ai);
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
