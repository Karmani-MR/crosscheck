# Staging build 0.4.0-staging.1

**UNVERIFIED - AWAITING PRIVACY REVIEW.** Do not install this in a vault you care about, publish it or release it. The combined code has had no review.

## What is in it

| Step | Component | Commit taken | Staging commit |
| --- | --- | --- | --- |
| Start | Internal build 0.4.0-internal.1 (contains 0.3.0 candidate 39c54887b1d61a758311bd8210fd1ae1197b6718) | e4360b9c38050eb970bfb08d888774f7c3ba8a34 | |
| 1 | Vault connector | 17693afe9e911063baf13f2a4c2694053a7e6a6c | d7d966c241ba9fbc167cb673446ad7eae18d0693 |
| 2 | Note settings, merged with base 84fd560a73fb43d9238ca0a072db96465547fbc1 plus the connector | ad5c10e1f41ddfffdaec3bd883c4bc9ff03a0cf7 | 32504cea548bc439fd11888745024b76c4f9439e |
| 2b | Test-only commits after note settings (0bdf6903, 9ccdd74b, 15d2967e) | 15d2967e49c39532354d296592a17f9d7bea7895 | f7820e39a7994b6895b9baaf194234e01d39db72 |
| 2c | Test-only window-test patches: `notes.patch` (SHA-256 89d7e29d) and `notes-holes` (205a3a36); no production change, not run here | patch files, no source commit | 36ac4172b41fa3dd0f4b0a65b694ba7536091f16 (added after step 4) |
| 3 | Describe an agent, merged with base 3af2d72a05288f20d42d0d6a8f72dfee35eb4f2e | d2a94f8c588e0487f1f0722989631e8d10a5fa47 | 97da00ac085746ba94c678307520933f009e06f3 |
| 4 | Talk and dictation (Talk is not wired to anything) | be3d504c05911bfc7cedc870b6dc8288cec05ce3 | 021b7c7f78da2d2a94b6e2c8f00a1d37a4a85d09 |

## Fixes after the first review of 9c5b1852 (unreviewed)

- 6c73fd6760c29f5b68dfd422c3553b1b229daffa Give a drafting AI the folder names it may have, and record only those as seen
- 7da4e14adc4045085d86d7ebaee0dcbd893d3391 Keep the press-again check as wide as before the folder filter, and test it
- 526710ce66c4ded30baca8719a9effe1700278dd Describe an agent: late dictation returns only to the form that recorded it (from 66c18daf)
- e70233484f2d622e14cc6e189053906374d7cb28 Test only: bring window-test harnesses up to the merged code

- Folder names for a drafting AI: asked like a chat, so only a folder with a note that AI may have. Excluded, opted-out and empty folders are left out. After an answer only the names that were in the text count as seen.
- Late dictation returns only to the form that recorded it. The same change is branch agent-describe-ride4 (66c18daf). One window test now expects the words in the reopened form instead of a third tab.
- Window-test harnesses `agent-address.mjs`, `closing.mjs`, `drafting.mjs` updated. None were run here.
- Closing a New Agent form while the microphone is starting or listening cancels: nothing is transcribed and no sound file is made. Unit tests with the real form and `Voice` on a stand-in page: `test/agent-dictation-close.test.ts` (758922b0). No app code changed for this. Not tried in a window or with a real microphone. Standalone agent-describe-ride4 does not have this cancel.
- The note an AI wrote after your last message is now sent back only to that same AI, model and address, and only while it still gets every folder name it had then. Otherwise the note is left out and the line under the button says so. A folder counts only under its exact path. Describe code = 8b9b6717: team review PASS, privacy review pending. This build as a whole stays UNVERIFIED. Your own last words still go along. This is stricter than before: another AI, or the same one after a folder was renamed or excluded, no longer gets the note.

## Shared memory

shared memory: library only, not wired, team PASS, Privacy pending

