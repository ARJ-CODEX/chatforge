/* MiniMax round-2 regression tests by A.R.J.
   B1 lock write-then-assign + 0.72 fit, B2 load report + damaged
   lock-shaped refusal, B3 atomic pending-save with trailer,
   M1 pending attachments keyed to one chat, M2 delete/import blocked
   while streaming, M3 settings autosave excluded from dirty-discard,
   M4 quota recovery never mutates live state before a write succeeds,
   M5 streamed content capped with truncated flag, M7 storage handler
   with lock re-decrypt/conflict. Core behaviour is tested directly;
   app/Java wiring is asserted on source order (no real device here). */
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
const slice = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

test("B1: lock enable/change fit 0.72 on a clone, write before assign; disable writes first", () => {
  const app = read("app.js");
  const enable = slice(app, '"#enableLock"', "return;\n        }");
  assert.ok(enable.indexOf("fitStateToPersistedCeiling(candidate") <
    enable.indexOf("createLockEnvelope"), "fit before envelope");
  assert.ok(enable.includes("persistedStateChars * 0.72"), "0.72 ceiling");
  assert.ok(enable.indexOf("localStorage.setItem(STORE_KEY, text)") <
    enable.indexOf("lockEnvelope = created.envelope"), "write-then-assign");
  assert.ok(enable.includes("Storage is full, so app lock was not turned on"),
    "distinct storage-full message");
  const change = slice(app, '"#changeLock"', '"#disableLock"');
  assert.ok(change.indexOf("fitStateToPersistedCeiling(candidate") <
    change.indexOf("createLockEnvelope"), "change fits before envelope");
  assert.ok(change.indexOf("localStorage.setItem(STORE_KEY, text)") <
    change.indexOf("lockEnvelope = created.envelope"), "change write-then-assign");
  assert.ok(change.includes("the app lock was not changed"), "change quota message");
  const disable = slice(app, '"#disableLock"', "};\n      };\n      renderLockSettings();");
  assert.ok(disable.indexOf("localStorage.setItem(STORE_KEY, text)") <
    disable.indexOf("lockEnvelope = null"), "disable writes plain first");
  assert.ok(disable.includes("Storage is full, so app lock is still on"),
    "disable distinct storage-full message");
  const persist = slice(app, "async function persist()", "function save(immediate)");
  assert.ok(persist.indexOf("localStorage.setItem(STORE_KEY, text)") <
    persist.indexOf("lockEnvelope = nextEnvelope"), "persist write-then-assign");
  /* Behaviour: fitting a clone strips only the clone. */
  const state = Core.normalizeState({ conversations: [{ id: "c1", messages: [
    { id: "m1", role: "user", content: "old", ts: 1, attachments: [
      { id: "a1", kind: "image", name: "a.jpg", mime: "image/jpeg", dataUrl: dataUrl(2_000_000) }] },
    { id: "m2", role: "user", content: "new", ts: 2, attachments: [
      { id: "a2", kind: "image", name: "b.jpg", mime: "image/jpeg", dataUrl: dataUrl(2_000_000) }] }] }] });
  const clone = JSON.parse(JSON.stringify(state));
  const ids = [];
  const stripped = Core.fitStateToPersistedCeiling(clone,
    Math.floor(L.persistedStateChars * 0.72), ids);
  assert.ok(stripped >= 1 && ids.length === stripped);
  assert.ok(JSON.stringify(clone).length <= Math.floor(L.persistedStateChars * 0.72));
  assert.ok(state.conversations[0].messages[0].attachments[0].dataUrl.length > 0,
    "live state untouched until commit after a successful write");
});

test("B2: load reports drops; damaged lock-shaped data preserved and never overwritten", async () => {
  const created = await Core.createLockEnvelope("246810", "pin", "{}", 5);
  assert.equal(Core.isLockEnvelope(created.envelope), true);
  for (const damaged of [
    { ...created.envelope, salt: "!!not-base64!!" },
    { ...created.envelope, salt: Buffer.from("short").toString("base64") },
    { ...created.envelope, iv: Buffer.from("tiny").toString("base64") },
    { ...created.envelope, data: Buffer.from("x").toString("base64") },
    { ...created.envelope, iterations: 5 },
    { app: "ChatForge", lockVersion: 1, kind: "pin" },
    { app: "ChatForge", salt: "AAAA" }]) {
    assert.equal(Core.isLockEnvelope(damaged), false, JSON.stringify(damaged).slice(0, 60));
    assert.equal(Core.looksLikeLockEnvelope(damaged), true);
  }
  assert.equal(Core.looksLikeLockEnvelope({ conversations: [] }), false);
  assert.equal(Core.looksLikeLockEnvelope(
    { app: "ChatForge", version: 1, conversations: [] }), false, "backup is not lock-shaped");
  const report = {};
  Core.normalizeState({ conversations: Array.from(
    { length: L.conversations + 2 }, (_, i) =>
      ({ id: "c" + i, updatedAt: i, messages: [] })) }, report);
  assert.equal(report.conversationsDropped, 2, "load-time drops are counted");
  const app = read("app.js");
  assert.ok(app.includes("Core.normalizeState(parsed, report)"), "load passes a report");
  assert.ok(app.includes("dropReportText(loadReport)"), "load drops toasted");
  assert.ok(app.includes("damagedLock: true") && app.includes("storageBlocked = true"),
    "damaged lock blocks overwrite");
  assert.ok(app.includes('STORE_KEY + ".corrupt"'), "damaged copy preserved");
  const persist = slice(app, "async function persist()", "function save(immediate)");
  assert.ok(persist.includes("if (storageBlocked || storageConflict)"),
    "persist refuses while blocked");
});

