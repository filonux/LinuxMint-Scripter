#!/usr/bin/env python3
from __future__ import annotations

import os
import re
import sys
from pathlib import Path
from html.parser import HTMLParser

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "script" / "LinuxMint-Scripter.html"

# No .gitignore in the repository: nothing here may leave a __pycache__ folder
sys.dont_write_bytecode = True

class HTMLReferenceParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.refs = []
    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in {"src", "href"} and value and not value.startswith(("#", "data:", "http://", "https://", "mailto:", "javascript:")):
                self.refs.append((tag, key, value))

def bytecode_folders():
    found = []
    for folder, dirs, _files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in {".git", "node_modules"}]
        if os.path.basename(folder) == "__pycache__":
            found.append(os.path.relpath(folder, ROOT))
    return sorted(found)

def check_version(text: str):
    """One version on the page: the header, the Spanish dictionary key and value, and applyAppMode."""
    tags = re.findall(r"(?<=[>'])v(\d+\.\d+\.\d+) · ", text)
    assert len(tags) == 4 and len(set(tags)) == 1, f"the page must carry one version in four places: {tags}"

def check_help_languages(text: str):
    """The 'Script language' item of the in-app Help names every row of LANGUAGE_PROFILES, in English and in Spanish."""
    start = text.index("const LANGUAGE_PROFILES = [")
    names = re.findall(r"\{id:'[a-z]+', name:'([^']+)'", text[start:text.index("\n];", start)])
    assert "Bash" in names and "HTML" in names, f"rows of LANGUAGE_PROFILES not found: {names}"
    head = "['Script language', 'Lenguaje del script',"
    assert text.count(head) == 1, "the Help must have one 'Script language' item"
    for language, body in zip(("English", "Spanish"), text[text.index(head):].split("\n")[1:3]):
        missing = [name for name in names if not re.search(r"(?<![\w+#])" + re.escape(name) + r"(?![\w+#])", body)]
        assert not missing, f"the Help item 'Script language' does not name {', '.join(missing)} in {language}"