Merged from 3a29cfdd0c0bc959de662180513c111d472de1bd (full history). It only adds `src/memory/`, `src/ui/memory/` and `test/memory/`. The older 0881057e, which was blocked, is in that history; only the reviewed head counts.

## Provider lock

provider lock: team PASS, Privacy pending

01a5d3a90442e489ad17b8a999b2ed4518bfa4f7, cherry-picked as 6067b9784b2e597ffa7005c588ada50aaaaa0822. It replaces f8ab5df: it checks routed model names and decodes addresses before matching, so `https://api.%70erplexity.ai` is now locked. Called directly, the check still does not decode model names; the review says such names are refused earlier by the model-name check.

## What is not in it

- Shared memory in the app: the library is in the source but nothing uses it (see below).
- Settings commits e24df1e and 24a67c9c.
- The original lock commit f8ab5df itself. 01a5d3a9 replaces it (see below).
- Live text.
- The older Talk line (50cf6efc and 1d9e7b06 and their ancestors, "read answers aloud"). Only what be3d504c holds is here.

## Fixes after the Privacy review of 903690db (unreviewed)

The Privacy Reviewer blocked 903690db. Both findings are fixed here; neither fix has been reviewed.

- 9acb34e683aac86addf359703831c8c5de67b90e: folder names for a drafting AI are checked against the disk as the last step before sending, for the model actually sent. A note closed outside Obsidian now stops the send, and the next text is without the name.
- 57c738719eefc00c78d22b15ccf679bceeda9dc5: a temporary folder is put on record and read back before any question is written into it. Without that, nothing is written or sent. An unreadable record is never overwritten, so runs are refused until the file named in the message is removed. The README discloses when such a file can remain. The old assertion that draft text only goes through a pipe is replaced by lifecycle tests: success, error, Stop, closed tab, turning agents off, unload, hard kill and restart, failed removal, record unavailable.

## Test result

`tsc` and the build pass. `npm test` at 57c73871 has 1674 tests: 1672 pass, 0 fail, 1 skipped, 1 todo.

0dd13f4b (team PASS) changes how some shared memory tests set up, not what they assert: the setup order in four files, the real temporary folder path in one, and in `Y4` a held save in place of a 20 ms timer. `Y4` now presses Forget during Keep's confirming save; it no longer covers Forget pressed earlier in Keep; `earlier-in-keep-bdf766da-proof.test.ts` covers that. 27cbb09c (test only) is unreviewed.

## Choices made while merging (unreviewed)

- `process.ts`, `run.ts`: as in e4360b9. `leftovers.ts`: as in 39c5488. `server.ts`: the connector's extra check before the API key is read.
- `agent-files/guard.ts`: both sides' checks.
- Note settings: an agent file's fingerprint covers the copy on disk and every different open copy; both the sent and the own lookup are kept, with their refusals; the stricter removed-line rule is kept.
- Four expected messages in `test/agent-fresh.test.ts` now match the settings side's wording, "A note, its permissions or an earlier message changed. Look at the text again."
- New code, changed again by the fixes below: folder names offered to the AI that drafts an agent are limited to names the note settings let that AI have. Without that answer no name is sent, and they are checked again before sending (`app/agent-drafter.ts`, `app/live-store.ts`, `ui/agents/describe.ts`). The test stand-ins for the drafter allow every name; one new test covers the refusal.
- Still open: words you typed, or an earlier draft exchange, can contain a folder name and are sent as shown on screen.

## Joining code from the settings snapshot (unreviewed)

The settings history starts at a disposable snapshot (eb611fc0) that already joins the connector, the agent side and the settings. These files differ from both 84fd560 and the connector. They have had no review of their own beyond a combined verdict of limited scope. They include the agent-preparation line and the vault context list and visibility work, which earlier notes held back until the connector and settings were cleared.

Production and docs:

