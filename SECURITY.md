# Security

## Report a problem

Please report a security problem privately: open the repository's **Security** tab and choose **Report a vulnerability**. Do not put the details in a public issue. Include the steps, using made-up content, and your operating system and Crosscheck version.

Only the latest release is fixed.

## What the plugin is meant to guarantee

A way around any of these is a security problem:

- It changes only notes that have `crosscheck: 2` in their properties, and creates new notes and answer files. It never changes or deletes an answer file.
- It never writes an answer or a question into a chat it doesn't belong to.
- Text you removed from a message being sent is not sent later without being shown to you.
- Text from a model or a pasted chat does not run code, load anything from the internet or forge parts of a chat when you open the chat. Questions and answers are saved in JSON files beside the note, which are read only as data, with a size limit and a strict check. In the short lines that stay in the note, every sign Markdown could act on is written in its wide form. The automated tests check this with Dataview 0.5.68, with its JavaScript on, and Templater 2.16.4. Web links open only when clicked.
- An answer file whose text no longer matches its name is shown as damaged. It is not sent and cannot be acted on. This shows that a file changed, not who wrote it: someone who can write to your vault can also add a chat with answers.
- It starts only the tool you chose, without a shell. Question and note text go on standard input, never into arguments.
- What an AI you added runs or connects to comes only from what you typed in the settings on this computer. Nothing in a vault, such as a note or `data.json`, can add one or change it, and an added one always shows "(added)" after its name.
- It connects only to what you added: a server at `localhost`, `127.0.0.1` or `[::1]`, or a service online over `https` with a valid certificate. It does not follow a redirect, and contacts a service online only when you press a button.
- An API key goes only to the address you set for it. Crosscheck saves the name of the key and never the key, which is not in `data.json`, a note, an answer file, local storage, the file it keeps for cleaning up after a crash, a message or the text you see before sending. If the service repeats the whole key in a reply, it is taken out. If it refuses the key, its reply is not shown.
- A key is read from Obsidian's key storage only where Obsidian says that it encrypts. Otherwise it is refused, not stored as plain text. A program's arguments are stored as you typed them, as plain text, so do not put a key there.
- A tool's own memory is off unless you turn it on, for the three built-in tools.
- It sends nothing by itself, and never repeats a run on its own.
- It stops what it started, or says that cloud work may still be running. The exception is a known limit: on Windows, a tool left running by a crash of Obsidian is not cleaned up.

## What it does not guarantee

The AI tools are separate programs with their own access to your computer or account. Crosscheck passes settings that limit them, listed in the [README](README.md#what-each-tool-can-still-reach), but cannot enforce what a tool or its provider does. Perplexity has no read-only switch that we found. Crosscheck sets no limits at all on a program or server you add: a program runs with your access, and a shell or an interpreter without a script would run the text of a chat as commands. A service online can keep what it is sent, and an environment variable that holds a key can be read by other programs you start, the AI tools among them. Other plugins in the same vault can read the keys in Obsidian's key storage. They can also read and change what Crosscheck keeps in local storage, as they can start programs themselves. Text in a note can try to steer a model's answer, which is why every proposed change waits for you.
