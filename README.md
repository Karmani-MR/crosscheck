# Crosscheck

Crosscheck is an Obsidian plugin that keeps one Markdown page for each piece of work, where every AI answer proposes changes, you accept or reject them, and another AI can challenge what you decided.

<!-- screenshot: challenge -->

A challenge names one of your decisions and gives a reason. The decision turns amber until you keep it or reopen it. Reopening strikes it through, adds it to the open questions and flags whatever rested on it. Nothing is deleted.

## The first two minutes

You need Obsidian 1.10.6 or newer on a desktop computer and at least one of [Codex, Claude Code or the Perplexity CLI](#what-each-ai-tool-needs), signed in. To look around without any of them, run **Crosscheck: Open a sample page** from the command palette. The sample is labelled as a sample and asks no AI anything.

1. [Install the plugin](#install-by-hand) and enable it.
2. Open **Settings → Crosscheck** and check that your tool is found. **Send test question** asks it one tiny question, which counts against your plan.
3. Run **Crosscheck: New page**. Give it a title and a goal, such as "Pick a booking system" and "Choose one before April".
4. Ask a question. **Show the text** shows exactly what Crosscheck will send, and you can edit it.
5. When the answer arrives, accept, edit or reject each proposed change. An answer proposes at most two, and often none.
6. Pick another AI, or another model of the same one, and ask it to check what you decided.

Other ways in and out:

- **Crosscheck: Start a page from this note** copies the open note's text into the goal of a new page, which links to the original. The result stays on the page: nothing is written back to the note you started from. A new page never takes the name of a note you already have, so a page started from "Price list" is called "Price list 2".
- If you keep task notes in one folder, enter it as **Task folder** in the settings. Notes there with `to: codex`, `to: claude` or `to: perplexity` and `status: pending` in their properties appear under Needs you, and clicking one starts a page. The answer is not written back to the task note, and its status is not changed.
- **Crosscheck: Copy page for any AI** copies the page for an AI that has no command line, and **Crosscheck: Paste a chat** brings the conversation back as part of the page.
- **Crosscheck: Show my pages** lists every page under Needs you, Running or Quiet.

## Install by hand

Crosscheck is not in the Obsidian community plugin list.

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
| [Codex](https://github.com/openai/codex) | `codex login` | On your computer, asking OpenAI's models | It answered real questions from its command line on a Mac, in a small test |
| [Claude Code](https://code.claude.com/docs) | `claude auth login` | On your computer, asking Anthropic's models | Real answers have not been tested |
| [Perplexity CLI](https://github.com/perplexityai/perplexity) | `perplexity login` | In Perplexity's cloud. Needs a plan with access to Computer | Real answers have not been tested |

The automated tests use a stand-in program in place of all three.

If Crosscheck cannot find a tool, enter its full path in the settings. Settings shows a tool as signed in when its own status command says so, and as having answered only after it has really answered. On Windows, only `.exe` programs are started, so a tool installed as a `.cmd` script is not found.

## What is sent where

Nothing is sent until you press send or **Send test question**. The text goes to the tool you picked, which passes it to that provider: OpenAI for Codex, Anthropic for Claude, Perplexity for Perplexity.

It contains:

- short instructions about the reply
- the page's title and goal
- your decisions, open and answered questions, and unfinished next steps
- up to six recent answers or pasted chats, shortened if long
- your question

Nothing from any other note is sent. Codex adds your global `AGENTS.md`, if you have one. A goal started from a note holds a copy of that note, so it is sent with the page. If a page cannot be read, the note itself is sent as it is, shortened if long. **Show the text** shows what Crosscheck will send before it goes.

The plugin makes no network requests of its own and collects no analytics. It starts the tool without a shell, in an empty temporary folder, with the question on standard input. The tool inherits your environment variables, as it would in a terminal. If a tool is not in a usual place, Crosscheck runs your login shell once to read its `PATH`.

### What each tool can still reach

These are the settings Crosscheck passes. They depend on the tool honouring them, so they are not a guarantee.

| Tool | What Crosscheck sets | What to keep in mind |
| --- | --- | --- |
| Codex | The shell, image viewing, web search, apps, plugins and sub-agents off. Your Codex config, rules, MCP servers and skills not used. Any tool that is left may read only the empty folder the run starts in, and write nowhere | Codex still sends your global `AGENTS.md`, from your Codex folder, with every question. It has no switch for that |
| Claude | No tools, no MCP servers, safe mode, no saved session | It is a program on your computer with your user's access |
| Perplexity | Runs in the cloud, with no project, no saved assets, and failing rather than waiting when it wants your approval | We found no read-only switch. It may use services connected to your account |

We checked the Codex settings with Codex 0.170.0 on Linux, with a local stand-in for the model and all 11 models it listed: attempts to read or write a file outside that folder failed. This has not been checked on macOS or Windows. `npm run test:codex` runs the check on your own installation.

Stopping a local tool ends its process. Stopping Perplexity is only certain when Perplexity confirms it: otherwise Crosscheck tells you the work may still be running, so check the session before asking again.

Sources are given by the model. Nobody checks them, and the page says so next to each one.

## What a page looks like on disk

A page is an ordinary note that you can read and edit without the plugin. The full format is in [docs/PAGE_FORMAT.md](docs/PAGE_FORMAT.md).

```markdown
---
crosscheck: 1
created: 2026-12-29
---
# Pick a booking system

## Goal
Choose one before April.

## Decided
- Use a hosted calendar ^d1
  - from [[#^t1|Codex]]
  - challenged in [[#^p3|Perplexity]]: the free plan has no deposits

## Open
- Does it take deposits? ^q1

## Next
- [ ] Compare two paid plans ^n1
  - rests on [[#^d1]]

## Thread
```

Each question and answer is added under Thread. Your own edits win: the plugin changes only the lines it needs to, and only in notes that have `crosscheck: 1` in their properties. Text from a model is made inert before it is saved, so that embeds, remote images, HTML and code blocks run by plugins do not load or run when you open the page.

If Obsidian closes during a run, the question is already saved. The next start marks the turn "Interrupted". Nothing is ever sent again by itself.

## How to remove it

Disable Crosscheck under **Settings → Community plugins**, then delete `.obsidian/plugins/crosscheck`. Your pages stay as ordinary Markdown notes.

The plugin keeps the two folder names and the last-used provider in `data.json`, which is deleted with its folder. Program paths, model choices and a random ID for this computer are in Obsidian's local storage, under keys starting with `crosscheck-`, so that they do not sync. Signing out of a tool is done with the tool itself.

## Limits

- Desktop only. There is no mobile version.
- One run at a time on each page, with a ten-minute limit.
- Answers appear when they are finished. While you wait you see the elapsed time and whatever the tool reports.
- No boards, schedules, automatic runs, API keys or local models, and no tool edits your files.
- A challenge is one model's opinion. It can be wrong, and so can the decision it leaves standing.
- How often the proposals are worth accepting has not been measured.

## Add a provider

A provider is any command-line AI tool that takes a question on standard input. It is one file of settings plus a function that reads the tool's output, and it can be tested with plain strings. See [docs/ADDING_A_PROVIDER.md](docs/ADDING_A_PROVIDER.md).

## More

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
