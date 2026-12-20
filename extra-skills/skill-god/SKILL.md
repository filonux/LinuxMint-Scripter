---
name: skill-god
description: Use when the person wants a skill written for the script they are developing, even if they only say what the script does. Not for changing the script itself.
metadata:
  title: Skill for my script
  group: create
  tools: script.get scan.run app.describe script.save_preview script.save
---

## Goal
Leave one SKILL.md written for the script in the editor, saved.

## Steps
1. Read the editor with `script.get`. Done when: the result gives `code`.
2. Scan it with `scan.run`. Done when: the result gives a count and the line of each finding.
3. Read the tools it will cite with `app.describe` and a domain. Done when: the result lists each tool.
4. Write one code block headed markdown SKILL.md: front matter and the six sections of this skill. Done when: the reply holds that block alone.
5. Preview it with `script.save_preview` and no name. Done when: the result gives a fingerprint.
6. Save it with `script.save`, no name and that fingerprint. Done when: the result says downloaded.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| It fits this script | `script.get` and `scan.run` results | a guess about the script |
| Its tools exist | `app.describe` names each | remembering names |
| It is saved | `script.save`, downloaded | the preview |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- `script.get` gives a blank `code`: ask the person for the script.
- `script.save` opens a card: wait for the person.

## Output
Skill: name, group, tools.
Grounded in: the lines its Traps rely on.
Saved: yes, or waiting for the person.

## Traps
- The description opens with Use when, closes with Not for and never says how.
- Each step ends with Done when: and a result; each tool it cites sits in backticks and in its metadata, none one only the person runs.
- The body has 260 words or fewer and no code fence.
