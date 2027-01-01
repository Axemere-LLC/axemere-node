import { randomUUID } from "node:crypto";
import { uuidv7 } from "uuidv7";
import { AiGatewayConfig } from "./config";
import { ExecuteParams, ExecuteResponse, LabelsDropped, Message, StreamChunk, Metering, ToolCall } from "./types";
import { GatewayError, PolicyDeniedError, QuotaExceededError, GatewayTimeoutError } from "./errors";
import { PROVIDER_ROUTES } from "./providers";

// Response header the gateway sets when it drops one or more attribution
// labels (over the per-call cap, invalid key/value, or an unparseable
// labels header on the request).
const LABELS_DROPPED_HEADER = "X-MVGC-Labels-Dropped";

type WireAttribution = {
    project_id?: string;
    account_id?: string;
    customer_id?: string;
    labels?: Record<string, string>;
};

type WireBody = {
    schema: string;
    request_id: string;
    org_id: string;
    workload_id: string;
    ingress_mode: string;
    action: {
        type: string;
        method: string;
        target_host: string;
        target_path: string;
        params: Record<string, unknown>;
    };
    attribution?: WireAttribution;
    delegation_token?: string;
    credential_hint?: string;
};

/**
 * Client for the Axemere AI Gateway explicit action API.
 *
 * Wraps the gateway's `/v1/actions:execute` endpoint, building the wire request
 * from {@link ExecuteParams}, applying attribution and delegation, and normalizing
 * provider responses (OpenAI- and Anthropic-style) into a uniform shape.
 *
 * @example
 * ```ts
 * const client = new AiGatewayClient(new AiGatewayConfig());
 * const res = await client.execute({
 *   provider: "openai",
 *   model: "gpt-4o-mini",
 *   messages: [{ role: "user", content: "Hello" }],
 * });
 * console.log(res.content);
 * ```
 */
export class AiGatewayClient {
    private readonly config: AiGatewayConfig;

    constructor(config: AiGatewayConfig) {
        this.config = config;
    }

