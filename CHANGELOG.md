# Changelog

## 0.2.0 (unreleased)

- **New chat** replaces New page. It opens at once with the cursor in the question field, without a title or a goal to fill in first.
- A new chat is named after its first question, in the note and as the file name, without asking an AI. A name you gave stays.
- An untouched new chat is opened again instead of making another empty note.
- An empty goal is no longer shown or sent.
- Pages are now called chats everywhere. The notes, their format and your hotkeys stay the same.
- Fixed: with one chat open in two tabs, an edited message thrown away in one tab still showed as kept in the other, so your original text could go out.
- Fixed: in a short window, the text of the message could push the conversation and the send button out of sight.
- Fixed: the sample chat kept saying that no AI was asked after you had asked one.
- Chats with the same title show their file name in the list and in **Open a chat**.
- The list marks the chat you just opened, also when it opens in the same tab.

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
