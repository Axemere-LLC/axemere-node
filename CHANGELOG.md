# Changelog

All notable changes to the Axemere Node SDK are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- `@axemere/gateway-langchain`'s `ChatAiGateway` now raises `QuotaExceededError` for the gateway's
  own HTTP 429, in both its buffered and streaming paths, matching `PolicyDeniedError`'s existing
  correct behavior there. `ChatAiGateway` has its own independent error-handling (doesn't delegate
  to `AiGatewayClient`) and had never raised this specific type, in any version. A caller catching
  `GatewayError` (the shared base class) is unaffected; one catching `QuotaExceededError`
  specifically around a `ChatAiGateway` call previously never matched — it does now. Also now
  re-exports `QuotaExceededError` alongside `GatewayError`/`PolicyDeniedError`, which it already
  exported.

---

## [2.0.2] - 2027-01-01

### Fixed
- `execute()`'s streamed iterable now raises the same typed `QuotaExceededError` (429) and
  `PolicyDeniedError` (policy deny) the buffered path already raises, instead of a generic
  `GatewayError` for every 4xx. A caller catching `GatewayError` (the shared base class) is
  unaffected; one catching `QuotaExceededError`/`PolicyDeniedError` specifically around a streamed
  call previously never matched — it does now.

---

## [2.0.1] - 2026-12-31

### Fixed
- `@axemere/gateway` and `@axemere/gateway-langchain`: an OpenAI-format `message.content`/
  `delta.content` that's a list of typed blocks (reasoning models, e.g. `mistral-large-latest`,
  send `{type: "thinking", ...}` alongside `{type: "text", ...}`) was returned raw instead of as
  text — silently dropping all visible output for both buffered and streaming calls, with no
  error. Now extracts and concatenates only `{type: "text", ...}` blocks, matching how the
  `anthropic`/`cohere` branches already handled block-shaped content.

---

## [2.0.0] - 2026-12-30

### Changed
- Version synchronized with the Python and Go SDKs at `2.0.0` — all three support identical
  functionality, and version numbers will be kept in sync going forward.
- **BREAKING:** an invalid `AXEMERE_LABELS` value now throws instead of silently falling back to
  empty labels — matching the Python and Go SDKs, both of which already raised/returned an error
  on bad input. Previously, a typo in `AXEMERE_LABELS` meant every request silently went out with
  no labels at all, with nothing to indicate why.
- **BREAKING:** per-call `labels` passed to `execute()` now merge on top of `AiGatewayConfig`'s
  labels instead of replacing them entirely — matching the Go SDK and the sdk-interface-contract
  spec (per-call keys win on conflict, config-only keys are kept). Previously, passing any
  per-call labels silently discarded every config-level label.
- **BREAKING:** `openaiClient()` and `anthropicClient()` now route through the gateway's
  header-based ingress (`X-MVGC-Target-Host`), matching `azureOpenAIClient()`/`genaiClient()`,
  instead of `cfg.proxyUrl()`. `baseURL` and `apiKey` on the returned client both change as a
  result. This was necessary, not cosmetic: `proxyUrl()` has no way to carry attribution labels
  at all, and both clients previously sent zero `workload_id`/`project_id`/`account_id`/
  `customer_id`/`labels` attribution — every call was unattributed for cost/usage purposes.

### Fixed
- `azureOpenAIClient()`'s caller-supplied `defaultHeaders` silently replaced every gateway
  attribution header (including `X-MVGC-Target-Host`) instead of merging with them — a caller
  adding one custom header lost gateway routing entirely, with no error.
- `QuotaExceededError.message` was hardcoded to the literal string `"Quota exceeded"` regardless
  of what the gateway actually said — now uses the gateway's real `message` text (falling back to
  the generic string only when the gateway omits one), matching Python and Go.
- `vertex`'s host was the regional `us-central1-aiplatform.googleapis.com`, which the gateway
  removed from its own registry (404s for every Gemini generation) — now the correct
  `aiplatform.googleapis.com`.

