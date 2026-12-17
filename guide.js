/* ChatForge in-app guide. Copyright (c) A.R.J. All rights reserved. */
(function (root) {
  "use strict";
  root.ChatForgeGuide = [
    { title: "Download", body: ["Current version: 1.1.1 (2026-12-17)", "Official downloads: GitHub Releases: https://github.com/ARJ-CODEX/chatforge/releases (tag v1.1.1)", "Version 1.1.1 is a native Android release by A.R.J. Download ChatForge-1.1.1-android.apk from the official GitHub Releases page above; it is signed with the A.R.J Android release key. There is no Web/PWA release.", "Verify before installing", "Download only from the official GitHub Releases page above. Verify the SHA-256 checksum of every downloaded asset against SHA256SUMS published with this release before installing; checksum verification does not replace code signing. No Pro checkout, sponsor link, crypto gateway, or wallet address is configured in this release, and no payment is taken in the app. The free version is complete. See CHANGELOG.md for version history and update notes. Back up or export your data before updating when the app provides an export option."] },
    { title: "Start in one minute", body: [
      "Open Settings & API key, choose your provider, paste your own API key, and check the model name.",
      "Tap Test connection. If it succeeds, close Settings and send your first message.",
      "ChatForge has no account and no built-in key. Your provider bills your own key for the messages you send." ] },
    { title: "Providers", body: [
      "OpenAI: the official OpenAI preset. Paste your OpenAI API key and choose a model; the official API address is already set.",
      "OpenAI-compatible: any server that speaks the OpenAI Chat Completions API. Set its base URL (ending in /v1 for most providers) and model name.",
      "Anthropic: paste an Anthropic API key and a Claude model name.",
      "Google Gemini: paste a Gemini API key and a Gemini model name.",
      "Ollama (local): run Ollama on your computer, then enter its home-network address, for example http://192.168.1.10:11434, and a model you have downloaded there. Your phone and computer must be on the same Wi-Fi. Ollama must accept connections from other devices (set OLLAMA_HOST=0.0.0.0 on the computer) and allow the app origin if it asks.",
      "Use Load models in Settings to list models your key can access, then choose one from the Model field suggestions." ] },
    { title: "Attach photos and documents", body: [
      "Tap + beside the message box and choose up to 5 files: photos, PDF files, or text documents (.txt, .md, .csv, .json, .log).",
      "Photos are resized on the phone before sending, to save data and storage. The original file is not changed.",
      "Text documents are sent as text. PDF files are sent to providers that accept them; Ollama cannot read PDFs in ChatForge, so attach a text document there instead.",
      "Only attach files you are comfortable sending to your chosen provider." ] },
    { title: "Chats and history", body: [
      "New chat starts a fresh conversation. History is stored only on this phone.",
      "Search chats from the menu. Pin important chats, rename them, export one chat as Markdown, or delete it.",
      "Use folders to organize chats: tap + Folder in the menu, filter by folder, move a chat from its options menu, and rename or delete folders from the folder manager. Deleting a folder keeps its chats in Unfiled.",
      "Copy any reply, or tap Regenerate under the last reply to ask again.",
      "Very long chats send only the most recent part that fits, so older messages may not be included in a new request." ] },
    { title: "Settings that matter", body: [
      "System prompt: standing instructions for every reply, for example 'Answer briefly and clearly.'",
      "Temperature: lower is steadier, higher is more varied. Max reply length limits how long one reply can be.",
      "Show key only reveals the key on screen so you can check it. Never share your API key with anyone." ] },
    { title: "App lock", body: [
      "Open Settings & API key, then App lock, to protect ChatForge with a PIN (4-8 digits) or a password (8+ characters).",
      "When app lock is on, stored chats and API keys are encrypted on the phone. ChatForge asks on launch and can auto-lock when hidden or after 1, 5, or 15 minutes. Use Lock now in the menu any time.",
      "There is no recovery if you forget the PIN or password; the only option is erasing the locked data. Export a backup first if you want a separate copy." ] },
    { title: "Your data and key safety", body: [
      "Your API key and chats stay in this app's private storage on your phone. ChatForge sends them only to the provider address you configured.",
      "Backups exported from Settings never contain API keys or provider addresses. Importing a backup keeps the keys and provider addresses already on this phone; a backup cannot redirect your key to another server.",
      "Plain HTTP is allowed only to localhost or your home network (for Ollama). Public providers must use HTTPS.",
      "Deleting the app deletes its chats and keys. Export a backup first if you want to keep them." ] },
    { title: "Troubleshooting", body: [
      "Key rejected: check for extra spaces, and confirm the key belongs to the selected provider.",
      "Model not found: load the model list in Settings and pick an exact name your key can use.",
      "Ollama unreachable: confirm both devices share Wi-Fi, Ollama is running, the address uses the computer's LAN IP (not 127.0.0.1, which means the phone itself), and the model is downloaded on the computer.",
      "Rate limit: your provider account is busy or out of quota. Wait and try again, or check your provider billing.",
      "A reply stopped midway: tap Regenerate, or send 'Continue'." ] },
    { title: "About, Pro, and contributors", body: [
      "ChatForge is a FORGE app by A.R.J. The free version is the complete chat app.",
      "No Pro checkout, sponsor page, or crypto payment is configured yet, so the app does not pretend one exists. When A.R.J publishes those details, they will appear here.",
      "Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors. A.R.J remains the owner; no credit is added without consent and verification." ] },
    { title: "Back button", body: [
      "Pressing Android Back on the main screen asks Stay or Exit before ChatForge closes.",
      "Inside the app, Back closes the open panel or returns to the previous screen immediately. Renaming a chat or folder, editing Settings, an unsent composer draft or attachments, and a streaming reply are all protected: Back asks before discarding or stopping them." ] }
  ];
})(typeof self !== "undefined" ? self : this);
