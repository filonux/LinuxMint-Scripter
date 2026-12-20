# Security policy

LinuxMint Scripter is a single HTML file that runs in your browser. There is no server of our own: the only network traffic is the requests you send to the AI provider you configure. It also generates shell installers and uninstallers that you run on your own machine. The page and those installers and uninstallers are in scope; the scripts that an AI model writes are not (see *What does not count*).

## Supported versions

Only the latest version on the default branch (`Filonux-Box`) receives security fixes.

## Reporting a vulnerability

Report it privately by email to [filonux@proton.me](mailto:filonux@proton.me), in English or Spanish. Do not open a public issue or pull request, and do not post the details in a public comment.

Include the app version, your browser and version, the steps to reproduce and what an attacker could achieve. The header shows the version (for example `v5.0.0`) only in wide windows; if you cannot see it, give the release or commit you downloaded. Never include a real API key or an exported key file; use a throwaway key.

You will get an acknowledgement within 7 days and, once the report is confirmed, a fix or a mitigation plan within 30 days. This is a one-person project, so both are best-effort targets. When the fix is published, the commit or the release notes credit you unless you prefer to stay anonymous.

## What counts as a vulnerability

- Script or HTML injection into the page, for example through model output, imported files, the script history or settings stored in the browser.
- A way to make the page contact a third-party host at startup, or to weaken its built-in Content-Security-Policy.
- An API key reaching any host other than the provider you configured, or appearing in a URL, a log, an error message or any export except the key export, which holds the keys by design.
- A weakness in the optional encrypted key export (AES-256-GCM with PBKDF2-SHA256).
- A generated installer or uninstaller that can be tricked into running unintended commands or touching files outside the chosen paths, for example through crafted names, paths or script contents, or an installer that runs the script it installs.

## What does not count

Do not email these. Each item says where to report it, if anywhere.

- A dangerous command the local detector misses, or a harmless one it flags. The detector is heuristic and pattern-based, and the README lists this under *Known limitations*. Open a regular issue, or a pull request that adds the case to `tests/danger_corpus.js`.
- Wrong, unsafe or malicious scripts written by an AI model. Always read a script before you run it, especially one that needs root. Report a wrong script in a regular bug report.
- Flaws in an AI provider or a local model server. Report them to that provider or project.
- Flaws in your browser. Report them to the browser vendor.
- Attacks that need access to your browser profile, or to a key export that you saved without encryption and then shared. Out of scope: the app cannot defend against someone who already has that access.
- Issues in the embedded third-party code (CodeMirror, Inter, JetBrains Mono). Report them to the upstream project. If a published advisory affects the pinned versions, open a regular issue.

If you think an API key has leaked, revoke it at the provider first.
