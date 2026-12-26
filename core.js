/* ChatForge core logic. Copyright (c) A.R.J. All rights reserved.
   Lite AI chat only: bring your own API key. No coding/agent features. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ChatForgeCore = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const VERSION = 1;
  /* One consistent size ceiling chain (MiniMax round 1, H2/H5/H6):
     a photo/PDF file of at most imageBytes/pdfBytes base64-encodes to at
     most storedAttachmentChars, which normalizeAttachment always keeps;
     the whole persisted state stays under persistedStateChars so it fits
     WebView localStorage instead of blowing the quota mid-save; backups
     share one maxBackupChars cap for export and import alike. */
  const MAX_BACKUP_CHARS = 30_000_000;
  const LIMITS = Object.freeze({
    conversations: 300, folders: 100, folderName: 60, messagesPerChat: 1000, messageChars: 100000,
    title: 90, systemPrompt: 8000, model: 160, baseUrl: 300, apiKey: 512,
    attachmentsPerMessage: 5, imageBytes: 1_800_000, documentBytes: 2_000_000,
    pdfBytes: 1_800_000, storedAttachmentChars: 2_450_000,
    documentTextChars: 120000, reasoningChars: 50000, contextChars: 3_200_000,
    requestChars: 16_000_000, persistedStateChars: 4_000_000, streamBufferChars: 4_000_000,
    maxBackupChars: MAX_BACKUP_CHARS, importBytes: MAX_BACKUP_CHARS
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
  const SUPPORT_CONFIG = Object.freeze({ checkoutUrl: "", sponsorUrl: "https://arj-donate.pages.dev",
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
  /* Literal private/loopback hosts only. ".local" names and link-local
     addresses are NOT allowed for plain HTTP: mDNS/link-local answers can
     be spoofed on a shared network, so use the computer's LAN IP instead.
     The Android shell applies exactly the same rule (no DNS lookup). */
  function isPrivateHost(host) {
    const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h === "::1" || h === "::") return true;
    if (h.includes(":")) {
      if (/^f[cd][0-9a-f]{2}:/.test(h)) return true; /* IPv6 unique-local fc00::/7 */
      const mapped = h.match(/^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
      if (mapped) return isPrivateHost(mapped[1]);
      const mappedHex = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (mappedHex) {
        const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
        return isPrivateHost([hi >> 8, hi & 255, lo >> 8, lo & 255].join("."));
      }
      return false; /* includes fe80::/10 link-local: not allowed */
    }
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    const octets = m.slice(1).map(Number);
    if (octets.some((o) => o > 255)) return false;
    const [a, b] = octets;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) /* CGNAT/Tailscale */ ||
      h === "0.0.0.0";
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
  function normalizeAttachment(raw, report) {
    if (!raw || typeof raw !== "object") return null;
    const kind = ["image", "pdf", "document"].includes(raw.kind) ? raw.kind : null;
    if (!kind) return null;
    const rawDataUrl = typeof raw.dataUrl === "string" ? raw.dataUrl : "";
    /* Over the stored ceiling (e.g. saved by an older version with a
       higher advertised limit): keep the attachment record and flag it
       dropped instead of silently deleting it. Within the advertised
       limit the data is always kept. */
    const oversize = rawDataUrl.length > LIMITS.storedAttachmentChars;
    const match = !oversize ? rawDataUrl.match(DATA_URL) : null;
    const dataMime = match ? match[1] : "";
    const dataUrl = match && ((kind === "pdf" && dataMime === "application/pdf") ||
      (kind === "image" && dataMime.startsWith("image/"))) ? rawDataUrl : "";
    const rawText = kind === "document" && typeof raw.text === "string" ? raw.text : "";
    const text = str(rawText, LIMITS.documentTextChars);
    const truncated = raw.truncated === true || rawText.length > LIMITS.documentTextChars;
    if (kind === "document" && !text) return null;
    if ((kind === "image" || kind === "pdf") && !dataUrl && !oversize && raw.dropped !== true) return null;
    const dropped = (kind !== "document" && !dataUrl) || raw.dropped === true;
    if (dropped && report) report.attachmentsDropped = (report.attachmentsDropped || 0) + 1;
    const docMime = ["text/plain", "text/markdown", "text/csv", "application/json"].includes(raw.mime)
      ? raw.mime : "text/plain";
    const fallbackMime = kind === "pdf" ? "application/pdf" : "image/jpeg";
    return { id: safeId(raw.id, "att"), kind,
      name: str(raw.name, 160) || "Attachment",
      mime: kind === "document" ? docMime : (dataMime || (["image/png", "image/jpeg", "image/webp", "image/gif", "application/pdf"].includes(raw.mime) ? raw.mime : fallbackMime)),
      size: Math.round(num(raw.size, 0, 100_000_000, 0)), dataUrl, text,
      truncated, dropped };
  }
  function normalizeMessage(raw, report) {
    if (!raw || typeof raw !== "object") return null;
    const role = raw.role === "assistant" ? "assistant" : raw.role === "user" ? "user" : null;
    if (!role) return null;
    const rawAtts = Array.isArray(raw.attachments) ? raw.attachments : [];
    if (report && rawAtts.length > LIMITS.attachmentsPerMessage)
      report.attachmentsDropped = (report.attachmentsDropped || 0) +
        (rawAtts.length - LIMITS.attachmentsPerMessage);
    const atts = rawAtts.slice(0, LIMITS.attachmentsPerMessage)
      .map((a) => normalizeAttachment(a, report)).filter(Boolean);
    const rawContent = typeof raw.content === "string" ? raw.content : "";
    const content = str(rawContent, LIMITS.messageChars);
    if (!content && !atts.length && !raw.error && role !== "assistant") return null;
    return { id: safeId(raw.id, "msg"), role, content, attachments: atts,
      ts: num(raw.ts, 0, 4102444800000, Date.now()),
      error: str(raw.error, 600), model: str(raw.model, LIMITS.model),
      reasoning: str(raw.reasoning, LIMITS.reasoningChars),
      reasoningTruncated: raw.reasoningTruncated === true ||
        (typeof raw.reasoning === "string" && raw.reasoning.length > LIMITS.reasoningChars),
      truncated: raw.truncated === true || rawContent.length > LIMITS.messageChars };
  }
  function normalizeConversation(raw, report) {
    if (!raw || typeof raw !== "object") return null;
    /* Dedupe and sort oldest-to-newest BEFORE applying the cap, so the
       cap always keeps the newest messages; count what was dropped. */
    const byId = new Map();
    for (const rawMsg of Array.isArray(raw.messages) ? raw.messages : []) {
      const m = normalizeMessage(rawMsg, report);
      if (!m || !(m.content || m.attachments.length || m.error)) continue;
      if (!byId.has(m.id)) byId.set(m.id, m);
    }
    const sorted = [...byId.values()].sort((a, b) => a.ts - b.ts);
    const messages = sorted.slice(-LIMITS.messagesPerChat);
    if (report && sorted.length > messages.length)
      report.messagesDropped = (report.messagesDropped || 0) + (sorted.length - messages.length);
    const now = Date.now();
    return { id: safeId(raw.id, "chat"),
      title: str(raw.title, LIMITS.title).trim() || "New chat",
      createdAt: num(raw.createdAt, 0, 4102444800000, now),
      updatedAt: num(raw.updatedAt, 0, 4102444800000, now),
      pinned: raw.pinned === true, folderId: typeof raw.folderId === "string" && SAFE_ID.test(raw.folderId) ? raw.folderId : "", messages };
  }
  /* "all"/"unfiled" are filter ids in the UI; a real folder with one of
     those ids (or a prototype-polluting name) would break counts and
     filtering, so such folders get a fresh id on normalize. */
  const RESERVED_FOLDER_IDS = new Set(["all", "unfiled", "__proto__", "constructor", "prototype"]);
  function normalizeFolder(raw) {
    if (!raw || typeof raw !== "object") return null;
    const now = Date.now();
    const id = typeof raw.id === "string" && SAFE_ID.test(raw.id) && !RESERVED_FOLDER_IDS.has(raw.id)
      ? raw.id : uid("folder");
    return { id,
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
  /* Optional report object is filled with dropped counts
     ({conversationsDropped, foldersDropped, messagesDropped,
     attachmentsDropped}) so caps never truncate silently. Dedupe keeps
     the newest copy and sorting happens before slicing, so caps keep
     pinned + most recently updated chats, not arbitrary first entries. */
  function normalizeState(raw, report) {
    const r = raw && typeof raw === "object" ? raw : {};
    const folderById = new Map();
    for (const rawFolder of Array.isArray(r.folders) ? r.folders : []) {
      const f = normalizeFolder(rawFolder);
      if (!f) continue;
      const prev = folderById.get(f.id);
      if (!prev || f.updatedAt > prev.updatedAt) folderById.set(f.id, f);
    }
    const sortedFolders = [...folderById.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const folders = sortedFolders.slice(0, LIMITS.folders);
    if (report && sortedFolders.length > folders.length)
      report.foldersDropped = (report.foldersDropped || 0) + (sortedFolders.length - folders.length);
    const folderSeen = new Set(folders.map((f) => f.id));
    const convById = new Map();
    for (const rawConv of Array.isArray(r.conversations) ? r.conversations : []) {
      const c = normalizeConversation(rawConv, report);
      if (!c) continue;
      const prev = convById.get(c.id);
      if (!prev || c.updatedAt > prev.updatedAt) convById.set(c.id, c);
    }
    const sortedConvs = [...convById.values()].sort((a, b) =>
      (b.pinned - a.pinned) || (b.updatedAt - a.updatedAt));
    const conversations = sortedConvs.slice(0, LIMITS.conversations);
    if (report && sortedConvs.length > conversations.length)
      report.conversationsDropped = (report.conversationsDropped || 0) +
        (sortedConvs.length - conversations.length);
    for (const c of conversations) if (c.folderId && !folderSeen.has(c.folderId)) c.folderId = "";
    const activeId = conversations.some((c) => c.id === r.activeId) ? r.activeId
      : (conversations[0] ? conversations[0].id : "");
    return { version: VERSION, settings: normalizeSettings(r.settings), folders, conversations, activeId };
  }
  /* Strip oldest attachment copies (flagged dropped, never silent) until
     the serialized state fits the persisted ceiling. Returns how many
     were stripped. Used before saving and on import, so localStorage
     quota is never blown by surprise. */
  function fitStateToPersistedCeiling(state, ceiling, strippedIds) {
    const cap = ceiling || LIMITS.persistedStateChars;
    if (JSON.stringify(state).length <= cap) return 0;
    const holders = [];
    for (const c of state.conversations || [])
      for (const m of c.messages || [])
        for (const a of m.attachments || []) if (a.dataUrl) holders.push({ ts: m.ts, a });
    holders.sort((x, y) => x.ts - y.ts);
    let size = JSON.stringify(state).length, stripped = 0;
    for (const h of holders) {
      if (size <= cap) break;
      size -= h.a.dataUrl.length;
      h.a.dataUrl = ""; h.a.dropped = true; stripped++;
      if (strippedIds) strippedIds.push(h.a.id);
    }
    return stripped;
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
      const cost = m.content.length + (m.attachments || []).reduce((s, a) =>
        s + (a.text ? a.text.length : 0) + (a.dataUrl ? a.dataUrl.length : 0) + 200, 0);
      if (kept.length && total + cost > cap) break;
      total += cost; kept.unshift(m);
    }
    return { messages: kept, trimmed: kept.length < messages.length };
  }

  /* ---------- Provider request building ---------- */
  const b64 = (dataUrl) => { const i = String(dataUrl || "").indexOf(","); return i >= 0 ? dataUrl.slice(i + 1) : ""; };
  function docText(att) {
    return "\n\n[Attached document: " + att.name + "]\n" + att.text +
      (att.truncated ? "\n[Document truncated: only the first part is included]" : "") +
      "\n[End of document]";
  }
  /* Attachments whose stored copy was dropped (oversize/storage) are
     shown in the UI as unavailable and never sent as empty payloads. */
  const liveAtts = (m) => (m.attachments || []).filter((a) => !a.dropped && (a.dataUrl || a.text));
  function openAiMessages(system, messages) {
    const out = [];
    if (system) out.push({ role: "system", content: system });
    for (const m of messages) {
      const atts = liveAtts(m);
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
      for (const a of liveAtts(m)) {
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
      for (const a of liveAtts(m)) {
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
      for (const a of liveAtts(m)) {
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
    for (const m of messages) for (const a of liveAtts(m)) {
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
    const serialized = JSON.stringify(body);
    if (serialized.length > LIMITS.requestChars)
      return { ok: false, error: "This request is too large to send (attachments included). Remove some attachments or start a new chat." };
    return { ok: true, url, headers, body: serialized, format: provider.format, model: cfg.model };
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
      /* Error events are terminal: always pair with done so callers
         never wait for a completion that will not come. */
      return { text: "", done: true, error: typeof e === "string" ? e : str(e.message, 500) || "The provider returned an error." };
    }
    if (format === "openai") {
      const c = Array.isArray(obj.choices) ? obj.choices[0] : null;
      const d = c && (c.delta || c.message);
      let text = "";
      if (d && typeof d.content === "string") text = d.content;
      else if (d && Array.isArray(d.content)) text = d.content.map((p) => (p && p.text) || "").join("");
      const reasoning = d && typeof (d.reasoning_content || d.reasoning) === "string"
        ? (d.reasoning_content || d.reasoning) : "";
      return { text, reasoning, done: !!(c && c.finish_reason) };
    }
    if (format === "anthropic") {
      if (obj.type === "content_block_delta" && obj.delta && obj.delta.type === "text_delta")
        return { text: String(obj.delta.text || "") };
      if (obj.type === "content_block_delta" && obj.delta && obj.delta.type === "thinking_delta")
        return { text: "", reasoning: String(obj.delta.thinking || "") };
      if (obj.type === "message_stop") return { text: "", done: true };
      if (obj.type === "error") return { text: "", done: true, error: str(obj.error && obj.error.message, 500) || "The provider returned an error." };
      if (Array.isArray(obj.content)) { /* non-streaming message object */
        const text = obj.content.filter((b) => b && b.type === "text").map((b) => b.text || "").join("");
        const reasoning = obj.content.filter((b) => b && b.type === "thinking").map((b) => b.thinking || "").join("");
        return { text, reasoning, done: true };
      }
      return { text: "" };
    }
    if (format === "gemini") {
      const c = Array.isArray(obj.candidates) ? obj.candidates[0] : null;
      const parts = c && c.content && Array.isArray(c.content.parts) ? c.content.parts : [];
      const text = parts.filter((p) => p && !p.thought).map((p) => p.text || "").join("");
      const reasoning = parts.filter((p) => p && p.thought).map((p) => p.text || "").join("");
      const blocked = obj.promptFeedback && obj.promptFeedback.blockReason;
      if (blocked && !text) return { text: "", done: true, error: "The provider blocked this request (" + blocked + ")." };
      return { text, reasoning, done: !!(c && c.finishReason) };
    }
    if (format === "ollama") {
      const text = obj.message && typeof obj.message.content === "string" ? obj.message.content : "";
      const reasoning = obj.message && typeof obj.message.thinking === "string" ? obj.message.thinking : "";
      return { text, reasoning, done: obj.done === true };
    }
    return { text: "" };
  }
  /* Append streamed text under a hard cap; excess is reported via
     truncated instead of growing memory/storage without bound. */
  function capStreamText(current, addition, cap) {
    const cur = String(current || ""), add = String(addition || "");
    if (cur.length >= cap) return { text: cur.slice(0, cap), truncated: add.length > 0 };
    if (cur.length + add.length <= cap) return { text: cur + add, truncated: false };
    return { text: cur + add.slice(0, cap - cur.length), truncated: true };
  }
  function createStreamParser(format) {
    let buffer = "", plainBody = "", sawSse = false, overflowed = false;
    const events = [];
    function handleLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (format === "ollama") {
        try { events.push(deltaFromObject(format, JSON.parse(trimmed))); }
        catch {
          if (plainBody.length + line.length > LIMITS.streamBufferChars) overflowed = true;
          else plainBody += line + "\n";
        }
        return;
      }
      if (!trimmed.startsWith("data:")) {
        /* Some compatible servers ignore stream:true and return one
           plain JSON body; keep it for end() instead of dropping it. */
        if (!/^(event|id|retry):/.test(trimmed) && !trimmed.startsWith(":")) {
          if (plainBody.length + line.length > LIMITS.streamBufferChars) overflowed = true;
          else plainBody += line + "\n";
        }
        return;
      }
      sawSse = true;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") { events.push({ text: "", done: true }); return; }
      try { events.push(deltaFromObject(format, JSON.parse(data))); }
      catch { /* ignore keep-alive / malformed chunk */ }
    }
    return {
      push(chunk) {
        if (overflowed) return events.splice(0);
        buffer += String(chunk || "");
        if (buffer.length > LIMITS.streamBufferChars && buffer.indexOf("\n") < 0) {
          /* One endless line must not grow memory without bound. */
          overflowed = true; buffer = "";
          events.push({ text: "", done: true,
            error: "The provider reply was too large and was stopped." });
          return events.splice(0);
        }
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
        if (!sawSse && plainBody.trim()) {
          try {
            const ev = deltaFromObject(format, JSON.parse(plainBody));
            events.push({ ...ev, done: true });
          } catch {
            if (overflowed) events.push({ text: "", done: true,
              error: "The provider reply was too large and was stopped." });
            /* else not JSON: caller reports the empty reply */
          }
        } else if (overflowed && !events.some((e) => e.error)) {
          events.push({ text: "", done: true,
            error: "The provider reply was too large and was stopped." });
        }
        plainBody = "";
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
      /* New locks need 6-8 digits. Existing shorter PINs still unlock
         (unlockEnvelope never re-validates format); they are only
         refused when creating or changing a lock. */
      if (!/^\d{6,8}$/.test(value)) return { ok: false, error: "Use a PIN of 6 to 8 digits." };
      if (/^(\d)\1+$/.test(value) || ["123456", "654321", "12345678", "87654321"].includes(value))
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
  /* Decrypt an envelope with a key already in memory. Works when the
     other tab re-encrypted under the same lock (same salt/secret);
     a changed lock derives a different key and this fails, which the
     caller treats as a conflict instead of overwriting. */
  async function decryptWithKey(key, envelope) {
    const plain = await subtle().subtle.decrypt(
      { name: "AES-GCM", iv: b64decode(envelope.iv) }, key,
      b64decode(envelope.data));
    return new TextDecoder().decode(plain);
  }
  function isLockEnvelope(raw) {
    if (!(raw && typeof raw === "object" && raw.app === "ChatForge" &&
      raw.lockVersion === 1 && typeof raw.salt === "string" &&
      typeof raw.iv === "string" && typeof raw.data === "string" &&
      ["pin", "password"].includes(raw.kind) &&
      Number.isFinite(raw.iterations) && raw.iterations >= 100000 &&
      raw.iterations <= 1000000)) return false;
    try {
      /* Damaged base64/lengths must read as damaged lock data, never
         as a plain state that the next save overwrites. */
      return b64decode(raw.salt).length === 16 &&
        b64decode(raw.iv).length === 12 && b64decode(raw.data).length >= 17;
    } catch (e) { return false; }
  }
  /* Anything that claims to be lock data but fails validation above. */
  function looksLikeLockEnvelope(raw) {
    return !!(raw && typeof raw === "object" && !Array.isArray(raw) &&
      raw.app === "ChatForge" &&
      (raw.lockVersion !== undefined || raw.salt !== undefined ||
       raw.iv !== undefined || raw.data !== undefined || raw.kind !== undefined));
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
    if (typeof text !== "string" || text.length > MAX_BACKUP_CHARS)
      return { ok: false, error: "That backup file is too large." };
    let json;
    try { json = JSON.parse(text); } catch { return { ok: false, error: "That file is not a valid ChatForge backup." }; }
    if (!json || json.app !== "ChatForge" || !Array.isArray(json.conversations))
      return { ok: false, error: "That file is not a ChatForge backup." };
    const report = {};
    const state = normalizeState(json, report);
    /* A backup must never redirect the keys kept on this phone: imported
       provider addresses are discarded, not just imported keys. The app
       additionally keeps this phone's whole settings on import and takes
       only folders + conversations from the backup. */
    for (const id of PROVIDER_IDS) {
      state.settings.providers[id].apiKey = "";
      state.settings.providers[id].baseUrl = PROVIDERS[id].defaultBaseUrl;
    }
    const strippedAttachments = fitStateToPersistedCeiling(state);
    return { ok: true, state,
      summary: { conversations: state.conversations.length,
        folders: state.folders.length,
        messages: state.conversations.reduce((n, c) => n + c.messages.length, 0),
        conversationsDropped: report.conversationsDropped || 0,
        foldersDropped: report.foldersDropped || 0,
        messagesDropped: report.messagesDropped || 0,
        attachmentsDropped: (report.attachmentsDropped || 0) + strippedAttachments } };
  }
  function conversationToMarkdown(conv) {
    const lines = ["# " + conv.title, "", "Exported from ChatForge by A.R.J · " + formatDate(conv.updatedAt), ""];
    for (const m of conv.messages) {
      lines.push("## " + (m.role === "user" ? "You" : "Assistant") + " · " + formatDate(m.ts) + " " + formatTime(m.ts), "");
      if (m.content) lines.push(m.content, "");
      if (m.truncated) lines.push("_(Message truncated)_", "");
      for (const a of m.attachments || [])
        lines.push("- Attachment: " + a.name +
          (a.dropped ? " (stored copy unavailable)" : "") +
          (a.truncated ? " (truncated)" : ""), "");
    }
    return lines.join("\n");
  }


  /* Save a text file through the real platform path and report what
     actually happened. Android WebView has no blob-download handling, so
     a[download] there silently saves nothing: never use it when a native
     shell is present without a save bridge, and never toast success
     before the native save/share/download really completed.
     Result: {ok, cancelled, busy, unconfirmed, reason}. */
  let nativeSavePending = null;
  let capacitorSaveBusy = false;
  let capacitorExportSeq = 0;
  function saveTextFile(env, name, mime, text) {
    env = env || {};
    const win = env.window || {};
    if (typeof text !== "string") return Promise.resolve({ ok: false, reason: "failed" });
    let bridge = null, bridgeKind = null;
    if (win.ArjoNativeSave && typeof win.ArjoNativeSave.saveText === "function") { bridge = win.ArjoNativeSave; bridgeKind = "saveText"; }
    else if (win.ChatForgeNative && typeof win.ChatForgeNative.saveText === "function") { bridge = win.ChatForgeNative; bridgeKind = "saveText"; }

    if (bridge) {
      if (nativeSavePending || capacitorSaveBusy) return Promise.resolve({ ok: false, busy: true, reason: "busy" });
      if (text.length > MAX_BACKUP_CHARS) return Promise.resolve({ ok: false, reason: "too-large" });
      return new Promise((resolve) => {
        const schedule = env.setTimeout || setTimeout;
        const unschedule = env.clearTimeout || (typeof clearTimeout !== "undefined" ? clearTimeout : null);
        let timer = null;
        /* Identity-checked settle: a late callback from an earlier save
           must never settle a later save as saved. */
        const settle = (result) => {
          if (nativeSavePending !== settle) return;
          nativeSavePending = null;
          if (timer !== null && unschedule) { try { unschedule(timer); } catch (e) {} }
          resolve(result);
        };
        nativeSavePending = settle;
        /* Never stay busy forever if the native callback is lost
           (activity recreation, picker death): fail honestly. */
        timer = schedule(() => settle({ ok: false, reason: "timeout" }),
          env.saveTimeoutMs || 600000);
        /* Outcome is explicit: "ok" | "cancelled" | "failed" |
           "too-large". Legacy booleans still map (true=ok, false=
           cancelled) for older shells. */
        win.__chatforgeSaved = (outcome) => {
          if (outcome === true || outcome === "ok") settle({ ok: true, reason: "native" });
          else if (outcome === "too-large") settle({ ok: false, reason: "too-large" });
          else if (outcome === "failed") settle({ ok: false, reason: "failed" });
          else settle({ ok: false, cancelled: true, reason: "cancelled" });
        };
        const fromValue = (v) => {
          if (v && (v.canceled || v.cancelled)) return { ok: false, cancelled: true, reason: "cancelled" };
          if (v && v.ok === false)
            return { ok: false, reason: ["too-large", "timeout"].includes(v.reason) ? v.reason : "failed" };
          return { ok: true, reason: "native" };
        };
        try {
          const r = bridgeKind === "exportBackup"
            ? bridge.exportBackup(name, text) : bridge.saveText(name, mime, text);
          if (r && typeof r.then === "function")
            r.then((v) => settle(fromValue(v)), () => settle({ ok: false, reason: "failed" }));
          else if (r === false) settle({ ok: false, reason: "failed" });
          else if (r && typeof r === "object" && ((r.canceled || r.cancelled) || r.ok === false || r.ok === true))
            settle(fromValue(r));
          /* Otherwise callback-driven: wait, never guess the outcome. */
        } catch (e) { settle({ ok: false, reason: "failed" }); }
      });
    }
    const plugins = win.Capacitor && win.Capacitor.Plugins;
    if (plugins && plugins.Filesystem && plugins.Share) {
      if (capacitorSaveBusy || nativeSavePending) return Promise.resolve({ ok: false, busy: true, reason: "busy" });
      capacitorSaveBusy = true;
      const fs = plugins.Filesystem, share = plugins.Share;
      let uri = null, written = false;
      const unique = Date.now().toString(36) + "-" + (++capacitorExportSeq).toString(36) +
        "-" + Math.random().toString(36).slice(2, 8);
      const cacheName = /\.[^.]+$/.test(name)
        ? name.replace(/\.[^.]+$/, "-" + unique + "$&") : name + "-" + unique;
      const cleanupNow = () => (!written || !fs.deleteFile)
        ? Promise.resolve()
        : Promise.resolve(fs.deleteFile({ path: cacheName, directory: "CACHE" })).catch(() => {});
      /* Recipient may read the URI lazily and Android can report cancel
         after a target was picked: keep the CACHE copy for a grace
         period after success/cancel, delete at once only on failure. */
      const cleanupLater = () => { (env.setTimeout || setTimeout)(() => cleanupNow(), 60000); };
      const finish = (result) => { capacitorSaveBusy = false; return result; };
      return Promise.resolve()
        .then(() => fs.writeFile({ path: cacheName, data: text, directory: "CACHE", encoding: "utf8" }))
        .then((w) => {
          written = true; uri = w && w.uri;
          if (!uri) throw new Error("no uri");
          return share.share({ title: name, dialogTitle: "Save " + name, files: [uri] });
        })
        .then(() => { cleanupLater(); return finish({ ok: true, reason: "share" }); })
        .catch((e) => {
          const cancelled = /cancel|abort/i.test(String((e && (e.message || e.code)) || e || ""));
          if (cancelled) { cleanupLater(); return finish({ ok: false, cancelled: true, unconfirmed: true, reason: "cancelled" }); }
          return cleanupNow().then(() => finish({ ok: false, reason: "failed" }));
        });
    }
    if (win.ChatForgeNative || win.ArjNative || win.ArjoNativeSave || win.Capacitor) {
      /* Native shell without a working save path: a blob download would
         save nothing, so fail honestly instead of faking success. */
      return Promise.resolve({ ok: false, reason: "no-native-save" });
    }
    try {
      const blob = new env.Blob([text], { type: mime + ";charset=utf-8" });
      const url = env.URL.createObjectURL(blob);
      const a = env.document.createElement("a");
      a.href = url; a.download = name;
      env.document.body.appendChild(a); a.click(); a.remove();
      (env.setTimeout || setTimeout)(() => env.URL.revokeObjectURL(url), 4000);
      return Promise.resolve({ ok: true, reason: "download" });
    } catch (e) { return Promise.resolve({ ok: false, reason: "failed" }); }
  }

  return { VERSION, LIMITS, MAX_BACKUP_CHARS, PROVIDERS, PROVIDER_IDS, SUPPORT_CONFIG, FEATURES,
    uid, normalizeDigits, formatDate, formatTime,
    isPrivateHost, validateBaseUrl, normalizeSettings, normalizeState, defaultState,
    newConversation, newFolder, normalizeFolder, fitStateToPersistedCeiling, folderCounts, titleFromMessage, sortConversations, searchConversations, trimContext,
    LOCK_ITERATIONS, validateLockSecret, createLockEnvelope, encryptWithKey, decryptWithKey, isLockEnvelope, looksLikeLockEnvelope, unlockEnvelope,
    classifyFile, attachmentSupport, normalizeAttachment, normalizeMessage, normalizeConversation,
    buildRequest, buildModelsRequest, parseModelList,
    createStreamParser, deltaFromObject, capStreamText, redactSecrets, friendlyError,
    escapeHtml, renderMarkdown, exportState, parseImport, conversationToMarkdown, saveTextFile };
});
