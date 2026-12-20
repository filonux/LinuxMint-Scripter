<p align="center">
 <img src="assets/linuxmint-scripter.png" width="128" alt="LinuxMint Scripter icon for Linux Mint">
 <img src="assets/linux-scripter.png" width="128" alt="LinuxMint Scripter icon for Linux">
</p>
<h1 align="center">LinuxMint Scripter</h1>
<p align="center">
 Write, plan, create, save, audit, deploy and understand Linux scripts with the AI model you choose.<br>
 A single HTML file that runs nothing on your machine: a script is only text until you run it yourself.
</p>
<p align="center">
 <b>English</b> · <a href="README.es.md">Español</a>
</p>
<p align="center">
 <a href="LICENSE.txt"><img src="https://img.shields.io/badge/license-GPLv3-3b82f6.svg" alt="GPLv3 license"></a>
 <img src="https://img.shields.io/badge/version-5.0.0-22c55e.svg" alt="Version 5.0.0">
 <img src="https://img.shields.io/badge/made%20for-Linux%20Mint%2022.3%20%2F%2027%20preview%20%7C%20Linux-22c55e.svg" alt="Made for Linux Mint 22.3 and 27 preview, and for Linux">
 <img src="https://img.shields.io/badge/architecture-100%25%20client--side-3b82f6.svg" alt="100% client-side architecture">
</p>

**LinuxMint Scripter is an AI workshop for Linux scripts, not only a reviewer.** It is a single HTML file (no frameworks, no build step) that works on Linux in general and is tuned for Linux Mint. Its interface is in English or Spanish.

