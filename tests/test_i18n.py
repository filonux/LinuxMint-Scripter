#!/usr/bin/env python3
from __future__ import annotations

import ast
import collections
import re
import unicodedata
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "script" / "LinuxMint-Scripter.html"


def extract_section(text: str, name: str, next_name: str) -> str:
    marker = f"const {name} ="
    start = text.index(marker) + len(marker)
    end = text.index(f"const {next_name} =", start)
    return text[start:end]


def parse_string_map(section: str) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    pattern = re.compile(r"^\s*(['\"])(.*?)\1\s*:\s*(['\"])(.*?)\3\s*,?\s*$")
    for line in section.splitlines():
        m = pattern.match(line)
        if m:
            out.append((m.group(2), m.group(4)))
    return out


def parse_pairs(section: str) -> list[tuple[str, str]]:
    return [m for m in re.findall(r"\[['\"](.*?)['\"],\s*['\"](.*?)['\"]\]", section)]


def html_tags(value: str) -> collections.Counter[str]:
    return collections.Counter(re.findall(r"<\/?[A-Za-z][^>]*>", value))


def format_markers(value: str) -> collections.Counter[str]:
    markers = re.findall(r"\$\d+|%(?:\d+\$)?[sd]|\\n|\\t", value)
    return collections.Counter(markers)


def emoji_symbols(value: str) -> collections.Counter[str]:
    return collections.Counter(
        ch for ch in value
        if unicodedata.category(ch) in {"So", "Sk"} and ord(ch) > 127
    )


def terminal_punctuation(value: str) -> str:
    value = re.sub(r"<[^>]*>", "", value).rstrip()
    if not value:
        return ""
    last = value[-1]
    if last in ".?!…:;)":
        return last
    return ""


IDENTICAL_TRANSLATIONS = {
    # Labels whose English and Spanish spelling is intentionally identical.
    "chat",
    "Anthropic (Claude)",
    "Scripting",
    "Cron",
    "Top P",
    "OnCalendar",
    "Diff",
    "Script",
    "Aa",
    "Plan",
    "Editor",
    "✕",
    "Flatpak",
    "ShellCheck.net",
}


def check_pair(es: str, en: str, label: str) -> None:
    assert es != en or es in IDENTICAL_TRANSLATIONS, f"{label}: untranslated pair: {es!r}"
    assert es[:1].isspace() == en[:1].isspace(), f"{label}: leading whitespace differs: {es!r} -> {en!r}"
    assert es[-1:].isspace() == en[-1:].isspace(), f"{label}: trailing whitespace differs: {es!r} -> {en!r}"
    assert es.count("\n") == en.count("\n"), f"{label}: newline count differs: {es!r} -> {en!r}"
    assert html_tags(es) == html_tags(en), f"{label}: HTML markers differ: {es!r} -> {en!r}"
    assert format_markers(es) == format_markers(en), f"{label}: format markers differ: {es!r} -> {en!r}"
    assert emoji_symbols(es) == emoji_symbols(en), f"{label}: emoji/symbol markers differ: {es!r} -> {en!r}"
    es_end, en_end = terminal_punctuation(es), terminal_punctuation(en)
    assert bool(es_end) == bool(en_end), f"{label}: terminal punctuation disappeared: {es!r} -> {en!r}"


# Static strings that are the same in both languages, or that the app rewrites at start-up.
STATIC_SAME_IN_BOTH = {
    "Markdown (.md)": "file format name",
    "Word (.docx)": "file format name",
    "PDF (.pdf)": "file format name",
    "Linux Mint": "tab name (brand)", "Linux": "tab name", "Local": "provider class button (same word in Spanish)", "Auto": "size key (same word in Spanish)",
    "LINUXMINT SCRIPTER": "product name",
    "Scriptya": "product name",
    "Skills": "name of the feature (same word in Spanish)",
    "github.com/filonux/Scriptya": "repository address",
    "github.com/filonux/Bitacora-Dev": "repository address",
    "≈0 / 32768 tk": "replaced by updateContextIndicator() at start-up",
    "EN": "language code on the EN | ES switch, lit by applyStaticUiLanguage()",
    "ES": "language code on the EN | ES switch, lit by applyStaticUiLanguage()",
    "bash": "language name", ".sh": "file extension", "sk-ant-…": "key format hint",
    "Bash": "language name", "Python 3": "language name", "JavaScript (Node.js)": "language name", "Go": "language name", "PHP": "language name",
    "Perl": "language name", "Rust": "language name", "Ruby": "language name", "TypeScript (Node.js)": "language name", "Lua": "language name", "Java": "language name", "HTML": "language name",
    "LM Studio": "product name", "Ollama": "product name", "OpenAI": "product name", "OpenRouter": "product name",
    "Hugging Face": "product name", "Google (Gemini/Gemma)": "product name", "Groq": "product name", "Mistral AI": "product name",
    "xAI Grok": "product name", "DeepSeek": "product name", "Together AI": "product name",
    "500 tokens": "number and unit", "1500 tokens": "number and unit", "3000 tokens": "number and unit",
    "Switch interface language (L)": "set again by applyStaticUiLanguage() in both languages",
}
# Containers whose content the app builds at run time (translated by its own renderers).
DYNAMIC_CONTAINERS = {"chatMessages", "historyList", "commandsList", "modelPickerPanel", "dangerList", "syntaxList"}
VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
VENDOR_BLOCK = re.compile(r"<(script|style)\b[^>]*\bdata-vendor=[^>]*>.*?</\1\s*>\n?", re.I | re.S)


