# Architecture

```
src/ui  ->  src/app (Store)  ->  src/page (text in, text out)
                             ->  src/runtime  ->  src/providers
```

- **Page** (`src/page/`): pure functions from page text to page text. No Obsidian, no clock. The format is in [PAGE_FORMAT.md](PAGE_FORMAT.md).
- **Providers** (`src/providers/`): data and parsers for each tool. See [ADDING_A_PROVIDER.md](ADDING_A_PROVIDER.md).
- **Runtime** (`src/runtime/`): finds tools, starts them without a shell, stops them and cleans up after a crash.
- **App** (`src/app/`): the store. The only code that touches the vault, builds the packet and starts runs.
- **UI** (`src/ui/`): draws a `Snapshot` and a `PageView` and calls the store. It holds no facts of its own.

## One turn

1. `preview` builds the packet. The user may edit it.
2. `send` calls `begin` inside `vault.process`. The question is on disk before anything runs.
3. The runtime runs the tool with the packet on standard input.
4. `readReply` checks the reply against the page as it is now.
5. `finish` replaces the waiting callout. A valid challenge also marks its decision.
6. The user settles proposals one at a time. Each one is its own small edit.

Every turn sends a full packet, so no tool needs its own memory of the conversation, and switching costs nothing.

## Run states

A turn on disk is waiting, answered, failed, stopped, interrupted or pasted. A waiting turn that this app is not running is marked interrupted if this device started it, or once its time limit has passed. Until then it may be running on another computer. Nothing is ever retried automatically.

## File ownership

One owner per path. Ask the owner for a change instead of making it.

| Owner | Paths |
| --- | --- |
| Lead | `src/main.ts`, `src/app/`, `src/runtime/`, `src/providers/`, `src/page/model.ts`, `src/page/contract.ts`, `test/*.test.ts`, `test/fixtures/fake-cli.mjs`, `test/obsidian/harness.mjs`, `test/obsidian/smoke.mjs`, `docs/ARCHITECTURE.md`, `docs/PAGE_FORMAT.md`, `docs/ADDING_A_PROVIDER.md`, `package.json`, `package-lock.json`, `tsconfig.json`, `manifest.json`, `versions.json` |
| Page engine | everything else in `src/page/`, `test/page/` |
| UI | `src/ui/`, `styles.css`, `test/ui/` |
| Release | `.github/`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, `images/`, `test/e2e/`, `test/fixtures/fake-tool.mjs`, `test/obsidian/vault/` |

## Names tests rely on

View types are `crosscheck-page` and `crosscheck-list`. Command IDs are `new-page`, `open-list`, `open-page`, `sample-page`, `start-from-note`, `copy-page` and `paste-chat`.

| Selector | Meaning |
| --- | --- |
| `[data-cc="question"]`, `[data-cc="send"]`, `[data-cc="stop"]`, `[data-cc="elapsed"]` | Composer |
| `[data-cc="provider"]`, `[data-cc="model"]` | Pickers. Both work with a native `select` or an `input` |
| `[data-cc="preview"]`, `[data-cc="packet"]` | Button that shows the packet, and its editable text |
| `[data-turn="t1"][data-state]` | A turn. `data-state` is the turn state |
| `[data-proposal="p1"][data-state]` | A proposal, with `[data-action="accept"]`, `edit`, `reject` |
| `[data-item="d1"][data-state]` | An item, with `[data-action="keep"]`, `reopen`, `still-holds`. `data-flagged` is present when it needs another look |
| `[data-group="needs-you"] [data-page="path"]` | List entry. Groups are `needs-you`, `running`, `quiet` |
| `[data-provider="codex"][data-state]` | Settings row |

## Testing

- `npm test`: unit and property tests.
- `npm run test:obsidian`: a real Obsidian 1.12.7 on Linux with `xvfb`. It uses a throwaway copy of the fictional vault in `test/obsidian/vault`. `test/obsidian/harness.mjs` builds the plugin privately for each run, so runs do not disturb each other.