    /**
     * Executes a governed AI request through the gateway.
     *
     * Resolves provider/model and attribution from {@link ExecuteParams}, falling
     * back to the {@link AiGatewayConfig} defaults. When `stream` is `true` the
     * returned promise resolves to an async-iterable of {@link StreamChunk};
     * otherwise it resolves to a single {@link ExecuteResponse}.
     *
     * @param params - Request parameters: messages plus optional provider, model,
     *   attribution fields, delegation token, and provider-specific passthrough.
     * @returns The completed response, or a stream of chunks when `stream: true`.
     * @throws {GatewayError} On missing config (provider/model),
     *   network failure, or non-OK gateway/provider status.
     * @throws {PolicyDeniedError} When the gateway denies the request by policy.
     * @throws {QuotaExceededError} When a spend/quota limit is exceeded (HTTP 429).
     * @throws {GatewayTimeoutError} When the request times out (client or HTTP 504).
     */
    execute(params: ExecuteParams & { stream?: false }): Promise<ExecuteResponse>;
    execute(params: ExecuteParams & { stream: true }): Promise<AsyncIterable<StreamChunk>>;
    execute(params: ExecuteParams): Promise<ExecuteResponse | AsyncIterable<StreamChunk>>;
    async execute(params: ExecuteParams): Promise<ExecuteResponse | AsyncIterable<StreamChunk>> {
        const provider = (params.provider as string | undefined) ?? this.config.default_provider;
        const model = (params.model as string | undefined) ?? this.config.default_model;

        if (!provider) {
            throw new GatewayError("provider is required");
        }
        if (!model) {
            throw new GatewayError("model is required");
        }

        const route = PROVIDER_ROUTES[provider];
        if (!route) {
            throw new GatewayError(`unknown provider: ${provider}`);
        }

        const target_host = (params.target_host as string | undefined) ?? route.host;
        if (!target_host) {
            throw new GatewayError(
                `provider "${provider}" has no default host; pass target_host explicitly`,
            );
        }

        const workload_id  = (params.workload_id  as string | undefined) ?? this.config.workload_id;
        const project_id   = (params.project_id   as string | undefined) ?? this.config.project_id;
        const account_id   = (params.account_id   as string | undefined) ?? this.config.account_id;
        const customer_id  = (params.customer_id  as string | undefined) ?? this.config.customer_id;
        // Merge, not replace: config labels are the base, per-call labels are
        // overlaid on top with per-call keys winning on conflict. Matches the
        // Go SDK and the sdk-interface-contract spec — a caller passing one
        // label per call must not blow away every config-level label.
        const labels = { ...this.config.labels, ...(params.labels as Record<string, string> | undefined) };
        const provider_api_key = (params.provider_api_key as string | undefined) ?? this.config.provider_api_key;

        const target_path = route.path.replace("{model}", model);

        // Build provider_params: strip known SDK fields, pass remaining through.
        const {
            messages,
            provider: _p,
            model: _m,
            target_host: _th,
            workload_id: _wl,
            project_id: _pi,
            account_id: _ai,
            customer_id: _ci,
            labels: _lb,
            provider_api_key: _pak,
            delegation_token,
            stream,
            ...extra_params
        } = params;

        let provider_params: Record<string, unknown>;
        if (route.format === "anthropic") {
            provider_params = buildAnthropicParams(model, messages, extra_params);
        } else if (route.format === "gemini") {
            provider_params = buildGeminiParams(messages, extra_params);
        } else {
            provider_params = {
                model,
                messages,
                max_tokens: (extra_params["max_tokens"] as number | undefined) ?? 256,
                ...extra_params,
            };
        }

        if (stream) {
            provider_params["stream"] = true;
        }

        // Build wire body.
        const body: WireBody = {
            schema: "mvgc.action_request.v2",
            request_id: uuidv7(),
            org_id: "",
            workload_id: workload_id ?? "",
            ingress_mode: "explicit_action_request",
            action: {
                type: "ai.infer",
                method: "POST",
                target_host,
                target_path,
                params: provider_params,
            },
        };

        // Attribution — omit if all fields are empty.
        const attribution: WireAttribution = {};
        if (project_id)  attribution.project_id  = project_id;
        if (account_id)  attribution.account_id  = account_id;
        if (customer_id) attribution.customer_id = customer_id;
        if (labels && Object.keys(labels).length > 0) attribution.labels = labels;
        if (Object.keys(attribution).length > 0) {
            body.attribution = attribution;
        }

        if (delegation_token) {
            body.delegation_token = delegation_token as string;
        }
        if (provider_api_key) {
            body.credential_hint = provider_api_key;
        }

        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };
        if (this.config.gateway_token) {
            headers["Authorization"] = `Bearer ${this.config.gateway_token}`;
        }

        const url = `${this.config.gateway_url}/v1/actions:execute`;

        // Apply timeout to connection establishment for all requests.
        // The timeout is cleared in the finally block once response headers arrive,
        // so streaming payloads are not cut off by this timer.
        const controller = new AbortController();
        const timeoutMs = this.config.timeout * 1000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

        let response: Response;
        try {
            response = await fetch(url, {
                method: "POST",
                headers,
                body: JSON.stringify(body),
                signal: controller.signal,
            });
        } catch (err: unknown) {
            if (err instanceof Error && err.name === "AbortError") {
                throw new GatewayTimeoutError("Request timed out");
            }
            throw new GatewayError(
                `Network error: ${err instanceof Error ? err.message : String(err)}`,
            );
        } finally {
            clearTimeout(timeoutId);
        }

        if (response.status === 504) {
            throw new GatewayTimeoutError("Gateway timeout (HTTP 504)");
        }

        if (stream) {
            return parseStreamResponse(response, provider);
        }

        const result = await parseResponse(response, provider);
        result.labels_dropped = parseLabelsDroppedHeader(response.headers.get(LABELS_DROPPED_HEADER));
        logLabelsDropped(result.labels_dropped);
        return result;
    }
}

