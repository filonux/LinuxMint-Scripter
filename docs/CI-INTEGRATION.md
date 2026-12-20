# Run the code analysis in CI

The **Analysis** button of LinuxMint Scripter works through a Bash script that the page generates, `scripter-lint.sh`. The same script checks the scripts of any repository in a CI job. It needs no installation: it downloads ShellCheck and Ruff from pinned releases, verifies their SHA-256 before it extracts or runs anything, and never modifies the files it checks.

## Get the runner

1. Open LinuxMint Scripter, press **Analysis** and then **Download scripter-lint.sh**.
2. Commit the file to the repository you want to check, for example as `ci/scripter-lint.sh`.

Run it from a terminal the same way: `bash ci/scripter-lint.sh scripts/`.

The file is generated in the language of the interface at that moment; only its messages change between English and Spanish. The tool versions and their SHA-256 values are written into the file, so a newer version of the program is the way to update them. `bash scripter-lint.sh --print-pins` lists them.

## What the job needs

- **Bash 4.4 or later.** With an older Bash the runner stops with exit code 3.
- **For ShellCheck and Ruff:** Linux on x86_64 or aarch64, `tar`, `sha256sum` and `curl` or `wget`, plus `xz` for the ShellCheck archive (a `.tar.xz`). On another platform, install the tools yourself and pass `--use-system`.
- **For every other language:** its own interpreter or compiler in the job (`luac` for Lua, `gcc` for C, `g++` for C++ and `javac` for Java, which means a JDK and not only a JRE). A missing one is reported with the package to install and ends with exit code 3.

## What it checks

| Language | Recognized by | Checked with |
| --- | --- | --- |
| Bash and sh | `.sh` `.bash` `.dash` `.ksh` `.bats`, or a `sh`, `bash`, `dash`, `ksh` or `busybox` shebang | ShellCheck 0.11.0 |
| Python | `.py` `.pyi` `.pyw`, or a `python` or `pypy` shebang | Ruff 0.17.4 with `--isolated --select E4,E7,E9,F` |
| JavaScript | `.js` `.mjs` `.cjs`, or a `node` shebang | `node --check` |
| TypeScript | `.ts` `.mts` `.cts` | Node.js 22.13 or later, which strips the types and reports syntax errors |
| Go | `.go` | `go vet` |
| PHP | `.php` `.phtml`, or a `php` shebang | `php -l` |
| Perl | `.pl` `.pm`, or a `perl` shebang | `perl -c`, only with `--allow-perl-c` |
| Ruby | `.rb` `.rake`, or a `ruby` shebang | `ruby -wc` |
| Rust | `.rs` | `rustc --edition 2021 --emit=metadata`, which generates and links no code |
| Lua | `.lua`, or a `lua` shebang | `luac -p`, which only parses the file and refuses a precompiled chunk |
| C | `.c` | `gcc -std=gnu17 -fsyntax-only -Wall -Wextra -Wno-unused-parameter`, which generates no code |
| C++ | `.cpp` `.cc` `.cxx` | `g++ -std=gnu++20 -fsyntax-only`, with the same warnings |
| Java | `.java` | `javac -proc:none -Xlint:all,-serial` on a private copy of the file, which runs no class |

The language comes from the extension and, when that tells nothing, from the shebang. A header (`.h`, `.hpp`, `.hh`, `.hxx`) is not recognized by itself, because it lacks what the file that includes it declares: it is checked only when `--lang c` or `--lang cpp` names it.

- **Walking a folder** skips every file whose name has an extension that is not in the table, even if it starts with a shebang. A file without an extension is taken only when its shebang names a supported language. A `.ts` file with a NUL byte in its first 4 KB is skipped too: video in MPEG transport stream format uses the same extension.
- **A file named on the command line** is read the same way, except that an unknown extension does not exclude it. If its language still cannot be told, that is an error (exit code 2) unless you pass `--lang`.

The checked file is never run, with one exception: `perl -c` executes the `BEGIN` blocks and `use` lines of a Perl script, so Perl is analyzed only when you pass `--allow-perl-c`. Use it only on code you trust.

