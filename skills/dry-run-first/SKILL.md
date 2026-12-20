---
name: dry-run-first
description: Use when the person wants to see what the Bash script in the editor would do to their files before it runs for real, even if they only say dry run, preview it or show what it would delete. Not for a script that already failed.
metadata:
  title: Dry run first
  group: ship
  tools: script.get scan.run script.find script.patch script.undo
---

## Goal
Leave the script with a `--dry-run` mode and its output judged against the named files.

## Steps
1. Read the script with `script.get`. Done when: the result gives the code.
2. List the lines that change files with `scan.run` and with `script.find`, regex true and the query `^[ \t]*(sudo )?(rm|mv|cp|ln|mkdir|chmod|chown|tee)[ \t]`. Done when: both results give their lines.
3. Patch with `script.patch`: a `--dry-run` flag, a `run` function that prints its arguments under the flag and runs them otherwise, and `run ` before each line of step 2. Done when: the result gives applied.
4. Find them again with `script.find`, regex true and the query `^[ \t]*run[ \t]`. Done when: the result lists each wrapped line.
5. Ask the person for the files that may change and the output of `--dry-run`. Done when: both are in the chat.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| A line is wrapped | step 4 lists it | a second `scan.run` |
| It stays in the named files | the pasted output | exit code 0 |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to preview.
- The output is a syntax error: call `script.undo` once.

## Output
Wrapped: how many lines.
Not wrapped: each line that still changes files.
Preview: each output line, inside or outside the named files.
Next: the real run, or the lines to change.

## Traps
- A code block in the reply replaces the script in the editor: quote lines as `L12`.
