/**
 * Example 11: Gemini via Explicit Mode
 *
 * Demonstrates:
 * - Sending a message to Gemini via AiGatewayClient.execute() (explicit mode)
 * - Tool calling: OpenAI-shaped tools translated into Gemini's native shape
 *
 * Node had no Gemini coverage at all in examples before this — this fills
 * that gap with the explicit-mode half of the proxy/explicit pair.
 *
 * Run:
 *   pnpm run:11
 *   # or: npx ts-node 11_gemini_explicit.ts
 */

import dotenv from "dotenv";
import { AiGatewayConfig, AiGatewayClient, PolicyDeniedError, GatewayError } from "@axemere/gateway";

async function demoSingleTurn(client: AiGatewayClient): Promise<void> {
    console.log("\n--- Gemini via gateway (explicit mode) ---");
    const response = await client.execute({
        messages: [{ role: "user", content: "What is 2 + 2? Answer in one sentence." }],
        provider: "gemini",
        model: "gemini-3.8-flash",
        max_tokens: 200,
    });
    console.log(`Response: ${response.content}`);
    console.log(`Record ID: ${response.record_id}`);
}

async function demoToolCalling(client: AiGatewayClient): Promise<void> {
    // OpenAI-shaped tool definition — execute() translates it into Gemini's
    // native functionDeclarations shape before sending it upstream.
    console.log("\n--- Gemini tool calling (explicit mode) ---");
    const response = await client.execute({
        messages: [{ role: "user", content: "What is the weather in Boston?" }],
        provider: "gemini",
        model: "gemini-3.8-flash",
        max_tokens: 200,
        tools: [{
            type: "function",
            function: {
                name: "get_weather",
                description: "Get the current weather for a location",
                parameters: {
                    type: "object",
                    properties: { location: { type: "string", description: "City name" } },
                    required: ["location"],
                },
            },
        }],
    });
    if (response.tool_calls.length > 0) {
        const call = response.tool_calls[0];
        console.log(`Tool call: ${call.name}(${call.arguments})`);
    } else {
        console.log(`No tool call made. Response: ${response.content}`);
    }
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

    const client = new AiGatewayClient(cfg);

    try {
        await demoSingleTurn(client);
        await demoToolCalling(client);
    } catch (err) {
        if (isConnectionError(err)) {
            console.log(`\nConnectivity error: ${err instanceof Error ? err.message : err}`);
            console.log("Is the Axemere gateway running? Try: docker compose up -d");
            process.exit(0);
        }
        if (err instanceof PolicyDeniedError) {
            console.log(`\nPolicy denied: ${err.message}`);
            process.exit(1);
        }
        if (err instanceof GatewayError) {
            console.log(`\nGateway error: ${err.message}`);
            process.exit(1);
        }
        throw err;
    }
}

main().catch((err) => {
    console.error("Unexpected error:", err);
    process.exit(1);
});
