#!/usr/bin/env python3
from __future__ import annotations

import ast
import json
import re
import subprocess
import sys
import tempfile
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "script" / "LinuxMint-Scripter.html"

# No .gitignore in the repository: importing a sibling module must not leave a __pycache__ folder
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_security import _mask_js_literals  # noqa: E402

VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
}


class StrictHTMLParser(HTMLParser):
    """Small structural validator for the project's single-file HTML.

    It intentionally does not try to be an HTML5 conformance checker. It enforces
    the invariants we need here: one document root, balanced non-void tags, and
    no tags appearing after the closing html element.
    """

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.stack: list[str] = []
        self.errors: list[str] = []
        self.doctype_count = 0
        self.html_count = 0
        self.body_count = 0
        self.head_count = 0
        self.seen_html_close = False

    def handle_decl(self, decl: str) -> None:
        if decl.lower() == "doctype html":
            self.doctype_count += 1
        elif decl.lower().startswith("doctype "):
            self.errors.append(f"unexpected doctype: {decl}")

    def handle_starttag(self, tag: str, attrs) -> None:
        tag = tag.lower()
        if self.seen_html_close:
            self.errors.append(f"tag after </html>: <{tag}>")
        if tag == "html":
            self.html_count += 1
        elif tag == "head":
            self.head_count += 1
        elif tag == "body":
            self.body_count += 1
        if tag not in VOID_TAGS:
            self.stack.append(tag)

    def handle_startendtag(self, tag: str, attrs) -> None:
        tag = tag.lower()
        if self.seen_html_close:
            self.errors.append(f"self-closing tag after </html>: <{tag}/>")

    def handle_endtag(self, tag: str) -> None:
        tag = tag.lower()
        if tag == "html":
            self.seen_html_close = True
        if not self.stack:
            self.errors.append(f"orphan end tag </{tag}>")
            return
        if self.stack[-1] != tag:
            self.errors.append(f"mismatched end tag </{tag}>; expected </{self.stack[-1]}>")
            return
        self.stack.pop()


def extract_inline_scripts(text: str) -> list[str]:
    pattern = re.compile(r"<script\b([^>]*)>([\s\S]*?)</script\s*>", re.I)
    blocks: list[str] = []
    for attrs, body in pattern.findall(text):
        if re.search(r"\bsrc\s*=", attrs, re.I):
            continue
        blocks.append(body)
    return blocks


VENDOR_BLOCK = re.compile(r"<(script|style)\b[^>]*\bdata-vendor=[^>]*>.*?</\1\s*>\n?", re.S | re.I)


def strip_vendor(text: str) -> str:
    """Third-party files are embedded byte for byte and pinned by SHA-256 (test_security.py); style rules apply to our own code."""
    return VENDOR_BLOCK.sub("", text)


def assert_no_implicit_dom_globals(text: str) -> None:
    """An element id must never be used as an undeclared global (window[id] named access)."""
    app = strip_vendor(text)
    scripts = re.findall(r"<script\b(?![^>]*\bsrc\s*=)[^>]*>(.*?)</script\s*>", app, re.S | re.I)
    code = "\n".join(_mask_js_literals(script) for script in scripts)
    implicit = []
    for name in sorted(set(re.findall(r'\bid="([A-Za-z_$][\w$]*)"', app))):
        escaped = re.escape(name)
        used = re.search(rf"(?<![\w$.]){escaped}\s*\.\s*[A-Za-z_$]", code)
        declared = re.search(
            rf"\b(?:const|let|var|function|class)\s+{escaped}\b|[(,]\s*{escaped}\s*[,)]|\b{escaped}\s*=>|[{{,]\s*{escaped}\s*[,}}]\s*=",
            code,
        )
        if used and not declared:
            implicit.append(name)
    assert not implicit, "element ids used as undeclared globals (declare them with $()): " + ", ".join(implicit)


