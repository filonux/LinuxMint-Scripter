## What changed

<!-- Describe the change and why it is needed. Link the issue it closes, for example "Closes #123". -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Interface text or translation (Spanish or English)
- [ ] Danger detector case (`tests/danger_corpus.js`)
- [ ] Documentation
- [ ] Tests, CI or tooling
- [ ] Breaking change (existing behavior, saved settings or exported key files stop working)

## How it was tested

<!-- Steps you followed. Add the browser and version, and the model provider if it matters. -->

1.
2.

## Checklist

- [ ] `bash tests/run-tests.sh` passes.
- [ ] `git show --check --oneline --no-renames HEAD` reports no whitespace errors (CI rejects them).
- [ ] Every behavior change has a test that fails if the change is reverted.
- [ ] New user-visible text has Spanish and English entries and was checked in both languages.
- [ ] CSS changes keep `python3 tests/aesthetic_score.py` at 95/100 or above.
- [ ] Added, removed or renamed controls are reflected in `tests/agent_parity.json`.
- [ ] `README.md` and `README.es.md` are updated if behavior, options or commands changed.
- [ ] Code, comments and commit messages are in English.
- [ ] No API keys, exported key files or personal data in code, tests, screenshots or logs.

<!-- Tick only what applies; for anything you skip, say why in the description. -->
