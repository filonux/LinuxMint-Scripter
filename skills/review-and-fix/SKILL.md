---
name: review-and-fix
description: Use when the person wants the defects of the script in the editor fixed, even if they only say fix it, correct it or make it safe. Not for a report alone or for a change that keeps the behaviour.
metadata:
  title: Review and fix
  group: review
  tools: script.get scan.run review.run script.tab script.undo
---

## Goal
Leave the script in the editor with its defects fixed, and the scan before and after.

## Steps
1. Read the script with `script.get`. Done when: the result gives a fingerprint.
2. Scan it with `scan.run`. Done when: the result gives a count.
3. Review it with `review.run`. Done when: the result gives a reply.
4. List the tabs with `script.tab` and action list. Done when: the result gives each tab's fingerprint and the tab in front.
5. Scan it again with `scan.run`. Done when: the result gives a count.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The script changed | no tab holds the fingerprint of step 1 | the reply of `review.run` |
| A pattern is gone | the second scan lacks its line | the reply of `review.run` |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to review.
- A tab not in front holds the fingerprint of step 1: the pass went to a tab of its own; name both tabs.
- The second scan count is higher than the first: show the new lines and offer `script.undo`.

## Output
Verdict: what the person should do next, in one line.
Fixed: what changed and why, high first.
Scan: count before and after.
Deferred: one line for each low finding left open.
Not reviewed: what was set aside.

## Traps
- `review.run` with passes saves that number in Settings: give passes only when the person names a number.
- Each pass that changes the script is one undo step: `script.undo` returns to where the pass started.