// Parses the X-MVGC-Labels-Dropped response header, formatted as
// "<count>; reasons=<csv>; keys=<csv>" (keys only — label values are never
// included). Returns undefined when the header is absent (nothing was
// dropped).
//
// Parsing is lenient: an unparseable count defaults to 0 rather than
// discarding the whole header, since the gateway is the sole producer of
// this format and a strict parser would only turn a minor server-side
// formatting change into a client-side crash.
function parseLabelsDroppedHeader(raw: string | null): LabelsDropped | undefined {
    if (!raw) return undefined;

    let count = 0;
    let reasons: string[] = [];
    let keys: string[] = [];

    raw.split(";").forEach((part, i) => {
        const trimmed = part.trim();
        if (!trimmed) return;

        if (i === 0) {
            const parsed = parseInt(trimmed, 10);
            count = isNaN(parsed) ? 0 : parsed;
            return;
        }

        const eq = trimmed.indexOf("=");
        if (eq === -1) return;
        const key = trimmed.slice(0, eq).trim();
        const value = trimmed.slice(eq + 1).trim();
        const items = value.split(",").map((v) => v.trim()).filter((v) => v !== "");

        if (key === "reasons") reasons = items;
        else if (key === "keys") keys = items;
    });

    return { count, reasons, keys };
}

// Logs a warning when the gateway reports dropped labels, so a caller who
// never reads ExecuteResponse.labels_dropped / StreamChunk.labels_dropped
// still sees it surfaced somewhere. No logger abstraction exists in this
// package today, so this uses console.warn directly rather than introducing one.
function logLabelsDropped(d: LabelsDropped | undefined): void {
    if (!d) return;
    console.warn(
        `axemere gateway dropped ${d.count} attribution label(s): reasons=${d.reasons.join(",")} keys=${d.keys.join(",")}`,
    );
}

// Anthropic's Messages API rejects a "system"-role entry inside `messages` —
// it requires the system prompt lifted out into a separate top-level `system`
// field — and requires `max_tokens` to be present at all.
function buildAnthropicParams(
    model: string,
    messages: Message[],
    extra: Record<string, unknown>,
): Record<string, unknown> {
    const nonSystemMessages = messages.filter((m) => m.role !== "system");
    const systemMessage = messages.find((m) => m.role === "system");

    const params: Record<string, unknown> = {
        model,
        messages: nonSystemMessages,
        max_tokens: (extra["max_tokens"] as number | undefined) ?? 256,
        ...extra,
    };
    if (systemMessage && params["system"] === undefined) {
        params["system"] = systemMessage.content;
    }
    if (params["tools"] !== undefined) {
        params["tools"] = translateAnthropicTools(params["tools"]);
    }
    if (params["tool_choice"] !== undefined) {
        params["tool_choice"] = translateAnthropicToolChoice(params["tool_choice"]);
    }
    return params;
}

// Converts OpenAI-shaped function tools into Anthropic's custom-tool shape.
// Anthropic's "type" field is a discriminator for its own built-in tools
// (bash_20250124, web_search_20250305, etc.) plus "custom" — it has no
// "type": "function" convention, and its schema field is "input_schema",
// not "parameters". A caller sending OpenAI-shaped tools gets a hard 400
// from Anthropic's real API today. Native Anthropic tool blocks (anything
// without "type": "function") pass through unchanged, so callers who
// already speak Anthropic's format directly aren't double-converted.
//
// Exported so @axemere/gateway-langchain can apply the identical
// translation instead of maintaining its own copy.
export function translateAnthropicTools(tools: unknown): unknown {
    if (!Array.isArray(tools)) return tools;

    return tools.map((tool) => {
        if (!tool || typeof tool !== "object") return tool;
        const t = tool as Record<string, unknown>;
        const fn = t["function"];
        if (t["type"] !== "function" || !fn || typeof fn !== "object") return tool;

        const fnObj = fn as Record<string, unknown>;
        const entry: Record<string, unknown> = { name: fnObj["name"] ?? "" };
        if ("description" in fnObj) entry["description"] = fnObj["description"];
        if ("parameters" in fnObj) entry["input_schema"] = fnObj["parameters"];
        return entry;
    });
}

