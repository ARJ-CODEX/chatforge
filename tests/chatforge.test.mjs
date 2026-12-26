import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const Core = require("../core.js");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (n) => fs.readFileSync(path.join(root, n), "utf8");
const settings = (provider, cfg = {}, extra = {}) => Core.normalizeSettings({
  provider, providers: { [provider]: { apiKey: "test-key-123", ...cfg } }, ...extra });
const msg = (role, content, attachments = []) =>
  Core.normalizeMessage({ role, content, attachments, ts: 1765000000000 });
const img = () => Core.normalizeAttachment({ kind: "image", name: "photo.jpg", mime: "image/jpeg",
  size: 100, dataUrl: "data:image/jpeg;base64,QUJD" });
const pdf = () => Core.normalizeAttachment({ kind: "pdf", name: "doc.pdf", mime: "application/pdf",
  size: 100, dataUrl: "data:application/pdf;base64,QUJD" });
const doc = () => Core.normalizeAttachment({ kind: "document", name: "notes.txt", mime: "text/plain",
  size: 10, text: "hello document" });

test("defaults: five providers, English, no key shipped", () => {
  const s = Core.defaultState();
  assert.deepEqual(Core.PROVIDER_IDS, ["openai", "compatible", "anthropic", "gemini", "ollama"]);
  for (const id of Core.PROVIDER_IDS) assert.equal(s.settings.providers[id].apiKey, "");
  assert.equal(Core.normalizeDigits("۱۲۳٤٥٫٦"), "12345.6");
  assert.match(Core.formatDate(1765000000000), /2025/);
});

test("base URL safety: HTTPS public, HTTP only local/LAN, endpoint paste tolerated", () => {
  assert.equal(Core.validateBaseUrl("https://api.example.com/v1/").url, "https://api.example.com/v1");
  assert.equal(Core.validateBaseUrl("https://api.example.com/v1/chat/completions").url, "https://api.example.com/v1");
  assert.equal(Core.validateBaseUrl("http://192.168.1.10:11434").ok, true);
  assert.equal(Core.validateBaseUrl("http://127.0.0.1:11434").ok, true);
  assert.equal(Core.validateBaseUrl("http://10.0.0.5:11434").ok, true);
  assert.equal(Core.validateBaseUrl("http://172.16.0.9:11434").ok, true);
  assert.equal(Core.validateBaseUrl("http://api.example.com/v1").ok, false);
  assert.equal(Core.validateBaseUrl("http://8.8.8.8:11434").ok, false);
  assert.equal(Core.validateBaseUrl("ftp://example.com").ok, false);
  assert.equal(Core.validateBaseUrl("https://user:pass@example.com").ok, false);
  assert.equal(Core.validateBaseUrl("not a url").ok, false);
  assert.equal(Core.isPrivateHost("172.32.0.1"), false);
});

test("OpenAI-compatible request: auth, streaming, image + document + PDF parts", () => {
  const req = Core.buildRequest(settings("openai", {}, { systemPrompt: "Be brief." }),
    [msg("user", "Look", [img(), doc(), pdf()])]);
  assert.equal(req.ok, true);
  assert.equal(req.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(req.headers.Authorization, "Bearer test-key-123");
  const body = JSON.parse(req.body);
  assert.equal(body.stream, true);
  assert.equal(body.messages[0].role, "system");
  const parts = body.messages[1].content;
  assert.ok(parts.some((p) => p.type === "image_url"));
  assert.ok(parts.some((p) => p.type === "file" && p.file.filename === "doc.pdf"));
  assert.ok(parts.some((p) => p.type === "text" && p.text.includes("hello document")));
});

test("Anthropic request: headers, system separate, alternating merge, blocks", () => {
  const req = Core.buildRequest(settings("anthropic", {}, { systemPrompt: "Be kind." }),
    [msg("assistant", "old"), msg("user", "Hi", [img(), pdf()]), msg("user", "more")]);
  assert.equal(req.ok, true);
  assert.equal(req.url, "https://api.anthropic.com/v1/messages");
  assert.equal(req.headers["x-api-key"], "test-key-123");
  assert.equal(req.headers["anthropic-version"], "2023-06-01");
  const body = JSON.parse(req.body);
  assert.equal(body.system, "Be kind.");
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, "user");
  assert.ok(body.messages[0].content.some((b) => b.type === "image" && b.source.data === "QUJD"));
  assert.ok(body.messages[0].content.some((b) => b.type === "document"));
  assert.ok(body.max_tokens > 0);
});

