# Agents dashboard on the phone (Tailscale)

The served dashboard (`agentctl.sh dashboard --serve`, `127.0.0.1:47317`) can be opened from the phone through `tailscale serve`: HTTPS on `https://<pc>.<tailnet>.ts.net`, reachable only inside the tailnet and proxied to 127.0.0.1. **Never use `tailscale funnel` for it**; the server refuses Funnel requests anyway.

On the phone, each live worker card has a **reply box** (types into that worker's Claude prompt, prefixed `[via dashboard]`) and a **Peek** button (opens the worker's chat on **Terminal**: the last 60 lines of its pane, refreshed while open). The coordinators are the first chats in the list, with a message box of their own. Copy jump and Open in terminal are hidden there: they only make sense on the PC.

The page opens on the list of agents, folded by group. A tap opens that agent's **chat** (its conversation as readable text, with a message box); **Terminal** in the chat header shows the live pane instead, and **Details** opens the drawer with notes and files. The Kanban is the **Board** tab.

**Sending files.** The **+** in a chat's message box adds up to 5 files (images, PDF, CSV, Excel, Word, text, logs, JSON; 20 MB each); on the laptop, pasting a screenshot or dropping a file works too. They leave the browser only on Send. The agent gets the message and the place of each file, and opens the files itself, so their content goes to Claude (or Codex) like anything else it reads.

When the server does not answer or was restarted, a bar at the top says **Not connected, last update HH:MM** with a **Reload** button. The page never reloads on its own, so a half-written message is not lost; the bar goes away with the next answer. When only tmux does not answer, the bar says so and the last good board stays. A line at the top of the list names task records or group settings that could not be read.

The **Files** entry in the sidebar (desktop) or the bottom tab bar (phone) lists the workers' HTML reports, videos and PDFs, newest first, with the task each belongs to. Each task's drawer lists its own files, and the artifact paths in its ledger notes (`file://...`, `~/...`, `.claude/tmp/...`) become links. A file opens in a new tab: HTML as the report itself, a video in a player page (`<video controls playsinline>`, seekable), Markdown as plain text.

## One-time setup

1. **Enable HTTPS certificates for the tailnet** (needed once per tailnet; `tailscale status --json` shows `"CertDomains": null` until it is done). In the admin console, open <https://login.tailscale.com/admin/dns>, check MagicDNS is on, then under **HTTPS Certificates** click **Enable HTTPS**. The machine name then appears in the public Certificate Transparency logs.
2. **Restart the dashboard server** so it picks up the code (it reads the tailnet name and owner login at start): in the `dashboard` tab, ctrl-c, then `agentctl.sh dashboard --serve`. Its second line should read `also accepting https://<pc>.<tailnet>.ts.net/ through tailscale serve for <your login>`.
3. **Start the proxy** (this machine has no Tailscale operator set, so it needs sudo):

   ```sh
   sudo tailscale serve --bg 47317
   ```

   This serves `https://<pc>.<tailnet>.ts.net/` on port 443 and proxies it to `http://127.0.0.1:47317`. `--bg` keeps it across reboots until you turn it off. Check it with `tailscale serve status`.
4. **Let your phone reach port 443 in the tailnet policy.** This tailnet's policy (<https://login.tailscale.com/admin/acls>) grants own devices only `tcp:22` and mosh's `udp:60000-61000`, so the phone's HTTPS request is dropped and Chrome shows `ERR_CONNECTION_ABORTED`, even though `tailscale ping` (which bypasses the policy) answers. Add `tcp:443` to that grant, which keeps it limited to your own devices:

   ```jsonc
   {
       "src": ["autogroup:member"],
       "dst": ["autogroup:self"],
       "ip":  ["tcp:22", "tcp:443", "udp:60000-61000"],
   },
   ```
5. **Open the keyed URL once on the phone.** Run `agentctl.sh dashboard --url --tailnet`. It prints `https://<pc>.<tailnet>.ts.net/?key=...`. Get it to the phone privately: paste it into your password manager, or pipe it to `qrencode -t ansiutf8` (`sudo apt install qrencode`) and scan the code. Open it in the phone's browser with Tailscale connected. The server swaps the key for a `Secure`, `HttpOnly`, `SameSite=Strict` cookie that lasts 400 days and redirects to `/`, so the key leaves the address bar. Bookmark `https://<pc>.<tailnet>.ts.net/` (without the key), or add it to the home screen.

