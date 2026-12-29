# Adding a provider

A provider is any command-line AI tool that takes a question on standard input. It is one file of data plus a function that reads its output. It never starts a process, so you can test it with plain strings.

1. Copy `src/providers/codex.ts` to a new file and fill in the fields. Each one is explained in `src/providers/types.ts`.
2. Add it to the list in `src/providers/index.ts`. It then appears in settings and in the composer.
3. Save real output from the tool, remove anything personal, and add parser tests to `test/providers.test.ts`. Cover signed out, answered, failed, and output that stops halfway.

Rules that keep it honest and safe:

- Turn off every tool that can change something or read files, using the tool's own flags. Then prove it: ask the real tool to read a harmless file outside its folder. `test/codex-tools.mts` does this for Codex without signing in. If it has no such flags, set `readOnly: 'not-enforceable'` and the UI will say so.
- Send `{ type: 'end', ok: true }` only for the tool's own "finished" message. Exiting with code 0 is not an answer.
- `auth` must be free and quick, and must not ask a question.
- `identity` must match only what the tool itself prints for `--version`, so another program at that path is not taken for it.
- `auth` may return `'signed-in'` only for output or an exit code the tool documents. When in doubt, return `'unknown'`.
- For a tool that runs online, send `{ type: 'remote-ended' }` only when its output proves the work there is over. Without it, a stopped or lost run is reported as possibly still running.
- Use `structure: 'schema'` only if the tool can enforce a JSON Schema. Otherwise use `'prompt'`: the answer still shows if the format is wrong, just without proposals.
- Never put question or note text in `args`. It is not passed to that function for this reason.
- Never read, store or print a key. The tool uses its own sign-in.
