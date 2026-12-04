# @axemere/gateway-google

Google GenAI drop-in wrapper for the [Axemere AI Gateway](https://axemere.ai).

## Installation

```bash
npm install @axemere/gateway-google @google/genai
```

## Usage

```ts
import { genaiClient } from "@axemere/gateway-google";
import { AiGatewayConfig } from "@axemere/gateway";

const ai = genaiClient(new AiGatewayConfig());
const response = await ai.models.generateContent({
  model: "gemini-3.8-flash",
  contents: "Explain quantum entanglement in one sentence.",
});
console.log(response.text);
```

The returned client is a standard `GoogleGenAI` instance — no other code changes needed.

## Configuration

Reads `AXEMERE_GATEWAY_URL` and `AXEMERE_GATEWAY_TOKEN` from the environment, or pass an
`AiGatewayConfig` instance explicitly.

See [@axemere/gateway](https://www.npmjs.com/package/@axemere/gateway) for all configuration options.
