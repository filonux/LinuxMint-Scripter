# Contributing to LinuxMint Scripter

Thank you for helping improve LinuxMint Scripter. Bug reports, fixes, translations, new test cases and documentation are all welcome. This guide explains how the project is organized and what a pull request needs to pass CI.

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security problem, email the address in the [security policy](SECURITY.md) instead of opening a public issue.

## Ways to contribute

- **Report a bug or propose a feature** with the matching issue template. Search the existing issues first.
- **Report or fix a translation problem**: wrong, missing or mixed-language text in the Spanish or English interface. Use the bug report template, or send the fix in a pull request (see *Both languages* below).
- **Extend the danger detector**: add a case to `tests/danger_corpus.js` for a destructive command the detector misses, or a harmless one it flags.
- **Improve the documentation**, keeping `README.md` and `README.es.md` in step. The guides in `docs/` are in English only.
- **Add a language** the generator can write: see *Adding a language* below.
- **Send code.** For anything bigger than a small fix, open an issue first so we can agree on the approach before you spend time on it.

You can write issues and pull requests in English or Spanish. Code, comments, commit messages and documentation are in English, except `README.es.md`.

## Project layout

| Path | Purpose |
| --- | --- |
| `script/LinuxMint-Scripter.html` | The whole app: HTML, CSS and vanilla JavaScript in one file. No framework, no build step. |
| `tests/` | The test suite. It uses only Node.js and the Python 3 standard library; see its [README](../tests/README.md). |
| `.github/workflows/quality.yml` | CI: the test suite on Node 22, 24 and 26, the interface tests, the mutation anchors and whitespace errors in the last commit. |
| `docs/` | Guides in English: [`CI-INTEGRATION.md`](../docs/CI-INTEGRATION.md) (run the code analysis in CI), [`AGENT.md`](../docs/AGENT.md) (use the program from an AI agent) and [`SKILLS.md`](../docs/SKILLS.md) (the skill format). |
| `skills/`, `extra-skills/` | The ten built-in skills, and the extra ones the program does not carry: `skill-god` (writes a skill for the script in the editor), `generate-skill` (an example of what it writes), six templates for repository work (`develop-feature`, `deliberate-design`, `test-and-debug`, `document-code`, `automate-workflow`, `mcp-build-review`) and `Dev-Log.json` (a Dev Log export that holds all eight). |
| `assets/` | Application icons, screenshots, demo videos and the example histories. |
| `README.md`, `README.es.md` | Documentation in English (main) and Spanish. |

## Getting started

1. Fork the repository and branch from the default branch, `Filonux-Box`: `git switch -c my-change`.
2. Open `script/LinuxMint-Scripter.html` in a browser (double click, or `xdg-open script/LinuxMint-Scripter.html`) and reload after each edit. There is nothing to install or build.
3. To try the app you need a model provider. A local LM Studio or Ollama server works without a key.

## Running the tests

You need Node.js (22, 24 or 26) and Python 3. No packages to install.

```bash
bash tests/run-tests.sh                                            # the complete suite
REQUIRE_SHELLCHECK=1 REQUIRE_RUFF=1 REQUIRE_ACTIONLINT=1 REQUIRE_INTERPRETERS=1 bash tests/run-tests.sh  # nothing skipped, as in CI
REQUIRE_EXTRA_INTERPRETERS=1 bash tests/run-tests.sh               # also luac, gcc, g++ and javac (local only)
python3 tests/aesthetic_score.py                                   # design scorecard
python3 tests/mutation_check.py --only ID                          # one mutation (the full run is slow)
```

