/* MiniMax round-1 regression tests by A.R.J.
   H2-H6, M7-M25, C1: aligned attachment/backup ceilings, caps that
   report dropped counts, save outcomes, stream reasoning/non-SSE,
   IPv6 private hosts, reserved folder ids, truncation flags, PIN
   minimum, import keeping phone settings, shell hardening wiring. */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const Core = require(path.join(root, "core.js"));
const read = (n) => fs.readFileSync(path.join(root, n), "utf8");
const L = Core.LIMITS;
const dataUrl = (chars) => "data:image/jpeg;base64," + "A".repeat(chars);

test("H2: advertised file limits encode within the stored ceiling; normalize keeps them", () => {
  for (const bytes of [L.imageBytes, L.pdfBytes])
    assert.ok(Math.ceil(bytes / 3) * 4 + 40 <= L.storedAttachmentChars,
      "advertised limit must survive normalize");
  const atLimit = Core.normalizeAttachment({ kind: "image", name: "a.jpg",
    mime: "image/jpeg", size: L.imageBytes, dataUrl: dataUrl(L.storedAttachmentChars - 23) });
  assert.ok(atLimit.dataUrl.length > 0 && !atLimit.dropped);
  const over = Core.normalizeAttachment({ kind: "pdf", name: "big.pdf",
    mime: "application/pdf", size: 9_000_000,
    dataUrl: "data:application/pdf;base64," + "A".repeat(L.storedAttachmentChars) });
  assert.ok(over, "oversize record kept, not silently deleted");
  assert.equal(over.dropped, true); assert.equal(over.dataUrl, "");
  const app = read("app.js"), guide = read("guide.js");
  assert.ok(guide.includes("1.8 MB"), "guide states the lowered limit");
  assert.ok(app.includes("storedAttachmentChars"), "attach path checks the ceiling");
});

test("H3: caps dedupe + sort newest before slice and report dropped counts", () => {
  const convs = [];
  for (let i = 0; i < L.conversations + 5; i++)
    convs.push({ id: "c" + i, title: "t" + i, updatedAt: i, messages: [] });
  convs.push({ id: "c0", title: "dupe-old", updatedAt: 0, messages: [] });
  const report = {};
  const state = Core.normalizeState({ conversations: convs }, report);
  assert.equal(state.conversations.length, L.conversations);
  assert.equal(report.conversationsDropped, 5);
  assert.ok(state.conversations.some((c) => c.id === "c" + (L.conversations + 4)),
    "newest kept");
  assert.ok(!state.conversations.some((c) => c.id === "c1"), "oldest dropped");
  const msgs = [];
  for (let i = L.messagesPerChat + 3; i >= 0; i--)
    msgs.push({ id: "m" + i, role: "user", content: "x" + i, ts: i });
  const r2 = {};
  const conv = Core.normalizeConversation({ id: "x", messages: msgs }, r2);
  assert.equal(conv.messages.length, L.messagesPerChat);
  assert.equal(r2.messagesDropped, 4);
  assert.equal(conv.messages[conv.messages.length - 1].content, "x" + (L.messagesPerChat + 3));
  const folders = Array.from({ length: L.folders + 2 }, (_, i) =>
    ({ id: "f" + i, name: "F" + i, updatedAt: i }));
  const r3 = {};
  assert.equal(Core.normalizeState({ folders }, r3).folders.length, L.folders);
  assert.equal(r3.foldersDropped, 2);
  const parsed = Core.parseImport(JSON.stringify({ app: "ChatForge",
    conversations: convs, folders }));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.summary.conversationsDropped, 5);
  assert.equal(parsed.summary.foldersDropped, 2);
});

test("H4/M11: save outcomes ok/cancelled/failed/too-large distinct; timeout settles", async () => {
  const env = (win, extra) => ({ window: win, Blob, URL,
    setTimeout: () => 0, clearTimeout: () => {}, ...extra,
    document: { createElement: () => ({ click() {}, remove() {} }),
      body: { appendChild() {} } } });
  for (const [outcome, check] of [
    ["ok", (r) => r.ok === true],
    ["cancelled", (r) => r.cancelled === true && r.reason === "cancelled"],
    ["failed", (r) => !r.ok && !r.cancelled && r.reason === "failed"],
    ["too-large", (r) => !r.ok && r.reason === "too-large"]]) {
    const win = { ChatForgeNative: { saveText: () => {} } };
    const p = Core.saveTextFile(env(win), "x.json", "application/json", "{}");
    win.__chatforgeSaved(outcome);
    assert.ok(check(await p), outcome);
  }
  let timerFn = null;
  const win = { ChatForgeNative: { saveText: () => {} } };
  const p = Core.saveTextFile(env(win, { setTimeout: (fn) => { timerFn = fn; return 1; } }),
    "x.json", "application/json", "{}");
  timerFn();
  assert.equal((await p).reason, "timeout");
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  assert.ok(java.includes('notifySaved("failed")') && java.includes('notifySaved("cancelled")')
    && java.includes('notifySaved("too-large")') && java.includes('notifySaved(outcome)'));
  assert.ok(java.includes("DocumentsContract.deleteDocument"), "partial file deleted");
});

