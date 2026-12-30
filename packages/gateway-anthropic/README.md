# @axemere/gateway-anthropic

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)

Drop-in Anthropic client factory for the [Axemere AI Gateway](https://axemere.ai).

Returns a standard `Anthropic` instance pre-configured to route through the gateway. All existing Anthropic code works unchanged — the gateway adds cost controls, policy enforcement, and an append-only audit ledger to every call.

## Install

```bash
npm install @axemere/gateway-anthropic
```

## Usage

```typescript
import { anthropicClient } from "@axemere/gateway-anthropic";

const client = anthropicClient(); // reads AXEMERE_GATEWAY_URL + AXEMERE_GATEWAY_TOKEN

const message = await client.messages.create({
  model: "claude-sonnet-4-6",
  max_tokens: 256,
  messages: [{ role: "user", content: "Hello" }],
});
console.log(message.content[0].text);
```

Streaming works exactly as it does with the standard `@anthropic-ai/sdk` package.

## Configuration

| Env var | Description |
|---------|-------------|
| `AXEMERE_GATEWAY_URL` | Gateway base URL, e.g. `http://localhost:7080` |
| `AXEMERE_GATEWAY_TOKEN` | Gateway token issued by the gateway |

## Labels

This package routes through the gateway's proxy mode, which doesn't read response headers back —
so if the gateway drops attribution labels (over the 100/call cap, or invalid), the
`X-MVGC-Labels-Dropped` header isn't surfaced automatically here. Read it yourself via the
Anthropic SDK's own raw-response escape hatch:

```typescript
const { data: message, response: raw } = await client.messages
  .create({ model: "claude-sonnet-4-6", max_tokens: 256, messages: [{ role: "user", content: "Hello" }] })
  .withResponse();
console.log(raw.headers.get("X-MVGC-Labels-Dropped"));
```

If you need `labels_dropped` on every call without this, use `@axemere/gateway`'s `execute()` instead.

## Links

- [Axemere AI Gateway](https://axemere.ai)
- [Documentation](https://axemere.ai/docs/sdks/typescript)
- [GitHub](https://github.com/Axemere-LLC/axemere-node)

## License

MIT
