---
name: new-script
description: Use when the person wants a script that does not exist yet, written and ready to save, even if they only describe the job. Not for changing the script in the editor.
metadata:
  title: New script
  group: create
  tools: script.get script.tab scan.run script.save_preview script.save
---

## Goal
Leave one new script in the editor, scanned and saved as a file.

## Steps
1. Read the editor with `script.get`. Done when: the result gives the language and `code`.
2. If `code` is not blank, open a tab with `script.tab` and action open. Done when: the result marks the new tab active.
3. Write one code block whose header has a `Name:` line (the file name) and a `Description:` line, then read its first 3 lines with `script.get`. Done when: the result returns them.
4. Scan it with `scan.run`. Done when: the result gives a count.
5. Preview it with `script.save_preview` and no name. Done when: the result gives a fingerprint.
6. Save it with `script.save`, no name and that fingerprint. Done when: the result says downloaded.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| It is in the editor | `script.get` shows its first lines | the code block |
| It has no dangerous pattern | `scan.run`, count 0 | reading the code |
| It is saved | `script.save`, downloaded | the preview |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `script.tab` reports every tab taken: ask the person to close one.
- `script.save` opens a card: wait for the person.

## Output
Script: file name, language, lines.
Scan: count and the line of each finding.
Saved: yes, or waiting for the person.

## Traps
- The code of a reply reaches the editor before its action blocks run: step 2 goes in a reply of its own, steps 3 to 5 in one.
