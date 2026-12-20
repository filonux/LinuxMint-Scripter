---
name: deploy-scriptya
description: Use when the person wants the script in the editor put in the menu of Scriptya, with or without a scheduled task, even if they only say install it, deploy it or add it to my scripts. Not for installing outside Scriptya's folder.
metadata:
  title: Deploy to Scriptya
  group: ship
  tools: scan.run scriptya.deploy_preview scriptya.deploy
---

## Goal
Download the installer for Scriptya's folder and give the command that runs it.

## Steps
1. Scan with `scan.run`. Done when: the result gives a count.
2. Preview with `scriptya.deploy_preview`, task none, cron, service or timer as asked. Done when: the result gives header, launch, path and a fingerprint.
3. Download with `scriptya.deploy`, the same options and that fingerprint. Done when: the result says downloaded and gives run.
4. Ask the person to run that command and paste the output. Done when: the output is pasted.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| It is downloaded | `scriptya.deploy` says downloaded | the preview |
| It is installed | the installer output, pasted without an error | the download |
| It runs | its output, pasted with the exit code | the installer output |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to deploy.
- `scriptya.deploy` opens a card: wait for the person.

## Output
Script: path and task.
Menu: each key and value of `header`.
Scan: count and each finding's line.
Next: the command of `run`, or the installer output pasted.

## Traps
- `scriptya.deploy_preview` and `scriptya.deploy` take no scope and no scriptya; path starts with `${SCRIPTYA_SCRIPTS_DIR}/`.
- An option the task does not use is refused, `restart` false included; the error names the tasks that take it.
- DESCRIPTION in `header` comes from the comment of the script, never the chat.
- A Rust, C or C++ script goes in as source with task none only.
- `api_run` of `launch`: `terminal-required` means only Scriptya's menu opens it; `confirm-required`, the person must agree first.