class _StaticText(HTMLParser):
    """Collects the visible text nodes and the title/aria-label/placeholder values (and optgroup labels) of static markup.

    A <wbr> only marks where a word may break, so the text on both sides of it is one text node."""

    def __init__(self, skip_ids: set[str]) -> None:
        super().__init__(convert_charrefs=True)
        self.skip_ids = skip_ids
        self.stack: list[tuple[str, str | None]] = []
        self.texts: list[str] = []
        self.attrs: list[tuple[str, str, str]] = []
        self.pending = ""

    def flush(self) -> None:
        compact = re.sub(r"\s+", " ", self.pending).strip()
        if compact:
            self.texts.append(compact)
        self.pending = ""

    def handle_comment(self, data):
        self.flush()

    def handle_starttag(self, tag, attrs):
        if tag == "wbr":
            return
        self.flush()
        d = dict(attrs)
        if tag not in VOID_TAGS:
            self.stack.append((tag, d.get("id")))
        if any(i in self.skip_ids for _, i in self.stack):
            return
        for name in ("title", "aria-label", "placeholder", *(("label",) if tag == "optgroup" else ())):
            if d.get(name):
                self.attrs.append((name, d[name], d.get("id") or tag))

    def handle_endtag(self, tag):
        self.flush()
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i][0] == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if any(tag in ("script", "style") or i in self.skip_ids for tag, i in self.stack):
            return
        self.pending += data


def static_i18n_findings(html: str, es_to_en: list[tuple[str, str]]) -> dict[str, list[str]]:
    """Static markup is English. In Spanish mode applyStaticUiLanguage() and tr() translate it only
    through an EXACT dictionary entry; anything else stays English (or comes out half-translated
    through the phrase replacer). Also flags Spanish text that leaked into the English markup."""
    body = VENDOR_BLOCK.sub("", html)
    body = body[body.index("<body"):body.index("<script>")]
    mixed = re.findall(r"^\s{2}(\w+): \{\s*$", html[html.index("const MIXED_I18N_HTML"):html.index("function refreshMixedI18nHtml")], re.M)
    parser = _StaticText(DYNAMIC_CONTAINERS | set(mixed))
    parser.feed(body)
    parser.flush()
    english = {en for _, en in es_to_en}
    spanish = {es for es, _ in es_to_en}
    has_words = lambda value: re.search(r"[A-Za-z]{2,}", value) is not None
    candidates = [("text", t, t) for t in parser.texts] + [(kind, v, f"#{ident} {kind}") for kind, v, ident in parser.attrs]
    untranslated, leaked = [], []
    for kind, value, where in candidates:
        if not has_words(value) or value in STATIC_SAME_IN_BOTH or value in IDENTICAL_TRANSLATIONS:
            continue
        if value not in english:
            untranslated.append(f"{where}: {value!r}")
        if value in spanish and value not in english:
            leaked.append(f"{where}: {value!r}")
    return {"nodes": [str(len(parser.texts) + len(parser.attrs))], "untranslated": untranslated, "leaked": leaked}



def decode_js_string(quote: str, raw: str) -> str:
    literal = quote + raw + quote
    try:
        value = ast.literal_eval(literal)
    except (SyntaxError, ValueError):
        return raw
    return value if isinstance(value, str) else raw