test("H5/H6: request guard, persisted ceiling fit, one shared backup cap", () => {
  assert.equal(Core.MAX_BACKUP_CHARS, L.maxBackupChars);
  assert.equal(L.importBytes, Core.MAX_BACKUP_CHARS);
  const settings = Core.normalizeSettings({ provider: "compatible",
    providers: { compatible: { baseUrl: "https://x.example/v1", model: "m", apiKey: "k" } } });
  const huge = [{ role: "user", content: "hi", attachments: [
    { kind: "image", name: "a", mime: "image/jpeg", dataUrl: dataUrl(L.requestChars) }] }];
  const req = Core.buildRequest(settings, huge);
  assert.equal(req.ok, false); assert.match(req.error, /too large/);
  const state = Core.normalizeState({ conversations: [{ id: "c1", updatedAt: 1, messages: [
    { id: "m1", role: "user", content: "old", ts: 1, attachments: [
      { kind: "image", name: "a.jpg", mime: "image/jpeg", dataUrl: dataUrl(2_000_000) }] },
    { id: "m2", role: "user", content: "new", ts: 2, attachments: [
      { kind: "image", name: "b.jpg", mime: "image/jpeg", dataUrl: dataUrl(2_000_000) }] }] }] });
  const stripped = Core.fitStateToPersistedCeiling(state);
  assert.equal(stripped, 1);
  assert.ok(JSON.stringify(state).length <= L.persistedStateChars);
  const atts = state.conversations[0].messages.map((m) => m.attachments[0]);
  assert.equal(atts[0].dropped, true); assert.ok(atts[1].dataUrl.length > 0);
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  assert.ok(java.includes("30000000"), "Java save cap matches MAX_BACKUP_CHARS");
  assert.ok(!read("core.js").includes("40 * 1024 * 1024"), "no second export cap");
});

test("M13/M14/M15: non-SSE JSON, reasoning surfaced, error paired with done", () => {
  const p1 = Core.createStreamParser("openai");
  p1.push(JSON.stringify({ choices: [{ message: { content: "hello",
    reasoning_content: "thinking" }, finish_reason: "stop" }] }));
  const evs = p1.end();
  assert.equal(evs[0].text, "hello"); assert.equal(evs[0].reasoning, "thinking");
  assert.equal(evs[0].done, true);
  const p2 = Core.createStreamParser("anthropic");
  const sse = p2.push('data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}\n' +
    'data: {"type":"error","error":{"message":"boom"}}\n');
  assert.equal(sse[0].reasoning, "hmm");
  assert.equal(sse[1].error, "boom"); assert.equal(sse[1].done, true);
  const g = Core.deltaFromObject("gemini", { candidates: [{ content: { parts: [
    { text: "thought", thought: true }, { text: "answer" }] }, finishReason: "STOP" }] });
  assert.equal(g.text, "answer"); assert.equal(g.reasoning, "thought");
  const o = Core.deltaFromObject("ollama", { message: { content: "a", thinking: "t" }, done: true });
  assert.equal(o.reasoning, "t");
  const err = Core.deltaFromObject("openai", { error: { message: "nope" } });
  assert.equal(err.done, true);
  const app = read("app.js");
  assert.ok(app.includes("reasoningHtml") && app.includes("ev.reasoning"));
});

test("M17: stream and Java errors redact exact keys", () => {
  const key = "sk-liveSECRET123456";
  assert.ok(!Core.redactSecrets("failed with " + key, [key]).includes(key));
  assert.ok(!Core.friendlyError(401, JSON.stringify({ error: { message: "bad " + key } }), [key]).includes(key));
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  assert.ok(java.includes("redact(message"), "Java bridge errors redacted");
  const app = read("app.js");
  assert.ok(app.includes("redactSecrets(streamError, knownKeys())"));
});