### Removed
- `bytedance` was never actually added to the gateway's provider registry — every call to it was
  routing to a provider the gateway doesn't recognize. Removed from `PROVIDER_ROUTES`.

### Added
- `ExecuteResponse.labels_dropped` and the final `StreamChunk.labels_dropped` now report when the
  gateway drops attribution labels (over the per-call cap, or invalid), with a warning logged via
  `console.warn`.
- `custom` provider support (BYOC/catalog routing) — needs no `target_host`, matching
  `bedrock`/`vertex`; the real destination is resolved server-side from the credential.
- `QuotaExceededError.code` — `"no_subscription"` (the organization has no active subscription,
  or a trial ran out of capacity) or `"rate_limited"` (an actual usage-based limit), when the
  gateway sends one.

---

## [1.0.3] - 2026-12-05

### Fixed
- Cohere now fully supports tool calling — the upstream gateway fix landed, closing the gap called
  out in the 1.0.2 Known Issues.

---

## [1.0.2] - 2026-12-04

### Added
- One consistent way to use tool/function calling with every provider — OpenAI, Anthropic,
  Gemini, Bedrock, Vertex, and Cohere all return the same normalized `tool_calls` list, so you
  write your integration once instead of per provider.
- Write your tool definitions once, in the standard OpenAI format, and use them with Anthropic
  and Gemini too — no more hand-converting schemas per provider.
- New `azureOpenAIClient()` — a drop-in Azure OpenAI client routed through the gateway, matching
  the Python SDK.

### Changed
- **BREAKING:** `genaiClient()` now returns the latest Google GenAI client (`@google/genai`)
  instead of the deprecated `@google/generative-ai`. Update calls from
  `ai.getGenerativeModel({model}).generateContent(prompt)` to
  `ai.models.generateContent({model, contents})`, and `model.startChat()` to
  `ai.chats.create({model})`.

### Fixed
- Azure OpenAI, Gemini, and Cohere requests all work correctly again.
- Tool calling now works correctly for Gemini and Anthropic through the LangChain integration.
- Fixed a Gemini error when combining tool calling with `tool_choice`.
- `@axemere/gateway-openai` and `@axemere/gateway-anthropic` no longer risk installing a second,
  conflicting copy of the `openai` / `@anthropic-ai/sdk` packages.

### Known Issues
- Cohere tool calling isn't available yet in explicit mode — this depends on an upstream gateway
  fix and will land in a future release. Plain-text Cohere requests are unaffected.

---

## [0.2.0] - 2026-08-12

### Fixed
- Requests to `minimax` no longer fail — its upstream host and path were incorrect (`api.minimax.chat` + legacy native path → `api.minimax.io` + `/v1/chat/completions`).
- `@axemere/gateway-langchain` no longer maintains its own drifted copy of the provider routing table; it now shares `@axemere/gateway`'s table, so both packages route identically.

### Added
- Support for six previously-missing providers: `azure_openai`, `qwen`, `bytedance`, `stepfun`, `bedrock`, `vertex`.
- `execute()` accepts an optional `target_host` override, letting callers point a request at a specific host — required for `azure_openai`, which has no default host.

### Changed
- Internal request labeling (`action.type`) is now consistently `"ai.infer"` for all provider requests (was `"llm_chat"`).

---

## [0.1.10] - 2026-07-03

### Fixed
- READMEs now link to the Node/TypeScript-specific docs page (`/docs/sdks/typescript`) instead of the generic docs root.

---

## [0.1.9] - 2026-06-29

### Added
- `@axemere/gateway-google`: new package — `genaiClient()` factory that returns a `GoogleGenerativeAI` instance pre-configured to route all model requests through the Axemere AI Gateway; gateway auth headers and base URL are injected automatically into every `getGenerativeModel()` call.
- `@axemere/gateway-langchain`: new package — `ChatAiGateway` LangChain `BaseChatModel` that routes chat completions through the Axemere AI Gateway action API, supporting 12 providers; also re-exports `aiGatewayOpenAIClient` and `aiGatewayAnthropicClient` for proxy-mode use from within LangChain workflows.
- `@axemere/gateway`: `aiGatewayHeaders()` helper and `PLACEHOLDER_API_KEY` constant are now part of the public API, enabling third-party gateway wrapper packages.

