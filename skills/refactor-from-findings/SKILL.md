---
name: refactor-from-findings
description: Use when the person wants the code of the script to read better with the same behaviour, even if they only say tidy it up, clean it or apply the deferred findings. Not for fixing defects or adding comments.
metadata:
  title: Refactor from findings
  group: review
  tools: script.get script.find script.patch script.undo review.lint_save_preview review.lint_save review.lint_show
---

## Goal
Leave the script with the named findings resolved and the analysis result unchanged.

## Steps
1. Read the script with `script.get`. Done when: the result gives a fingerprint.
2. Preview the analysis files with `review.lint_save_preview`, then download them with `review.lint_save` and that fingerprint. Done when: the result says downloaded.
3. Ask the person to run the command and paste the output; show it with `review.lint_show` and output. Done when: the result gives recognised true.
4. Find the line of each finding with `script.find` and query: the Deferred lines of the last report, or those the person names. Done when: the result gives each line.
5. Apply every change in one `script.patch` call, with edits and the fingerprint of step 1 as expected_fingerprint. Done when: the result gives applied.
6. Repeat steps 2 and 3 on the patched script. Done when: the result gives recognised true.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The behaviour is the same | both analysis results hold the same codes and total | the patch you wrote |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `review.lint_save` opens a card: wait for the person.
- `review.lint_show` gives recognised false: say the output was not read.
- The second result has other codes or another total: call `script.undo` once.

## Output
Verdict: what the person should do next, in one line.
Changed: each edit and the finding it resolves.
Analysis: codes and total before and after.
Not reviewed: what was set aside.

## Traps
- `script.patch` applies edits from the bottom up: number every line as read.
