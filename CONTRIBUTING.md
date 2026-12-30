# Contributing

Bug reports, fixes and documentation improvements are welcome. For a larger change, [open an issue](https://github.com/daocodotorg/brand-brain/issues) first so we can agree on the approach.

## Set up

Use Bun 1.3.14 and Node.js 22.24.0.

```sh
git clone https://github.com/daocodotorg/brand-brain.git
cd brand-brain
bun install --frozen-lockfile
bun run check
```

`bun run check` runs the type checker, tests and production build. With Docker running, `BRAIN_RECOVERY_TEST=1 bun run check` adds tests against disposable databases. To try the app, follow [Self-host with Docker](README.md#self-host-with-docker).

## Open a pull request

- Keep it to one change and explain the problem it solves.
- Add or update a test when behavior changes.
- For changes in `src/web`, follow [AGENTS.md](AGENTS.md) and include screenshots in light and dark themes.
- Run `bun run check` before you push. A maintainer approves CI runs for outside contributors.

Use made-up brands and data in tests, screenshots and issues. Remove tokens and setup codes from logs.

Contributions are accepted under the [Apache License 2.0](LICENSE).
