# Crosscheck

Crosscheck is an Obsidian plugin that keeps one chat for each piece of work as a Markdown note, where every AI answer proposes changes, you accept or reject them, and another AI can challenge what you decided.

![A chat in dark mode. An amber line joins a new challenge from Perplexity to the decision it questions.](images/challenge-dark.png)

The kayak shop and the answers in these pictures are made up. No real AI was asked.

A challenge names one of your decisions and gives a reason. The decision turns amber until you keep it or reopen it. Reopening strikes it through, adds it to the open questions and flags whatever rested on it. Nothing is deleted.

![The same chat after reopening. The decision is struck through, it is listed under Open, and the step that rested on it asks whether it still holds.](images/reopened-dark.png)

## The first two minutes

You need Obsidian 1.10.6 or newer on a desktop computer and at least one of [Codex, Claude Code or the Perplexity CLI](#what-each-ai-tool-needs), signed in. To look around without any of them, run **Crosscheck: Open a sample chat** from the command palette. The sample is labelled as a sample and asks no AI anything.

![The sample chat in light mode, with one challenge and one proposed question waiting.](images/sample-light.png)

1. [Install the plugin](#install-by-hand) and enable it.
2. Open **Settings → Crosscheck** and check that your tool is found. **Send test question** asks it one tiny question, which counts against your plan.
3. Run **Crosscheck: New chat** and ask a question. The chat is named after your first question. There is nothing to fill in first, and you can add a goal in the note later.
4. **Show the text** shows the text of the message, and you can edit it. The tool may add its own instructions. Then press the send button, which names the AI, such as **Send to Codex**.
5. When the answer arrives, accept, edit or reject each proposed change. An answer proposes at most two, and often none. Anything beyond that, or about something that isn't open any more, stays in the answer as text.
6. Pick another AI, or another model of the same one, and ask it to check what you decided.

Other ways in and out:

- When a chat is open as a plain note, **Crosscheck: Open this note in Crosscheck**, also in the note's file menu, shows it as a chat again.
- **Crosscheck: Start a chat from this note** copies the open note's text into the goal of a new chat, which links to the original. The result stays in the chat: nothing is written back to the note you started from. A new chat never takes the name of a note you already have, so a chat started from "Price list" is called "Price list 2".
- If you keep task notes in one folder, enter it as **Task folder** in the settings. Notes there with `to: codex`, `to: claude` or `to: perplexity` and `status: pending` in their properties appear under Needs you, and clicking one starts a chat. The answer is not written back to the task note, and its status is not changed.
- **Crosscheck: Copy chat for any AI** copies the chat for an AI that has no command line, and **Crosscheck: Paste a chat** brings that conversation back into it.
- **Crosscheck: New chat** opens the chat you left empty, if there is one, instead of making another. The name comes from the words of your first question or of the chat you pasted first, on your computer, without asking an AI. A chat that you titled or whose note you renamed keeps your name, and so does the note of a chat that another note links to.
- **Crosscheck: Show my chats** lists every chat under Needs you, Running or Quiet.

## Install by hand

Crosscheck is not in the Obsidian community plugin list, so you install it by hand.

1. Download `crosscheck.zip` from the [latest release](https://github.com/Karmani-MR/crosscheck/releases/latest).
2. Extract it into your vault's `.obsidian/plugins/` folder. The `crosscheck` folder should directly contain `main.js`, `manifest.json` and `styles.css`.
3. Restart Obsidian, then enable Crosscheck under **Settings → Community plugins**. If community plugins are off, you have to turn them on first.

To update, replace those three files and keep `data.json`. To check that a download was built by this repository's release workflow, run `gh attestation verify crosscheck.zip --repo Karmani-MR/crosscheck`.

### Build from source

With Node.js 24 and npm:

```sh
git clone https://github.com/Karmani-MR/crosscheck.git
cd crosscheck
npm ci
npm test
npm run build
```

Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/crosscheck/`. To make your own version, fork the repository and see [CONTRIBUTING.md](CONTRIBUTING.md). Give a fork you publish its own `id` and `name` in `manifest.json`.

## What each AI tool needs

Crosscheck has no account, server or API key of its own. It starts a command-line tool that you have installed and signed in to, and the tool uses your plan with that provider.

| Tool | Sign in with | Where it runs | What has been tested with the real tool |
| --- | --- | --- | --- |
| [Codex](https://github.com/openai/codex) | `codex login` | On your computer, asking OpenAI's models | It answered three real questions inside Obsidian on one Mac, with two models |
| [Claude Code](https://code.claude.com/docs) | `claude auth login` | On your computer, asking Anthropic's models | Real answers have not been tested |
| [Perplexity CLI](https://github.com/perplexityai/perplexity) | `perplexity login` | In Perplexity's cloud. Needs a plan with access to Computer | Real answers have not been tested |

The automated tests use a stand-in program in place of all three.

On a Mac, Crosscheck also finds the Codex that comes with the ChatGPT app. It uses that copy only if no other is installed. If Crosscheck cannot find a tool, enter its full path in the settings. Settings shows a tool as signed in when its own status command says so, and as having answered only after it has really answered. On Windows, only `.exe` programs are started, so a tool installed as a `.cmd` script is not found.

## What is sent where

Nothing is sent until you press the send button (**Send to Codex**, for example) or **Send test question**. The text goes to the tool you picked, which passes it to that provider: OpenAI for Codex, Anthropic for Claude, Perplexity for Perplexity.

It contains:

- short instructions about the reply
- the chat's title, and its goal if you wrote one
- your decisions, open and answered questions, and unfinished next steps
- up to six recent answers or pasted chats, shortened if long
- your question

Nothing from any other note is sent. Codex adds your global `AGENTS.md`, if you have one. A goal started from a note holds a copy of that note, so it is sent with the chat. A turn that is damaged or not on this device is left out, and a chat that cannot be read is not sent. **Show the text** shows the text of the message before it goes. The tool may add its own instructions, and Codex also gets a fixed reply format, which holds field names and nothing from your notes.

If you edit a message before sending it, the chat says so. The next message in that chat is built from the whole chat again, so Crosscheck shows it to you before it can go out.

The plugin makes no network requests of its own and collects no analytics. It starts the tool without a shell, in an empty temporary folder, with the question on standard input. The tool inherits your environment variables, as it would in a terminal. If a tool is not in a usual place, Crosscheck runs your login shell once to read its `PATH`.

### What each tool can still reach

These are the settings Crosscheck passes. They depend on the tool honouring them, so they are not a guarantee.

| Tool | What Crosscheck sets | What to keep in mind |
| --- | --- | --- |
| Codex | The shell, image viewing, web search, apps, plugins and sub-agents off. Your Codex config, rules, MCP servers and skills not used. Any tool that is left may read only the empty folder the run starts in, and write nowhere | Codex still sends your global `AGENTS.md`, from your Codex folder, with every question. It has no switch for that |
| Claude | Its tools, connected MCP servers, skills and custom commands turned off at the start, safe mode, and a request not to save a session you can resume | It is a program on your computer with your user's access. It may still write some session files to disk |
| Perplexity | Runs in the cloud, with no project, no saved assets, and failing rather than waiting when it wants your approval | We found no read-only switch. It may use services connected to your account |

We checked the Codex settings with Codex 0.170.0 on Linux, with a local stand-in for the model and all 11 models it listed: attempts to read or write a file outside that folder failed. The same check passed on one Mac with Codex 0.180.0-alpha.5.1 and the 12 models it listed. It has not been run on Windows. `npm run test:codex` runs the check on your own installation.

For Claude, we have only seen these settings take effect in the start message of a signed-out Claude.

Stopping a local tool ends its process. Stopping a Perplexity question, losing the connection or closing Obsidian may leave it running online. Crosscheck says "stopped" only when Perplexity confirms it, so check the session before asking again.

An answer goes only where its own question is still waiting. If the chat is deleted, its contents are replaced or you remove the waiting question by hand, the run stays listed with a Stop button. What arrives goes into a new chat called "Answer from ...", which names the chat it came from and holds the question, the answer and its proposals. A challenge, or an answer to one of the old chat's open questions, is kept there as a comment without buttons.

Sources are given by the model. Nobody checks them, and the chat says so next to each one.

## What a chat looks like on disk

A chat is an ordinary note that you can read and edit without the plugin. The full format is in [docs/PAGE_FORMAT.md](docs/PAGE_FORMAT.md).

```markdown
---
crosscheck: 2
created: 2026-12-29
---
# Pick a booking system

## Goal
Choose one before April.

## Decided
- Use a hosted calendar ^d1

## Open
- Does it take deposits? ^q1

## Next
- [ ] Compare two paid plans ^n1

## Thread
```

The note holds what you decided, what is open and what comes next. Your own edits win: the plugin changes only the lines it needs to, and only in notes that have `crosscheck: 2` in their properties.

Each question, answer and pasted chat is a file of its own in the folder **Crosscheck answers**. The note has one line for each, with the time, the tool, the state and the file's name. An answer is kept out of the note because Obsidian and other plugins can act on text in a note, for example by loading an image or running a script. That means:

- Without the plugin, your decisions, questions and next steps are readable in the note. The answers are readable in any text editor, as JSON.
- If you use Obsidian Sync, turn on **All other types** in its settings on each device. Without it, the answer files stay behind. Crosscheck then says "This answer hasn't arrived on this device yet" and shows it once it has.
- Back up both folders. If you share only a note, its answers do not go with it. If you delete a chat, its answer files stay until you delete them.
- You can rename or move the answers folder. Crosscheck finds a file by its name anywhere in the vault. A folder whose name starts with a dot does not work.

The name of a file is a checksum of its text. If the text was changed, that turn is shown as damaged and is not sent to an AI. Crosscheck never changes or deletes an answer file.

In the lines that stay in the note, signs that Markdown or a plugin could act on are written in their wide form, so `<` appears as `＜` and `$` as `＄`. Web addresses get a wide dot or colon, so they are not links there. The exact text is in the answer file. Crosscheck's view shows it, sends it and copies it, as long as you have not edited the line. If you have, your line counts.

Only Crosscheck's own view formats answers, and links there open only when you click them. Quotes, images, HTML, wiki links, strikethrough and task boxes in answers show as written.

If a code block is left open in the note, Crosscheck names the line and neither sends nor writes there until you close it. An answer already on its way goes into a new note.

If Obsidian closes during a run, the question is already saved. The next start marks the turn "Interrupted". Nothing is ever sent again by itself.

## How to remove it

Disable Crosscheck under **Settings → Community plugins**, then delete `.obsidian/plugins/crosscheck`. Your chats stay as ordinary Markdown notes, and your answer files stay beside them.

The plugin keeps the folder names and the last-used provider in `data.json`, which is deleted with its folder. Program paths, model choices and a random ID for this computer are in Obsidian's local storage, under keys starting with `crosscheck-`, so that they do not sync. Signing out of a tool is done with the tool itself.

## Limits

- Desktop only. There is no mobile version.
- One run at a time in each chat, with a ten-minute limit.
- Answers appear when they are finished. While you wait you see the elapsed time and whatever the tool reports.
- No boards, schedules, automatic runs, API keys or local models, and no tool edits your files.
- A challenge is one model's opinion. It can be wrong, and so can the decision it leaves standing.
- How often the proposals are worth accepting has not been measured.
- Web links in an answer can be clicked. Nobody checks where they lead. When a link's words aren't its address, the address is shown beside it. This doesn't apply to links in the goal and in items you wrote, which Obsidian draws itself.
- An ID can be used again if you delete every trace of it from the note.
- If a sync tool or another program changes a chat at the same instant as Crosscheck, one of the two edits can be lost. Obsidian gives plugins no way to rule that out.
- When you edit a chat by hand, indent the lines that continue an item, and use `#` headings, because `===` underlines don't end a section.
- If Obsidian is killed at the exact moment an answer is being saved, the answer can be in the answers folder while its chat says "Interrupted".
- A fault in Electron, which Obsidian is built on, can break off work when a second Obsidian window closes. Settings is one from Obsidian 1.16. If you close it again and again while an answer arrives, that answer can get stuck or be cut short. Crosscheck then doesn't call it answered. Press Stop, and what had arrived is kept. The fault is [fixed in Electron 42.10.0](https://releases.electronjs.org/release/v42.10.0).
- If the answers folder can't be written to when an answer arrives, that answer is lost. A notice says so.
- When a tool fails after its answer arrived, the chat says there was no answer, and then shows the text it kept.
- Invisible characters in a note you use as a goal are sent to the AI along with the rest, and nothing on screen shows them.
- If a note's name has signs that could run code, such as `$`, `<` or `&`, a chat started from it gives the name without a link. If it is a task note, it also stays in the list after you start it.
- Checked with Dataview 0.5.68 and Templater 2.16.4. A command that turns wide signs back into normal ones, such as the width conversion in Hangul Manuscript, undoes the protection in a note you run it on.
- Some formatters put a space into an ID, as in `^d 1`. Crosscheck names the line and the repair in the chat, and does not give the line a new ID.
- A question you have not sent is cleared when its chat is deleted. It is also lost if another program renames the note, or when Obsidian closes.
- If a chat is deleted or replaced while you are editing a proposal in it, the wording you typed is lost.
- If you remove `crosscheck: 2` from the top of a note while an answer is on its way, the run has no Stop button until it ends. The answer is then saved in a new note.
- Most testing was on Linux. On macOS, the unit tests and a short run with Codex passed on one Mac with Obsidian 1.16.2. On Windows, the unit tests pass, but those that start and stop a tool are skipped there, and the plugin has never been used on it.
- On Windows, a tool left running by a crash of Obsidian is not cleaned up at the next start.

## Add a provider

A provider is any command-line AI tool that takes a question on standard input. It is one file of settings plus a function that reads the tool's output, and it can be tested with plain strings. See [docs/ADDING_A_PROVIDER.md](docs/ADDING_A_PROVIDER.md).

## More

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
