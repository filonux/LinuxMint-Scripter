#!/usr/bin/env bash
set -u -o pipefail

ROOT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
cd "$ROOT_DIR"

# No .gitignore in the repository: no suite may leave a __pycache__ folder
export PYTHONDONTWRITEBYTECODE=1

failures=0
run(){
  printf '\n==> %s\n' "$*"
  "$@" || failures=$((failures + 1))
}

run python3 tests/test_integrity.py
run python3 tests/test_quality.py
run python3 tests/test_i18n.py
run python3 tests/test_security.py
run python3 tests/browser_smoke.py
run node tests/test_danger_corpus.js
run node tests/test_robustness.js
run node tests/test_review.js
run node tests/test_review_e2e.js
run node tests/test_context.js
run python3 tests/test_atomic_shell.py
run python3 tests/test_aesthetics.py
run python3 tests/test_workflows.py
run python3 tests/test_agent_parity.py
run python3 tests/test_skills.py
run node tests/test_lint_runner.js
run node tests/test_devlog_e2e.js
run node tests/test_scriptya_devlog_e2e.js
run bash -n tests/run-tests.sh

for js in tests/test_helpers.js tests/test_core.js tests/test_functionality.js tests/test_browser.js tests/test_review.js tests/review_fixtures.js tests/review_harness.js tests/test_review_e2e.js tests/test_context.js tests/test_danger_corpus.js tests/danger_corpus.js tests/test_lint_runner.js tests/test_devlog_e2e.js tests/test_scriptya_devlog_e2e.js tests/test_robustness.js tests/test_ui_jsdom.js tests/test_layout_browser.js; do
  run node --check "$js"
done

run node tests/test_core.js
run node tests/test_functionality.js
run node tests/test_browser.js

if ((failures == 0)); then
  echo
  echo "ALL TEST SUITES PASSED"
  exit 0
fi

echo
echo "TEST SUITES FAILED: $failures suite(s) reported errors"
exit 1
