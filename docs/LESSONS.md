# ChatForge lessons learned

By A.R.J. Recorded so later apps reuse them.

- **Provider APIs from a WebView need a native bridge.** A page loaded from
  `file:///android_asset/` has an opaque origin; provider CORS rules and
  Android cleartext policy make direct `fetch` unreliable, and local Ollama
  over LAN HTTP is blocked. ChatForge runs requests in the Android shell
  (streaming, cancellable) and keeps `fetch` only as a non-Android fallback.
  HTTPS is allowed to any host; plain HTTP only to localhost/private LAN,
  enforced in both JavaScript (`validateBaseUrl`) and Java
  (`isPrivateHost`), so neither layer alone can be bypassed.
- **API keys:** stored only in app-private storage, sent only to the
  configured provider, never exported in backups (tested), never logged
  natively, and redacted from provider error text shown to the user.
- **No lambdas with the android.jar bootclasspath.** `javac -source 8
  -bootclasspath android.jar` fails on lambdas (`LambdaMetafactory`
  missing). Use anonymous `Runnable` classes in the shell.
- **d8 synthetic classes are real dex classes.** Try-with-resources makes d8
  emit `MainActivity$$ExternalSyntheticBackport0`. The dex-completeness
  assertion must require every compiled class to be present and allow only
  `$$` synthetic extras — never exact equality.
- **Inline styles violate `style-src 'self'`.** The browser smoke test caught
  three template `style=` attributes. All styling lives in `style.css`.
- **Streaming smoothness:** update only the reply bubble, throttled with
  `requestAnimationFrame`; a full message-list re-render per token janks on
  long chats.
- **Rust deferred with measurements** — see `docs/RUST_ASSESSMENT.md`.
  JavaScript parsing costs ~1.2 µs per streamed delta, far below the frame
  budget; revisit only for heavy local parsing.
- **Attachments:** photos are resized on-device (max 1568 px JPEG) before
  storage/sending; text documents are sent as text; PDFs go only to
  providers that accept them, with a clear error for Ollama.
- **Import is a key-redirect attack surface (MiniMax review).** Stripping
  imported API keys is not enough: if import keeps the phone's keys but
  accepts the backup's provider base URL, the next request sends the kept
  key to the backup author's server. Backups now contain neither keys nor
  provider addresses, import discards both, and the app preserves the
  phone's existing key+address pairs.
- **Attribute injection via stored data.** IDs and attachment dataUrls from
  storage/import were interpolated into HTML attributes; a quote in either
  breaks out. IDs are now restricted to a safe charset at normalization,
  dataUrls must match a strict base64 image/PDF pattern with kind/mime
  consistency (mime derived from the dataUrl), and rendering escapes both.
- **Redaction must know the actual keys.** Pattern-only redaction misses
  custom provider keys echoed in errors. Error paths now redact the exact
  configured keys plus generic header/query/JSON secret shapes.
- **Quota fallback must mutate state, oldest-first.** Stripping attachments
  only in a serialized copy leaves memory and storage disagreeing and
  retries the same failure forever; stripping all at once loses the newest
  photo too. Strip oldest payloads in batches until the write fits.
- **Per-request transport context.** Settings connection tests must never
  share the chat streaming variable: Stop would cancel the wrong request
  and cleanup could null a live reply. One transport, explicit ctx.
- **Timers must own their DOM.** A sheet close timer that clears the whole
  sheet root wipes a sheet opened during the close animation. Capture the
  element, clear the timer on reopen, remove only if still connected.
  Same for the drawer scrim.
- **Re-render animation + smooth scroll = jank.** Animating every message
  on each innerHTML rebuild and `scroll-behavior:smooth` fighting
  streaming scroll updates both hurt smoothness; animate only newly seen
  rows/messages and scroll instantly during streaming.
- **Review packages must include referenced binary assets** (icons), or
  the reviewer cannot verify them and the packaged app renders broken.
- **App lock must encrypt, not just hide.** A PIN screen over plaintext
  localStorage is cosmetic. ChatForge derives an AES-GCM key from the
  PIN/password with PBKDF2-HMAC-SHA-256 (210,000 iterations, random salt,
  random IV per write) and stores only ciphertext; wrong secrets fail GCM
  authentication. Locking clears rendered chats and in-memory state, failed
  attempts back off, and forgotten secrets have no recovery by design.
- **Async encrypted saves can lose the last write.** Plain storage must stay
  synchronous for reload/pagehide durability; only encrypted writes queue
  through WebCrypto, and Lock now awaits the queue before clearing state.
  A browser test caught this race when persistence broke after adding lock.
- **Preset vs compatible providers need migration.** Splitting an OpenAI
  preset from custom OpenAI-compatible servers must move a legacy custom
  base URL/key to the compatible slot, or existing users lose their setup;
  the preset address itself is forced to the official endpoint.
- **Folders are references, not containers.** Conversations carry a
  validated `folderId`; deleting a folder unfiles its chats, orphan IDs are
  cleaned at normalization, and folders travel in backups (still no keys).

- **Back law (2026-12-17).** Root Back must ask Stay/Exit; internal Back is immediate unless unsaved data or a running operation would be lost, then Discard/Keep editing. The Android shell asks the page (`window.__arjBack()`) before any WebView history step, because history-first Back silently discarded dirty sheets in ChatForge. The page tracks form edits against their focus-time values (autosave/search/composer surfaces excluded per app) and exits only through the native `exitApp` bridge after the user chooses Exit; if the page cannot answer, the shell shows a native Stay/Exit dialog instead of finishing silently.

- **Maskable icons are full-bleed, artwork in the safe zone (2026-12-17).**
  ChatForge's maskable icon was a copy of the plain icon (frame 0.910 of
  the canvas, transparent corners), so circle/squircle launcher masks
  cropped the gold frame. It is now full-bleed opaque glossy black
  (#0b0b0f) with the unchanged artwork scaled into the central 66/108
  safe zone (312/512). Alpha alone cannot test this — full-bleed alpha
  is 1.000 — so the regression test measures the artwork frame as
  pixels differing from the background, plus opaque corners and zero
  near-white pixels. The manifest also gained
  `android:roundIcon="@mipmap/ic_launcher_round"` with a circular-masked
  192 px mipmap; without it round launchers fell back to cropping the
  square icon. Checked under circle/squircle/rounded masks at
  96/64/48/32 px. Real-phone launcher rendering remains untested here.