test("B3: pending-save is atomic tmp+rename with length/SHA-256 trailer, written before picker", () => {
  const java = read("android/src/com/arj/chatforge/MainActivity.java");
  assert.ok(java.includes('"pending-save.txt.tmp"'), "tmp file");
  assert.ok(java.includes("tmp.renameTo(pendingSaveFile())"), "atomic rename");
  assert.ok(java.includes("out.getFD().sync()"), "fsync before rename");
  assert.ok(java.includes('"\\nCF1:" + payload.length + ":"'), "length trailer");
  assert.ok(java.includes("sha256Hex(payload)"), "checksum trailer");
  assert.ok(java.includes("payload.length != declared"), "short file rejected");
  assert.ok(java.includes("!sha256Hex(payload).equals(parts[1].trim())"),
    "corrupt file rejected");
  assert.ok(java.includes("if (read != bytes.length) return null;"),
    "partial read rejected, never reported ok");
  const saveText = slice(java, "public void saveText", "public void cancel");
  assert.ok(saveText.indexOf("writePendingSaveFile(text);") <
    saveText.indexOf("startActivityForResult"), "written before picker opens");
  assert.ok(!saveText.includes("executor.execute"),
    "no async write racing recreation");
});

test("M1: pending attachments keyed to one chat, cleared with toast on switch/new", () => {
  const app = read("app.js");
  assert.ok(app.includes("pendingForConvId"), "keyed pending attachments");
  assert.ok(app.includes("function clearPending(notify)"), "shared clear helper");
  assert.ok(app.includes("Attached files were removed because you switched chats"),
    "toast explains the clear");
  const open = slice(app, 'btn.dataset.act === "menu"', "els.search.addEventListener");
  assert.ok(open.includes("clearPending(true)"), "switch clears");
  const newChat = slice(app, "function newChat()", "function renderAll()");
  assert.ok(newChat.includes("clearPending(true)"), "new chat clears with toast");
  const submit = slice(app, 'els.composer.addEventListener("submit"',
    'els.stop.addEventListener');
  assert.ok(submit.includes("pendingForConvId !== conv.id"),
    "submit never retargets pending files to another chat");
  const attach = slice(app, 'els.file.addEventListener("change"',
    "function readAsDataUrl");
  assert.ok(attach.includes("pendingForConvId = attachFor"), "attach keys to chat");
  assert.ok(attach.includes("(state.activeId || \"\") !== attachFor"),
    "switch during async read discards");
});

test("M2: delete/import/wipe blocked while streaming", () => {
  const app = read("app.js");
  const guards = app.match(/A reply is still streaming\. Stop it first/g) || [];
  assert.ok(guards.length >= 5, "delete+confirm, import+confirm, wipe+confirm guarded: " + guards.length);
  const del = slice(app, 'confirmSheet("Delete this chat?"', "function renameChat");
  assert.ok(del.includes("if (streaming)"), "delete confirm re-checks streaming");
  assert.ok(app.includes('if (act === "delete") {\n          if (streaming)'),
    "delete blocked before confirm while streaming");
  const imp = slice(app, 'importFile.addEventListener("change"',
    'root.querySelector("#wipeBtn")');
  assert.ok((imp.match(/if \(streaming\)/g) || []).length >= 2,
    "import blocked at pick and at confirm");
});