SPANISH_ACCENTS = re.compile(r"[áéíóúñ¿¡ÁÉÍÓÚÑ]")
# Words that essentially never appear in English technical prose: a single hit marks a Spanish comment.
SPANISH_STRONG = frozenset("que para cuando porque pero siempre nunca antes despues después tambien también ademas además aunque donde puede debe tiene cada hay segun según desde hasta entre sobre".split())
# Short words that also occur in English: two different hits are needed.
SPANISH_WEAK = frozenset("el la los las del una con por se su sus lo al es son está más esto este esta ese eso sin ya muy bien todo mismo misma solo pues como".split())
REGEX_AFTER_WORD = frozenset("return typeof case delete void throw in of instanceof new else do yield await".split())


def js_comments(source: str) -> list[str]:
    """Return every // and /* */ comment of a JavaScript source (strings, templates and regex literals are skipped)."""
    comments: list[str] = []
    stack: list = []  # "tpl" for a template literal, [depth] for a ${ } expression
    prev, word, i, n = "", "", 0, len(source)
    while i < n:
        c = source[i]
        if stack and stack[-1] == "tpl":
            if c == "\\":
                i += 2
            elif c == "`":
                stack.pop(); prev = '"'; i += 1
            elif c == "$" and source.startswith("${", i):
                stack.append([1]); i += 2
            else:
                i += 1
            continue
        if c.isspace():
            i += 1
        elif source.startswith("//", i):
            end = source.find("\n", i); end = n if end < 0 else end
            comments.append(source[i:end]); i = end
        elif source.startswith("/*", i):
            end = source.find("*/", i + 2); end = n if end < 0 else end + 2
            comments.append(source[i:end]); i = end
        elif c in "'\"":
            i += 1
            while i < n and source[i] != c and source[i] != "\n":
                i += 2 if source[i] == "\\" else 1
            i += 1; prev, word = '"', ""
        elif c == "`":
            stack.append("tpl"); i += 1
        elif c == "{" and stack and isinstance(stack[-1], list):
            stack[-1][0] += 1; prev, word = "{", ""; i += 1
        elif c == "}" and stack and isinstance(stack[-1], list):
            stack[-1][0] -= 1; i += 1
            if stack[-1][0] == 0:
                stack.pop()
            else:
                prev, word = "}", ""
        elif c == "/":
            if prev in ("", "}") or prev in "(,=:[!&|?{;+-*%<>~^" or (prev == "a" and word in REGEX_AFTER_WORD):
                i += 1; in_class = False
                while i < n and (source[i] != "/" or in_class) and source[i] != "\n":
                    if source[i] == "\\":
                        i += 1
                    elif source[i] == "[":
                        in_class = True
                    elif source[i] == "]":
                        in_class = False
                    i += 1
                i += 1
                while i < n and source[i].isalpha():
                    i += 1
                prev, word = "a", ""
            else:
                prev, word = "/", ""; i += 1
        elif c.isalnum() or c in "_$":
            j = i
            while j < n and (source[j].isalnum() or source[j] in "_$"):
                j += 1
            prev, word, i = "a", source[i:j], j
        else:
            prev, word = c, ""; i += 1
    return comments


def comment_prose(comment: str) -> str:
    body = re.sub(r"^(/\*+|//+|<!--|#+)|(\*+/|-->)$", "", comment.strip())
    body = re.sub(r"(?m)^\s*\*\s?", "", body)
    return re.sub(r"`[^`]*`|\"[^\"]*\"|'[^']*'", " ", body)


def is_spanish_comment(comment: str) -> bool:
    prose = comment_prose(comment)
    if SPANISH_ACCENTS.search(prose):
        return True
    words = set(re.findall(r"[a-záéíóúñ]+", prose.lower()))
    return bool(words & SPANISH_STRONG) or len(words & SPANISH_WEAK) >= 2


def application_comments(text: str) -> list[str]:
    comments: list[str] = []
    for tag, attrs, body in re.findall(r"<(script|style)\b([^>]*)>(.*?)</\1\s*>", text, re.S | re.I):
        if re.search(r"data-vendor|\bsrc\s*=", attrs):
            continue
        comments += js_comments(body) if tag.lower() == "script" else re.findall(r"/\*.*?\*/", body, re.S)
    markup = re.sub(r"<(script|style)\b[^>]*>.*?</\1\s*>", "", text, flags=re.S | re.I)
    return comments + re.findall(r"<!--.*?-->", markup, re.S)