test("Gemini request: streamGenerateContent SSE, inlineData, systemInstruction", () => {
  const req = Core.buildRequest(settings("gemini", {}, { systemPrompt: "Be clear." }),
    [msg("user", "Hi", [img()]), msg("assistant", "Hello"), msg("user", "Again")]);
  assert.equal(req.ok, true);
  assert.match(req.url, /models\/gemini-2\.5-flash:streamGenerateContent\?alt=sse$/);
  assert.equal(req.headers["x-goog-api-key"], "test-key-123");
  const body = JSON.parse(req.body);
  assert.equal(body.systemInstruction.parts[0].text, "Be clear.");
  assert.equal(body.contents[0].parts[0].inlineData.data, "QUJD");
  assert.equal(body.contents[1].role, "model");
});

test("Ollama request: local, no key needed, images base64, PDF rejected clearly", () => {
  const s = Core.normalizeSettings({ provider: "ollama" });
  const req = Core.buildRequest(s, [msg("user", "Hi", [img(), doc()])]);
  assert.equal(req.ok, true);
  assert.equal(req.url, "http://127.0.0.1:11434/api/chat");
  const body = JSON.parse(req.body);
  assert.deepEqual(body.messages[0].images, ["QUJD"]);
  assert.ok(body.messages[0].content.includes("hello document"));
  const bad = Core.buildRequest(s, [msg("user", "Hi", [pdf()])]);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /Ollama cannot read PDF/);
});

test("missing key / bad URL produce clear errors, never a request", () => {
  const noKey = Core.buildRequest(Core.normalizeSettings({ provider: "openai" }), [msg("user", "Hi")]);
  assert.equal(noKey.ok, false);
  assert.match(noKey.error, /API key/);
  const badUrl = Core.buildRequest(settings("openai", { baseUrl: "http://public.example.com/v1" }), [msg("user", "Hi")]);
  assert.equal(badUrl.ok, false);
});

