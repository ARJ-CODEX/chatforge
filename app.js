/* ChatForge app. Copyright (c) A.R.J. All rights reserved.
   Lite AI chat only, bring your own API key. */
(function () {
  "use strict";
  const Core = window.ChatForgeCore;
  const $ = (s) => document.querySelector(s);
  const els = {
    drawer: $("#drawer"), scrim: $("#scrim"), chatList: $("#chatList"),
    search: $("#searchInput"), messages: $("#messages"), title: $("#chatTitle"),
    modelBtn: $("#modelBtn"), composer: $("#composer"), input: $("#composerInput"),
    send: $("#sendBtn"), stop: $("#stopBtn"), attach: $("#attachBtn"),
    file: $("#fileInput"), pending: $("#pendingBar"), sheetRoot: $("#sheetRoot"),
    toast: $("#toast"), folderBar: $("#folderBar"), lockOverlay: $("#lockOverlay"),
    lockSecret: $("#lockSecret"), lockError: $("#lockError"), lockDots: $("#lockDots"),
    lockKeypad: $("#lockKeypad"), lockSubtitle: $("#lockSubtitle"),
    lockUnlockBtn: $("#lockUnlockBtn"), lockNowBtn: $("#lockNowBtn")
  };
  const STORE_KEY = "chatforge.v1";
  let state = Core.defaultState();
  let lockEnvelope = null, lockKey = null, locked = false;
  let selectedFolder = "all", autoLockTimer = 0, saveQueue = Promise.resolve();
  let pendingAttachments = [], pendingForConvId = null;
  let streaming = null; // {controller, nativeId, convId, msgId}
  let toastTimer = 0, saveTimer = 0, panelOpen = false, sheetTimer = 0, drawerTimer = 0;
  let corruptRecovered = false, lastPersisted = null, loadReport = null;
  /* Damaged lock data / another tab's conflicting lock: never overwrite
     stored data until the user explicitly deletes it or reloads. */
  let storageBlocked = false, storageConflict = false, conflictWarned = false;
  const seenMsgIds = new Set(), seenChatIds = new Set();

  function dropReportText(report) {
    if (!report) return "";
    const parts = [];
    if (report.conversationsDropped) parts.push(report.conversationsDropped + " oldest chats over the limit");
    if (report.foldersDropped) parts.push(report.foldersDropped + " folders over the limit");
    if (report.messagesDropped) parts.push(report.messagesDropped + " oldest messages over the per-chat limit");
    if (report.attachmentsDropped) parts.push(report.attachmentsDropped + " attachment copies that do not fit");
    return parts.length ? "Some saved data was not loaded: " + parts.join(", ") + "." : "";
  }
  function preserveCorrupt(raw) {
    try {
      if (raw && !localStorage.getItem(STORE_KEY + ".corrupt"))
        localStorage.setItem(STORE_KEY + ".corrupt", raw);
    } catch (err) { /* storage unavailable */ }
  }
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      lastPersisted = raw;
      if (!raw) return { state: Core.defaultState(), envelope: null };
      const parsed = JSON.parse(raw);
      if (Core.isLockEnvelope(parsed)) return { state: null, envelope: parsed };
      if (Core.looksLikeLockEnvelope(parsed) || !parsed ||
          typeof parsed !== "object" || Array.isArray(parsed)) {
        /* Damaged lock-shaped (or non-state) data: keep a copy and
           refuse to overwrite it with a fresh empty state. The user
           can still export nothing here, but Delete all in Settings
           is the explicit way to start over. */
        preserveCorrupt(raw);
        storageBlocked = true;
        return { state: Core.defaultState(), envelope: null, damagedLock: true };
      }
      const report = {};
      const loaded = Core.normalizeState(parsed, report);
      loadReport = report;
      return { state: loaded, envelope: null };
    } catch (e) {
      /* Preserve unreadable data under a side key (first copy wins)
         instead of silently overwriting it on the next save. */
      try { preserveCorrupt(localStorage.getItem(STORE_KEY)); } catch (err) {}
      corruptRecovered = true;
    }
    return { state: Core.defaultState(), envelope: null };
  }
  const isQuotaError = (e) => !!e && (e.name === "QuotaExceededError" ||
    e.code === 22 || e.code === 1014);
  function commitStripped(ids) {
    if (!ids || !ids.length) return;
    const set = new Set(ids);
    for (const c of state.conversations)
      for (const m of c.messages)
        for (const a of m.attachments)
          if (set.has(a.id) && a.dataUrl) { a.dataUrl = ""; a.dropped = true; }
  }
  async function persist() {
    if (storageBlocked || storageConflict) {
      if (!conflictWarned) {
        conflictWarned = true;
        toast(storageBlocked
          ? "Saved lock data is damaged and was preserved, so nothing was overwritten. Delete all data in Settings to start over."
          : "Chats changed in another tab, so this tab will not overwrite them. Reload ChatForge to see the latest.");
      }
      return false;
    }
    if (lockEnvelope && !lockKey) return false;
    /* Work on a clone: quota stripping must not mutate live state
       until a write actually succeeds (M4). Encrypted envelopes
       base64-expand, so their ceiling is 0.72 of the plain one. */
    const candidate = JSON.parse(JSON.stringify(state));
    const ceiling = lockEnvelope
      ? Math.floor(Core.LIMITS.persistedStateChars * 0.72)
      : Core.LIMITS.persistedStateChars;
    const strippedIds = [];
    let stripped = Core.fitStateToPersistedCeiling(candidate, ceiling, strippedIds);
    const writeCandidate = async () => {
      if (!lockEnvelope) {
        const text = JSON.stringify(candidate);
        localStorage.setItem(STORE_KEY, text);
        lastPersisted = text;
        return;
      }
      const enc = await Core.encryptWithKey(lockKey, JSON.stringify(candidate));
      const nextEnvelope = { ...lockEnvelope, iv: enc.iv, data: enc.data };
      const text = JSON.stringify(nextEnvelope);
      localStorage.setItem(STORE_KEY, text);
      /* Assign in memory only after the write succeeded: a quota
         throw must not leave a half-locked in-memory envelope. */
      lockEnvelope = nextEnvelope;
      lastPersisted = text;
    };
    const reportStripped = () => {
      if (stripped) toast("Storage limit reached, so " + stripped +
        " oldest attachment cop" + (stripped === 1 ? "y was" : "ies were") +
        " removed. Export a backup to keep chats.");
    };
    try {
      await writeCandidate();
      commitStripped(strippedIds);
      reportStripped();
      return true;
    } catch (e) { /* quota recovery below, still on the clone */ }
    const holders = [];
    for (const c of candidate.conversations)
      for (const m of c.messages)
        for (const a of m.attachments) if (a.dataUrl) holders.push({ ts: m.ts, a });
    holders.sort((x, y) => x.ts - y.ts);
    while (holders.length) {
      const batch = Math.max(1, Math.ceil(holders.length / 2));
      for (let i = 0; i < batch && holders.length; i++) {
        const a = holders.shift().a;
        a.dataUrl = ""; a.dropped = true; stripped++; strippedIds.push(a.id);
      }
      try {
        await writeCandidate();
        commitStripped(strippedIds);
        reportStripped();
        return true;
      } catch (e) { /* strip more */ }
    }
    /* Live state was never mutated; say so honestly. */
    toast("Could not save on this phone, so nothing was removed. Export a backup from Settings.");
    return false;
  }
  function save(immediate) {
    const run = () => {
      if (!lockEnvelope) return persist();
      saveQueue = saveQueue.then(persist, persist); return saveQueue;
    };
    if (immediate) { clearTimeout(saveTimer); return run(); }
    clearTimeout(saveTimer); saveTimer = setTimeout(run, 250);
    return saveQueue;
  }
  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 3600);
  }
  /* Pending attachments belong to one chat only: switching or starting
     a new chat clears them with a toast instead of silently sending
     them to a different conversation (M1). */
  function clearPending(notify) {
    const had = pendingAttachments.length;
    pendingAttachments = []; pendingForConvId = null;
    renderPending(); updateSend();
    if (had && notify)
      toast("Attached files were removed because you switched chats. Attach them again in this chat if you still want to send them.");
    return had;
  }
  const esc = Core.escapeHtml;
  function activeConv() {
    return state.conversations.find((c) => c.id === state.activeId) || null;
  }
  function ensureConv() {
    let conv = activeConv();
    if (!conv) {
      conv = Core.newConversation(Date.now(), selectedFolder !== "all" && selectedFolder !== "unfiled" ? selectedFolder : "");
      state.conversations.unshift(conv);
      state.activeId = conv.id;
    }
    return conv;
  }
  function providerLabel() {
    const s = state.settings, cfg = s.providers[s.provider];
    return Core.PROVIDERS[s.provider].label + " · " + cfg.model + "  ▾";
  }
  function hasKey() {
    const s = state.settings;
    return !Core.PROVIDERS[s.provider].needsKey || !!s.providers[s.provider].apiKey;
  }


  /* ---------------- App lock ---------------- */
  function updateLockDots() {
    if (!lockEnvelope || lockEnvelope.kind !== "pin") { els.lockDots.innerHTML = ""; return; }
    const n = els.lockSecret.value.length;
    els.lockDots.innerHTML = Array.from({ length: Math.max(4, n) }, (_, i) =>
      '<i class="' + (i < n ? "filled" : "") + '"></i>').join("");
  }
  function showLock() {
    if (!lockEnvelope) return;
    locked = true;
    const pin = lockEnvelope.kind === "pin";
    els.lockSubtitle.textContent = pin ? "Enter your PIN to unlock your chats."
      : "Enter your password to unlock your chats.";
    els.lockSecret.value = "";
    els.lockSecret.type = pin ? "password" : "password";
    els.lockSecret.inputMode = pin ? "numeric" : "text";
    els.lockSecret.placeholder = pin ? "PIN" : "Password";
    els.lockSecret.maxLength = pin ? 8 : 128;
    els.lockError.textContent = "";
    els.lockKeypad.innerHTML = pin ? ["1","2","3","4","5","6","7","8","9","","0","⌫"].map((k) =>
      k ? '<button type="button" data-key="' + k + '" aria-label="' + (k === "⌫" ? "Delete" : "Digit " + k) + '">' + k + "</button>" : "<span></span>").join("") : "";
    els.lockKeypad.hidden = !pin;
    els.lockOverlay.hidden = false;
    requestAnimationFrame(() => els.lockOverlay.classList.add("show"));
    updateLockDots();
    setTimeout(() => els.lockSecret.focus(), 120);
  }
  function hideLock() {
    locked = false;
    els.lockOverlay.classList.add("unlocked");
    setTimeout(() => {
      els.lockOverlay.hidden = true;
      els.lockOverlay.classList.remove("show", "unlocked");
      els.lockSecret.value = "";
    }, 420);
  }
  async function lockNow() {
    if (!lockEnvelope || locked) return;
    if (streaming) els.stop.click();
    await save(true);
    closeSheet(true); closeDrawer();
    state = Core.defaultState();
    pendingAttachments = []; pendingForConvId = null; renderPending();
    els.chatList.innerHTML = ""; els.folderBar.innerHTML = "";
    els.messages.innerHTML = ""; els.title.textContent = "ChatForge";
    els.modelBtn.textContent = ""; els.input.value = "";
    lockKey = null;
    showLock();
  }
  function scheduleAutoLock() {
    clearTimeout(autoLockTimer);
    if (!lockEnvelope || locked) return;
    const mins = [0, 1, 5, 15, -1].includes(lockEnvelope.autoLockMinutes)
      ? lockEnvelope.autoLockMinutes : 5;
    if (mins === -1) return;
    if (mins === 0) return; /* lock on hide, handled in visibilitychange */
    autoLockTimer = setTimeout(lockNow, mins * 60000);
  }
  for (const evName of ["pointerdown", "keydown", "touchstart"])
    document.addEventListener(evName, () => { if (!locked) scheduleAutoLock(); }, { passive: true });
  els.lockSecret.addEventListener("input", () => {
    if (lockEnvelope && lockEnvelope.kind === "pin")
      els.lockSecret.value = Core.normalizeDigits(els.lockSecret.value).replace(/\D/g, "").slice(0, 8);
    updateLockDots();
  });
  els.lockKeypad.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-key]");
    if (!btn) return;
    if (btn.dataset.key === "⌫") els.lockSecret.value = els.lockSecret.value.slice(0, -1);
    else if (els.lockSecret.value.length < 8) els.lockSecret.value += btn.dataset.key;
    updateLockDots();
    els.lockSecret.focus();
  });
  $("#lockForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!lockEnvelope || els.lockUnlockBtn.disabled) return;
    const until = Number(lockEnvelope.lockedUntil || 0);
    if (until > Date.now()) {
      els.lockError.textContent = "Too many tries. Wait " +
        Math.ceil((until - Date.now()) / 1000) + " seconds.";
      return;
    }
    els.lockUnlockBtn.disabled = true;
    els.lockUnlockBtn.textContent = "Unlocking…";
    try {
      const result = await Core.unlockEnvelope(lockEnvelope, els.lockSecret.value);
      lockKey = result.key;
      const report = {};
      state = Core.normalizeState(JSON.parse(result.plaintext), report);
      loadReport = report;
      lockEnvelope.failedAttempts = 0; lockEnvelope.lockedUntil = 0;
      if (!state.conversations.length) ensureConv();
      selectedFolder = "all";
      hideLock(); renderAll(); autosize(); updateSend(); scheduleAutoLock();
      const dropText = dropReportText(loadReport);
      if (dropText) toast(dropText);
      save(true);
    } catch (e) {
      const next = { ...lockEnvelope,
        failedAttempts: Number(lockEnvelope.failedAttempts || 0) + 1 };
      if (next.failedAttempts >= 5) {
        const delay = Math.min(300, 15 * Math.pow(2, next.failedAttempts - 5));
        next.lockedUntil = Date.now() + delay * 1000;
        els.lockError.textContent = "Too many tries. Wait " + delay + " seconds.";
      } else {
        els.lockError.textContent = e.message || "Incorrect secret. Try again.";
      }
      try {
        const text = JSON.stringify(next);
        localStorage.setItem(STORE_KEY, text);
        lockEnvelope = next; lastPersisted = text;
      } catch (err) { /* keep in-memory count even if storage is full */
        lockEnvelope = next;
      }
      els.lockOverlay.classList.remove("shake");
      void els.lockOverlay.offsetWidth;
      els.lockOverlay.classList.add("shake");
      els.lockSecret.select();
    } finally {
      els.lockUnlockBtn.disabled = false;
      els.lockUnlockBtn.textContent = "Unlock";
    }
  });
  $("#lockForgotBtn").addEventListener("click", () => {
    if (!window.confirm("Erase all locked ChatForge data on this phone? Chats and API keys cannot be recovered without the PIN or password."))
      return;
    try {
      localStorage.removeItem(STORE_KEY);
      localStorage.removeItem(STORE_KEY + ".corrupt");
      localStorage.removeItem(STORE_KEY + ".tmp");
    } catch (e) {}
    storageBlocked = false; storageConflict = false; conflictWarned = false;
    lockEnvelope = null; lockKey = null; state = Core.defaultState();
    pendingAttachments = []; pendingForConvId = null; renderPending();
    ensureConv(); hideLock(); renderAll();
    toast("Locked data erased.");
  });

  /* ---------------- Drawer / history ---------------- */
  function openDrawer() {
    clearTimeout(drawerTimer);
    els.drawer.classList.add("open");
    els.drawer.setAttribute("aria-hidden", "false");
    els.scrim.hidden = false;
    requestAnimationFrame(() => els.scrim.classList.add("show"));
    pushPanel();
  }
  function closeDrawer() {
    els.drawer.classList.remove("open");
    els.drawer.setAttribute("aria-hidden", "true");
    els.scrim.classList.remove("show");
    drawerTimer = setTimeout(() => { if (!els.drawer.classList.contains("open")) els.scrim.hidden = true; }, 280);
  }
  function pushPanel() {
    if (!panelOpen) { panelOpen = true; try { history.pushState({ panel: 1 }, ""); } catch (e) {} }
  }
  window.addEventListener("popstate", () => {
    panelOpen = false;
    closeSheet(true); closeDrawer();
  });

  function renderFolders() {
    const counts = Core.folderCounts(state);
    const chip = (id, label, count) =>
      '<button type="button" class="folder-chip' + (selectedFolder === id ? " active" : "") +
      '" data-folder="' + esc(id) + '" aria-pressed="' + (selectedFolder === id) + '">' +
      '<span>' + esc(label) + '</span><small>' + count + "</small></button>";
    els.folderBar.innerHTML =
      chip("all", "All chats", counts.all) + chip("unfiled", "Unfiled", counts.unfiled) +
      state.folders.map((f) => chip(f.id, "▸ " + f.name, counts[f.id] || 0)).join("") +
      '<button type="button" class="folder-chip add" data-folder-add="1" aria-label="Create folder">＋ Folder</button>' +
      (state.folders.length ? '<button type="button" class="folder-chip manage" data-folder-manage="1" aria-label="Manage folders">⋯</button>' : "");
  }
  els.folderBar.addEventListener("click", (ev) => {
    if (ev.target.closest("[data-folder-add]")) { folderNameSheet(null); return; }
    if (ev.target.closest("[data-folder-manage]")) { manageFolders(); return; }
    const chip = ev.target.closest("[data-folder]");
    if (!chip) return;
    selectedFolder = chip.dataset.folder;
    renderFolders(); renderChatList();
  });
  function folderNameSheet(folder) {
    openSheet(folder ? "Rename folder" : "New folder", `
      <div class="field"><label for="folderName">Folder name</label>
      <input id="folderName" type="text" lang="en" dir="ltr" maxlength="60"
        placeholder="Example: Work" value="${folder ? esc(folder.name) : ""}"></div>
      <div class="btn-row"><button class="primary-btn" data-x="save">${folder ? "Save folder" : "Create folder"}</button></div>`, (root) => {
      const input = root.querySelector("#folderName");
      input.focus(); input.select();
      root.querySelector("[data-x=save]").addEventListener("click", () => {
        const name = input.value.trim().slice(0, 60);
        if (!name) { toast("Enter a folder name."); return; }
        if (folder) { folder.name = name; folder.updatedAt = Date.now(); }
        else if (state.folders.length >= Core.LIMITS.folders) {
          toast("Folder limit reached (" + Core.LIMITS.folders + "). Delete a folder first."); return;
        } else {
          const created = Core.newFolder(name);
          state.folders.push(created); selectedFolder = created.id;
        }
        save(true); closeSheet(); renderFolders(); renderChatList();
        toast(folder ? "Folder renamed." : "Folder created.");
      });
    });
  }
  function manageFolders() {
    openSheet("Folders", '<div class="btn-row column">' +
      state.folders.map((f) =>
        '<button class="ghost-btn folder-manage-row" data-folder-id="' + esc(f.id) + '">' +
        esc(f.name) + " · " + (Core.folderCounts(state)[f.id] || 0) + " chats</button>").join("") +
      '</div><p class="muted">Tap a folder to rename or delete it. Deleting a folder keeps its chats in Unfiled.</p>', (root) => {
      root.addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-folder-id]");
        if (!btn) return;
        const folder = state.folders.find((f) => f.id === btn.dataset.folderId);
        if (!folder) return;
        openSheet(folder.name, `
          <div class="btn-row column">
            <button class="ghost-btn" data-x="rename">Rename folder</button>
            <button class="ghost-btn" data-x="newchat">New chat in this folder</button>
            <button class="ghost-btn danger" data-x="delete">Delete folder (keep chats)</button>
          </div>`, (inner) => {
          inner.addEventListener("click", (e2) => {
            const act = e2.target.closest("[data-x]")?.dataset.x;
            if (act === "rename") folderNameSheet(folder);
            if (act === "newchat") { selectedFolder = folder.id; closeSheet(); newChat(); }
            if (act === "delete") confirmSheet("Delete folder?",
              "“" + folder.name + "” will be deleted. Its chats stay in Unfiled.", "Delete folder", () => {
                state.folders = state.folders.filter((f) => f.id !== folder.id);
                for (const c of state.conversations) if (c.folderId === folder.id) c.folderId = "";
                if (selectedFolder === folder.id) selectedFolder = "all";
                save(true); renderFolders(); renderChatList(); toast("Folder deleted.");
              });
          });
        });
      });
    });
  }
  function moveChatSheet(conv) {
    const row = (id, label) =>
      '<button class="ghost-btn folder-manage-row" data-move="' + esc(id) + '">' +
      ((conv.folderId || "unfiled") === id ? "✓ " : "") + esc(label) + "</button>";
    openSheet("Move to folder", '<div class="btn-row column">' + row("unfiled", "Unfiled") +
      state.folders.map((f) => row(f.id, f.name)).join("") +
      '</div><div class="btn-row"><button class="ghost-btn" data-x="new">＋ New folder</button></div>', (root) => {
      root.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-x=new]")) { folderNameSheet(null); return; }
        const btn = ev.target.closest("[data-move]");
        if (!btn) return;
        conv.folderId = btn.dataset.move === "unfiled" ? "" : btn.dataset.move;
        conv.updatedAt = Date.now();
        save(true); closeSheet(); renderFolders(); renderChatList();
        toast("Chat moved.");
      });
    });
  }
  function renderChatList() {
    const list = Core.searchConversations(state.conversations, els.search.value, selectedFolder);
    if (!list.length) {
      els.chatList.innerHTML = '<p class="empty-note">' +
        (els.search.value ? "No chats match your search." : selectedFolder !== "all" ? "No chats in this folder yet." : "No chats yet. Start a new chat.") + "</p>";
      return;
    }
    els.chatList.innerHTML = list.map((c) => {
      const last = c.messages[c.messages.length - 1];
      const sub = last ? last.content.replace(/\s+/g, " ").slice(0, 70) : Core.formatDate(c.updatedAt);
      const enter = seenChatIds.has(c.id) ? "" : " enter"; seenChatIds.add(c.id);
      return '<div class="chat-row' + enter + (c.id === state.activeId ? " active" : "") + '" data-id="' + esc(c.id) + '">' +
        '<button type="button" class="grow chat-open" data-act="open" aria-label="Open chat ' + esc(c.title) + '">' +
        '<span class="t">' + (c.pinned ? '<span class="pin">◆ </span>' : "") + esc(c.title) + "</span>" +
        '<span class="s">' + esc(sub || "Empty chat") + "</span></button>" +
        '<span class="row-actions">' +
        '<button type="button" data-act="menu" aria-label="Chat options for ' + esc(c.title) + '">⋯</button>' +
        "</span></div>";
    }).join("");
  }
  els.chatList.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-act]");
    const row = ev.target.closest(".chat-row");
    if (!row) return;
    const conv = state.conversations.find((c) => c.id === row.dataset.id);
    if (!conv) return;
    if (btn && btn.dataset.act === "menu") { chatOptions(conv); return; }
    if (conv.id !== state.activeId && pendingAttachments.length &&
        pendingForConvId !== conv.id) clearPending(true);
    state.activeId = conv.id; save(); renderAll(); closeDrawer();
  });
  els.search.addEventListener("input", renderChatList);

  function chatOptions(conv) {
    openSheet(conv.title, `
      <div class="btn-row column">
        <button class="ghost-btn" data-x="pin">${conv.pinned ? "Unpin chat" : "Pin chat"}</button>
        <button class="ghost-btn" data-x="rename">Rename chat</button>
        <button class="ghost-btn" data-x="move">Move to folder</button>
        <button class="ghost-btn" data-x="export">Export chat (.md)</button>
        <button class="ghost-btn danger" data-x="delete">Delete chat</button>
      </div>`, (root) => {
      root.addEventListener("click", (ev) => {
        const act = ev.target.closest("[data-x]")?.dataset.x;
        if (!act) return;
        if (act === "pin") { conv.pinned = !conv.pinned; conv.updatedAt = Date.now(); save(true); closeSheet(); renderChatList(); }
        if (act === "rename") renameChat(conv);
        if (act === "move") moveChatSheet(conv);
        if (act === "export") { download(conv.title.replace(/[^\w -]+/g, "").trim() || "chat", ".md", Core.conversationToMarkdown(conv), "text/markdown"); closeSheet(); }
        if (act === "delete") {
          if (streaming) { toast("A reply is still streaming. Stop it first, then delete the chat."); return; }
          confirmSheet("Delete this chat?", "“" + conv.title + "” and its messages will be removed from this phone. This cannot be undone.", "Delete", () => {
          if (streaming) { toast("A reply is still streaming. Stop it first, then delete the chat."); return; }
          if (pendingForConvId === conv.id) clearPending(true);
          state.conversations = state.conversations.filter((c) => c.id !== conv.id);
          if (state.activeId === conv.id) state.activeId = state.conversations[0]?.id || "";
          save(true); renderAll(); toast("Chat deleted.");
          });
        }
      });
    });
  }
  function renameChat(conv) {
    openSheet("Rename chat", `
      <div class="field"><label for="renameInput">Chat title</label>
      <input id="renameInput" type="text" lang="en" dir="ltr" maxlength="90" value="${esc(conv.title)}"></div>
      <div class="btn-row"><button class="primary-btn" data-x="save">Save title</button></div>`, (root) => {
      const input = root.querySelector("#renameInput");
      input.focus(); input.select();
      root.querySelector("[data-x=save]").addEventListener("click", () => {
        conv.title = input.value.trim().slice(0, 90) || "New chat";
        save(true); closeSheet(); renderAll();
      });
    });
  }
  function confirmSheet(title, body, actionLabel, onConfirm) {
    openSheet(title, `<p>${esc(body)}</p>
      <div class="btn-row"><button class="ghost-btn" data-x="cancel">Cancel</button>
      <button class="primary-btn" data-x="ok">${esc(actionLabel)}</button></div>`, (root) => {
      root.querySelector("[data-x=cancel]").addEventListener("click", () => closeSheet());
      root.querySelector("[data-x=ok]").addEventListener("click", () => { closeSheet(); onConfirm(); });
    });
  }
  /* Export through the real platform save path (native SAF picker on
     Android, where a blob a[download] saves nothing); success is only
     reported after the save/share/download really completed. */
  function download(name, ext, text, mime, successMsg) {
    Core.saveTextFile({ window, document, URL, Blob, setTimeout },
      name + ext, mime, text).then((r) => {
      if (r.ok) {
        toast(successMsg || "File exported.");
      } else if (r.cancelled && r.unconfirmed)
        toast("Export was cancelled or could not be confirmed, so nothing was marked saved.");
      else if (r.cancelled) toast("Export cancelled. Nothing was saved.");
      else if (r.busy) toast("Finish the current save first.");
      else if (r.reason === "no-native-save")
        toast("Export is not available in this Android build, so nothing was saved. Update ChatForge and try again.");
      else if (r.reason === "too-large") toast("This export is too large to save (limit " + Math.round(Core.MAX_BACKUP_CHARS / 1000000) + " MB). Delete old chats or attachments first.");
      else if (r.reason === "timeout") toast("The save did not finish, so nothing was marked saved. Please try again.");
      else toast("Export failed, so nothing was saved. Please try again.");
    });
  }

  /* ---------------- Messages ---------------- */
  const SUGGESTIONS = [
    ["Explain simply", "Explain a topic in plain words", "Explain how rain forms, in simple words."],
    ["Summarize a document", "Attach a file and ask for the key points", "Summarize the attached document and list the key points."],
    ["Write a message", "Draft a polite email or note", "Write a polite email asking to move a meeting to next week."],
    ["Describe a photo", "Attach a photo and ask about it", "Describe this photo and tell me what stands out."]
  ];
  function renderMessages(keepScroll) {
    const conv = activeConv();
    const nearBottom = els.messages.scrollHeight - els.messages.scrollTop - els.messages.clientHeight < 160;
    els.title.textContent = conv && conv.messages.length ? conv.title : "ChatForge";
    els.modelBtn.textContent = providerLabel();
    if (!conv || !conv.messages.length) {
      els.messages.innerHTML = `<div class="empty">
        <img src="icon-192.png" alt="" width="92" height="92">
        <h2>Chat<em>Forge</em></h2>
        <p>A light chat app for your own AI provider. Add your API key, attach a photo or document if you like, and start talking.</p>
        ${hasKey() ? "" : `<div class="setup-card"><p><strong>First step:</strong> add your API key so ChatForge can reach your provider.</p>
          <button class="primary-btn" id="setupBtn" type="button">Add API key</button></div>`}
        <div class="suggest spaced">${SUGGESTIONS.map((s, i) =>
          `<button type="button" data-sug="${i}"><strong>${s[0]}</strong><span>${s[1]}</span></button>`).join("")}</div>
      </div>`;
      const setup = $("#setupBtn");
      if (setup) setup.addEventListener("click", openSettings);
      els.messages.querySelectorAll("[data-sug]").forEach((b) => b.addEventListener("click", () => {
        els.input.value = SUGGESTIONS[Number(b.dataset.sug)][2];
        autosize(); els.input.focus(); updateSend();
      }));
      return;
    }
    els.messages.innerHTML = conv.messages.map((m, i) => messageHtml(m, i === conv.messages.length - 1)).join("");
    if (!keepScroll || nearBottom) els.messages.scrollTop = els.messages.scrollHeight;
  }
  function attachmentHtml(a) {
    if (a.kind === "image" && a.dataUrl && !a.dropped)
      return `<span class="att-row"><img src="${esc(a.dataUrl)}" alt="Attached photo ${esc(a.name)}"></span>`;
    const icon = a.kind === "pdf" ? "PDF" : a.kind === "image" ? "Photo" : "Doc";
    const note = a.dropped ? " · stored copy unavailable" : a.truncated ? " · truncated" : "";
    return `<span class="doc-chip"><strong>${icon}</strong><span class="nm">${esc(a.name)}${note}</span></span>`;
  }
  function reasoningHtml(m) {
    if (!m.reasoning) return "";
    return `<details class="reasoning"><summary>Reasoning</summary>${Core.renderMarkdown(m.reasoning)}${m.reasoningTruncated ? "<p>Reasoning truncated at the size limit.</p>" : ""}</details>`;
  }
  function messageHtml(m, isLast) {
    const atts = (m.attachments || []).length
      ? `<div class="att-row">${m.attachments.map(attachmentHtml).join("")}</div>` : "";
    const isStreamingThis = streaming && streaming.msgId === m.id;
    let body;
    if (m.role === "assistant" && !m.content && isStreamingThis)
      body = '<span class="typing" aria-label="Replying"><i></i><i></i><i></i></span>';
    else if (m.role === "assistant")
      body = reasoningHtml(m) + Core.renderMarkdown(m.content) + (isStreamingThis ? '<span class="cursor-blink"></span>' : "");
    else body = Core.renderMarkdown(m.content);
    const meta = [`<span>${Core.formatTime(m.ts)}</span>`];
    if (m.truncated) meta.push(`<span>Truncated</span>`);
    if (m.model) meta.push(`<span>${esc(m.model)}</span>`);
    if (m.content) meta.push(`<button type="button" class="meta-btn" data-mact="copy" data-id="${esc(m.id)}">Copy</button>`);
    if (m.role === "assistant" && isLast && !streaming)
      meta.push(`<button type="button" class="meta-btn" data-mact="regen" data-id="${esc(m.id)}">Regenerate</button>`);
    const enter = seenMsgIds.has(m.id) ? "" : " enter"; seenMsgIds.add(m.id);
    return `<article class="msg ${m.role}${enter}${m.error ? " error" : ""}" data-id="${esc(m.id)}">
      <div class="bubble">${atts}${body}${m.error ? `<p>${esc(m.error)}</p>` : ""}</div>
      <div class="msg-meta">${meta.join("")}</div></article>`;
  }
  els.messages.addEventListener("click", async (ev) => {
    const btn = ev.target.closest("[data-mact]");
    if (!btn) return;
    const conv = activeConv(); if (!conv) return;
    const msg = conv.messages.find((m) => m.id === btn.dataset.id);
    if (!msg) return;
    if (btn.dataset.mact === "copy") {
      try { await navigator.clipboard.writeText(msg.content); toast("Copied."); }
      catch (e) { toast("Copy is not available here."); }
    }
    if (btn.dataset.mact === "regen") regenerate();
  });

  /* ---------------- Composer / attachments ---------------- */
  function autosize() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(170, els.input.scrollHeight) + "px";
  }
  function updateSend() {
    els.send.disabled = !!streaming || (!els.input.value.trim() && !pendingAttachments.length);
    els.send.hidden = !!streaming;
    els.stop.hidden = !streaming;
  }
  els.input.addEventListener("input", () => { autosize(); updateSend(); });
  els.input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault(); els.composer.requestSubmit();
    }
  });
  els.attach.addEventListener("click", () => els.file.click());
  els.file.addEventListener("change", async () => {
    const files = [...els.file.files];
    els.file.value = "";
    const attachFor = state.activeId || "";
    if (pendingAttachments.length && pendingForConvId !== null &&
        pendingForConvId !== attachFor) clearPending(true);
    for (const file of files) {
      if (pendingAttachments.length >= Core.LIMITS.attachmentsPerMessage) {
        toast("You can attach up to 5 files per message."); break;
      }
      try {
        const att = await readAttachment(file);
        const projected = JSON.stringify(state).length +
          pendingAttachments.reduce((n, a) => n + (a.dataUrl ? a.dataUrl.length : 0) + (a.text ? a.text.length : 0), 0) +
          (att.dataUrl ? att.dataUrl.length : 0) + (att.text ? att.text.length : 0);
        const ceiling = lockEnvelope ? Math.floor(Core.LIMITS.persistedStateChars * 0.72) : Core.LIMITS.persistedStateChars;
        if (projected > ceiling) {
          toast("Not enough storage left in ChatForge for that file. Export a backup and delete old chats or attachments first.");
          continue;
        }
        if ((state.activeId || "") !== attachFor) {
          toast("Attached files were removed because you switched chats. Attach them again in this chat if you still want to send them.");
          continue;
        }
        pendingForConvId = attachFor;
        pendingAttachments.push(att);
      } catch (e) { toast(e.message || "That file could not be attached."); }
    }
    renderPending(); updateSend();
  });
  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(new Error("That file could not be read."));
      r.readAsDataURL(file);
    });
  }
  async function readAttachment(file) {
    const kind = Core.classifyFile(file.name, file.type);
    if (kind === "unsupported")
      throw new Error("“" + file.name + "” is not supported. Attach a photo, PDF, or text document.");
    const cap = kind === "image" ? Core.LIMITS.imageBytes
      : kind === "pdf" ? Core.LIMITS.pdfBytes : Core.LIMITS.documentBytes;
    if (file.size > cap)
      throw new Error("“" + file.name + "” is too large (limit " + (cap / 1000000).toFixed(1) + " MB).");
    if (kind === "document") {
      const full = await file.text();
      if (!full.trim()) throw new Error("“" + file.name + "” appears to be empty.");
      const att = Core.normalizeAttachment({ id: Core.uid("att"), kind, name: file.name,
        mime: file.type || "text/plain", size: file.size, text: full });
      if (att.truncated)
        toast("“" + file.name + "” is long; only the first part will be sent.");
      return att;
    }
    if (kind === "pdf") {
      const dataUrl = await readAsDataUrl(file);
      if (dataUrl.length > Core.LIMITS.storedAttachmentChars)
        throw new Error("That PDF is too large to store and send from the phone (limit " +
          (Core.LIMITS.pdfBytes / 1000000).toFixed(1) + " MB). Try a smaller PDF.");
      return Core.normalizeAttachment({ id: Core.uid("att"), kind, name: file.name,
        mime: "application/pdf", size: file.size, dataUrl });
    }
    /* Photo: resize/compress on-device (max 1568 px, JPEG) to save data. */
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error("That photo could not be opened."));
        i.src = url;
      });
      const scale = Math.min(1, 1568 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      let dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      if (dataUrl.length > Core.LIMITS.storedAttachmentChars)
        dataUrl = canvas.toDataURL("image/jpeg", 0.6);
      if (dataUrl.length > Core.LIMITS.storedAttachmentChars)
        throw new Error("That photo is too large to store and send from the phone, even after resizing. Try a smaller photo.");
      return Core.normalizeAttachment({ id: Core.uid("att"), kind, name: file.name,
        mime: "image/jpeg", size: file.size, dataUrl });
    } finally { URL.revokeObjectURL(url); }
  }
  function renderPending() {
    els.pending.hidden = !pendingAttachments.length;
    els.pending.innerHTML = pendingAttachments.map((a, i) =>
      `<span class="pending-chip">${a.kind === "image" ? `<img src="${esc(a.dataUrl)}" alt="">` : "<strong>" + (a.kind === "pdf" ? "PDF" : "Doc") + "</strong>"}
       <span class="nm">${esc(a.name)}${a.truncated ? " · truncated" : ""}</span>
       <button type="button" data-rm="${i}" aria-label="Remove ${esc(a.name)}">✕</button></span>`).join("");
    els.pending.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => {
      pendingAttachments.splice(Number(b.dataset.rm), 1);
      if (!pendingAttachments.length) pendingForConvId = null;
      renderPending(); updateSend();
    }));
  }

  /* ---------------- Transport: native bridge first, fetch fallback -------- */
  const nativeCallbacks = new Map();
  window.__chatforgeNative = function (id, type, payloadB64) {
    const cb = nativeCallbacks.get(id);
    if (!cb) return;
    let text = "";
    try { text = decodeURIComponent(escape(atob(payloadB64 || ""))); } catch (e) { text = ""; }
    cb(type, text);
  };
  function nativeRequest(req, onChunk, onStatus, ctx) {
    return new Promise((resolve, reject) => {
      const id = Core.uid("req");
      let status = 0, settled = false;
      const done = (fn, val) => { if (!settled) { settled = true; nativeCallbacks.delete(id); fn(val); } };
      nativeCallbacks.set(id, (type, text) => {
        if (type === "status") { status = Number(text) || 0; if (onStatus) onStatus(status); }
        else if (type === "chunk") onChunk(text);
        else if (type === "done") done(resolve, { status });
        else if (type === "error") done(reject, new Error(text || "Network error."));
      });
      if (ctx) ctx.nativeId = id;
      try {
        window.ChatForgeNative.start(id, req.method || "POST", req.url,
          JSON.stringify(req.headers || {}), req.body || "");
      } catch (e) { done(reject, e); }
    });
  }
  /* One transport for chat and settings checks. ctx is per-request state
     ({controller, nativeId}); settings checks never touch the chat
     streaming state, so Stop always cancels the reply, not a model test. */
  async function transport(req, onChunk, onStatus, ctx) {
    if (window.ChatForgeNative && window.ChatForgeNative.start)
      return nativeRequest(req, onChunk, onStatus, ctx);
    const res = await fetch(req.url, { method: req.method || "POST", headers: req.headers,
      body: req.body || undefined, signal: ctx ? ctx.controller.signal : undefined });
    if (onStatus) onStatus(res.status);
    if (!res.body || !res.body.getReader) { onChunk(await res.text()); return { status: res.status }; }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk(decoder.decode(value, { stream: true }));
    }
    onChunk(decoder.decode());
    return { status: res.status };
  }
  const knownKeys = () => Core.PROVIDER_IDS.map((id) => state.settings.providers[id].apiKey).filter(Boolean);

  /* ---------------- Sending / streaming ---------------- */
  els.composer.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = els.input.value.trim();
    if ((!text && !pendingAttachments.length) || streaming) return;
    const conv = ensureConv();
    if (pendingAttachments.length && pendingForConvId !== null &&
        pendingForConvId !== "" && pendingForConvId !== conv.id) {
      clearPending(true);
      return;
    }
    if (conv.messages.length >= Core.LIMITS.messagesPerChat - 1) {
      toast("This chat is full (" + Core.LIMITS.messagesPerChat + " messages). Start a new chat to continue.");
      return;
    }
    const msg = Core.normalizeMessage({ id: Core.uid("msg"), role: "user",
      content: text || "Please look at the attached file.", ts: Date.now(),
      attachments: pendingAttachments });
    conv.messages.push(msg);
    if (conv.messages.filter((m) => m.role === "user").length === 1)
      conv.title = Core.titleFromMessage(text, pendingAttachments);
    conv.updatedAt = Date.now();
    pendingAttachments = []; pendingForConvId = null; renderPending();
    els.input.value = ""; autosize();
    save(true); renderAll();
    runReply(conv);
  });
  els.stop.addEventListener("click", () => {
    if (!streaming) return;
    streaming.stopped = true;
    if (streaming.nativeId && window.ChatForgeNative) {
      try { window.ChatForgeNative.cancel(streaming.nativeId); } catch (e) {}
    }
    try { streaming.controller.abort(); } catch (e) {}
  });
  function regenerate() {
    const conv = activeConv();
    if (!conv || streaming) return;
    while (conv.messages.length && conv.messages[conv.messages.length - 1].role === "assistant")
      conv.messages.pop();
    if (!conv.messages.length) return;
    save(true); renderAll();
    runReply(conv);
  }
  async function runReply(conv) {
    const history = conv.messages.filter((m) => !m.error);
    const { messages, trimmed } = Core.trimContext(history);
    const req = Core.buildRequest(state.settings, messages);
    const assistant = Core.normalizeMessage({ id: Core.uid("msg"), role: "assistant",
      content: "", ts: Date.now(), model: state.settings.providers[state.settings.provider].model });
    conv.messages.push(assistant);
    if (!req.ok) {
      assistant.error = req.error;
      conv.updatedAt = Date.now(); save(true); renderAll();
      if (!hasKey()) openSettings();
      return;
    }
    const run = { controller: new AbortController(), nativeId: null,
      convId: conv.id, msgId: assistant.id, stopped: false };
    streaming = run;
    updateSend(); renderMessages();
    const parser = Core.createStreamParser(req.format);
    let rawErrorBody = "", httpStatus = 0, streamError = "";
    let renderQueued = false, lastPaint = 0;
    const paint = () => {
      /* Smooth streaming: update only the reply bubble, throttled to
         ~20 fps, never a full list re-render (no jank on long chats). */
      if (renderQueued) return;
      renderQueued = true;
      requestAnimationFrame(() => {
        renderQueued = false;
        const now = performance.now();
        if (now - lastPaint < 50) { paint(); return; }
        lastPaint = now;
        const bubble = els.messages.querySelector(
          'article[data-id="' + assistant.id + '"] .bubble');
        if (!bubble) { renderMessages(true); return; }
        const nearBottom = els.messages.scrollHeight - els.messages.scrollTop -
          els.messages.clientHeight < 220;
        bubble.innerHTML = reasoningHtml(assistant) + Core.renderMarkdown(assistant.content) +
          '<span class="cursor-blink"></span>';
        if (nearBottom) els.messages.scrollTop = els.messages.scrollHeight;
      });
    };
    /* Streamed text is capped at the stored-message ceiling with a
       visible truncated flag, never unbounded in memory/storage. */
    const applyEvent = (ev) => {
      if (ev.error) streamError = ev.error;
      if (ev.reasoning) {
        const capped = Core.capStreamText(assistant.reasoning || "", ev.reasoning,
          Core.LIMITS.reasoningChars);
        assistant.reasoning = capped.text;
        if (capped.truncated) assistant.reasoningTruncated = true;
        paint();
      }
      if (ev.text) {
        const capped = Core.capStreamText(assistant.content, ev.text,
          Core.LIMITS.messageChars);
        assistant.content = capped.text;
        if (capped.truncated) assistant.truncated = true;
        paint();
      }
    };
    const onChunk = (chunk) => {
      if (httpStatus && httpStatus >= 400) {
        if (rawErrorBody.length < 200000) rawErrorBody += chunk;
        return;
      }
      for (const ev of parser.push(chunk)) applyEvent(ev);
    };
    try {
      /* Native bridge reports status before body; fetch path sets it after,
         so error bodies are detected by status in both paths below. */
      const result = await transport(req, onChunk, (s) => { httpStatus = s; }, run);
      httpStatus = result.status || httpStatus;
      for (const ev of parser.end()) applyEvent(ev);
      if (httpStatus >= 400) {
        assistant.error = Core.friendlyError(httpStatus, rawErrorBody || assistant.content, knownKeys());
        if (!rawErrorBody) assistant.content = "";
      } else if (streamError) {
        /* Partial reply plus the error: never hide either one. */
        assistant.error = Core.redactSecrets(streamError, knownKeys());
      } else if (!assistant.content && !assistant.reasoning && !run.stopped) {
        assistant.error = "The provider returned an empty reply. Try again, or check the model name.";
      }
      if (assistant.truncated)
        toast("The reply was truncated at the " + Core.LIMITS.messageChars + "-character limit.");
      else if (trimmed && assistant.content) toast("Older messages were left out to fit the request size.");
    } catch (e) {
      if (run.stopped) {
        if (!assistant.content) assistant.error = "Stopped.";
      } else if (e && e.name === "AbortError") {
        if (!assistant.content) assistant.error = "Stopped.";
      } else {
        assistant.error = "Could not reach the provider. Check your connection" +
          (state.settings.provider === "ollama" ? ", that Ollama is running, and that the address is your computer's LAN IP." : " and the base URL in Settings.") +
          (e && e.message ? " (" + Core.redactSecrets(String(e.message), knownKeys()).slice(0, 160) + ")" : "");
      }
    } finally {
      if (streaming === run) streaming = null;
      conv.updatedAt = Date.now();
      save(true); renderAll(); updateSend();
    }
  }
  /* ---------------- Sheets: settings / guide / about ---------------- */
  function openSheet(title, html, onMount) {
    closeSheet(true);
    const scrim = document.createElement("div");
    scrim.className = "sheet-scrim";
    const sheet = document.createElement("section");
    sheet.className = "sheet";
    sheet.setAttribute("role", "dialog");
    sheet.setAttribute("aria-label", title);
    sheet.innerHTML = `<div class="grab"></div>
      <div class="sheet-head"><h2>${esc(title)}</h2>
      <button class="icon-btn" type="button" data-close aria-label="Close">✕</button></div>` + html;
    els.sheetRoot.append(scrim, sheet);
    requestAnimationFrame(() => { scrim.classList.add("show"); sheet.classList.add("show"); });
    scrim.addEventListener("click", () => closeSheet());
    sheet.querySelector("[data-close]").addEventListener("click", () => closeSheet());
    pushPanel();
    if (onMount) onMount(sheet);
    return sheet;
  }
  function closeSheet(instant) {
    clearTimeout(sheetTimer);
    const sheet = els.sheetRoot.querySelector(".sheet");
    const scrim = els.sheetRoot.querySelector(".sheet-scrim");
    if (!sheet) return;
    if (instant) { els.sheetRoot.innerHTML = ""; return; }
    sheet.classList.remove("show"); if (scrim) scrim.classList.remove("show");
    /* Remove only this sheet: a newer sheet opened during the close
       animation must never be wiped by this timer. */
    sheetTimer = setTimeout(() => {
      if (sheet.isConnected) { sheet.remove(); if (scrim && scrim.isConnected) scrim.remove(); }
    }, 340);
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { closeSheet(); closeDrawer(); }
  });

  function openSettings() {
    const s = state.settings;
    const tabs = Core.PROVIDER_IDS.map((id) =>
      `<button type="button" class="tab" role="tab" data-provider="${id}" aria-selected="${id === s.provider}">${Core.PROVIDERS[id].label}</button>`).join("");
    openSheet("Settings & API key", `
      <p class="muted">ChatForge uses your own API key. It is stored only in this app on your phone and sent only to the provider you choose. Settings save automatically as you type.</p>
      <div class="tabs" role="tablist" aria-label="Provider">${tabs}</div>
      <div id="providerForm"></div>
      <h3>Replies</h3>
      <div class="field"><label for="sysPrompt">System prompt (optional)</label>
        <textarea id="sysPrompt" data-autosave="1" lang="en" dir="ltr" maxlength="8000" placeholder="Example: Answer briefly and clearly.">${esc(s.systemPrompt)}</textarea></div>
      <div class="field"><label for="tempRange">Temperature: <span id="tempVal">${s.temperature.toFixed(2)}</span></label>
        <input id="tempRange" data-autosave="1" type="range" min="0" max="2" step="0.05" value="${s.temperature}" lang="en" dir="ltr">
        <p class="hint">Lower is steadier; higher is more varied.</p></div>
      <div class="field"><label for="maxTokens">Max reply length (tokens)</label>
        <input id="maxTokens" data-autosave="1" type="number" lang="en" dir="ltr" inputmode="numeric" min="64" max="65536" step="64" value="${s.maxTokens}"></div>
      <h3>App lock</h3>
      <div id="lockSettings"></div>
      <h3>Backup</h3>
      <p class="muted">Export chats and settings as a file. API keys are never included in a backup.</p>
      <div class="btn-row">
        <button class="ghost-btn" id="exportBtn" type="button">Export backup</button>
        <button class="ghost-btn" id="importBtn" type="button">Import backup</button>
        <input id="importFile" type="file" accept=".json,application/json" hidden>
      </div>
      <div class="btn-row"><button class="ghost-btn danger" id="wipeBtn" type="button">Delete all chats &amp; keys</button></div>
      <p class="status-line" id="settingsStatus" role="status"></p>`, (root) => {
      const status = root.querySelector("#settingsStatus");
      const setStatus = (text, cls) => { status.textContent = text; status.className = "status-line " + (cls || ""); };
      const renderProviderForm = () => {
        const id = state.settings.provider;
        const p = Core.PROVIDERS[id], cfg = state.settings.providers[id];
        root.querySelectorAll("[data-provider]").forEach((t) =>
          t.setAttribute("aria-selected", String(t.dataset.provider === id)));
        root.querySelector("#providerForm").innerHTML = `
          <p class="muted">${esc(p.note)}</p>
          <div class="field"><label for="apiKey">${esc(p.keyHint)}${p.needsKey ? "" : " (optional)"}</label>
            <div class="key-row">
              <input id="apiKey" data-autosave="1" type="password" lang="en" dir="ltr" autocomplete="off" spellcheck="false"
                placeholder="${p.needsKey ? "Paste your API key" : "Leave empty for local Ollama"}" value="${esc(cfg.apiKey)}">
              <button class="ghost-btn" id="showKey" type="button">Show</button>
            </div>
            <p class="hint">Stored only on this phone. Never share your key.</p></div>
          <div class="field"><label for="baseUrl">Base URL</label>
            <input id="baseUrl" data-autosave="1" type="text" lang="en" dir="ltr" autocomplete="off" spellcheck="false" value="${esc(cfg.baseUrl)}" ${p.preset ? "readonly" : ""}>
            <p class="hint">${p.preset ? "Official OpenAI address (preset). Use OpenAI-compatible for a custom server." : "HTTPS for public providers. Plain HTTP only for localhost or your home network."}</p></div>
          <div class="field"><label for="modelName">Model</label>
            <div class="key-row">
              <input id="modelName" data-autosave="1" type="text" lang="en" dir="ltr" autocomplete="off" spellcheck="false" list="modelList" value="${esc(cfg.model)}">
              <button class="ghost-btn" id="loadModels" type="button">Load models</button>
            </div><datalist id="modelList"></datalist></div>
          <div class="btn-row"><button class="primary-btn" id="testBtn" type="button">Test connection</button></div>`;
        const bind = (sel, key) => {
          const el = root.querySelector(sel);
          el.addEventListener("input", () => {
            state.settings.providers[id][key] = el.value.trim();
            save(); els.modelBtn.textContent = providerLabel();
          });
          return el;
        };
        bind("#apiKey", "apiKey"); bind("#baseUrl", "baseUrl"); bind("#modelName", "model");
        root.querySelector("#showKey").addEventListener("click", (ev) => {
          const input = root.querySelector("#apiKey");
          const show = input.type === "password";
          input.type = show ? "text" : "password";
          ev.target.textContent = show ? "Hide" : "Show";
        });
        root.querySelector("#testBtn").addEventListener("click", async () => {
          setStatus("Testing…");
          const req = Core.buildModelsRequest(state.settings);
          if (!req.ok) { setStatus(req.error, "bad"); return; }
          let body = "";
          const btn = root.querySelector("#testBtn"); btn.disabled = true;
          try {
            const result = await transport(req, (c) => { body += c; }, null,
              { controller: new AbortController(), nativeId: null });
            if (result.status >= 400) setStatus(Core.friendlyError(result.status, body, knownKeys()), "bad");
            else {
              const models = Core.parseModelList(id, safeJson(body));
              setStatus("Connection works." + (models.length ? " " + models.length + " models available — tap Load models to pick one." : ""), "ok");
            }
          } catch (e) {
            setStatus("Could not reach " + p.label + ". Check the base URL and your connection" +
              (id === "ollama" ? ", and that Ollama is running on your computer." : "."), "bad");
          } finally { btn.disabled = false; }
        });
        root.querySelector("#loadModels").addEventListener("click", async () => {
          setStatus("Loading models…");
          const req = Core.buildModelsRequest(state.settings);
          if (!req.ok) { setStatus(req.error, "bad"); return; }
          let body = "";
          const btn = root.querySelector("#loadModels"); btn.disabled = true;
          try {
            const result = await transport(req, (c) => { body += c; }, null,
              { controller: new AbortController(), nativeId: null });
            if (result.status >= 400) { setStatus(Core.friendlyError(result.status, body, knownKeys()), "bad"); return; }
            const models = Core.parseModelList(id, safeJson(body));
            if (!models.length) { setStatus("The provider returned no model list. Type the model name manually.", "bad"); return; }
            root.querySelector("#modelList").innerHTML =
              models.map((m) => `<option value="${esc(m)}"></option>`).join("");
            setStatus(models.length + " models loaded. Tap the Model field to choose.", "ok");
            root.querySelector("#modelName").focus();
          } catch (e) {
            setStatus("Could not load models. Check the base URL, key, and connection.", "bad");
          } finally { btn.disabled = false; }
        });
      };

      const renderLockSettings = () => {
        const box = root.querySelector("#lockSettings");
        const autoOptions = [[0, "When app is hidden"], [1, "After 1 minute"],
          [5, "After 5 minutes"], [15, "After 15 minutes"], [-1, "Only on launch"]];
        const autoSelect = (value) => '<select id="autoLock" data-autosave="1">' + autoOptions.map(([v, label]) =>
          '<option value="' + v + '"' + (value === v ? " selected" : "") + ">" + label + "</option>").join("") + "</select>";
        if (!lockEnvelope) {
          box.innerHTML = `
            <p class="muted">Protect chats and API keys with a PIN or password. Stored data is encrypted on this phone. There is no recovery if you forget it.</p>
            <div class="field"><label for="lockKind">Lock type</label>
              <select id="lockKind"><option value="pin">PIN (6–8 digits)</option>
              <option value="password">Password (8+ characters)</option></select></div>
            <div class="field"><label for="lockNew">New PIN or password</label>
              <input id="lockNew" type="password" lang="en" dir="ltr" autocomplete="new-password"></div>
            <div class="field"><label for="lockConfirm">Confirm</label>
              <input id="lockConfirm" type="password" lang="en" dir="ltr" autocomplete="new-password"></div>
            <div class="field"><label for="autoLock">Auto-lock</label>${autoSelect(5)}</div>
            <div class="btn-row"><button class="primary-btn" id="enableLock" type="button">Turn on app lock</button></div>`;
          box.querySelector("#enableLock").addEventListener("click", async () => {
            if (storageBlocked) {
              setStatus("Saved lock data is damaged and was preserved, so it will not be overwritten. Delete all data below to start over.", "bad");
              return;
            }
            const kind = box.querySelector("#lockKind").value;
            const secret = box.querySelector("#lockNew").value;
            const check = Core.validateLockSecret(secret, kind);
            if (!check.ok) { setStatus(check.error, "bad"); return; }
            if (secret !== box.querySelector("#lockConfirm").value) {
              setStatus("The confirmation does not match.", "bad"); return;
            }
            try {
              /* Fit the encrypted ceiling before creating the envelope
                 (on a clone), then write first and assign in memory
                 only after setItem succeeds: no half-lock. */
              const candidate = JSON.parse(JSON.stringify(state));
              const strippedIds = [];
              const stripped = Core.fitStateToPersistedCeiling(candidate,
                Math.floor(Core.LIMITS.persistedStateChars * 0.72), strippedIds);
              const created = await Core.createLockEnvelope(check.value, kind,
                JSON.stringify(candidate), Number(box.querySelector("#autoLock").value));
              const text = JSON.stringify(created.envelope);
              localStorage.setItem(STORE_KEY, text);
              lockEnvelope = created.envelope; lockKey = created.key;
              lastPersisted = text;
              commitStripped(strippedIds);
              els.lockNowBtn.hidden = false; scheduleAutoLock(); renderLockSettings();
              setStatus("App lock is on. Chats and keys are encrypted on this phone." +
                (stripped ? " " + stripped + " oldest attachment cop" +
                  (stripped === 1 ? "y was" : "ies were") +
                  " removed to fit encrypted storage." : ""), "ok");
            } catch (e) {
              setStatus(isQuotaError(e)
                ? "Storage is full, so app lock was not turned on and nothing changed. Export a backup and delete old chats or attachments, then try again."
                : (e.message || "Could not turn on app lock."), "bad");
            }
          });
          return;
        }
        box.innerHTML = `
          <p class="muted">App lock is on (${lockEnvelope.kind === "pin" ? "PIN" : "password"}). Stored chats and API keys are encrypted.</p>
          <div class="field"><label for="autoLock">Auto-lock</label>${autoSelect(lockEnvelope.autoLockMinutes)}</div>
          <div class="field"><label for="lockCurrent">Current PIN or password</label>
            <input id="lockCurrent" type="password" lang="en" dir="ltr" autocomplete="current-password"></div>
          <div class="field"><label for="lockKind">New lock type</label>
            <select id="lockKind"><option value="pin">PIN (6–8 digits)</option>
            <option value="password">Password (8+ characters)</option></select></div>
          <div class="field"><label for="lockNew">New PIN or password (for change)</label>
            <input id="lockNew" type="password" lang="en" dir="ltr" autocomplete="new-password"></div>
          <div class="field"><label for="lockConfirm">Confirm new</label>
            <input id="lockConfirm" type="password" lang="en" dir="ltr" autocomplete="new-password"></div>
          <div class="btn-row">
            <button class="ghost-btn" id="lockNowSettings" type="button">Lock now</button>
            <button class="ghost-btn" id="changeLock" type="button">Change</button>
            <button class="ghost-btn danger" id="disableLock" type="button">Turn off</button>
          </div>`;
        box.querySelector("#lockKind").value = lockEnvelope.kind;
        box.querySelector("#autoLock").addEventListener("change", (ev) => {
          const next = { ...lockEnvelope, autoLockMinutes: Number(ev.target.value) };
          try {
            const text = JSON.stringify(next);
            localStorage.setItem(STORE_KEY, text);
            lockEnvelope = next; lastPersisted = text;
            scheduleAutoLock();
            setStatus("Auto-lock updated.", "ok");
          } catch (e) {
            ev.target.value = String(lockEnvelope.autoLockMinutes);
            setStatus(isQuotaError(e)
              ? "Storage is full, so auto-lock was not changed."
              : "Auto-lock could not be saved.", "bad");
          }
        });
        box.querySelector("#lockNowSettings").addEventListener("click", () => { closeSheet(true); lockNow(); });
        const verifyCurrent = async () => {
          const current = box.querySelector("#lockCurrent").value;
          const result = await Core.unlockEnvelope(lockEnvelope, current);
          return result;
        };
        box.querySelector("#changeLock").addEventListener("click", async () => {
          try {
            await verifyCurrent();
            const kind = box.querySelector("#lockKind").value;
            const secret = box.querySelector("#lockNew").value;
            const check = Core.validateLockSecret(secret, kind);
            if (!check.ok) { setStatus(check.error, "bad"); return; }
            if (secret !== box.querySelector("#lockConfirm").value) {
              setStatus("The confirmation does not match.", "bad"); return;
            }
            const candidate = JSON.parse(JSON.stringify(state));
            const strippedIds = [];
            const stripped = Core.fitStateToPersistedCeiling(candidate,
              Math.floor(Core.LIMITS.persistedStateChars * 0.72), strippedIds);
            const created = await Core.createLockEnvelope(check.value, kind,
              JSON.stringify(candidate), lockEnvelope.autoLockMinutes);
            const text = JSON.stringify(created.envelope);
            localStorage.setItem(STORE_KEY, text);
            lockEnvelope = created.envelope; lockKey = created.key;
            lastPersisted = text;
            commitStripped(strippedIds);
            renderLockSettings();
            setStatus("App lock changed." +
              (stripped ? " " + stripped + " oldest attachment cop" +
                (stripped === 1 ? "y was" : "ies were") +
                " removed to fit encrypted storage." : ""), "ok");
          } catch (e) {
            setStatus(isQuotaError(e)
              ? "Storage is full, so the app lock was not changed and the current PIN or password still works. Export a backup and delete old chats or attachments, then try again."
              : (e.message || "Current secret is incorrect."), "bad");
          }
        });
        box.querySelector("#disableLock").addEventListener("click", async () => {
          try { await verifyCurrent(); }
          catch (e) { setStatus(e.message || "Current secret is incorrect.", "bad"); return; }
          try {
            /* Write the plain state first; only then drop the lock in
               memory. A full storage must leave the lock on, in both
               storage and memory, with a distinct message. */
            const text = JSON.stringify(state);
            localStorage.setItem(STORE_KEY, text);
            lockEnvelope = null; lockKey = null; lastPersisted = text;
            els.lockNowBtn.hidden = true; clearTimeout(autoLockTimer);
            renderLockSettings(); setStatus("App lock is off.", "ok");
          } catch (e) {
            setStatus(isQuotaError(e)
              ? "Storage is full, so app lock is still on and nothing changed. Export a backup and delete old chats or attachments, then try again."
              : "App lock could not be turned off, so it is still on.", "bad");
          }
        });
      };
      renderLockSettings();
      root.querySelectorAll("[data-provider]").forEach((tab) => tab.addEventListener("click", () => {
        state.settings.provider = tab.dataset.provider;
        save(true); renderProviderForm(); renderMessages(true);
      }));
      renderProviderForm();
      root.querySelector("#sysPrompt").addEventListener("input", (ev) => {
        state.settings.systemPrompt = ev.target.value; save();
      });
      root.querySelector("#tempRange").addEventListener("input", (ev) => {
        state.settings.temperature = Number(ev.target.value);
        root.querySelector("#tempVal").textContent = state.settings.temperature.toFixed(2);
        save();
      });
      root.querySelector("#maxTokens").addEventListener("input", (ev) => {
        const v = Number(Core.normalizeDigits(ev.target.value));
        if (Number.isFinite(v)) { state.settings.maxTokens = Math.min(65536, Math.max(64, Math.round(v))); save(); }
      });
      root.querySelector("#exportBtn").addEventListener("click", () => {
        const messages = state.conversations.reduce((n, c) => n + c.messages.length, 0);
        download("chatforge-backup", ".json", Core.exportState(state), "application/json",
          "Backup exported: " + state.conversations.length + " chats, " + messages +
          " messages. It contains no API keys.");
      });
      const importFile = root.querySelector("#importFile");
      root.querySelector("#importBtn").addEventListener("click", () => importFile.click());
      importFile.addEventListener("change", async () => {
        const file = importFile.files[0]; importFile.value = "";
        if (!file) return;
        if (streaming) {
          setStatus("A reply is still streaming. Stop it first, then import the backup.", "bad");
          return;
        }
        if (file.size > Core.MAX_BACKUP_CHARS) {
          setStatus("That backup file is too large (limit " + Math.round(Core.MAX_BACKUP_CHARS / 1000000) + " MB).", "bad"); return;
        }
        let text;
        try { text = await file.text(); }
        catch (err) { setStatus("Could not read that file.", "bad"); return; }
        const parsed = Core.parseImport(text);
        if (!parsed.ok) { setStatus(parsed.error, "bad"); return; }
        if (lockEnvelope) parsed.summary.attachmentsDropped += Core.fitStateToPersistedCeiling(parsed.state, Math.floor(Core.LIMITS.persistedStateChars * 0.72));
        const dropped = [];
        if (parsed.summary.conversationsDropped) dropped.push(parsed.summary.conversationsDropped + " chats over the " + Core.LIMITS.conversations + "-chat limit");
        if (parsed.summary.foldersDropped) dropped.push(parsed.summary.foldersDropped + " folders over the limit");
        if (parsed.summary.messagesDropped) dropped.push(parsed.summary.messagesDropped + " oldest messages over the per-chat limit");
        if (parsed.summary.attachmentsDropped) dropped.push(parsed.summary.attachmentsDropped + " attachment copies that do not fit on this phone");
        confirmSheet("Import backup?",
          "Replace current chats with " + parsed.summary.conversations + " chats (" +
          parsed.summary.messages + " messages, " + parsed.summary.folders + " folders)? " +
          "Settings, API keys, and provider addresses on this phone are kept; a backup cannot change them." +
          (dropped.length ? " Not imported: " + dropped.join(", ") + "." : ""),
          "Import", () => {
            if (streaming) { toast("A reply is still streaming. Stop it first, then import the backup."); return; }
            if (storageBlocked) { toast("Saved lock data is damaged and was preserved, so the backup was not imported. Delete all data in Settings to start over."); return; }
            clearPending(true);
            /* Only folders + conversations come from the backup; every
               setting on this phone (provider, model, system prompt,
               temperature, keys, addresses) stays exactly as it is. */
            const keptSettings = state.settings;
            state = parsed.state;
            state.settings = keptSettings;
            selectedFolder = "all"; save(true); renderAll(); toast("Backup imported.");
          });
      });
      root.querySelector("#wipeBtn").addEventListener("click", () => {
        if (streaming) {
          setStatus("A reply is still streaming. Stop it first, then delete all data.", "bad");
          return;
        }
        confirmSheet("Delete everything?",
          "All chats, attachments, settings, and API keys in ChatForge on this phone will be deleted. This cannot be undone.",
          "Delete all", () => {
            if (streaming) { toast("A reply is still streaming. Stop it first, then delete all data."); return; }
            state = Core.defaultState(); lockEnvelope = null; lockKey = null;
            els.lockNowBtn.hidden = true;
            pendingAttachments = []; pendingForConvId = null; renderPending();
            try {
              localStorage.removeItem(STORE_KEY);
              localStorage.removeItem(STORE_KEY + ".corrupt");
              localStorage.removeItem(STORE_KEY + ".tmp");
            } catch (e) {}
            storageBlocked = false; storageConflict = false; conflictWarned = false;
            save(true); renderAll(); toast("All ChatForge data deleted.");
          });
      });
    });
  }
  function safeJson(text) { try { return JSON.parse(text); } catch (e) { return null; } }
  function openGuide() {
    const html = (window.ChatForgeGuide || []).map((sec) =>
      `<h3>${esc(sec.title)}</h3>` + sec.body.map((p) => `<p>${esc(p)}</p>`).join("")).join("");
    openSheet("User guide", html);
  }
  function openAbout() {
    openSheet("About & Pro", `
      <p><strong>ChatForge</strong> is a FORGE app by <strong>A.R.J</strong> — a light AI chat app for Android.
      Bring your own API key and chat with streaming replies, photos, and documents.</p>
      <h3>Free version</h3>
      <ul>${Core.FEATURES.map((f) => `<li>${esc(f.label)}</li>`).join("")}</ul>
      <p>The free version is the complete chat app; nothing essential is held back.</p>
      <h3>Pro &amp; support</h3>
      <p>No Pro checkout, sponsor page, or crypto payment gateway is configured yet, so ChatForge does not
      pretend one exists. When A.R.J publishes those details, they will appear here.</p>
      <h3>Contributors</h3>
      <p>Verified bug reporters may opt in to be credited by name and GitHub profile as development
      contributors. A.R.J remains the owner; no credit is added without consent and verification.</p>
      <p class="muted">Version 1.1.2 · Android · github.com/ARJ-CODEX/chatforge</p>`);
  }

  /* ---------------- Wiring ---------------- */
  function newChat() {
    if (state.conversations.length >= Core.LIMITS.conversations) {
      toast("Chat limit reached (" + Core.LIMITS.conversations + "). Export a backup and delete old chats first.");
      return;
    }
    const conv = Core.newConversation(Date.now(), selectedFolder !== "all" && selectedFolder !== "unfiled" ? selectedFolder : "");
    state.conversations.unshift(conv);
    state.activeId = conv.id;
    clearPending(true);
    save(true); renderAll(); closeDrawer();
    els.input.focus();
  }
  function renderAll() { renderFolders(); renderChatList(); renderMessages(); updateSend(); }
  $("#menuBtn").addEventListener("click", openDrawer);
  $("#drawerClose").addEventListener("click", closeDrawer);
  els.scrim.addEventListener("click", closeDrawer);
  $("#newChatBtn").addEventListener("click", newChat);
  $("#newChatTopBtn").addEventListener("click", newChat);
  els.lockNowBtn.addEventListener("click", () => { closeDrawer(); lockNow(); });
  $("#settingsBtn").addEventListener("click", () => { closeDrawer(); openSettings(); });
  $("#guideBtn").addEventListener("click", () => { closeDrawer(); openGuide(); });
  $("#aboutBtn").addEventListener("click", () => { closeDrawer(); openAbout(); });
  els.modelBtn.addEventListener("click", openSettings);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      save(true);
      if (lockEnvelope && lockEnvelope.autoLockMinutes === 0) lockNow();
    }
  });
  window.addEventListener("pagehide", () => save(true));
  /* Another tab changed the data: adopt it instead of silently
     overwriting it on the next save — including when the app lock is
     on. A locked tab adopts the newest envelope; an unlocked locked
     tab re-decrypts with its key; if the other tab changed the lock
     secret (decrypt fails) this tab stops saving rather than
     clobbering the other tab's encrypted data. */
  window.addEventListener("storage", async (ev) => {
    if (ev.key !== STORE_KEY) return;
    if (!ev.newValue || ev.newValue === lastPersisted) return;
    if (streaming) {
      storageConflict = true; conflictWarned = false;
      toast("Chats changed in another tab while a reply is streaming, so this tab will not overwrite them. Reload ChatForge after the reply.");
      return;
    }
    let parsed;
    try { parsed = JSON.parse(ev.newValue); }
    catch (e) { return; /* unreadable external write: keep current state */ }
    if (Core.looksLikeLockEnvelope(parsed) && !Core.isLockEnvelope(parsed)) {
      storageConflict = true; conflictWarned = false;
      toast("Saved lock data from another tab is damaged, so this tab will not overwrite it. Reload ChatForge.");
      return;
    }
    if (Core.isLockEnvelope(parsed)) {
      if (locked || !lockKey) {
        const sameData = lockEnvelope && lockEnvelope.iv === parsed.iv &&
          lockEnvelope.data === parsed.data;
        lockEnvelope = parsed; lastPersisted = ev.newValue;
        storageBlocked = false;
        els.lockNowBtn.hidden = false;
        if (!locked) {
          /* Lock was turned on in another tab: lock this tab too
             instead of overwriting the envelope with plain state. */
          state = Core.defaultState();
          pendingAttachments = []; pendingForConvId = null; renderPending();
          els.chatList.innerHTML = ""; els.folderBar.innerHTML = "";
          els.messages.innerHTML = ""; els.input.value = "";
          showLock();
          toast("App lock was turned on in another tab.");
        } else if (!sameData) {
          const kindChanged = els.lockSecret.inputMode !==
            (parsed.kind === "pin" ? "numeric" : "text");
          if (kindChanged) showLock();
          els.lockError.textContent =
            "Chats were updated in another tab. Unlock to see the latest.";
        }
        return;
      }
      /* Unlocked with a key: block saves while decrypting so a local
         save cannot race ahead of the adoption. */
      storageConflict = true;
      try {
        const plain = await Core.decryptWithKey(lockKey, parsed);
        if (ev.newValue !== lastPersisted && storageConflict) {
          const report = {};
          const adopted = Core.normalizeState(JSON.parse(plain), report);
          const changed = JSON.stringify(adopted) !== JSON.stringify(state);
          state = adopted;
          lockEnvelope = parsed; lastPersisted = ev.newValue;
          storageConflict = false; conflictWarned = false; storageBlocked = false;
          if (!state.conversations.length) ensureConv();
          if (pendingAttachments.length &&
              !state.conversations.some((c) => c.id === pendingForConvId))
            clearPending(true);
          renderAll(); updateSend();
          if (changed) toast("Chats were updated in another tab.");
          const dropText = dropReportText(report);
          if (dropText) toast(dropText);
        }
      } catch (e) {
        /* Different lock secret in the other tab: never overwrite. */
        conflictWarned = false;
        toast("The app lock was changed in another tab, so this tab will not overwrite its data. Reload ChatForge and unlock there.");
      }
      return;
    }
    /* Plain state from another tab. */
    if (locked) {
      els.lockError.textContent =
        "App lock was turned off in another tab. Reload ChatForge to continue.";
      return;
    }
    const wasLocked = !!lockEnvelope;
    const report = {};
    state = Core.normalizeState(parsed, report);
    lockEnvelope = null; lockKey = null;
    els.lockNowBtn.hidden = true; clearTimeout(autoLockTimer);
    lastPersisted = ev.newValue;
    storageConflict = false; conflictWarned = false; storageBlocked = false;
    if (!state.conversations.length) ensureConv();
    if (pendingAttachments.length &&
        !state.conversations.some((c) => c.id === pendingForConvId))
      clearPending(true);
    renderAll(); updateSend();
    toast(wasLocked ? "App lock was turned off in another tab."
      : "Chats were updated in another tab.");
    const dropText = dropReportText(report);
    if (dropText) toast(dropText);
  });
  const initial = load();
  if (initial.envelope) {
    lockEnvelope = initial.envelope;
    els.lockNowBtn.hidden = false;
    showLock();
  } else {
    state = initial.state;
    if (!state.conversations.length) ensureConv();
    renderAll(); autosize(); updateSend();
    if (initial.damagedLock)
      toast("Saved lock data is damaged, so ChatForge did not overwrite it. A copy was kept on this phone; delete all data in Settings to start over.");
    else if (corruptRecovered)
      toast("Saved data could not be read, so ChatForge started fresh. A copy of the unreadable data was kept on this phone.");
    else {
      const dropText = dropReportText(loadReport);
      if (dropText) toast(dropText);
    }
  }

  /* ---- Back law (2026-12-17) ----
     Root Back asks Stay/Exit; internal Back is immediate unless a form
     has unsaved edits or an operation is running, then it asks
     Discard/Keep editing. The Android shell calls window.__arjBack()
     before any WebView history step and only falls back to history when
     this returns "back". Exit goes through the native bridge so the
     activity finishes cleanly (no orphaned workers). */
  (function () {
    var CFG = { app: "ChatForge", exclude: "#composerInput,#searchInput,#lockSecret",
      layerSel: "#sheetRoot .sheet",
      layerOpen: function () { return !!document.querySelector("#sheetRoot .sheet") || els.drawer.classList.contains("open"); },
      viaHistory: function () { return panelOpen; },
      closeLayer: function () { if (panelOpen) { history.back(); } else { closeSheet(true); closeDrawer(); } },
      rootWarn: function () {
        if (streaming) return "A reply is still streaming. Exit ChatForge and stop it, or stay?";
        if (els.input.value.trim() || pendingAttachments.length)
          return "You have an unsent message draft. Exit ChatForge and lose it, or stay?";
        return null;
      } };
    var initial = new WeakMap(), dirty = new Set(), dialog = null;
    function excluded(el) {
      if (!el || !el.matches || !el.matches("input,textarea,select")) return true;
      var t = (el.type || "").toLowerCase();
      if (["search","file","hidden","range","color","button","submit","reset"].indexOf(t) >= 0) return true;
      if (/search/i.test(el.id || "") || /search/i.test(el.className || "")) return true;
      if (CFG.exclude && el.closest(CFG.exclude)) return true;
      /* Settings autosave as typed, so they are never unsaved edits
         that a Discard prompt could falsely claim to throw away. */
      if (el.dataset && el.dataset.autosave) return true;
      return false;
    }
    function val(el) {
      return (el.type === "checkbox" || el.type === "radio") ? String(el.checked) : String(el.value);
    }
    document.addEventListener("focusin", function (e) {
      if (!excluded(e.target) && !initial.has(e.target)) initial.set(e.target, val(e.target));
    }, true);
    function track(e) {
      var el = e.target;
      if (excluded(el)) return;
      if (!initial.has(el)) initial.set(el, el.defaultValue !== undefined && el.type !== "checkbox" && el.type !== "radio" && el.tagName !== "SELECT" ? String(el.defaultValue) : val(el));
      if (val(el) !== initial.get(el)) dirty.add(el); else dirty.delete(el);
    }
    document.addEventListener("input", track, true);
    document.addEventListener("change", track, true);
    function dirtyEls() {
      var out = [];
      dirty.forEach(function (el) {
        if (el.isConnected && val(el) !== initial.get(el) && el.getClientRects().length) out.push(el);
      });
      return out;
    }
    function inLayer(el) { return !!(CFG.layerSel && el.closest(CFG.layerSel)); }
    function closeDialog() { if (dialog) { dialog.remove(); dialog = null; } }
    function showDialog(title, message, stayLabel, actLabel, onAct) {
      closeDialog();
      var wrap = document.createElement("div");
      wrap.className = "arj-back-dialog";
      wrap.setAttribute("role", "alertdialog");
      wrap.setAttribute("aria-modal", "true");
      wrap.setAttribute("aria-label", title);
      wrap.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(5,5,8,.72);box-sizing:border-box";
      var card = document.createElement("div");
      card.style.cssText = "max-width:420px;width:100%;box-sizing:border-box;background:linear-gradient(160deg,#17171d,#0b0b0f);border:1px solid rgba(212,175,55,.55);border-radius:18px;padding:22px;color:#f5f0e6;box-shadow:0 24px 60px rgba(0,0,0,.6);font:inherit";
      var h = document.createElement("h2");
      h.textContent = title;
      h.style.cssText = "margin:0 0 10px;font-size:1.25rem;color:#e8c766";
      var p = document.createElement("p");
      p.textContent = message;
      p.style.cssText = "margin:0 0 20px;line-height:1.5;color:#e9e4d8";
      var row = document.createElement("div");
      row.style.cssText = "display:flex;gap:12px;flex-wrap:wrap";
      var stay = document.createElement("button");
      stay.type = "button"; stay.textContent = stayLabel;
      stay.style.cssText = "flex:1;min-height:48px;border-radius:12px;border:1px solid rgba(212,175,55,.7);background:#101014;color:#e8c766;font:inherit;font-weight:700;cursor:pointer;padding:10px 14px";
      var act = document.createElement("button");
      act.type = "button"; act.textContent = actLabel;
      act.style.cssText = "flex:1;min-height:48px;border-radius:12px;border:0;background:linear-gradient(145deg,#e0202e,#8f0f1a);color:#fff;font:inherit;font-weight:700;cursor:pointer;padding:10px 14px";
      stay.addEventListener("click", closeDialog);
      act.addEventListener("click", function () { closeDialog(); onAct(); });
      wrap.addEventListener("click", function (e) { if (e.target === wrap) closeDialog(); });
      row.append(stay, act); card.append(h, p, row); wrap.append(card);
      document.body.append(wrap); dialog = wrap;
      stay.focus();
    }
    function exitApp() {
      var names = ["ChatForgeNative","NoteForgeNative","TaskForgeNative","HealthForgeNative","ArjoNativeSave","ArjNative"];
      for (var i = 0; i < names.length; i++) {
        var b = window[names[i]];
        if (b && typeof b.exitApp === "function") { b.exitApp(); return; }
      }
    }
    function rootExit() {
      var warn = CFG.rootWarn ? CFG.rootWarn() : null;
      var outside = dirtyEls().filter(function (el) { return !inLayer(el); });
      var msg = warn || (outside.length
        ? "You have unsaved text on this screen. Exit " + CFG.app + " and lose it, or stay?"
        : "Exit " + CFG.app + "?");
      showDialog("Exit " + CFG.app + "?", msg, "Stay", "Exit", exitApp);
      return "handled";
    }
    function discardPrompt() {
      showDialog("Discard unsaved changes?",
        "This form has unsaved changes. Discard them and go back, or keep editing?",
        "Keep editing", "Discard", function () {
          dirtyEls().forEach(function (el) { dirty.delete(el); });
          CFG.closeLayer();
        });
      return "handled";
    }
    window.__arjRootExit = rootExit;
    window.__arjForceCloseLayer = function () { closeSheet(true); closeDrawer(); panelOpen = false; };
    window.__arjBack = function () {
      if (dialog) { closeDialog(); return "handled"; }
      var layerDirty = dirtyEls().filter(inLayer);
      if (CFG.layerOpen() && layerDirty.length) return discardPrompt();
      if (CFG.layerOpen()) {
        if (CFG.viaHistory && CFG.viaHistory()) return "back";
        CFG.closeLayer(); return "handled";
      }
      if (CFG.nonRoot && CFG.nonRoot()) {
        if (CFG.nonRootViaHistory) return "back";
        CFG.goRoot(); return "handled";
      }
      return rootExit();
    };
    /* Same guard for the sheet/modal close controls and Escape: closing
       a dirty form must not silently discard it either. */
    document.addEventListener("click", function (e) {
      if (dialog || !CFG.layerOpen()) return;
      var t = e.target.closest("[data-close],[data-close-sheet],#sheetClose,#modalClose,.sheet-scrim,#modalScrim,#sheetScrim,[aria-label='Close'],[aria-label='Close dialog']");
      if (t && dirtyEls().filter(inLayer).length) {
        e.preventDefault(); e.stopPropagation(); discardPrompt();
      }
    }, true);
    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      if (dialog) { e.preventDefault(); e.stopPropagation(); closeDialog(); return; }
      if (CFG.layerOpen() && dirtyEls().filter(inLayer).length) {
        e.preventDefault(); e.stopPropagation(); discardPrompt();
      }
    }, true);
  })();
})();