// Converts OpenAI-shaped tool_choice into Anthropic's shape. OpenAI: "auto"
// | "required" | "none" | {type:"function",function:{name}}. Anthropic:
// {type:"auto"} | {type:"any"} | {type:"none"} | {type:"tool",name}. A
// value already shaped like Anthropic's (no "function" key) passes through
// unchanged.
//
// "auto", "required", and forcing a specific tool are live-verified:
// Anthropic returns the expected tool_use behavior for each. "none" is
// syntactically accepted by Anthropic's API (no error) but, in testing, did
// NOT suppress tool use the way OpenAI's "none" does — the model still
// called the tool. That looks like a real semantic difference on
// Anthropic's side (it may not support true tool suppression while tools
// are listed), not a bug in this translation, but treat "none" as
// best-effort until confirmed further.
function translateAnthropicToolChoice(choice: unknown): unknown {
    if (choice === "auto") return { type: "auto" };
    if (choice === "required") return { type: "any" };
    if (choice === "none") return { type: "none" };
    if (choice && typeof choice === "object") {
        const c = choice as Record<string, unknown>;
        if (c["type"] === "function" && c["function"] && typeof c["function"] === "object") {
            const fn = c["function"] as Record<string, unknown>;
            if ("name" in fn) return { type: "tool", name: fn["name"] };
        }
    }
    return choice;
}

// Converts OpenAI-shaped tool_choice into Gemini's toolConfig shape. Gemini's
// real API has no top-level tool_choice field at all — sending one gets a
// flat 400 ("Unknown name \"tool_choice\": Cannot find field."). Tool-use
// steering lives at toolConfig.functionCallingConfig.mode (AUTO | ANY |
// NONE), plus allowedFunctionNames to force a specific tool. The caller is
// responsible for moving the key from "tool_choice" to "toolConfig" in the
// outgoing params — this only translates the value. Live-verified: all four
// shapes below produce the expected behavior, including "none" genuinely
// suppressing tool use (unlike Anthropic's tool_choice="none", which
// doesn't).
function translateGeminiToolChoice(choice: unknown): unknown {
    if (choice === "auto") return { functionCallingConfig: { mode: "AUTO" } };
    if (choice === "required") return { functionCallingConfig: { mode: "ANY" } };
    if (choice === "none") return { functionCallingConfig: { mode: "NONE" } };
    if (choice && typeof choice === "object") {
        const c = choice as Record<string, unknown>;
        if (c["type"] === "function" && c["function"] && typeof c["function"] === "object") {
            const fn = c["function"] as Record<string, unknown>;
            if ("name" in fn) {
                return {
                    functionCallingConfig: { mode: "ANY", allowedFunctionNames: [fn["name"]] },
                };
            }
        }
    }
    return choice;
}

// Gemini's generateContent API has no "messages" field at all — only
// "contents" (role "model" instead of "assistant", each turn's text wrapped
// in a "parts" array) — and rejects unrecognized top-level fields, so
// temperature/max_tokens must be nested under "generationConfig" instead of
// landing at the top level the way every other provider accepts them.
function buildGeminiParams(
    messages: Message[],
    extra: Record<string, unknown>,
): Record<string, unknown> {
    const contents = messages.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
    }));

    const { temperature, max_tokens, ...rest } = extra;
    const params: Record<string, unknown> = { contents, ...rest };

    const generationConfig: Record<string, unknown> = {};
    if (temperature !== undefined) generationConfig["temperature"] = temperature;
    if (max_tokens !== undefined) generationConfig["maxOutputTokens"] = max_tokens;
    if (Object.keys(generationConfig).length > 0) {
        params["generationConfig"] = generationConfig;
    }
    if (params["tools"] !== undefined) {
        params["tools"] = translateGeminiTools(params["tools"]);
    }
    if (params["tool_choice"] !== undefined) {
        const toolChoice = params["tool_choice"];
        delete params["tool_choice"];
        params["toolConfig"] = translateGeminiToolChoice(toolChoice);
    }
    return params;
}

