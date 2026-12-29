# Changelog

## 0.2.0 (unreleased)

- Add your own AI in the settings: a server on this computer that speaks the OpenAI chat format, such as Ollama or LM Studio, a command-line program, or a service online with an API key. Crosscheck never stores the key itself.
- Type the name of a model that is not in a tool's list.
- A tool's own memory is off, with a switch for Perplexity and Codex. **Changed for Perplexity:** 0.1.0 ran it with memory on. It now runs incognito, so its sessions are deleted after a day.
- The line under the text of a message says where the AI runs and what the tool adds, such as your global `AGENTS.md` for Codex.
- Your login shell is run once while Obsidian is open, and only if `PATH` from it is needed. 0.1.0 ran it at every check.
- Fixed: with one page open in two tabs, a tab could show one model and send with another.
- Fixed: a link to a pending task note, anywhere in a page, hid that task from the list.
- Fixed: a chat folder whose name starts with a dot is refused instead of filling up with notes Obsidian cannot see.
- Fixed: an answer of more than 4 MB was reported as saved, but its page could not be read. An answer is now cut at half a million characters and marked as failed, and a question that is too long to keep is refused before it is sent.
- Fixed: a tool that printed a great many short lines could freeze Obsidian. It is now stopped.
- Fixed: Stop now also ends the sign-in check before a question is sent.
- Fixed: Keep and Reopen could act on a decision whose wording had changed in the note since it was shown.
- Fixed: "Send test question" could stay on "testing" for good when the test could not start.
- Fixed: with fish as the login shell only the first folder in `PATH` was used, and csh and tcsh gave none.
- Fixed: smaller faults: the list of models stayed empty after one failed attempt, `/` as the task folder found nothing, text that Claude sent after its answer could replace it, and an ended run or a renamed file could stay in the list.

## 0.1.0 (2026-12-29)

First version.

- One Markdown page for each piece of work: goal, decided, open, next and thread.
- Ask Codex, Claude or Perplexity through their own command-line tools, and see the text before it is sent.
- Accept, edit or reject the changes an answer proposes.
- Let another AI or model challenge a decision, then keep it or reopen it and flag what rested on it.
- A list of pages that need you, are running or are quiet.
- Show task notes addressed to an AI, from a folder you choose, under the pages that need you.
- Start a page from a note, copy a page for any AI, paste a chat back, and open a sample page.
- A run cut off by closing Obsidian is marked interrupted and is never sent again by itself.