def main() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    ui = parse_string_map(extract_section(text, "UI_TEXT", "UI_DYNAMIC_TEXT"))
    dynamic = parse_string_map(extract_section(text, "UI_DYNAMIC_TEXT", "UI_PHRASES"))
    phrase_section = extract_section(text, "UI_PHRASES", "UI_PATTERNS")
    phrases = parse_pairs(phrase_section)

    for name, pairs in (("UI_TEXT", ui), ("UI_DYNAMIC_TEXT", dynamic), ("UI_PHRASES", phrases)):
        es_keys = [es for es, _ in pairs]
        duplicates = [key for key, count in collections.Counter(es_keys).items() if count > 1]
        assert not duplicates, f"{name}: duplicate Spanish keys: {duplicates}"
        for index, (es, en) in enumerate(pairs, 1):
            check_pair(es, en, f"{name}[{index}]")

    all_map = dict(ui)
    all_map.update(dict(dynamic))
    phrase_keys = {es for es, _ in phrases}

    tr_literals = []
    for m in re.finditer(r"\btr\(\s*(['\"])(.*?)\1\s*\)", text):
        raw = m.group(2)
        value = decode_js_string(m.group(1), raw)
        if "\n" not in value and value != "🔁" and value not in tr_literals:
            tr_literals.append(value)
    missing = [value for value in tr_literals if value not in all_map and value not in phrase_keys]
    assert not missing, "literal tr() keys without UI_TEXT/UI_DYNAMIC_TEXT/UI_PHRASES coverage: " + ", ".join(missing[:20])

    # High-confidence Spanish lexical residue in values intended to be English.
    spanish_residue = re.compile(
        r"\b(?:código|conexión|configuración|contraseña|proveedor|modelo|archivo|archivos|comandos?|líneas?|línea|selección|revisión|revisar|ajustes|tarea|usuario|sistema|instalar|guardar|cargar|clave|generando|subido|cifrar|vaciar|ninguna?|rápidas?|pregunta|preguntar|corregir|aplicado|aplicada)\b",
        re.I,
    )
    hits = []
    for label, pairs in (("UI_TEXT", ui), ("UI_DYNAMIC_TEXT", dynamic), ("UI_PHRASES", phrases)):
        for es, en in pairs:
            if spanish_residue.search(en):
                hits.append(f"{label}: {en!r}")
    assert not hits, "Spanish residue in English translation values: " + "; ".join(hits[:12])

    audit = static_i18n_findings(text, [*ui, *dynamic])
    assert int(audit["nodes"][0]) > 150, "the static-markup auditor found too few strings; its parser is broken"
    probe = static_i18n_findings(text.replace("<body", '<body><button aria-label="Zzz untranslated probe">Zzz probe</button', 1), [*ui, *dynamic])
    assert len(probe["untranslated"]) == len(audit["untranslated"]) + 2, "the static-markup auditor does not detect a missing translation"
    assert not audit["untranslated"], "static HTML text without an exact ES/EN entry (it stays English in Spanish mode): " + "; ".join(audit["untranslated"][:12])
    assert not audit["leaked"], "Spanish text inside the English static markup: " + "; ".join(audit["leaked"][:12])

    # UI_PATTERNS are evaluated by Node so the check sees the actual RegExp objects,
    # including multiline entries and JavaScript replacement functions.
    pattern_start = text.index("const UI_PATTERNS =")
    pattern_end = text.index("let uiLang =", pattern_start)
    array_start = text.index("[", pattern_start)
    array_end = text.index("];", array_start, pattern_end) + 2
    pattern_source = text[array_start:array_end]
    node_script = r"""
const vm = require('node:vm');
const source = process.argv[1];
const value = vm.runInNewContext(source);
for (const [index, entry] of value.entries()) {
  const re = entry[0];
  const replacement = entry[1];
  const sourceText = re.source;
  let escaped = false;
  let inClass = false;
  let groups = 0;
  for (let i = 0; i < sourceText.length; i += 1) {
    const ch = sourceText[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '[') { inClass = true; continue; }
    if (ch === ']' && inClass) { inClass = false; continue; }
    if (ch === '(' && !inClass && sourceText[i + 1] !== '?') groups += 1;
  }
  if (typeof replacement !== 'string') continue;
  const referenced = [...replacement.matchAll(/\$(\d+)/g)].map(m => Number(m[1]));
  const maxRef = referenced.length ? Math.max(...referenced) : 0;
  if (maxRef > groups) {
    process.stderr.write(`UI_PATTERNS[${index + 1}]: replacement references $${maxRef} but regex has ${groups} capture group(s)\n`);
    process.exit(1);
  }
}
"""
    import subprocess
    proc = subprocess.run(
        ["node", "-e", node_script, pattern_source],
        text=True,
        capture_output=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr.strip() or "UI_PATTERNS capture/replacement mismatch"
    # Reverse map collisions are acceptable only when the Spanish variants are
    # case variants of the same phrase (the app intentionally collapses these).
    reverse: dict[str, list[str]] = collections.defaultdict(list)
    for es, en in (*ui, *dynamic):
        reverse[en].append(es)
    bad_reverse = []
    for en, es_values in reverse.items():
        normalized = {v.casefold() for v in es_values}
        if len(normalized) > 1:
            bad_reverse.append((en, es_values))
    assert not bad_reverse, "ambiguous English reverse mappings: " + "; ".join(map(str, bad_reverse[:8]))

    print(
        f"PASS  i18n: {len(ui)} UI pairs + {len(dynamic)} dynamic pairs + "
        f"{len(phrases)} phrase pairs; {len(tr_literals)} literal tr() calls covered; {audit['nodes'][0]} static strings checked"
    )


if __name__ == "__main__":
    main()
