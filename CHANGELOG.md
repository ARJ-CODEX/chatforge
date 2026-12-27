# Changelog

Official downloads: https://github.com/ARJ-CODEX/chatforge/releases

## 1.1.4 - 2026-12-27

- Removed the "By A.R.J" text from the app interface; the A.R.J link icons and © A.R.J remain.
- No Pro checkout is configured in this release, and no payment is taken in the app; to support A.R.J, use the coffee (donate) icon in the app or the official donate page: https://arj-donate.pages.dev. The free version is complete.

## 1.1.3 - 2026-12-26

- A.R.J link icons update: the three circular icons (GitHub, apps home, and coffee donate) now use the updated padded apps-home artwork so the whole A/J mark stays inside the circle, with © A.R.J and no year.
- No Pro checkout is configured in this release, and no payment is taken in the app. To support A.R.J, use the coffee icon in the app, which opens the official donate page: https://arj-donate.pages.dev. The free version is complete.

## 1.1.2 - 2026-12-24

- Back law: pressing Back on the main screen now asks Stay/Exit before closing; unsaved form edits ask Discard/Keep editing instead of being lost silently. Ordinary internal Back stays immediate.
- Attachment, conversation, and backup limits are aligned across save, export, and import, and anything dropped by a limit is reported instead of disappearing silently. Backup export and import share one size ceiling, so an exported backup can always be imported again.
- Android export reports its real outcome (saved, cancelled, failed, or too large) and removes partial files after a failed write.
- App-lock enable, change, and disable are transactional: a storage failure can no longer leave a half-applied lock, and damaged encrypted data is preserved and reported instead of being overwritten as empty.
- Import keeps the phone's own provider, model, and system-prompt settings, streamed replies are size-capped, and the Android build verifies that shipped assets match the current source.

## 1.1.1

- Back law: pressing Back on the main screen now asks Stay/Exit before closing; unsaved form edits (and running work where applicable) ask Discard/Keep editing instead of being lost silently. Ordinary internal Back stays immediate.

## 1.1.0

- OpenAI preset with the official API address, separate from custom OpenAI-compatible servers; existing custom servers migrate automatically.
- Conversation folders: create, rename, delete, filter, move chats, and start chats inside a folder.
- PIN or password app lock with animated unlock screen, auto-lock, failed-attempt delay, and AES-GCM encrypted on-device storage (PBKDF2-HMAC-SHA-256).

## 1.0.0

- First release: light Android AI chat by A.R.J.
- Bring your own API key: OpenAI-compatible, Anthropic, Google Gemini, and Ollama (local) providers with streaming replies.
- Photo, PDF, and text-document attachments (up to 5 per message), with on-device photo resizing.
- Searchable on-device history with pinning, renaming, Markdown export, and backup export/import (backups never contain API keys).
- System prompt, temperature, and max reply length controls; model loading and connection testing.
- Complete in-app user guide, FORGE visual identity, and polished motion with reduced-motion support.