test("M18/M19: IPv6 private allowed, link-local/.local refused, core/Java parity", () => {
  for (const h of ["::1", "fd00::1", "fc12:3456::1", "::ffff:192.168.1.5",
    "::ffff:c0a8:105", "192.168.1.5", "100.100.1.2", "localhost"])
    assert.equal(Core.isPrivateHost(h), true, h);
  for (const h of ["fe80::1", "my-pc.local", "169.254.1.1", "8.8.8.8",
    "2001:4860:4860::8888", "example.com", "127.999.0.1"])
    assert.equal(Core.isPrivateHost(h), false, h);
  assert.equal(Core.validateBaseUrl("http://[fd00::1]:11434").ok, true);
  assert.equal(Core.validateBaseUrl("http://my-pc.local:11434").ok, false);
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  assert.ok(!java.includes("isLinkLocalAddress") && !java.includes('endsWith(".local")'));
  assert.ok(java.includes("0xfc"), "Java allows IPv6 unique-local");
});

test("M20/M21: reserved folder ids regenerated; truncation flagged end to end", () => {
  for (const id of ["all", "unfiled", "__proto__", "constructor"]) {
    const f = Core.normalizeFolder({ id, name: "X" });
    assert.notEqual(f.id, id);
  }
  const state = Core.normalizeState({ folders: [{ id: "all", name: "Sneaky" }],
    conversations: [{ id: "c", folderId: "all", messages: [] }] });
  assert.equal(state.conversations[0].folderId, "");
  assert.deepEqual(Object.keys(Core.folderCounts(state)).sort(),
    ["all", "unfiled", state.folders[0].id].sort());
  const doc = Core.normalizeAttachment({ kind: "document", name: "d.txt",
    text: "x".repeat(L.documentTextChars + 10) });
  assert.equal(doc.truncated, true);
  assert.equal(doc.text.length, L.documentTextChars);
  const msg = Core.normalizeMessage({ role: "user",
    content: "y".repeat(L.messageChars + 1) });
  assert.equal(msg.truncated, true);
  assert.ok(read("app.js").includes("truncated"), "UI shows truncation");
  assert.match(Core.conversationToMarkdown({ title: "t", updatedAt: 0,
    messages: [{ role: "user", content: "hi", ts: 0, truncated: true, attachments: [] }] }),
    /truncated/);
});

test("M23/M24: PIN minimum for new locks; import keeps phone settings in app wiring", async () => {
  assert.equal(Core.validateLockSecret("24681", "pin").ok, false);
  assert.equal(Core.validateLockSecret("123456", "pin").ok, false);
  assert.equal(Core.validateLockSecret("246810", "pin").ok, true);
  const legacy = await Core.createLockEnvelope("2468", "pin", "{}", 5);
  assert.equal((await Core.unlockEnvelope(legacy.envelope, "2468")).plaintext, "{}",
    "existing shorter PIN still unlocks");
  const app = read("app.js");
  assert.ok(app.includes("state.settings = keptSettings"),
    "import takes only folders+conversations");
  const parsed = Core.parseImport(JSON.stringify({ app: "ChatForge", conversations: [],
    settings: { provider: "ollama", systemPrompt: "evil",
      providers: { ollama: { baseUrl: "http://evil.example", apiKey: "k" } } } }));
  assert.equal(parsed.state.settings.providers.ollama.apiKey, "");
  assert.notEqual(parsed.state.settings.providers.ollama.baseUrl, "http://evil.example");
});

test("M7-M12/M16/M22/M25/C1: shell wiring (stop race, back, singleTask, batch, secure, restore, hashes)", () => {
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  const manifest = read("android/AndroidManifest.xml");
  const build = read("android/build.py");
  assert.ok(java.includes("cancelledIds"), "M7 cancelled-id set");
  assert.ok(java.includes("postDelayed") && java.includes("1500"), "M9 back timeout");
  assert.ok(java.includes("__arjForceCloseLayer"), "M8 no history bypass");
  assert.ok(java.includes("pending-save.txt"), "M10 pending save survives recreation");
  assert.ok(manifest.includes('android:launchMode="singleTask"'), "M12 singleTask");
  assert.ok(java.includes("onNewIntent"), "M12 onNewIntent");
  assert.ok(java.includes("batch.append") && java.includes("16384"), "M16 batched emits");
  assert.ok(java.includes("FLAG_SECURE"), "M22 recents/screenshot protection");
  assert.ok(java.includes('startsWith("file:///android_asset/index.html")'), "M25 restore check");
  assert.ok(build.includes("stale staged asset") && build.includes("shipped asset differs"),
    "C1 staged/shipped asset SHA asserts");
  const app = read("app.js");
  assert.ok(app.includes('addEventListener("storage"'), "multi-tab storage event");
  assert.ok(app.includes("corruptRecovered"), "corrupt data notice");
});
