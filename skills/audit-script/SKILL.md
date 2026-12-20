---
name: audit-script
description: Use when the person wants a report on the script in the editor and nothing may change, even if they only say review, check or look it over. Not for fixing it.
metadata:
  title: Full audit
  group: review
  tools: script.get script.find scan.run
---

## Goal
Report what the script holds, by line and severity, and leave it unchanged.

## Steps
1. Read the script with `script.get`. Done when: the result gives a fingerprint.
2. Scan it with `scan.run`. Done when: the result gives a count and the line of each finding.
3. Find the line of each defect the scan did not report with `script.find`, query and regex true. Done when: the result gives the line of each match.
4. Read the script again with `script.get`. Done when: its fingerprint equals the first one.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The script is unchanged | both `script.get` fingerprints are equal | no edit was made |
| A finding is at line N | `script.find` or `scan.run` gives line N | counting by eye |
| No dangerous pattern | `scan.run`, count 0 | reading the code |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to audit.
- The fingerprints differ: say the script changed during the audit.

## Output
Verdict: what the person should do next, in one line.
Findings: line, severity and reason of each, high first. High: work or data lost, access opened or the script stops. Medium: a possible case gives a wrong result.
Deferred: one line for each low finding (readability, style).
Not reviewed: what was set aside.

## Traps
- A code block in the reply goes to the editor: quote lines as `L12`.
- `script.get` with from_line and to_line returns 400 lines at most; its fingerprint describes the whole script.