test("M3: autosaved settings excluded from dirty-discard; lock fields stay protected", () => {
  const app = read("app.js");
  for (const id of ["apiKey", "baseUrl", "modelName", "sysPrompt", "maxTokens"])
    assert.ok(app.includes('id="' + id + '" data-autosave="1"'), id + " autosaves");
  assert.ok(app.includes('<select id="autoLock" data-autosave="1">'),
    "auto-lock autosaves");
  assert.ok(app.includes("el.dataset && el.dataset.autosave"),
    "back-law excludes autosaved fields from dirty tracking");
  assert.ok(!app.includes('id="lockNew" data-autosave') &&
    !app.includes('id="lockCurrent" data-autosave'),
    "lock secret fields are not autosaved and stay discard-protected");
  assert.ok(app.includes("Settings save automatically as you type."),
    "autosave stated in the UI");
});

test("M4: quota recovery works on a clone and reports the stripped count after success", () => {
  const app = read("app.js");
  const persist = slice(app, "async function persist()", "function save(immediate)");
  assert.ok(persist.includes("const candidate = JSON.parse(JSON.stringify(state))"),
    "candidate clone");
  assert.ok(!/a\.dataUrl = ""; a\.dropped = true; strippedMore/.test(persist),
    "no live-state stripping loop");
  assert.ok(persist.indexOf("await writeCandidate();") <
    persist.indexOf("commitStripped(strippedIds);"),
    "commit only after write succeeds");
  assert.ok(persist.includes('" oldest attachment cop"'),
    "stripped count reported");
  assert.ok(persist.includes("nothing was removed"),
    "total failure says live data was kept");
});

test("M5: streamed content/reasoning capped at messageChars with truncated flag", () => {
  assert.deepEqual(Core.capStreamText("abc", "def", 10),
    { text: "abcdef", truncated: false });
  assert.deepEqual(Core.capStreamText("abc", "defgh", 5),
    { text: "abcde", truncated: true });
  assert.deepEqual(Core.capStreamText("abcde", "x", 5),
    { text: "abcde", truncated: true });
  let content = "", truncated = false;
  for (let i = 0; i < 5; i++) {
    const capped = Core.capStreamText(content, "x".repeat(40000), L.messageChars);
    content = capped.text; truncated = truncated || capped.truncated;
  }
  assert.equal(content.length, L.messageChars);
  assert.equal(truncated, true);
  const msg = Core.normalizeMessage({ role: "assistant", content: "hi",
    reasoning: "r".repeat(L.reasoningChars + 1) });
  assert.equal(msg.reasoning.length, L.reasoningChars);
  assert.equal(msg.reasoningTruncated, true);
  const app = read("app.js");
  assert.ok(app.includes("Core.capStreamText(assistant.content, ev.text,\n          Core.LIMITS.messageChars)"),
    "app caps streamed content");
  assert.ok(app.includes("assistant.truncated = true"), "truncated flag set live");
  /* Parser itself refuses one endless line / oversize plain body. */
  const p = Core.createStreamParser("openai");
  const evs = p.push("x".repeat(L.streamBufferChars + 1));
  assert.equal(evs[0].done, true);
  assert.match(evs[0].error, /too large/);
  const p2 = Core.createStreamParser("openai");
  p2.push(("y".repeat(100000) + "\n").repeat(50));
  assert.ok(p2.end().some((e) => e.error && /too large/.test(e.error)),
    "oversize non-SSE body reported, not silently kept");
});

test("M7: storage handler adopts/re-decrypts with lock, conflicts instead of overwriting", async () => {
  const created = await Core.createLockEnvelope("246810", "pin",
    JSON.stringify({ conversations: [] }), 5);
  const enc = await Core.encryptWithKey(created.key,
    JSON.stringify({ conversations: [{ id: "c9" }] }));
  const otherTab = { ...created.envelope, iv: enc.iv, data: enc.data };
  assert.match(await Core.decryptWithKey(created.key, otherTab), /c9/,
    "same lock re-encrypt decrypts with the in-memory key");
  const changed = await Core.createLockEnvelope("135790", "pin", "{}", 5);
  await assert.rejects(Core.decryptWithKey(created.key, changed.envelope),
    "changed lock secret cannot decrypt: caller must conflict, not overwrite");
  const app = read("app.js");
  assert.ok(!app.includes("ev.key !== STORE_KEY || locked || lockEnvelope || streaming"),
    "old guard that disabled multi-tab handling with lock is gone");
  const handler = slice(app, 'window.addEventListener("storage"',
    "const initial = load();");
  assert.ok(handler.includes("Core.decryptWithKey(lockKey, parsed)"),
    "unlocked locked tab re-decrypts");
  assert.ok(handler.includes("storageConflict = true"),
    "conflict blocks overwriting");
  assert.ok(handler.includes("App lock was turned on in another tab"),
    "lock enabled elsewhere locks this tab");
  assert.ok(handler.includes("App lock was turned off in another tab"),
    "lock disabled elsewhere adopted when unlocked");
  assert.ok(handler.includes("if (streaming)"), "streaming external change conflicts");
});
