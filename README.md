<div align="center">

<img src="desktop/icon.svg" width="96" height="96" alt="Untis app icon">

# webuntis-frontend

**Your WebUntis timetable as a fast, modular desktop app.**

Built on top of [`untis`](https://github.com/toolsRebuild/webuntis-scraper), the WebUntis command line tool, which is built in as a library,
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

## ✨ Features

- **Dashboard** with widgets you choose, order and size: now & next, agenda, changes, exams, homework and more
- **Timetable** by week or day, with parallel groups side by side, double lessons and a current-time line
- **Exams, homework, absences, messages and holidays** as lists. Tick off homework and mark messages as read (in the app only, never in WebUntis)
- **Change notifications** for cancellations, substitutions, room changes and new exams, with quiet hours
- **Subjects your way**: rename, recolour, add an emoji, hide or filter them
- **Make it yours**: 129 settings in 20 sections, themes, light and dark, English and German
- **Keyboard first**: a command palette and a rebindable shortcut for every command
- **Sample data** built in, so you can try everything without an account

## 📦 Download

Get the latest version from the
[releases page](https://github.com/toolsRebuild/webuntis-frontend/releases/latest):

- **Windows**: the `.exe` installer
- **macOS**: the `.dmg`
- **Linux**: the `.deb`, `.rpm` or `.AppImage`

Portable versions, ARM builds and the web edition for the BSDs and other
systems are in the [installation guide](docs/install.md). Once installed,
the app shows an update button when a new version is out.

## 🔑 Using your real timetable

Press **Log in** in the top bar (or go to **Settings › Data source ›
WebUntis account**), find your school by name or town and enter your
username and password. That is all, there is nothing else to install.

Accounts with two-factor login or SSO need the Python version of the
[`untis` CLI](https://github.com/toolsRebuild/webuntis-scraper), see
[untis is built in](docs/install.md#untis-is-built-in).

## ⚡ Keyboard shortcuts

`Ctrl/Cmd+K` opens the command palette and `?` lists every shortcut. To
jump to a page, press `g` and a letter: `g d` dashboard, `g t` timetable,
`g e` exams, `g h` homework, `g a` absences, `g m` messages, `g b`
holidays and `g s` settings.

## 🔒 Privacy

- Your login is saved the way `untis init` saves it (`~/.config/untis/`,
  the password in `.env` with mode `600`), never in the app's settings,
  and is only used to log in to WebUntis.
- The app's settings are stored in `untis-gui/settings.json` in your
  config folder (`~/.config` on Linux) with mode `600`.
- The backend only listens on your own computer and needs a random
  token that changes on every start.
- Apart from WebUntis, the app only contacts GitHub, at start and then
  once a day, to check for updates. GitHub sees your IP address and the app version, nothing
  else. Turn it off under **Settings › General › Check for updates**.

## 🔧 How it works

The Go backend `untisd` gets your data through
[`untis`](https://github.com/toolsRebuild/webuntis-scraper), which is
built in as a library. It caches the data and detects changes. The
TypeScript frontend shows it, in a Tauri window or in your browser. The
details are in [docs/architecture.md](docs/architecture.md).

## 💻 Development

### 🚀 Quick start from source (sample data)

```bash
git clone https://github.com/toolsRebuild/webuntis-frontend
cd webuntis-frontend/desktop && pnpm install && cd ..
make app    # desktop app
make test   # all tests
```

Requirements, browser development and the layout of the code are in
[docs/development.md](docs/development.md).

## 📄 License

[GNU General Public License v2.0](LICENSE).
