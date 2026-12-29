# Cairn — client/server contract

Everything a front-end module needs to know. The server is `server/` (Node ≥ 20, no dependencies); the client is
`web/` (vanilla ES modules, no build step, no framework). Read this file first, then the code of the foundation
modules it names (they are short and commented).

Run the whole app offline on mock providers (no keys, no network):

```
node tools/dev-mock.js 8787 /tmp/cairn-dev      # app on http://127.0.0.1:8787, mocks on :9787, mails in /tmp/cairn-dev/outbox/*.eml
```

Mock triggers (put them anywhere in a user message): default = a Markdown sample reply · `[[think]]` reasoning ·
`[[slow]]` 70 words slowly (≈10 s, good for stop/background tests) · `[[cut]]` reply cut off (Continue button) ·
`[[fail:429]]` / `[[fail:500]]` provider failure (→ `engines_busy` error) · words like *create / build / make / app / page / game /
создай / сделай* → a small 3-file project (`index.html`, `style.css`, `app.js`) · *change / fix / edit / add / update / измени / добавь*
in a chat that has a project → edits the heading · `[[bad-edit]]` → a failed edit and the automatic repair pass · *latest / news / price*
→ web search + sources `[1]`. Images/files get an "I can see N images / Attachments received" reply. Fish Audio TTS/ASR and web search are mocked too
(see `test/mock-servers.js`). Registration is open; confirming the e-mail address is mandatory (encrypted test messages in `<data>/outbox/*.eml` can be read locally with `DATA_DIR=/tmp/cairn-dev MAIL_TRANSPORT=file npm run admin -- read-mail NAME.eml`).

## 1. Files and who owns them

```
A1 app shell      web/index.html  js/main.js  js/views/{auth,shell,home}.js  css/app.css
A2 chat           js/views/{chat,composer,models}.js  css/chat.css
B1 project        js/views/project.js  js/views/shared.js  css/project.css
B2 attachments    js/attachments.js  css/attach.css
C1 voice          js/voice.js  css/voice.css
C2 settings/PWA   js/views/settings.js  js/notify.js  sw.js  manifest.webmanifest  favicon.svg  icons/*  css/settings.css
D  docs & tools   README.md  docs/*.md (except API.md)  tools/{doctor,admin}.js  package.json scripts
FOUNDATION (finished — do not rewrite; a small additive fix is allowed: re-Read the file right before editing and list it in your report)
js/api.js state.js ui.js i18n.js logo.js highlight.js markdown.js shared/protocol.js   css/base.css markdown.css
```

Never edit another owner's file; use the contracts in section 7. **Stubs with the right exports already exist** for every module that another owner imports
(`shell.js chat.js composer.js models.js project.js shared.js attachments.js voice.js notify.js settings.js`), and empty `css/*.css` placeholders exist, so the app
can be run at any moment: overwrite your own stubs with the real thing (keep the exported names and signatures).
`index.html` links all eight CSS files (base, markdown, app, chat, project, attach, voice, settings), so each owner's styles load by themselves.

## 2. Conventions

* Plain ES modules, relative imports with the `.js` extension. No npm packages, no CDN, no build. Works as static files.
* DOM is built with `h(tag, props, ...children)` from `ui.js` (text always goes through text nodes — never put user/model text into `innerHTML`).
* Strings: `register({ en: { 'area.key': '…' }, ru: { 'area.key': '…' } })` at the top of your module (area prefixes: A `auth. shell. chat. composer. models.`,
  B `project. attach. shared.`, C `voice. settings. notify.`), then `t('area.key', { n })`, `tn('key', n)` for plurals (`key.one/.few/.many/.other`).
  Re-render on language change: `onLang(fn)`. English is the default language; **every** user-visible string needs both `en` and `ru`.
* Styling: only the CSS variables and classes from `css/base.css` (`--bg --surface --surface-2 --surface-3 --text --text-2 --muted --border --border-strong --accent --accent-2 --accent-soft --accent-text --accent-ink --danger --success --warn --r-s/m/l/xl --shadow-1/2/3 --dur-1/2/3 --ease --spring --mono`;
  `.glass .btn .icon-btn .input .textarea .select .field .switch .segmented .chip .badge .progress .spinner .avatar .skeleton .menu* .modal* .toast* .logo`).
  No hard-coded colours except inside your own SVG artwork. One brand colour: terracotta (`--accent`). Light/dark are automatic (`prefers-color-scheme`) or forced with `data-theme`.