---

## [0.1.8] - 2026-06-26

### Fixed
- `@axemere/gateway`: `AiGatewayClient.execute()` now defaults `max_tokens` to `256` when the caller omits it, preventing HTTP 400 errors from Anthropic ("max_tokens: Field required"). Callers that pass an explicit value are unaffected.

---

## [0.1.7] - 2026-06-25

### Fixed
- `@axemere/gateway`: `AiGatewayConfig` now defaults `gateway_url` to `http://localhost:7080` when neither the option nor `AXEMERE_GATEWAY_URL` is set, matching the Python SDK so local development works without any environment configuration.

---

## [0.1.6] - 2026-06-25

### Added
- `@axemere/gateway`: `AiGatewayClient` with `execute()` and `stream()` methods for the Axemere AI Gateway Action API (`/v1/actions:execute`), supporting OpenAI-compatible, Anthropic, and Gemini providers.
- `@axemere/gateway`: `AiGatewayConfig` that reads all settings from `AXEMERE_*` environment variables at construction time with support for per-instance option overrides.
- `@axemere/gateway`: proxy mode URL builder (`AiGatewayConfig.proxyUrl()`) that produces a drop-in base URL for existing provider SDKs without changing any other client code.
- `@axemere/gateway`: `stream()` returns an `AsyncIterable<StreamChunk>` where the final chunk carries the record ID and metering data from the gateway.
- `@axemere/gateway`: per-request and config-level attribution fields (`workload_id`, `project_id`, `account_id`, `customer_id`, `labels`) forwarded for cost allocation and reporting.
- `@axemere/gateway`: typed errors (`PolicyDeniedError`, `QuotaExceededError`, `GatewayTimeoutError`) with actionable fields so callers can handle each failure mode explicitly.
- `@axemere/gateway-openai`: `openaiClient()` factory that returns a pre-configured `openai.OpenAI` instance routed through the gateway; swap the import and no other code changes are needed.
- `@axemere/gateway-anthropic`: `anthropicClient()` factory that returns a pre-configured `@anthropic-ai/sdk` `Anthropic` instance routed through the gateway, using native fetch to avoid streaming issues with older node-fetch versions.
- Support for 20+ providers via proxy mode: openai, anthropic, gemini, cohere, mistral, groq, deepseek, together, fireworks, perplexity, openrouter, xai, nvidia-nim, upstage, moonshot, minimax, zhipu, and more.
- Requires Node.js ≥ 18 (native `fetch` required; no polyfill needed).

### Fixed
- `@axemere/gateway-openai`: unit tests now correctly isolate against live `AXEMERE_*` environment variables so the suite passes whether or not real credentials are present.
- `@axemere/gateway-anthropic`: same test environment isolation fix as `gateway-openai`.

[Unreleased]: https://github.com/Axemere-LLC/axemere-node/compare/v2.0.2...HEAD
[2.0.2]: https://github.com/Axemere-LLC/axemere-node/compare/v2.0.1...v2.0.2
[2.0.1]: https://github.com/Axemere-LLC/axemere-node/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/Axemere-LLC/axemere-node/compare/v1.0.3...v2.0.0
[1.0.3]: https://github.com/Axemere-LLC/axemere-node/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/Axemere-LLC/axemere-node/compare/v0.2.1...v1.0.2
[0.2.1]: https://github.com/Axemere-LLC/axemere-node/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Axemere-LLC/axemere-node/compare/v0.1.10...v0.2.0
[0.1.10]: https://github.com/Axemere-LLC/axemere-node/compare/v0.1.9...v0.1.10
[0.1.9]: https://github.com/Axemere-LLC/axemere-node/compare/v0.1.8...v0.1.9
[0.1.8]: https://github.com/Axemere-LLC/axemere-node/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/Axemere-LLC/axemere-node/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/Axemere-LLC/axemere-node/releases/tag/v0.1.6
