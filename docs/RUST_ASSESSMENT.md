# Rust assessment — ChatForge

Standing law: assess Rust first; use it where it clearly improves speed,
security, memory, or reliability, with measured benefit and safe fallback.

## Candidates assessed (2026-12-16)

1. **Streaming parser** (SSE / NDJSON delta extraction) — the hot path.
2. **Document handling** — text documents are sliced and sent as text;
   photos are resized by the platform canvas; PDFs are sent to the provider.
   There is no heavy local parsing to accelerate today.

## Measurement

Synthetic OpenAI-style stream: 20,000 small deltas, 1,077,943 bytes,
delivered in 4 KB chunks; plus per-delta timing (the real streaming shape).

| Path | Bulk (1.08 MB) | Per delta |
| --- | --- | --- |
| JavaScript parser in `core.js` (full JSON parse, all formats) | 22.42 ms | 1.2 µs |
| Rust/WASM prototype scan + boundary copy (no JSON parsing) | 1.28 ms | 0.3 µs |

The Rust prototype only scans for `"content":"…"` byte patterns. It does not
parse JSON, decode escapes/unicode, or handle the Anthropic, Gemini, and
Ollama shapes, and it does not return extracted strings across the WASM
boundary. A like-for-like Rust implementation would cost more than the scan
numbers above.

## Decision: defer Rust, JavaScript stays authoritative

- At real streaming rates a delta arrives every few milliseconds at most;
  1.2 µs of parsing is three orders of magnitude below the frame budget and
  cannot cause jank. The whole 20,000-token reply costs ~22 ms of parsing
  spread across the entire reply.
- Smoothness is protected where it actually matters: streaming updates only
  the reply bubble (throttled, `requestAnimationFrame`), never a full list
  re-render.
- WASM in an Android WebView also needs CSP `wasm-unsafe-eval`, a larger
  APK, and a second implementation to keep in parity — cost without a
  measured user-visible benefit, the same conclusion reached for AgentForge.

Revisit if ChatForge gains heavy local work (for example on-device PDF/DOCX
text extraction or local embeddings), then benchmark a like-for-like Rust
core with the JavaScript path kept as fallback.
