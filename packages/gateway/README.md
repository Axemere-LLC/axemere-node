# @axemere/gateway

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)

Framework-independent TypeScript client for the [Axemere AI Gateway](https://axemere.ai).

Use this package when you want explicit control over every request, or when you are not using OpenAI or Anthropic SDKs directly. If you are already using one of those SDKs, install the matching wrapper instead (`@axemere/gateway-openai`, `@axemere/gateway-anthropic`) — it requires no code changes beyond the import.

## Install

```bash
npm install @axemere/gateway
```

## Usage

```typescript
import { AiGatewayClient, AiGatewayConfig } from "@axemere/gateway";

const config = new AiGatewayConfig(); // reads AXEMERE_GATEWAY_URL + AXEMERE_GATEWAY_TOKEN
const client = new AiGatewayClient(config);

const result = await client.execute({
  provider: "openai",
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(result.content);
console.log(result.metering?.cost_usd); // "0.000042"
```

## Configuration

| Env var | Description |
|---------|-------------|
| `AXEMERE_GATEWAY_URL` | Gateway base URL, e.g. `http://localhost:7080` |
| `AXEMERE_GATEWAY_TOKEN` | Gateway token issued by the gateway |
| `AXEMERE_WORKLOAD_ID` | Workload identifier for attribution |
| `AXEMERE_PROJECT_ID` | Project identifier for spend grouping |

`workload_id`, `project_id`, `account_id`, `customer_id`, and `labels` can all be overridden
per call too — pass them to `execute({...})` directly and they take precedence over the config
value for that request only (`labels` merges instead of replacing; see below).

## Labels

Attribution labels (`labels` on `AiGatewayConfig` / `execute()`) are capped at 100 per call. A
per-call `labels` object is merged on top of `AiGatewayConfig`'s, not a replacement for it —
per-call keys win on conflict, but config-only keys are kept. Labels over the cap (after merging),
or with an invalid key/value (over 128 characters, or characters outside
letters, digits, `-`, `_`, `.`), are dropped — the call still succeeds. When any are dropped,
`ExecuteResponse.labels_dropped` (and the final `StreamChunk.labels_dropped` when streaming)
reports the count, reasons, and up to 10 of the dropped keys (never values), and a warning is
logged via `console.warn`.

In proxy mode (`openaiClient()`, `anthropicClient()`, `genaiClient()`), this package never reads
response headers back — the `X-MVGC-Labels-Dropped` header is only visible if the underlying
provider SDK exposes raw HTTP responses (e.g. `.withResponse()` on the OpenAI/Anthropic Node SDKs).

## Links

- [Axemere AI Gateway](https://axemere.ai)
- [Documentation](https://axemere.ai/docs/sdks/typescript)
- [GitHub](https://github.com/Axemere-LLC/axemere-node)

## License

MIT
