# Security

## Report a problem

Please report a security problem privately: open the repository's **Security** tab and choose **Report a vulnerability**. Do not put the details in a public issue. Include the steps, using made-up content, and your operating system and Crosscheck version.

Only the latest release is fixed.

## What the plugin is meant to guarantee

A way around any of these is a security problem:

- It changes only notes that have `crosscheck: 2` in their properties, and creates new notes and answer files. It never changes or deletes an answer file.
- It never writes an answer or a question into a page it doesn't belong to.
- Text you removed from a message being sent is not sent later without being shown to you.
- Text from a model or a pasted chat does not run code, load anything from the internet or forge parts of a page when you open the page. Questions and answers are saved in JSON files beside the note, which are read only as data, with a size limit and a strict check. In the short lines that stay in the note, every sign Markdown could act on is written in its wide form. This was tested with Dataview 0.5.68, with its JavaScript on, and Templater 2.16.4. Web links open only when clicked.
- An answer file whose text no longer matches its name is shown as damaged. It is not sent and cannot be acted on. This shows that a file changed, not who wrote it: someone who can write to your vault can also add a page with answers.
- It starts only the tool you chose, without a shell. Question and note text go on standard input, never into arguments.
- It reads, stores and prints no keys.
- It sends nothing by itself, and never repeats a run on its own.
- It stops what it started, or says that cloud work may still be running. The exception is a known limit: on Windows, a tool left running by a crash of Obsidian is not cleaned up.

## What it does not guarantee

The AI tools are separate programs with their own access to your computer or account. Crosscheck passes settings that limit them, listed in the [README](README.md#what-each-tool-can-still-reach), but cannot enforce what a tool or its provider does. Perplexity has no read-only switch that we found. Text in a note can try to steer a model's answer, which is why every proposed change waits for you.