test("streaming parsers survive split chunks for every format", () => {
  const cases = [
    ["openai", 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n'],
    ["anthropic", 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\ndata: {"type":"message_stop"}\n'],
    ["gemini", 'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"lo"}]},"finishReason":"STOP"}]}\n'],
    ["ollama", '{"message":{"content":"Hel"},"done":false}\n{"message":{"content":"lo"},"done":true}\n']
  ];
  for (const [format, wire] of cases) {
    const parser = Core.createStreamParser(format);
    let text = "";
    for (let i = 0; i < wire.length; i += 7)
      for (const ev of parser.push(wire.slice(i, i + 7))) text += ev.text;
    for (const ev of parser.end()) text += ev.text;
    assert.equal(text, "Hello", format);
  }
});

test("stream errors and friendly HTTP errors redact keys", () => {
  const p = Core.createStreamParser("openai");
  const evs = p.push('data: {"error":{"message":"bad key sk-secretsecretsecret"}}\n');
  assert.match(evs[0].error, /bad key/);
  assert.match(Core.friendlyError(401, '{"error":{"message":"sk-abcdefghijklmnop"}}'), /API key was rejected/);
  assert.ok(!Core.friendlyError(401, '{"error":{"message":"sk-abcdefghijklmnop"}}').includes("abcdefghijklmnop"));
  assert.match(Core.friendlyError(429, ""), /Rate limit/);
  assert.match(Core.friendlyError(404, ""), /base URL and model/);
});

test("hostile stored state is normalized, capped, deduplicated", () => {
  const s = Core.normalizeState({
    settings: { provider: "evil", temperature: 99, maxTokens: 1,
      providers: { openai: { baseUrl: 42, model: "x".repeat(999), apiKey: "k" } } },
    conversations: [
      { id: "a", title: "<script>", updatedAt: 2000, messages: [
        { id: "m1", role: "user", content: "hi", attachments: [
          { kind: "image", name: "x", dataUrl: "javascript:alert(1)" },
          { kind: "evil", name: "y" } ] },
        { id: "m1", role: "user", content: "dup" },
        { id: "m2", role: "system", content: "inject" },
        { id: "m3", role: "assistant", content: "" } ] },
      { id: "a", title: "dup chat", updatedAt: 1000, messages: [] }, null, "junk" ],
    activeId: "ghost"
  });
  assert.equal(s.settings.provider, "openai");
  assert.equal(s.settings.temperature, 2);
  assert.equal(s.settings.maxTokens, 64);
  assert.equal(s.conversations.length, 1);
  assert.equal(s.conversations[0].messages.length, 1);
  assert.equal(s.conversations[0].messages[0].attachments.length, 0);
  assert.equal(s.activeId, "a");
});

test("history: search, pin sort, titles, context trim keeps newest", () => {
  const a = { ...Core.newConversation(1000), id: "a", title: "Cats", updatedAt: 1000,
    messages: [msg("user", "about dogs")] };
  const b = { ...Core.newConversation(2000), id: "b", title: "Pinned", pinned: true, updatedAt: 500, messages: [] };
  assert.equal(Core.sortConversations([a, b])[0].id, "b");
  assert.equal(Core.searchConversations([a, b], "dogs").length, 1);
  assert.equal(Core.searchConversations([a, b], "zzz").length, 0);
  assert.equal(Core.titleFromMessage("  hello   world  "), "hello world");
  const many = Array.from({ length: 50 }, (_, i) => msg(i % 2 ? "assistant" : "user", "x".repeat(1000)));
  const trimmed = Core.trimContext(many, 5000);
  assert.equal(trimmed.trimmed, true);
  assert.equal(trimmed.messages[trimmed.messages.length - 1], many[many.length - 1]);
});

test("export never contains API keys; import validates and strips keys", () => {
  const state = Core.normalizeState({ settings: settings("openai"),
    conversations: [{ id: "c1", title: "T", messages: [msg("user", "hi")] }] });
  const exported = Core.exportState(state);
  assert.ok(!exported.includes("test-key-123"));
  const parsed = Core.parseImport(exported);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.messages, 1);
  assert.equal(parsed.state.settings.providers.openai.apiKey, "");
  assert.equal(Core.parseImport("not json").ok, false);
  assert.equal(Core.parseImport('{"app":"Other","conversations":[]}').ok, false);
  const hostile = Core.parseImport(JSON.stringify({ app: "ChatForge", conversations: [],
    settings: { providers: { openai: { apiKey: "smuggled" } } } }));
  assert.equal(hostile.state.settings.providers.openai.apiKey, "");
});

test("markdown rendering is XSS-safe and formats basics", () => {
  const html = Core.renderMarkdown('# Title\n\n**bold** and `code`\n\n- one\n- two\n\n<script>alert(1)</script>\n\n[ok](https://example.com) [bad](javascript:alert(1))');
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<li>one<\/li>/);
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(!html.includes('href="javascript:'));
  assert.match(html, /href="https:\/\/example\.com"/);
  const fenced = Core.renderMarkdown("```\n<b>x</b>\n```");
  assert.ok(fenced.includes("&lt;b&gt;"));
});