def project_comments() -> dict[str, list[str]]:
    found: dict[str, list[str]] = {"script/LinuxMint-Scripter.html": application_comments(SCRIPT.read_text(encoding="utf-8"))}
    for path in sorted((ROOT / "tests").glob("*")) + sorted((ROOT / ".github").rglob("*.yml")):
        if path.suffix == ".py":
            import io, tokenize
            tokens = tokenize.generate_tokens(io.StringIO(path.read_text(encoding="utf-8")).readline)
            found[str(path.relative_to(ROOT))] = [t.string for t in tokens if t.type == tokenize.COMMENT]
        elif path.suffix == ".js":
            found[str(path.relative_to(ROOT))] = js_comments(path.read_text(encoding="utf-8"))
        elif path.suffix in {".sh", ".yml"}:
            lines = path.read_text(encoding="utf-8").splitlines()
            found[str(path.relative_to(ROOT))] = [m.group(1) for l in lines if not l.startswith("#!") for m in [re.search(r"(?:^|\s)(#\s.*|#$)", l)] if m]
    return found


def scanner_self_test() -> None:
    sample = 'const a = "// not a comment"; /* real */ const b = /[/*]\\/\\/x/g; // tail\nconst c = `x ${ y /* in expr */ } // text`; const d = a / 2; // division kept\n'
    assert js_comments(sample) == ["/* real */", "// tail", "/* in expr */", "// division kept"], js_comments(sample)
    assert is_spanish_comment("// guarda el estado antes de salir") and is_spanish_comment("/* Pase 1 · auditoría */")
    assert not is_spanish_comment("// keeps the state in sync (see \"cambio\" below)") and not is_spanish_comment("// Myers' diff: O(ND), no extra memory")
    assert not is_spanish_comment('// strips accents ("á" -> "a")')


def assert_english_comments() -> int:
    scanner_self_test()
    offenders, total = [], 0
    for name, comments in project_comments().items():
        total += len(comments)
        offenders += [f"{name}: {c.strip()[:90]!r}" for c in comments if is_spanish_comment(c)]
    assert not offenders, "comments must be in English; Spanish comments found:\n  " + "\n  ".join(offenders[:15])
    return total


# Comments and names say what the code does, never which working plan produced it or how far it was tested.
# Sweep 1 (comments, names): plan words and ids, in English text where none of them is an ordinary word.
PLAN_REFERENCE = re.compile(
    r"\bPLAN-L\b|\bFASE\b|\bPASO\b|\bHITO\b|\bANEXO\b|PARA RETOMAR|\btandas?\b|\bdeuda\b|según el plan|pedido por"
    r"|\bl\. ?\d{2,}\b|\bp\d{1,2}(?:-\d+)?\b|\(5\.\d{1,2}[a-z]?\)|\b5\.\d{1,2}[a-z]\b"
    r"|(?-i:\b(?:NUE|CON|PRU|FIN|EXT)-\d+)",  # (?-i:) keeps the ids upper case: a slug such as "con-2026" is ordinary text
    re.I,
)
TEST_STATE_NOTE = re.compile(
    r"no se probó|sin probar|no probado|por probar|falta probar|sin verificar|no verificado"
    r"|not tested|untested|not verified|unverified|needs a test|manual check|not covered",
    re.I,
)
LEFTOVER = re.compile(r"\b(?:TODO|FIXME|XXX|HACK)\b")
# A comment or a name that opens with the number of a point of a list ("3-1: ...", "---- 4: ..."): the number means nothing without that list.
POINT_NUMBER = re.compile(r"^[-\s]*\d+(?:-\d+)?[a-z]?:\s")
# Sweep 2 (raw text of the page, the suites and the workflows, which also hold Spanish interface text and fixtures
# where those words are ordinary): only what cannot be ordinary text.
RAW_PLAN_REFERENCE = re.compile(
    r"\bPLAN-L\b|\(5\.\d{1,2}[a-z]?\)|según el plan|pedido por|(?-i:\b(?:NUE|CON|PRU|FIN|EXT)-\d+)", re.I)
