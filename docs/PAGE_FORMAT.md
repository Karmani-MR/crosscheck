# Page format, version 1

One piece of work is one ordinary Markdown note. It stays readable without the plugin. This file is the specification for `src/page/`.

~~~~markdown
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
- ~~Take cards only~~ ^d2
  - reopened as [[#^q2]]

## Open
- Does it take deposits? ^q1
  - answered: only on the paid plan
- Take cards only? ^q2
  - from [[#^d2]]

## Next
- [ ] Compare two paid plans ^n1
  - rests on [[#^d1]]
  - check again: [[#^d2]] was reopened

## Thread

### 2026-12-29 09:14 Codex (gpt-6.2-sol) ^t1

> [!question] You asked

````crosscheck-answer
Stored as plain text by Crosscheck.
Compare the options.
````

> [!quote] Codex answered

````crosscheck-answer
Stored as plain text by Crosscheck.
A hosted calendar is quickest.
````

- **Accepted** decide: Use a hosted calendar ^p1
  - became [[#^d1]]
- **Proposed** open: Does it take deposits? ^p2
  - rests on [[#^d1]]

### 2026-12-29 09:20 Perplexity ^t2

> [!question] You asked

````crosscheck-answer
Stored as plain text by Crosscheck.
Check this.
````

> [!quote] Perplexity answered

````crosscheck-answer
Stored as plain text by Crosscheck.
The free plan has no deposits.
````

- **Challenge** to [[#^d1]]: the free plan has no deposits ^p3
  - source given by the model, not checked: https://example.com/plans
~~~~

## Rules

- Read the current note for each edit. Insert or replace only the affected spans. Preserve other bytes, including a byte order mark, mixed line endings, tabs, unknown lines, extra sections and properties.
- Only notes with `crosscheck: 1` in their properties are ever changed. A sample page also has `sample: true`.
- A section starts at an unindented `## ` heading and ends at the next unindented `# ` or `## ` heading or the end of the file. Underlining a title with `===` does not end a section. Goal, Decided, Open, Next and Thread may be in any order. Other sections are allowed. A missing Decided, Open or Next is inserted before Thread when an item first needs it.
- Ignore headings and list markers inside fenced code. The opening fence must be within three spaces of the left edge or the content of a list item. Code can start on a list marker or below it. Indent the body with spaces or tabs (four-column tab stops). Close the fence before ending the list item. A bullet that opens a fence is not a decision, question or task.
- An item is an unindented list entry in Decided, Open or Next, not a horizontal rule. Indent continuation lines. Put the ID at the end of the paragraph, before indented list details. Unknown details are kept. A new detail goes after the last line of text.
- When a turn begins, an item without a block ID gets one: `^d` for Decided, `^q` for Open or `^n` for Next, followed by a number. An item with a personal ID or an ID from another section still appears in its current section with `id: null`. It keeps the old anchor and cannot be targeted by proposals.
- Number each prefix separately, including turns (`t`) and proposals (`p`). Count unescaped IDs and references in the current file, including links and literal examples in hand-written code. A reference like `[[#^t1|Codex]]` or `[April](#%5Et1)` reserves `t1` even after the whole turn is deleted. Text inside stored turn blocks does not reserve IDs. Reserve IDs and check for duplicates without regard to case: `^D1` stops Crosscheck assigning `^d1`. Crosscheck's own IDs use lowercase prefixes. Start above the highest number with up to nine digits and skip any longer IDs already present. A number can be reused if all traces of it are deleted.
- An open item is closed by an `answered:` detail or a ticked checkbox. The plugin writes no checkbox there, because Obsidian strikes through the answer under a ticked item. Next uses checkboxes.
- Keeping a decision resolves only the selected challenge. Its detail changes from `challenged in` to `kept after`.
- Reopening strikes through the decision, keeps its ID and links it to one new question with `reopened as`. All pending challenges on the decision change to `Reopened`, gain a `became` link to that question, and their details change to `reopened after`. Copy the decision's stored wording to the new question without unescaping it. If it ends in a literal `<`, write that last character as `&lt;` before the closing `~~` and the new `?`. Model links stay plain text and hand-written links stay links. Give an empty decision some text first.
- Reopening adds `check again:` to items that rest on the decision, directly or through others. The same check runs when a proposal is accepted later. Confirming an item removes its check-again details, not its dependencies.

## Turns

A turn is a `### ` heading, a question label and block (unless pasted), an outcome label and its text, then its proposals. The outcome callout gives the state:

| Callout | State |
| --- | --- |
| `[!todo] Waiting for Codex` | waiting. Its body is `Run <device>, gives up at <ISO time>` |
| `[!quote] Codex answered` | answered |
| `[!failure] No answer from Codex` | failed. The first block is the reason. A partial reply follows a `[!quote] Partial answer` label |
| `[!failure] You stopped Codex` | stopped |
| `[!warning] Interrupted` | interrupted |
| `[!quote] Pasted from ChatGPT` | pasted. There is no question callout |

Only the callout labels and the waiting marker start with `> `. Text blocks are outside the quotation. The first recognized outcome sets the state; unrelated quotations are not outcomes. You can append a note to an answer title, for example `Codex answered (useful!)`. Keep the callout type and the word `answered`.

Finishing a turn matches the ID, minute and provider. When both sides have a run marker, the device and deadline must match too. If a marker is missing or unreadable, use the other checks. A deleted or replaced turn gets a new copy of the question and answer; an already finished turn is not overwritten. On a match, replace the waiting lines, not the question or nearby notes.

Proposal lines start with `**Proposed**`, `**Accepted**` or `**Rejected**`. Accepting adds a `became` link. A close proposal names its open question, for example `- **Proposed** close [[#^q1]]: Only on the paid plan ^p4`. Challenges use `**Challenge** to`, `**Reopened**` or `**Kept**`. A valid challenge adds a `challenged in` detail on the decision. Keep at most two proposals, challenges first, plus up to two invalid challenges as `**Comment**` lines without IDs.

## Stored turn text

Each question, reply, pasted chat, failure message or partial answer is one unindented fenced code block, with its own label and a blank line above it. Don't put it in a quotation or a list. Obsidian shows plain code in the note, with or without Crosscheck. Crosscheck's own view can format the decoded text; the note has no Crosscheck code-block renderer.

- Normalize CRLF and lone carriage returns to LF first. Use the note's local line endings on insertion. Reading accepts Windows line endings.
- Use at least four backticks and one more than the longest run anywhere in the text, whichever is greater. The language is `crosscheck-answer` and the closing fence has the same length. The first line inside is always `Stored as plain text by Crosscheck.` so Dataview won't see a leading `=` or `$=`.
- Add one backslash inside `<%` and each pair of consecutive colons, including overlapping pairs. Templater can read raw files; Dataview can index fields even inside code. For example, `std::vector` becomes `std:\:vector`.
- Add one backslash between a backtick and `=` or `$=` directly after it. This also covers a block someone later quotes. Don't mark a comparison after a space.
- For every mark, if backslashes are already between the characters, add one more. Reading removes exactly one. Don't unescape Markdown in decoded text. Blank lines, indentation, inner code fences and trailing spaces are part of the text.

## One-line text

For proposals, sources, comments, accepted wording (even if edited) and the name of a pasted chat, join lines and collapse whitespace. Put a space after every colon followed by another colon, and between `<` and `%`. Write `<` as `&lt;` and put a backslash before every other ASCII punctuation character, including original backslashes and ampersands. For example, the displayed text of `:::` becomes `: : :`. An escaped character or HTML entity alone cannot block a template that runs on displayed text.

Split every pair of consecutive colons in any title or goal Crosscheck writes, whether typed, copied from another note or saved during recovery. Dataview can read a field across lines and render the value again. For example, `due:: Friday` becomes `due: : Friday` and `::::` becomes `: : : :`. Keep ordinary links, escape embeds, block IDs, backticks and HTML, and escape just the first hash of a copied heading (`\## April`). As a final step, separate `<` from `%` so earlier cleanup cannot join them into a template opener.

The source note stays unchanged. Existing fields written by hand on a page stay as written, including when a decision is copied to a new question on reopening.

The page model keeps the stored spelling of fields so a stale click can be detected. For display and packets, undo escapes once, not recursively, and keep hand-written code intact. These rules cover specific Dataview and Templater behavior, not every plugin that might read a file.

## Damage and refusals

A missing or changed fixed line, a missing expected block or a block that doesn't match after decoding and encoding again means a damaged turn. This is a format check, not a checksum: ordinary text edits can be valid. Preserve the block on disk. Keep the state, author, time and proposals, but return empty question, reply and message strings. Skip that turn and its challenges when copying or building a packet, and say how many damaged turns were left out. A damaged waiting turn cannot be finished but doesn't prevent a new question.

A missing Thread heading, repeated known section, duplicate block ID or unclosed fence (including one on a list marker) makes the note unreadable. A `crosscheck-answer` block must belong to a turn in Thread. If you remove or break the turn heading but leave its block, the engine refuses the note and names the block's line.

Reading view, Live Preview and the index can disagree about where HTML, comments and formulas end. Outside closed fences, check the whole note body, including indented lines, text between turns and sections after Thread. Refuse the note and name the line if it contains either of these:

- `<` immediately followed by any non-whitespace character, including `<%` and `<3`. A space after `<` or a line ending there is fine.
- `%%` or `$$` anywhere, even in a complete one-line comment or formula such as `%% note %%` or `$$ x $$`.

Use a fenced code block for examples, including multiline comments and formulas. The same checks apply before the first turn.

If the last turn other than a pasted chat is damaged, require a packet preview: the damage may hide a record that the user removed text before sending.

On an unreadable note all edits refuse without writing anything, including starting, finishing and pasting. Never append even at the end. Don't send an unreadable note; manual copying can still use the raw text. Saving an answer separately is the caller's responsibility. If a fence is left open, refusing the whole note takes precedence over treating a single turn as damaged.

## Checking storage

`npm test` runs the sample corpus and seeded random text tests without Obsidian or community plugins. Use `STORAGE_CASES=1000000 npx tsx --test test/page/storage.test.ts` for a longer run.

For a desktop check, set `OBSIDIAN_APP` to the Obsidian executable and run `npx tsx test/page/obsidian.mjs`. It uses a throwaway vault, compares code section ranges in Obsidian's index with the saved blocks, and checks reading view and Live Preview. Optionally set `DATAVIEW_DIR` and `TEMPLATER_DIR` to unpacked releases containing `main.js`, `styles.css` and `manifest.json`. The test enables JavaScript and new-file templates only in that vault. Never point the test at a personal vault.