- `README.md`
- `docs/AGENT_FILES.md`
- `package.json`
- `src/agent-files/contract.ts`
- `src/agent-files/guard.ts`
- `src/agent-files/index.ts`
- `src/agent-files/obsidian.ts`
- `src/agent-files/permission.ts`
- `src/agent-files/send-check.ts`
- `src/app/agent-fresh.ts`
- `src/app/agent-log.ts`
- `src/app/agents-contract.ts`
- `src/app/agents.ts`
- `src/app/earlier-notes.ts`
- `src/app/fixed-paths.ts`
- `src/app/last-check.ts`
- `src/app/live-store.ts`
- `src/app/note-lists.ts`
- `src/app/note-rules.ts`
- `src/app/notes-contract.ts`
- `src/app/notes-words.ts`
- `src/app/notes.ts`
- `src/app/packet.ts`
- `src/app/sent-notes.ts`
- `src/app/shared-notes.ts`
- `src/app/store.ts`
- `src/context/contract.ts`
- `src/main.ts`
- `src/ui/agents/exact.ts`
- `src/ui/agents/form.ts`
- `src/ui/agents/task.ts`
- `src/ui/composer.ts`
- `src/ui/context-list.ts`
- `src/ui/in-sight.ts`
- `src/ui/index.ts`
- `src/ui/note-modals.ts`
- `src/ui/note-source.ts`
- `src/ui/notes-above.ts`
- `src/ui/notes-settings.ts`
- `src/ui/settings.ts`
- `styles.css`

Tests (51):

- `test/agent-connector-findings.test.ts`
- `test/agent-connector.test.ts`
- `test/agent-coverage.test.ts`
- `test/agent-files/adapter.ts`
- `test/agent-files/fixture.ts`
- `test/agent-files/folder-speed.ts`
- `test/agent-files/folders.test.ts`
- `test/agent-files/new-names.test.ts`
- `test/agent-files/obsidian.mjs`
- `test/agent-fresh.test.ts`
- `test/agent-policy.test.ts`
- `test/agent-replies.test.ts`
- `test/context/late-questions.test.ts`
- `test/context/note-lists.test.ts`
- `test/earlier-notes.test.ts`
- `test/fixed-paths.test.ts`
- `test/note-recovery.test.ts`
- `test/note-rules.test.ts`
- `test/notes-restart.test.ts`
- `test/obsidian/agents.mjs`
- `test/obsidian/notes-holes.mjs`
- `test/obsidian/notes.mjs`
- `test/obsidian/store.mjs`
- `test/page/hand-edits.mjs`
- `test/shared-notes.test.ts`
- `test/ui/agent-folders.mjs`
- `test/ui/agents.mjs`
- `test/ui/composer-visibility.test.ts`
- `test/ui/exclusion-warning.mjs`
- `test/ui/fake-store.ts`
- `test/ui/list-plugin.ts`
- `test/ui/notes-holes.mjs`
- `test/ui/notes-in-text.mjs`
- `test/ui/notes-list.mjs`
- `test/ui/notes-plugin.ts`
- `test/ui/notes-settings.mjs`
- `test/ui/notes-visibility.mjs`
- `test/ui/overview.mjs`
- `test/ui/pending-keyboard.mjs`
- `test/ui/pending-permissions.mjs`
- `test/ui/pending-store.mjs`
- `test/ui/pending-targets.mjs`
- `test/ui/provider-revocation.mjs`
- `test/ui/restart-first-action.mjs`
- `test/ui/restart-main.mjs`
- `test/ui/restart-queued.mjs`
- `test/ui/restart-recovery.mjs`
- `test/ui/settings-close-intent.mjs`
- `test/ui/settings-draft-intent.mjs`
- `test/ui/settings-escape.mjs`
- `test/ui/settings-main.mjs`

## Not tested

- No window tests (`test/ui/*.mjs`, `test/obsidian/*`, `test/page/*`, `test/agent-files/obsidian.mjs`). Nothing was run inside Obsidian, and nothing was installed.
- So the 0.7 second click hold in `ui/agents/guard.ts` and in `ui/agents/describe.ts` has not been run together, and `closing.mjs` was not run.
- No real AI, account, API key, microphone or private vault was used.
- Only macOS on Apple silicon.
