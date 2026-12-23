# Changelog

All notable changes to this project. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions
follow [Semantic Versioning](https://semver.org/).

## [1.4.0] - 2026-12-23

Mostly bug fixes: changes are no longer lost, notifications are right, and
the app recovers by itself when something goes wrong.

### Added

- Desktop app: when the backend crashes, the app starts it again by itself
  and goes on where it was. After more than five crashes in five minutes
  the start screen says why, and **Retry** starts it again.
- Starting the app twice no longer causes trouble. The desktop app brings its
  running window to the front, and the web edition opens the page of the
  running one. With several tabs open, no homework mark or history entry is
  lost, and a change is announced by one tab instead of each.
- The files of a release have a signed proof of where they were built.
  `docs/install.md` says how to check it.

### Changed

- Web edition: a custom stylesheet can no longer load fonts or images from
  the internet, as in the desktop app. See **Security**.
- A desktop app and a web edition cannot use the same settings file at the
  same time any more. The second one says what is running.
- Lessons outside of **First period shown** and **Last period shown** are
  hidden instead of squeezed into the edge of the timetable.

### Security

- The web edition has the same strict content policy as the desktop app. A
  custom stylesheet, for example from a shared settings file, could tell
  others when the app is opened, and other websites could put its files
  into a frame.

### Fixed

- Settings and marks:
  - A change made right before the window or the tab is closed, or before a
    reload, is saved.
  - After a failed save the app tries again and says so. Before, nothing was
    saved any more until it was opened again.
  - Done and read marks stay when their homework or message is not in the
    current data.
  - A settings file that is broken or has values of the wrong type no
    longer stops the app. A broken file is renamed and the app starts with
    the defaults.
  - Settings of subjects with a dot in their code, such as `D.LK`, work.
- Notifications:
  - Hidden subjects, the subject filter, **Hide cancelled lessons
    everywhere** and **Hide lessons your class was removed from** apply to
    notifications too. When a hidden subject takes the place of a lesson
    that is shown, this is still announced.
  - When WebUntis fails to send a part of the data, its lessons and exams
    are no longer announced as removed and later as new.
  - Parallel groups of the same subject are no longer mixed up.
- Loading data:
  - **Refresh now** always asks WebUntis. During a background refresh it
    could show data that was some minutes old.
  - An older answer no longer replaces a newer one, for example the sample
    data after logging in.
  - One entry without a date no longer breaks the page.
  - "Backend offline" is no longer shown after a refresh that only failed.
  - A call that takes too long is ended together with the programs it
    started, such as a browser. So are running calls when the app is closed.
  - The memory use no longer grows with every week that is opened.
- The window closes even if the page does not answer any more.
- Keyboard shortcuts do nothing while a dialog is open.
- Web edition: the printed link is right for other loopback addresses, such
  as `-addr [::1]:8080`.
- **Extra arguments** are also passed to the code lookup.

### Known limits

- The desktop app can run only once per user session, also with different
  settings folders.
- A list that two windows change at the same moment, such as the filtered
  subjects, still follows the last one. That does not concern the marks.
- Changes that wait while the backend is down are lost if the app is closed
  before it is back.

## [1.3.1] - 2026-12-15

Security fixes. Please update, above all if you use the web edition on a
computer that other people use too, or import settings files from others.

### Security

- Web edition: other users of the same computer could read the app's
  access token from its page, and with it change the settings and run
  programs as you. The page no longer contains the token. `untisd -web`
  opens the browser with a private link and prints it, and the page
  remembers the token, so reloading and more tabs keep working. A page
  without it asks for the link.
- `untisd -dev` uses a random token instead of the fixed `dev`.
- **Import** of a settings file could silently make the app run any
  program, replace its stylesheet and wipe the history and marks. It now
  asks first and says how many settings change. The risky values are
  shown in full, and each is only taken over if you tick it.
- **Export** and **Copy JSON** leave out local paths, the data source, the
  notification history and the done and read marks.

### Fixed

- A lesson whose subject was replaced follows the new subject: hiding or
  filtering by the old one no longer affects it, and it has the new one's
  colour and emoji.
- Exams and homework that only came into view because a day has passed
  are no longer announced as new.

### Known limits

- Web edition: after updating from 1.3.0, the open tab asks for the
  private link once. Use the new tab that opens, or the address printed in
  the terminal if you use `-no-browser` or your browser cannot open the
  file that leads there (for example Firefox from a snap).
- Web edition: a website that guesses the port of the running app can make
  its tabs ask for the private link again. It gets no access. Opening the
  printed link helps.

## [1.3.0] - 2026-11-28

One program, and logging in happens in the app: download, start, press
**Log in**.

### Added

- **Log in** in the top bar while sample data is shown, in the error
  banner when untis is not set up or WebUntis rejected the login, under
  **Settings › Data source › WebUntis account** and in the command
  palette. The dialog finds your school while you type its name or town
  (or takes any WebUntis URL you paste), then asks for username and
  password. The login is tested before anything is saved; afterwards the
  app switches to your real timetable. The password is not logged and
  not stored in the app's settings.

### Changed

- `untis` is built into `untisd` as a library (webuntis-scraper 1.3.0,
  `github.com/toolsRebuild/webuntis-scraper/go/untis`, pinned in
  `backend/go.mod`). Releases no longer carry a separate `untis`
  program, and nothing has to be installed besides the app. The login and
  data live where the `untis` command keeps them (`~/.config/untis/`), so
  a separately installed `untis` shares them.
- **Settings › Data source › untis executable** is empty by default,
  which uses the built-in `untis`. A name or path there runs that program
  instead, e.g. the Python version for accounts with 2FA or SSO.

### Removed

- The `untis` program next to the app (1.2.0) and `UNTIS_CLI_VERSION`;
  the library version in `backend/go.mod` replaces both.

## [1.2.0] - 2026-11-28

The `untis` CLI now comes with the app: no Python, pipx or Chromium to
install before you can see your real timetable.

### Added

- Every release ships the `untis` CLI 1.1.0 (the Go version from
  [webuntis-scraper](https://github.com/toolsRebuild/webuntis-scraper/releases/tag/v1.1.0))
  next to the app: as a second sidecar in the desktop app, and in the
  portable folders and every web edition archive. Its version is pinned in
  `UNTIS_CLI_VERSION`; the release build downloads exactly that release
  and checks it against its `SHA256SUMS`.
- With the default executable `untis`, the app runs the bundled CLI and
  only falls back to the one in your `PATH` when there is none. A path in
  **Settings › Data source › Executable** still wins.
- The update button replaces the bundled CLI together with the app.

### Changed

- The release workflow publishes the release right away instead of
  leaving a draft.
- The "untis CLI not found" message points to the webuntis-scraper
  downloads instead of `pipx`.

### Known limits

- The bundled Go CLI logs in over plain HTTP only. Accounts that need the
  browser login (2FA, SSO) keep using the Python CLI: set its path in
  **Settings › Data source › Executable**.

## [1.1.1] - 2026-11-27

The first release that reaches 1.1.0 through the update button: press
**Update to 1.1.1** in the top bar instead of downloading it by hand.

### Fixed

- Changes found while no window was open are no longer lost. The backend
  keeps the last 50 change events, and a window that reconnects (the web
  edition's tab reopened, the app waking from sleep, the first refresh
  racing the page at startup) receives the ones it missed.
- Quiet hours work across midnight (22:00 to 6:30) and accept times like
  `22`, `22.00` or `6:30`. The fields save the time as HH:MM and mark
  input that is not a time instead of saving it.
- Timetable: an invalid `?date=` in the address (a typo in a bookmark) no
  longer freezes the app; the view falls back to today.

## [1.1.0] - 2026-11-13

The app can now update itself. Version 1.0.0 has no updater, so this
release has to be installed by hand once; later versions arrive through
the update button (see "Updating" in the installation guide).

### Added

- Update button: the app looks for a newer release once a day and shows
  an **Update to …** button in the top bar when there is one. Pressing it
  downloads the file that matches the platform and the way the app was
  installed, verifies it against the release's `SHA256SUMS` and installs
  it: AppImage, portable folders and the web edition are replaced in
  place and restarted, Windows installers and the macOS disk image are
  opened, `.deb`/`.rpm` packages are downloaded with the command to
  install them. Nothing is downloaded before the button is pressed.
- **Settings › General › Check for updates** switches the daily check off;
  **Status** shows the result of the last check and has **Check now**.
- Portable archives contain a `portable.txt` marker, and
  `untisd -version` of the web edition names the archive it came from.

### Fixed

- Timetable: stepping to another week or day no longer rebuilds the whole
  view, jumps back to the top and drops the keyboard focus.
- Status: last refresh, next refresh and last error follow background
  refreshes instead of going stale.
- A request that is cancelled (a closed or reloaded window) no longer
  fails the refresh it shared a CLI call with, which showed "untis did
  not answer in time" for a healthy backend.
- Settings written in quick succession can no longer leave the backend on
  the older one, e.g. on sample data after switching to the untis CLI.

## [1.0.0] - 2026-10-21

First release.

### Added

- Desktop app for Windows, macOS and Linux (Tauri) and a web edition
  (`untisd -web`) that runs in the browser on every platform Go supports,
  including FreeBSD, OpenBSD, NetBSD and DragonFly BSD.
- Go backend that drives the `untis` CLI, with a built-in, fully fictional
  sample school so the app works without an account.
- Dashboard with configurable widgets: now & next, agenda, upcoming
  changes, week stats, exams, homework, absences, messages, next break and
  recent notifications.
- Timetable by week or day with a period or true-time scale, parallel
  groups, merged double lessons, a current-time line, holidays and lesson
  details.
- Exams, homework, absences, messages and holidays views; local "done" and
  "read" marks.
- Change notifications (in-app and desktop) per change type, with quiet
  hours and grouping.
- Subject names, colours, emoji, hiding and only/except filters.
- Theme engine: modes, palettes, presets, accent and state colours, four
  state styles, fonts, density, radius, custom CSS.
- English and German; first day of week, 12/24 h clock, date format,
  relative dates.
- Command palette (Ctrl/Cmd+K) and rebindable keyboard shortcuts,
  including two-key sequences.
- 127 settings in 20 sections, with search, import, export and reset.

[1.4.0]: https://github.com/toolsRebuild/webuntis-frontend/releases/tag/v1.4.0
[1.3.1]: https://github.com/toolsRebuild/webuntis-frontend/releases/tag/v1.3.1
[1.3.0]: https://github.com/toolsRebuild/webuntis-frontend/releases/tag/v1.3.0
[1.2.0]: https://github.com/toolsRebuild/webuntis-frontend/releases/tag/v1.2.0
[1.1.1]: https://github.com/seesee010/webuntis-frontend/releases/tag/v1.1.1
[1.1.0]: https://github.com/seesee010/webuntis-frontend/releases/tag/v1.1.0
[1.0.0]: https://github.com/seesee010/webuntis-frontend/releases/tag/v1.0.0
