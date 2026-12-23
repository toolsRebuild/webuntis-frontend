# Architecture

The app has three parts in one repository:

| Part | Language | Role |
|---|---|---|
| `backend/` (`untisd`) | Go | runs `untis` (built in as the webuntis-scraper library, or a separate program), caches, refreshes, detects changes, serves an API |
| `desktop/src/` | TypeScript | the user interface, built from modules |
| `desktop/src-tauri/` | Rust | the desktop window; starts `untisd` and connects the two |

```mermaid
flowchart LR
  subgraph app["Desktop app (Tauri)"]
    fe["<b>TypeScript frontend</b><br>modules: dashboard,<br>timetable, settings, …"]
    be["<b>untisd (Go)</b><br>service: cache,<br>refresh, changes"]
    lib["<b>untis library</b><br>(webuntis-scraper)"]
    fe -- "HTTP + SSE<br>(loopback, token)" --> be
    be -- "untis --json - --from … --to …<br>(in-process)" --> lib
  end
  lib --> wu[("WebUntis")]
```

## Backend

```
cmd/untisd ──▶ api ──▶ service ──▶ provider ──┬──▶ sample   (fictional data)
                │          │                  └──▶ cli      (runs `untis`: built in, or a program)
                │          ├──▶ changes                          │
                │          └──▶ events                      untisjson ──▶ domain
                ├──▶ settings
                └──▶ update ──▶ GitHub releases (only this, only when allowed)
```

- **domain** is the model the frontend sees: one `Lesson` list (with a
  dominant `status` for colouring), the time grid, exams, homework,
  absences, messages and holidays. `Snapshot.Ensure()` guarantees there
  are no JSON nulls.
- **untisjson** decodes `untis --json -`. The CLI emits two timetable
  shapes (REST v1 grid and JSON-RPC) and per-section `{"error": …}`
  objects; both are normalised here.
- **provider** is the data source interface: `Snapshot(window)` and
  `Who(code)`. Errors carry a kind (`config`, `login`, `unreachable`,
  `not-found`, …) so the UI can explain them.
  - **sample** builds a deterministic, fully fictional school relative to
    the current week, with every lesson state in every week.
  - **cli** runs `untis` through a `Runner` interface and maps its exit
    codes onto error kinds. `LibRunner` runs the untis code compiled into
    `untisd` (`github.com/toolsRebuild/webuntis-scraper/go/untis`, the
    default); `ExecRunner` runs a configured program instead (the Python
    version for 2FA/SSO). After a timeout, or when `untisd` stops, it ends
    the program together with what it started. Both answer the same way, so nothing else
    depends on which one is used. `Setup` runs `untis init` for the login
    dialog the same way.
- **service** owns the active provider, caches snapshots per window,
  coalesces concurrent requests, refreshes an overview window in the
  background, diffs it with **changes** and publishes on **events**. A
  section that failed is not compared; the next good one is compared with
  the last good one of the same source. The CLI's second source, which it
  uses while the first one fails, is forgotten when the first one is
  back. The service swaps the provider when the data source settings
  change.
- **settings** stores one JSON document atomically with mode 600. The
  frontend owns its schema; the backend only reads the `backend` subtree.
  A broken file is renamed to `settings.json.broken-<time>`, and the app
  starts with the defaults and says so in a banner. With `-settings FILE`
  it is an error instead, because the file may belong to something else.
  A patch replaces a list as a whole, unless it says
  `{"$edit": {"append": […], "prepend": […], "remove": […], "keep": N}}`.
  Marks and the notification history use that, because several tabs change
  them.
- **instance** lets only one `untisd` use a settings file, with a lock on
  `settings.json.lock`. The web edition stores the link to its page there, so
  that a second start opens that page.