## Options

```text
bash scripter-lint.sh [options] [--] FILE_OR_FOLDER...
```

| Option | Effect |
| --- | --- |
| `--lang LANG` | Treat every file as `bash`, `sh`, `python`, `javascript`, `typescript`, `go`, `php`, `perl`, `ruby`, `rust`, `lua`, `c`, `cpp` or `java` (also `py`, `js`, `ts`, `pl`, `rb`, `rs`, `c++`). In a folder, only files of that language are taken. |
| `--shell SHELL` | Shell dialect for ShellCheck: `sh`, `bash`, `dash`, `ksh` or `busybox`. By default: `--lang sh` or `bash`, else the shebang, else a `# shellcheck shell=` directive in the file, else the extension (`.dash`, `.ksh`), else `bash`. |
| `--severity LEVEL` | Lowest severity shown: `error`, `warning`, `info` or `style` (default). It applies to ShellCheck and to the interpreters, which only have `error` and `warning`; Ruff has no levels and always reports everything. |
| `--format FORMAT` | `text` (default), `concise`, `json` or `github`. |
| `--project-config` | Use the project's own settings (`.shellcheckrc`, `SHELLCHECK_OPTS`, `pyproject.toml`, `ruff.toml`) instead of the fixed rule set. |
| `--allow-perl-c` | Let `perl -c` run. |
| `--check` | Only make sure the tools are available and show their versions: ShellCheck and Ruff, or only the tool that `--lang` names (the interpreters are checked only that way). |
| `--use-system` | Use a tool found in `PATH` when it is not in the cache; a different version is reported. |
| `--offline` | Never download anything. |
| `--install-dir DIR` | Folder where the tools are cached (default `~/.cache/linuxmint-scripter/tools`, or under `$XDG_CACHE_HOME` when it is set). |
| `--mirror BASE` | Download from `BASE` (`https://…`, or `http://…` for an internal server) instead of `https://github.com`. The SHA-256 still has to match. |
| `--print-pins` | List the pinned tools, platforms, SHA-256 values and addresses, then stop. |
| `-q`, `--quiet` | Print nothing; only the exit code. |
| `-h`, `--help` | Show the help. |

An option that takes a value also accepts the `--option=value` form, and `--` ends the options.

## Output formats

- **`text`** is the readable report of each tool, followed by a summary.
- **`concise`** prints one line per finding, with the file, the line and, when the tool gives one, the column.
- **`github`** prints GitHub Actions workflow commands, one per finding, so the findings appear as annotations on the changed lines:

  ```text
  ::error file=demo/bad.sh,line=2,col=10,title=SC2045::Iterating over ls output is fragile. Use globs.
  ::error title=ruff (F401),file=demo/bad.py,line=1,col=8,endLine=1,endColumn=10::demo/bad.py:1:8: F401 `os` imported but unused%0A  help: Remove unused import: `os`
  ::error file=demo/bad.js,line=1,title=node::missing ) after argument list
  ```

  ShellCheck `info` and `style` findings become `notice`; the other levels keep their name. File names are printed as given on the command line, with a leading `./` removed: run the job from the repository root and pass paths relative to it, so each annotation lands on its file.
- **`json`** prints one JSON array (`[]` when there is nothing to report). Each finding keeps the shape its tool gives it: ShellCheck's JSON, Ruff's JSON, and for the interpreters `{"file", "line", "column", "level", "tool", "message"}`, with `null` where the tool gives no position.

With `json` and `github` the summary goes to standard error, so standard output holds only the findings.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Clean. |
| `1` | There are findings. |
| `2` | Bad usage or input: an unknown option or value, a path that does not exist or cannot be read, a file whose language cannot be told, or no supported file in the given paths. |
| `3` | A tool is unavailable or failed: a download refused or with a wrong SHA-256, a missing interpreter, a Bash older than 4.4, Perl without `--allow-perl-c`, or a tool that crashed on a file. |

When more than one applies, the highest wins. In a job, `1` is a finding to fix and `3` is a problem of the job itself, such as a missing interpreter or no network.

## GitHub Actions