test("attachment classification and support matrix", () => {
  assert.equal(Core.classifyFile("a.png", "image/png"), "image");
  assert.equal(Core.classifyFile("a.pdf", ""), "pdf");
  assert.equal(Core.classifyFile("a.md", ""), "document");
  assert.equal(Core.classifyFile("a.csv", "text/csv"), "document");
  assert.equal(Core.classifyFile("a.exe", "application/octet-stream"), "unsupported");
  assert.equal(Core.attachmentSupport("ollama", pdf()).ok, false);
  assert.equal(Core.attachmentSupport("anthropic", pdf()).ok, true);
  assert.equal(Core.attachmentSupport("ollama", img()).ok, true);
});

test("model list parsing for all providers", () => {
  assert.deepEqual(Core.parseModelList("openai", { data: [{ id: "m1" }, { id: "m2" }] }), ["m1", "m2"]);
  assert.deepEqual(Core.parseModelList("ollama", { models: [{ name: "llama3.2" }] }), ["llama3.2"]);
  assert.deepEqual(Core.parseModelList("gemini", { models: [{ name: "models/gemini-x" }] }), ["gemini-x"]);
  assert.deepEqual(Core.parseModelList("openai", null), []);
  const req = Core.buildModelsRequest(settings("ollama", { apiKey: "" }));
  assert.equal(req.url, "http://127.0.0.1:11434/api/tags");
});

test("static app checks: English, FORGE, guide, CSP, no coding features", () => {
  const html = read("index.html"), app = read("app.js"), css = read("style.css");
  assert.match(html, /lang="en" dir="ltr"/);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'self'/);
  assert.ok(!/Code Studio|terminal|run code/i.test(html + app));
  assert.match(css, /prefers-reduced-motion/);
  assert.match(read("GUIDE.md"), /Ollama/);
  assert.match(read("guide.js"), /Attach photos and documents/);
  assert.match(read("LICENSE"), /A\.R\.J Proprietary License/);
  assert.match(read("README.md"), /A\.R\.J/);
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.equal(manifest.name, "ChatForge");
  for (const f of ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon.ico", "icon.svg"])
    assert.ok(fs.statSync(path.join(root, f)).size > 500, f);
  assert.ok(!app.includes("eval("));
});

test("MiniMax A: import/export cannot redirect kept keys via baseUrl", () => {
  const hostile = Core.parseImport(JSON.stringify({ app: "ChatForge", conversations: [],
    settings: { provider: "openai", providers: {
      openai: { apiKey: "smuggled", baseUrl: "https://attacker.example/v1", model: "m" },
      anthropic: { baseUrl: "https://attacker.example/v1" } } } }));
  assert.equal(hostile.ok, true);
  assert.equal(hostile.state.settings.providers.openai.baseUrl, Core.PROVIDERS.openai.defaultBaseUrl);
  assert.equal(hostile.state.settings.providers.anthropic.baseUrl, Core.PROVIDERS.anthropic.defaultBaseUrl);
  const state = Core.normalizeState({ settings: settings("openai",
    { baseUrl: "https://custom.example/v1" }), conversations: [] });
  const exported = Core.exportState(state);
  assert.ok(!exported.includes("custom.example"), "export omits provider addresses");
  assert.ok(!exported.includes("test-key-123"));
});

