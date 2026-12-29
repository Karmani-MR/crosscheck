# Security

## Report a problem

Please report a security problem privately: open the repository's **Security** tab and choose **Report a vulnerability**. Do not put the details in a public issue. Include the steps, using made-up content, and your operating system and Crosscheck version.

Only the latest release is fixed.

## What the plugin is meant to guarantee

A way around any of these is a security problem:

- It changes only notes that have `crosscheck: 1` in their properties, and creates new ones.
- Text from a model or a pasted chat cannot run code, load anything from the internet or forge parts of a page.
- It starts only the tool you chose, without a shell. Question and note text go on standard input, never into arguments.
- It reads, stores and prints no keys.
- It sends nothing by itself, and never repeats a run on its own.
- It stops what it started, or says that cloud work may still be running.

## What it does not guarantee

The AI tools are separate programs with their own access to your computer or account. Crosscheck passes settings that limit them, listed in the [README](README.md#what-each-tool-can-still-reach), but cannot enforce what a tool or its provider does. Perplexity has no read-only switch that we found. Text in a note can try to steer a model's answer, which is why every proposed change waits for you.