## Turning it off

```sh
sudo tailscale serve --https=443 off   # removes just this proxy
sudo tailscale serve reset             # or: clears every serve config on this machine
```

Without the proxy the dashboard is back to 127.0.0.1 only. To also make the server refuse the tailnet name, start it with `COORDINATOR_DASHBOARD_TAILNET=off`.

## Configuration

| Env var (read when the server starts) | Default | Effect |
|---|---|---|
| `COORDINATOR_DASHBOARD_TAILNET_HOST` | `Self.DNSName` from `tailscale status --json` | The tailnet name to accept as Host |
| `COORDINATOR_DASHBOARD_TAILNET_LOGINS` | this machine's owner (`User[Self.UserID].LoginName`) | Comma-separated Tailscale logins allowed through the tailnet name |
| `COORDINATOR_DASHBOARD_TAILNET` | on | `off` keeps the server local-only |
| `COORDINATOR_DASHBOARD_FILE_ROOTS` | `~/workspace/twism/**/.claude/tmp/**:~/workspace/twism/**/.claude/worktrees/*/{.claude/tmp,docs,openspec}/**` | Colon-separated absolute globs (`~`, `*`, `**`, `{a,b}`) of the folders whose files the viewer may serve; `off` turns the viewer off |

Discovery is the default because it follows a machine rename after a restart and needs no setup. The env vars cover a second login or a node `tailscale status` cannot read.

## Security model

- **What `serve` sends** (tailscale v1.104.1, `ipn/ipnlocal/serve.go`):
  - It keeps the browser's `Host` (`<pc>.<tailnet>.ts.net`, no port) and sets `X-Forwarded-Host`, `X-Forwarded-For` and, on TLS, `X-Forwarded-Proto: https`.
  - It deletes any client-sent `Tailscale-User-*` headers, then sets `Tailscale-User-Login` for a tailnet peer that is a user-owned (not tagged) node.
  - Funnel traffic gets `Tailscale-Funnel-Request: ?1` and no login.
- **What the server checks on the tailnet name.** It accepts a request whose Host is exactly the tailnet name only when all of these hold:
  - `X-Forwarded-Proto` is `https`;
  - there is no `Tailscale-Funnel-Request`;
  - `Tailscale-User-Login` is on the allowlist.

  Every other Host except `127.0.0.1:<port>` and `localhost:<port>` gets a 403 (the DNS-rebinding guard). Those two are refused as well when the request carries any `X-Forwarded-*` or `Tailscale-*` header: a proxy must come in through the tailnet name. Actions from the tailnet name must carry `Origin: https://<pc>.<tailnet>.ts.net`; local actions keep the `http://127.0.0.1` and `http://localhost` origins.
- **The key cookie is still the primary gate.** The server only listens on 127.0.0.1, and any local process can forge every one of those headers there. The Tailscale checks narrow who may try (another tailnet user, a tagged node, a Funnel misconfiguration); they are not a secret. Without the 0600 key file nobody gets the cookie, the page or its CSRF token.
- **Actions and reads.** Actions still need the CSRF header, a same-origin `Sec-Fetch-Site` and JSON, and they are rate-limited (30 a minute). Peek is a GET that needs the cookie and the CSRF header, has its own budget (240 a minute) and sends `Cache-Control: no-store`. Every other read uses the same gate and shares that budget; only `/api/reviews/status`, polled after an approval, is outside the budget.
- **Reads may be shared, actions never.** Open pages share one look at tmux for about 1.5 s and one board for about 2.5 s. An action always looks at tmux again before it types or closes anything, and clears what was shared.
- **What the page itself carries.** Terminal text is not part of the page or of `/api/board`; it only leaves through Peek. A task's notes, summary and files come from `GET /api/task?id=<task>` when its Details open, behind the read gate, the budget and `no-store`. The `status.html` copy still holds notes and terminal lines, so it is written 0600.
- **Silent mode is one switch.** `POST /api/silent` (`{ on: true | false }`, the same gate as every action) creates or removes `~/.local/state/agentctl/silent` and sets tmux's `bell-action`. It takes nothing else from the request.
- **Larger answers are compressed.** They share the page with secrets such as the CSRF token, so no request may get its own text echoed into one of them.
- **The client only ever names a task id, never a pane.** Peek and reply take the pane from the ledger's `meta.json` and require it to still be that task's own pane, in its window and session. They refuse the coordinator's and the dashboard's tabs. The coordinator has its own endpoints, which take no id at all: `/api/coordinator/peek` (read) and `/api/message` (type).
- **A reply is refused when:**
  - the pane is not running `claude`;
  - a permission dialog or numbered menu is on screen. Answer those in the terminal: choosing from them on the phone is deliberately not supported.

  Replies get the same sanitizing and 2000-character cap as coordinator messages.