# Matches that are content, not notes: a substring of the line -> what it is. Each one must still match, or it is removed.
SWEEP_EXCEPTIONS = {
    "_create_unverified_context": "Python's ssl call that skips certificate checks, named by the danger patterns and their corpus",
    "Audit the COMPLETE script currently in the editor": "the audit prompt asks the model to flag unverified downloads",
    "Vas a auditar el script COMPLETO que hay ahora mismo": "Spanish text of the same audit prompt",
    "# TODO: rewrite in Rust": "fixture: a comment inside fenced code, which language detection must ignore",
    "HACK (n)": "fixture: output of a failing script that language detection must not read as a note",
}
JS_TEST_CALLEES = ("test", "it", "describe", "interpTest", "tsTest")
JS_ASSERT_MESSAGE_AT = {"ok": 1, "equal": 2, "notEqual": 2, "deepEqual": 2, "notDeepEqual": 2, "strictEqual": 2,
                        "match": 2, "doesNotMatch": 2, "throws": 2}  # index of the optional message argument


def js_call_arguments(source: str, masked: str, callee: str) -> list[list[str]]:
    """Source text of the arguments of every `callee(...)` call; `masked` (literals blanked) decides which commas and brackets count."""
    calls = []
    for found in re.finditer(rf"(?<![\w$.]){callee}\s*\(", masked):
        args, depth, start, i = [], 0, found.end(), found.end()
        while i < len(masked):
            char = masked[i]
            if char in "([{":
                depth += 1
            elif char in ")]}":
                if depth == 0:
                    break
                depth -= 1
            elif char == "," and depth == 0:
                args.append(source[start:i].strip())
                start = i + 1
            i += 1
        args.append(source[start:i].strip())
        calls.append(args)
    return calls