- **Tools.** CI installs ShellCheck 0.11.0, Ruff 0.17.4 and actionlint 1.7.12 and requires them, along with the interpreters of the runner (Node, Go, PHP, Ruby, Rust and Perl). Locally they are optional: without them those checks are skipped, and `REQUIRE_SHELLCHECK=1`, `REQUIRE_RUFF=1`, `REQUIRE_ACTIONLINT=1` and `REQUIRE_INTERPRETERS=1` turn the skip into a failure.
- **Tools of the extra languages.** Lua, C, C++ and Java need `luac`, `gcc`, `g++` and `javac`, which CI does not install: their checks run when the tool is present and are skipped when it is not. `REQUIRE_EXTRA_INTERPRETERS=1` turns that skip into a failure, as `REQUIRE_INTERPRETERS` does for the rest; it is for local use and CI does not set it.
- **Interface tests.** `tests/test_ui_jsdom.js` needs jsdom installed outside the repository; CI runs it in a job of its own ([`tests/README.md`](../tests/README.md) explains how to run it).
- **Browser smoke test.** `tests/browser_smoke.py` needs selenium, Firefox and geckodriver. It is skipped when they are missing, and `REQUIRE_BROWSER=1` makes it mandatory. CI does not install selenium, so it skips this test: run it locally before a pull request that changes startup, the Content-Security-Policy or a dialog.

[`tests/README.md`](../tests/README.md) explains what each suite verifies.

## Rules the suite enforces

- **One file, no dependencies.** No framework, build step or new runtime dependency. The embedded CodeMirror and font blocks (`data-vendor` and `data-font`) are third-party bytes pinned by SHA-256: do not edit them (see *Vendored third-party code* in the test README).
- **No network surprises.** Nothing is requested at startup. The Content-Security-Policy blocks external scripts, styles, images, fonts and frames; `connect-src` stays open to `http(s)` and `ws(s)` only because the user chooses the model server. No `eval` or `new Function`; HTML sinks such as `innerHTML` are restricted and external links use `noopener` (`tests/test_security.py`).
- **English in the code.** Comments, identifiers, commit messages and documentation are in English. Spanish appears only as content: the Spanish side of the translation tables, the Spanish prompts and `README.es.md`.
- **Both languages.** Every user-visible string needs a Spanish and an English entry in the translation tables (`UI_TEXT`, `UI_DYNAMIC_TEXT`, `UI_PHRASES`, `UI_PATTERNS`) and goes through `tr()`. `tests/test_i18n.py` rejects missing keys, untranslated pairs, Spanish left in English values and mismatched markup, punctuation or emoji. Check the page in both languages.
- **Design scorecard.** CSS changes keep the aesthetic scorecard at 95/100 or above, with no metric below its own floor. Use the existing CSS tokens, and keep WCAG contrast, visible keyboard focus and large enough touch targets.
- **File hygiene.** Every file you change keeps UTF-8 without BOM, LF line endings, no trailing whitespace and one final newline. `script/LinuxMint-Scripter.html` also starts with the license header, ends with `</html>` and has no leftover `debugger` statement or `console.log`, `console.debug` or `console.trace` call.
- **Agent table.** Adding, removing or renaming a button, input or shortcut requires updating `tests/agent_parity.json`; `tests/test_agent_parity.py` reports each control without a row and each row without a control.
- **Test inventory.** `tests/test_integrity.py` keeps the closed list of the files in `tests/`: a new file is added to it and described in `tests/README.md`. A suite of the standard run also goes into `tests/run-tests.sh`; the optional ones (`test_ui_jsdom.js`, `test_layout_browser.js`) and `mutation_check.py` stay out of it.

## Adding a language

`LANGUAGE_PROFILES` in `script/LinuxMint-Scripter.html` is the one table of the languages the generator can write. Bash and Python come first and keep their behavior byte for byte, so add the new row after them.

A row holds `id` (the key kept in the settings), `name`, `fence` and `aliases` (how a model or a file may call it), `mode` (CodeMirror), `ext`, `shebang` (empty when the language has none), `comment` (`#`, `//` or `--`), `interpreter`, `syntax` (an offline syntax check) and `pkg` (the package for `apt`, `dnf`, `pacman` and `zypper`). The flags `compiled`, `syntaxRunsCode`, `noPkgLine` and `markup`, and the optional fields that analyze and deploy it (`check`, `build`, `runtime`, `runPrefix`, `keepExt`, `scriptya` and `lintCmd`), are described in the comment above the table.

The row alone drives the editor mode, the file extension, the shebang, the fence word, the interpreter and package lines of the installers, the language lists of the settings and of the agent tools (so `target.set_language` and `script.set` accept the new `id` and their summaries name it), the comment marker of the Scriptya header, the check that runs before an install or update replaces anything (`check`), how a compiled language is built (`build`) and what the cron and systemd tasks launch (`runPrefix`, `keepExt`).

