# Crosscheck

Crosscheck is an Obsidian plugin that keeps one chat for each piece of work as a Markdown note, where every AI answer proposes changes, you accept or reject them, and another AI can challenge what you decided.

![A chat in dark mode. An amber line joins a new challenge from Perplexity to the decision it questions.](images/challenge-dark.png)

The kayak shop and the answers in these pictures are made up. No real AI was asked.

A challenge names one of your decisions and gives a reason. The decision turns amber until you keep it or reopen it. Reopening strikes it through, adds it to the open questions and flags whatever rested on it. Nothing is deleted.

That is how chats work: an answer proposes changes, and none is made without your press. [Teammates](#teammates-pilot) are a separate pilot, off unless you turn it on, in which Codex or Claude may change notes in folders you choose.

![The same chat after reopening. The decision is struck through, it is listed under Open, and the step that rested on it asks whether it still holds.](images/reopened-dark.png)

## The first two minutes

You need Obsidian 1.10.6 or newer on a desktop computer and at least one AI: [Codex, Claude Code or the Perplexity CLI](#what-each-ai-tool-needs), signed in, or [one you add yourself](#add-your-own-ai). To look around without any of them, run **Crosscheck: Open a sample chat** from the command palette. The sample is labelled as a sample and asks no AI anything.

![The sample chat in light mode, with one challenge and one proposed question waiting.](images/sample-light.png)

1. [Install the plugin](#install-by-hand) and enable it.
2. Open **Settings → Crosscheck** and check that your tool is found. **Send test question** asks it one tiny question, which counts against your plan.
3. Run **Crosscheck: New chat** and ask a question. The chat is named after your first question, if the text you send still contains it. There is nothing to fill in first, and you can add a goal in the note later.
4. **Show the text** shows the text of the message, and you can edit it. The tool may add its own instructions. Then press the send button, which names the AI, such as **Send to Codex**.
5. When the answer arrives, accept, edit or reject each proposed change. An answer proposes at most two, and often none. Anything beyond that, or about something that isn't open any more, stays in the answer as text.
6. Pick another AI, or another model of the same one, and ask it to check what you decided.

Other ways in and out:

- When a chat is open as a plain note, **Crosscheck: Open this note in Crosscheck**, also in the note's file menu, shows it as a chat again.
- **Crosscheck: Start a chat from this note** copies the open note's text into the goal of a new chat, which links to the original. That copy goes with every question in the chat, to whichever AI you pick, along with the note's name and the link, which can include folder names. The note's properties are not copied. Of a long note only the first 20,000 characters are copied, and the goal says that the rest was left out. The result stays in the chat: nothing is written back to the note you started from. A new chat never takes the name of a note you already have, so a chat started from "Price list" is called "Price list 2".
- If you keep task notes in one folder, enter it as **Task folder** in the settings. Notes there with `to: codex`, `to: claude` or `to: perplexity` and `status: pending` in their properties appear under Needs you, and clicking one starts a chat from the note in the same way, so its text goes with every question there too. The answer is not written back to the task note, and its status is not changed.
- **Crosscheck: Copy chat for any AI** copies the chat for an AI that has no command line, and **Crosscheck: Paste a chat** brings that conversation back into it.
- **Crosscheck: New chat** opens the chat you left empty, if there is one, instead of making another. The name comes from the words of your first question or of the chat you pasted first, on your computer, without asking an AI. If you take your first question out of the text before you send, or change it there, the chat is not named from it. The question as you typed it is still kept on your computer, in the chat's answer files. A chat that you titled or whose note you renamed keeps your name, and so does the note of a chat that another note links to. If you go on working while it is being saved, it does not open over your work, and a notice has a button that opens it.
- **Crosscheck: Show my chats** lists every chat under Needs you, Running or Quiet.

## Talk to a chat

**Crosscheck: Open the assistant** shows a chat in a narrow panel beside your notes, with the AI and model, a microphone and a send button. The full chat has the same microphone.

Press the microphone (**Talk**), talk, and press it again to stop. Your words appear only after the recording stops, not while you speak. They are in the question field, where you can change them. Then you send it as usual. Nothing is ever sent or accepted by voice.

The answer to a question you spoke is read aloud if you can see the chat, reading aloud is on, your computer has a voice for it and the microphone is not in use again. **Stop** ends the reading, and **Voice options** in the panel can turn it off. Other answers have a **Read aloud** button. Reading aloud reads the text of the answer as it stands on your screen, including short code inside a sentence. It leaves out blocks of code, and says only "a link to" and the site for a web address. If the text contains a key or a password, that is read aloud too, also one written before the site in an address, as in `https://name:password@example.org`. Reading aloud can say private or sensitive text out loud, so keep it off when you work with private notes.

Talking needs a Mac with macOS 26 or later, permission for Obsidian to use the microphone, and [yap](https://github.com/finnvoor/yap), a free tool that uses the speech recognition built into macOS: `brew install yap`. It needs no key. Before yap gets a recording, its `yap --help` has to say that it transcribes. Everything else works without it.

On one Mac (macOS 26.6.2, Obsidian 1.16.2, yap 1.2.2), an earlier build took a made-up recording through the whole flow, with one real Claude Haiku answer read aloud. Eleven recordings were written down; the first took 21 seconds and the others 0.4 to 3. In a later build, Obsidian was started fresh five times, and each time the first made-up recording was written down in 0.8 to 1.0 seconds. **Cancel** followed at once by quitting left no recording in three tries, and the console showed no errors. Don't expect that speed every time: in the full flow afterwards, the first recording took 2.6 seconds and the ten that followed 2.2 to 2.6, because each time the first yap gave no answer and a second one did. We don't know why.

One person has used it with a real microphone, on one Mac. The question macOS asks before an app may use the microphone has not been tried.

The automated tests ran on Linux with stand-ins for yap and the voices.

Where your voice goes:

- The microphone is off until you press it. While it is on, the panel says **Listening** and shows the time.
- It turns off when you press it again, hide or close the chat, or after five minutes. If you close one view of a chat while another view of the same chat is still visible, recording goes on there, and **Stop** is still there. What you said is then written down. **Cancel**, turning the plugin off and quitting Obsidian turn it off and throw the recording away.
- While you talk, the sound is in memory. It is then written to a temporary file that only your user account can read. The file is deleted once no yap is reading it: after the words are written down, or after you cancel. When you quit Obsidian or turn the plugin off, yap is stopped and every recording still on disk is deleted right away, also one you just cancelled. After a crash it is normally deleted the next time Crosscheck starts.
- Crosscheck gives the file only to yap, on your computer. Apple says that the kind of speech recognition yap uses [does not send audio to Apple's servers](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition). We have not checked network traffic. The first time, macOS may download a language model.
- Only the text goes to the AI, and only when you send it.
- Answers are read aloud by a voice that the system lists as installed on your computer. If it lists only online voices, nothing is read.

## Install by hand

Crosscheck is not in the Obsidian community plugin list, so you install it by hand.

1. Download `crosscheck.zip` from the [latest release](https://github.com/Karmani-MR/crosscheck/releases/latest).
2. Extract it into your vault's `.obsidian/plugins/` folder. The `crosscheck` folder should directly contain `main.js`, `manifest.json` and `styles.css`.
3. Restart Obsidian, then enable Crosscheck under **Settings → Community plugins**. If community plugins are off, you have to turn them on first.

To update, replace those three files and keep `data.json`. To check that a download was built by this repository's release workflow, run `gh attestation verify crosscheck.zip --repo Karmani-MR/crosscheck`.

### Build from source

With Node.js 20 or newer and npm:

```sh
git clone https://github.com/Karmani-MR/crosscheck.git
cd crosscheck
npm ci
npm test
npm run build
```

Copy `main.js`, `manifest.json` and `styles.css` into `<your vault>/.obsidian/plugins/crosscheck/`. To make your own version, fork the repository and see [CONTRIBUTING.md](CONTRIBUTING.md). Give a fork you publish its own `id` and `name` in `manifest.json`.

## What each AI tool needs

Crosscheck has no account, server or API key of its own. For these three it never sees a password or key: it starts a command-line tool that you have installed and signed in to, and the tool uses your plan with that provider.

| Tool | Sign in with | Where it runs | What has been tested with the real tool |
| --- | --- | --- | --- |
| [Codex](https://github.com/openai/codex) | `codex login` | On your computer, asking OpenAI's models | It gave a real answer on a page in 0.1.0 on one Mac |
| [Claude Code](https://code.claude.com/docs) | `claude auth login` | On your computer, asking Anthropic's models | Version 2.1.353 gave a real answer on a page in 0.1.0 on one Mac, used a made-up fact that was only on that page, and challenged a decision. Stop has not been tested |
| [Perplexity CLI](https://github.com/perplexityai/perplexity) | `perplexity login` | In Perplexity's cloud. Needs a plan with access to Computer | It gave a real answer on a page in 0.1.0 on one Mac, and used a made-up fact that was only on that page. Stop, and running incognito, have not been tested |

That was with macOS 26.6.2 and Obsidian 1.16.2, on one page for all three. The automated tests use a stand-in program in their place.

On a Mac, Crosscheck also finds the Codex that comes with the ChatGPT app. It uses that copy only if no other is installed. If Crosscheck cannot find a tool, enter its full path in the settings. Settings shows a tool as signed in when its own status command says so, and as having answered only after it has really answered. On Windows, only `.exe` programs are started, so a tool installed as a `.cmd` script is not found.

Under each question you can pick a model, or choose **Another model…** and type a name that is not in the list. For Codex and Perplexity, the list is the one the tool gives for your account. Perplexity's has models from several companies, and modes such as High that pick a model for you; some use more of your plan. For Claude the list comes from the Claude Code you have installed, which says which exact model each of Fable, Opus, Sonnet and Haiku stands for in that version; this can differ between versions. Pick a name to follow the newest of its kind, or an exact ID under **Exact version** to have that ID sent. Claude Code lists only the current ID of each kind, so type an older one under **Another model…**. Your plan decides which of them answer. Once an answer is in, the chat names the exact model that Claude, or a server you added, says gave it, and says so if that is not the ID you chose. Codex does not say which model its default is. To read a list, Crosscheck starts the tool, which may contact its provider. That sends no text of yours.

### Add your own AI

Under **Settings → Crosscheck → Add an AI** you can add three kinds. All of them then appear in the same list as the built-in ones, can be switched to in the middle of a chat and can challenge decisions.

- **A server on this computer** that speaks the OpenAI chat format. The form starts with the addresses of [Ollama](https://docs.ollama.com/api/openai-compatibility) and [LM Studio](https://lmstudio.ai/docs/developer/openai-compat), as their documentation gives them.
- **A service online** that speaks the same format, with an address that starts with `https://`, a model and an API key. The form can fill in the address of [OpenAI](https://platform.openai.com/docs/api-reference), [Google Gemini](https://ai.google.dev/gemini-api/docs/openai) and [OpenRouter](https://openrouter.ai/docs/api/reference/overview).
- **A command-line program** that takes the question on standard input and prints its answer. You give its path, its arguments one per line, and `{model}` where the model's name belongs. The form can fill this in for [llm](https://llm.datasette.io/en/stable/usage.html).

Some things to know:

- Crosscheck cannot limit what an added program or server does. A program can read, change and send whatever you can. A server on your computer may pass the text on to a model online. Add only what you trust.
- Never add a shell, or a language such as Python without a script. It would run the text of the chat as commands.
- The path, arguments and address are kept on this computer only. They are not in your vault, so a synced or shared vault cannot make Crosscheck run a program, and you add the AI again on each computer. They are stored as plain text. The full address is visible in settings, chats and teammate drafts. Never put a secret in the address or arguments. Use the key field instead.
- A service online gets the text of each question, and the owner of the key pays for it. If you stop a question, the service may still finish it and charge for it.
- An API key is never typed into Crosscheck. You choose it with Obsidian's own [key storage](https://docs.obsidian.md/plugins/guides/secret-storage), and Crosscheck saves only its name. That needs Obsidian 1.11.4 or newer and a system where Obsidian says that it encrypts, such as the keychain on a Mac. Where it doesn't, you can't choose a key. Other plugins can read keys kept there too, because Obsidian gives every plugin the same access.
- Instead of that you can give the name of an environment variable that holds the key. Crosscheck looks for it in Obsidian's environment, then in your login shell. If the key is in a file your shell reads, it is plain text there, and other programs you start can read it.
- Every added AI is shown with "(added)" after its name. If you remove one, old answers keep that name.
- A program's answer counts only if the program ends without an error. A server's answer counts only if the server says that it is complete.
- Ollama uses a short context unless you [change it](https://docs.ollama.com/context-length), and may cut a long question without saying so. If an answer ignores part of the chat, raise that limit.

Tested with a stand-in program and a stand-in server. `llm` 0.38 was also run once with its echo model. Ollama, LM Studio and the online services themselves have not been tested, and neither has a key in the keychain of a Mac.

## Teammates (pilot)

A teammate is an AI with a job, instructions and folders you choose. You give it a task and pick notes. The AI sends back a short reply and a list of changes. Crosscheck shows the reply, checks the changes and makes them. Each teammate runs on Codex or Claude, the two AIs that Crosscheck can run with all their tools off. In the rest of this section, what is said of Codex holds for Claude too, except where it differs below.

You can switch the AI or model of one teammate in the middle of its thread, for example when one plan has run out of use: press the button under its name that says which AI and model it is on. Its thread, instructions and folders stay. A switch sends nothing and runs nothing. The next task is checked again for the new AI, with its own note permissions and memory, so allow it under **Notes for AIs** if it is to receive notes. Earlier messages can go along, and you see each one first; an earlier reply may quote a note that the first AI had. A reply that can quote memory goes only to an AI that is given that same memory for the task it came from; A run from an earlier version that did not record this goes to no AI, and neither does anything built on it; give the teammate the task afresh. A left-out note you added, or an out-of-date reply you added back, counts for that AI and model only, and is asked again after a switch or a save. What still waits for your approval can only be left out after a switch, and a waiting handoff is dropped. A run that failed offers **Switch AI**; nothing is sent again by itself. An AI that is not held to a fixed reply format, such as Claude, is asked for one in words, and an answer that does not match changes nothing. Teammates have not been run with a real Claude.

This is a pilot:

- It is off until you turn it on, for one vault on one computer.
- Use it only in a separate vault on your own disk that does not sync, and keep a copy of that vault. Crosscheck cannot tell that a folder is synced.
- Teammates do not work on Windows yet.
- They are built for macOS and Linux. The automated tests use a stand-in for Codex, and teammates have not been run with a real Codex on Linux.
- Earlier builds were tried on one Mac with a real Codex, a copy of a test vault and made-up notes. In one run (macOS 26.6.2, Obsidian 1.16.2, Codex's default model) these passed: a run that added a line, made a note and left a deletion waiting; **Leave out**; the run still there after restarting Obsidian; Undo of one note and of the whole run, with the new note going to the Mac's Trash; Undo refusing a note edited later; and **Stop** with nothing changed. In a later one these passed: **Approve** on a waiting deletion after the note got a Finder tag and was saved again with the same text; Undo of that whole run after a restart, which brought the note back; and **Approve** refusing a deletion after the note's text had changed. In another these passed: the teammate form listed Codex's own models, and a run used a chosen model that was not the default. There, one teammate was also open in two panes of one window, with the buttons pressed by script: after the edit right was removed and saved in one, **Save** in the other warned, named the folder change and stored nothing. Not tried on a Mac: moves, more than one folder, a crash in the middle of a run, and a restart of the Mac.

### Run a teammate

1. Turn on **Settings → Crosscheck → Teammates (pilot) → Let teammates change notes in this vault**.
2. Run **Crosscheck: Open teammates (pilot)**, or press **Teammates** above the list of chats.
3. Press **New teammate**. [Say what it should do](#describe-a-teammate) and check the draft an AI writes, or fill in the form below yourself. Give it a name, a role and instructions, or start from **Editor**, **Reviewer**, **Planner** or **Summarizer**. A starter only fills in empty fields: you still choose folders and press **Save**. Under **More**, **Ask me first when** says when it should ask in its reply instead of acting. The AI is asked to, and may not always do it. Add each folder it may use with **Add a folder**, choose **Read only**, **Read and edit** or **Read, edit and make new notes**, and press **Save**. A folder includes the folders inside it. Or tick **Whole vault (all folders)** instead: the teammate then gets everything Crosscheck may use in the vault, including top-level notes and folders you add later, while your note settings and excluded, protected and hidden folders still apply. It starts as **Read only**, and new notes go to the top of the vault or beside a note you choose. Under **Model**, keep the default of Codex, pick one from the list, or choose **Another model…** and type a name. You can save while the list is still loading. To read the list, Crosscheck starts Codex, which may contact OpenAI. That sends no text of yours.
4. Write the **Task** and tick the notes under **Notes it gets**.
5. Press **Run** with the teammate's name. One press runs it, within the folders and notes you allowed. **Show the exact text** shows beforehand what will be sent, and **See exactly what was sent** on a run shows it afterwards, until Obsidian restarts. With the setting **Let me review the text before each send** on (off by default), the button says **Check the text** first: scroll through the whole text, then press **Run**. To pass a reply to another teammate, check the card and press **Send to** with its name, or **Don't send**. With that setting on, a handoff is read first in the same way. With it off, a password-like value or a character that does not show stops the first press once, for tasks and handoffs alike.
6. Read what changed. Under **Needs you**, press **Approve** or **Leave out** for each change that waits. After each change on the page, these buttons are dimmed for a moment and do nothing, so that a double click settles only one. **Undo this file** and **Undo the whole run** take changes back.

If a teammate was changed in another tab, an older form says so, and its first **Save** writes nothing. It lists which folder rights would change and whether the teammate would be turned on or off, and offers **Load the saved version** or **Save anyway**, which replaces the whole saved teammate with what is in the form, instructions included. An out-of-date draft from a closed tab is not loaded by itself: the form offers **Open older draft**.

A teammate runs only when you press run, for up to ten minutes. Up to three teammates can work at once, one run each; two of them never have the same note to change. There are no schedules. A run takes up to 32 notes of 128 KB each, 512 KB together. It can make at most 24 changes, one per note. A teammate has up to 32 folders, and cannot make folders.

### Describe a teammate

A new teammate starts with a conversation above the form. Say what the teammate should do, typed or spoken, and press **Create with …** (the button names the AI, such as Codex or Claude). There is nothing to copy: the text under the button is what gets sent, and the AI writes the name, role and instructions into the form below. Say what should change, and it writes them again. Check them, change what you like and press **Save**. The AI only writes a draft: it cannot save, turn on or run a teammate, or choose its model. A teammate you already have is changed in its form, without a conversation.

- Codex, Claude and most AIs you added can write the draft. The teammate itself runs on the AI chosen in the form, Codex or Claude.
- These cannot write drafts, and get nothing you write here: Perplexity, also if you added it by its address or by the name of one of its models, because Crosscheck cannot turn off all of its tools; a program you added, because Crosscheck cannot limit what it does; and an AI you added whose model is not set or is left to somebody else, such as `openrouter/auto`, `@preset/…` or a router, or that adds a web search with `:online`. The page names those you have, and why. Crosscheck cannot recognise Perplexity behind a server whose address and model name do not show it.
- The AI you use in chats is chosen first or, before your first chat, one that is ready. If the one you use in chats cannot write drafts, or the AI of a draft you reopen cannot any more, no AI is chosen and the page asks you to choose one. Crosscheck never sends your words to another AI by itself.
- Before you ask, the page names the AI and what it gets: your new message, the name, role and instructions now in the form, your last message with the note the AI wrote to it, and fixed directions. The exact text starts open below the summary and marks characters that do not show. You can scroll through it or close it. Your notes, older messages and other teammates are not sent. The tool adds what it adds in a chat, but the memory of Codex and Claude is always off here. An AI you added may have a memory that Crosscheck does not know about.
- **Let the AI see folder names** is off each time you open a new form. With it on, the AI also gets the path inside this vault of every folder a teammate may use, such as `Bookings/Archive`, and can suggest folders. A list of more than 500 folders or 20,000 characters is not sent. With it off, neither that list nor a note an AI wrote with folder names in view is sent. A folder name you wrote yourself is in the text.
- An AI that saw your folder names may have written some into the form. Another AI that may not have seen them gets them only at a second press, with the names marked in the exact text. If no answer comes back, Crosscheck asks again next time. A name you typed yourself goes at the first press, unless an AI wrote the same name before. After you closed several tabs with a new teammate, a draft can open again without its own conversation. Then every folder name in it counts as an AI's. Crosscheck looks for whole paths and for single folder names as whole words, whatever the capitals or accents, and also without signs and numbers in front, such as "Clients" for `01 Clients`. So in a vault with a folder `Notes`, the word "notes" counts too.
- That search misses some names, and then the text goes at the first press. It misses names with fewer than three letters after the number or sign in front ("HR" for `01 HR`, "客户" for `02 客户`), names without the signs or words behind them ("Clients" for `Clients 2026` or `(Clients)`), other separators, joined words or signs inside a name ("acme_merger", "#acme-merger", "AcmeMerger" or "\*\*Acme\*\* Merger" for `Acme Merger`), and names put in other words. You can read the exact text before you ask.
- A suggested folder counts only once you press its own button and then **Save**. If you named a folder yourself, Crosscheck offers it for reading only, also with the list off.
- If you changed anything in the form while the AI was writing, or are working in it, the answer waits in the conversation until you choose: **Keep my changes**, **Use the whole draft** or **Put it in the form**. **Undo** puts back the fields the last answer filled in, but not folders you added.
- An answer that is not exactly in the form asked for is refused whole, and what you wrote stays. So is one with characters that do not show or that turn text around, except four that some languages and emoji need (U+200C, U+200D, U+FE0E and U+FE0F). Unusual spaces, such as U+00A0, U+202F and U+3000, are accepted too. In the name and job they become ordinary spaces, and in the instructions they stay. The conversation names the unusual spaces and most of those four when they are in the form, also if you pasted them.
- **Stop**, **Cancel**, **Save**, closing the tab or turning teammates off drops the answer. An AI online may still finish it. A draft takes up to five minutes, and not while a teammate works.
- The conversation is not kept. After you close the tab, only words that have not led to a draft in the form are there when you open a new teammate again, with the AI you asked.

A draft can be wrong or leave something out. Drafts have been tested only with a stand-in for the AI.

### What a teammate sends

The teammate's name, role, instructions and **Ask me first when** text, your task, fixed rules, and the full text and file name of each note you picked, with whether it may be edited. For folders where it may make notes, only the folder's own name is sent. Crosscheck sends no paths. That text is sent once, when you press run. If a picked note, one behind an earlier message, a folder or the teammate changed since you looked, nothing is sent and you look again. Crosscheck checks this once more right before Codex starts.

Before you run, Crosscheck says if the text holds characters that do not show or that turn text around, and where: the task, the instructions, the teammate's name or job, a folder name, a note or an earlier message. The exact text on screen marks each one, like `[U+200B]`. The original characters are sent. Emoji and scripts that need such characters are not counted, and neither are unusual spaces.

Earlier messages of the same teammate go along too: the latest five that fit in 24,000 characters. Of each, Codex gets the date, your task, the reply, how it ended, and the names of the notes it changed, but not their text. A task or a reply is cut after 4,000 characters. You see each one before you press run, and can leave it out.

- A reply can quote notes that you did not pick this time. If you leave out one message, a later reply can still quote it.
- A message stays out if a note or folder behind it was moved, renamed, deleted or replaced, or if the teammate may no longer read it. This also holds for notes behind the messages it was given itself. A note put back by Undo, or by a program that saves a new file in place of the old one, counts as replaced.
- A message also stays out by itself once a note behind it says something else than when it was sent, or is empty, because its reply can quote words you removed. So does every later message that was given such a message. The screen says why, and you can add it back for one task: you then see the exact text again, and adding it sends nothing.
- Lines that this teammate only added to the note do not keep the message out. If it removed or replaced a line, also with your approval, the message stays out by itself, because its reply can still quote that line. After Undo it goes along again if the note says the same as before. The message of the undone run itself stays out if Undo took lines away that it had written.
- It also stays out if a note named in it or behind it is not shared with this AI now: it is excluded, or it may contain personal details, also if you added it then. You cannot add such a message back. The screen names the note, but not what was found in it. The same goes for a note in which more is hidden now than then.
- A message you keep out stays out of every later task until you add it back. Anything built on it is left out with it.
- Messages from 0.3.0 are never sent along, because they hold no list of the notes behind them. Messages from builds before this check stay out by themselves, because nobody can tell whether their notes were changed since. You can add those back.

A reply is only text. It can be wrong, or say that something was changed when it was not. What was changed is listed beside it, from Crosscheck's own record. The teammate is asked to name every part of the task it did not do, and why. Crosscheck does not check that. If there is no reply, the run says: "The teammate didn't say whether it finished everything."

Codex gets a fixed reply format with it, and adds its own instructions, your global `AGENTS.md`, if you have one, and [some details of its own](#what-is-sent-where). Its memory is always off for teammates. Codex runs with the same settings as for a chat, so the same limits apply: see [What each tool can still reach](#what-each-tool-can-still-reach).

### What changes without asking

- Adding text at the end of a picked note, or changing lines and simple properties in it, if you allowed editing in that folder.
- Making a new note, if you allowed that in that folder.

A change that adds a web or e-mail address is not one of these: it waits. So does any change to a property if its new text holds one.

Changes like these can still be wrong. A changed line can have another amount, name or meaning. The run shows the text before and after each change.

### What waits for you

- Moving or deleting a note, or writing over one. Moving a note does not update links to it.
- Removing lines, emptying a note, reordering lines, or rewriting a line so much that it no longer matches the old one.
- Adding a web or e-mail address that is not already in that note, with or without a label, also in a new note. The reason shows the new words in full. The check goes by signs: it holds a new word, from one space or line end to the next, with `www.` or `//` in it, an `@` inside it or with a full stop after it, a colon before anything but a digit or closing marks, a number after a word and a colon, such as `skype:4200`, or a site name with a path, `?` or `#`. New Markdown links, HTML tags and codes such as `:tada:` wait as well, and so does ordinary text such as `Status:done`. A word is known only if the note already holds exactly the same one. A bare site name such as `kayak.example`, with no `https://`, `www.` or path, does not wait. Letters that look like others in a site name are not pointed out.
- Any change to a property if its new text holds such a word, for example a new item in a list of links. In a property, a word that ends in a colon counts too, so a title such as "Notes:" waits.
- Anything that could run, load, hide, share or publish something, as far as the check can tell. This includes some Markdown and properties.
- Removing a property or its value, changing what type it is, or adding or changing one that the check does not know. For some, you can tick **Always allow this property**.
- Long or complex Markdown.

The check is cautious, so ordinary edits sometimes wait too. The details are in [docs/AGENT_FILES.md](docs/AGENT_FILES.md).

Approving works only while the note has the text you were shown, and is closed in every tab. If the note is open, close it and press **Approve** again. If its text has changed when you press **Approve**, that change is refused for good: putting the text back does not bring it back, so run the teammate again. Undo is different: there, putting the text back helps.

### What is never changed

Chats and answer files, hidden folders, your template folders, files that instruct agents such as `AGENTS.md` and `CLAUDE.md`, files that are not Markdown, links to files elsewhere, and anything outside the folders you chose. Template folders are the ones named in the settings of Obsidian's Templates plugin and of Templater. If the name there does not match a folder in your vault, Crosscheck cannot protect it and does not tell you. A note with unusual characters in its name is refused. A few characters that do not show still get through, so a teammate can make a note whose name looks the same as another one. A note that is open in an Obsidian editor or canvas is not changed. Crosscheck cannot see that a note is open in another app or in another plugin's own editor.

### Stop and undo

- **Stop** before Codex has answered: no note is changed. **Stop** while notes are being changed: the step under way finishes, and nothing after it starts. A stopped move can leave the note in both places. What was changed stays, is shown, and can be undone. Text already sent stays with OpenAI.
- If Obsidian closes during a run, the run is marked as cut off at the next start. Nothing is resumed or sent again.
- **Undo** works only while the note has the text the teammate left, and is closed in every tab. If you changed the text and put it back, Undo works again, unless Obsidian was cut off in the middle of an Undo of that note. Undo puts back the text. Finder tags and other extended attributes stay on a changed note, but not on a moved note, and a note that Undo has to make again, after a deletion or a move, does not get them back. Undoing a move removes the new copy only if the original is back in its place.
- A note that a teammate deletes, or that Undo removes because the teammate made it, goes to your system's trash. If that fails, Obsidian puts it in the vault's `.trash` folder. Undo asks before it removes a note.
- If you change a teammate, switch its AI, or change the path of that AI, what still waits in its earlier runs can only be left out. Undo keeps working.
- While teammates are off, you cannot see earlier runs or undo them.

### What teammates keep on your computer

Teammates keep a private folder outside the vault: `~/Library/Application Support/Crosscheck` on a Mac, and `~/.local/state/crosscheck` on Linux, or `crosscheck` inside `XDG_STATE_HOME` if you set it. It holds the switch, your teammates, their instructions and folders, your tasks, the replies, the paths of the notes behind each run, a fingerprint (SHA-256) of the text of each note it was sent, and the text of changed notes before and after. A fingerprint does not give the text back, but someone who can read the folder can use it to test a guess, for example at a very short note. None of this is encrypted. It does not sync, and it stays when you remove the plugin.

- If you move or rename the vault's folder, teammates are off there, with no teammates and an empty history. The old ones stay in the private folder.
- If the number your computer gives the disk changes, teammates stay off and earlier runs cannot be undone. macOS may do this after a restart.
- The history of changes holds at most 32 MB and is never cleared by itself. Before anything is sent, Crosscheck checks that it has room for the notes you picked, before and after a change, and does not start the run if it has not. If it fills up during a run, no note is changed. There is no button to make room: you delete history yourself, and what you delete cannot be undone.
- Your tasks and the replies do not count towards the 32 MB, and are never cleared by themselves either. Each reply is a file of its own in the folder `replies`. If one is missing or was changed, the run says so, and that message is not sent with its reply.

Other plugins can react to a changed note, for example by running something in it.

## What is sent where

Nothing is sent until you press the send button (**Send to Codex**, for example), **Send test question**, **Create with …** or **Change the draft with …** for a teammate or, for a teammate, run. This section is about chats. What a teammate sends is [above](#teammates-pilot), and [Talk to a chat](#talk-to-a-chat) says where your voice goes. The text goes to the tool you picked, which passes it to that provider: OpenAI for Codex, Anthropic for Claude, Perplexity for Perplexity. An AI you added gets the same text at the address or program you set. The line under the text says where the AI runs.

The text of a message in a chat contains:

- short instructions about the reply
- the chat's title, and its goal if you wrote one
- your decisions, open and answered questions, and unfinished next steps
- up to six recent answers or pasted chats, shortened if long
- your question

Nothing from any other note is sent. Codex adds your global `AGENTS.md`, if you have one. A goal started from a note or a task note holds a copy of its text, so that goes with every question in the chat. A turn that is damaged or not on this device is left out, and a chat that cannot be read is not sent. **Show the text** shows the text of the message before it goes. The tool may add its own instructions, and Codex also gets a fixed reply format, which holds field names and nothing from your notes.

If the text that would be sent changed after you last saw it, pressing **Send** sends nothing and shows it to you again. Characters that do not show, or that turn text around, are counted in a line below **Send**, which says what kind they are and where. The first press then names them and shows the text, and the next one sends it. It asks again after each answer, and when you choose another AI, model or address. Ordinary emoji and scripts that need such characters, like Persian and Hindi, do not count. If you change an AI's settings in the moment after you press **Send**, nothing is sent and your question stays in the box.

Codex also adds the path of the empty folder it runs in, your shell, the date, the time zone and its own IDs, both in chats and for teammates. We saw this with Codex 0.170.0 on Linux and a stand-in model. No path of the vault was in it.

If you edit a message before sending it, the chat says so. The next message in that chat is built from the whole chat again, so Crosscheck shows it to you before it can go out.

The plugin collects no analytics. It makes network requests only to servers and services you added, and does not follow redirects:

- **A server on this computer** (`localhost`, `127.0.0.1` or `[::1]`). It is asked for its list of models when Obsidian starts, when you check it, and when a chat shows its models and the list isn't known yet. That sends no text of yours. It gets a question only when you press send or **Send test question**.
- **A service online.** It is contacted only when you press send, **Send test question** or **Check**, always over `https`, and only if its certificate is valid. The key goes with each of these requests, to the host shown in the settings and nowhere else. Check asks for its list of models. The system's proxy settings are not used.

For a tool or program, the plugin starts it without a shell, in an empty temporary folder, with the question on standard input. The question and what it prints lie in private temporary files while it runs, and are deleted afterwards. If Obsidian is killed or a file cannot be deleted, they stay there, readable by your account, until a later start of Crosscheck removes them; if Crosscheck cannot first make a note of where they are, it writes and sends nothing. It gets the environment variables Obsidian has, except Electron's own and `NODE_OPTIONS`. An Obsidian started from the Dock does not have those you set in a terminal's startup file, such as a proxy, so a tool that needs one can fail here and work there. Of what your terminal sets, Crosscheck reads only `PATH`, and the variable you named for an API key if Obsidian does not have it. If a tool is not in a usual place, or is a script that starts other programs, Crosscheck runs your login shell to read `PATH`. It does so once while Obsidian is open, and again only when you check a tool that was missing or did not start, or when a program you add was not found.

### What each tool can still reach

These are the settings Crosscheck passes. They depend on the tool honouring them, so they are not a guarantee.

| Tool | What Crosscheck sets | What to keep in mind |
| --- | --- | --- |
| Codex | The shell, image viewing, web search, apps, plugins and sub-agents off. Your Codex config, rules, MCP servers and skills not used. What is left may read only the empty folder the run starts in, and write nowhere | Codex 0.170.0 still offers most models a tool that runs scripts, with tools inside it to edit a file and to read what MCP servers offer. None of your servers is connected. In our check on Linux, with a stand-in for the model, every edit was refused and a script got no way to files, programs or the network. Codex also sends your global `AGENTS.md`, from your Codex folder, with every question. It has no switch for that |
| Claude | Its tools, connected MCP servers, skills and custom commands turned off at the start, safe mode, and a request not to save a session you can resume | It is a program on your computer with your user's access. It may still write some session files to disk |
| Perplexity | Runs in the cloud, with no project, no saved assets, and failing rather than waiting when it wants your approval | We found no read-only switch. It may use services connected to your account. Perplexity can move a session to a computer you have connected, if that computer is set to switch automatically. You can change that on Perplexity's website, under Settings > Devices. This is from [Perplexity's documentation](https://github.com/perplexityai/perplexity/blob/main/docs/harness/devices.md#device-switch-modes); we have not reproduced it |
| One you added | Nothing. A program gets an empty folder to start in, and that is all | It has whatever access it has |

We checked the Codex settings with Codex 0.170.0 on Linux, with a local stand-in for the model and all 11 models it listed: attempts to read or write a file outside that folder failed. The same check passed on one Mac with Codex 0.180.0-alpha.5.1 and the 12 models it listed. It has not been run on Windows. `npm run test:codex` runs the check on your own installation.

For Claude, we have only seen these settings take effect in the start message of a signed-out Claude. It has answered real questions with them on, but nobody has tried to make it break them.

### Memory a tool keeps by itself

What a tool remembers from elsewhere is off for all three. Settings has a switch for each tool where that is possible.

| Tool | Off, as installed | On |
| --- | --- | --- |
| Perplexity | It runs [incognito](https://github.com/perplexityai/perplexity/blob/main/docs/security/privacy-and-enterprise.md): it does not read or save memory, and it deletes the session after a day. The link to the session stops working then. The answer stays in your vault | It may use what it remembers about you, and may remember what is sent |
| Codex | It does not use its memory | It may use the [memory it keeps on your computer](https://learn.chatgpt.com/docs/customization/memories), if you turned that on in Codex. Nothing asked in Crosscheck is saved to it. This is not your ChatGPT memory |
| Claude | It does not use its memory | Not available. Turning it on would also bring back its hooks, plugins and instruction files |

Version 0.1.0 ran Perplexity without incognito, so by its documentation those questions may have used your memory and been remembered. Crosscheck cannot show what a tool took from its memory. For Codex, `npm run test:codex` checks with a stand-in model that memory is read only when the switch is on and that nothing is added to it. For Perplexity this rests on its documentation. Its documentation also says that the CLI can keep private copies of session transcripts on your computer. It says that `transcripts.save = false` turns that off, and that an incognito session keeps none. So with the memory switch on, what was sent may be kept on your computer too. We have not reproduced this. An AI you added may have a memory that Crosscheck does not know about.

Stopping a local tool ends its process. Stopping a Perplexity question, losing the connection or closing Obsidian may leave it running online. Crosscheck says "stopped" only when Perplexity confirms it, so check the session before asking again. While its memory is off, the session is not in your history. `perplexity computer session list --incognito` shows it for a day. Stopping a question to a server you added closes the connection, and whether the server stops working on it is up to the server.

An answer goes only where its own question is still waiting. If the chat is deleted, its contents are replaced or you remove the waiting question by hand, the run stays listed with a Stop button. What arrives goes into a new chat called "Answer from ...", which names the chat it came from and holds the question, the answer and its proposals. A challenge, or an answer to one of the old chat's open questions, is kept there as a comment without buttons.

Sources are given by the model. Nobody checks them, and the chat says so next to each one.

## What a chat looks like on disk

A chat is an ordinary note that you can read and edit without the plugin. The full format is in [docs/PAGE_FORMAT.md](docs/PAGE_FORMAT.md).

```markdown
---
crosscheck: 2
created: 2026-12-29
---
# Pick a booking system

## Goal
Choose one before April.

## Decided
- Use a hosted calendar ^d1

## Open
- Does it take deposits? ^q1

## Next
- [ ] Compare two paid plans ^n1

## Thread
```

The note holds what you decided, what is open and what comes next. Your own edits win: the plugin changes only the lines it needs to. For chats it changes only notes that have `crosscheck: 2` in their properties, and a teammate never changes those.

Each question, answer and pasted chat is a file of its own in the folder **Crosscheck answers**. The note has one line for each, with the time, the tool, the state and the file's name. An answer is kept out of the note because Obsidian and other plugins can act on text in a note, for example by loading an image or running a script. That means:

- Without the plugin, your decisions, questions and next steps are readable in the note. The answers are readable in any text editor, as JSON.
- If you use Obsidian Sync, turn on **All other types** in its settings on each device. Without it, the answer files stay behind. Crosscheck then says "This answer hasn't arrived on this device yet" and shows it once it has.
- Back up both folders. If you share only a note, its answers do not go with it. If you delete a chat, its answer files stay until you delete them.
- You can rename or move the answers folder. Crosscheck finds a file by its name anywhere in the vault. A folder whose name starts with a dot does not work.

The name of a file is a checksum of its text. If the text was changed, that turn is shown as damaged and is not sent to an AI. Crosscheck never changes or deletes an answer file.

In the lines that stay in the note, signs that Markdown or a plugin could act on are written in their wide form, so `<` appears as `＜` and `$` as `＄`. Web addresses get a wide dot or colon, so they are not links there. The exact text is in the answer file. Crosscheck's view shows it, sends it and copies it, as long as you have not edited the line. If you have, your line counts.

Only Crosscheck's own view formats answers, and links there open only when you click them. Quotes, images, HTML, wiki links, strikethrough and task boxes in answers show as written.

If a code block is left open in the note, Crosscheck names the line and neither sends nor writes there until you close it. An answer already on its way goes into a new note.

If Obsidian closes during a run, the question is already saved. The next start marks the turn "Interrupted". Nothing is ever sent again by itself.

## How to remove it

Disable Crosscheck under **Settings → Community plugins**, then delete `.obsidian/plugins/crosscheck`. Your chats stay as ordinary Markdown notes, and your answer files stay beside them. If you used teammates, they and their history also stay, in the private folder named [above](#teammates-pilot). It holds the text of notes they changed, so delete it yourself if you no longer need to undo anything.

The plugin keeps the folder names, the last-used provider and whether answers are read aloud in `data.json`, which is deleted with its folder. Program paths, the AIs you added, model choices, memory switches and a random ID for this computer are in Obsidian's local storage, under keys starting with `crosscheck-`, so that they do not sync. Signing out of a tool is done with the tool itself.

## Limits

- Desktop only. There is no mobile version.
- Talking works only on a Mac with macOS 26 or later. Elsewhere the microphone button says so, and typing works.
- Writing down what you said can be slow. If there is no answer after 1.5 seconds plus a tenth of the recording's length, another yap is started beside the first, three at most. The first answer counts and the others are stopped. All are stopped after 10 minutes.
- If the same chat is open in two tabs with different questions you have not sent, closing the tab you did not type in last loses its text.
- One run at a time in each chat, with a ten-minute limit.
- In a very small pane, if you keep typing while a question is being saved and it is then not sent, the message about that can push the question field out of view. Scroll back to it: your words are still there.
- If you edited the text of a question and it was then not sent, the chat says that it was not sent, but also "(The text was edited before it was sent.)". It was not sent.
- If Obsidian closes just after you press **Send**, the chat can be unclear about whether that question was sent. It is never sent again on its own.
- Answers appear when they are finished. While you wait you see the elapsed time and whatever the tool reports.
- No boards, schedules or automatic runs. No built-in tool edits your files itself. With teammates on, Crosscheck makes the changes that Codex proposes.
- A challenge is one model's opinion. It can be wrong, and so can the decision it leaves standing.
- How often the proposals are worth accepting has not been measured.
- Web links in an answer can be clicked. Nobody checks where they lead. When a link's words aren't its address, the address is shown beside it.
- An ID can be used again if you delete every trace of it from the note.
- If a sync tool or another program changes a chat at the same instant as Crosscheck, one of the two edits can be lost. Obsidian gives plugins no way to rule that out.
- If another program or a sync changes a chat's goal, your next message sends the goal as it is then. Crosscheck doesn't point the change out if you haven't opened **Show the text**.
- If a chat's note is open with unsaved typing while another program changes it, the older text can come back into the file, and so into later messages.
- If you type in a chat's note, open as plain Markdown, at the instant its answer is written there, Obsidian can move your cursor to the start of the line. Nothing you typed is lost, but the next letters land there.
- At the instant a chat takes the place of a note in its tab, what you type can be lost. It is not sent. It is a small fraction of a second. We found this by reading the code and have not seen it in normal use ([issue 8](https://github.com/Karmani-MR/crosscheck/issues/8)).
- If you close the paste dialog while it is still saving, and that save then fails, there is no message and the pasted text is gone. Leave the dialog open until it closes by itself ([issue 12](https://github.com/Karmani-MR/crosscheck/issues/12)).
- When you edit a chat by hand, indent the lines that continue an item, and use `#` headings, because `===` underlines don't end a section.
- If Obsidian is killed at the exact moment an answer is being saved, the answer can be in the answers folder while its chat says "Interrupted".
- A fault in Electron, which Obsidian is built on, can break off work when a second Obsidian window closes. Settings is one from Obsidian 1.16. If one closes just as a tool starts, the answer can take about 15 seconds longer. If an answer gets stuck, press Stop, and what had arrived is kept. When Crosscheck can tell that a part of an answer is missing, it marks the answer as failed. With a server or service you added it often can't: if the reply comes in pieces without its total length, a piece from the middle can be missing. If a window closed while such a reply arrived, or up to two seconds before it began, a comment under the answer says that it may be missing text, whether or not anything is. The fault is [fixed in Electron 42.10.0](https://releases.electronjs.org/release/v42.10.0).
- If the answers folder can't be written to when an answer arrives, that answer is lost. A notice says so.
- An answer is cut at half a million characters and then counts as failed. What arrived up to there is kept. A question of more than 1 MB is refused before it is sent, so that every answer fits next to its question.
- When a tool sends text and then fails without saying that it was done, the chat says there was no answer, and then shows the text it kept.
- Characters that do not show are sent to the AI as they are, for example from a note you used as a goal. Crosscheck says that they are there while you write your question and when you press **Send**, but the chat's note does not mark them, and **Copy chat for any AI** gives no warning.
- If a note's name has signs that could run code, such as `$`, `<` or `&`, a chat started from it gives the name without a link. If it is a task note, it also stays in the list after you start it.
- Changes to chats are tested with Dataview 0.5.68 and Templater 2.16.4. A command that turns wide signs back into normal ones, such as the width conversion in Hangul Manuscript, undoes the protection in a note you run it on.
- Some formatters put a space into an ID, as in `^d 1`. Crosscheck names the line and the repair in the chat, and does not give the line a new ID.
- A question you have not sent is cleared when its chat is deleted. It is also lost if another program renames the note, or when Obsidian closes.
- If a chat is deleted or replaced while you are editing a proposal in it, the wording you typed is lost.
- On the board, handwritten goals and items show comments and link destinations; embeds such as `![[picture.png]]` appear as text.
- Editing any part of a goal makes the whole goal use the note's wording, so code can lose its indentation and some signs may be wider.
- Keep each item on one line, strike out only whole decisions, don't use comments to hide items, and use **Show the text** to check for ambiguous or shortened messages.
- If you remove `crosscheck: 2` from the top of a note while an answer is on its way, the run has no Stop button until it ends. The answer is then saved in a new note.
- Most testing was on Linux. Teammates have been tried only in part on a Mac ([what was run](#teammates-pilot)), and do not work on Windows. On macOS, the unit tests passed on one Mac, and so did a run of 0.1.0 with all three tools: ask, edit and reject a proposal, stop, rename a page, paste a chat and start from a note. Copying a page was not tried there. On Windows, unit tests that start and stop a tool are skipped, and so are the teammate tests of file changes, because teammates are refused there. The other unit tests passed there before teammates were added. The plugin has never been used on Windows.
- On Windows, a tool left running by a crash of Obsidian is not stopped at the next start. The files with the question and its output can stay as long: Crosscheck tries to delete them each time it starts in this vault, until it succeeds.
- Sending never waits for Perplexity's list of models. If you send before the list has loaded, or the program cannot list its models, the chat shows the ID of the model you picked instead of its readable name. The ID sent to the program is the same.
- When the teammates' history is full, no teammate can run, not even for a plain question. If it fills up during a run, that run has used Codex and shows its reply, but changes nothing. There is no button to clear the history.
- On a slow or busy computer, a simple change by a teammate can wait for your approval with "Check long or complex Markdown.", because the check gives up after 0.3 seconds. Nothing is lost by that.

## Add a provider to the code

To use an AI yourself, [add it in the settings](#add-your-own-ai). This is for adding one for everyone, with its own sign-in check and limits. A provider is any command-line AI tool that takes a question on standard input. It is one file of settings plus a function that reads the tool's output, and it can be tested with plain strings. See [docs/ADDING_A_PROVIDER.md](docs/ADDING_A_PROVIDER.md).

## More

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