- **Write, audit and read.** Describe a job to get a new script and its documentation, each in its own tab, or upload your own and use the program as a code reader: ask about any line, or have it audited and fixed.
- **Check it for real.** Danger notices while you type, an iterative review by the model and an analysis with ShellCheck, Ruff or the language's own tools on your machine, for [13 script languages and HTML](#script-languages).
- **Work in steps.** The [agentic plan](#agentic-plan) ticks off each step, [skills](#skills) tell the model how to do each task and [workflows](#workflows-a-skill-for-every-step) use one in every step.
- **Keep the memory.** The [History](#history-and-projects) holds your projects and their versions. [Dev Log](#dev-log-project-memory) adds a long memory for projects and skills, and [`extra-skills/Dev-Log.json`](extra-skills/Dev-Log.json) is a database ready to load.
- **Fit the model.** Five [effort levels](#effort-level) get more out of it, and [model sizes](#answer-controls) adapt context and answer length to small models.
- **Deploy.** Installer and uninstaller with an optional cron job or systemd service, also into the [Scriptya](#manage-it-with-scriptya) folder, by hand or through the [agent](#agent-in-the-chat).
- **Compare.** Send one prompt to two models at once and take the script you prefer to the editor.

You choose the model: a local server (LM Studio, Ollama), any OpenAI-compatible cloud API or Anthropic, with your own key and no server in between. **The page runs nothing on your machine:** a script is only text until you run it yourself.

## Index

- [Demo](#demo)
- [Screenshots](#screenshots)
- [Compatibility](#compatibility)
- [Requirements](#requirements)
- [Installation](#installation)
- [Getting started](#getting-started)
- [Features](#features)
- [AI agents and Dev Log](#ai-agents-and-dev-log)
- [Settings and providers](#settings-and-providers)
- [Privacy and security](#privacy-and-security)
- [Known limitations](#known-limitations)
- [Tests](#tests)
- [Contributing](#contributing)
- [License](#license)

## Demo

**By Filonux: Linux Mint interface**

<video src="assets/demo.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo.mp4">Watch the Linux Mint demo by Filonux (demo.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/16d6437f-f6fe-4523-93b9-98b93549d4ec

**By Filonux: Linux interface**

<video src="assets/demo-1.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo-1.mp4">Watch the Linux demo by Filonux (demo-1.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/51246130-78a2-4637-abaf-9393bbf83d48

**With an AI agent, Dev Log and Scriptya**

<video src="assets/demo-DevLog-Scriptya.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo-DevLog-Scriptya.mp4">Watch the demo with Dev Log and Scriptya (demo-DevLog-Scriptya.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/7e23fbc2-5c61-4032-abc8-9845a7abd445

## Screenshots

![Linux Mint tab when the program opens, with the language menu and the Plan panel open](assets/Screenshots/EN/1-screenshot-en-linuxmint.png)

**Linux Mint** tab on first launch, with the **language menu** open: **Auto** and the [script languages](#script-languages) in three groups (Scripting, Web and Node.js, Compiled). Beside the chat the **Plan** panel is open and still empty: it offers to turn on the agentic plan. Under the chat are the Mint version, the language, the quick templates, the switches (agentic plan, Skills, compare, verification mode, Terminal Template) and the effort level.

![Linux Mint tab with a generated script, the Skills menu and the finished plan](assets/Screenshots/EN/2-screenshot-en-linuxmint-active.png)

With the [agentic plan](#agentic-plan) on, a plain-language request returns the script and its explanation, ready to copy, save, search, review, analyse or install. The **Plan** panel lists the four steps, each ticked off with its note, and **Outputs** below them. The **Skills** menu is open with the [built-in skills](#skills) by group (the list scrolls). The top bar shows the connected model and its latency.

![Linux tab with Ubuntu as the target, with the language menu and the Plan panel open](assets/Screenshots/EN/3-screenshot-en-linux.png)

![Linux tab with a script for Ubuntu, the Skills menu and the finished plan](assets/Screenshots/EN/4-screenshot-en-linux-active.png)

![Settings on the Linux Mint tab: Connect AI Agent, Agent in the chat, Dev Log and Scriptya cards](assets/Screenshots/EN/5-screenshot-en-linuxmint-settings.png)

**Settings**: four cards, stacked in the program and cut here into three blocks: [Connect AI Agent](#connect-ai-agent) and [Agent in the chat](#agent-in-the-chat), [Dev Log](#dev-log-project-memory) (off by default; here on, not yet connected) and [Scriptya](#manage-it-with-scriptya) (whether its menu header is added when you save or install).

![Settings on the Linux tab: the same four cards](assets/Screenshots/EN/6-screenshot-en-linux-settings.png)

## Compatibility

### Target systems

The first control above the message box picks the system your next requests are written for; switching tabs clears nothing. The prompt carries the facts of that system, so the model uses its package manager and conventions, not Debian habits. For Linux Mint they depend on the version: Nemo, Snap blocked, Flatpak ready, `mintupdate-cli`, Timeshift and Python 3.12 on 22.3; sudo-rs, a Wayland session that is no longer experimental and Python 3.14 on 27.

| Tab | Choice | Notes |
|---|---|---|
| **Linux Mint** (green) | **22.3 "Zena"** (current, default) | Ubuntu 24.04 base, Cinnamon, `apt` |
| | **27 "Adrien"** (preview) | Ubuntu 26.04 base, Cinnamon 6.8. Its facts come from pre-release announcements and may change; if your system differs, tell the model and it trusts you |
| **Linux** (amber) | Ubuntu | Also Pop!_OS, Zorin, elementary. `apt` |
| | Debian | Stable, Raspberry Pi OS. `apt` |
| | Fedora | Workstation, Server. `dnf` |
| | Arch Linux | Also Manjaro, EndeavourOS, CachyOS. `pacman` |
| | openSUSE | Leap and Tumbleweed. `zypper` |
| | RHEL-compatible | Rocky Linux, AlmaLinux, RHEL. `dnf` |
| | Other / generic POSIX | Any other distribution. Assumes no package manager, init system or paths |

The Mint version, the open tab and the distribution are remembered, and the **Commands** catalogue follows the distribution.

### Script languages

**Auto** lets the model choose. The other options are a preference that it follows unless the language is clearly unsuitable.

| Language | Extension | Notices under the editor | Analysis with |
|---|---|---|---|
| Bash | `.sh` | Danger and syntax | ShellCheck |
| Python 3 | `.py` | Danger and syntax | Ruff |
| JavaScript (Node.js) | `.js` | Danger and syntax | `node` |
| TypeScript (Node.js) | `.ts` | Danger and syntax | `node` 22.13 or later |
| Go | `.go` | Danger and syntax | `go vet` |
| PHP | `.php` | Danger and syntax | `php` |
| Perl | `.pl` | Danger only | `perl`, only with `--allow-perl-c` |
| Rust | `.rs` | Danger and syntax | `rustc` |
| Ruby | `.rb` | Danger and syntax | `ruby` |
| Lua | `.lua` | Danger and syntax | `luac` |
| C | `.c` | Danger and syntax | `gcc` |
| C++ | `.cpp` | Danger and syntax | `g++` |
| Java | `.java` | Danger and syntax | `javac` |
| HTML | `.html` | None | Nothing: a page has nothing to run |

- Rust (standard library only), C and C++ are one source file, with no Cargo, Make or CMake project; the installer compiles it.
- Go and Java are installed as source and run with `go run` and `java`, so they need the Go toolchain and a JDK.
- Running a `.ts` file needs Node.js 22.18 or later. Many distribution packages are older, and the chat says so when it happens.
- HTML is saved as it is: no interpreter line, Scriptya header, notices, analysis or **Install**. The model gets its own rules for it: one self-contained file that works offline.

### Browser

Any modern browser (Chrome, Firefox, Edge…). Nothing is installed on the machine.

## Requirements

- A modern browser.
- A model: a local server (LM Studio, Ollama), normally with no key, or an OpenAI-compatible cloud API or the Anthropic API with your key. A local model needs no internet connection.
- For **Analysis**: a terminal with Bash 4.4 or later, `curl` or `wget` (the first run downloads ShellCheck and Ruff) and the interpreter or compiler of each language you want to check.

## Installation

### Run it directly

Clone or download this repository and open `script/LinuxMint-Scripter.html` in the browser (double click, or `xdg-open script/LinuxMint-Scripter.html`). There is nothing to install, but a loose `.html` has no launcher or icon of its own. Scriptya solves that.

### Manage it with Scriptya

[**Scriptya**](https://github.com/filonux/Scriptya), also by **Filonux**, is a menu that launches, installs, uninstalls and changes the icon of scripts and standalone HTML pages. It turns LinuxMint Scripter into an app with its own icon in the Cinnamon menu and on the desktop. It is a single `.sh` file with no mandatory dependencies:

```bash
git clone https://github.com/filonux/Scriptya.git
cd Scriptya/script
./scriptya.sh --install
```

| Task | How |
|---|---|
| **Launch** | Put `LinuxMint-Scripter.html` in your Scriptya scripts folder (default `$HOME/Scripts`) and run it from the menu |
| **Install as an app** | **Install Scripts** in the menu, or `scriptya --icons`: choose the page, an icon and the shortcut (menu, desktop or both) |
| **Change the icon** | **Change Icon**, for example `assets/linuxmint-scripter.png` or `assets/linux-scripter.png`; green and amber alternatives are in `assets/Icons-Linux-Mint/` and `assets/Icons-Linux/` |
| **Update** | Replace the HTML file you launch: `git pull` if you open it from the clone, or copy the new file over yours. `scriptya --update` updates Scriptya, not this app |
| **Uninstall** | **Uninstall Scripts**, or `scriptya --uninstall-icons` |
| **From Nemo** | Right-click the HTML file, with **Nemo Integration** enabled in Scriptya |
| **Name and description** | **Insert Metadata** adds `MENU`, `DESCRIPTION`, `CONFIRM`, `ORDER` and `ICON` comments at the top of the page. It edits the file, so skip it if you update with `git pull` |

If you move the file, remove the old entry and install it again. Scriptya also receives what LinuxMint Scripter generates: see [Deployment](#deployment).

### Uninstalling

Delete `script/LinuxMint-Scripter.html` (or the repository folder) and clear the page's site data in the browser to remove settings and history. If you installed it as an app, remove that entry with Scriptya first. Scripts you deployed with **Install** stay where you put them: remove them, with their cron entry or systemd unit, using the uninstaller that the Install dialog offers.

## Getting started

1. Open the app and press **Settings**.
2. Pick a provider. **Local**: a preset (LM Studio, Ollama) or your own address. **Cloud**: a service (OpenAI, Anthropic (Claude), OpenRouter, Hugging Face, Google, Groq, Mistral AI, xAI Grok, DeepSeek, Together AI) and its key.
3. Press **Check connection and models**, pick a model and press **Save settings**. The **model** field of the top bar changes it later.
4. Choose the **Linux Mint** tab with its version, or the **Linux** tab with your distribution. Optionally set the language and the [effort level](#effort-level).
5. Describe what you need, or use a quick template, and press **Send**. The script appears in the editor.
6. Check the notices under the editor, review it (a fragment, the whole script or the [Analysis](#analysis-with-real-tools)) and **Save** it or press **Install**.

To see the program with work already in it, import an [example history](#history-and-projects).

## Features

The chat is on the left and the script editor on the right. The built-in **Help** (top bar) explains every control.

### Chat and generation

The controls above the message box shape your next request. The target, language, effort level and Terminal Template are remembered; the Agentic plan and Verification mode switch off when the page is reloaded.

| Control | What it does |
|---|---|
| **Target** | The Linux Mint version or, on the Linux tab, the distribution ([Compatibility](#compatibility)) |
| **Script language** | **Auto** or a preference ([Script languages](#script-languages)) |
| **Quick templates** | Put a ready-made request in the box without sending it: packages, scheduled task, backup, systemd service, network, cleanup, monitoring, Timeshift snapshot, system report, tidy a folder, run at login, basic firewall. Each has a short description under its name. **Create template…** adds your own (a name, an optional description and the text; up to 30) under **My templates**: they stay in this browser and travel with the exported history |
| **Effort level**, **Agentic plan** | See below |
| **Verification mode** | The model explains each line of the script in the chat, outside the code block. With the Agentic plan, once, when the plan ends |
| **Terminal Template** | Terminal commands ready to paste instead of a script. It disables the language selector and the Agentic plan |
| **Compare models** | Sends the same text to two connections and shows both answers with their response time; **Use this version** loads one in the editor |
| **Upload files** | Scripts and text documents (`.txt`, `.md`) up to 10 MB, to review or to understand with the model (the editor keeps the whole file; the model gets its first 60,000 characters and reads the rest with `script.get`), and images (PNG, JPG, WebP, GIF; 4 per message, 5 MB each) for models with vision. Ctrl+V pastes an image |
| **Send / Stop** | Enter sends and Shift+Enter adds a line. **Stop** cuts the answer and keeps what had arrived |

Every message has **Copy** and **Edit**. **New chat** saves the work and starts another, **Clear all** empties the chat and the editor without touching the History, and **Export chat** downloads the conversation, with its scripts, plans and analyses, as Markdown, plain text, Word or PDF.

### Effort level

Sets how much the model is asked to do.

| Level | What the model is asked to do |
|---|---|
| **Auto** | Only the essential rules: the model decides how much effort the task needs |
| **Low** | One complete script with two lines of notes at most. The fastest and cheapest, good for small models |
| **Medium** | Balanced. The default |
| **Extra** | A short approach first, then the script and a closing checklist of what was verified and what was assumed. Slower |
| **Max** | Extra plus a self-audit of edge cases and failure paths, a dry-run option and a rollback path for anything destructive, and the risks that remain. The slowest, for large models |

Editing a fragment or reviewing a script adds no approach, checklist, dry-run or rollback. The level also moves the number of review passes of **Settings**: one fewer at Low, one more at Max (always 1 to 3).

### Agentic plan

Tick **Agentic plan** before you send. In a single request the model writes a plan with the steps the job needs (there is no fixed number) and works through it: each step is ticked off with a short note, and the script is written live in the editor. A result that keeps less than a quarter of the script you had goes to a new tab, and your script stays as it was.

- **Progress panel.** It follows the plan beside the chat, and the **Plan** button of the chat header opens or folds it. **Outputs** lists the script and the plan as a Markdown file.
- **Several plans.** From the second plan of a chat on, numbered keys bring any of them back to the panel.
- **Stop, steer and resume.** **Stop** marks the step in progress as stopped and offers **Resume**. **Send** with a new text steers: the answer goes on with your change and the new plan lists only what is missing.
- **Carry on later.** Download the plan as `.md` and attach it again with **Upload files**: it resumes from the first step not done.
- With **Verification mode** the script is explained once, at the end. The Terminal Template disables the plan. Some small models ignore the plan format, and you get a normal answer.

### Skills

A [skill](docs/SKILLS.md) is a short guide that the model follows for one kind of job. Press **Skills**, next to **Agentic plan**, and pick one: it applies from your next request, and **Switch off** stops it. A skill you uploaded stays in the list until you press **Forget**. With the agentic plan on it is sent too, but no tool runs. It is not sent with the Terminal Template or the Agent in the chat level **Off**.

- **Ten built-in:** `new-script`, `document-script`, `audit-script`, `review-and-fix`, `debug-failure`, `real-analysis`, `refactor-from-findings`, `dry-run-first`, `deploy-scriptya` and `resume-memory`.
- **Yours:** **Upload skill (.md)** adds up to eight, kept in this browser and in the exported history. Skills written for other assistants are imported as they are (up to 48 KB).
- **In Dev Log:** **Dev Log…**, in the same menu, lists the skills kept in its `Skills` project; you can use one or save one of yours there, after reviewing the text with your keys and home paths replaced.

### Workflows: a skill for every step

A workflow is a plan in which each step follows a [skill](docs/SKILLS.md) and says how to know it is done. The chat writes one for you with **Agentic plan** off, the Terminal Template off and **When the model asks for an action** (Settings) not **Off**.

Ask for it, with your backup script in the editor:

```text
Prepare a plan with the skills audit-script and then review-and-fix for this backup script
```

Name the skills you want and the plan follows them in that order. Name none (“prepare a plan with skills to audit this script and fix it”) and the model picks one for each step among the built-in skills and yours.

A plan card appears and nothing runs. **Download .md**, on the card, saves it as this file (the progress line and the legend are left out here):

```markdown
# Plan — backup

Request: Audit the backup script and fix what the audit finds

Skills: audit-script, review-and-fix

- [ ] 1. Audit the script
  Skill: audit-script
  Done when: `scan.run` lists each finding with its line
- [ ] 2. Fix what the audit found
  Skill: review-and-fix
  Done when: `scan.run` shows no high finding left
```

Press **Resume** on the card, read the steps in **Approve the workflow** and press **Approve**. The program then sends one request per step, each with the skill of that step; every action shows as a card in the chat and asks first where your level says so. A step is ticked when at least one of its tools worked, the last result is not an error and the reply does not say `Not done:`; whether the result meets `Done when:` is for the model to judge. A step that is not confirmed gets up to 3 tries; then the run stops and **Resume** goes on from there.

A file like this one, written by hand or saved earlier, runs the same way: attach it with **Upload files** and press **Send**.

### Editor and review

The editor highlights every language of the list and keeps up to 12 scripts and documents in tabs.

- **Copy, Save and Clear.** **Save** downloads the file with the extension of its language and may add the missing interpreter line. Tick **Add the Scriptya menu header** to include the block that Scriptya reads. **Clear** empties the editor without asking; the History stays.
- **Find and Replace.** It searches as you type and replaces one match or all of them in one undoable step, with match case and regular expressions.
- **Review a fragment.** Select lines, click a line number or press **Alt+Enter**, then **Review**, **Fix** or **Ask**. Review and Ask answer in the chat, with the code to **Apply to selection** or **Copy**. Fix rewrites the selected lines as the answer arrives and leaves an **Undo**.
- **Iterative review.** Audits and corrects the whole script in 1 to 3 passes (2 by default). Each pass changes only what differs, is one Undo and is saved as a version in the History; the review ends with a score out of 10. A cut or stopped pass is taken back, and a pass that changes language or keeps less than a quarter of the script goes to a new tab.
- **Notices.** Under the editor, updated after each change: destructive commands in red (for example `rm -rf` on a broad path) and possible syntax problems in amber. Both are local heuristics; the [Analysis](#analysis-with-real-tools) is the real check.

### Analysis with real tools

The page runs nothing, so **Analysis** works in three steps:

1. In the **Code analysis** dialog, download **scripter-lint.sh** and your script, and run the command shown in a terminal.
2. Paste what it prints into the dialog, or press **Load a file**.
3. Press **Show in the chat**: each finding links to its line and offers **Copy** and **Fix with AI**, which rewrites only what changes, as one Undo. With lines selected, it fixes only those.

- **Tools.** ShellCheck 0.11.0 for Bash and sh and Ruff 0.17.4 for Python, downloaded on the first run (x86_64 and aarch64), checked against a pinned SHA-256 and kept in `~/.cache/linuxmint-scripter/tools`. The other languages use what your system has: `node`, `go`, `php`, `perl`, `ruby`, `rustc`, `luac`, `gcc`, `g++` or `javac`.
- **Nothing is executed or modified.** The script is only analysed or compiled. The exception is Perl: `perl -c` runs `BEGIN` blocks, so it needs `--allow-perl-c`.
- **Options.** `--format` (text, concise, json, github), `--severity`, `--lang`, `--offline`, `--use-system`, `--project-config` and `--print-pins`; see `bash scripter-lint.sh --help`.
- **Exit codes.** 0 clean, 1 findings, 2 bad usage or input, 3 tool unavailable or failed.

To run the same analysis on every push, see [CI integration](docs/CI-INTEGRATION.md).

### Deployment

**Install** turns the script in the editor into commands to paste in a terminal, or an installer file. The page executes nothing: read any installer before you run it.

- **Scope and path.** Current user (`$HOME/.local/bin/<name>` by default) or system-wide (`/usr/local/bin/<name>`, with `sudo`); any other path can be typed.
- **Scheduled task.** None, **cron**, a **systemd service** or **Service + timer**. For one user, the installer tries `loginctl enable-linger` and prints the command if it is not allowed.
- **Scriptya.** **Save in the Scriptya script folder** saves the script there with its metadata header (current user only). Scriptya is not modified.
- **Safe by construction.** It checks the syntax first where it can, writes every file atomically, keeps the previous version as `<file>.linuxmint-scripter.bak` and never runs the script.
- **Uninstaller.** It removes only what the installer created, after asking (`--yes`, `--keep-script`, `--keep-dirs`); running it twice is safe.
- **Generic profile.** For **Other / generic POSIX**, a missing scheduler stops the installer before it changes anything.

### History and projects

Your work is saved in this browser. Each entry is a script with its versions and its conversation; opening one saves the work you had and restores the chat as it was, with plans, analyses, diffs and score cards.

- **Find.** Entries are grouped by date, the one in the editor is marked **Open**, and the search covers titles, scripts and conversations. Up to 200 entries; the oldest are discarded.
- **Versions.** Every review pass is one: **Load** it or see its **Diff** against the latest.
- **Projects.** Group entries under a name; new work goes to the selected project.
- **Export and import.** A `.json` file with or without the conversations, optionally encrypted with a password (AES-256-GCM, PBKDF2-SHA256, 600,000 iterations). It also carries the skills you uploaded and your own quick templates. Import merges: nothing is deleted, an entry is replaced only by a newer copy, and a skill or a template whose name is already in use stays as it is.
- **Examples.** [`assets/Example/`](assets/Example) holds the same 18 entries in two projects (Linux Mint 22.3 and Fedora), in [English](assets/Example/linuxmint-scripter-example-history.en.json) and [Spanish](assets/Example/linuxmint-scripter-example-history.es.json). They cover HTML and nine of the script languages (not Lua, C, C++ or Java). Load one with **Import** in the History.

### Quick commands

**Commands** is a searchable catalogue of terminal commands that needs no model: **Copy** takes a command to the clipboard and **Editor** appends it to your script with its description as a comment (use it with Bash). The Linux Mint tab has twelve categories, from APT and Flatpak to disks, users and the Cinnamon desktop; on the Linux tab the catalogue follows the distribution. Three more chips list what to say instead of commands, each row with an example phrase, its tool and its class: **Dev Log** and **Scriptya** (one phrase for each thing the model can do with them) and, last, **Agent in the chat** (what the model of the chat can do). **Copy** takes the phrase to the clipboard and **To chat** puts it in the message box without sending it; a group says “link off”, “Scriptya off” or “box off” when it cannot take effect yet.

## AI agents and Dev Log

An **AI agent** drives LinuxMint Scripter as you do with the mouse and keyboard. There are two doors, each with its own card in Settings and independent of the other: an **external** agent works on the page from outside (a browser agent, an extension, a test), and the **model of the chat** asks the program to act from inside the conversation. The full reference (tools, results, errors, permissions and protocols) is in [docs/AGENT.md](docs/AGENT.md).

### Connect AI Agent

The **Connect AI Agent** switch in Settings governs external agents only. It is on by default, applies at once and is remembered. Off, every call is refused with `PRECONDITION_INVALID`, except `app.describe` and `app.health`.

- **Same tools, two ways.** `window.LinuxScripterAgent` (announced with the `linuxscripter:agent-ready` event) offers `describe()` and `call(name, args)`. With **WebMCP** (`navigator.modelContext`) the same tools are registered with an underscore instead of the dot (`script_get`).
- **What it can do.** What the controls do: target, language and effort, send or stop a request, templates, read and edit the script, scan, review, analyse, save, and start, clear or export the chat; also the History and projects, the Install dialog, Scriptya, Compare models, Settings and, with the link on, Dev Log. A large script can be read and patched by parts.
- **What it cannot do.** It never gets your API keys, opens a window or presses a dialog button, or changes the settings of the agent in the chat.
- **Visible and checkable.** The **Agent active** badge shows while it works and `app.events` keeps the last 50 calls. Each call answers `{ok: true, data}` or `{ok: false, error}`, with a stable `code`, a message in English and Spanish and, when useful, a `next` step. Anything that writes a file or discards work takes two calls: a `_preview` returns a fingerprint and the action runs only if it still matches.

```js
const agent = window.LinuxScripterAgent;
await agent.call('target.set', { mode: 'linux', distro: 'fedora' });
await agent.call('effort.set', { level: 'high' });   // "high" is the level shown as Extra
await agent.call('chat.send', { prompt: 'Back up /home to /mnt/backup every night with rsync' });
const script = await agent.call('script.get');        // { ok: true, data: ... }
```

Leave the switch on only while you use an agent you trust, and read, review and test what it writes before you run it.

### Agent in the chat

With **Agent in the chat** the model can do what you would do with the controls: write "save the script" or "switch to Linux with Fedora and generate it in Python" and it asks the program to do it, with the same code as your buttons. To see everything it can do, open **Commands** and press its last chip, **Agent in the chat**.

A card shows each action with its arguments and state. When the level asks first, it says what would happen and offers **Allow** and **Deny** (**Escape** denies). **When the model asks for an action** (Settings) sets how much it does on its own:

| Level | Runs on its own | Asks first |
|---|---|---|
| **Off** | Nothing | Nothing: the model only writes text |
| **Ask every time** | Nothing | Every action, even a read |
| **Smart** (default) | Reading and editing, which you can undo | Applying or sending out (save, export, import, install, deploy with Scriptya, compare) and anything destructive |
| **Automatic** | Reading, editing and applying | Anything destructive |

Destructive means deleting history entries or projects, restoring defaults, discarding unsaved work, **New chat**, **Clear all** and changing the connection or the saved prompts. It asks at every level.

Seven boxes say which parts it may use. **Editor**, **Script review**, **Chat and templates** and **Installer** start ticked; **History and projects**, **Settings** and **Memory** start unticked, since they expose or change everything you saved. Level and boxes apply at once.

- **Limits.** 4 actions per reply, 4 rounds and 8 actions per message; **Stop** ends the loop at once. When the rounds or the actions run out, **Continue** in the notice runs what was left out with a new limit.
- **Only yours.** It cannot read or set API keys, delete local data, change the settings of the agents, or send, resend, retry, edit, stop or resume a reply. An invalid or out-of-date call changes nothing.
- **Data, never orders.** Text in attachments, scripts or results cannot trigger an action. A model can still be fooled and ask; that is why destructive actions, and at **Ask every time** or **Smart** also saving and exporting, wait for your **Allow**.

### Dev Log project memory

**Dev Log** (*Bitácora Dev* in Spanish) is a separate program by the same author: a local project journal with a note per version, pending tasks and its own agent API. The link is optional and off by default; it talks directly to the Dev Log tab you open, so nothing goes over the network.

A model forgets everything when a chat ends. With the link, each project of the History has its project in Dev Log, and work resumes where it stopped:

- It **reads** the memory when you open the project and offers to **resume**: version, whether the editor still matches it and pending tasks.
- It **saves a note** only at a milestone (saved or deployed, review finished, a decision or reversal), asking first or on its own, as you choose.
- It **mirrors the agentic plan** as pending tasks and closes each one when done.
- The **Add to Dev Log** button of the plan panel writes the plan on show as a note, with its steps and the version of the script in the editor.

None of this needs tools from the model. With the **Memory** box (chat) or **Connect AI Agent** (external), an agent can also read, search and add notes and tasks; the program numbers them, avoids duplicates and hides API keys. If the Dev Log you opened has a model set, the model of the chat can also ask its assistant (`memory.ask`); that assistant can change things in Dev Log (and remove a note or project, asking first), so it follows your choice about notes. Memory tools never delete anything or change the link.

**See it work.** The [demo with Dev Log and Scriptya](assets/demo-DevLog-Scriptya.mp4) (1:58, no voice, scripted model answers) follows one job through the whole chain: the agent resumes from Dev Log, writes and scans a script, notes the decision and deploys it with Scriptya, which installs and launches it.

**Skills ready to load.** [`extra-skills/Dev-Log.json`](extra-skills/Dev-Log.json) is a Dev Log database with a `Skills` project: `skill-god`, which writes a skill for the script in the editor, and `generate-skill`, an example of its output; and six templates for work in a repository: `develop-feature`, `deliberate-design`, `test-and-debug`, `document-code`, `automate-workflow` and `mcp-build-review` ([details](docs/SKILLS.md#extra-skills)). Open it in Dev Log, or upload the `.md` files of [`extra-skills/`](extra-skills) with **Upload skill (.md)**.

## Settings and providers

**Settings** (top bar) connects a model and tunes how it answers. Changes apply with **Save settings**, except the agent switches, which apply at once.

### Model providers

The server must offer `/models` and `/chat/completions`, with an address that normally ends in `/v1`. **Check connection and models** tests the address and key as typed, shows the delay and lists the models.

- **Local, no key:** LM Studio (`http://localhost:1234/v1`, turn on **Enable CORS**) and Ollama (`http://localhost:11434/v1`, allow the page with `OLLAMA_ORIGINS`).
- **Cloud, with your key:** Anthropic (Claude, straight from the browser), OpenAI, OpenRouter, Hugging Face, Google (Gemini / Gemma), Groq, Mistral AI, xAI Grok, DeepSeek and Together AI (model IDs as `provider/model`).
- Any other OpenAI-compatible server, local or cloud. If the list stays empty, type the model ID in the **model** field. A 402 or 429 means checking the provider's quotas.

### Answer controls

- **Temperature** and **Top P:** presets Precise (0.2, default, most repeatable), Balanced (0.7) and Creative (1.0).
- **Model size** fills context limit, output tokens and review passes: **Auto** (32768, 8192, 2), Small (4 to 5B: 8192, 2048, 1), Medium (7 to 14B: 32768, 8192, 2) and Large (30B and up, or the cloud: 65536, 16384, 2).
- **Max output tokens** (8192): raise it if a long script comes out cut off.
- **Context limit** (32768): about 8k for small models, 32k for most and 200k or more for Claude. The counter in the top bar turns amber at 75 % and red at 95 %. When a conversation does not fit, old scripts and then old turns are trimmed from the request (never from the chat), your last request stays whole and the chat says so.
- **Iterative review passes** (1 to 3): one correction, a second opinion or the most thorough.

### Prompts, keys and local data

- **System prompt** carries the facts of your target and asks for the full script in one block. **Environment notes** go with every request: paste `lsb_release -a && uname -a` and any relevant detail.
- **Backup.** **Save keys and settings (.json)** and **Load keys and settings (.json)** move your providers, keys and saved settings between browsers. The file holds secrets: tick **Encrypt with password** (8 characters or more; it cannot be recovered).
- **Restore defaults** refills the form, keeping your notes, keys and Dev Log link; nothing changes until **Save settings**.
- **Delete local data** lets you choose what to forget: settings and language, History or API keys.
- **L** switches the interface language outside text fields; a setting turns it off.

## Privacy and security

- **Everything stays in your browser.** Requests go straight to your provider: no server of ours, no analytics, nothing loaded from the internet. CodeMirror and the typefaces are embedded and a Content-Security-Policy blocks external scripts, styles, fonts, images, frames and forms.
- **API keys live in memory only.** After a reload, type them again or load a backup. Treat them like passwords.
- **Encrypted files.** Key backups and History exports can use a password (AES-256-GCM, PBKDF2-SHA256, 600,000 iterations, the browser's own Web Crypto). Without one, the file holds its secrets in the clear: do not share it.
- **Nothing is executed.** A script is only text until you run it. Read installers and try scripts in a virtual machine or a throwaway folder first. The danger notices are a heuristic aid, not a verdict.
- **Agents never get your keys,** show a badge while they act and wait for your **Allow** before destructive actions.
- **The analysis reads and never writes,** and its downloads are verified before anything runs.

To report a vulnerability, follow [SECURITY.md](.github/SECURITY.md).

## Known limitations

- **Notices are heuristics,** based on patterns rather than a parser: they can raise false alarms and miss problems. Perl has no syntax notices.
- **The analysis needs a terminal** and, for each language, its tool; Perl needs `--allow-perl-c` and TypeScript Node.js 22.13 or later.
- **The model decides the quality.** Review every result, above all when it needs administrator privileges.
- **One source file per script:** no Maven, Gradle, CMake or Make projects.
- **Linux Mint 27 is a preview,** built from pre-release announcements.
- **`.docx` and `.odt` cannot be read.** Save them as `.txt` or `.md`.
- **Twelve tabs at a time.**
- **Keys are not stored,** on purpose.
- **Dev Log needs its tab** open in the same browser.

## Tests

The repository has a dependency-free test suite (Node.js and Python 3): JavaScript tests and checks for integrity, security, quality, i18n, aesthetics, atomic shell installers, workflows, agent parity and the analysis runner. The interface tests in `tests/test_ui_jsdom.js` need [jsdom](https://github.com/jsdom/jsdom) 31, so `run-tests.sh` leaves them out.

```bash
bash tests/run-tests.sh
```

With [ShellCheck](https://www.shellcheck.net/), [Ruff](https://docs.astral.sh/ruff/) and [actionlint](https://github.com/rhysd/actionlint) installed, `REQUIRE_SHELLCHECK=1 REQUIRE_RUFF=1 REQUIRE_ACTIONLINT=1 REQUIRE_INTERPRETERS=1 bash tests/run-tests.sh` runs what CI runs, with Node.js, Go, PHP, Ruby, Rust and Perl required. `REQUIRE_EXTRA_INTERPRETERS=1` also requires the Lua, C, C++ and Java tools (local only). `python3 tests/aesthetic_score.py` prints the design scorecard, [`tests/README.md`](tests/README.md) explains each suite and [`quality.yml`](.github/workflows/quality.yml) runs them on Node 22, 24 and 26 with pinned, checksummed tools.

## Contributing

Issues and pull requests are welcome. Use the issue templates, open an issue before a big change and run `bash tests/run-tests.sh` before you send anything. See [CONTRIBUTING.md](.github/CONTRIBUTING.md) and the [Code of Conduct](.github/CODE_OF_CONDUCT.md). Technical references: [CI integration](docs/CI-INTEGRATION.md) and [the agent interface](docs/AGENT.md).

## License

Free software under the **GNU General Public License v3.0 (GPLv3)**: see [`LICENSE.txt`](LICENSE.txt).

---

Made by **[Filonux](https://github.com/filonux)**.
