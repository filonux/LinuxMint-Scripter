#!/usr/bin/env python3
"""Contract for .github/workflows/*.yml (standard library only) plus actionlint when available."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / '.github' / 'workflows'

USES_RE = re.compile(r'^\s*(?:-\s+)?uses:\s*(\S+)(.*)$')
PINNED_RE = re.compile(r'^[\w.-]+/[\w.-]+(?:/[\w./-]+)?@[0-9a-f]{40}$')
VERSION_COMMENT_RE = re.compile(r'^\s+#\s*v\d+(?:\.\d+){0,2}\b')
RUN_RE = re.compile(r'^(\s*)(?:-\s+)?run:\s*(.*)$')


def run_block_lines(lines: list[str]):
    """Yield (line number, text) for every line that belongs to a `run:` script."""
    index = 0
    while index < len(lines):
        match = RUN_RE.match(lines[index])
        if not match:
            index += 1
            continue
        indent, rest = len(match.group(1)), match.group(2).strip()
        if rest and not rest.startswith(('|', '>')):
            yield index + 1, rest
            index += 1
            continue
        index += 1
        while index < len(lines):
            body = lines[index]
            if body.strip() and len(body) - len(body.lstrip()) <= indent:
                break
            yield index + 1, body
            index += 1


def check_workflow_text(name: str, text: str) -> list[str]:
    problems: list[str] = []
    lines = text.splitlines()
    if '\t' in text:
        problems.append(f'{name}: tab characters are not allowed in YAML')
    if not re.search(r'^permissions:\s*$', text, re.M):
        problems.append(f'{name}: top-level permissions block missing')
    if not re.search(r'^  contents:\s*read\s*$', text, re.M):
        problems.append(f'{name}: permissions must grant contents: read')
    if re.search(r':\s*write\b', text):
        problems.append(f'{name}: write permissions are not allowed')
    runners = re.findall(r'^\s*runs-on:\s*(\S+)', text, re.M)
    if not runners or any(value != 'ubuntu-24.04' for value in runners):
        problems.append(f'{name}: every job must run on ubuntu-24.04, found {runners}')
    if len(re.findall(r'^\s*timeout-minutes:\s*\d+\s*$', text, re.M)) != len(runners):
        problems.append(f'{name}: every job needs timeout-minutes')
    if re.search(r'^\s*pull_request_target\s*:', text, re.M):
        problems.append(f'{name}: pull_request_target is not allowed')
    for number, line in enumerate(lines, 1):
        match = USES_RE.match(line)
        if not match:
            continue
        action, tail = match.groups()
        if action.startswith('./'):
            continue
        if not PINNED_RE.match(action):
            problems.append(f'{name}:{number}: action is not pinned to a 40-hex commit SHA: {action}')
        elif not VERSION_COMMENT_RE.match(tail):
            problems.append(f'{name}:{number}: pinned action needs a trailing "# vX.Y.Z" comment')
        if action.startswith('actions/checkout@') and 'persist-credentials: false' not in '\n'.join(lines[number:number + 3]):
            problems.append(f'{name}:{number}: actions/checkout must set persist-credentials: false')
    for number, body in run_block_lines(lines):
        if '${{' in body:
            problems.append(f'{name}:{number}: expressions inside run scripts are not allowed (pass values through env)')
    return problems


def check_quality_workflow(name: str, text: str) -> list[str]:
    problems = check_workflow_text(name, text)
    for trigger in ('push:', 'pull_request:', 'workflow_dispatch:'):
        if not re.search(rf'^  {re.escape(trigger)}', text, re.M):
            problems.append(f'{name}: missing trigger {trigger}')
    if 'bash tests/run-tests.sh' not in text:
        problems.append(f'{name}: must run the same suite as local development (bash tests/run-tests.sh)')
    for tool in ('SHELLCHECK', 'RUFF', 'ACTIONLINT'):
        if not re.search(rf'^\s+{tool}_VERSION:\s*\d+\.\d+\.\d+\s*$', text, re.M):
            problems.append(f'{name}: {tool}_VERSION must be an exact version')
        if not re.search(rf'^\s+{tool}_SHA256:\s*[0-9a-f]{{64}}\s*$', text, re.M):
            problems.append(f'{name}: {tool}_SHA256 must be a 64-hex digest')
        if f'${tool}_SHA256' not in text or 'sha256sum --check' not in text:
            problems.append(f'{name}: {tool} download must be verified with sha256sum --check')
        if f'REQUIRE_{tool}: "1"' not in text:
            problems.append(f'{name}: CI must require {tool} (REQUIRE_{tool}="1")')
    if 'REQUIRE_INTERPRETERS: "1"' not in text:
        problems.append(f'{name}: CI must require the interpreters (REQUIRE_INTERPRETERS="1")')
    if not re.search(r'node:\s*\[[^\]]*"22"[^\]]*\]', text):
        problems.append(f'{name}: Node matrix must include the 22 LTS line')
    problems += check_ui_job(name, text)
    if 'python3 tests/mutation_check.py --anchors' not in text:
        problems.append(f'{name}: CI must check the mutation anchors (python3 tests/mutation_check.py --anchors)')
    return problems


def check_ui_job(name: str, text: str) -> list[str]:
    """The interface tests (test_ui_jsdom.js) need jsdom, which is installed outside the repository and pinned by integrity."""
    problems: list[str] = []
    if not re.search(r'^\s+JSDOM_VERSION:\s*\d+\.\d+\.\d+\s*$', text, re.M):
        problems.append(f'{name}: JSDOM_VERSION must be an exact version')
    if not re.search(r'^\s+JSDOM_INTEGRITY:\s*sha512-[A-Za-z0-9+/]{86}==\s*$', text, re.M):
        problems.append(f'{name}: JSDOM_INTEGRITY must be an sha512 integrity value')
    if not re.search(r'^\s+JSDOM_BEFORE:\s*\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\s*$', text, re.M):
        problems.append(f'{name}: JSDOM_BEFORE must be a fixed UTC date')
    if '--ignore-scripts' not in text:
        problems.append(f'{name}: jsdom must be installed with --ignore-scripts')
    if 'UI_FILTER: ${{ matrix.filter }}' not in text or 'node tests/test_ui_jsdom.js' not in text:
        problems.append(f'{name}: the interface tests must run test_ui_jsdom.js once per matrix filter')
    filters = re.findall(r'^\s+filter:\s*\'([^\']+)\'\s*$', text, re.M)
    if len(filters) != 9:
        problems.append(f'{name}: the interface tests run in nine groups, found {len(filters)} filters')
    for pattern in filters:
        try:
            re.compile(pattern)
        except re.error as exc:
            problems.append(f'{name}: invalid filter {pattern}: {exc}')
    return problems


GOOD_FIXTURE = '''name: Fixture
on:
  push:
  pull_request:
permissions:
  contents: read
jobs:
  one:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Echo
        run: |
          echo "$HOME"
'''
BAD_FIXTURES = {
    'unpinned action': GOOD_FIXTURE.replace('3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1', 'v7'),
    'missing version comment': GOOD_FIXTURE.replace(' # v7.0.1', ''),
    'floating runner': GOOD_FIXTURE.replace('ubuntu-24.04', 'ubuntu-latest'),
    'missing timeout': GOOD_FIXTURE.replace('    timeout-minutes: 5\n', ''),
    'write permission': GOOD_FIXTURE.replace('contents: read', 'contents: write'),
    'credentials persisted': GOOD_FIXTURE.replace('persist-credentials: false', 'fetch-depth: 1'),
    'expression in run': GOOD_FIXTURE.replace('echo "$HOME"', 'echo "${{ github.event.pull_request.title }}"'),
    'tabs': GOOD_FIXTURE.replace('  one:', '\tone:'),
}


def self_test() -> None:
    assert check_workflow_text('good', GOOD_FIXTURE) == [], check_workflow_text('good', GOOD_FIXTURE)
    for label, fixture in BAD_FIXTURES.items():
        assert check_workflow_text(label, fixture), f'validator did not reject: {label}'


def quality_mutations_escape(text: str) -> list[str]:
    """The quality contract must reject a quality.yml that drops a required tool, the jsdom pin or a group of interface tests."""
    mutations = {
        'Ruff not required': text.replace('REQUIRE_RUFF: "1"', 'REQUIRE_RUFF: "0"'),
        'interpreters not required': text.replace('REQUIRE_INTERPRETERS: "1"', 'REQUIRE_INTERPRETERS: "0"'),
        'jsdom not pinned by integrity': re.sub(r'JSDOM_INTEGRITY: \S+', 'JSDOM_INTEGRITY: latest', text),
        'jsdom scripts allowed': text.replace('--ignore-scripts', ''),
        'mutation anchors not checked': text.replace('mutation_check.py --anchors', 'mutation_check.py --list'),
        'a group of interface tests dropped': text.replace("filter: '^memory\\b'", 'filter-off: x', 1),
    }
    return [f'quality.yml: the contract accepted a copy with {label}' for label, mutated in mutations.items()
            if mutated == text or not check_quality_workflow('quality.yml', mutated)]


def run_actionlint(paths: list[Path]) -> str:
    binary = os.environ.get('ACTIONLINT_BIN') or shutil.which('actionlint')
    if not binary:
        assert not os.environ.get('REQUIRE_ACTIONLINT'), 'REQUIRE_ACTIONLINT is set but actionlint is not installed'
        return 'actionlint SKIPPED (not installed)'
    result = subprocess.run([binary, '-color=false', *map(str, paths)], cwd=ROOT, text=True,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, 'actionlint reported problems:\n' + result.stdout + result.stderr
    return 'actionlint OK'


def main() -> None:
    self_test()
    assert WORKFLOWS.is_dir(), '.github/workflows directory missing'
    files = sorted([*WORKFLOWS.glob('*.yml'), *WORKFLOWS.glob('*.yaml')])
    assert (WORKFLOWS / 'quality.yml').is_file(), 'quality.yml missing'
    problems: list[str] = []
    for path in files:
        text = path.read_text(encoding='utf-8')
        checker = check_quality_workflow if path.name == 'quality.yml' else check_workflow_text
        problems += checker(path.name, text)
        if path.name == 'quality.yml':
            problems += quality_mutations_escape(text)
    assert not problems, 'workflow contract violations:\n  ' + '\n  '.join(problems)
    print(f'PASS workflows: {len(files)} workflow file(s), validator self-test, SHA-pinned actions, least privilege, {run_actionlint(files)}')


if __name__ == '__main__':
    try:
        main()
    except AssertionError as exc:
        print(f'FAIL workflows: {exc}', file=sys.stderr)
        raise SystemExit(1)
