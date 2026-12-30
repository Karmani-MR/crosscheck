# Architecture

```
src/ui  ->  src/app (Store)  ->  src/page (text in, text out)
                             ->  src/runtime  ->  src/providers
        ->  src/app (Agents) ->  src/runtime, src/agent-files
```

- **Page** (`src/page/`): pure functions from page text to page text. No Obsidian, no clock. The format is in [PAGE_FORMAT.md](PAGE_FORMAT.md).
- **Providers** (`src/providers/`): data and parsers for each tool, and in `own.ts` what makes an AI the user added valid. See [ADDING_A_PROVIDER.md](ADDING_A_PROVIDER.md).
- **Runtime** (`src/runtime/`): finds tools, starts them without a shell, stops them and cleans up after a crash. `server.ts` asks a server on this computer or a service online, with a key that `key.ts` reads for that one request.
- **App** (`src/app/`): the store. It alone changes chats, builds the text to send and starts runs. `agents.ts` runs agents.
- **File gate** (`src/agent-files/`): the only code that changes notes that are not chats. See [AGENT_FILES.md](AGENT_FILES.md).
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

## One agent run

`src/app/agents-contract.ts` is what the UI sees.

1. `prepare` asks the gate for the picked notes and builds the text. The plan it returns can be used once, and only as that same object.
2. `run` reads the notes again. The text must still be the same. The run is saved as "working" in `runs.json` before Codex starts.
3. Codex runs as for a chat, with its tools off, with the gate's reply format. Right before it starts, after the sign-in check, `run.ts` asks `stillAllowed`. That is the same check as in step 2, and nothing is waited for between it and the start. If something changed, nothing is sent and the run ends as failed. Anything else that can take a right away belongs in `recheck` in `src/app/agents.ts`.
4. The run is saved as "changing". The gate checks the whole list of changes, saves its own record and applies them one by one, asking before each whether this very agent may still work.
5. Approve, leave out and undo go to the gate one change at a time, and only for the record that was on screen.

`runs.json` and the gate's records are in a private folder outside the vault. The gate's record is what counts: `runs.json` only labels it. At a start, "working" and "changing" become "interrupted". The agents, their folders and the switch are in `agents.json` beside it. They are not in local storage, which reaches the disk seconds late: after a crash, a folder right that was just taken away came back.

Each run in `runs.json` holds what is needed to decide whether it may go into a later task:

- `from`: every folder behind it, and `notes`: every note behind it, each with its path and which file it was. Both include what its earlier messages drew on.
- `sent`: the notes this run itself was given, each with its path and `print`, the SHA-256 of its text. No text of a note is in `runs.json`.
- `took`: the IDs of the earlier runs that went along.

`src/app/agent-fresh.ts` compares each `print` with the note as it is now, both in the file and in each open editor that holds something else. If one of them differs, only a chain of writes in the gate's records can explain it: made by the same agent, done and not undone, by the run itself or after it began. A note the run itself wrote is compared with what it wrote too. The texts in those records also show whether every line from then is still there, in the same order. If a line was removed or replaced, also with approval, or no such chain explains the difference, the run is out of date, and so is every run that took it along. A run without `sent` or `took`, from before they were kept, is always out of date. `Plan.omitted` names the recent ones. `addBack` lets one in for one text only, and only while its notes are exactly as they were on screen.

## One draft of an agent

`agent-draft.ts` holds the text, the reply format and the check of the answer, without Obsidian. `agent-drafter.ts` runs it like a chat's question, with the same limits on tools and with memory off. Its `noDrafts` is the only rule for which AI may write a draft: none that `locked.ts` locks. The page asks it, `prepare` asks it before it looks at any text, and `write` asks it again. A draft and a run of an agent never overlap: `Agents.holdForDraft` sees to that. `src/ui/agents/describe.ts` is the conversation. It knows the form only through `DraftForm`, and `fill` there is its one way in. The form draws itself again around the conversation, which stays in the page, so the cursor in it is not lost. Suggested folders are a type of their own, `FolderIdea`, because every folder in an `AgentDraft` becomes a right when it is saved.

## Run states

A turn on disk is waiting, answered, failed, stopped, interrupted or pasted. A waiting turn that this app is not running is marked interrupted if this device started it, or once its time limit has passed. Until then it may be running on another computer. Nothing is ever retried automatically.

## Names tests rely on

View types are `crosscheck-page`, `crosscheck-list`, `crosscheck-assistant` and `crosscheck-agents`. Command IDs are `new-page`, `open-list`, `open-page`, `open-note-as-page`, `sample-page`, `start-from-note`, `copy-page`, `paste-chat`, `open-assistant` and `open-agents`.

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
| `[data-agents="switch"]` | The switch for agents |
| `.crosscheck-own-form [data-own="name"]` | Form for an added AI. Fields are `name`, `url`, `env`, `file`, `args`, `model`, as far as they apply |

## Testing

- `npm test`: unit and property tests.
- `node test/ui/drafting.mjs`: the conversation that drafts an agent, in a headless Chrome with a stand-in for Obsidian and the AI. `CHROME` is the path of the browser.
- `npm run test:obsidian`: a real Obsidian on Linux with `xvfb`: 1.16.2, or the version in `OBSIDIAN_VERSION`. It uses a throwaway copy of the fictional vault in `test/obsidian/vault`. `test/obsidian/harness.mjs` builds the plugin privately for each run, so runs do not disturb each other.
