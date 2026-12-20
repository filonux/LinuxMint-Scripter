---
name: document-script
description: Use when the person wants a header and comments added to the script in the editor with its behaviour unchanged, even if they only say comment it, add docs or explain it in the file. Not for changing what it does.
metadata:
  title: Document script
  group: create
  tools: script.get script.find script.patch script.undo
---

## Goal
Leave the script with a header and comments, and its code lines as they were.

## Steps
1. Read the script with `script.get`. Done when: the result gives the language and the line count.
2. List its code lines with `script.find`: regex true, limit 100 and a query for lines that are neither blank nor comments (`^[ \t]*[^#\s]` for # comments); while truncated is true, ask again with offset set to next_offset. Done when: the last result has truncated false.
3. Add with `script.patch` and edits a header (Name, Description, Usage) below the shebang, repeating the shebang as it was, and a comment on the blank line above each block that needs one. Done when: the result gives applied.
4. Count the code lines again with `script.find`, the same query and limit 1. Done when: its count equals the first.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The code is unchanged | both `script.find` counts are equal | the patch you wrote |
| The comments are in | `script.patch` gives applied | the text you wrote |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to document.
- The counts differ: call `script.undo` once and say so.

## Output
Header: the lines added at the top.
Comments: how many were added.
Code lines: count before and after.

## Traps
- A code block in the reply goes to the editor and replaces the script: send every comment through `script.patch`.
- `script.patch` replaces whole lines by number: take each number from `script.find`, not from counting by eye.
