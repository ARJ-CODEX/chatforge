/* ChatForge core logic. Copyright (c) A.R.J. All rights reserved.
   Lite AI chat only: bring your own API key. No coding/agent features. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChatForgeCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const VERSION = 1;
  const LIMITS = Object.freeze({
    conversations: 300, folders: 100, folderName: 60, messagesPerChat: 1000, messageChars: 100000,
    title: 90, systemPrompt: 8000, model: 160, baseUrl: 300, apiKey: 512,
    attachmentsPerMessage: 5, imageBytes: 12_000_000, documentBytes: 10_000_000,
    pdfBytes: 20_000_000, storedAttachmentChars: 9_000_000,
    documentTextChars: 120000, contextChars: 240000, importBytes: 30_000_000
  });
  const PROVIDERS = Object.freeze({
    openai: Object.freeze({ id: "openai", label: "OpenAI", format: "openai", preset: true,
      defaultBaseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini",
      keyHint: "OpenAI API key", needsKey: true,
      note: "OpenAI preset. Paste your OpenAI API key and choose a model; the official API address is already set." }),
    compatible: Object.freeze({ id: "compatible", label: "OpenAI-compatible", format: "openai",
      defaultBaseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o-mini",
      keyHint: "API key from your provider", needsKey: true,
      note: "Works with any server that speaks the OpenAI Chat Completions API. Set the base URL and model for your provider." }),
    anthropic: Object.freeze({ id: "anthropic", label: "Anthropic", format: "anthropic",
      defaultBaseUrl: "https://api.anthropic.com/v1", defaultModel: "claude-sonnet-4-5",
      keyHint: "Anthropic API key", needsKey: true,
      note: "Uses the Anthropic Messages API with streaming." }),
    gemini: Object.freeze({ id: "gemini", label: "Google Gemini", format: "gemini",
      defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta", defaultModel: "gemini-2.5-flash",
      keyHint: "Gemini API key", needsKey: true,
      note: "Uses the Gemini streamGenerateContent API." }),
    ollama: Object.freeze({ id: "ollama", label: "Ollama (local)", format: "ollama",
      defaultBaseUrl: "http://127.0.0.1:11434", defaultModel: "llama3.2",
      keyHint: "Usually not needed", needsKey: false,
      note: "Chat with a model running on your own computer or home network. Use your computer's LAN address, for example http://192.168.1.10:11434." })
  });
  const PROVIDER_IDS = Object.keys(PROVIDERS);
  const SUPPORT_CONFIG = Object.freeze({ checkoutUrl: "", sponsorUrl: "",
    crypto: Object.freeze({ enabled: false, provider: "", wallets: Object.freeze([]) }) });
  const FEATURES = Object.freeze([
    { id: "chat", tier: "free", label: "Streaming chat with your own API key" },
    { id: "providers", tier: "free", label: "OpenAI, OpenAI-compatible, Anthropic, Gemini, and Ollama providers" },
    { id: "folders", tier: "free", label: "Conversation folders" },
    { id: "lock", tier: "free", label: "PIN or password app lock with encrypted on-device storage" },
    { id: "attachments", tier: "free", label: "Photo and document attachments" },
    { id: "history", tier: "free", label: "Searchable conversation history, pinning, and export" }
  ]);

  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const num = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt; };
  let counter = 0;
  function uid(prefix) {
    counter = (counter + 1) % 1000000;
    return (prefix || "id") + "_" + Date.now().toString(36) + "_" + counter.toString(36) +
      Math.floor(Math.random() * 0xffffff).toString(36);
  }
  const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
  const safeId = (v, prefix) => (typeof v === "string" && SAFE_ID.test(v) ? v : uid(prefix));
  const DATA_URL = /^data:(image\/(?:png|jpeg|webp|gif)|application\/pdf);base64,([A-Za-z0-9+/]+={0,2})$/;
  /* English numerals even on Persian/Arabic-locale devices. */
  function normalizeDigits(text) {
    return String(text == null ? "" : text)
      .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0))
      .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660))
      .replace(/٫/g, ".").replace(/٬/g, ",");
  }
  function formatDate(ts) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return "";
    return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(d);
  }
  function formatTime(ts) {
    const d = new Date(ts);
    if (!Number.isFinite(d.getTime())) return "";
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(d);
  }

  /* ---------- URL safety: HTTPS anywhere; plain HTTP only to local/LAN ---------- */
  function isPrivateHost(host) {
    const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h === "::1" || h.endsWith(".local")) return true;
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a === 0;
  }
  function validateBaseUrl(raw) {
    const text = normalizeDigits(str(raw, LIMITS.baseUrl)).trim().replace(/\/+$/, "");
    if (!text) return { ok: false, error: "Enter a base URL." };
    let url;
    try { url = new URL(text); } catch { return { ok: false, error: "That base URL is not a valid URL." }; }
    if (url.username || url.password) return { ok: false, error: "Do not put a username or password in the base URL." };
    if (url.protocol === "http:" && !isPrivateHost(url.hostname))
      return { ok: false, error: "Plain HTTP is allowed only for localhost or your home network. Use HTTPS for public providers." };
    if (url.protocol !== "https:" && url.protocol !== "http:")
      return { ok: false, error: "The base URL must start with https:// (or http:// for a local server)." };
    /* Tolerate a pasted full endpoint. */
    let path = url.pathname.replace(/\/+$/, "");
    for (const suffix of ["/chat/completions", "/messages", "/api/chat"])
      if (path.endsWith(suffix)) path = path.slice(0, -suffix.length);
    url.pathname = path || "/";
    url.search = ""; url.hash = "";
    return { ok: true, url: url.toString().replace(/\/$/, "") };
  }

  /* ---------- Settings / state ---------- */
  function defaultProviderSettings(id) {
    const p = PROVIDERS[id];
    return { baseUrl: p.defaultBaseUrl, model: p.defaultModel, apiKey: "" };
  }
  function normalizeProviderSettings(id, raw) {
    const d = defaultProviderSettings(id);
    if (!raw || typeof raw !== "object") return d;
    return {
      baseUrl: str(raw.baseUrl, LIMITS.baseUrl).trim() || d.baseUrl,
      model: str(raw.model, LIMITS.model).trim() || d.model,
      apiKey: str(raw.apiKey, LIMITS.apiKey).trim()
    };
  }
  function normalizeSettings(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const providers = {};
    for (const id of PROVIDER_IDS) providers[id] = normalizeProviderSettings(id, r.providers && r.providers[id]);
    /* Migration: before the OpenAI preset existed, "openai" held custom
       compatible servers. Preserve a custom address/key under "compatible". */
    const rawProviders = r.providers && typeof r.providers === "object" ? r.providers : {};
    const legacy = rawProviders.openai;
    let provider = PROVIDER_IDS.includes(r.provider) ? r.provider : "openai";
    if (!rawProviders.compatible && legacy && typeof legacy === "object" &&
        typeof legacy.baseUrl === "string" && legacy.baseUrl.trim() &&
        legacy.baseUrl.trim().replace(/\/+$/, "") !== PROVIDERS.openai.defaultBaseUrl) {
      providers.compatible = normalizeProviderSettings("compatible", legacy);
      providers.openai = { ...providers.openai, apiKey: "" };
      if (provider === "openai") provider = "compatible";
    }
    providers.openai.baseUrl = PROVIDERS.openai.defaultBaseUrl;
    return {
      provider,
      providers,
      systemPrompt: str(r.systemPrompt, LIMITS.systemPrompt),
      temperature: num(normalizeDigits(r.temperature), 0, 2, 0.7),
      maxTokens: Math.round(num(normalizeDigits(r.maxTokens), 64, 65536, 4096))
    };
  }
  const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|log|xml|html?|ya?ml|ini|rtf)$/i;
  function classifyFile(name, mime) {
    const n = String(name || ""), m = String(mime || "").toLowerCase();
    if (m.startsWith("image/")) return "image";
    if (m === "application/pdf" || /\.pdf$/i.test(n)) return "pdf";
    if (m.startsWith("text/") || m === "application/json" || TEXT_EXT.test(n)) return "document";
    return "unsupported";
  }
  function attachmentSupport(providerId, att) {
    if (!att) return { ok: true };
    if (att.kind === "image") return { ok: true };
    if (att.kind === "document") return { ok: true };
    if (att.kind === "pdf") {
      if (providerId === "ollama")
        return { ok: false, error: "Ollama cannot read PDF files in ChatForge. Attach a text document, or choose another provider for this PDF." };
      return { ok: true };
    }
    return { ok: false, error: "That file type is not supported. Attach a photo, PDF, or text document (.txt, .md, .csv, .json)." };
  }
  function normalizeAttachment(raw) {
    if (!raw || typeof raw !== "object") return null;
    const kind = ["image", "pdf", "document"].includes(raw.kind) ? raw.kind : null;
    if (!kind) return null;
    const rawDataUrl = typeof raw.dataUrl === "string" ? raw.dataUrl : "";
    const match = rawDataUrl.length <= LIMITS.storedAttachmentChars ? rawDataUrl.match(DATA_URL) : null;
    const dataMime = match ? match[1] : "";
    const dataUrl = match && ((kind === "pdf" && dataMime === "application/pdf") ||
      (kind === "image" && dataMime.startsWith("image/"))) ? rawDataUrl : "";
    const text = kind === "document" ? str(raw.text, LIMITS.documentTextChars) : "";
    if ((kind === "image" || kind === "pdf") && !dataUrl) return null;
    if (kind === "document" && !text) return null;
    const docMime = ["text/plain", "text/markdown", "text/csv", "application/json"].includes(raw.mime)
      ? raw.mime : "text/plain";
    return { id: safeId(raw.id, "att"), kind,
      name: str(raw.name, 160) || "Attachment",
      mime: kind === "document" ? docMime : dataMime,
      size: Math.round(num(raw.size, 0, 100_000_000, 0)), dataUrl, text };
  }
  function normalizeMessage(raw) {
    if (!raw || typeof raw !== "object") return null;
    const role = raw.role === "assistant" ? "assistant" : raw.role === "user" ? "user" : null;
    if (!role) return null;
    const atts = (Array.isArray(raw.attachments) ? raw.attachments : [])
      .slice(0, LIMITS.attachmentsPerMessage).map(normalizeAttachment).filter(Boolean);
    const content = str(raw.content, LIMITS.messageChars);
    if (!content && !atts.length && !raw.error && role !== "assistant") return null;
    return { id: safeId(raw.id, "msg"), role, content, attachments: atts,
      ts: num(raw.ts, 0, 4102444800000, Date.now()),
      error: str(raw.error, 600), model: str(raw.model, LIMITS.model) };
  }
  function normalizeConversation(raw) {
    if (!raw || typeof raw !== "object") return null;
    const seen = new Set();
    const messages = (Array.isArray(raw.messages) ? raw.messages : [])
      .slice(-LIMITS.messagesPerChat).map(normalizeMessage).filter(Boolean)
      .filter((m) => m.content || m.attachments.length || m.error)
      .filter((m) => (seen.has(m.id) ? false : (seen.add(m.id), true)));
    const now = Date.now();
    return { id: safeId(raw.id, "chat"),
      title: str(raw.title, LIMITS.title).trim() || "New chat",
      createdAt: num(raw.createdAt, 0, 4102444800000, now),
      updatedAt: num(raw.updatedAt, 0, 4102444800000, now),
      pinned: raw.pinned === true, folderId: typeof raw.folderId === "string" && SAFE_ID.test(raw.folderId) ? raw.folderId : "", messages };
  }
  function normalizeFolder(raw) {
    if (!raw || typeof raw !== "object") return null;
    const now = Date.now();
    return { id: safeId(raw.id, "folder"),
      name: str(raw.name, LIMITS.folderName).trim() || "Folder",
      createdAt: num(raw.createdAt, 0, 4102444800000, now),
      updatedAt: num(raw.updatedAt, 0, 4102444800000, now),
      collapsed: raw.collapsed === true };
  }
  function newFolder(name, now) {
    const t = now || Date.now();
    return { id: uid("folder"), name: str(name, LIMITS.folderName).trim() || "Folder",
      createdAt: t, updatedAt: t, collapsed: false };
  }
  function normalizeState(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    const folderSeen = new Set();
    const folders = (Array.isArray(r.folders) ? r.folders : [])
      .slice(0, LIMITS.folders).map(normalizeFolder).filter(Boolean)
      .filter((f) => (folderSeen.has(f.id) ? false : (folderSeen.add(f.id), true)));
    const seen = new Set();
    const conversations = (Array.isArray(r.conversations) ? r.conversations : [])
      .slice(0, LIMITS.conversations).map(normalizeConversation).filter(Boolean)
      .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
    for (const c of conversations) if (c.folderId && !folderSeen.has(c.folderId)) c.folderId = "";
    const activeId = conversations.some((c) => c.id === r.activeId) ? r.activeId
      : (conversations[0] ? conversations[0].id : "");
    return { version: VERSION, settings: normalizeSettings(r.settings), folders, conversations, activeId };
  }
  function defaultState() { return normalizeState({}); }
  function newConversation(now, folderId) {
    const t = now || Date.now();
    return { id: uid("chat"), title: "New chat", createdAt: t, updatedAt: t,
      pinned: false, folderId: typeof folderId === "string" && SAFE_ID.test(folderId) ? folderId : "",
      messages: [] };
  }
  function titleFromMessage(text, attachments) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean) return clean.length > 48 ? clean.slice(0, 47).trimEnd() + "…" : clean;
    if (attachments && attachments.length) return attachments[0].name.slice(0, 48);
    return "New chat";
  }
  function sortConversations(list) {
    return [...list].sort((a, b) =>
      (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
  }
  function folderCounts(state) {
    const counts = { all: 0, unfiled: 0 };
    for (const f of state.folders || []) counts[f.id] = 0;
    for (const c of state.conversations || []) {
      counts.all++;
      if (c.folderId && counts[c.folderId] != null) counts[c.folderId]++;
      else counts.unfiled++;
    }
    return counts;
  }
  function searchConversations(list, query, folderId) {
    if (folderId === "unfiled") list = list.filter((c) => !c.folderId);
    else if (folderId && folderId !== "all") list = list.filter((c) => c.folderId === folderId);
    const q = String(query || "").trim().toLowerCase();
    const sorted = sortConversations(list);
    if (!q) return sorted;
    return sorted.filter((c) => c.title.toLowerCase().includes(q) ||
      c.messages.some((m) => m.content.toLowerCase().includes(q)));
  }
  /* Keep the newest messages inside a character budget; never drop the
     message being sent. Returns {messages, trimmed}. */
  function trimContext(messages, budget) {
    const cap = budget || LIMITS.contextChars;
    let total = 0; const kept = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      const cost = m.content.length + (m.attachments || []).reduce((s, a) => s + (a.text ? a.text.length : 2000), 0);
      if (kept.length && total + cost > cap) break;
      total += cost; kept.unshift(m);
    }
    return { messages: kept, trimmed: kept.length < messages.length };
  }

  /* ---------- Provider request building ---------- */
  const b64 = (dataUrl) => { const i = String(dataUrl || "").indexOf(","); return i >= 0 ? dataUrl.slice(i + 1) : ""; };
  function docText(att) {
    return "\n\n[Attached document: " + att.name + "]\n" + att.text + "\n[End of document]";
  }
  function openAiMessages(system, messages) {
    const out = [];
    if (system) out.push({ role: "system", content: system });
    for (const m of messages) {
      const atts = m.attachments || [];
      if (!atts.length) { out.push({ role: m.role, content: m.content }); continue; }
      const parts = [];
      let text = m.content;
      for (const a of atts) if (a.kind === "document") text += docText(a);
      if (text) parts.push({ type: "text", text });
      for (const a of atts) {
        if (a.kind === "image") parts.push({ type: "image_url", image_url: { url: a.dataUrl } });
        if (a.kind === "pdf") parts.push({ type: "file", file: { filename: a.name, file_data: a.dataUrl } });
      }
      out.push({ role: m.role, content: parts.length ? parts : text });
    }
    return out;
  }
  function anthropicMessages(messages) {
    const out = [];
    for (const m of messages) {
      const blocks = [];
      for (const a of m.attachments || []) {
        if (a.kind === "image") blocks.push({ type: "image", source: { type: "base64", media_type: a.mime, data: b64(a.dataUrl) } });
        if (a.kind === "pdf") blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(a.dataUrl) } });
        if (a.kind === "document") blocks.push({ type: "text", text: docText(a).trim() });
      }
      if (m.content) blocks.push({ type: "text", text: m.content });
      if (!blocks.length) blocks.push({ type: "text", text: " " });
      const last = out[out.length - 1];
      if (last && last.role === m.role) last.content.push(...blocks);
      else out.push({ role: m.role, content: blocks });
    }
    while (out.length && out[0].role !== "user") out.shift();
    return out;
  }
  function geminiContents(messages) {
    const out = [];
    for (const m of messages) {
      const parts = [];
      for (const a of m.attachments || []) {
        if (a.kind === "image" || a.kind === "pdf")
          parts.push({ inlineData: { mimeType: a.mime, data: b64(a.dataUrl) } });
        if (a.kind === "document") parts.push({ text: docText(a).trim() });
      }
      if (m.content) parts.push({ text: m.content });
      if (!parts.length) parts.push({ text: " " });
      const role = m.role === "assistant" ? "model" : "user";
      const last = out[out.length - 1];
      if (last && last.role === role) last.parts.push(...parts);
      else out.push({ role, parts });
    }
    while (out.length && out[0].role !== "user") out.shift();
    return out;
  }
  function ollamaMessages(system, messages) {
    const out = [];
    if (system) out.push({ role: "system", content: system });
    for (const m of messages) {
      let text = m.content; const images = [];
      for (const a of m.attachments || []) {
        if (a.kind === "document") text += docText(a);
        if (a.kind === "image") images.push(b64(a.dataUrl));
      }
      const msg = { role: m.role, content: text };
      if (images.length) msg.images = images;
      out.push(msg);
    }
    return out;
  }
  function buildRequest(settings, messages) {
    const s = normalizeSettings(settings);
    const provider = PROVIDERS[s.provider];
    const cfg = s.providers[s.provider];
    const checked = validateBaseUrl(cfg.baseUrl);
    if (!checked.ok) return { ok: false, error: checked.error };
    if (!cfg.model) return { ok: false, error: "Enter a model name in Settings." };
    if (provider.needsKey && !cfg.apiKey)
      return { ok: false, error: "Add your " + provider.label + " API key in Settings first. ChatForge uses your own key; nothing is sent anywhere else." };
    for (const m of messages) for (const a of m.attachments || []) {
      const sup = attachmentSupport(s.provider, a);
      if (!sup.ok) return { ok: false, error: sup.error };
    }
    const base = checked.url, system = s.systemPrompt.trim();
    const headers = { "Content-Type": "application/json" };
    let url, body;
    if (s.provider === "openai" || s.provider === "compatible") {
      url = base + "/chat/completions";
      if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey;
      body = { model: cfg.model, stream: true, temperature: s.temperature,
        max_tokens: s.maxTokens, messages: openAiMessages(system, messages) };
    } else if (s.provider === "anthropic") {
      url = base + "/messages";
      headers["x-api-key"] = cfg.apiKey;
      headers["anthropic-version"] = "2023-06-01";
      headers["anthropic-dangerous-direct-browser-access"] = "true";
      body = { model: cfg.model, stream: true, temperature: s.temperature,
        max_tokens: s.maxTokens, messages: anthropicMessages(messages) };
      if (system) body.system = system;
    } else if (s.provider === "gemini") {
      url = base + "/models/" + encodeURIComponent(cfg.model) + ":streamGenerateContent?alt=sse";
      headers["x-goog-api-key"] = cfg.apiKey;
      body = { contents: geminiContents(messages),
        generationConfig: { temperature: s.temperature, maxOutputTokens: s.maxTokens } };
      if (system) body.systemInstruction = { parts: [{ text: system }] };
    } else {
      url = base + "/api/chat";
      if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey;
      body = { model: cfg.model, stream: true,
        options: { temperature: s.temperature, num_predict: s.maxTokens },
        messages: ollamaMessages(system, messages) };
    }
    return { ok: true, url, headers, body: JSON.stringify(body), format: provider.format, model: cfg.model };
  }
  function buildModelsRequest(settings) {
    const s = normalizeSettings(settings);
    const cfg = s.providers[s.provider];
    const checked = validateBaseUrl(cfg.baseUrl);
    if (!checked.ok) return { ok: false, error: checked.error };
    const headers = {};
    let url;
    if (s.provider === "openai" || s.provider === "compatible") { url = checked.url + "/models"; if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey; }
    else if (s.provider === "anthropic") { url = checked.url + "/models"; headers["x-api-key"] = cfg.apiKey; headers["anthropic-version"] = "2023-06-01"; headers["anthropic-dangerous-direct-browser-access"] = "true"; }
    else if (s.provider === "gemini") { url = checked.url + "/models"; headers["x-goog-api-key"] = cfg.apiKey; }
    else { url = checked.url + "/api/tags"; if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey; }
    return { ok: true, url, headers, method: "GET" };
  }
  function parseModelList(providerId, json) {
    const names = [];
    const push = (v) => { if (typeof v === "string" && v && !names.includes(v)) names.push(v); };
    if (!json || typeof json !== "object") return names;
    if (Array.isArray(json.data)) for (const m of json.data) push(m && m.id);
    if (Array.isArray(json.models)) for (const m of json.models) {
      if (!m) continue;
      const name = typeof m.name === "string" ? m.name : "";
      push(providerId === "gemini" ? name.replace(/^models\//, "") : name);
    }
    return names.slice(0, 500);
  }

  /* ---------- Streaming parsers (SSE + Ollama NDJSON) ---------- */
  function deltaFromObject(format, obj) {
    if (!obj || typeof obj !== "object") return { text: "" };
    if (obj.error) {
      const e = obj.error;
      return { text: "", error: typeof e === "string" ? e : str(e.message, 500) || "The provider returned an error." };
    }
    if (format === "openai") {
      const c = Array.isArray(obj.choices) ? obj.choices[0] : null;
      const d = c && (c.delta || c.message);
      let text = "";
      if (d && typeof d.content === "string") text = d.content;
      else if (d && Array.isArray(d.content)) text = d.content.map((p) => (p && p.text) || "").join("");
      return { text, done: !!(c && c.finish_reason) };
    }
    if (format === "anthropic") {
      if (obj.type === "content_block_delta" && obj.delta && obj.delta.type === "text_delta")
        return { text: String(obj.delta.text || "") };
      if (obj.type === "message_stop") return { text: "", done: true };
      if (obj.type === "error") return { text: "", error: str(obj.error && obj.error.message, 500) || "The provider returned an error." };
      return { text: "" };
    }
    if (format === "gemini") {
      const c = Array.isArray(obj.candidates) ? obj.candidates[0] : null;
      const parts = c && c.content && Array.isArray(c.content.parts) ? c.content.parts : [];
      const text = parts.filter((p) => p && !p.thought).map((p) => p.text || "").join("");
      const blocked = obj.promptFeedback && obj.promptFeedback.blockReason;
      if (blocked && !text) return { text: "", error: "The provider blocked this request (" + blocked + ")." };
      return { text, done: !!(c && c.finishReason) };
    }
    if (format === "ollama") {
      const text = obj.message && typeof obj.message.content === "string" ? obj.message.content : "";
      return { text, done: obj.done === true };
    }
    return { text: "" };
  }
  function createStreamParser(format) {
    let buffer = "";
    const events = [];
    function handleLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (format === "ollama") {
        try { events.push(deltaFromObject(format, JSON.parse(trimmed))); }
        catch { /* partial line handled by buffering */ }
        return;
      }
      if (!trimmed.startsWith("data:")) return;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") { events.push({ text: "", done: true }); return; }
      try { events.push(deltaFromObject(format, JSON.parse(data))); }
      catch { /* ignore keep-alive / malformed chunk */ }
    }
    return {
      push(chunk) {
        buffer += String(chunk || "");
        let idx;
        while ((idx = buffer.indexOf("\n")) >= 0) {
          handleLine(buffer.slice(0, idx).replace(/\r$/, ""));
          buffer = buffer.slice(idx + 1);
        }
        return events.splice(0);
      },
      end() {
        if (buffer.trim()) handleLine(buffer);
        buffer = "";
        return events.splice(0);
      }
    };
  }
  function redactSecrets(text, knownSecrets) {
    let out = String(text || "");
    for (const secret of Array.isArray(knownSecrets) ? knownSecrets : [])
      if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("[key]");
    return out
      .replace(/\b(?:sk-ant-|sk-|AIza|ghp_|gho_|xai-)[A-Za-z0-9_-]{8,}/g, "[key]")
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[key]")
      .replace(/((?:x-api-key|x-goog-api-key|api[_-]?key|access[_-]?token|authorization)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1[key]")
      .replace(/([?&](?:key|api_key|access_token|token)=)[^&#\s]+/gi, "$1[key]");
  }
  function friendlyError(status, bodyText, knownSecrets) {
    let detail = "";
    try {
      const j = JSON.parse(bodyText);
      detail = (j.error && (j.error.message || j.error)) || j.message || "";
      if (typeof detail !== "string") detail = JSON.stringify(detail);
    } catch { detail = String(bodyText || "").slice(0, 300); }
    detail = redactSecrets(detail, knownSecrets).slice(0, 400);
    const hints = {
      400: "The provider rejected the request. Check the model name and attachments.",
      401: "The API key was rejected. Check the key in Settings.",
      403: "Access was denied. Check the API key and provider permissions.",
      404: "Not found. Check the base URL and model name.",
      429: "Rate limit or quota reached on your provider account. Wait, then try again.",
      500: "The provider had a server error. Try again.",
      502: "The provider gateway failed. Try again.",
      503: "The provider is unavailable right now. Try again later."
    };
    const hint = hints[status] || ("Request failed (HTTP " + status + ").");
    return detail && !hint.includes(detail) ? hint + " " + detail : hint;
  }

  /* ---------- Safe mini-markdown (escape first, then format) ---------- */
  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function inlineMarkdown(escaped) {
    return escaped
      .replace(/`([^`\n]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
      .replace(/\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g,
        '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function renderMarkdown(text) {
    const lines = String(text || "").split("\n");
    const out = []; let inCode = false, code = [], list = null;
    const closeList = () => { if (list) { out.push("</" + list + ">"); list = null; } };
    for (const raw of lines) {
      if (/^```/.test(raw.trim())) {
        if (inCode) { out.push("<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>"); code = []; inCode = false; }
        else { closeList(); inCode = true; }
        continue;
      }
      if (inCode) { code.push(raw); continue; }
      const line = raw.trimEnd();
      const heading = line.match(/^(#{1,3})\s+(.*)$/);
      const bullet = line.match(/^\s*[-*]\s+(.*)$/);
      const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (heading) { closeList(); const lvl = heading[1].length + 2; out.push("<h" + lvl + ">" + inlineMarkdown(escapeHtml(heading[2])) + "</h" + lvl + ">"); }
      else if (bullet) { if (list !== "ul") { closeList(); list = "ul"; out.push("<ul>"); } out.push("<li>" + inlineMarkdown(escapeHtml(bullet[1])) + "</li>"); }
      else if (numbered) { if (list !== "ol") { closeList(); list = "ol"; out.push("<ol>"); } out.push("<li>" + inlineMarkdown(escapeHtml(numbered[1])) + "</li>"); }
      else if (!line.trim()) closeList();
      else { closeList(); out.push("<p>" + inlineMarkdown(escapeHtml(line)) + "</p>"); }
    }
    if (inCode) out.push("<pre><code>" + escapeHtml(code.join("\n")) + "</code></pre>");
    closeList();
    return out.join("");
  }


  /* ---------- App lock + encrypted storage (WebCrypto) ----------
     PIN/password derives an AES-GCM key with PBKDF2-HMAC-SHA-256. Only a
     random salt, iteration count, and ciphertext are stored; the secret
     itself is never stored. Wrong secret => GCM authentication failure. */
  const LOCK_ITERATIONS = 210000;
  const subtle = () => {
    const c = (typeof crypto !== "undefined" && crypto) ||
      (typeof globalThis !== "undefined" && globalThis.crypto);
    if (!c || !c.subtle) throw new Error("Secure storage is not available on this device.");
    return c;
  };
  const b64encode = (bytes) => {
    let bin = ""; const arr = new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 0x8000)
      bin += String.fromCharCode(...arr.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  const b64decode = (text) => {
    const bin = atob(String(text || ""));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  };
  function validateLockSecret(secret, kind) {
    const value = normalizeDigits(String(secret || ""));
    if (kind === "pin") {
      if (!/^\d{4,8}$/.test(value)) return { ok: false, error: "Use a PIN of 4 to 8 digits." };
      if (/^(\d)\1+$/.test(value) || value === "1234" || value === "123456")
        return { ok: false, error: "That PIN is too easy to guess. Choose another." };
      return { ok: true, value };
    }
    if (value.length < 8 || value.length > 128)
      return { ok: false, error: "Use a password of at least 8 characters." };
    return { ok: true, value };
  }
  async function deriveLockKey(secret, saltBytes, iterations) {
    const c = subtle();
    const material = await c.subtle.importKey("raw",
      new TextEncoder().encode(String(secret)), "PBKDF2", false, ["deriveKey"]);
    return c.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: saltBytes,
        iterations: Math.min(1000000, Math.max(100000, iterations || LOCK_ITERATIONS)) },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function createLockEnvelope(secret, kind, plaintext, autoLockMinutes) {
    const c = subtle();
    const salt = c.getRandomValues(new Uint8Array(16));
    const key = await deriveLockKey(secret, salt, LOCK_ITERATIONS);
    const envelope = await encryptWithKey(key, plaintext);
    return { envelope: { app: "ChatForge", lockVersion: 1, kind: kind === "pin" ? "pin" : "password",
        kdf: "PBKDF2-HMAC-SHA-256", iterations: LOCK_ITERATIONS,
        salt: b64encode(salt), iv: envelope.iv, data: envelope.data,
        autoLockMinutes: [0, 1, 5, 15, -1].includes(autoLockMinutes) ? autoLockMinutes : 5 },
      key };
  }
  async function encryptWithKey(key, plaintext) {
    const c = subtle();
    const iv = c.getRandomValues(new Uint8Array(12));
    const data = await c.subtle.encrypt({ name: "AES-GCM", iv }, key,
      new TextEncoder().encode(String(plaintext)));
    return { iv: b64encode(iv), data: b64encode(data) };
  }
  function isLockEnvelope(raw) {
    return !!(raw && typeof raw === "object" && raw.app === "ChatForge" &&
      raw.lockVersion === 1 && typeof raw.salt === "string" &&
      typeof raw.iv === "string" && typeof raw.data === "string" &&
      ["pin", "password"].includes(raw.kind));
  }
  async function unlockEnvelope(envelope, secret) {
    if (!isLockEnvelope(envelope)) throw new Error("Lock data is damaged.");
    const key = await deriveLockKey(normalizeDigits(String(secret || "")),
      b64decode(envelope.salt), envelope.iterations);
    try {
      const plain = await subtle().subtle.decrypt(
        { name: "AES-GCM", iv: b64decode(envelope.iv) }, key, b64decode(envelope.data));
      return { key, plaintext: new TextDecoder().decode(plain) };
    } catch (e) {
      throw new Error("Incorrect " + (envelope.kind === "pin" ? "PIN" : "password") + ". Try again.");
    }
  }

  /* ---------- Export / import (API keys are never exported) ---------- */
  function exportState(state) {
    const s = normalizeState(state);
    const settings = normalizeSettings(s.settings);
    for (const id of PROVIDER_IDS) {
      settings.providers[id].apiKey = "";
      settings.providers[id].baseUrl = PROVIDERS[id].defaultBaseUrl;
    }
    return JSON.stringify({ app: "ChatForge", version: VERSION, exportedAt: new Date().toISOString(),
      settings, folders: s.folders, conversations: s.conversations }, null, 2);
  }
  function parseImport(text) {
    if (typeof text !== "string" || text.length > LIMITS.importBytes)
      return { ok: false, error: "That backup file is too large." };
    let json;
    try { json = JSON.parse(text); } catch { return { ok: false, error: "That file is not a valid ChatForge backup." }; }
    if (!json || json.app !== "ChatForge" || !Array.isArray(json.conversations))
      return { ok: false, error: "That file is not a ChatForge backup." };
    const state = normalizeState(json);
    /* A backup must never redirect the keys kept on this phone: imported
       provider addresses are discarded, not just imported keys. */
    for (const id of PROVIDER_IDS) {
      state.settings.providers[id].apiKey = "";
      state.settings.providers[id].baseUrl = PROVIDERS[id].defaultBaseUrl;
    }
    return { ok: true, state,
      summary: { conversations: state.conversations.length,
        messages: state.conversations.reduce((n, c) => n + c.messages.length, 0) } };
  }
  function conversationToMarkdown(conv) {
    const lines = ["# " + conv.title, "", "Exported from ChatForge by A.R.J · " + formatDate(conv.updatedAt), ""];
    for (const m of conv.messages) {
      lines.push("## " + (m.role === "user" ? "You" : "Assistant") + " · " + formatDate(m.ts) + " " + formatTime(m.ts), "");
      if (m.content) lines.push(m.content, "");
      for (const a of m.attachments || []) lines.push("- Attachment: " + a.name, "");
    }
    return lines.join("\n");
  }

  return { VERSION, LIMITS, PROVIDERS, PROVIDER_IDS, SUPPORT_CONFIG, FEATURES,
    uid, normalizeDigits, formatDate, formatTime,
    isPrivateHost, validateBaseUrl, normalizeSettings, normalizeState, defaultState,
    newConversation, newFolder, normalizeFolder, folderCounts, titleFromMessage, sortConversations, searchConversations, trimContext,
    LOCK_ITERATIONS, validateLockSecret, createLockEnvelope, encryptWithKey, isLockEnvelope, unlockEnvelope,
    classifyFile, attachmentSupport, normalizeAttachment, normalizeMessage, normalizeConversation,
    buildRequest, buildModelsRequest, parseModelList,
    createStreamParser, deltaFromObject, redactSecrets, friendlyError,
    escapeHtml, renderMarkdown, exportState, parseImport, conversationToMarkdown };
});