// Recursively strips JSON Schema fields Gemini's API rejects (e.g. additionalProperties, strict).
function stripUnsupportedSchemaFields(schema: unknown): unknown {
    if (Array.isArray(schema)) {
        return schema.map(stripUnsupportedSchemaFields);
    }
    if (schema && typeof schema === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
            if (key === "additionalProperties" || key === "strict") continue;
            result[key] = stripUnsupportedSchemaFields(value);
        }
        return result;
    }
    return schema;
}

// Converts OpenAI-shaped function tools into Gemini's functionDeclarations shape.
// Native Gemini tool blocks (already containing "functionDeclarations") pass
// through unchanged, so callers who already speak Gemini's format directly
// aren't double-converted.
//
// Exported so @axemere/gateway-langchain can apply the identical
// translation instead of maintaining its own copy.
export function translateGeminiTools(tools: unknown): unknown {
    if (!Array.isArray(tools)) return tools;

    const declarations: Record<string, unknown>[] = [];
    const passthrough: unknown[] = [];

    for (const tool of tools) {
        if (!tool || typeof tool !== "object" || "functionDeclarations" in tool) {
            passthrough.push(tool);
            continue;
        }
        const t = tool as Record<string, unknown>;
        const fn = t["function"];
        if (t["type"] !== "function" || !fn || typeof fn !== "object") {
            passthrough.push(tool);
            continue;
        }
        const fnObj = fn as Record<string, unknown>;
        const declaration: Record<string, unknown> = { name: fnObj["name"] ?? "" };
        if ("description" in fnObj) declaration["description"] = fnObj["description"];
        if ("parameters" in fnObj) {
            declaration["parameters"] = stripUnsupportedSchemaFields(fnObj["parameters"]);
        }
        declarations.push(declaration);
    }

    const result: unknown[] = [...passthrough];
    if (declarations.length > 0) {
        result.push({ functionDeclarations: declarations });
    }
    return result;
}

/**
 * Throws the typed error matching response/data, or returns if response.ok.
 * Shared by the buffered and streaming paths (axemere-sdks#66) so both throw
 * the same specific error for the same condition, instead of streaming
 * falling back to a generic GatewayError for everything.
 */
function raiseForErrorStatus(response: Response, data: unknown): void {
    const obj = (data as Record<string, unknown>) ?? {};

    if (obj["decision"] === "deny") {
        const err = new PolicyDeniedError(
            `Request denied by policy: ${String(obj["reason"] ?? "unknown")}`,
        );
        err.status_code  = response.status;
        err.response_body = data;
        err.reason    = String(obj["reason"] ?? "");
        err.trace     = obj["trace"];
        err.record_id = typeof obj["record_id"] === "string" ? obj["record_id"] : undefined;
        throw err;
    }

    if (response.status === 429 && obj["error"] === "quota_exceeded") {
        const message = typeof obj["message"] === "string" ? obj["message"] : "Quota exceeded";
        const err = new QuotaExceededError(message);
        err.status_code   = 429;
        err.response_body = data;
        err.upgrade_url   = typeof obj["upgrade_url"] === "string" ? obj["upgrade_url"] : undefined;
        err.retry_after   = typeof obj["retry_after"] === "number" ? obj["retry_after"] : undefined;
        err.code          = typeof obj["code"] === "string" ? obj["code"] : undefined;
        throw err;
    }

    if (!response.ok) {
        const err = new GatewayError(`HTTP ${response.status}`);
        err.status_code   = response.status;
        err.response_body = data;
        throw err;
    }
}

