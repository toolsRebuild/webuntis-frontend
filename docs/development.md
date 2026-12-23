# Development

How to build, run and test the app from source. For how the code is
organised, see [architecture.md](architecture.md).

## Requirements

- Go 1.24+
- Node 22+ with pnpm
- Rust plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/),
  for the desktop app only

## Quick start

```bash
git clone https://github.com/toolsRebuild/webuntis-frontend
cd webuntis-frontend/desktop && pnpm install && cd ..

make app        # desktop app (builds the backend sidecar first)
```

Or run it in a browser while developing, with two terminals:

```bash
make backend-dev   # untisd on 127.0.0.1:47800
make dev           # Vite on http://localhost:1420
```

Then open the link that `make backend-dev` prints
(`http://localhost:1420/#token=…`). The token changes on every start,
because other users of the machine could otherwise use your backend to run
programs as you. On a machine that only you use, you can keep one token
and open the link just once:

```bash
cd backend && go run ./cmd/untisd -dev -token something
```

The app starts with **sample data**: a made-up school, student, teachers
and rooms, generated relative to the current week so that every lesson
state, countdown and notification shows up. It is the same data as in
the README screenshot. `make backend-dev` uses your normal settings file,
so once you have logged in it shows your real timetable instead.

Only one `untisd` can use a settings file, and the desktop app runs only once.
So close the installed app before `make app`. `make backend-dev` can run
beside it with settings of its own:

```bash
make backend-dev ARGS="-settings $HOME/untis-dev/settings.json"
```

## Make targets

| Command | What it does |
|---|---|
| `make app` | desktop app in development mode |
| `make web` | web edition: one `untisd` with the frontend built in (`backend/bin/untisd`) |
| `make backend-dev` | backend on port 47800, for `make dev`; prints the link to open |
| `make dev` | frontend dev server |
| `make test` | Go, TypeScript, Rust and release script tests |
| `make lint` | `go vet`, the Go tests and `tsc` |
| `make build` | desktop bundle for this platform |

`scripts/release.sh` builds every release artefact.

## Rules

- Every change comes with tests, and CI must be green before a pull
  request is merged.
- Tests only use made-up data and never talk to a real WebUntis or run
  the real `untis` CLI.

## Where things live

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

To add a feature, see [Adding a module](architecture.md#adding-a-module).
