# Architecture

```
src/ui  ->  src/app (Store)  ->  src/page (text in, text out)
                             ->  src/runtime  ->  src/providers
```

- **Page** (`src/page/`): pure functions from page text to page text. No Obsidian, no clock. The format is in [PAGE_FORMAT.md](PAGE_FORMAT.md).
- **Providers** (`src/providers/`): data and parsers for each tool, and in `own.ts` what makes an AI the user added valid. See [ADDING_A_PROVIDER.md](ADDING_A_PROVIDER.md).
- **Runtime** (`src/runtime/`): finds tools, starts them without a shell, stops them and cleans up after a crash. `server.ts` asks a server on this computer or a service online, with a key that `key.ts` reads for that one request.
- **App** (`src/app/`): the store. The only code that touches the vault, builds the packet and starts runs.
- **Voice** (`src/voice/`): one microphone and one reading voice for all open chats. It gives words to the question field and never touches the store. `SpeechEngine` in `engine.ts` is all that another speech-to-text tool has to provide: say what is missing, and turn a sound file into text. `yap.ts` is the one in use.
- **UI** (`src/ui/`): draws a `Snapshot` and a `PageView` and calls the store. It holds no facts of its own.

## One turn

1. `preview` builds the packet. The user may edit it.
2. `send` calls `begin`. The question is on disk before anything runs.
3. The runtime runs the tool with the packet on standard input.
4. `readReply` checks the reply against the page as it is now.
5. `finish` makes the answer's file and points the turn's line at it. A valid challenge also marks its decision.
6. The user settles proposals one at a time. Each one is its own small edit.

Every change goes the same way: read the note and its answer files, prepare the edit, write the new answer file and read it back, then change the note in `vault.process`, but only if it is still the text the edit was made for. Otherwise it starts again, up to three times. Answer files are named after their content and never changed, so an old name can't come to mean something new.

Every turn sends a full packet, so no tool needs its own memory of the conversation, and switching costs nothing.

Added AIs are kept in Obsidian's local storage under `crosscheck-own-ais`, and checked again each time they are read. They never go into `data.json`, which may sync.

## Run states

A turn on disk is waiting, answered, failed, stopped, interrupted or pasted. A waiting turn that this app is not running is marked interrupted if this device started it, or once its time limit has passed. Until then it may be running on another computer. Nothing is ever retried automatically.

## Names tests rely on

View types are `crosscheck-page`, `crosscheck-list` and `crosscheck-assistant`. Command IDs are `new-page`, `open-list`, `open-page`, `open-note-as-page`, `sample-page`, `start-from-note`, `copy-page`, `paste-chat` and `open-assistant`.

| Selector | Meaning |
| --- | --- |
| `[data-cc="question"]`, `[data-cc="send"]`, `[data-cc="stop"]`, `[data-cc="elapsed"]` | Composer |
| `[data-cc="provider"]`, `[data-cc="model"]` | Pickers. Both work with a native `select` or an `input` |
| `[data-cc="preview"]`, `[data-cc="packet"]` | Button that shows the packet, and its editable text |
| `[data-cc="mic"]`, `[data-cc="cancel-voice"]`, `[data-cc="stop-reading"]`, `[data-cc="read"]` | Microphone, and reading aloud |
| `[data-turn="t1"][data-state]` | A turn. `data-state` is the turn state |
| `[data-proposal="p1"][data-state]` | A proposal, with `[data-action="accept"]`, `edit`, `reject` |
| `[data-item="d1"][data-state]` | An item, with `[data-action="keep"]`, `reopen`, `still-holds`. `data-flagged` is present when it needs another look |
| `[data-group="needs-you"] [data-page="path"]` | List entry. Groups are `needs-you`, `running`, `quiet` |
| `[data-provider="codex"][data-state]` | Settings row |
| `[data-memory="codex"]` | Its memory switch |
| `.crosscheck-own-form [data-own="name"]` | Form for an added AI. Fields are `name`, `url`, `env`, `file`, `args`, `model`, as far as they apply |

## Testing

- `npm test`: unit and property tests.
- `npm run test:obsidian`: a real Obsidian on Linux with `xvfb`: 1.16.2, or the version in `OBSIDIAN_VERSION`. It uses a throwaway copy of the fictional vault in `test/obsidian/vault`. `test/obsidian/harness.mjs` builds the plugin privately for each run, so runs do not disturb each other.