- **The review panel reads, never reaches GitLab.** `GET /api/reviews/detail?ref=&head_sha=` sits behind the same read gate as peek (cookie, CSRF header, an `Origin` that must be ours if present, same-origin `Sec-Fetch-Site`, the 240-a-minute budget, `no-store`). The ref and sha must match an entry still waiting in the autoloop's `pending.json`, and its dir must resolve under the autoloop's `reviews/`. It reads only a fixed list of files there (`meta`, `findings`, `recheck`, `triage`, `posted`, `live`, and `context/` `mr.json`, `files.tsv`, `commits.txt`, `jira.md`), plus 17-line snippets from `context/files/`. The review session can write into that dir and the MR author steers it, so every file is opened only if its real path stays inside the dir (a planted symlink reads as missing), sizes are capped, the dir path is never returned, and the page renders every field as escaped text. What GitLab says now (state, head, pipeline, approvals, our threads) comes from the poller's `live.json`; the server and the phone make no GitLab call and hold no GitLab token. GitLab and Jira links on the page open in a new tab (`noopener noreferrer`); GitLab ones need the VPN.
- **The chat view reads saved Claude conversations, read-only, with outputs removed on the server.** `GET /api/chat?id=<task>` or `?coordinator=<profile>` and `GET /api/board` (the sidebar and board lists) use the same read gate as peek, share its 240-a-minute budget and send `no-store`.
  - The request names a task or a profile, never a file or a session. The server finds the conversation from the pane's own process or the ledger's task id and folder, under that profile's Claude folder (`AGENTCTL_CLAUDE_CONFIG_DIR`, else `~/.claude` or `~/.claude-<profile>`). It must be a regular file of this user whose real path stays inside `projects/`; symlinks are refused.
  - What reaches the page: the user's messages, the agent's answers, reports between agents, questions with their options, and short step names ("Edited map.ts", or the agent's own description of a command). Command lines, command output, file contents, folder names in steps and thinking never leave `scripts/transcripts.cjs`; its tests hold that line.
  - Texts are the agent's own words, so they can still quote something private. Well-known token shapes are replaced with `[hidden]`, but that is a safety net, not a guarantee: the list is in `scripts/transcripts.cjs`, and a secret without a known shape is shown as it is.
  - The page renders everything as escaped text with a small Markdown subset; only `http(s)` links become links, opened with `noopener noreferrer`.
- **Audit log.** Every message typed into a pane (replies and coordinator messages) is appended to `~/.local/state/agentctl/dashboard-audit.jsonl` (0600) as `{at, task, source, text}`. `source` is `local` or `tailnet:<login>`.
- **Files sent to an agent are saved on this PC, and nothing more.** `POST /api/upload?id=<task>` or `?profile=<name>` takes one file as `application/octet-stream`, behind the same checks and the same 30-a-minute budget as every action.
  - The browser gives a file name and never a folder. The server picks the folder (`uploads/` beside the task's brief, or in the profile's ledger for its coordinator; 0700, a symlink is refused) and rewrites the name to plain characters with a date and a random part. Files are 0600 and are never run, served back or logged; a script, page, archive, empty file or image that is not an image is refused.
  - A file is kept aside until a message for the same agent names it by a random one-time id. If the agent cannot take the message, or no message comes within 30 minutes, it is deleted.
  - Sent files are deleted after 30 days, checked at every server start and once a day.
  - The conversation shows only the file names. The audit log also holds the place of each file.

## Loops security model

The **Loops** area (desktop sidebar, phone tab **Loops**) shows and drives the background loops declared by manifests in `~/.config/agentctl/loops/<id>.json` (usually a symlink to the loop's `loop.json`). Manifests are read once when the server starts; a changed or new manifest needs a restart.

- **Manifest validation** (`scripts/loops-registry.cjs`). The id must match the file name. Each verb (`status`, `pause`, `resume`, `run-once`, `kill`) is either `[python3|node|bash, <script under ~/.claude/skills/>, ...literal args]` or `systemd:start-service` / `systemd:stop-service` on the manifest's own service. The manifest must be yours and not group/world-writable. A bad manifest is skipped whole and named in the server log.
- **What a request can name.** A loop id from a loaded manifest, a verb from a fixed list, a setting key the manifest declares, or a draft id plus its sha256. The argv always comes from the manifest. It runs through `execFile`, never a shell, with only `PATH HOME LANG XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS` in its env, a 30 s timeout and 64 KB of output.
- **Gates.** Reads (`GET /api/loops`, `/api/loops/status`, `/api/loops/draft`) use the peek gate: cookie, CSRF header, our Origin if present, same-origin `Sec-Fetch-Site`, 240 a minute. Writes (`POST /api/loops/action`, `/api/loops/config`, `/api/loops/decide`) use the action gate: JSON, our Origin, 30 a minute. Pause and kill are exempt from that budget because they only lower risk.
- **Policy.**
  - From the tailnet, only the verbs in the manifest's `phone` list run.
  - Disable/enable timer is refused from the tailnet.
  - Resume, run now and enable timer are refused while the loop reports `week_usd >= week_limit_usd`.
  - Run now works once per loop per 10 minutes.
- **Settings.** Only keys declared with a type and a range or value list can be written. A key that looks like a secret or a path (`token`, `secret`, `cred`, `...path`, `...file`) is refused at manifest load. The server writes into the manifest's settings file (under `~/.config`, `~/.local/share` or `~/.local/state`) with tmp + rename, 0600. It keeps the previous file in `<file>.history/` (last 20), and refuses a file that is not valid JSON instead of overwriting it. A key with `"phone": false` is PC only.
- **Drafts.** A loop with `decisions.kind: "drafts"` (the triage loop) lists its waiting drafts as Needs-you cards. The panel reads only the draft files in that dir (regular files, no symlinks, 64 KB max) through a fixed field list and renders them as escaped text. Approve, edit and discard run the manifest's `decide` argv with the draft id, the hash the page loaded and `yes|no`. An edited reply goes in on stdin, never as an argument. A draft that changed since the page loaded it is refused.
- **Audit.** Every action, settings write and draft decision is appended to `dashboard-audit.jsonl` as `{at, kind: "loop", loop, verb, key?, from?, to?, source, exit}`. Each loop page shows its last 5.

## File viewer security model

- **Roots.** Only files under `COORDINATOR_DASHBOARD_FILE_ROOTS` are served. A request names an absolute path; the server refuses `..`, empty or `.` segments, NUL bytes and relative paths. It then resolves symlinks with `realpath` and matches the *resolved* path against the roots, so a symlink out of a root is refused. Folders are never listed: the Files page comes from the server's own bounded walk of the roots.
- **Denylist, even inside the roots.** No wildcard may match a name that starts with `.` (`.git/`, `.env`), `node_modules`, a name ending in `.env`, `.pem`, `.key`, `.p12`, `.pfx`, `.crt` or `.kdbx`, an `id_rsa`-style key, or a name containing `token`, `secret`, `credential`, `passw`, `private-key` or `api-key`. Only segments the root spells out (such as `.claude`) may start with a dot. The file's own name is checked both before and after resolving symlinks.
- **Extension allowlist.** `.html .htm .mp4 .webm .png .jpg .jpeg .gif .webp .svg .pdf .md`. Anything else is refused, and Markdown is shown as escaped text.
- **Isolation: an opaque origin.** Every file response carries `Content-Security-Policy: sandbox ...` without `allow-same-origin`. A report runs in an opaque origin: it cannot read the dashboard's cookie or DOM, its requests to the dashboard carry `Origin: null` and no `SameSite=Strict` cookie, and its CSP adds `connect-src 'none'` and `form-action 'none'`. Scripts, popups and downloads stay allowed so interactive reports work. The action endpoints accept only the dashboard's exact origin, and the reads (peek) now also refuse any `Origin` header that is not the dashboard's. PDFs are the exception: Chrome cannot show a PDF in a sandboxed document, so they rely on the browser's PDF viewer isolation.
- **Auth: signed view links.** The sandboxed page's own `<img>` and `<video>` requests cannot carry the `SameSite=Strict` cookie, so files are opened by `/v/<expiry>.<depth>.<hmac>/<path>` links instead. Only the cookie-gated dashboard page and its Files list mint them.
  - The HMAC-SHA256 uses a random secret created at server start, and a link lasts 50 to 60 minutes, never more than 1 hour (the end is rounded down so that the page does not change on every refresh).
  - A link covers one file. An HTML report's link covers its artifact folder (`.claude/tmp/<folder>/`), so its relative images and videos load, but not a sibling task's folder.
  - The served file must still pass every check above.
  - The Files list is `GET /api/files`, behind the same read gate, budget and `no-store` as `/api/chat`. `/files` only redirects to that screen; it still needs the cookie and refuses a navigation started by another site or by a sandboxed report.
- **Headers.** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` (a link never leaks through `Referer`), `X-Frame-Options: DENY`. Files also carry `Cross-Origin-Resource-Policy: cross-origin`, because the sandboxed report is another origin from its own assets, and no `Cross-Origin-Opener-Policy`, because browsers refuse a sandboxed page that sends one.
- **No new surface.** The view links go through the same Host, Tailscale login and Funnel checks as everything else, so a leaked link is useless outside the tailnet and 127.0.0.1. Nothing changes in `tailscale serve`.
- **Revoking.**
  - Restart the dashboard server: every view link dies with its secret.
  - Delete `~/.local/state/agentctl/dashboard.key` and restart: every cookie dies too.
  - Start with `COORDINATOR_DASHBOARD_FILE_ROOTS=off`: the viewer is gone.

## Personal artifacts

The shared dashboard also serves Personal artifacts when its profile file
(`~/.config/agentctl/profiles/personal.env`) contains `AGENTCTL_FILE_ROOTS`, as in
`profiles/personal.env.example`. These colon-separated roots augment the defaults; they do
not replace another profile's folders. An explicit server-wide
`COORDINATOR_DASHBOARD_FILE_ROOTS` takes precedence over all profile roots, including `off`.
Restart the existing dashboard server after changing profile roots.

For Personal repo tasks, save final reports under `<workdir>/.claude/tmp/<task-id>/`.
For non-repo tasks, use `~/workspace/github/.claude/tmp/<task-id>/`. Copy finished output
from `/tmp` into that folder, including relative image/video assets, and include the final
absolute path in the task's ledger report. **Files** discovers HTML, videos and PDFs in
the background: a list older than 30 seconds is shown once more while the new one is made, so a
new file can need one more refresh; task notes link other supported types too. Personal drawers have their own file
links, and Files uses `personal/<task-id>` links so matching task names across profiles do
not point at the wrong card. Each profile owns the files under its own roots (Twism: the
defaults or the explicit global roots; Personal: exactly its `AGENTCTL_FILE_ROOTS`), and a
task's notes only claim and link files its profile owns, so a Personal note naming a Twism path
stays plain text, and the reverse. Ambiguous folder-only ownership is left unattributed; a
ledger path resolves it.

**Files** has All / Twism / Personal chips; each file carries its profile's badge, and the
chosen chip is remembered per browser (All by default). `/#files/personal` (or the old `/files?profile=personal`) opens on one
profile; an unknown profile is refused.

Open **Files** from the existing authenticated phone dashboard, or the task drawer. The
sample is `~/workspace/github/.claude/tmp/sample-html/sample.html` on `personal/sample-html`.
Use a newly minted link from the dashboard if an individual `/v/` link has expired (one hour)
or the server has restarted. This uses the same cookie, Tailscale restrictions and sandboxed
viewer; no proxy or tailnet policy change is needed.

## Still to check on a real phone

- iOS Safari and Android Chrome keep the `SameSite=Strict` cookie after the key redirect and after a home-screen launch.
- The chat view: the keyboard does not cover the message box, and back returns to the list.
- **+** in a chat offers the camera, the photo library and Files, and a photo arrives as JPEG.
- The keyboard does not cover the reply box, and Terminal scrolls while it refreshes.
- The Not connected bar stays below the phone's status bar.
- The review panel opens full screen with the Approve bar pinned above the home indicator, and long findings and snippets scroll inside it (not checked in a browser yet: the headless browser does not start in the agent sandbox).
- The page and peek keep working when the phone switches between Wi-Fi and mobile data (Tailscale reconnects).
- Videos play and seek in the player on iOS Safari and Android Chrome. Desktop Chromium and WebKit do, through Range requests. A report opened from a home-screen launch shows in the browser's in-app view.
