# Adding a provider

To use another AI yourself, add it in the settings: see the [README](../README.md#add-your-own-ai). This page is about adding one to the code, for everyone.

A provider is any command-line AI tool that takes a question on standard input. It is one file of data plus a function that reads its output. It never starts a process, so you can test it with plain strings.

1. Copy `src/providers/codex.ts` to a new file and fill in the fields. Each one is explained in `src/providers/types.ts`.
2. Add it to the list in `src/providers/index.ts`. It then appears in settings and in the composer.
3. Save real output from the tool, remove anything personal, and add parser tests to `test/providers.test.ts`. Cover signed out, answered, failed, and output that stops halfway.

Rules that keep it honest and safe:

- Turn off every tool that can change something or read files, using the tool's own flags. Then prove it: ask the real tool to read a harmless file outside its folder. `test/codex-tools.mts` does this for Codex without signing in. If it has no such flags, say so in `limits`. The settings and the line under each question show it.
- Say in `adds` what the tool sends besides the text on screen, such as an instruction file of the user's.
- `memory` says what the tool's own memory does. Keep it off unless the user turned it on. Leave `on` out if it cannot be switched without loosening something else.
- Set `model: 'needed'` if the tool has no default model.
- Send `{ type: 'end', ok: true }` only for the tool's own "finished" message. Exiting with code 0 is not an answer.
- `auth` must be free and quick, and must not ask a question.
- `identity` must match only what the tool itself prints for `--version`, so another program at that path is not taken for it.
- `auth` may return `'signed-in'` only for output or an exit code the tool documents. When in doubt, return `'unknown'`.
- For a tool that runs online, send `{ type: 'remote-ended' }` only when its output proves the work there is over. Without it, a stopped or lost run is reported as possibly still running.
- Use `structure: 'schema'` only if the tool can enforce a JSON Schema. Otherwise use `'prompt'`: the answer still shows if the format is wrong, just without proposals.
- Never put question or note text in `args`. It is not passed to that function for this reason.
- Never read, store or print a key. The tool uses its own sign-in.

## Starting points for an AI the user adds

`starters` in `src/providers/own.ts` fills in the form under **Add an AI**. Add one only after reading the tool's current documentation, and link it here.

| Starting point | Checked against |
| --- | --- |
| Ollama, `http://localhost:11434/v1` | [OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility) |
| LM Studio, `http://localhost:1234/v1` | [OpenAI compatibility](https://lmstudio.ai/docs/developer/openai-compat) |
| OpenAI, `https://api.openai.com/v1` | [API reference](https://platform.openai.com/docs/api-reference) |
| Google Gemini, `https://generativelanguage.googleapis.com/v1beta/openai` | [OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai) |
| OpenRouter, `https://openrouter.ai/api/v1` | [API overview](https://openrouter.ai/docs/api/reference/overview) |
| llm, `prompt --no-stream --no-log --model {model}` | [Usage](https://llm.datasette.io/en/stable/usage.html), [command reference](https://llm.datasette.io/en/stable/help.html), and a run of version 0.38 |

An added AI has no parser. `src/runtime/run.ts` runs a program and takes its whole output as the answer, but only when it ends with code 0. `src/runtime/server.ts` asks a server or a service online, without streaming, and takes the answer only with `finish_reason: "stop"`. `src/runtime/key.ts` reads the key for one request. Do not pass a key to anything else, put it in a message or keep it.
