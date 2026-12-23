# ChatForge User Guide

**Current version:** 1.1.1 (2026-12-23) · **Official downloads:** [GitHub Releases](https://github.com/ARJ-CODEX/chatforge/releases) (tag `v1.1.1`)

ChatForge is a light AI chat app for Android by A.R.J. It uses your own API key; there is no account and no built-in key.

Official GitHub: https://github.com/ARJ-CODEX/chatforge

## Start in one minute

1. Open **Settings & API key**, choose your provider, paste your own API key, and check the model name.
2. Tap **Test connection**. If it succeeds, close Settings and send your first message.
3. Your provider bills your own key for the messages you send.

## Providers

- **OpenAI:** the official OpenAI preset. Paste your OpenAI API key and choose a model; the official API address is already set.
- **OpenAI-compatible:** any server that speaks the OpenAI Chat Completions API. Set its base URL (ending in `/v1` for most providers) and model name.
- **Anthropic:** paste an Anthropic API key and a Claude model name.
- **Google Gemini:** paste a Gemini API key and a Gemini model name.
- **Ollama (local):** run Ollama on your computer, then enter its home-network address, for example `http://192.168.1.10:11434`, and a model you have downloaded there. Your phone and computer must be on the same Wi-Fi. Ollama must accept connections from other devices (set `OLLAMA_HOST=0.0.0.0` on the computer).

Use **Load models** in Settings to list models your key can access, then choose one from the Model field suggestions.

## Attach photos and documents

Tap **+** beside the message box and choose up to 5 files: photos (up to 1.8 MB), PDF files (up to 1.8 MB), or text documents (.txt, .md, .csv, .json, .log, up to 2 MB; long documents are truncated and marked).

- Photos are resized on the phone before sending, to save data and storage. The original file is not changed.
- Text documents are sent as text. PDF files are sent to providers that accept them; Ollama cannot read PDFs in ChatForge, so attach a text document there instead.
- Only attach files you are comfortable sending to your chosen provider.
- Attached files belong to the current chat. Switching to another chat or starting a new chat removes unsent attachments and tells you, so a file is never sent to the wrong chat.

## Chats and history

- **New chat** starts a fresh conversation. History is stored only on this phone.
- Search chats from the menu. Pin important chats, rename them, export one chat as Markdown, or delete it.
- Use folders to organize chats: tap **＋ Folder** in the menu, filter by folder, move a chat from its **⋯** menu, rename or delete folders from the folder manager. Deleting a folder keeps its chats in Unfiled.
- Copy any reply, or tap **Regenerate** under the last reply to ask again.
- Very long chats send only the most recent part that fits, so older messages may not be included in a new request.

## Settings that matter

- **System prompt:** standing instructions for every reply, for example "Answer briefly and clearly."
- **Temperature:** lower is steadier, higher is more varied.
- **Max reply length:** limits how long one reply can be.
- **Show key** only reveals the key on screen so you can check it. Never share your API key with anyone.

## App lock

Open **Settings & API key → App lock** to protect ChatForge with a PIN (6–8 digits; a shorter PIN set in an older version still unlocks) or a password (8+ characters). When app lock is on, stored chats and API keys are encrypted on the phone, ChatForge asks for the PIN or password on launch, and it can auto-lock when hidden or after 1, 5, or 15 minutes. Use **Lock now** in the menu any time.

There is no recovery if you forget the PIN or password. The only option is erasing the locked data. Export a backup before turning app lock on if you want a separate copy; backups never contain API keys.

## Your data and key safety

- Your API key and chats stay in this app's private storage on your phone. ChatForge sends them only to the provider address you configured.
- Backups exported from Settings never contain API keys or provider addresses. Importing a backup replaces chats and folders only: settings, keys, and provider addresses on this phone are kept, so a backup cannot redirect your key to another server. Anything over the on-phone limits is reported, not silently dropped.
- Plain HTTP is allowed only to localhost or a private home-network IP address (for Ollama); `.local` names and link-local addresses are not accepted, so use the computer's LAN IP. Public providers must use HTTPS. ChatForge blocks screenshots and hides its recent-apps preview.
- Deleting the app deletes its chats and keys. Export a backup first if you want to keep them.

## Troubleshooting

- **Key rejected:** check for extra spaces, and confirm the key belongs to the selected provider.
- **Model not found:** load the model list in Settings and pick an exact name your key can use.
- **Ollama unreachable:** confirm both devices share Wi-Fi, Ollama is running, the address uses the computer's LAN IP (not 127.0.0.1, which means the phone itself), and the model is downloaded on the computer.
- **Rate limit:** your provider account is busy or out of quota. Wait and try again, or check your provider billing.
- **A reply stopped midway:** tap Regenerate, or send "Continue".

## Platform notes

ChatForge is Android-only. It needs internet access to reach your provider, except when chatting with Ollama on your home network. No other permissions are requested; photos and documents are chosen through the system file picker.

## About, Pro, and contributors

ChatForge is a FORGE app by A.R.J. The free version is the complete chat app. No Pro checkout, sponsor page, or crypto payment is configured yet, so the app does not pretend one exists. When A.R.J publishes those details, they will appear in the app.

Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors. A.R.J remains the owner; no credit is added without consent and verification.

## Back button

Pressing Android Back on the main screen asks **Stay** or **Exit** before ChatForge closes. Inside the app, Back closes the open panel or returns to the previous screen immediately. Renaming a chat or folder, lock PIN or password fields, an unsent composer draft or attachments, and a streaming reply are all protected: Back asks before discarding or stopping them. Settings save automatically as you type, so there is nothing unsaved to discard there.
