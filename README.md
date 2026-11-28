<div align="center">

<img src="desktop/icon.svg" width="96" height="96" alt="Untis app icon">

# webuntis-frontend

**Your WebUntis timetable as a fast, modular desktop app.**

Built on top of the [`untis`](https://github.com/toolsRebuild/webuntis-scraper) command line tool (shipped with the app),
with far more knobs than the WebUntis web interface.

![Made With:Agentic_Engineering](https://img.shields.io/badge/made%20with-Agentic_Engineering-red?style=plastic)
[![CI](https://github.com/seesee010/webuntis-frontend/actions/workflows/ci.yml/badge.svg)](https://github.com/seesee010/webuntis-frontend/actions/workflows/ci.yml)
![Go](https://img.shields.io/badge/backend-Go-00ADD8?logo=go&logoColor=white)
![TypeScript](https://img.shields.io/badge/frontend-TypeScript-3178C6?logo=typescript&logoColor=white)
![Tauri](https://img.shields.io/badge/desktop-Tauri%202-24C8DB?logo=tauri&logoColor=white)
[![License: GPL-2.0](https://img.shields.io/badge/license-GPL--2.0-blue)](LICENSE)

[Features](#-features) ·
[Download](#-download) ·
[Quick start](#-quick-start-from-source-sample-data) ·
[Real timetable](#-using-your-real-timetable) ·
[How it works](#-how-it-works) ·
[Shortcuts](#-keyboard-shortcuts) ·
[Development](#-development)

<br>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/timetable-dark.png">
  <img src="docs/screenshots/timetable-light.png" width="900" alt="Week view of the timetable showing the built-in sample data">
</picture>

<sub>
<b>This is a sample timetable, not a real one.</b>
The screenshot shows the built-in sample data: the school, subjects, teachers and rooms are made up.
</sub>

</div>

<br>

The app never talks to WebUntis itself. Login, sessions, caching and every
API call stay in the `untis` CLI; this app runs it, turns its JSON into a
clean model and gives you a GUI on top: 129 settings in 20 sections, a
rebindable shortcut for every command, and per-subject names, colours and
emoji.

## ✨ Features

| | |
|---|---|
| 🧩 **Dashboard** | Widgets you choose, order and size: now & next (with progress and time left), agenda, upcoming changes, week stats, exams, homework, absences, messages, the next break and recent notifications |
| 🗓️ **Timetable** | By week or day, with a period-based or true-time scale, parallel groups side by side, merged double lessons, a current-time line, holidays and a detail dialog for every lesson |
| 📚 **Lists** | Exams, homework, absences, messages and holidays as list views, with countdowns, totals and grouping. Homework can be ticked off and messages marked read locally (this never changes WebUntis) |
| 🔔 **Change notifications** | Cancellations, substitutions, room changes, new exams and more, as in-app messages or desktop notifications, with quiet hours and a switch per change type |
| 🎨 **Subjects your way** | Rename, recolour, add an emoji, hide, filter with only/except, and choose codes, full names or both |
| 🌗 **Theming** | Light/dark/system, palettes and presets, accent and per-state colours, four ways to draw lesson states, fonts, density, radius and custom CSS |
| 🌍 **Localisation** | English and German, first day of week, 12/24 h clock, date format and relative dates |
| ⌨️ **Keyboard first** | Command palette (Ctrl/Cmd+K) and shortcuts such as `g t` for the timetable, all rebindable |
| ⬆️ **Updates** | An update button appears when a newer release exists and fetches the right file for your platform and installation. Nothing is installed without your click |
| 🧪 **Sample data** | A fully fictional school is built in, so the app works without any account |

## 📦 Download

Grab the latest version from the
[releases page](https://github.com/seesee010/webuntis-frontend/releases/latest):

| Platform | Desktop app | Web edition (runs in the browser) |
|---|---|---|
| Windows x64 / ARM64 | `.exe` installer, `.msi`, portable `.zip` | `.zip` (x64, ARM64, x86) |
| macOS (Apple Silicon + Intel) | `.dmg`, `.app` | `.tar.gz` (arm64, amd64) |
| Linux x64 / ARM64 | `.deb`, `.rpm`, `.AppImage`, portable `.tar.gz` | `.tar.gz` (also armv7, armv6, 386, riscv64, ppc64le, s390x, loong64) |
| FreeBSD, OpenBSD, NetBSD, DragonFly | — | `.tar.gz` (amd64, arm64, 386, armv7) |
| illumos, Solaris | — | `.tar.gz` (amd64) |

Which file to pick and how to start it is explained in the
[installation guide](docs/install.md).

## 🚀 Quick start from source (sample data)

Requirements: Go 1.23+, Node 22+ with pnpm, and Rust plus the
[Tauri prerequisites](https://tauri.app/start/prerequisites/) for the
desktop app.

```bash
git clone https://github.com/seesee010/webuntis-frontend
cd webuntis-frontend/desktop && pnpm install && cd ..

make app        # desktop app (builds the backend sidecar first)
```

Or run it in a browser while developing, with two terminals:

```bash
make backend-dev   # untisd on 127.0.0.1:47800 with sample data
make dev           # Vite on http://localhost:1420
```

> [!TIP]
> The app starts with **sample data**: a made-up school, student, teachers
> and rooms, generated relative to the current week so that every lesson
> state, countdown and notification shows up. It is the same data you see
> in the screenshot above.

## 🔑 Using your real timetable

Press **Log in** in the top bar (or **Settings › Data source › WebUntis
account**), find your school by name or town (or paste any WebUntis URL of
it), and enter your username and password. The app runs `untis init` of the
bundled CLI for you: the CLI tests the login, saves its config, and the
data source switches to **untis CLI**. The password goes straight to the
CLI's standard input and is never stored in the app's settings.

In a terminal, `untis init` does the same
([where the bundled CLI is](docs/install.md#the-bundled-untis-cli)); then
switch **Settings › Data source** to **untis CLI** yourself. Built from
source, get the CLI from the
[webuntis-scraper releases](https://github.com/toolsRebuild/webuntis-scraper/releases/latest)
(or `pipx install git+https://github.com/toolsRebuild/webuntis-scraper`
for the Python version, needed for 2FA/SSO accounts).

The executable, transport, cache age (`--max-age`), offline mode,
`--config`/`--env` paths, extra arguments and the timeout are all
configurable under **Settings › Data source**.

**Status** shows the CLI version, the last refresh and any error. Errors
from the CLI (missing setup, rejected login, WebUntis unreachable) show up
as a banner with a hint on what to do.

## 🔧 How it works

```mermaid
flowchart LR
  subgraph app["Desktop app (Tauri)"]
    fe["<b>TypeScript frontend</b><br>modules: dashboard,<br>timetable, settings, …"]
    be["<b>untisd (Go)</b><br>service: cache,<br>refresh, changes"]
    fe -- "HTTP + SSE<br>(loopback, token)" --> be
  end
  be -- "runs<br>untis --json - --from … --to …" --> cli["<b>untis CLI</b>"]
  cli --> wu[("WebUntis")]
```

- `desktop/src-tauri` is a thin Rust shell. It starts the Go backend as a
  sidecar, reads its `{"port", "token"}` handshake line and hands it to the
  frontend.
- `backend/` (`untisd`) serves a small HTTP API on 127.0.0.1 with a
  per-process token. It caches snapshots per date window, refreshes in the
  background, diffs consecutive snapshots into change events and streams
  them to the frontend as server-sent events.
- `desktop/src` is a framework-free TypeScript frontend made of
  **modules**. Each module declares its page, dashboard widgets, settings
  and commands in one place.

See [docs/architecture.md](docs/architecture.md) for the details,
including how to add a module.

## ⚡ Keyboard shortcuts

| Keys | Action |
|---|---|
| `Ctrl/Cmd+K` | command palette |
| `g d` `g t` `g e` `g h` `g a` `g m` `g b` `g s` | go to dashboard, timetable, exams, homework, absences, messages, holidays (breaks), settings |
| `←` `→` `t` `w` `d` | timetable: previous, next, today, week, day |
| `r` | refresh |
| `Ctrl/Cmd+B` | toggle the sidebar |
| `Ctrl/Cmd+Shift+L` | light/dark |
| `?` | list all shortcuts |

Every shortcut can be changed under **Settings › Keyboard shortcuts**.

## 💻 Development

```bash
make test      # Go, TypeScript and Rust tests
make lint      # go vet + tsc
make build     # release bundle
```

`make sidecar` (used by `make app`, `make build` and the shell tests)
downloads the `untis` CLI version pinned in `UNTIS_CLI_VERSION` from the
webuntis-scraper releases, checks it against their `SHA256SUMS` and puts it
next to the `untisd` sidecar. To bundle another CLI version, change that
file.

Every change comes with tests, and CI must be green before a pull request
is merged. Tests only use made-up data and never run the real `untis` CLI.

<details>
<summary><b>Where things live</b></summary>

<br>

| Path | What |
|---|---|
| `backend/cmd/untisd` | backend entry point |
| `backend/internal/domain` | normalised data model |
| `backend/internal/untisjson` | decoding of the CLI's JSON |
| `backend/internal/provider` | data sources: `sample`, `cli` |
| `backend/internal/service` | caching, refresh loop, change events |
| `backend/internal/api` | loopback HTTP API and event stream |
| `backend/internal/settings` | the settings document |
| `desktop/src/core` | frontend runtime: API client, signals, router, settings, i18n, … |
| `desktop/src/modules` | one folder per feature |
| `desktop/src/i18n` | translations |
| `desktop/src-tauri` | desktop shell |

</details>

## 🔒 Privacy

- The backend listens on the loopback interface only and requires a random
  per-process token.
- Settings are stored in `untis-gui/settings.json` in your config folder
  (`~/.config` on Linux) with mode `600`.
  Credentials stay with the `untis` CLI and never pass through this app.
- The only request the app makes on its own is the update check: once a
  day it asks GitHub for the latest release of this repository. GitHub
  sees your IP address and the app version, nothing about your timetable
  or account. **Settings › General › Check for updates** switches it off.
- Screenshots, fixtures and tests use only the built-in fictional data.

## 📄 License

[GNU General Public License v2.0](LICENSE).
