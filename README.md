# ChatForge

A light AI chat app for Android by **A.R.J**. Bring your own API key, attach photos and documents, and chat with streaming replies.

<!-- download-status:start -->
## Download

**Current version:** 1.1.3 (2026-12-26)

**Official downloads:** [GitHub Releases](https://github.com/ARJ-CODEX/chatforge/releases) (tag `v1.1.3`)

Version 1.1.3 is a native Android release by A.R.J. Download `ChatForge-1.1.3-android.apk` from the official GitHub Releases page above; it is signed with the A.R.J Android release key. There is no Web/PWA release.

### Verify before installing

- Download only from the official GitHub Releases page above.
- Verify the SHA-256 checksum of every downloaded asset against `SHA256SUMS` published with this release before installing or running it; checksum verification does not replace code signing.
- No Pro checkout is configured in this release, and no payment is taken in the app. To support A.R.J, use the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. The free version is complete.
- See [CHANGELOG.md](CHANGELOG.md) for version history and update notes. Back up or export your data before updating when the app provides an export option.
<!-- download-status:end -->

## Back button and exiting

Back inside ChatForge works immediately: it closes the open panel, sheet, or view and returns to the previous screen. Back on the main (root) screen does not exit silently; it asks **Stay** or **Exit** first. If unsaved changes or a running operation would be lost, the prompt says so clearly, and unsaved edits ask **Discard** or **Keep editing** instead of being lost silently.

## What it does

- Streaming chat with a clean, fast, phone-first interface
- Bring your own API key — no account, no built-in key, no middleman server
- Providers: OpenAI preset, OpenAI-compatible servers, Anthropic, Google Gemini, and Ollama on your own computer or home network
- Attach up to 5 files per message: photos, PDF files, and text documents (.txt, .md, .csv, .json, .log)
- Searchable conversation history with folders, pinning, renaming, Markdown export, and backup export/import
- Optional PIN or password app lock with encrypted on-device storage and auto-lock
- System prompt, temperature, and max reply length controls
- Model list loading and connection testing in Settings
- Complete in-app user guide

ChatForge is chat only. It has no coding, agent, or automation features.

## Privacy and key safety

Your API key and chats stay in the app's private storage on your phone. With app lock on, stored chats and keys are encrypted with a key derived from your PIN or password; there is no recovery if you forget it. They are sent only to the provider address you configure. Backups never contain API keys. Plain HTTP is allowed only to localhost or your home network (for Ollama); public providers must use HTTPS.

## Install

Download the Android APK from the GitHub Releases page and install it. ChatForge is Android-only.

## Documentation

See [GUIDE.md](GUIDE.md) for setup, providers, attachments, data safety, and troubleshooting. The same guide is available inside the app.

## License and contributors

Proprietary A.R.J License — see [LICENSE](LICENSE). Owner: A.R.J.

Verified bug reporters may opt in to be credited by name and GitHub profile as development contributors. A.R.J remains the owner; no credit is added without consent and verification. See [CONTRIBUTING.md](CONTRIBUTING.md) and [CONTRIBUTORS.md](CONTRIBUTORS.md).