Add the rest by hand, in the same change:

- **Menu and files.** An `<option value="id" data-ico="…">` in `#langSelect`, inside the `<optgroup>` it belongs to; a chip in `TSEL_ICONS`; and each extension in `EXT_LANG_MAP`, in the `accept` of `#uploadFileInput`, in `ATTACH_ICON_EXT` and, for the icon of a file that has no extension, in `ATTACH_ICON_LANG`.
- **Detection.** `sniffLanguage` (by content) and `namedLanguages` (by the name a request gives it). Every signal comes with a harmless case: a Bash script with SQL, Lua or C++ inside a string or a heredoc stays Bash.
- **Editor mode.** If CodeMirror 5 has no mode for it, a `data-vendor` block, with its SHA-256 added to `VENDORED` in `tests/test_security.py`.
- **Prompts.** `LANGUAGE_RULES[id]`, in English and Spanish: what the model must follow (`common`, whose first two rules the Low effort keeps), `mint`, `linux` (it names neither Mint nor a distro version) and `review`. The block is added only when a task uses the language, so the Bash and Python prompts do not change. If the version to target differs between Mint releases, add a note to the `lang` table of each entry of `MINT_VERSIONS`.
- **Level 1, in the browser.** Danger patterns in `LANGUAGE_DANGER_PATTERNS` (and `INERT_LANGUAGE_PRINT` for output statements that only print), with cases in `tests/danger_corpus.js`, and a case in `analyzeBraceSyntax` if the browser can see syntax problems without running anything.
- **Level 2, the tools of the machine.** In `buildLintRunner`: how the language is recognized (extension and `--lang`), a case in `interp_run`, `code_kind` and `show_interp_output`, a `parse_*` function for its messages and, if it needs one, a message in `LINT_MESSAGES`. The row with its tool and packages comes from the profile (`lintPkgRows` reads `lintCmd`, or else `interpreter`, and `pkg`), so it is not written again. Add a test in `tests/test_lint_runner.js` that runs the real tool and a row in the table of [`docs/CI-INTEGRATION.md`](../docs/CI-INTEGRATION.md). The check never runs the script.
- **Deployment.** `syntaxCheckKind`, `buildScriptUpdateWrite` (nothing is replaced when the check fails, and a missing tool only warns), `computeDeploymentPlan`, `buildCronBlock`, `buildServiceUnitContent`, `buildDeploymentSteps` and `languageInstallAdvice`, plus a test in `tests/test_atomic_shell.py` that runs the installer in a real shell with the real tool. Scriptya takes the language unless its row says `scriptya: false`. For a compiled language Scriptya builds the program itself, so its source goes to the Scriptya folder and no task is scheduled (`languageBuiltByScriptya`).
- **Documentation.** The language in the tables and in the language count of `README.md` and `README.es.md`, in the lists of languages of the in-app Help (*Script language*, which `tests/test_integrity.py` checks, and *Notices*, which names the languages with a syntax check in the browser), every string it adds in both languages (see *Both languages*) and, if it needs a tool that CI does not install, its mention in *Running the tests* above.

## Writing a good change

- Every behavior change comes with a test that fails if the change is reverted. For delicate logic (security, parsing, deployment, the review loop) add a mutation to `tests/mutation_check.py` too.
- Generated installers stay ShellCheck-clean, write atomically and never run the script they install.
- Keep each pull request focused. Do unrelated cleanups in a separate one.
- When behavior, options or commands change, update both READMEs.
- Never put API keys, exported key files or personal data in code, tests, screenshots or logs.

## Opening a pull request

1. Run `bash tests/run-tests.sh` and make sure it passes.
2. CI also rejects whitespace errors in the last commit. Check it with `git show --check --oneline --no-renames HEAD`.
3. Open the pull request against `Filonux-Box` and fill in the template: what changed, why, and how you tested it.
4. The *Quality* workflow must be green before review.

## License

By contributing you agree that your work is distributed under the project license, the GNU General Public License v3.0 (GPLv3). See [`LICENSE.txt`](../LICENSE.txt).