async function parseResponse(response: Response, provider: string): Promise<ExecuteResponse> {
    let data: unknown;
    try {
        data = await response.json();
    } catch {
        throw new GatewayError(`Failed to parse JSON response: HTTP ${response.status}`);
    }

    const obj = data as Record<string, unknown>;

    raiseForErrorStatus(response, data);

    const result = obj["result"] as Record<string, unknown> | undefined;

    if (result && typeof result["status_code"] === "number" && result["status_code"] >= 400) {
        const err = new GatewayError(`Provider error: HTTP ${result["status_code"]}`);
        err.status_code   = result["status_code"] as number;
        err.response_body = result["body"];
        throw err;
    }

    const providerBody = result?.["body"] as Record<string, unknown> | undefined;

    let content = "";
    if (providerBody) {
        if (provider === "anthropic") {
            // Anthropic returns an array of content blocks; concatenate every
            // text block (tool_use / thinking blocks have no text and are skipped).
            const contentArr = providerBody["content"] as
                | Array<{ type?: string; text?: string }>
                | undefined;
            const textBlocks =
                contentArr?.filter((b) => b.type === "text").map((b) => b.text ?? "") ?? [];
            content = textBlocks.join("");
        } else if (provider === "gemini" || provider === "google") {
            // Gemini: candidates[0].content.parts[].text, concatenated.
            const candidates = providerBody["candidates"] as
                | Array<{ content?: { parts?: Array<{ text?: string }> } }>
                | undefined;
            const parts = candidates?.[0]?.content?.parts ?? [];
            content = parts.map((p) => p.text ?? "").join("");
        } else if (provider === "cohere") {
            // Cohere's v2 /v2/chat has no "choices" array at all — message
            // sits at the top level, and its content is an array of blocks
            // (like Anthropic), not a plain string like OpenAI. Fixture-
            // verified against mvgc's own captured response
            // (internal/connectors/cohere/testdata/chat_plain.json); the
            // connector is pure passthrough, so this is exactly what callers
            // receive.
            const message = providerBody["message"] as
                | { content?: Array<{ type?: string; text?: string }> }
                | undefined;
            const blocks = message?.content ?? [];
            content = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
        } else {
            // OpenAI-compatible format
            const choices = providerBody["choices"] as
                | Array<{ message?: { content?: unknown } }>
                | undefined;
            content = extractOpenAIFormatText(choices?.[0]?.message?.content);
        }
    }

    return {
        content,
        record_id:        String(obj["record_id"] ?? ""),
        metering:         (obj["metering"] ?? {}) as Metering,
        provider,
        model:            String((providerBody?.["model"]) ?? (obj["model"]) ?? ""),
        record_hash:      typeof obj["record_hash"] === "string" ? obj["record_hash"] : undefined,
        provider_response: providerBody,
        tool_calls:        extractToolCalls(providerBody, provider),
    };
}

type OpenAIContentBlock = { type?: string; text?: string };

/**
 * Extracts plain text from an OpenAI-format `content` field, which is
 * usually a string but can be a list of typed blocks for reasoning models
 * (e.g. mistral-large-latest sends {type: "thinking", ...} alongside
 * {type: "text", ...}). Returns "" for anything else rather than the raw
 * value, so callers never get a non-string where a string is promised.
 */
function extractOpenAIFormatText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
        return (content as OpenAIContentBlock[])
            .filter((b) => b?.type === "text")
            .map((b) => b.text ?? "")
            .join("");
    }
    return "";
}

