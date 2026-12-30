# @axemere/gateway-openai

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](../../LICENSE)

Drop-in OpenAI client factory for the [Axemere AI Gateway](https://axemere.ai).

Returns a standard `OpenAI` instance pre-configured to route through the gateway. All existing OpenAI code works unchanged — the gateway adds cost controls, policy enforcement, and an append-only audit ledger to every call.

## Install

```bash
npm install @axemere/gateway-openai
```

## Usage

```typescript
import { openaiClient } from "@axemere/gateway-openai";

const client = openaiClient(); // reads AXEMERE_GATEWAY_URL + AXEMERE_GATEWAY_TOKEN

const response = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "Hello" }],
});
console.log(response.choices[0].message.content);
```

Streaming works exactly as it does with the standard `openai` package.

## Configuration

| Env var | Description |
|---------|-------------|
| `AXEMERE_GATEWAY_URL` | Gateway base URL, e.g. `http://localhost:7080` |
| `AXEMERE_GATEWAY_TOKEN` | Gateway token issued by the gateway |

## Labels

This package routes through the gateway's proxy mode, which doesn't read response headers back —
so if the gateway drops attribution labels (over the 100/call cap, or invalid), the
`X-MVGC-Labels-Dropped` header isn't surfaced automatically here. Read it yourself via the
OpenAI SDK's own raw-response escape hatch:

```typescript
const { data: response, response: raw } = await client.chat.completions
  .create({ model: "gpt-4o-mini", messages: [{ role: "user", content: "Hello" }] })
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
