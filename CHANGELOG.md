# Changelog

## Unreleased

- After upgrading, teammate messages from earlier builds are no longer sent with new tasks or passed on, because they do not say what memory went with them.
- Agents answer in words, beside the changes they make. A task without notes is a plain question and changes nothing.
- An agent gets its latest messages with the next task, five at most, so you can answer a question it asked. You see each one first and can leave it out. A message stays out by itself once a note or folder behind it is gone or closed to the agent, or says something else than when it was sent, because the reply can quote words you removed. So does every later message that was given that one. The screen says why, and you can add such a message back for one task.
- Right before Codex starts, Crosscheck checks once more that the agent, its folders and the notes are as they were when you pressed run. If not, nothing is sent.
- Agents are asked to name every part of a task they did not do, and why. If one says nothing, the run says so. Crosscheck does not check whether a task was done in full.
- If an agent wants to change a note that is only for reading, that one change is skipped and says why. The rest of the run goes on.
- When the history of changes has no room for a run, the run no longer starts, so nothing is sent for it.
- Replies are kept in the private folder on your computer, unencrypted, and are never cleared by themselves.
- Say in your own words what a new agent should do, typed or spoken, and Codex, Claude or an AI you added writes the name, job and instructions into the form. You check them, ask for changes and press **Save**.
- If you let that AI see your folder names, it can suggest folders. Each one waits for your press. Another AI gets the ones it wrote into the form only at a second press, as far as Crosscheck finds them.
- Perplexity, programs you added and AIs you added whose model cannot be told cannot write drafts. The page says so, and never chooses another AI for you.
- Drafts have been tested only with a stand-in for the AI.

## 0.3.0 (2026-12-29)