function extractToolCalls(providerBody: Record<string, unknown> | undefined, provider: string): ToolCall[] {
    if (!providerBody) return [];

    if (provider === "anthropic") {
        const contentArr = providerBody["content"] as
            | Array<{ type?: string; id?: string; name?: string; input?: unknown }>
            | undefined;
        return (contentArr ?? [])
            .filter((b) => b.type === "tool_use")
            .map((b) => ({
                id: b.id ?? "",
                name: b.name ?? "",
                arguments: JSON.stringify(b.input ?? {}),
            }));
    }

    if (provider === "gemini" || provider === "google") {
        const candidates = providerBody["candidates"] as
            | Array<{ content?: { parts?: Array<{ functionCall?: { id?: string; name?: string; args?: unknown } }> } }>
            | undefined;
        const parts = candidates?.[0]?.content?.parts ?? [];
        return parts
            .filter((p) => p.functionCall)
            .map((p) => ({
                id: p.functionCall?.id || `call_${randomId()}`,
                name: p.functionCall?.name ?? "",
                arguments: JSON.stringify(p.functionCall?.args ?? {}),
            }));
    }

    if (provider === "cohere") {
        // NOT fixture-verified (no live Cohere credential was available to
        // capture a real tool-calling response) — based on Cohere's
        // documented v2 API, which deliberately mirrors OpenAI's tool_calls
        // shape at message.tool_calls[]. Re-verify against a live response
        // if this ever becomes available; see axemere-sdks#11 Group C.
        const message = providerBody["message"] as
            | { tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> }
            | undefined;
        const rawCalls = message?.tool_calls ?? [];
        return rawCalls.map((c) => ({
            id: c.id ?? "",
            name: c.function?.name ?? "",
            arguments: c.function?.arguments ?? "",
        }));
    }

    const choices = providerBody["choices"] as
        | Array<{ message?: { tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }>
        | undefined;
    const rawCalls = choices?.[0]?.message?.tool_calls ?? [];
    return rawCalls.map((c) => ({
        id: c.id ?? "",
        name: c.function?.name ?? "",
        arguments: c.function?.arguments ?? "",
    }));
}

// Generates an id for a Gemini functionCall that didn't supply one, so every
// tool call has a stable id regardless of provider.
function randomId(): string {
    return randomUUID().replace(/-/g, "");
}

function parseStreamResponse(response: Response, provider: string): AsyncIterable<StreamChunk> {
    if (!response.ok) {
        return {
            [Symbol.asyncIterator]: async function* () {
                let data: unknown;
                try {
                    data = await response.json();
                } catch {
                    throw new GatewayError(`Failed to parse JSON response: HTTP ${response.status}`);
                }
                raiseForErrorStatus(response, data);
            },
        };
    }

    const body = response.body;
    if (!body) {
        return {
            [Symbol.asyncIterator]: async function* () {
                throw new GatewayError("Empty response body on streaming request");
            },
        };
    }

    // The dropped-labels header arrives with the initial response (it is not
    // a per-event field), so it's parsed once here and attached only to the
    // final chunk, matching how metering already works.
    const labelsDropped = parseLabelsDroppedHeader(response.headers.get(LABELS_DROPPED_HEADER));
    logLabelsDropped(labelsDropped);

    return {
        [Symbol.asyncIterator]: async function* () {
            let recordId: string | undefined;
            let metering: Metering | undefined;

            const reader = body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";

            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;

                    buffer += decoder.decode(value, { stream: true });

                    // Split on newlines; keep any partial line in the buffer.
                    const lines = buffer.split("\n");
                    buffer = lines.pop() ?? "";

                    for (const line of lines) {
                        const trimmed = line.trim();
                        if (!trimmed || trimmed.startsWith(":")) continue;

                        if (!trimmed.startsWith("data: ")) continue;
                        const payload = trimmed.slice(6).trim();

                        if (payload === "[DONE]") {
                            yield { content: "", is_final: true, record_id: recordId, metering, labels_dropped: labelsDropped };
                            return;
                        }

                        let chunk: Record<string, unknown>;
                        try {
                            chunk = JSON.parse(payload) as Record<string, unknown>;
                        } catch {
                            continue; // skip malformed chunks
                        }

                        if (chunk["type"] === "mvgc_metering") {
                            recordId = typeof chunk["record_id"] === "string"
                                ? chunk["record_id"]
                                : undefined;
                            metering = chunk["metering"] as Metering | undefined;
                            continue;
                        }

                        if (provider === "anthropic") {
                            // Anthropic delta format:
                            //   {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}
                            if (chunk["type"] === "content_block_delta") {
                                const aDelta = chunk["delta"] as
                                    | { type?: string; text?: string }
                                    | undefined;
                                const text = aDelta?.text;
                                if (text) {
                                    yield { content: text, is_final: false };
                                }
                            }
                            continue;
                        }

                        // OpenAI-compatible delta format
                        const choices = chunk["choices"] as
                            | Array<{ delta?: { content?: unknown } }>
                            | undefined;
                        const delta = extractOpenAIFormatText(choices?.[0]?.delta?.content);
                        if (delta) {
                            yield { content: delta, is_final: false };
                        }
                    }
                }
            } finally {
                reader.releaseLock();
            }

            // Stream ended without [DONE] — emit final chunk.
            yield { content: "", is_final: true, record_id: recordId, metering, labels_dropped: labelsDropped };
        },
    };
}