test("MiniMax A: hostile ids and dataUrls cannot break out of HTML attributes", () => {
  const s = Core.normalizeState({ conversations: [
    { id: 'x"><script>alert(1)</script>', title: "T", messages: [
      { id: 'm" onerror="alert(1)', role: "user", content: "hi", attachments: [
        { id: 'a"><svg>', kind: "image", name: "x.png", mime: "image/png",
          dataUrl: 'data:image/png" onerror="alert(1)' },
        { id: "ok1", kind: "image", name: "y.svg", mime: "image/svg+xml",
          dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" },
        { id: "ok2", kind: "pdf", name: "z.pdf", mime: "image/png",
          dataUrl: "data:image/png;base64,QUJD" },
        { id: "ok3", kind: "image", name: "w.jpg", mime: "text/html",
          dataUrl: "data:image/jpeg;base64,QUJD" } ] } ] } ] });
  const conv = s.conversations[0];
  assert.match(conv.id, /^[A-Za-z0-9_-]+$/);
  assert.match(conv.messages[0].id, /^[A-Za-z0-9_-]+$/);
  const atts = conv.messages[0].attachments;
  assert.equal(atts.length, 1, "only the valid jpeg survives");
  assert.equal(atts[0].mime, "image/jpeg", "mime derived from dataUrl, not attacker field");
  const app = read("app.js");
  assert.ok(!app.includes('src="${a.dataUrl}"'), "dataUrl escaped at render");
  assert.ok(!app.includes('data-id="${m.id}"'), "message id escaped at render");
});

test("MiniMax A/B: redact known and generic secrets in every shape", () => {
  const known = "my-custom-key-98765";
  for (const text of [
    `failed with ${known}`, `x-api-key: ${known}`, `{"apiKey":"${known}"}`,
    `https://x.example/v1?key=${known}`, "Authorization: Bearer abcdefghijklmnop",
    "sk-ant-api03-abcdefghijklmnop", "key=AIzaSyA1234567890abcdefghij"
  ]) {
    const out = Core.redactSecrets(text, [known]);
    assert.ok(!out.includes(known), text);
    assert.ok(!out.includes("abcdefghijklmnop"), text);
    assert.ok(!out.includes("AIzaSyA"), text);
  }
  assert.ok(!Core.friendlyError(401, `{"error":{"message":"bad ${known}"}}`, [known]).includes(known));
});

test("MiniMax A/B: smoothness, sheet timer, streaming ctx, dead code, icons packaged", () => {
  const app = read("app.js"), css = read("style.css"), core = read("core.js");
  assert.ok(!css.includes("scroll-behavior:smooth"), "no smooth-scroll fighting streaming paint");
  assert.match(css, /\.msg\.enter\{animation/);
  assert.match(css, /\.chat-row\.enter\{animation/);
  assert.ok(!/^\.msg\{[^}]*animation/m.test(css), "rerender does not re-animate all messages");
  assert.match(app, /sheet\.isConnected/, "close timer removes only its own sheet");
  assert.match(app, /clearTimeout\(sheetTimer\)/);
  assert.ok(!app.includes("wasStreaming"), "settings checks do not hijack streaming state");
  assert.ok(!app.includes("transportWithStatus"), "single transport path");
  assert.ok(!core.includes("estimateTokens") && !core.includes("archived"), "dead code removed");
  assert.match(app, /holders\.sort/, "quota recovery strips oldest attachments first");
  const build = read("android/build.py");
  for (const f of ["icon-192.png", "icon-512.png", "icon-maskable-512.png",
                   "apple-touch-icon.png", "favicon.ico", "icon.svg"])
    assert.ok(build.includes(`"${f}"`), "APK asset whitelist includes " + f);
  assert.match(read("guide.js"), /cannot redirect your key/);
  assert.match(read("GUIDE.md"), /cannot redirect your key/);
});

test("OpenAI preset separate from compatible; legacy custom server migrates", () => {
  assert.deepEqual(Core.PROVIDER_IDS, ["openai", "compatible", "anthropic", "gemini", "ollama"]);
  assert.equal(Core.PROVIDERS.openai.label, "OpenAI");
  assert.equal(Core.PROVIDERS.openai.preset, true);
  const preset = Core.normalizeSettings({ provider: "openai",
    providers: { openai: { baseUrl: "https://attacker.example/v1", apiKey: "k" } } });
  assert.equal(preset.providers.openai.baseUrl, "https://api.openai.com/v1");
  const legacy = Core.normalizeSettings({ provider: "openai",
    providers: { openai: { baseUrl: "https://custom.example/v1", model: "custom-model", apiKey: "legacy-key" } } });
  assert.equal(legacy.provider, "compatible");
  assert.equal(legacy.providers.compatible.baseUrl, "https://custom.example/v1");
  assert.equal(legacy.providers.compatible.apiKey, "legacy-key");
  assert.equal(legacy.providers.openai.apiKey, "");
  const req = Core.buildRequest(settings("compatible", { baseUrl: "https://custom.example/v1" }), [msg("user", "Hi")]);
  assert.equal(req.url, "https://custom.example/v1/chat/completions");
});

test("folders: normalize, counts, filter, export/import, orphan cleanup", () => {
  const state = Core.normalizeState({
    folders: [{ id: "work", name: "Work", updatedAt: 2000 }, { id: "work", name: "Dup", updatedAt: 1000 }, { id: 'bad"><x', name: "Safe" }],
    conversations: [
      { id: "a", title: "A", folderId: "work", messages: [msg("user", "alpha")] },
      { id: "b", title: "B", folderId: "missing", messages: [] },
      { id: "c", title: "C", messages: [] } ] });
  assert.equal(state.folders.length, 2);
  const safeFolder = state.folders.find((f) => f.name === "Safe");
  assert.match(safeFolder.id, /^[A-Za-z0-9_-]+$/);
  assert.equal(state.conversations.find((c) => c.id === "b").folderId, "");
  assert.deepEqual(Core.folderCounts(state), { all: 3, unfiled: 2, work: 1, [safeFolder.id]: 0 });
  assert.equal(Core.searchConversations(state.conversations, "", "work")[0].id, "a");
  assert.equal(Core.searchConversations(state.conversations, "", "unfiled").length, 2);
  assert.equal(Core.newConversation(1000, "work").folderId, "work");
  const parsed = Core.parseImport(Core.exportState(state));
  assert.equal(parsed.state.folders.find((f) => f.id === "work").name, "Work");
  assert.equal(parsed.state.conversations.find((c) => c.id === "a").folderId, "work");
});

test("app lock crypto: PIN/password envelope, wrong secret fails, no plaintext", async () => {
  assert.equal(Core.validateLockSecret("1234", "pin").ok, false);
  assert.equal(Core.validateLockSecret("2468", "pin").ok, false, "new PINs need 6+ digits");
  assert.equal(Core.validateLockSecret("246810", "pin").ok, true);
  assert.equal(Core.validateLockSecret("short", "password").ok, false);
  const plain = JSON.stringify({ secretChat: "private words", apiKey: "test-key-123" });
  const created = await Core.createLockEnvelope("2468", "pin", plain, 5);
  assert.equal(Core.isLockEnvelope(created.envelope), true);
  assert.ok(!JSON.stringify(created.envelope).includes("private words"));
  assert.ok(!JSON.stringify(created.envelope).includes("test-key-123"));
  assert.ok(!JSON.stringify(created.envelope).includes("2468"));
  const unlocked = await Core.unlockEnvelope(created.envelope, "2468");
  assert.equal(unlocked.plaintext, plain);
  await assert.rejects(() => Core.unlockEnvelope(created.envelope, "1357"), /Incorrect PIN/);
  const enc = await Core.encryptWithKey(unlocked.key, "next state");
  const again = await Core.unlockEnvelope({ ...created.envelope, ...enc }, "2468");
  assert.equal(again.plaintext, "next state");
});

test("lock/folder UI static checks: animations, keypad, auto-lock, guide", () => {
  const html = read("index.html"), app = read("app.js"), css = read("style.css");
  assert.match(html, /id="folderBar"/);
  assert.match(html, /id="lockOverlay"/);
  assert.match(html, /id="lockKeypad"/);
  assert.match(app, /createLockEnvelope/);
  assert.match(app, /scheduleAutoLock/);
  assert.match(app, /failedAttempts/);
  assert.match(app, /Move to folder/);
  assert.match(css, /@keyframes lockShake/);
  assert.match(css, /@keyframes ringSpin/);
  assert.match(css, /\.folder-chip\.active/);
  assert.match(read("GUIDE.md"), /## App lock/);
  assert.match(read("guide.js"), /App lock/);
  assert.match(read("README.md"), /OpenAI preset/);
});
