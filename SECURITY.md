# Security

## Report a problem

Please report a security problem privately: open the repository's **Security** tab and choose **Report a vulnerability**. Do not put the details in a public issue. Include the steps, using made-up content, and your operating system and Crosscheck version.

Only the latest release is fixed.

## What the plugin is meant to guarantee

A way around any of these is a security problem:

- With agents off, as installed, it changes only notes that have `crosscheck: 2` in their properties, and creates new notes and answer files. It never changes or deletes an answer file.
- Agents are off until you turn them on in the settings, for one vault on one computer. Nothing in a vault, such as a note or `data.json`, can turn them on, add one, or give one a folder.
- An agent changes notes only in folders you chose, and never a chat, an answer file, a hidden or template folder, or a file that instructs agents. Only Crosscheck's file gate writes, from a list of changes that it checks whole before the first one. Crosscheck turns Codex's tools off, and itself sends it no path, only the text you were shown. This does not take every tool away: Codex 0.170.0 still offers most models a script tool, as the [README](README.md#what-each-tool-can-still-reach) describes. Codex also adds its own instructions, your global `AGENTS.md`, and details such as the path of the empty folder it runs in, your shell, the date and the time zone.
- An AI that writes a draft of an agent gets only the text you can see before you ask, plus what its tool adds. Its answer can fill in the name, job and instructions on screen and nothing else. It cannot save, turn on or run an agent. Perplexity, programs you added and AIs you added whose model Crosscheck cannot tell cannot write drafts, and get nothing of one. Crosscheck cannot recognise Perplexity behind a server whose address and model name do not show it. An AI can suggest a folder only if you let it see the folder names. If it wrote some into the form, another AI that has not seen them gets them only at a second press. Crosscheck misses names that are spelled in another way, very short, written only in part or put in other words, so read the exact text. A suggested folder becomes a right only when you press that folder's button and then **Save**.
- An agent's deletion, move or removal of lines waits for your approval, as does text that the check recognises as able to run, load or hide something. Approval changes a note only if its text is still exactly what you were shown. Ordinary added text, new notes and changed lines do not wait, and are shown in the run with the text before and after.
- After Stop, turning agents off, or closing, an agent's run starts no further change. A step under way can still finish. A run that was cut off is marked, and never resumed.
- Undo restores a note only if its text is still exactly what the agent left, and it is a file of its own, not a link. It never overwrites text that differs from what the agent left.
- It never writes an answer or a question into a chat it doesn't belong to.
- Text you removed from a message being sent is not sent later without being shown to you.
- Text from a model or a pasted chat does not run code, load anything from the internet or forge parts of a chat when you open the chat. Questions and answers are saved in JSON files beside the note, which are read only as data, with a size limit and a strict check. In the short lines that stay in the note, every sign Markdown could act on is written in its wide form. The automated tests check this with Dataview 0.5.68, with its JavaScript on, and Templater 2.16.4. Web links open only when clicked.
- An answer file whose text no longer matches its name is shown as damaged. It is not sent and cannot be acted on. This shows that a file changed, not who wrote it: someone who can write to your vault can also add a chat with answers.
- It starts only the AI tool you chose, and `yap` when you talk, without a shell for either. Question and note text go on standard input, never into arguments.
- What an AI you added runs or connects to comes only from what you typed in the settings on this computer. Nothing in a vault, such as a note or `data.json`, can add one or change it, and an added one always shows "(added)" after its name.
- It connects only to what you added: a server at `localhost`, `127.0.0.1` or `[::1]`, or a service online over `https` with a valid certificate. It does not follow a redirect, and contacts a service online only when you press a button.
- An API key goes only to the address you set for it. Crosscheck saves the name of the key and never the key, which is not in `data.json`, a note, an answer file, local storage, the file it keeps for cleaning up after a crash, a message or the text you see before sending. If the service repeats the whole key in a reply, it is taken out. If it refuses the key, its reply is not shown.
- A key is read from Obsidian's key storage only where Obsidian says that it encrypts. Otherwise it is refused, not stored as plain text. A program's arguments are stored as you typed them, as plain text, so do not put a key there.
- A tool's own memory is off unless you turn it on, for the three built-in tools.
- It sends nothing by itself, and never repeats a run on its own.
- The microphone is turned on only by your press. Voice never sends a question or accepts a change.
- While a program you added runs, its answer is in a file in a temporary folder. The folder is deleted when the program ends. After a crash of Obsidian it can stay, and only on macOS and Linux does Crosscheck try to delete it the next time it starts in this vault.
- A recording is kept in a temporary file that only your user account can read, until it is written down or thrown away. Crosscheck hands it only to the program `yap` on your computer. After a crash, the file can stay until Crosscheck next starts.
- It stops what it started, or says that cloud work may still be running. The exception is a known limit: on Windows, a tool left running by a crash of Obsidian is not cleaned up.

## What it does not guarantee

The AI tools are separate programs with their own access to your computer or account. Crosscheck passes settings that limit them, listed in the [README](README.md#what-each-tool-can-still-reach), but cannot enforce what a tool or its provider does. Perplexity has no read-only switch that we found. `yap` and the speech recognition of macOS are separate software too, and we have not checked their network traffic. Crosscheck sets no limits at all on a program or server you add: a program runs with your access, and a shell or an interpreter without a script would run the text of a chat as commands. A service online can keep what it is sent, and an environment variable that holds a key can be read by other programs you start, the AI tools among them. Other plugins in the same vault can read the keys in Obsidian's key storage. They can also read and change what Crosscheck keeps in local storage, and agents with their folders in its private folder, as they can start programs themselves. Text in a note can try to steer a model's answer, which is why every change proposed in a chat waits for you.

With agents on, that text can steer changes that do not wait: a sentence in one picked note can make an agent write something false in another note it may edit. The limits are the notes and folders you choose, the check on text that could run or load something, and Undo. The check does not know what a sentence means, and does not cover every plugin. A web link an agent writes is not opened until you click it. The history for Undo holds note text unencrypted, readable by programs you start. Another program that swaps files or folders at the same instant can get around the gate's checks. Undo cannot take back what was sent.