```yaml
name: Scripts

on:
  push:
  pull_request:

permissions:
  contents: read

jobs:
  analysis:
    name: Analyze scripts
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false

      - name: Analyze the scripts
        run: bash ci/scripter-lint.sh --format github --severity warning scripts/
```

The hosted runner has `curl`, `tar`, `sha256sum` and `xz`. If the step ends with exit code 3 because an interpreter is missing, install it with `apt-get` or a setup action before this step.

## GitLab CI

```yaml
analyze-scripts:
  image: ubuntu:24.04
  timeout: 15 minutes
  before_script:
    - apt-get update -qq
    - apt-get install -y -qq --no-install-recommends ca-certificates curl xz-utils
  script:
    - bash ci/scripter-lint.sh --install-dir "$CI_PROJECT_DIR/.tools" --format concise --severity warning scripts/
  cache:
    key: scripter-lint-tools
    paths:
      - .tools/
```

GitLab only caches paths inside the project, so `--install-dir` points there. Keep that folder outside the paths you analyze.

## Caching and offline use

A tool is looked up in this order: the cache folder, then `PATH` when `--use-system` is given, then the pinned download (unless `--offline`). The cache holds `<tool>/<version>/<tool>`; Go also keeps its build cache and its state there, in `go-build` and `go-state`. A cached tool is used only if it is a regular file (not a link) owned by the current user, not writable by group or others (and the same for its folder), and it reports the pinned version; otherwise it is downloaded again. To avoid downloading on every run, restore the `--install-dir` folder with the cache of your CI. With neither `XDG_CACHE_HOME` nor `HOME` set there is no default cache folder, so pass `--install-dir`.

For a network that cannot reach `github.com`, put the release archives on an internal server under the paths that `--print-pins --mirror https://your-server` shows and pass `--mirror https://your-server`. The SHA-256 is checked in the same way.

## Limits

- **A file is analyzed on its own.** Go and Rust files are checked as stand-alone programs, so a file that belongs to a Go package or a Rust crate reports errors about the names that its sibling files define, and any import from outside the standard library is an error (Go runs with the local toolchain and no network). Analyze the whole project with its own build or `go vet ./...` instead, and use this runner for stand-alone scripts. The same holds for C, C++ and Java: a C or C++ file sees the system headers and those next to it, so an `#include` of a library that is not installed is an error; a Java file is compiled alone, with an empty class path, so a class of a sibling file or a library outside the JDK is an error.
- **gcc and g++ get 1 GiB of virtual memory per process,** or the limit the job already has when it is lower. A source that needs more (an `#include` that never ends, for example) stops with an `out of memory` finding instead of filling the machine.
- **There is no time limit on a check.** The runner does not stop a check that hangs; set the timeout of the job (`timeout-minutes` in GitHub Actions, `timeout` in GitLab CI). Only the download of a tool is bounded: with `curl`, 900 seconds and 200 MiB; with `wget`, a 30-second network timeout and no size limit.
- **A folder walk leaves out only `.git`, `node_modules`, `.venv`, `venv` and `__pycache__`.** Folders such as `target` or `vendor` are walked, so name the folders you want to check instead of the repository root. The walk does not follow symbolic links: a link to a folder, or a link to a file inside a folder, is left out. Name a linked file directly to analyze it.
- **The rule set is fixed.** ShellCheck runs with `--norc` and Ruff with `--isolated --select E4,E7,E9,F`, and `SHELLCHECK_OPTS` is ignored, so the results do not depend on files or variables of the job (`NODE_OPTIONS`, `RUBYOPT`, `RUBYLIB`, `PERL5OPT`, `PHPRC` and `PHP_INI_SCAN_DIR` are cleared for the same reason, and so are the variables that make gcc, g++ or the JVM add include folders, programs or options, such as `CPATH`, `COMPILER_PATH`, `JAVA_TOOL_OPTIONS` and `CLASSPATH`). `--project-config` uses the project's own settings instead.
- **HTML is not analyzed.** A `.html` file is skipped when a folder is walked, and one named on the command line is refused with exit code 2 because its language cannot be told.
