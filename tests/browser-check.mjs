/* ChatForge browser smoke test by A.R.J.
   Headless Chromium + mocked provider (no real key, no network):
   streaming reply, document attachment, settings/guide, overflow, errors. */
import { createRequire } from "node:module";
import fs from "node:fs";
import assert from "node:assert/strict";

const require = createRequire("/home/hatch/workspace/app-audit/tools/package.json");
const { chromium } = require("playwright-core");
const exeDir = fs.readdirSync(process.env.HOME + "/.cache/ms-playwright")
  .filter((d) => d.startsWith("chromium_headless_shell")).sort().pop();
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/${exeDir}/chrome-headless-shell-linux64/chrome-headless-shell`,
  args: ["--no-sandbox"]
});
const errors = [];
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("PAGEERROR " + String(e)));
  await page.route("https://api.openai.com/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/models")) {
      await route.fulfill({ status: 200, contentType: "application/json",
        body: JSON.stringify({ data: [{ id: "gpt-4o-mini" }, { id: "mock-model" }] }) });
      return;
    }
    const body = JSON.parse(route.request().postData() || "{}");
    assert.equal(body.stream, true);
    const sawDoc = JSON.stringify(body).includes("hello document");
    const reply = sawDoc ? "I read your **document**." : "Hello from the **mock** provider.";
    const sse = reply.split(" ").map((w) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content: w + " " } }] })}\n\n`).join("") +
      "data: [DONE]\n";
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: sse });
  });
  await page.addInitScript(() => {
    if (localStorage.getItem("chatforge.v1")) return;
    localStorage.setItem("chatforge.v1", JSON.stringify({
      version: 1, activeId: "",
      settings: { provider: "openai",
        providers: { openai: { baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", apiKey: "mock-key" } },
        systemPrompt: "", temperature: 0.7, maxTokens: 1024 },
      conversations: []
    }));
  });
  await page.goto("file:///home/hatch/workspace/chatforge/index.html", { waitUntil: "load" });
  await page.waitForTimeout(600);
  assert.match(await page.textContent("body"), /ChatForge/);
  // Send a message, expect streamed reply rendered as markdown
  await page.fill("#composerInput", "Say hello");
  await page.click("#sendBtn");
  await page.waitForFunction(() =>
    document.body.innerText.includes("Hello from the mock provider."), null, { timeout: 10000 });
  assert.ok(await page.$(".msg.assistant .bubble strong"), "markdown bold rendered");
  // Attach a text document and send
  await page.setInputFiles("#fileInput", { name: "notes.txt", mimeType: "text/plain",
    buffer: Buffer.from("hello document") });
  await page.waitForSelector(".pending-chip");
  await page.fill("#composerInput", "Summarize this");
  await page.click("#sendBtn");
  await page.waitForFunction(() =>
    document.body.innerText.includes("I read your document."), null, { timeout: 10000 });
  assert.match(await page.textContent("body"), /notes\.txt/);
  // Persistence across reload (key + history)
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(600);
  assert.match(await page.textContent("body"), /I read your document\./);
  // Settings sheet: provider tabs + test connection against mock
  await page.click("#modelBtn");
  await page.waitForSelector(".sheet");
  assert.match(await page.textContent(".sheet"), /Settings & API key/);
  await page.click("#testBtn");
  await page.waitForFunction(() =>
    document.querySelector("#settingsStatus")?.textContent.includes("Connection works"),
    null, { timeout: 10000 });
  await page.click("[data-close]");
  await page.waitForTimeout(450);
  // Guide via drawer
  await page.click("#menuBtn");
  await page.waitForTimeout(450);
  await page.click("#guideBtn");
  await page.waitForSelector(".sheet");
  assert.match(await page.textContent(".sheet"), /Attach photos and documents/);
  await page.click("[data-close]");
  // Sheet race: reopen immediately; the old close timer must not wipe it.
  await page.click("#menuBtn");
  await page.waitForTimeout(450);
  await page.click("#guideBtn");
  await page.waitForTimeout(600);
  assert.match(await page.textContent(".sheet"), /Attach photos and documents/,
    "new sheet survived previous close timer");
  await page.click("[data-close]");
  await page.waitForTimeout(450);
  // Folders: create, filter, move current chat via options
  await page.click("#menuBtn");
  await page.waitForTimeout(450);
  await page.click("[data-folder-add]");
  await page.waitForSelector("#folderName");
  await page.fill("#folderName", "Work");
  await page.click("[data-x=save]");
  await page.waitForTimeout(500);
  assert.match(await page.textContent("#folderBar"), /Work/);
  await page.click('[data-folder="all"]');
  await page.waitForSelector(".chat-row");
  await page.click('.chat-row [data-act="menu"]');
  await page.waitForSelector(".sheet");
  await page.click('[data-x="move"]');
  await page.waitForTimeout(500);
  const moveButtons = await page.$$(".sheet [data-move]");
  await moveButtons[1].click();
  await page.waitForTimeout(500);
  const folderChips = await page.$$("#folderBar [data-folder]");
  await folderChips[2].click();
  await page.waitForTimeout(300);
  assert.match(await page.textContent("#chatList"), /Say hello|Summarize/);
  await page.click("#drawerClose");
  await page.waitForTimeout(400);
  // App lock: enable PIN, verify encrypted storage, lock, wrong PIN, unlock
  await page.click("#modelBtn");
  await page.waitForSelector("#enableLock");
  assert.match(await page.textContent(".sheet"), /OpenAI/);
  await page.fill("#lockNew", "246802");
  await page.fill("#lockConfirm", "246802");
  await page.click("#enableLock");
  await page.waitForFunction(() =>
    document.querySelector("#settingsStatus")?.textContent.includes("App lock is on"),
    null, { timeout: 10000 });
  const stored = await page.evaluate(() => localStorage.getItem("chatforge.v1"));
  assert.ok(!stored.includes("mock-key"), "encrypted storage hides API key");
  assert.ok(!stored.includes("Hello from"), "encrypted storage hides chats");
  assert.match(stored, /PBKDF2-HMAC-SHA-256/);
  await page.click("#lockNowSettings");
  await page.waitForSelector("#lockOverlay.show");
  assert.match(await page.textContent("#lockOverlay"), /ChatForge is locked/);
  await page.fill("#lockSecret", "135790");
  await page.click("#lockUnlockBtn");
  await page.waitForFunction(() =>
    document.querySelector("#lockError")?.textContent.includes("Incorrect PIN"),
    null, { timeout: 10000 });
  await page.fill("#lockSecret", "");
  for (const digit of ["2", "4", "6", "8", "0", "2"])
    await page.click(`#lockKeypad [data-key="${digit}"]`);
  await page.click("#lockUnlockBtn");
  await page.waitForFunction(() =>
    document.querySelector("#lockOverlay")?.hidden === true, null, { timeout: 10000 });
  assert.match(await page.textContent("body"), /I read your document\./);
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#lockOverlay.show");
  await page.fill("#lockSecret", "246802");
  await page.click("#lockUnlockBtn");
  await page.waitForFunction(() =>
    document.querySelector("#lockOverlay")?.hidden === true, null, { timeout: 10000 });
  // No horizontal overflow on mobile
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  assert.equal(overflow, false, "horizontal overflow");
  await page.screenshot({ path: "/home/hatch/workspace/chatforge/docs/screenshot-mobile.png" });
  assert.deepEqual(errors, [], "console/page errors: " + errors.join(" | "));
  console.log("BROWSER SMOKE OK: streaming, attachment, persistence, folders, PIN lock encryption/unlock, settings test, guide, no overflow, no console errors");
} finally {
  await browser.close();
}
