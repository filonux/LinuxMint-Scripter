---
name: generate-skill
description: Use when the person wants a new skill skeleton from the generator in the editor, even if they only give the skill name. Not for writing the skill text.
metadata:
  title: Start a skill
  group: create
  tools: script.get script.find scan.run
---

## Goal
Leave the generator checked and one command ready for the person to run.

## Steps
1. Read the editor with `script.get`. Done when: the result gives `code`.
2. Find the name check with `script.find` and the text `a-z0-9`. Done when: the result gives a line.
3. Scan the generator with `scan.run`. Done when: the result gives a count.
4. Write one line, `bash generate-skill.sh NAME GROUP`, with the name and group of the person. Done when: the reply holds that line.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| The name is valid | `script.find` gives the check line | the look of the name |
| The generator is safe to run | `scan.run`, count 0 | reading the code |
| The folder is new | the `ls` output the person pasted | a guess |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `script.get` gives a blank `code`: ask the person for the generator.
- `scan.run` reports findings: list each line and wait.

## Output
Command: the line to run.
Name check: the line `script.find` gave.
Scan: count and the line of each finding.

## Traps
- The generator exits 2 for a name outside a-z, 0-9 and single hyphens, and 3 when the folder exists: it never overwrites.
- Without a second argument the group is create; the known groups are create, review, ship, remember and other.