def main():
    assert SCRIPT.exists(), "main script missing"
    text = SCRIPT.read_text(encoding="utf-8")
    assert "<html lang=\"en\">" in text, "document language is not English"
    assert "LinuxMint Scripter" in text
    check_version(text)
    check_help_languages(text)
    assert "No se pudo aplicar el cambio de ajustes" in text
    assert "The settings change could not be applied" in text
    assert "normalizeSseChunk" in text
    assert "downloadBlob(blob" in text
    assert "trap cleanup_linuxmint_scripter_tmp EXIT" in text
    assert "${mktemp} --" in text
    assert 'mv -fT -- "$tmp"' in text

    # The Anthropic ids the program suggests are the current ones of the Claude Platform models overview
    for model_id in ('claude-opus-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-haiku-5-5'):
        assert f"id:'{model_id}'" in text, f"suggested model {model_id} is missing"
    for old_id in ("claude-opus-5'", "claude-fable-5-1'", "claude-sonnet-5'", "claude-haiku-4-5-20251001'"):
        assert old_id not in text, f"outdated model id {old_id[:-1]} remains"
    assert '200000 o más en Claude' in text
    assert '200000 or more for Claude' in text

    # Translation QA: every direct tr("...") literal should have a UI mapping.
    ui_start = text.index("const UI_TEXT =")
    ui_end = text.index("const UI_PHRASES =", ui_start)
    ui_section = text[ui_start:ui_end]
    map_keys = set()
    for m in re.finditer(r"""(['"])(.*?)\1\s*:\s*['"]""", ui_section):
        map_keys.add(m.group(2).replace('\\"','"').replace("\\'", "'"))

    phrase_end = text.index("const UI_PHRASES_EN =", text.index("const UI_PHRASES ="))
    phrase_section = text[text.index("const UI_PHRASES ="):phrase_end]
    for m in re.finditer(r"""\[['"](.*?)['"],\s*['"](.*?)['"]\]""", phrase_section):
        map_keys.add(m.group(1)); map_keys.add(m.group(2))

    calls = []
    for m in re.finditer(r"""\btr\(\s*(['"])(.*?)\1\s*\)""", text):
        value = m.group(2)
        value = value.replace('\\"','"').replace("\\'", "'")
        if "\n" not in value and value not in calls:
            calls.append(value)
    missing = [value for value in calls if value not in map_keys and value != "🔁"]
    assert not missing, "unmapped tr() literals: " + ", ".join(missing)

    # Internal static references.
    parser = HTMLReferenceParser()
    parser.feed(text)
    missing_refs = []
    for tag, key, value in parser.refs:
        candidate = (SCRIPT.parent / value).resolve()
        try:
            candidate.relative_to(ROOT.resolve())
        except ValueError:
            continue
        if not candidate.exists():
            missing_refs.append(value)
    assert not missing_refs, "missing local HTML references: " + ", ".join(missing_refs)

    # Icon inventory.
    # The test-suite inventory and the runner must stay in sync with the repository. The file mode of the runner is not checked:
    # an archive or another system can drop the executable bit, and CI always runs it as `bash tests/run-tests.sh`.
    # Markdown files are documents: they are not part of the inventory and no document decides this run.
    expected_tests = {
        ROOT / 'tests' / 'run-tests.sh',
        ROOT / 'tests' / 'test_helpers.js',
        ROOT / 'tests' / 'test_core.js',
        ROOT / 'tests' / 'test_functionality.js',
        ROOT / 'tests' / 'test_browser.js',
        ROOT / 'tests' / 'test_integrity.py',
        ROOT / 'tests' / 'test_quality.py',
        ROOT / 'tests' / 'test_i18n.py',
        ROOT / 'tests' / 'test_security.py',
        ROOT / 'tests' / 'browser_smoke.py',
        ROOT / 'tests' / 'test_danger_corpus.js',
        ROOT / 'tests' / 'danger_corpus.js',
        ROOT / 'tests' / 'danger_corpus_pending.json',
        ROOT / 'tests' / 'test_robustness.js',
        ROOT / 'tests' / 'test_review.js',
        ROOT / 'tests' / 'test_review_e2e.js',
        ROOT / 'tests' / 'test_context.js',
        ROOT / 'tests' / 'review_fixtures.js',
        ROOT / 'tests' / 'review_harness.js',
        ROOT / 'tests' / 'mutation_check.py',
        ROOT / 'tests' / 'test_atomic_shell.py',
        ROOT / 'tests' / 'test_aesthetics.py',
        ROOT / 'tests' / 'aesthetic_score.py',
        ROOT / 'tests' / 'test_workflows.py',
        ROOT / 'tests' / 'test_agent_parity.py',
        ROOT / 'tests' / 'test_skills.py',
        ROOT / 'tests' / 'test_lint_runner.js',
        ROOT / 'tests' / 'test_devlog_e2e.js',
        ROOT / 'tests' / 'test_scriptya_devlog_e2e.js',
        ROOT / 'tests' / 'test_ui_jsdom.js',
        ROOT / 'tests' / 'test_layout_browser.js',
        ROOT / 'tests' / 'agent_parity.json',
    }
    actual_tests = {path for path in ROOT.joinpath('tests').iterdir() if path.is_file() and path.suffix != '.md'}
    assert actual_tests == expected_tests, 'test-suite inventory contains missing or unexpected files'
    sys.path.insert(0, str(ROOT / 'tests'))
    import mutation_check
    anchor_problems = mutation_check.verify_anchors()
    assert not anchor_problems, 'mutation anchors no longer match the application: ' + '; '.join(anchor_problems)
    stray = bytecode_folders()
    assert not stray, 'bytecode folders in the repository (delete them; no script may write them): ' + ', '.join(stray)
    run_text = (ROOT / 'tests' / 'run-tests.sh').read_text(encoding='utf-8')
    assert run_text.startswith('#!/usr/bin/env bash\n'), 'the test runner must start with its bash interpreter line'
    for command in ('tests/test_integrity.py', 'tests/test_quality.py', 'tests/test_i18n.py', 'tests/test_security.py', 'tests/browser_smoke.py', 'tests/test_danger_corpus.js', 'tests/test_robustness.js', 'tests/test_review.js', 'tests/test_review_e2e.js', 'tests/test_context.js', 'tests/test_atomic_shell.py', 'tests/test_aesthetics.py', 'tests/test_workflows.py', 'tests/test_agent_parity.py', 'tests/test_skills.py', 'tests/test_lint_runner.js', 'tests/test_devlog_e2e.js', 'tests/test_scriptya_devlog_e2e.js', 'tests/test_core.js', 'tests/test_functionality.js', 'tests/test_browser.js'):
        assert command in run_text, f'test runner no longer invokes {command}'
    # The runner syntax-checks every JavaScript file in tests/, also the ones it never executes
    loop = re.search(r'^for js in (.*?); do$', run_text, re.M)
    assert loop, 'test runner no longer syntax-checks the JavaScript test files'
    checked = set(re.findall(r'tests/[\w.-]+\.js', loop.group(1)))
    present = {f'tests/{path.name}' for path in ROOT.joinpath('tests').glob('*.js')}
    assert checked == present, 'the syntax-check list of the test runner differs from tests/*.js: ' + ', '.join(sorted(checked ^ present))

    print("PASS  integrity, translation, references, and version checks")

if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"FAIL  {exc}", file=sys.stderr)
        raise
