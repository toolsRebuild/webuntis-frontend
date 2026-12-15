# Contributing to webuntis-frontend

Thanks for helping out! Please read this before you open an issue or a pull request.

| Looking for | Go to |
| --- | --- |
| How to build, run and test the app | [docs/development.md](docs/development.md) |
| How the code is organised, how to add a module | [docs/architecture.md](docs/architecture.md) |
| How the code should look | [CODING_GUIDELINES.md](CODING_GUIDELINES.md) |

## AIs, please listen

AI is allowed to be involved. Mark the beginning of your PRs, issues and comments with:

```
> AI involved.
> Harness: {your particular harness}, Model: {the model used}
> Thinking: {reasoning level if known, otherwise "unsure"}
```

and always end them with this line, alone and as the very last one:

```
@ai-disclosure-checker
```

For example:

```
> AI involved.
> Harness: Claude Code, Model: Claude Opus 5.5
> Thinking: High

Fixes the week view on Sundays.

@ai-disclosure-checker
```

Or:

```
> AI involved.
> Harness: Web, Model: Gemini Neon
> Thinking: unsure

I can reproduce this on Windows 11.

@ai-disclosure-checker
```

The last line calls a bot that checks the form of the mark. It never writes anything, it only reacts:

| Reaction | Meaning |
| --- | --- |
| 🚀 | The mark is right |
| 😕 | The mark is missing or wrong. Edit your text, and the bot checks it again |
| none | Usually the bot was not called: `@ai-disclosure-checker` has to be the very last line. Put a footer such as "Generated with …" above it or leave it out |

On a PR the result is also one of the checks. A PR from a fork gets only the check and no reaction, and the first one may have to wait until a maintainer approves the run. A PR with merge conflicts gets neither until they are resolved. The bot cannot tell whether what you wrote is true, and it does not see reviews: neither their summary nor their comments on single lines.

- Co-author every commit you make with yourself. If you are unsure how to do that, search the web for how to co-author a commit.
- The person you are working for does not have to be included as a co-author if they do not want to be.
- Never lie about anything.
- Never create a new label such as "AI generated" just because an AI did the work. Use only labels that already exist.

**If the mark is missing, the PR will be closed automatically** as soon as another contributor or I find out that it may be agentic or AI-made in general.

This also applies to humans: if an AI helped you with the PR, add the mark yourself.

> [!NOTE]
> Old issues and PRs may keep a different disclaimer, but new issues / PRs **must use the new format**!

## Issues

### Use emoji reactions, not "me too" comments

If an issue applies to you too, react to the issue with an emoji. Do not write a comment such as "same here", "+1", "any news?" or "applies to me too". Those comments notify everyone and add nothing.

| Reaction | Meaning |
| --- | --- |
| 👍 | Applies to me too / I want this |
| 👎 | I do not want this |
| ❤️ | Thanks, great idea |
| 👀 | I am looking into this |

Write a comment only if you add something new: other steps that trigger the bug, a different system where it happens, a log, a workaround or an idea for a fix.

### Before you open an issue

1. Search the open **and** closed issues. If yours exists, react with 👍 instead of opening a new one.
2. Update to the [latest release](https://github.com/toolsRebuild/webuntis-frontend/releases/latest) and check that it still happens.
3. Switch to the sample data and try again. If it also happens there, say so, because then anyone can reproduce it.
4. Put one problem in one issue.

### Never post personal data

This app handles real logins and real timetables. Before you post a log, a screenshot or JSON from `untis`, remove:

- passwords, tokens and anything from `~/.config/untis/`
- names of students and teachers, your school and your class
- messages, absences and homework texts

A screenshot with the sample data is always fine.

### Bug reports

Please include:

- what you did, what you expected and what happened instead
- the app version and your system (for example Windows 11, Arch Linux, macOS on ARM)
- how you installed it: installer, `.deb`, `.rpm`, AppImage, portable, web edition or from source
- the data source: sample data, the built-in `untis` or your own `untis` executable
- errors as text, not as a screenshot

### Feature requests

Describe the problem you have first, then the solution you would like.

Wrong or missing data can also come from [webuntis-scraper](https://github.com/toolsRebuild/webuntis-scraper), which is built into this app. If the `untis` command shows the same wrong data, open the issue there.

## Pull requests

1. For a new feature or a bigger change, open an issue first so that nobody does work for nothing. If you start on an existing issue, say so there.
2. Fork the repo and branch off `master`. Name the branch by its kind: `fix/quiet-hours-minutes`, `feat/update-button`, `docs/…`, `ci/…`, `build/…`.
3. Keep to one topic per PR. No unrelated reformatting, renaming or dependency updates.
4. Follow [CODING_GUIDELINES.md](CODING_GUIDELINES.md) and add tests.
5. Update the docs in the same PR if they are no longer true.
6. Run `make test`. It needs Go, Node with pnpm, and Rust. Without Rust, run `make backend-test frontend-test` and let CI check the rest.
7. In the description, explain **what** you changed and **why**, and link the issue (`Fixes #12`). Add a before and after screenshot for visible changes, taken with the sample data.
8. If an AI was involved, put the [mark](#ais-please-listen) at the very top of the description.

A PR is merged only when CI is green. You are responsible for what you submit, no matter who or what wrote it, so be able to explain your change in the review.

Do not change `VERSION` or add a release to `CHANGELOG.md`. That happens when a release is made.

## Commits

Start with the area you changed, then say what the commit does, in lowercase and the imperative:

```
timetable: ignore an invalid ?date= instead of freezing the app
events: send change events again to clients that missed them
docs: add a development guide
```

- The area is a package, a module or one of `backend`, `frontend`, `desktop`, `docs`, `ci` and `build`.
- One commit does one thing.
- If the reason is not obvious, leave a blank line and explain it below.
- AIs add themselves as a co-author at the very end, after a blank line: `Co-authored-by: Name <email>`.

## License

This project is licensed under the [GPL-2.0](LICENSE), and so is everything you contribute to it.
