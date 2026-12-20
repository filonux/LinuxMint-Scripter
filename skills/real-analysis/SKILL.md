---
name: real-analysis
description: Use when the person wants the script checked with the real analysis tools on their machine, even if they only say lint it, run ShellCheck or check the syntax. Not for a review by the model.
metadata:
  title: Real analysis
  group: review
  tools: script.get review.shellcheck review.lint_save_preview review.lint_save review.lint_show
---

## Goal
Show the findings of the real analyser for the script as it is in the editor.

## Steps
1. Read the script with `script.get`. Done when: the result gives a fingerprint.
2. Preview the files with `review.lint_save_preview`. Done when: the result gives the command and a fingerprint.
3. Download them with `review.lint_save` and that fingerprint. Done when: the result says downloaded.
4. Ask the person to run the command and paste the output. Done when: the output is in the chat.
5. Show it with `review.lint_show` and output. Done when: the result gives shown and the findings.
6. Read the script again with `script.get`. Done when: its fingerprint equals the first one.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The script was analysed | `review.lint_show` with recognised true | the download |
| The script is clean | `review.lint_show` with clean true | an empty paste |
| The lines are of this script | both `script.get` fingerprints are equal | the first `script.get` alone |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `review.lint_save` opens a card: wait for the person.
- `review.lint_show` gives recognised false: say the output was not read.

## Output
Tool: name and command.
Findings: line, severity, code and message of each, in the order of the result; none until the output is pasted.
Total: count, and whether the result is truncated.

## Traps
- `review.shellcheck` and `review.lint_save` run nothing: the person runs the command.
- An action block holds 20000 characters at most: a longer output goes in with the Show in the chat button of the Analysis dialog.
