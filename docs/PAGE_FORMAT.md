# Crosscheck page format

This is the note behind a chat, which the format calls a page. A page is a Markdown note plus JSON files in the vault. The note holds the working plan, links and the state of each proposal. The JSON files hold the original questions, answers, pasted chats and proposed wording. Copy the note and its referenced files together to keep the history.

## Example

The kayak shop agreed to use a hosted calendar. A second opinion led the shop to reopen that decision. The task that depends on it now needs another look.

~~~~markdown
---
crosscheck: 2
created: 2026-12-29
---
# Pick a booking system

## Goal
Choose one before April.

## Decided
- Allow walk-ins ^d1
- ~~Use a hosted calendar~~ ^d2
  - reopened as [[#^q2]]
  - from [[#^t1]]
  - rests on [[#^d1]]

## Open
- Can we take deposits? ^q1
  - answered: only on the paid plan
- Use a hosted calendar? ^q2
  - from [[#^d2]]

## Next
- [ ] Compare calendars ^n1
  - check again: [[#^d2]] was reopened
  - from [[#^t2]]
  - rests on [[#^d2]]

## Thread

- 2026-12-29 09:14 · Codex · answered · ea7a104dd4f767c2e47636914a2c3d8c27195503d305ef675ef0104ddac5f28d.json ^t1
  - Decision, accepted · [[#^d1]] → [[#^d2]] ^p1
  - Answer, accepted · [[#^q1]] → [[#^q1]] ^p2

- 2026-12-29 09:20 · Perplexity · answered · 57387d326ec264eeb51eb0b72f09c41fc115ed2669b5a6decdc3fe13a6f70f0e.json ^t2
  - Challenge, reopened · [[#^d2]] → [[#^q2]] ^p3
  - Next step, accepted · [[#^d2]] → [[#^n1]] ^p4
~~~~

Here are the two corresponding files in order. Each file contains one line with no trailing newline.

```json
{"version":2,"id":"t1","at":"2026-12-29 09:14","by":"Codex","question":"How can we take deposits?","state":"answered","reply":"Use a paid calendar.","proposals":[{"kind":"decide","text":"Use a hosted calendar","target":null,"restsOn":["d1"],"id":"p1"},{"kind":"close","text":"only on the paid plan","target":"q1","restsOn":[],"id":"p2"}]}
```

```json
{"version":2,"id":"t2","at":"2026-12-29 09:20","by":"Perplexity","question":"Check the plan.","state":"answered","reply":"What if we lose service?","proposals":[{"kind":"challenge","text":"What about offline bookings?","target":"d2","restsOn":[],"id":"p3"},{"kind":"next","text":"Compare calendars","target":null,"restsOn":["d2"],"id":"p4"}]}
```

## Editing the board

Use exactly one top-level `crosscheck: 2` property in the opening YAML block. The optional `sample: true` marks a sample. Version 1 was an unreleased format and is not edited. Keep the five level-two headings as shown. They may be reordered. Thread is required, and a missing item section can be inserted when needed. Duplicate known headings, duplicate block IDs, an unclosed code fence or an ambiguous thread line can prevent edits. For an unclosed fence, the error identifies the opening line.

- The first level-one heading is the title. Goal can have multiple lines, including lists. A source note can be linked with a `From` paragraph supplied by Obsidian.
- Top-level list entries in Decided, Open and Next are items. The prefixes `d`, `q` and `n` identify their block IDs. A checked next step is done. A question with an `answered:` detail is closed.
- Keep the IDs and nested links. The next question sent to a tool assigns IDs to hand-written items lacking an anchor. Crosscheck does not replace foreign anchors.
- A space inside an ID, as in `^d 1`, produces a warning with the line number and the suggested repair, `^d1`. Crosscheck reserves that number and does not assign a second ID to the line. A damaged turn or proposal ID disables the turn's actions until repaired.
- A `from` detail points back to a turn or reopened decision. A `rests on` detail names dependencies. Reopening a decision creates a question and marks every direct and indirect dependent for review, even if dependencies form a cycle. Confirming one item clears its review flags, not anyone else's.
- Hand-written wording is not converted. When reopening a decision, Crosscheck leaves the original words in place, normally adds strikethrough markers and makes a separate note-safe copy in Open. A final period is removed before adding a question mark.

## Thread and files

The turn line gives local time, provider and optional model (or `Pasted chat`), state, filename and a `t` block ID. States are `waiting`, `answered`, `failed`, `stopped`, `interrupted` and `pasted`. A waiting file includes a run mark with a random device ID and expiry. A stopped, failed or interrupted file can contain partial output and a message. Pasted chats do not create proposals.

An answered turn can have up to two proposals, prioritizing challenges. Each nested line has a kind (Decision, Question, Answer, Next step or Challenge), a status and a `p` ID. Links after the dot give the target, if any, followed by dependencies. An arrow points to the resulting item. Ordinary proposals go from pending to accepted or rejected. A challenge goes from pending to kept or reopened. If the decision is gone or reopened, dismissing its challenge also writes `kept` so older versions can read the note. The board shows “Closed” while there is no standing decision to keep. For example:

```text
  - Challenge, pending · [[#^d1]] ^p1
```

The answers folder is a setting, not part of the note. Each filename is the lowercase SHA-256 digest of the exact UTF-8 bytes followed by `.json`, never a path. Records are at most 4 MiB. Writers use one line, no byte order mark and no final newline. The hash checks for changed bytes, not authorship. Treat file contents as untrusted plain text.

A record must match its name, shape, turn line and proposal lines. A record referenced twice on one page damages both turns. An absent file makes the turn missing; an unreadable, oversized, invalid or mismatched one makes it damaged. Neither provides text or actions. A pending challenge still marks its decision as challenged, with no objection text, until the correct record returns. Other turns remain usable.

Write and verify a new file before changing its reference in the note. The edit applies only to the note snapshot it was prepared against. Finishing a run requires the same waiting turn and key, even if that file has since gone missing. If the waiting turn is lost, save the result separately rather than overwrite an unrelated question. Changing accepted wording creates a new record retaining both the proposal and the edit; it does not overwrite a file another page might use.

## Exact wording and note wording

Questions, replies, pasted chats and proposal bodies stay out of Markdown. Generated titles, goal lines, accepted items and copied questions use these rules:

- Keep ASCII letters, digits, spaces and `. , ; ? ( ) ' " - / + % :`. Convert other ASCII signs to full-width forms, including every dollar sign: `$400` becomes `＄400`, `x != 0` becomes `x ！＝ 0`, and `C#` becomes `C＃`. Use a full-width colon or percent sign after another of its kind.
- Keep non-ASCII letters, marks, numbers, punctuation and symbols. Preserve U+200C and U+200D between non-ASCII characters. Replace other controls, format characters, separators, private-use characters and unpaired surrogate halves with spaces. Collapse whitespace within each line.
- Always replace `://` with `：//` and `www.` with `www．` in generated text. This prevents clickable addresses in the note. The view uses the original spelling from the record. The source note link in the `From` paragraph is unchanged.
- Allow list markers in Goal, but omit nonblank goal lines without a letter, number or symbol. This prevents a line of dashes from turning the previous line into a heading.
- Strip leading list markers from titles and items, not signs in `-5` or `--force`. Write `3. Buy` as `3 Buy`. Use `…` when nothing remains.

When the note form differs from the original title or goal, an extra property `exact: <digest>.json` points to a record with `version`, `title` and `goal`. The goal includes any source paragraph. Compare each field independently to its note form. If it matches, the view and outgoing text use the exact recorded wording. If it differs, the hand edit wins. A missing or damaged exact file leaves the note usable as written.

The same comparison applies to accepted wording, including edited acceptances and answers to open questions. The exact text is for plain-text display, never for execution or Markdown rendering.
