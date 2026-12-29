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

- Never rebuild a page from parsed data. Every edit inserts or replaces the smallest possible span of the current text. All other bytes stay the same: spacing, line endings, unknown lines, extra sections, extra properties.
- Only notes with `crosscheck: 1` in their properties are ever changed. A sample page also has `sample: true`.
- A section starts at an unindented `## ` heading outside a code fence. Goal, Decided, Open, Next and Thread may be in any order and users may add others. If Decided, Open or Next is missing, add its heading when something first needs it.
- An item is an unindented list line in Decided, Open or Next. Its ID is the last thing on the line. Details are indented list lines under it. Keep unknown details as they are.
- Items typed by hand have no ID. `begin` adds one at the end of the line and changes nothing else on it.
- New IDs are one more than the highest ever seen anywhere in the file, including in links, so an ID is never reused after a deletion.
- An open item is closed by an `answered:` detail or a ticked checkbox. The plugin writes no checkbox there, because Obsidian strikes through the answer under a ticked item. Next uses checkboxes.
- Reopening strikes through the decision and adds an open question. Nothing is deleted and links keep working.
- Keeping a challenged decision changes `challenged in` to `kept after` on that detail.
- Reopening adds `check again:` to every item that rests on the decision, directly or through others. It never rewrites their text.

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

Questions, answers and pasted chats always have `> ` before every line, so nothing in them can become a section, item or turn.

Proposal lines start with `**Proposed**`, `**Accepted**`, `**Rejected**`, or `**Challenge** to`, `**Reopened**`, `**Kept**` for challenges. A challenge that names no real decision becomes a `**Comment**` line without an ID.

## Making text inert

Text from a model or a pasted chat is changed before it is saved:

- Block IDs are escaped. Obsidian registers `^d1` even inside a quotation, so a reply could otherwise hijack a link.
- Code fences keep their language only if it is on a short list of ordinary programming languages. Others become `text`, because plugins run `dataviewjs` and similar blocks.
- Inline code that starts with `=` or `$=` is changed so Dataview does not evaluate it. Templater tags (`<%`) are broken up.
- HTML outside code is escaped. `%%` comments are escaped so text cannot hide.
- Images become links, and `![[embeds]]` become plain links, so opening a page never loads anything from the internet.
- Text in a proposal is reduced to one line without a block ID.

## When a page cannot be read

Unreadable means `crosscheck: 1` is present but Thread is missing or repeated, another known section is repeated, an ID is used twice, or a code fence outside a quotation is never closed. Then `begin`, `finish` and `paste` add the turn at the end of the file and change nothing else. The other edits refuse with a sentence that says why.