* Liquid Glass is the default look for buttons/bars/menus (`.glass`, `.btn`); it must degrade cleanly: `:root[data-glass="off"]` and `:root[data-perf="low"]` already neutralise `.glass/.btn/.menu/.modal/.toast` — for your own blurred surfaces add the same two selectors (flat surface, no `backdrop-filter`).
* Performance rules: animate only `transform`/`opacity`; never animate layout properties or `backdrop-filter`; no `will-change` except on elements that animate right now; passive listeners for scroll/touch; coalesce streaming updates with `rafThrottle`; long lists use `content-visibility: auto` + `contain-intrinsic-size`; avoid layout thrash (batch reads then writes); `prefers-reduced-motion` is handled globally in base.css (don't fight it).
* Responsive: mobile first, breakpoints 760px (phone → drawer/sheet layouts) and 1100px (wide → side-by-side panels). Use `100dvh`, `env(safe-area-inset-*)` (`--safe-t/b/l/r`), and `visualViewport` to keep the composer above the on-screen keyboard. Touch targets ≥ 40px.
* Accessibility: real `<button>`s, `aria-label`s on icon buttons (`iconButton()` does it), focus rings are global, dialogs via `openModal`, menus via `openMenu`.
* Icons: only `icon(name)` from `ui.js` (Lucide-style 24×24 strokes). Need a glyph that is missing? Add it from your own module with `registerIcons({ name: '<svg inner markup>' })` — don't edit the table in ui.js.
* Errors: catch API errors and show `toast(errorText(e), { type: 'error' })` (or `reportError(e)` from state.js). `e.code` is machine-readable (see §6).
* Never log secrets; there are none in the client (provider keys live only in the server's `.env`).

## 3. Foundation modules (read the source for details)

| module | exports (main ones) |
|---|---|
| `ui.js` | `h, svg, $, $$, clear, fragment, icon(name,{size,cls,stroke}), iconNames, fileIcon(kindOrMime,name), iconButton(name,{title,onclick,cls,size,glass}), button(label,{variant,icon,onclick}), switchEl({checked,onChange,label}), segmented({options,value,onChange}), spinner, avatarEl(user,size), field(label,input,{hint,error}), toast, openMenu(anchor,items,{align}), openModal({title,content,footer,size,dismissable,onClose}) → {el,body,foot,close,setTitle}, confirmDialog, promptDialog, copyText, debounce, throttle, rafThrottle, autosize(textarea,maxPx), isTouch, isMobile, sleep, store{get,set,del} (safe localStorage), saveAs(blobOrUrl,name)` |
| `i18n.js` | `register, t, tn, getLang, setLang, onLang, fmtNumber, fmtDate, fmtClock, fmtBytes, fmtDuration, dayBucket, errorText(e)` + shared keys `common.*`, `time.*`, `bucket.*`, `err.<code>` |
| `api.js` | `ApiError{status,code,message,extra}`, `api.get/post/put/patch/del/raw`, `request`, `upload(url, blob, {onProgress,signal})`, `urls.*` (file, fileText, avatar, projectFile, projectZip, export, shared, sharedFile, chatPath), `openRun(runId, handlers)`, `userStream(handlers)`, `startPresence/stopPresence/setPresenceChat(id)`, `onUnauthorized(fn)` |
| `state.js` | `S` (app state), `on/emit` (event bus), `settings(), setting(k), updateSettings(patch)`, `modelById, modelLabel, quotaView(modelId), setQuota, currentModelId(chat), currentEffort(modelId,chat)`, chats: `chatById, upsertChat, removeChat, setChats, refreshChats, isRunning, runIdOf`, `navigate(path,{replace}), parseRoute, setSidebar(open)`, session: `boot, signIn, signUp, signOut, applyPayload, mergeUser`, `applyAppearance`, `reportError(e)` |
| `logo.js` | `logo({size,animated,thinking,calm}) → <svg>` (`el.setThinking(bool)`), `wordmark({size,name,animated})`, `logoSvg({theme,size,bg,pad,radius})` string for icons |
| `markdown.js` | `new MarkdownView(el,{sources,marker}).set(text,{streaming})` (incremental), `renderMarkdown(text,{sources,marker}) → DocumentFragment`, `replyToCopyText(text)`, `stripMarkers(text)`, `parseBlocks` |
| `highlight.js` | `highlight(code, lang) → safe HTML string`, `normLang`, `canHighlight` (classes `t-k t-s t-c …` are coloured in markdown.css) |
| `shared/protocol.js` | `marker(kind,path,info)`, `MARKER_RE`, `parseReply`, `joinText(a,b)`, `liveDisplay(base, raw, {projectMode})`, `lineDiff(a,b) → {ops:[{t:' '|'+'|'-',s}],added,removed}`, `langOf(path)`, `normPath`, `countLines` |

### Event bus (`on(event, fn)` → unsubscribe, `emit(event, data)`)

State events (emitted by state.js): `user`, `settings(patch)`, `models`, `quota`, `chats({id,removed?})`, `chat:<id>(chat|null)`, `runs`, `run({chatId,runId,status:'started'|'finished',ok?})`, `route`, `stream('open'|'down')`, `signed-in(user)`, `signed-out({expired})`, `tick` (every 30 s), `sidebar(bool)`.

Cross-module events (emitted by the module named first):
* `project:open {chatId, path?, tab?}` — B's marker cards/diff links ask the chat view (A) to open the project panel.
* `project:changed {chatId, version}` — B after a manual edit / restore / import (A refreshes the file counter).
* `chat:reload {chatId}` — C after a live-voice conversation ended or any module that changed a chat behind A's back; A reloads that chat if it is open.
* `composer:fill {text, chatId?}` — anyone → A: put text into the composer (e.g. "ask about this file").

## 4. HTTP API

All endpoints are same-origin, JSON in/out. State-changing requests need header `X-Cairn: 1` (api.js adds it). The session is an HttpOnly cookie. Errors: HTTP status + `{ "error": { "code", "message", ...extra } }`.
`401` anywhere ⇒ api.js calls the `onUnauthorized` handler (→ sign-in screen).

### 4.1 Session and account

* `GET /api/session` (no auth needed) → **AppPayload** `{ app:{version,assistant,company,tagline}, user:null|User, models:[Model], previousModels:[Model], defaultModel, windowHours, quota:null|{[modelId]:Quota}, features:{tts,asr,mail,captcha,registration,minAge,maxUploadMb,push,paidFamilies,formats?,sandboxLanguages?}, vapidKey }`. Anonymous sessions have an empty archive. `paidFamilies` is empty if paid plans are disabled. The two optional arrays describe available export and execution tools for signed-in accounts.
* `User` = `{ id, username, email, emailVerified, pendingEmail, twoFactor, birth('YYYY-MM-DD'), role('owner'|'user'), createdAt, hasAvatar, avatarV, settings }`
* `settings` = `{ lang:'en'|'ru', theme:'auto'|'light'|'dark', glass:bool, chatBackground:bool, voiceId:string|null, voiceName, voiceSpeed:0.6–1.6, notifyPush:bool, notifySound:bool, model:string, effort:'auto'|'low'|'medium'|'high'|'max', autoSearch:bool, perf:'auto'|'on'|'off', voiceAutoSend:bool, enterSends:'auto'|'on'|'off' }` (`perf:'on'` = reduced effects, `'off'` = full effects; `enterSends:'auto'` = Enter sends on desktop, newline on touch screens)
* `Model` = `{ id:'quartz-1.8', family, name:'Quartz', version:'1.8', label:'Quartz 1.8', tier:1–4, mohs, tagline:{en,ru}, about:{en,ru}, efforts:['auto','low',…], defaultEffort, limit (messages per window), vision:bool, configured:bool (a provider key exists on the server), access:{ locked:bool, plan:string|null } (locked = needs a paid plan this account has not got; plan = the cheapest plan that opens it) }` — `tagline`/`about` are objects: use `m.tagline[getLang()]`.
* `Quota` = `{ model, limit, used, remaining, resetsAt:ms|null, windowMs }`. A fixed window (5 h by default) starts at the first charge for this account and family. All chats and generations share it. Each ID in the response keeps its own `model` field. Do not sum these aliases. `setQuota` mirrors a streamed update across the family. `quotaView` handles an expired window.
* `POST /api/auth/captcha {purpose,lang?}` → `{id,image,audio}`. Use `register`, `forgot` or `login`. The image is a local PNG data URL. Audio is base64-encoded PCM WAV in `ru` or `en` (default). Preserve the HTTP-only `cairn_captcha` cookie and send `captcha:{id,answer}` with the corresponding action. Each challenge is bound to the browser, IP address and action. It expires after three minutes and is single use. Refresh invalidates the previous challenge for the same action. `features.captcha` is `auto` (register, forgot, and login after three failures), `always` or `off`. Request a fresh challenge on `captcha_required` or `captcha_invalid`.
* `POST /api/auth/register {username,password,email,birth,lang,captcha?}` → `{…AppPayload, codeMail}` (signed in, but `user.emailVerified` is `false` until the code from the e-mail is entered). `codeMail` says what happened to the confirmation code: `'sent'` | `'off'` (this server has no mail settings) | `'limit'` (mail limits reached) | `'failed'` (the mail server refused; the reason is in the server log). Show it: the code is only ever e-mailed. Errors: `bad_username bad_email weak_password bad_birth too_young username_taken email_taken registration_closed rate_limited`.
* **Until the address is confirmed**, every route answers `403 email_unverified` except these: `GET /api/session`, `GET`/`PATCH`/`DELETE /api/me`, `PATCH /api/me/settings`, `POST /api/auth/verify`, `POST /api/auth/verify/resend`, `POST /api/auth/logout` (and the public ones: health, login, register, forgot/reset, shared pages). A route added later is closed to unconfirmed accounts unless it is marked `{ unverified: true }` in `server/routes/account.js`. The client shows the confirmation screen whenever `user.emailVerified` is false (`mountVerify` in `web/js/views/auth.js`).
* `POST /api/auth/login {username (or e-mail), password, factor?, captcha?}` → AppPayload. `403 factor_required` means retry with the password and an authenticator or recovery code. A session is issued only after verification. Errors include `bad_credentials bad_factor locked rate_limited`.
* `POST /api/me/2fa/setup {password}` → `{secret,recoveryCodes}`, shown once. A verified account and current session are required. The setup lasts ten minutes. `POST /api/me/2fa {action:'enable',code}` confirms a TOTP. `{action:'disable',password,code}` also accepts an unused recovery code. Both return `{user}` and revoke other sessions. Password resets preserve the second factor.
* `POST /api/auth/logout` · `POST /api/auth/forgot {identifier,captcha?}` → `{ok, mailReady}` (always the same answer) · `POST /api/auth/reset {identifier, code, password}` → `{ok}` (error `bad_code`).
* `POST /api/auth/verify {code}` → `{user}` (errors `bad_code`; five wrong codes void it) · `POST /api/auth/verify/resend` → `{ok}` (errors `too_soon`, `mail_off` 503, `mail_limit` 429, `mail_failed` 502: a code that could not be sent does not use up the 45 s pause). Codes are sent at once, without retries.
* `PATCH /api/me {username?, email?, birth?, password?}` → `{user}` (changing the e-mail needs the current `password` and sends a code to the new address; `pendingEmail` is set until `/api/auth/verify`; the same errors as `resend` if the code cannot be sent, and then the address is left unchanged). An unconfirmed account uses this to correct a mistyped address.
* `PUT /api/me/password {current, next}` · `PATCH /api/me/settings {…partial settings}` → `{settings}` · `DELETE /api/me {password}` (deletes everything).
* `POST /api/me/avatar` raw image body (PNG/JPEG/WebP, ≤ 800 KB; resize to ~256 px on the client first), `DELETE /api/me/avatar`, `GET /api/me/avatar?v=<avatarV>` (immutable cache).
* `GET /api/me/sessions` → `{sessions:[{id,current,ua,ip,createdAt,lastSeen}]}` · `POST /api/me/sessions/revoke-others`.
* `GET /api/models` → `{models, previousModels, billing, quota}`. `AppPayload` also carries `billing` (below).
* **Paid plans** (docs/BILLING.md). `Billing` = `{ enabled:false }` while the server has no payment bot, otherwise `{ enabled, bot, currency:'XTR', owner:bool, recurring:bool, plans:[{id,name,unlocks:[family],tagline:{en,ru},prices:{month,year},days:{month,year}}], families:['topaz','sapphire'], active:{family: untilMs | 0 | 'owner'}, locked:{family:bool}, sub:{plan,auto,until}|null }`.
  * `GET /api/billing` → `Billing`.
  * `POST /api/billing/orders {plan, period:'month'|'year'}` → `201 {order:{id,plan,period,amount,days,recurring,status:'new'|'paid',createdAt,paidAt}, url}` — `url` is the `https://t.me/<bot>?start=o_<id>` link that opens the order in the bot (errors `bad_plan`, `billing_off`, `rate_limited`). The same request within an hour returns the same order.
  * `GET /api/billing/orders/:id` → `{order, billing}` (404 for another account's order) — the app polls it while the person pays.
  * `POST /api/billing/check` → `{credited, billing}` — asks Telegram for the bot's latest Stars transactions and credits any payment the webhook missed (errors `telegram_unreachable`, `rate_limited`).
  * `POST /api/telegram/webhook` — **Telegram only**: no session, no `X-Cairn` header; it must carry `X-Telegram-Bot-Api-Secret-Token`, otherwise 401 (404 while billing is off). Answers `200 {ok:true}`, or the Bot API call to perform (the pre-checkout answer travels in this response).
  * A model the account has not paid for is refused when a message is sent: `402 plan_required` with `{model, family, plan}`; no quota is used.

### 4.2 Chats

* `GET /api/chats` → `{chats:[Chat]}`; `Chat` = `{ id, title ('' until named), createdAt, updatedAt, pinned, model, effort, project:bool, running:bool, unread:bool, shared:bool, count }`
* `POST /api/chats {title?, model?, effort?}` → `{chat}` (201). Normally create lazily: the first `POST …/messages` needs an existing chat, so create it right before sending.
* `GET /api/chats/:id` → `{ chat, messages:[Message], run:{id}|null, project:{version,files:[ProjectFile]}|null }` (clears `unread`). `run` ≠ null ⇒ a reply is being produced: attach with `openRun(run.id)`.
* `PATCH /api/chats/:id {title?, pinned?}` → `{chat}` · `DELETE /api/chats/:id` → `{ok}` (also deletes the project and attachments).
* `POST /api/chats/:id/share` accepts `{snapshot?,days?,ids?}`. Each request issues a new token. `DELETE /api/chats/:id/share` revokes it.
* `GET /api/chats/:id/export` → Markdown download.
* Messages: `Message` =
  * user: `{ id, role:'user', at, text, attachments:[FileMeta], voice?:true, edited?:true, editedAt? }`
  * Assistant messages include `id, role, at, text, status, model, effort, route, usage, sources, stages, checks, project, truncated` when available. Private provider reasoning is omitted.
  * `text` contains Markdown; file operations appear as one-line markers `⟦cairn|<kind>|<path>|<info>⟧` on their own line (kinds: `created updated unchanged edited deleted moved failed` for finished operations, `writing` while streaming, `write edit delete move` for unapplied previews). `markdown.js` turns them into `opts.marker({kind,path,info,streaming})` elements (B's `markerCard`). `info` = line count / change summary / error text.

### 4.3 Sending, runs and live events

* `POST /api/chats/:id/messages {text, attachments:[fileId], model?, effort?, voice?, tz?, autoSearch?}` → 201 `{ userMessage, assistant, runId, quota, chat }`. `tz` = `Intl.DateTimeFormat().resolvedOptions().timeZone`. `voice:true` = the text came from speech (the reply will be short and spoken-style). Errors: `limit` (429, extra `{model, resetsAt, limit}`), `busy` (409: a run is active in this chat), `empty`, `bad_attachment`, `too_large`, `rate_limited`.
* `POST /api/chats/:id/messages/:mid/edit` preserves the current thread and project in a separate branch. The new response includes `branch` and `branches`.
* `POST /api/chats/:id/regenerate` creates an alternative branch with its own project.
* `GET /api/runs/:runId/events` — **SSE**, attach any time, any number of times. First event is always `snapshot`, then live events, then `done` and the stream closes. `openRun()` handles reconnects.
  * `snapshot` includes `seq, runId, chatId, msgId, status, phase, base, raw, stages, reasoningMs, sources, query, route, effort, search, projectMode, startedAt, model`.
  * `plan`, `phase`, `status`, `route`, `sources`, `text` and `pass` update the interface. `done` carries the final message. Inspect its `status` to distinguish success, interruption and stop.
  * `liveDisplay` hides in-progress batches. Only a complete, nonce-bound batch from the active run is eligible for a server commit.
* `POST /api/runs/:runId/stop` → `{ok}` (the partial reply is kept, `status:'stopped'`).
* `GET /api/stream` — **SSE** per account (multi-tab/device): `hello {running:[{chatId,runId}], quota}` · `chat Chat` (any change in the sidebar) · `chat-deleted {id}` · `run {chatId, runId, status:'started'|'finished', ok?}` · `quota Quota`. state.js already consumes it.
* `POST /api/presence {visible, chatId}` — api.js pings every 20 s; the server sends a push/Termux notification only when the user is away.

### 4.4 Files (attachments)

* `POST /api/files?name=<file name>&mime=<type>[&transcribe=1][&lang=ru][&group=<id>&at=<seconds>&label=<text>]` raw body → 201 `{file: FileMeta}`. Limit `features.maxUploadMb` (default 25 MB). Errors `too_large`, `storage_full`, `rate_limited`.
* `FileMeta` = `{ id, name, mime, size, kind:'image'|'video'|'audio'|'pdf'|'document'|'code'|'text'|'table'|'archive'|'binary'|…, w?, h?, chars?, truncated?, note?, importable?, transcript?, pages (count), group?, at?, label? }`
* Up to 20 logical attachments and 60 file IDs per message, including all video parts. Excess returns `400 too_many_parts` before quota reservation. Audio attachments may contain `[m:ss]` transcript segment starts when available. Voice input via `/api/asr` still returns plain speech.
* **Video**: the server never decodes video. The client extracts frames in the browser (canvas) and uploads them as images with the same `group` id (`at` = time in seconds, `label` = original video name, older clients send "00:12"), and — if the video has sound — also uploads the audio track as a 16 kHz mono WAV with `transcribe=1&group=<id>`; the server transcribes it and adds the transcript to the model context. The original video can be uploaded too (`kind:'video'`, never sent to the model) so the user can play it back in the chat. Messages store all of these in `attachments`; hide `group`ed images in the UI and show the video once.
* `GET /api/files/:id` (inline for safe image/video/audio/PDF types; Range supported; SVG only with `?as=img`) · `?download=1` forces a download · `GET /api/files/:id/text` → `{text,truncated,chars}` · `DELETE /api/files/:id`.
* ZIP archives (`kind:'archive'`, `importable:true`) can be imported as a project: `POST /api/chats/:id/project/import {fileId}`.

### 4.5 Project (code the assistant wrote in a chat)

* `GET /api/chats/:id/project` → `{ version, files:[ProjectFile], entry:'index.html'|null, history:[{ v, at, msgId, summary, changes:[{path, op:'create'|'update'|'delete'|'move', added?, removed?}] }] }` (the last 30 versions; `v` = version number after that change). `ProjectFile` = `{ path, size, binary, lines, lang }`.
* `GET /api/chats/:id/project/file?path=&v=` → `{ path,size,binary,lines,lang,content|null,version }`; `&raw=1` raw bytes inline (images), `&download=1`.
* `PUT /api/chats/:id/project/file {path, content}` (manual edit; creates the file) · `DELETE …/project/file?path=` · `POST …/project/move {from,to}` · `POST …/project/restore {version}` → all return the new `{version, files}` (restore returns the summary). While a run is active these return **409 `busy`**.
* `GET /api/chats/:id/project/diff?from=&to=[&path=]` → without `path`: `{from,to,files:[{path,op:'create'|'update'|'delete',added,removed}]}`; with `path`: `{path, ops:[{t,s}], added, removed}` (`binary:true` for binary files).
* `GET /api/chats/:id/project.zip` → download. `POST …/project/import {fileId}`.
* `POST /api/chats/:id/preview-token` → `{ token, url:'/preview/<token>/', entry, version }`. Load `url` in `<iframe src=… sandbox="allow-scripts allow-pointer-lock">` (**never** `allow-same-origin`). External requests, form submissions and modal dialogs are blocked. Ship dependencies as local files. Tokens are valid 12 h. The frame has no cookies; the page's relative URLs (`style.css`, `app.js`, `img/x.png`) resolve against the token URL. Reload the frame after the project version changes. The server injects a small shim into HTML pages that forwards `console.log/info/warn/error`, uncaught errors and unhandled promise rejections to the parent as `window.postMessage({ cairn: 'console', level: 'log'|'info'|'warn'|'error', text }, '*')` (check `event.source === iframe.contentWindow`; the frame's origin is opaque). It also makes `localStorage`/`sessionStorage`/`document.cookie` work (in memory) inside the sandbox.
* Shared (read-only) chats: `GET /api/shared/:token` → `{app, chat:{title,updatedAt}, messages (sanitised: no reasoning/internal fields), project:{version,files}|null}` · `GET /api/shared/:token/file?path=` → `{path, content}` · preview URL `/preview/s_<token>/` (no cookies/no login needed).

### 4.6 Voice

* `GET /api/voices` → `{ available:bool, voices:[{id,name,gender:'male'|'female'}], model }` — exactly the two voices of `config/voices.json` (one male, one female; the first is the default). `available:false` ⇒ no Fish key (or no valid voice configured): fall back to the browser's `speechSynthesis`.
* `POST /api/tts {text, voiceId?, speed?}` → `audio/mpeg` (cached on the server, `X-Cache: hit|miss`; max ~1800 characters per request — split long answers into sentence-sized chunks and queue them). `voiceId` only chooses between the two listed voices: any other well-formed id (e.g. one saved in the settings long ago) is spoken by the first voice, a malformed one is `400 bad_voice`. Errors `tts_unavailable`, `tts_network`, `rate_limited`. Text may contain Markdown; the server strips it, but strip code blocks and file markers on the client (`stripMarkers`) and don't read code aloud.
* `POST /api/asr?lang=ru` raw audio body (`audio/webm`, `audio/mp4`, `audio/wav`… ≤ 24 MB) → `{text, language, provider}`. Errors `asr_unavailable`, `too_short`, `asr_failed`.

### 4.7 Push, health

* `GET /api/push/key` → `{key}` (VAPID public key, also in AppPayload.vapidKey) · `POST /api/push/subscribe {subscription}` · `POST /api/push/unsubscribe {endpoint}` · `POST /api/push/test` → `{sent, termux}`.
* Push payload (see `sw.js` contract in §7): `{ title, body, url:'/c/<chatId>', tag:'chat-<id>', ok:bool, silent:bool }`.
* `GET /api/health` → `{ok,version,…}` · `GET /api/health/full` (owner only; includes `billing:{enabled,bot,adminSet,subscribers,charges,stars}`).
* Account stream events (`GET /api/stream`): `hello`, `chat`, `chat-deleted`, `run`, `quota`, **`billing`** (data = `Billing`; sent when a payment, refund or grant changes the account's plan).

## 5. Reply rendering rules (chat view)

1. A running assistant message is rendered from live state: `shown = liveDisplay(base, raw, { projectMode })` (`projectMode` comes from the `plan`/`snapshot` event). Feed it to `MarkdownView.set(shown, {streaming:true})` at most once per animation frame; only the running message is touched, never the whole list.
2. Use `stages`, `phase` and `checks` for work progress. Do not display private reasoning.
3. When `done` arrives: replace local state with `message`; update the chat row via the `chat` object; update quota via `setQuota(quota)`.
4. If the user scrolls up during streaming, stop auto-scrolling and show a "↓" jump button; resume when they return to the bottom.
5. Show errors from `message.error` inline under the partial text: `limit`, `engines_busy` (with Retry and "Try another model"), `not_configured`, `interrupted`/`truncated` (with **Continue**), `provider_error`. A `stopped` reply also offers Continue.
6. Message actions — user: Copy, Edit (inline editor → `/edit`). Assistant: Copy (`replyToCopyText`), Read aloud (voice.js `speak`), Regenerate (last reply only), Info (model, effort, search, sources, time, reasoning text). Selecting/copying text by hand must work everywhere (no `user-select: none` on content).

## 6. Error codes the UI must handle (all have `err.<code>` strings in i18n.js)

`network unauthorized forbidden not_found rate_limited too_large storage_full internal bad_credentials locked weak_password bad_username username_taken email_taken bad_email bad_birth too_young bad_code too_soon registration_closed limit busy engines_busy not_configured interrupted tts_unavailable asr_unavailable empty bad_attachment plan_required billing_off bad_plan telegram_unreachable`. Unknown codes: show `e.message`.

## 7. Module contracts (exports that other owners rely on)

### A1 — app shell
* `main.js`: imports every view (so their `register()` calls run), `await boot()`, then renders by `S.route` (`home` | `chat` | `shared`) and by sign-in state: `views/auth.js` when signed out; otherwise the shell with `home` or `chat` inside `shell.content`; `mountShared(root, token)` for `/s/<token>` (works signed out, no shell). Reacts to `route`, `signed-in`, `signed-out`. Calls `initNotifications()` (C2) after sign-in and `setPresenceChat(id)` when the open chat changes. Shows a small "reconnecting…" pill when `S.stream === 'down'`. Registers the service worker through `notify.js`. Global shortcuts: `Ctrl/⌘+K` focus chat search, `Ctrl/⌘+Shift+O` new chat, `Esc` closes the topmost popover.
* `views/auth.js` `mountAuth(root)` → `{destroy()}`: sign in / create account (username, password, e-mail, date of birth) / forgot password (identifier → e-mail code + new password) screens; EN/RU switch (`updateSettings({lang})` works signed-out too); inline server-error mapping; password show/hide. Also exports `openVerifyEmail()` (modal: enter the 6-digit code, resend) used by the "confirm your e-mail" banner and by Settings (C2).
* `views/shell.js`
  ```js
  export function mountShell(root) → shell
  export function getShell() → shell | null
  shell = { content: HTMLElement,            // main column where home/chat mount
            setTopbar({ title?, actions?: HTMLElement[], chatId?: string|null }),   // chat view: sets extra buttons (e.g. project button) and chatId (enables the ⋯ chat menu); home: chatId null
            openSidebar(), closeSidebar(), toggleSidebar(), destroy() }
  ```
  Sidebar: logo + new chat, search, chat list grouped (Pinned, Today, Yesterday, Previous 7 days, Previous 30 days, Older), per-row indicators (running spinner, unread dot, shared, project) and a ⋯ menu (Rename / Pin / Share / Delete), footer with avatar + username + quota summary + settings button (`openSettings()`), e-mail confirmation banner. Top bar: hamburger top-left, title, extra actions, ⋯ top-right with Rename / Pin·Unpin / Share / Export / Delete. Desktop: collapsible sidebar (remembered); phone: drawer with backdrop and swipe.
* `views/home.js` `mountHome(slot)` → `{destroy()}`: small animated logo + time-of-day greeting with the user's name, **no prompt suggestions**, the composer (A2) below; sending calls `startNewChat()` (A2).

### A2 — chat
```js
// views/chat.js
export function mountChat(slot, chatId) → { destroy() }          // loads GET /api/chats/:id, renders messages, attaches to a running run, hosts the project panel (B1) and the composer
export async function startNewChat({ text, attachments /* ids */, model, effort, voice }) → Promise<void>   // POST /api/chats, POST …/messages, then navigate('/c/<id>'); toasts errors (limit → explains the reset time); used by home.js
// views/composer.js
export function createComposer({ chatId /* null on home */, getChat, onSend({ text, attachments, model, effort, voice }), onStop(), isRunning(), placeholder?, autofocus? })
  → { el, focus(), setText(t), getText(), setRunning(bool), setDisabled(reasonText|null), refresh(), destroy() }
// views/models.js
export function createModelPicker({ getChat, onChange({ model, effort }) }) → { el, refresh(), destroy() }
```
Local commands (`js/commands.js`, `js/timers.js`) are recognized on direct submission without attachments and after speech recognition. They never come from assistant responses, edits or attachment content. They do not create chats or reserve quota. Timer deadlines and pause state live in per-account localStorage in this browser. Check on mount and visibility changes. Background delivery depends on the page running. Theme changes use the existing settings route. Navigation is limited to the regular composer. The `chatBackground` account setting defaults to true. A new chat shows the landscape only until its first message. A failed submission restores it.

CairnApp 1.2+ recognizes English and Russian alarm, system timer and settings requests. A reserved `cairn-device:` prompt carries a fixed action name, optionally with a local 24-hour time or a duration in seconds. Android validates the page, foreground state and command, then shows a native confirmation. Only an explicit positive response launches a predefined Clock or Settings intent. The result is `opened`, `cancelled` or `failed`. The client cannot verify whether the clock actually started. A plain timer remains local in every client.

When a family first enables 1.8, its 1.7 default for new chats moves to 1.8 once. Existing chat selections and historical IDs remain unchanged. Current and archived profiles share the latest active quota window per family. Limits use the 1.8 environment override with fallbacks to 1.7 and 1.6.

An `optIn` channel in `features.channels` is off unless explicitly listed in `settings.providers`. Null authorises the original channels only. When the user first enables an optional channel, include `confirmOptional: true` with the updated `providers` list. Older clients that preselect every channel cannot grant a new permission by accident. A successful `PATCH /api/me/settings` that includes `providers` returns refreshed `models` and `previousModels` alongside `settings`.

`createComposer`: auto-growing textarea, attach button (+ drag&drop/paste via `attachments.js`), **model selector + reasoning-effort control in the bottom row of the composer**, mic (voice message → `startVoiceMessage`), and a single fixed-size action button. It opens `openLiveVoice` for an empty draft, sends nonblank text or a ready attachment, and stops an active run. Disabling ASR only disables voice actions. Enter-to-send per `settings.enterSends`. Per-chat draft (via `store`). When the selected model has no messages left, sending a model request is disabled and the reason (reset countdown, "switch model") is shown. Selecting a model/effort stores it as the account default (`updateSettings`) and sends it with the next message. `chat.js` listens to `voice:speaking`, `project:open`, `chat:reload`, `composer:fill`, `run`/`chat:<id>` (a run started or finished elsewhere → reload), and calls `panel.update(...)`/`panel.setRunning(...)`.

Native text selection temporarily defers rendering in the selected reply. The stream continues and the latest snapshot renders when the selection clears. The user message action **Select text** opens a read-only view of the complete message and copies the selected range without changing the draft.

`createModelPicker`: chip "Quartz 1.8 ▾" → popover (bottom sheet on phones) with the four models (name, tagline, tier gems, remaining/limit + progress + reset countdown refreshed on `tick`, "no key on server" when `!configured`) and the effort control limited to `model.efforts`.

### B1 — project
```js
// views/project.js
export function markerCard({ kind, path, info, streaming, chatId }) → HTMLElement   // one file-operation line in a reply: icon, path, "created · 42 lines"/"edited · 2 changes", spinner while writing, error style for failed; click → emit('project:open', { chatId, path })
export function createProjectPanel({ chatId, onClose, mode /* 'owner' (default) | 'shared' */, token /* shared */ }) → {
  el, open({ path?, tab? }), close(), toggle(), isOpen(),     // tab: 'preview' | 'code' | 'changes' | 'history'
  update({ version, files }), setRunning(bool), destroy()
}
// views/shared.js
export function mountShared(root, token) → { destroy() }      // public read-only page for /s/<token>: header (wordmark, title, "Open Cairn" link), the conversation rendered with markdown.js (markers → markerCard in shared mode), project panel in 'shared' mode (read-only code + live preview)
```
The panel: tabs Preview / Code / Changes / History; file tree (folders, icons, sizes, search), code view with line numbers (use `highlight.js`; virtualise or chunk big files), image/binary viewer, manual edit (owner mode) with Save → `PUT`, create/rename/delete file, device-size preview switcher (phone/tablet/desktop), reload, open-in-new-tab, console output from the preview (`postMessage` shim), diff between versions (`lineDiff`/`/project/diff`), version history with restore, **Download ZIP**, copy file, download file. Large files (thousands of lines) must stay smooth. While `setRunning(true)`: "Updating…" and manual edits disabled. After a run finished `update()` is called and the preview reloads.

### B2 — attachments
```js
// attachments.js
export function createAttachments({ getChatId, onChange }) → { el, pick(kind?: 'any'|'image'|'camera'), add(fileList), ids(), items(), busy(), clear(), restore(fileMetas), destroy() }
export function installDropZone(el, attachments)            // drag-over highlight, drop and paste of images/files on `el`
export function attachmentChips(fileMetas, { chatId }) → HTMLElement   // attachments inside a sent user message (thumbnail grid with lightbox, one chip per video/file, hides grouped frames)
export function openFilePreview(fileMeta, { chatId })       // lightbox/viewer for one attachment (image zoom, video/audio player, PDF/text viewer)
```
Client-side processing: images are downscaled (long side ≤ 2048, JPEG/WebP re-encode when large, EXIF orientation respected, GIF/SVG untouched); videos → up to 12 representative frames (scene-aware sampling) uploaded as images with `group/at/label` + the audio track as 16 kHz mono WAV with `transcribe=1` + (optionally) the original video; audio files → `transcribe=1`; everything else uploaded as is. Per-file progress, cancel, retry, thumbnails, size/type validation against `features.maxUploadMb`, many files at once, files > 10 KB of text are fine. The tray hides itself when empty; `busy()` is true while anything uploads.

### C1 — voice
```js
// voice.js
export function speak({ id, text, lang? }, { onState? }) → Promise<void>   // read one reply aloud; same id again = stop. Splits into sentence chunks, prefetches /api/tts ahead of playback, falls back to speechSynthesis when features.tts is false or a call fails. Strips markdown/code/markers. Emits 'voice:speaking' { id|null }.
export function stopSpeaking(); export const speakingId = () => string|null;
export function startVoiceMessage({ host, onText(text, { auto }), onClose }) → { stop(), cancel() }   // recorder UI inside `host` (level meter/waveform, timer, cancel/finish); MediaRecorder → POST /api/asr; then onText. auto = settings.voiceAutoSend
export function openLiveVoice({ chatId /* null → creates one */, model, effort, onClose }) → { close() }   // full-screen live conversation: voice-activity detection, listen → think → speak, barge-in, mute, end; sends with voice:true, follows the run, speaks while text streams; emits 'chat:reload'
```
### C2 — settings, notifications, PWA
```js
// views/settings.js
export function openSettings({ tab? }) → { close() }   // 'profile' | 'plan' (only while the server sells plans) | 'appearance' | 'chat' | 'voice' | 'notifications' | 'security' | 'about'
// views/billing.js
export function openPlans({ family?, model?, onUnlocked? }) → { close() } | null   // the plans sheet: choose → pay in Telegram → waits for the confirmation by itself
// notify.js
export function initNotifications(); export function pushSupported(); export function pushState(); export async function enablePush(); export async function disablePush(); export async function sendTestPush()
```
`pwa.js` (`startServiceWorker()`) registers `sw.js` for everyone, including the Android app. `initNotifications()` re-syncs the push subscription when enabled, shows a title badge ("(1) …") + optional sound when a background run finishes while the tab is hidden, and offers notifications once (non-blocking toast) the first time a run starts. `sw.js`: the app shell kept as one complete cache per release — the server writes the build id and the file lists into the worker it sends (`server/lib/shell.js`), so a repeat start needs no network round trips and the app opens offline; a new release downloads in the background and takes over when the app is out of sight (or when the person taps "Update"); `/api/` and `/preview/` are never cached; push display, click → focus/open `data.url`. `early.js` (in `<head>`) starts `/api/session` and `/api/chats` before the scripts have loaded, and `api.js` hands the answers to the app. **The Android app** has no Web Push: the page prints one-way notes to the console (`cairn:theme:light|dark`, `cairn:notify:ask`, `cairn:notify:ask!`, `cairn:reply:{"t","b"}`), which `MainActivity` reads only from scripts under `/js/`; there is still no JavaScript bridge (docs/ANDROID.md). PWA: `manifest.webmanifest`, `favicon.svg`, `icons/icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png` (render from `logoSvg()` with Playwright).

### D — docs and tools
`README.md`, `docs/{TERMUX,PROVIDERS,MODELS,TUNING,VOICE,TROUBLESHOOTING}.md`, `tools/doctor.js` (checks keys/models/mail/Fish/search/tools), `tools/admin.js` (users, limits, passwords), package.json scripts. Everything verified against the real code and (where possible) the mock stack.

## 8. Product requirements the UI must satisfy

English UI by default with an EN/RU switch (replies follow the user's language — that is the server's job). Claude-like calm style, no copying of Claude's artwork or wording. Home: small animated logo + greeting, no prompt chips. Hamburger top-left opens the chat sidebar; three-dots top-right opens Rename / Pin / Share / Delete (+ Export). Messages can be selected and copied; own messages can be edited; replies can be copied, read aloud, regenerated, and show reasoning/info. Quota per model is visible and a model with no messages left is blocked for **all** chats until the window resets (shown with a countdown). Work continues on the server when the tab is closed; reopening restores the state (`GET /api/chats/:id` → `run`). Liquid Glass buttons are on by default and switchable in Settings → Appearance (also performance mode). Everything must work on a phone (Chrome Android, via Termux on the same device) and on desktop.

## 1.4.0 compatibility notes

- The original raw export is unchanged. For WebView, `POST /api/documents` also accepts `{format,body,chatId,fileId?,delivery:"link"}`. HTTP 201 returns `{url,name,size,expires}`. The same signed-in session may fetch `GET /api/documents/:ticket` for 15 minutes. Expiry is in Unix milliseconds. The server keeps a bounded in-memory copy and clears it on logout or restart.
- ZIP, individual file and document downloads send an ASCII `filename` fallback and UTF-8 `filename*`. Shared text files also accept `&download=1` under the same share permissions. A historical file download can include `v` and `branch` to avoid opening a different branch.
- An inline undo posts `{version,expected,branch,messageId}` to `/api/chats/:id/project/restore`. The server checks ownership of the entire revision range, the active branch and the current version. A stale card gets HTTP 409. Restoring version zero creates an empty new revision. The explicit history operation still accepts `{version}`.

## 1.3.0 extensions

* `GET /api/history?q=...` searches message text in active and archived threads. Results contain `id, mid, branch, title, text`. Temporary chats are excluded.
* `POST /api/chats` also accepts `workspace` or `temporary:true`. `PATCH /api/chats/:id` can change the workspace.
* `POST /api/chats/:id/branches/:branch` activates a stored alternative. Fetch the chat and its project again afterwards.
* Send `requestId` with new messages for last-turn idempotence. Send `branch` on requests and `version` plus `branch` on manual file PUTs for conflict detection.
* `GET /api/capabilities` reports `formats, sandboxLanguages, semanticAvailable, ocr`. `POST /api/documents` takes `{format,body,fileId?}` and returns document bytes.
* `POST /api/tools/execute` accepts `{language,source}`. `POST /api/tools/:name` accepts `{}` for discovery and `{tool,args}` for a configured MCP server. Only the owner can call these endpoints.
* For defaults and dependencies see [the setup guide](SETUP-1.3.0.md).
