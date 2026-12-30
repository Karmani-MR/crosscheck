# Contributing

Bug reports and small, focused pull requests are welcome.

## Set up

You need Node.js 24 and npm.

```sh
npm ci
npm test          # unit and property tests
npm run build     # type check, then bundle main.js
```

`npm run dev` rebuilds `main.js` as you edit. To try it, copy `main.js`, `manifest.json` and `styles.css` into `.obsidian/plugins/crosscheck/` in a vault you can afford to experiment with.

## Test in a real Obsidian

These run on Linux and need `xvfb`. Obsidian 1.16.2 is downloaded into `.cache/` the first time. Set `OBSIDIAN_VERSION=1.10.6` for the oldest supported version, or `OBSIDIAN_APP` to an unpacked copy. Each run uses a throwaway copy of the fictional vault in `test/obsidian/vault`, never one of yours.

```sh
npm run test:obsidian    # settings, crash cleanup, notes during a run, keyboard use, what gets sent, and how text is stored and drawn
node test/e2e/run.mjs    # the whole product, through the visible UI
```

No test asks a real AI anything. `test/fixtures/fake-tool.mjs` stands in for Codex, Claude and Perplexity. `npm run test:codex` checks Codex's flags and needs Codex installed, but no sign-in.

## Before a pull request

- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). A change to the page format also changes [docs/PAGE_FORMAT.md](docs/PAGE_FORMAT.md) and has tests in `test/page/`.
- Keep code plain, with short comments that say why, and no new dependency unless there is no reasonable way without it.
- Use sentence case in text people see.
- Use made-up examples. No real notes, names, account details or keys in code, tests, screenshots or issues.
- Say what you ran. A parser change needs tests with real output from the tool, with anything personal removed.

To add a tool, see [docs/ADDING_A_PROVIDER.md](docs/ADDING_A_PROVIDER.md).

## Release

1. Set the new version in `manifest.json`, `package.json` and `versions.json`, and add it to [CHANGELOG.md](CHANGELOG.md).
2. Push a tag that is exactly that version, with no `v`.

The release workflow runs the tests, builds, attests the files and publishes `main.js`, `manifest.json`, `styles.css` and `crosscheck.zip`.