- **Open the assistant** shows a chat in a panel beside your notes, with the AI, the model and a microphone.
- Talk instead of typing, on a Mac with macOS 26 and [yap](https://github.com/finnvoor/yap). Press the microphone again to stop. Your words appear in the question only after the recording stops, not while you speak, for you to check, and nothing is sent by voice.
- The answer to a spoken question is read aloud, if you can see the chat, reading aloud is on and your computer has a voice for it. Any other answer has a **Read aloud** button.
- In a chat, **Send** sends nothing and shows you the text again if it is not what you last saw, or if it holds characters that do not show or that turn text around.
- Agents, a pilot that is off unless you turn it on. An agent is Codex with a job, instructions and folders you choose. You give it a task and pick notes, open the exact text, and then press run. Characters in it that do not show, or that turn text around, are counted and marked on screen. You choose its Codex model from the same menu as in chats, or type a name.
- Added lines, changed lines, simple properties and new notes are made at once, where you allowed it, and can be undone. A change that adds a web or e-mail address that is not already in the note waits for you, and so does any change to a property if its new text holds one. So do moves, deletions, removed lines and anything the check is unsure of.
- Use agents only in a separate vault that does not sync, and keep a copy of it.
- Agents do not work on Windows yet. They have been tried only in part on a Mac with a real Codex.
- If you move or rename the vault's folder, agents start there with no agents and an empty history.
- A folder that agents must not touch stays protected when the setting spells its name with the other sharp s (ẞ or ß).
- Fixed: after you changed the path of Perplexity, names from the earlier list could still be used.
- Fixed: a very long, empty or malformed name in Perplexity's list is replaced by the model's ID.
- Fixed: if you pressed **Send** and typed a name in **Another model…** while the chat was still being saved, the cursor jumped to the question field, and Enter could send the rest of the name as a second question. 0.2.1 has this fault.
- Fixed: a **Send** that was refused, or a new list of models, could take the cursor away while you typed such a name, and the rest of it was lost.
- Fixed: if you went on typing in a note while a new chat was still being saved, the chat opened over it, and Enter could send the rest of your words to the AI. This held for **New chat**, the sample, and a chat from a note or a task note. Now the chat waits behind a notice with a button that opens it. 0.2.1 has this fault.
- Fixed: a pasted chat or an added AI, once it was saved, could take the cursor away from what you were typing. The rest was lost, or a folder setting was saved only in part.

## 0.2.1 (2026-12-29)

- An answer from a server or service you added says that it may be missing text if an Obsidian window closed while it arrived and the server had not stated its length.
- Fixed: if you typed in a chat's note, open as plain Markdown, and Obsidian saved it at the moment the answer was written, the chat could lose the answer and say "Interrupted". Crosscheck now lets Obsidian save first, and if the answer is still replaced, puts it back. The README now names a rare jump of the cursor that remains.
- Pick a Perplexity model from a list: every mode and model it offers your account. Before, you had to type the name.
- Fable is in Claude's list of models.

## 0.2.0 (2026-12-29)

- **New chat** replaces New page. It opens at once with the cursor in the question field, without a title or a goal to fill in first.
- A new chat is named after its first question, in the note and as the file name, without asking an AI. A name you gave stays.
- An untouched new chat is opened again instead of making another empty note.
- An empty goal is no longer shown or sent.
- Pages are now called chats everywhere. The notes, their format and your hotkeys stay the same.
- Chats with the same title show their file name in the list and in **Open a chat**.
- The list marks the chat you just opened, also when it opens in the same tab.
- Add your own AI in the settings: a server on this computer that speaks the OpenAI chat format, such as Ollama or LM Studio, a command-line program, or a service online with an API key. Crosscheck never stores the key itself.
- Type the name of a model that is not in a tool's list.
- A tool's own memory is off, with a switch for Perplexity and Codex. **Changed for Perplexity:** 0.1.0 ran it with memory on. It now runs incognito, so its sessions are deleted after a day.
- The line under the text of a message says where the AI runs and what the tool adds, such as your global `AGENTS.md` for Codex.
- Your login shell is run once while Obsidian is open, and only if `PATH` from it is needed. 0.1.0 ran it at every check.
- The goal and the items on the board are shown as you wrote them, so what you see there is what is sent. Comments and link destinations show, and an embed such as `![[picture.png]]` appears as text.
- The chat names lines Crosscheck skips, such as text under a changed heading or words added below an ID, and says how to repair them.
- **Dismiss** closes a challenge whose decision is gone from the note.
- Fixed: with one chat open in two tabs, a tab could show one model and send with another.
- Fixed: a link to a pending task note, anywhere in a chat, hid that task from the list.
- Fixed: a chat folder whose name starts with a dot is refused instead of filling up with notes Obsidian cannot see.
- Fixed: an answer of more than 4 MB was reported as saved, but its chat could not be read. An answer is now cut at half a million characters and marked as failed, and a question of more than 1 MB is refused before it is sent, so that the answer always fits next to it.
- Fixed: a tool that printed a great many short lines could freeze Obsidian. It is now stopped.
- Fixed: Stop now also ends the sign-in check before a question is sent.
- Fixed: Keep and Reopen could act on a decision whose wording had changed in the note since it was shown.
- Fixed: "Send test question" could stay on "testing" for good when the test could not start.
- Fixed: with fish as the login shell only the first folder in `PATH` was used, and csh and tcsh gave none.
- Fixed: smaller faults: the list of models stayed empty after one failed attempt, `/` as the task folder found nothing, text that Claude sent after its answer could replace it, and an ended run or a renamed file could stay in the list.
- Fixed: with one chat open in two tabs, an edited message thrown away in one tab still showed as kept in the other, so your original text could go out.
- Fixed: in a short window, the text of the message could push the conversation and the send button out of sight.
- Fixed: the sample chat kept saying that no AI was asked after you had asked one.
- Fixed: when an item held a code block, sending could put an ID after the closing fence, and the chat could then no longer be read.
- Fixed: on the board, a year at the start of a line could be cut, list numbers could change, and backslashes in paths could be missing.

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
