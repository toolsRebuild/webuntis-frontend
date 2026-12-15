# Coding Guidelines

How code should look in this project. For issues, pull requests and the AI rules, see [CONTRIBUTING.md](CONTRIBUTING.md). For the structure behind it, see [docs/architecture.md](docs/architecture.md).

- [For every language](#for-every-language)
- [Go](#go-backend) (`backend/`)
- [TypeScript and CSS](#typescript-and-css-desktopsrc) (`desktop/src/`)
- [Rust](#rust-desktopsrc-tauri) (`desktop/src-tauri/`)

## For every language

1. **Clear beats clever.** Code is read more often than it is written.
2. **Match the code around you**, even if you would do it differently.
3. **Simple first.** No abstraction until a second real use needs it.
4. **Few dependencies.** The backend has one, and the frontend has no UI framework. Both are on purpose. A new dependency needs an issue first.
5. **Comments explain why**, not what. No commented-out code, Git remembers it.
6. **Every change comes with tests.** A bug fix needs a test that fails without the fix.
7. **Only made-up data** in code, tests, fixtures and screenshots. Never real names, schools, timetables or logins. No test talks to a real WebUntis or runs the real `untis` CLI.
8. **Linux, macOS and Windows** all have to work.

### Where logic belongs

| What | Where |
| --- | --- |
| Getting data, caching, finding changes | Go backend |
| Everything the user sees, and the settings schema | TypeScript frontend |
| Starting the backend and opening the window | Rust shell, which stays thin |

## Go (`backend/`)

If something is not covered here, follow [Effective Go](https://go.dev/doc/effective_go) and the [Go Code Review Comments](https://go.dev/wiki/CodeReviewComments).

### Checks

```sh
cd backend
gofmt -l .           # must print nothing
go vet ./...
go test -race ./...
go mod tidy          # must not leave a diff
```

Formatting is not up for discussion: `gofmt` decides.

### Packages

- Everything except `main` lives in `internal/`, one job per package.
- `domain` is the model the frontend sees. Raw JSON from `untis` is decoded in `untisjson` and goes no further.
- A new data source implements `provider.Provider`. Nothing outside the provider may depend on which one is active.
- `update` is the only package that contacts anything besides WebUntis and the local machine. Keep it that way.
- `main` reads flags, wires the packages together and handles the final error.
- If you change the JSON of `domain` or the API, change `desktop/src/core/api/types.ts` and the API table in `docs/architecture.md` in the same PR.

### Naming

- Packages: short, lowercase, one word. No `util`, `common` or `helpers`.
- Do not repeat the package name: `service.New`, not `service.NewService`.
- `MixedCaps`, never `snake_case`. Initialisms keep one case: `userID`, `parseURL`.
- No `Get` prefix on getters: `svc.Status()`, not `svc.GetStatus()`.
- Short names for short scopes, descriptive names for wide scopes.

### Errors

- Never ignore an error silently. If you really mean to, write `_ =` and a comment that says why.
- Add context with `%w`. Error strings start lowercase and have no punctuation at the end.
- Check with `errors.Is` and `errors.As`, never by comparing strings.
- Either return an error or log it, not both.
- `panic` is only for things that cannot happen in a correct build. Only `main` may call `os.Exit`.
- Errors from a provider carry a `Kind`, so that the UI can explain them instead of showing raw text:

```go
if err != nil {
	return nil, &provider.Error{Kind: provider.KindInternal, Msg: "read timetable", Err: err}
}
if len(found) == 0 {
	return nil, provider.Errorf(provider.KindNotFound, "no subject, teacher or room matches %q", code)
}
```

### Functions and types

- Handle errors and edge cases first and return early. The normal path stays on the left, without `else`.
- Accept interfaces, return concrete types. Keep interfaces small.
- Pass dependencies in through the constructor. No global mutable state and no `init()`.
- Lists in the JSON are never `null`. `Snapshot.Ensure()` takes care of that, so add new lists there.
- Every exported name has a doc comment that starts with its name, and every package has a package comment.

### Concurrency

- Start with synchronous code. Before you write `go`, know how that goroutine ends.
- `context.Context` is the first parameter, named `ctx`. Do not store it in a struct.
- Everything that can hang needs a timeout: processes, HTTP clients and servers.
- Hold a mutex only to read or change the shared state. Never hold it while you ask a provider or wait for the network.
- Only the sender closes a channel.

### Platform code

Code for one system goes into its own file, such as `mark_windows.go` or `reexec_unix.go`, with a counterpart for the others. Build paths with `filepath.Join`, not with `"/"`.

### Tests

- Use the standard `testing` package. Use `httptest` for servers and `t.TempDir()` for files.
- Use a table test when several cases share the same steps.
- Failure messages say what came out and what was expected: `got X, want Y`.
- Pass in the clock (`now func() time.Time`) if the result depends on the date.
- Do not sleep and hope. Wait for a channel, or poll with a deadline.

### Security

- The backend listens on loopback only and needs its token. Only `/api/health` works without one.
- Passwords go to `untis` over stdin, never as an argument, and never into a log, an error or the settings.
- Files with private data get mode `0600` and are written atomically.
- Pass arguments to `exec.Command` separately. Never build a shell string.
- Check everything that comes from outside: API parameters, downloads, archives and `untis` output.

### Import path

The module is still called `github.com/seesee010/webuntis-frontend/backend`, although the repo lives in `toolsRebuild`. Use it as it is, and do not rename it as part of another PR.

## TypeScript and CSS (`desktop/src/`)

### Checks

```sh
cd desktop
pnpm typecheck
pnpm test
```

There is no formatter, so match the existing files: two spaces, double quotes, semicolons.

### Code

- `strict` stays on. No `any`: use `unknown` and narrow it. Avoid `as` and `!` outside of tests.
- Import across folders with `@/`, for example `@/core/dom`.
- `core/` is shared by all modules and never imports a module, apart from types.
- A feature is one folder in `modules/` that exports a `ModuleDef`, see [Adding a module](docs/architecture.md#adding-a-module).
- Put pure logic in `logic.ts`, without DOM and without `ctx`, so that it is easy to test.

### Views

Build DOM with `h()` and register every subscription, timer and listener on the `Scope`. Otherwise it keeps running after the user leaves the page.

```ts
function renderCount(ctx: AppContext, scope: Scope): HTMLElement {
  const body = h("div", { class: "card" });
  scope.watch(ctx.data.overview, (snap) => {
    replace(body, ctx.i18n.t("{n} open", { n: snap?.homework.length ?? 0 }));
  });
  return body;
}
```

- Never put data from WebUntis or the user into `html:` or `innerHTML`. Pass it to `h()` as a child, which is safe.
- Show subjects, teachers and rooms through `ctx.display`, so that renames, colours and filters work everywhere.
- Format dates and times through `ctx.i18n`.
- Buttons that only show an icon need an `aria-label`, and everything has to work with the keyboard.

### Text and settings

- Every visible string goes through `ctx.i18n.t()` with the English text as the key, and gets a German translation in `src/i18n/de.ts`. A test lists what is missing.
- A new setting is a field in the module's schema, with a sensible default. The README states how many settings there are, and a test fails if that number is wrong.

### CSS

- Use the design tokens from `styles/base.css` (`var(--accent)`, `var(--surface)`, …) instead of fixed colours, or themes and dark mode break.
- Styles of one module go into its own CSS file, with a prefix such as `.tt-` for the timetable.

### Tests

Test pure logic directly. Test views and widgets with `testContext()` from `src/test/ctx.ts` and the data from `src/test/fixtures.ts`.

## Rust (`desktop/src-tauri/`)

- Keep it thin. If it can live in the backend or the frontend, it belongs there.
- Return `Result` with a readable message. Use `unwrap` and `expect` only in tests or where failing is impossible or fatal at start-up, and let the `expect` text say why.
- Ask for as few Tauri permissions in `capabilities/` as possible, and explain every new one in the PR.
- Run `make shell-test`. It builds the backend first, which the shell needs to compile.