def python_names(source: str) -> list[str]:
    """Docstrings and assertion messages of a Python source."""
    names: list[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.append(ast.get_docstring(node, clean=False) or "")
        elif isinstance(node, ast.Assert) and node.msg is not None:
            names += [n.value for n in ast.walk(node.msg) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
    return [name for name in names if name]


def json_strings(value) -> list[str]:
    if isinstance(value, str):
        return [value]
    items = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    return [text for item in items for text in json_strings(item)]


def project_names() -> dict[str, list[str]]:
    """What the suites print when they run or fail: test titles, assertion messages, docstrings, mutation ids and descriptions, JSON catalogue texts and file names."""
    import mutation_check
    names: dict[str, list[str]] = {}
    for path in sorted((ROOT / "tests").glob("*")):
        source = path.read_text(encoding="utf-8") if path.suffix in {".js", ".py", ".json"} else ""
        if path.suffix == ".js":
            masked = _mask_js_literals(source)
            found = [args[0] for callee in JS_TEST_CALLEES for args in js_call_arguments(source, masked, callee) if args[0]]
            for assertion, at in JS_ASSERT_MESSAGE_AT.items():
                found += [args[at] for args in js_call_arguments(source, masked, rf"assert\.{assertion}") if len(args) > at]
            names[str(path.relative_to(ROOT))] = found
        elif path.suffix == ".py":
            names[str(path.relative_to(ROOT))] = python_names(source)
        elif path.suffix == ".json":
            names[str(path.relative_to(ROOT))] = json_strings(json.loads(source))
    names["tests/mutation_check.py: ids and descriptions"] = [text for m in mutation_check.MUTATIONS for text in (m[0], m[5])]
    names["file names"] = [str(p.relative_to(ROOT)) for folder in ("tests", ".github") for p in sorted((ROOT / folder).rglob("*")) if p.is_file() and p.suffix != ".md"]
    return names


def raw_project_text() -> dict[str, str]:
    """Own text only: no embedded third-party blocks, no Markdown documents (no document decides this run) and not this file, which holds the patterns."""
    texts = {"script/LinuxMint-Scripter.html": strip_vendor(SCRIPT.read_text(encoding="utf-8"))}
    for folder in ("tests", ".github"):
        for path in sorted((ROOT / folder).rglob("*")):
            if path.suffix in {".js", ".py", ".json", ".sh", ".yml"} and path != Path(__file__).resolve():
                texts[str(path.relative_to(ROOT))] = path.read_text(encoding="utf-8")
    return texts


def plan_sweep_self_test() -> None:
    source = "await test('a, b', () => { x(1, 2); }); assert.equal(f(a, 'x, y'), 3, 'why, then'); // test('no')\n"
    masked = _mask_js_literals(source)
    assert js_call_arguments(source, masked, "test")[0][0] == "'a, b'" and len(js_call_arguments(source, masked, "test")) == 1
    assert js_call_arguments(source, masked, r"assert\.equal")[0][2] == "'why, then'"
    assert python_names('"""head"""\ndef f():\n    assert x, "why" + f"{y}n"\n') == ["head", "why", "n"]
    for text in ("// PLAN-L, step 4", "FASE 5", "see p5-1", "NUE-07b", "after (5.9)", "from l. 249", "a tanda", "pedido por el usuario"):
        assert PLAN_REFERENCE.search(text), text
    for text in ("plan-lock-streaming", "slug con-2026-12-01", "the brief (1.0)", "plan agéntico", "plan length", "SC2086"):
        assert not PLAN_REFERENCE.search(text), text
    for text in ("3-1: the Terminal switch", "---- 4: live control ----", "1-3: API backup"):
        assert POINT_NUMBER.search(text), text
    for text in ("the brief (1.0)", "step 3: copy it", "SC2086: quote it", "2 chips: one each", "30 s: the limit"):
        assert not POINT_NUMBER.search(text), text
    assert TEST_STATE_NOTE.search("# Not Tested yet") and LEFTOVER.search("// TODO: x") and not LEFTOVER.search("a hack to")


def assert_no_plan_references() -> int:
    plan_sweep_self_test()
    found, used = [], set()

    def report(where: str, text: str, patterns, line_number: int = 0) -> None:
        for pattern in patterns:
            hit = pattern.search(text)
            if not hit:
                continue
            allowed = [key for key in SWEEP_EXCEPTIONS if key in text]
            used.update(allowed)
            if not allowed:
                found.append(f"{where}{f':{line_number}' if line_number else ''}: {hit.group(0)!r} in {text.strip()[:90]!r}")

    swept = 0
    for where, comments in project_comments().items():
        swept += len(comments)
        for comment in comments:
            report(where, comment, (PLAN_REFERENCE, TEST_STATE_NOTE, LEFTOVER, POINT_NUMBER))
    for where, names in project_names().items():
        swept += len(names)
        for name in names:
            report(where, name, (PLAN_REFERENCE, TEST_STATE_NOTE, LEFTOVER, POINT_NUMBER))
    for where, text in raw_project_text().items():
        for number, line in enumerate(text.split("\n"), 1):
            report(where, line, (RAW_PLAN_REFERENCE, TEST_STATE_NOTE, LEFTOVER), number)
    assert not found, "comments, names and text must describe the code, not the working plan or the state of the tests:\n  " + "\n  ".join(found[:15])
    stale = sorted(set(SWEEP_EXCEPTIONS) - used)
    assert not stale, "sweep exceptions that no longer match anything (remove them): " + ", ".join(stale)
    return swept


def main() -> None:
    assert SCRIPT.exists(), "main script missing"
    raw = SCRIPT.read_bytes()
    assert not raw.startswith(b"\xef\xbb\xbf"), "UTF-8 BOM is not allowed"
    assert b"\r" not in raw, "CRLF/CR line endings are not allowed"
    text = raw.decode("utf-8")
    # An artifact viewer or browser download can wrap the page in its own shell; the file must stay exactly as authored.
    head = re.match(
        r"<!DOCTYPE html>\n"
        r"<!-- MENU: (?P<menu>[^\n]+?) -->\n"
        r"<!-- DESCRIPTION: (?P<description>[^\n]+?) -->\n"
        r"<!-- ORDER: (?P<order>\d+) -->\n"
        r"<!-- ICON: (?P<icon>[^\n]+?) -->\n"
        r"<!--\n", text)
    assert head, (
        "the file must start with <!DOCTYPE html>, the four Scriptya lines (MENU, DESCRIPTION, ORDER, ICON, in that order) and the licence "
        "header; remove the viewer shell prepended to it (<!doctype html><html><head>...<body>)")
    assert head["menu"] == "LinuxMint Scripter", f"the Scriptya menu entry is the program name, got {head['menu']!r}"
    assert (SCRIPT.parent / head["icon"]).resolve().is_file(), f"the Scriptya icon does not exist: {head['icon']}"
    assert text.endswith("</html>\n"), "the file must end with </html> and one LF; remove the trailing </body></html> added by a viewer shell"
    lines = strip_vendor(text).split("\n")
    trailing = [i + 1 for i, line in enumerate(lines) if line.endswith((" ", "\t"))]
    assert not trailing, f"trailing whitespace at lines: {trailing[:12]}"
    assert not text.endswith("\n\n"), "file must end with exactly one LF"
    assert text.endswith("\n"), "file must end with LF"

    parser = StrictHTMLParser()
    parser.feed(text)
    parser.close()
    assert parser.doctype_count == 1, f"expected 1 HTML5 doctype, got {parser.doctype_count}"
    assert parser.html_count == 1, f"expected 1 html root, got {parser.html_count}"
    assert parser.head_count == 1, f"expected 1 head, got {parser.head_count}"
    assert parser.body_count == 1, f"expected 1 body, got {parser.body_count}"
    assert parser.stack == [], f"unclosed tags: {parser.stack}"
    assert not parser.errors, "HTML structure errors: " + "; ".join(parser.errors[:12])
    titles = re.findall(r"<title>(.*?)</title>", text, re.S)
    assert titles == ["LinuxMint Scripter"], f"the tab title must be only the program name, got {titles}"

    ids = re.findall(r"\bid\s*=\s*([\"'])(.*?)\1", text)
    seen: dict[str, int] = {}
    duplicate_ids: list[str] = []
    for _, value in ids:
        seen[value] = seen.get(value, 0) + 1
        if seen[value] == 2:
            duplicate_ids.append(value)
    assert not duplicate_ids, "duplicate HTML ids: " + ", ".join(duplicate_ids)

    blocks = extract_inline_scripts(text)
    assert blocks, "no inline JavaScript block found"
    with tempfile.TemporaryDirectory(prefix="linuxmint-scripter-quality-") as tmp:
        for index, block in enumerate(blocks, 1):
            path = Path(tmp) / f"inline-{index}.js"
            path.write_text(block, encoding="utf-8", newline="\n")
            result = subprocess.run(
                ["node", "--check", str(path)],
                cwd=ROOT,
                text=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
            assert result.returncode == 0, (
                f"inline JavaScript block {index} is syntactically invalid:\n"
                f"{result.stderr.strip()}"
            )

    assert_no_implicit_dom_globals(text)
    comment_count = assert_english_comments()
    swept_count = assert_no_plan_references()
    own = strip_vendor(text)
    assert not re.search(r"\bdebugger\s*;", own), "debugger statement remains in application"
    assert not re.search(r"\bconsole\.(?:log|debug|trace)\s*\(", own), "debug console call remains in application"

    print(
        f"PASS  quality: UTF-8/LF, HTML structure, {len(seen)} unique ids, "
        f"{len(blocks)} inline JS block(s), no implicit DOM globals, {comment_count} comments all in English, "
        f"{swept_count} comments and names free of plan references and test-state notes, no debug leftovers"
    )


if __name__ == "__main__":
    main()
