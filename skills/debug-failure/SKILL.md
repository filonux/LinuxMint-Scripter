---
name: debug-failure
description: Use when the person ran the script and it failed with an error or an exit code, even if they only say it does not work. Not for a script that has not been run.
metadata:
  title: Debug a failure
  group: review
  tools: script.find script.patch script.undo scan.run
---

## Goal
Trace the failure to one command and leave the change in the editor, ready to run again.

## Steps
1. Get the exit code and the last error lines from the person. Done when: both are in the chat.
2. Find the command the output names with `script.find`: query that text, context 5. Done when: the result gives its line and context.
3. Change only that command with `script.patch`, one edit. Done when: the result gives applied.
4. Scan it with `scan.run`. Done when: the result gives a count.
5. Ask the person to run it again and paste the exit code and output. Done when: both are in the chat.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The cause is line N | `script.find` gives line N | the line number the error printed |
| It is fixed | the new output shows exit code 0 | `script.patch` applied |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `script.find` gives count 0: ask for the script that ran.
- The output names a missing package or permission: give the command that fixes the machine and patch nothing.
- The new output repeats the failure, or `scan.run` flags a changed line: call `script.undo` once and return to step 2; at the third change name the three and stop.

## Output
Cause: the command, its line and why it failed.
Change: the lines before and after.
Fixed: yes when the new output shows exit code 0, else waiting.

## Traps
- A code block in the reply replaces the script in the editor: quote lines as `L12`.