- **update** looks for newer releases and installs one when the user
  presses the update button; see [Updates](#updates) below.
- **api** serves it on 127.0.0.1 with a per-process token:

| Method | Path | |
|---|---|---|
| GET | `/api/health` | liveness (no token) |
| GET | `/api/status` | provider, refresh times, last error, CLI version, a broken settings file |
| GET | `/api/snapshot?from&to[&fresh=1]` | data for a window |
| GET | `/api/overview[?fresh=1]` | the background-refreshed window |
| POST | `/api/refresh` | refetch now; returns the changes |
| GET | `/api/who?code=` | explain a code |
| GET/PUT/PATCH/DELETE | `/api/settings` | read, replace, merge-patch (with `$edit` for lists), reset |
| GET | `/api/update` | the updater's state: newer release, progress, result |
| POST | `/api/update/check` | look for a newer release now |
| POST | `/api/update/apply` | the update button: download and install; progress arrives as events |
| POST | `/api/update/page` | open the release page in the browser |
| POST | `/api/update/restart` | web edition: restart into the installed version |
| GET | `/api/setup/schools?q=` | login dialog: schools matching a name or town (`untis init --search Q --list`) |
| POST | `/api/setup/login` | login dialog: `untis init --url … --username … --force` with the password on stdin; on success the source switches to the CLI |
| GET | `/api/events` | server-sent events: `snapshot`, `changes`, `error`, `settings`, `provider`, `update`; `changes` carry an `id`, and the last 50 are sent again to a client that connects with `Last-Event-ID` or `?since=` |

On start `untisd` prints `{"port", "token", "version"}` as its first line. The
Tauri shell reads it and passes it to the frontend (`backend_info` command).
When `untisd` is told to stop, it prints `stopping`, because it still waits
for open requests then, and the shell must not hand out its address any more.
When `untisd` crashes, the shell starts it again, always with a new address
and token, because any other program could listen at the old one. The page
asks for them when it loses the connection (`ApiClient.events`) and goes on
without being loaded again. Until then its other requests wait, so that
nothing goes to the old address. After more than five crashes in five minutes
the shell gives up, and the start screen shows a Retry button (`retry_backend`
command).

`-dev` fixes port 47800 for browser development and prints a link with the
token; `-watch-stdin` stops the backend when the shell's pipe closes, which
is also how the shell stops it on exit.

Whoever has the token can change `backend.cli.binary` and thereby run any
program as the user, and every user of the machine can connect to
127.0.0.1. So the pages of the web edition (`internal/webui`) never
contain the token, and `-dev` has no fixed one. The browser gets it from
the link `untisd` prints, by default `http://127.0.0.1:PORT/#token=…`, and
keeps it in localStorage (`core/api/token.ts`):

- The part after `#` is not sent to the server.
- The browser is started with a private temporary file that leads to the
  link (`cmd/untisd/link.go`), because other users can read command lines
  (not on Windows, where it is started with the link).
- There is no login cookie: browsers send cookies to every port of a host,
  so another user's server on 127.0.0.1 would receive it.

The pages come with the same Content-Security-Policy as the desktop app
(`tauri.conf.json`), so a custom stylesheet cannot load anything from the
internet in either of them. When you change one policy, a test asks for
the other.

### Updates

`internal/update` is the only code that talks to anything but the local
machine and the `untis` CLI. It does three things:

1. **Check.** Shortly after start and then once a day it asks
   `api.github.com` for the latest release of this repository, unless
   `updates.check` is switched off. Development builds (`dev`) never ask.
   A failed check is silent. When the release is newer than the running
   version, the state becomes `available` and the frontend shows the
   update button; otherwise there is no button.
2. **Pick the file.** A release carries about 45 files. `Detect` works
   out how the running app was installed, and `Install.Asset` names the
   one file that belongs to it:

   | Installation | Recognised by | File | Button |
   |---|---|---|---|
   | web edition | `-web` and the target stamped into release builds (`untisd -version` shows it) | `untis-web-V-OS-ARCH.tar.gz` / `.zip` | replaces `untisd`, then restarts it |
   | AppImage | `$APPIMAGE`, with the binary inside `$APPDIR` | `Untis_V_amd64.AppImage` / `_aarch64` | replaces the AppImage file, then restarts the app |
   | portable folder | `portable.txt` next to the programs | `Untis_V_x64-linux-portable.tar.gz`, `…-windows-portable.zip` | replaces both programs, then restarts the app |
   | deb / rpm | `dpkg -S` / `rpm -qf` own the binary | `Untis_V_amd64.deb`, `Untis-V-1.x86_64.rpm` | downloads it and shows the install command |
   | Windows setup | `uninstall.exe` next to the app | `Untis_V_x64-setup.exe` | downloads and opens it |
   | Windows MSI | below Program Files, no uninstaller | `Untis_V_x64_en-US.msi` | downloads and opens it |
   | macOS app | inside `*.app/Contents/MacOS` | `Untis_V_universal.dmg` | downloads and opens it |
   | anything else | — | — | opens the release page |

   When the installation is not recognised for certain (a build from
   source, a platform without a file) it counts as unknown: opening the
   release page is always right, downloading the wrong file never is.
   A test pins these names to the files of a real release.
3. **Install, on request only.** Nothing is downloaded before the button
   is pressed. The download address is built from the tag and the file
   name, the file must have the announced size and the SHA-256 listed in
   the release's `SHA256SUMS`, and only then is anything touched.
   Replaced programs are moved aside first and moved back if a later
   step fails. `SHA256SUMS` comes from the same release, so it protects
   against a broken download, not against a compromised release.
   Installers are labelled as downloaded (Mark of the Web on Windows, the
   quarantine attribute on macOS) before they are opened, so the system
   checks them as it would after a download in a browser.

The installation is detected on first use, not while starting, because
asking `dpkg`/`rpm` takes time. Every status carries a sequence number
(`seq`): the answer to a request and the events of the same update can
reach the frontend in either order, and the higher number wins.

The web edition restarts in place on Unix (`exec`), handing its address
and token to the new process through the environment, so the open tab
keeps working (coming from 1.3.0 or older, which did not store the token
in the tab, the new version opens a new one); on Windows the user starts it again. The desktop app
restarts through the shell's `restart_app` command.

For testing, `UNTISD_UPDATE_URL` points the updater at another server
that serves `/repos/OWNER/REPO/releases/latest` and
`/OWNER/REPO/releases/download/TAG/FILE`. It must be https, or http on
the loopback interface.

## Frontend

### Core (`desktop/src/core`)

| File | Purpose |
|---|---|
| `api/` | typed client and the TypeScript mirror of the domain model |
| `reactive.ts` | `Signal`, `computed`, and `Scope` (collects cleanups) |
| `bootstrap.ts` | `createApp()` wires all services; shared by the app and the tests |
| `module.ts` | `ModuleDef` and the registry |
| `schema.ts` | declarative settings fields |
| `settings.ts` | settings store: instant local writes, batched merge patches (kept and sent again when a save fails), defaults |
| `save-on-close.ts` | sends the last changes when the tab or the window is closed or reloaded |
| `tabs.ts` | picks one tab of the browser for what must happen only once |
| `data.ts` | overview snapshot, on-demand windows, live updates |
| `update.ts` | the updater's state for the update button and the status page |
| `display.ts` | names, subject overrides, colours and filters — every view uses it |
| `i18n.ts` | translations and every date/time format |
| `commands.ts`, `keys.ts` | commands, bindings, fuzzy matching |
| `widgets.ts` | dashboard widgets and the layout setting |

There is no UI framework. Views build DOM with `h()` and subscribe to
signals through the `Scope` they are given; the shell disposes that scope
when you navigate away, so views cannot leak listeners or timers.

### Modules (`desktop/src/modules`)

A module is one folder that exports a `ModuleDef`. Everything a feature
contributes is declared there:

```ts
export default defineModule({
  id: "exams",
  title: "Exams",                 // English; translated through i18n
  icon: "exam",
  order: 30,                      // position in the sidebar
  route: { path: "/exams", key: "g e", render: renderExams },
  widgets: [/* dashboard widgets */],
  settings: [/* settings sections */],
  commands: [/* palette commands with default shortcuts */],
  setup(ctx) { /* optional start-up hook; may return a cleanup */ },
});
```

| Module | Contributes |
|---|---|
| `general` | start page, last page, sidebar |
| `locale` | language, first day of week, clock, date format, relative dates |
| `datasource` | sample data or `untis` CLI and its options, refresh, overview window |
| `appearance` | theme engine and its settings |
| `subjects` | subject overrides, names, filters |
| `dashboard` | the dashboard page, layout editor and timetable widgets |
| `timetable` | week/day grid, its settings and navigation commands |
| `exams`, `homework`, `absences`, `messages`, `holidays` | list pages and their widgets |
| `settings` | the generated settings page |
| `keyboard` | shortcut handling, command palette, shortcut settings |
| `notifications` | change notifications, history widget |
| `status` | diagnostics page |

### Settings

Settings are data. A module lists sections of typed fields — `toggle`,
`number`, `range`, `select`, `segmented`, `color`, `text`, `list`,
`keybinding`, or `custom` for anything else:

```ts
{ key: "exams.soonDays", type: "number", label: "Highlight exams within",
  default: 3, min: 0, max: 30, unit: "days" }
```

From that the app derives the settings page, search, defaults, reset
buttons, visibility rules (`visibleIf`) and import/export. Reading a value
is `ctx.settings.get("exams.soonDays")`; it falls back to the default. A
key that comes from data, such as a subject code, can contain a dot, so
pass the path as a list then: `["subjects", "custom", code]`. A list does
not find defaults, so give a fallback.
A stored value that does not fit its field, for example from an edited
file, counts as not set. `custom` fields can say with `check` what fits.

The whole document is stored by the backend. Besides module settings it
holds `backend.*` (read by `untisd`), `keys.*` (shortcuts) and `state.*`
(GUI-only marks such as homework ticked off).

Export and Copy JSON leave out `state.*`, the data source and this
machine's CLI program, arguments, config and credentials files. Import
keeps those, shows how many settings change and asks before it stores
anything; a file's own value for one of the CLI settings or the custom
stylesheet is only taken when the user ticks it. The rules are in
`modules/settings/transfer.ts`.

### Translations

Strings are looked up gettext style: the English text is the key
(`ctx.i18n.t("No upcoming exams.")`). Labels in schemas, commands and
widgets are translated automatically. `src/i18n/catalog.ts` collects
every string the UI can show, and a test fails if one has no German
translation, a translation drops a `{placeholder}`, or the dictionary
has stale entries.

## Adding a module

1. Create `desktop/src/modules/<name>/index.ts` exporting a `ModuleDef`.
2. Add it to the list in `desktop/src/modules/index.ts`.
3. Wrap a render function that runs again on new data in `guarded()`
   (`src/ui/guarded.ts`), so that an error shows up in the page. Widgets
   get this from `live()`.
4. Put pure logic in its own file and test it; render views and widgets
   with the test context (`src/test/ctx.ts`) and the fixtures in
   `src/test/fixtures.ts`.
5. Run `pnpm test` — the translation test lists every new string that
   needs a German translation in `src/i18n/de.ts`.

## Tests

`make test` runs all three suites, and CI runs them on every pull request:

- **Go**: unit tests per package, API tests with `httptest`, and a process
  test that builds `untisd`, reads the handshake and checks that it exits
  with its parent.
- **TypeScript** (Vitest + jsdom): pure logic, every module's view and
  widgets against a real `createApp()` context with a fake API, the
  settings controls, the theme engine and the translation coverage.
- **Rust**: the handshake parser of the desktop shell and when it starts a
  crashed `untisd` again.

All test data is made up and no test talks to a real WebUntis: the
built-in `untis` is tested against a fake school search.
