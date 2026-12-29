# Page format, version 1

One piece of work is one ordinary Markdown note. It stays readable without the plugin. This file is the specification for `src/page/`.

```markdown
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
> Compare the options.

> [!quote] Codex answered
> A hosted calendar is quickest.

- **Accepted** decide: Use a hosted calendar ^p1
  - became [[#^d1]]
- **Proposed** open: Does it take deposits? ^p2
  - rests on [[#^d1]]

### 2026-12-29 09:20 Perplexity ^t2

> [!question] You asked
> Check this.

> [!quote] Perplexity answered
> The free plan has no deposits.

- **Challenge** to [[#^d1]]: the free plan has no deposits ^p3
  - source given by the model, not checked: https://example.com/plans
```

## Rules

- Read the current note for each edit. Insert or replace only the affected spans. Preserve other bytes, including a byte order mark, mixed line endings, tabs, unknown lines, extra sections and properties.
- Only notes with `crosscheck: 1` in their properties are ever changed. A sample page also has `sample: true`.
- A section starts at an unindented `## ` heading and ends at the next unindented `# ` or `## ` heading or the end of the file. Underlining a title with `===` does not end a section. Goal, Decided, Open, Next and Thread may be in any order. Other sections are allowed. A missing Decided, Open or Next is inserted before Thread when an item first needs it.
- Ignore headings and list markers inside fenced code, comments (`<!--` or `%%`) and display math (`$$`). The opening marker must be within three spaces of the left edge or the content of a list item. A four-space-indented HTML comment example outside a list is not an open comment.
- Code and math can start on a list marker or below it. Indent the body with spaces or tabs (four-column tab stops). A list block ends at its closing marker or when the item ends. A bullet that opens such a block is not a decision, question or task.
- An item is an unindented list entry in Decided, Open or Next, not a horizontal rule. Indent continuation lines. Put the ID at the end of the paragraph, before indented list details. Unknown details are kept. A new detail goes after the last line of text.
- When a turn begins, an item without a block ID gets one: `^d` for Decided, `^q` for Open or `^n` for Next, followed by a number. An item with a personal ID or an ID from another section still appears in its current section with `id: null`. It keeps the old anchor and cannot be targeted by proposals.
- Number each prefix separately, including turns (`t`) and proposals (`p`). Count unescaped IDs and references in the current file, including links and literal examples in code. Reserve IDs and check for duplicates without regard to case: `^D1` stops Crosscheck assigning `^d1`. Crosscheck's own IDs use lowercase prefixes. Start above the highest number with up to nine digits and skip any longer IDs already present. A number can be reused if all traces of it are deleted.
- An open item is closed by an `answered:` detail or a ticked checkbox. The plugin writes no checkbox there, because Obsidian strikes through the answer under a ticked item. Next uses checkboxes.
- Keeping a decision resolves only the selected challenge. Its detail changes from `challenged in` to `kept after`.
- Reopening strikes through the decision, keeps its ID and links it to one new question with `reopened as`. All pending challenges on the decision change to `Reopened`, gain a `became` link to that question, and their details change to `reopened after`. The new question copies the decision as cleaned, single-line text. Give an empty decision some text first.
- Reopening adds `check again:` to items that rest on the decision, directly or through others. The same check runs when a proposal is accepted later. Confirming an item removes its check-again details, not its dependencies.

## Turns

A turn is a `### ` heading, one question callout, one outcome callout, then its proposals. The outcome callout gives the state:

| Callout | State |
| --- | --- |
| `[!todo] Waiting for Codex` | waiting. Its body is `Run <device>, gives up at <ISO time>` |
| `[!quote] Codex answered` | answered |
| `[!failure] No answer from Codex` | failed. The first line is the reason, then any partial text |
| `[!failure] You stopped Codex` | stopped |
| `[!warning] Interrupted` | interrupted |
| `[!quote] Pasted from ChatGPT` | pasted. There is no question callout |

Each line of a question, answer or pasted chat starts with `> `. The engine does not read headings or lists inside the quotation as page structure. The first recognized outcome sets the state; unrelated quotations are not outcomes. You can append a note to an answer title, for example `Codex answered (useful!)`. Keep the callout type and the word `answered`.

Finishing a turn matches the ID, minute and provider. When both sides have a run marker, the device and deadline must match too. If a marker is missing or unreadable, use the other checks. A deleted or replaced turn gets a new copy of the question and answer; an already finished turn is not overwritten. On a match, replace the waiting lines, not the question or nearby notes.

Proposal lines start with `**Proposed**`, `**Accepted**` or `**Rejected**`. Accepting adds a `became` link. A close proposal names its open question, for example `- **Proposed** close [[#^q1]]: Only on the paid plan ^p4`. Challenges use `**Challenge** to`, `**Reopened**` or `**Kept**`. A valid challenge adds a `challenged in` detail on the decision. Keep at most two proposals, challenges first, plus up to two invalid challenges as `**Comment**` lines without IDs.

## Making text inert

The engine cleans incoming text before saving it, including titles, goals, questions, model output and pasted chats. It does not clean the existing note in place.

- Escape trailing block IDs in prose, even inside quotations. Literal IDs in ordinary programming blocks can remain as code.
- Keep unlabelled fences and common language labels, including `c++`, `dockerfile` and `markdown`. For an unrecognized label or extra attributes, put the information on a separate `Code:` line above a `text` fence, not in the copyable code. Close unfinished fences, lengthen delimiters to enclose shorter ones, and normalize list indentation while keeping the code's relative indentation.
- Preserve ordinary fenced code, including HTML, images, percent signs, backticks and comparisons. New text uses the note's line endings; Unicode line separators become line breaks and NUL and directional controls are removed.
- Templater reads the source, so `<%` becomes `< %` in code. Dataview can read an entire fenced block as an inline expression: prefix a backslash if the first nonblank text starts with `=` (including `==`) or `$=`. Later comparisons in ordinary blocks are unchanged.
- When a code line itself starts with three or more backticks or tildes, ignoring whitespace and quote markers, Dataview can misread the example even with a longer outer fence. In those blocks also escape `=` or `$=` after a backtick or at a line start, ignoring whitespace and leading quote markers.
- In prose, escape HTML and `%%`, change images and embeds into links and escape Dataview prefixes even across line breaks. Keep simple paired inline code such as `` `List<T>` `` and `` `id` = 1 ``. Ambiguous spans, media syntax, active HTML and plugin markers can still be escaped.
- Reduce proposal fields to a single line. Escape common heading, callout, task, tag and field syntax in prose.

The result is still Markdown. Links can be clickable, and other plugins can interpret or index text differently. These rules are not a sandbox or a guarantee that any combination of plugins will make no network requests.

## When a page cannot be read

If Thread is missing, a known section or block ID is repeated, or a detected fence, comment or display math block outside a quotation is left open, the page is unreadable. With `crosscheck: 1` present, `begin`, `finish` and `paste` then append at the end of the file and change nothing else. The other edits refuse with a sentence that says why.
