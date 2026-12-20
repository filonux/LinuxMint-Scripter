#!/usr/bin/env python3
from __future__ import annotations

import base64
import hashlib
import re
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "script" / "LinuxMint-Scripter.html"

# Upstream files from the npm package codemirror@5.65.16 (registry tarball integrity
# sha512-br21LjYmSlVL0vFCPWPfhzUCT34FM/pAdK7rRIZwa0rrtrIdotvP4Oh4GUHsu2E3IrQMCfRkL/fN3ytMNxVQvg==),
# embedded verbatim, so the page makes no request to any CDN and keeps working offline (the app is meant for local
# model servers). Value: SHA-256 of the exact file bytes (codemirror.css has one exception, see CSS_NAME).
VENDORED = {
    "codemirror@5.65.16/lib/codemirror.css": "eb494ea972d2661ef86f7f6ac656dd6786d721e49c9c1b46e1eb967e4b6f9bf3",
    "codemirror@5.65.16/addon/dialog/dialog.css": "5df690d771f12118348562dd2a90060433ae2edeccd0908abcaa4480b1e3e468",
    "codemirror@5.65.16/lib/codemirror.js": "0644e6418c4129c9584b9b772b8b8bdb0b4fbab1efd848a98baf1fe147381f22",
    "codemirror@5.65.16/addon/dialog/dialog.js": "fd8c925fcc25357617faff21220c026bb91a617b995268d96c5d39232fd42833",
    "codemirror@5.65.16/addon/search/searchcursor.js": "2c0b8cd8fe7ca5ca2253f4aacc914b390bff5b3cac3475df66c43a9ea8c8ccbe",
    "codemirror@5.65.16/addon/search/search.js": "4949580371fcd81c0ad70164b169dd8bcab2bd9869eddaa0d7e295508bec7a04",
    "codemirror@5.65.16/mode/shell/shell.js": "24f77cb162ea9d9e9fc79b95ba547a7cc10a0767e3a5a52c786d4c24253736fe",
    "codemirror@5.65.16/mode/yaml/yaml.js": "7de73109e5bfb6951d53764f5210f00f7859b57525811fab6b6f843980a7726e",
    "codemirror@5.65.16/mode/toml/toml.js": "67bbbc2696788633071f2a2b8a1cf6ca4f4ac82213e3d85b7cd183d60b117679",
    "codemirror@5.65.16/mode/python/python.js": "19a59ca387addb04e95002c9adbe2b8c231427ce49369ac537107e3088a6947c",
    "codemirror@5.65.16/mode/xml/xml.js": "dc7e44d410399326f802e2924573cbf6f942a79f647fd0b97f0b607973bc9a09",
    "codemirror@5.65.16/mode/javascript/javascript.js": "1311c73c66308ba6f78512b4c2e770a6900c80c3629683763329668ee6111163",
    "codemirror@5.65.16/mode/css/css.js": "60f0689e5c6af7f36c341e8e1341a4f10b4f0a04cebfb7341bcbedba9b572b32",
    "codemirror@5.65.16/mode/htmlmixed/htmlmixed.js": "fe5912e1d10f8fecb98bd31e2f957c0bbc9abf6b505d11b6dbcd27542d0fdcad",
    "codemirror@5.65.16/mode/clike/clike.js": "25c92495700d1883b5f0e08f2e77d6fe0265f992e47b59199aa8746f66c4021b",
    "codemirror@5.65.16/mode/php/php.js": "07819ae34d5830a3cf040e1904d4b641cb70142845394211f7fb63c891d80945",
    "codemirror@5.65.16/mode/go/go.js": "a3402cad4f69a45992d8f22019f156c560c1d8f06c82d7cbbf4339f2745a6b0d",
    "codemirror@5.65.16/mode/perl/perl.js": "a614830dc6e71770cb4feabc487dfa1b72e29444789b94d1bcad62490827ca1e",
    "codemirror@5.65.16/addon/mode/simple.js": "400f49309b31197c0c4ec76519c93647b494ab80f59f96d7f051463e0aa37eb0",
    "codemirror@5.65.16/mode/ruby/ruby.js": "953daad8a24225d56733f77c0c4451cf05436f70ad00e5dd1618486a1d5e01b9",
    "codemirror@5.65.16/mode/rust/rust.js": "797a9abcf8581f192bc49b11434346d3f8014763f4967ae260fbe31f25b2bdfb",
    "codemirror@5.65.16/mode/lua/lua.js": "5c702747f50d5d4158ab8c096b33a7e0092529d5682a728a20624b01dfd86e2a",
    "codemirror@5.65.16/addon/selection/active-line.js": "3afbcf78835c9bdc342e3992c53d9b74286722613bb1a8adc9d140edc8737ee8",
}
# Line 64 of the upstream codemirror.css ends with a space after its comma, which git reports as a whitespace error. The page embeds
# that line without the space (the stylesheet reads the same) and assert_vendored_code puts the space back before comparing with the
# pinned digest, so it is the only byte that differs. data-sha256 on that block is the digest of what the page embeds.
CSS_NAME = "codemirror@5.65.16/lib/codemirror.css"
CSS_SPACE_LINE = ".cm-fat-cursor .CodeMirror-line > span::selection,"
VENDOR_RE = re.compile(r"<(script|style)\b([^>]*\bdata-vendor=\"([^\"]+)\"[^>]*)>(.*?)</\1\s*>", re.I | re.S)
MIT_HEADER = (
    "// CodeMirror, copyright (c) by Marijn Haverbeke and others\n"
    "// Distributed under an MIT license: https://codemirror.net/5/LICENSE\n"
)


class ResourceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.scripts: list[dict[str, str]] = []
        self.links: list[dict[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {k: v or "" for k, v in attrs}
        if tag == "script" and data.get("src"):
            self.scripts.append(data)
        elif tag == "link" and data.get("href"):
            self.links.append(data)


def _mask_js_literals(source: str) -> str:
    """Mask JS string/comment/regex *data* while preserving template interpolation code.

    This is a deliberately small lexical scanner, not a JavaScript parser. It
    keeps executable `${ ... }` expressions visible so forbidden dynamic-code
    calls cannot hide inside a template literal merely because the surrounding
    text is a template string.
    """
    out = list(source)
    n = len(source)

    def blank(a: int, b: int) -> None:
        for j in range(a, min(b, n)):
            if out[j] not in "\r\n":
                out[j] = " "

    def scan_template(i: int) -> int:
        # Opening backtick and literal chunks are data; interpolation bodies
        # are scanned as ordinary JavaScript code.
        blank(i, i + 1)
        i += 1
        while i < n:
            c = source[i]
            if c == "\\":
                blank(i, i + 2)
                i += 2
                continue
            if c == "`":
                blank(i, i + 1)
                return i + 1
            if c == "$" and i + 1 < n and source[i + 1] == "{":
                blank(i, i + 2)
                i = scan_code(i + 2, stop_at_closing_brace=True)
                continue
            # Raw template text is data and must not trigger the security regex.
            j = i + 1
            while j < n and source[j] not in "\\`$":
                j += 1
            blank(i, j)
            i = j
        return i

    def scan_code(i: int, stop_at_closing_brace: bool = False) -> int:
        can_start_regex = True
        brace_depth = 0
        while i < n:
            c = source[i]
            if stop_at_closing_brace and c == "}" and brace_depth == 0:
                return i + 1
            if c == "/" and i + 1 < n and source[i + 1] == "/":
                start = i
                i += 2
                while i < n and source[i] not in "\r\n":
                    i += 1
                blank(start, i)
                continue
            if c == "/" and i + 1 < n and source[i + 1] == "*":
                start = i
                i += 2
                while i + 1 < n and source[i:i + 2] != "*/":
                    i += 1
                i = min(n, i + 2)
                blank(start, i)
                continue
            if c in "'\"":
                quote = c
                start = i
                i += 1
                while i < n:
                    if source[i] == "\\":
                        i += 2
                        continue
                    if source[i] == quote:
                        i += 1
                        break
                    i += 1
                blank(start, i)
                can_start_regex = False
                continue
            if c == "`":
                i = scan_template(i)
                can_start_regex = False
                continue
            if c == "/" and can_start_regex:
                start = i
                i += 1
                in_class = False
                while i < n:
                    ch = source[i]
                    if ch == "\\":
                        i += 2
                        continue
                    if ch == "[":
                        in_class = True
                    elif ch == "]":
                        in_class = False
                    elif ch == "/" and not in_class:
                        i += 1
                        while i < n and source[i].isalpha():
                            i += 1
                        break
                    i += 1
                blank(start, i)
                can_start_regex = False
                continue

            if c.isspace():
                i += 1
                continue
            if c in "([{=,:;!?&|+*-~%^<>":
                if c == "{":
                    brace_depth += 1
                can_start_regex = True
            elif c == "}":
                if brace_depth:
                    brace_depth -= 1
                can_start_regex = False
            elif c == ")" or c == "]":
                can_start_regex = False
            else:
                can_start_regex = False
            i += 1
        return i

    scan_code(0)
    return "".join(out)


def assert_template_interpolation_is_scanned() -> None:
    fixture = "const a = `literal eval(`; const b = `safe ${value}; ${eval(\"bad\")}`;"
    masked = _mask_js_literals(fixture)
    assert "literal eval(" not in masked
    assert re.search(r"\beval\s*\(", masked), "template interpolation was incorrectly masked"


def assert_no_dynamic_code(text: str) -> None:
    inline_scripts = re.findall(r"<script\b(?![^>]*\bsrc\s*=)[^>]*>(.*?)</script>", text, re.I | re.S)
    assert inline_scripts, "no inline application script found"
    masked = "\n".join(_mask_js_literals(script) for script in inline_scripts)
    assert not re.search(r"(?<![A-Za-z0-9_$])eval\s*\(", masked), "real eval(...) call detected"
    assert not re.search(r"\bnew\s+Function\s*\(", masked), "new Function(...) detected"


def assert_storage_boundaries(text: str) -> None:
    storage_calls = re.findall(r"localStorage\.(?:getItem|setItem|removeItem)\s*\(", text)
    assert storage_calls, "no localStorage contract found"
    assert "localStorage.setItem(LS_SETTINGS, JSON.stringify(safeSettings))" in text
    assert "delete safeSettings.apiKeyLocal;" in text
    assert "delete safeSettings.apiKeyAnthropic;" in text
    assert "localStorage.setItem(LS_HISTORY, JSON.stringify(historyItems))" in text
    assert "localStorage.setItem(UI_LANG_KEY, uiLang)" in text
    assert not re.search(r"localStorage\.setItem\([^,]+,\s*JSON\.stringify\(settings\s*\)\)", text)

    # Persisted endpoint entries may carry a model, never an API key.
    safe_keys_block = text[text.index("const safeKeys = Object.create(null);") : text.index("localStorage.setItem(LS_SETTINGS", text.index("const safeKeys = Object.create(null);"))]
    assert "apiKey" not in safe_keys_block


def assert_local_data_registry(text: str) -> int:
    """Everything the app can store must be reachable by "Delete local data", and nothing can write behind the freeze."""
    app = strip_data_blocks(text)
    consts = dict(re.findall(r"^const (\w+) = '(mintforge_\w+)';", app, re.M))
    assert consts, "no mintforge_* storage key constants found"
    literals = re.findall(r"mintforge_\w+", app)
    unknown = sorted(set(literals) - set(consts.values()))
    assert not unknown, f"storage key literals that are not a registered constant: {unknown}"
    repeated = sorted(lit for lit in set(literals) if literals.count(lit) != 1)
    assert not repeated, f"storage key literals used outside their own constant: {repeated}"

    block = re.search(r"const LOCAL_DATA_CATEGORIES = \[(.*?)\n\];", app, re.S)
    assert block, "LOCAL_DATA_CATEGORIES registry missing"
    registered = [name.strip() for group in re.findall(r"storageKeys:\[([^\]]*)\]", block.group(1)) for name in group.split(",") if name.strip()]
    assert sorted(registered) == sorted(consts), f"registry {sorted(registered)} does not match the storage key constants {sorted(consts)}"
    assert len(registered) == len(set(registered)), "a storage key belongs to more than one category"

    calls = re.findall(r"localStorage\.(?:getItem|setItem|removeItem)\s*\(\s*([^,)\s]+)", app)
    assert calls and all(arg in consts for arg in calls), f"storage called with something other than a registered constant: {sorted(set(calls) - set(consts))}"

    # Code outside strings and comments: no way to store or erase data that the wipe does not know about.
    scripts = re.findall(r"<script\b(?![^>]*\bsrc\s*=)[^>]*>(.*?)</script>", app, re.I | re.S)
    masked = "\n".join(_mask_js_literals(script) for script in scripts)
    for forbidden in (r"localStorage\s*\.\s*clear\s*\(", r"\bsessionStorage\b", r"\bindexedDB\b", r"document\s*\.\s*cookie\b", r"\bcookieStore\b", r"\bcaches\s*\.", r"navigator\s*\.\s*storage\b"):
        assert not re.search(forbidden, masked), f"storage mechanism the local-data wipe does not cover: {forbidden}"

    # Exactly these writers (value = number of setItem calls inside each), each skipping the write while the wipe has frozen the data.
    # persistHistoryAndProjects writes two keys and puts the first back if the second write fails, hence three calls.
    writers = {"persistSettings": 1, "persistHistory": 1, "persistProjects": 1, "persistHistoryAndProjects": 3, "persistSkills": 1, "persistUserTemplates": 1, "saveUiLanguage": 1}
    assert len(re.findall(r"localStorage\.setItem\(", masked)) == sum(writers.values()), "a storage write exists outside the frozen writers"
    for name in writers:
        head = re.search(rf"function {name}\(\)\{{(.*?)localStorage\.setItem", app, re.S)
        assert head and "if(localDataFrozen) return false;" in head.group(1), f"{name} can write while local data is frozen"
    return len(consts)


def assert_html_escaping(text: str) -> None:
    helper = re.search(r"function escapeHtml\(s\)\{(.*?)\n\}", text, re.S)
    assert helper, "escapeHtml() definition missing"
    body = helper.group(1)
    assert "textContent = s" in body and "return d.innerHTML" in body
    markdown = re.search(r"function renderMarkdownToHtml\(raw\)\{(.*?)\n\}", text, re.S)
    assert markdown and "const escaped = escapeHtml(raw);" in markdown.group(1)

    # Explicitly protect the dynamic values that reach innerHTML at important
    # rendering boundaries.
    for required in (
        "escapeHtml(modelName)",
        "escapeHtml(q)",
        "escapeHtml(conn.label)",
        "escapeHtml(shortExcerpt)",
        "addMeta = (text) => { const span = document.createElement('span'); span.textContent = text;",
    ):
        assert required in text, f"expected escaping contract missing: {required}"


def assert_cloud_hint_uses_dom_text(text: str) -> None:
    match = re.search(r"function showCloudProviderHint\(cloudId\)\{(.*?)\n\}", text, re.S)
    assert match, "showCloudProviderHint() definition missing"
    body = match.group(1)
    assert "createElement('span')" in body
    assert "textContent = keySource" in body
    assert "textContent = info.model" in body
    assert "createTextNode('.')" in body
    assert "note" not in body
    assert "box.innerHTML = prefix" not in body


def assert_external_navigation(text: str) -> None:
    keeps_opener = 0
    for match in re.finditer(r"window\.open\((.*?)\)", text, re.S):
        args = match.group(1)
        if "BITACORA_WINDOW_NAME" in args:
            keeps_opener += 1  # the Dev Log tab answers through window.opener, so this one call cannot use noopener
            continue
        assert "noopener" in args, f"window.open without noopener: {args[:160]}"
    assert keeps_opener == 1, f"exactly one window.open may keep window.opener (the Dev Log tab), found {keeps_opener}"
    for tag in re.findall(r"<a\b[^>]*target\s*=\s*['\"]_blank['\"][^>]*>", text, re.I):
        assert re.search(r"\brel\s*=\s*['\"][^'\"]*noopener", tag, re.I), f"_blank link missing rel=noopener: {tag}"


def assert_dependencies(parser: ResourceParser, text: str) -> None:
    """Every script, stylesheet and font ships inside the file: no CDN, no SRI to maintain, nothing to fetch at start-up."""
    external = [a.get("src") or a.get("href") for a in parser.scripts + parser.links
                if re.match(r"(?:https?:)?//", a.get("src") or a.get("href") or "")]
    assert not external, "the page must not load anything from the network: " + ", ".join(external)
    assert not re.search(r"cdnjs\.cloudflare\.com|cdn\.jsdelivr|unpkg\.com|fonts\.googleapis|fonts\.gstatic", text), "a CDN or font service is still referenced"
    assert_no_third_party_requests(parser)


# Fonts are embedded (no request to Google, so no IP address is sent to a third party); each file is pinned by the
# SHA-256 of its bytes, taken from the official npm packages @fontsource-variable/* 5.3.0.
EMBEDDED_FONTS = {
    "@fontsource-variable/inter@5.3.0/files/inter-latin-wght-normal.woff2":
        ("Inter", "3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62"),
    "@fontsource-variable/jetbrains-mono@5.3.0/files/jetbrains-mono-latin-wght-normal.woff2":
        ("JetBrains Mono", "18be452724bfdc236c074ca94a249a7f41a86752c7d04ab258ce9ed5651f6a7e"),
}
FONT_BLOCK_RE = re.compile(r"<style\b([^>]*\bdata-font=\"([^\"]+)\"[^>]*)>(.*?)</style\s*>", re.I | re.S)
FONT_BYTES_BUDGET = 150_000  # measured: 88,660 bytes (+118 KB of base64); a heavier font set needs a new decision


def app_css(text: str) -> str:
    return "\n".join(body for attrs, body in re.findall(r"<style\b([^>]*)>(.*?)</style\s*>", text, re.S | re.I) if "data-font=" not in attrs)


def assert_self_hosted_fonts(text: str) -> int:
    found = {}
    for attrs, name, body in FONT_BLOCK_RE.findall(text):
        assert name not in found, f"duplicate embedded font: {name}"
        found[name] = (attrs, body)
    assert set(found) == set(EMBEDDED_FONTS), f"embedded fonts differ from the pinned set: {sorted(set(found) ^ set(EMBEDDED_FONTS))}"
    total, families, widest = 0, set(), {}
    for name, (family, digest) in EMBEDDED_FONTS.items():
        attrs, body = found[name]
        assert f'data-sha256="{digest}"' in attrs, f"{name}: the declared digest is not the pinned one"
        uris = re.findall(r"url\(data:font/woff2;base64,([A-Za-z0-9+/=]+)\)", body)
        assert len(uris) == 1, f"{name}: expected exactly one embedded woff2 data URI"
        raw = base64.b64decode(uris[0], validate=True)
        assert raw[:4] == b"wOF2", f"{name}: not a WOFF2 file"
        assert hashlib.sha256(raw).hexdigest() == digest, f"{name}: the embedded bytes do not match the pinned SHA-256"
        assert re.search(rf"font-family:'{re.escape(family)}'", body), f"{name}: @font-face does not declare '{family}'"
        assert re.search(r"font-display:swap", body) and "format('woff2')" in body and "unicode-range:" in body, f"{name}: incomplete @font-face"
        assert "SIL Open Font License" in body and "Copyright" in body, f"{name}: the font credit and licence notice are missing"
        weights = re.search(r"font-weight:(\d+) (\d+)", body)
        assert weights, f"{name}: a variable font must declare its weight range"
        widest[family] = (int(weights.group(1)), int(weights.group(2)))
        families.add(family)
        total += len(raw)
    assert total <= FONT_BYTES_BUDGET, f"embedded fonts weigh {total} bytes (budget {FONT_BYTES_BUDGET})"
    css = app_css(text)
    tokens = dict(re.findall(r"--font-(sans|mono):([^;]+);", css))
    assert set(tokens) == {"sans", "mono"}, "font tokens --font-sans/--font-mono are missing"
    for kind, value in tokens.items():
        first = value.split(",")[0].strip().strip("'\"")
        assert first in families, f"--font-{kind} starts with '{first}', which is not an embedded family"
        assert "," in value, f"--font-{kind} needs system fallbacks after the embedded family"
    assert not re.search(r"@import|url\(\s*['\"]?https?:", css), "the page CSS must not request anything from the network"
    assert "fonts.googleapis.com" not in text and "fonts.gstatic.com" not in text, "a reference to Google Fonts is back"
    used = {int(w) for w in re.findall(r"font-weight:\s*(\d{3})\b", css)}
    for family, (low, high) in widest.items():
        assert all(low <= w <= high for w in used), f"{family}: weights {sorted(used)} fall outside the embedded range {low}-{high}"
    return len(found)


def assert_no_third_party_requests(parser) -> None:
    """Nothing may be requested before the person has chosen a provider: no stylesheet, font service or resource hint."""
    hosts = {a.get("href", "") for a in parser.links if re.match(r"(?:https?:)?//", a.get("href", ""))}
    assert not hosts, "stylesheet or link to an external origin: " + ", ".join(sorted(hosts))
    assert not any(a.get("rel") in ("preconnect", "dns-prefetch", "preload", "prefetch") for a in parser.links), "resource hints would contact a third party before any consent"


def assert_vendored_code(text: str) -> int:
    found: dict[str, str] = {}
    order: list[str] = []
    for kind, attrs, name, body in VENDOR_RE.findall(text):
        assert name not in found, f"duplicate vendored block: {name}"
        assert not re.search(r"\b(?:src|href)\s*=", attrs), f"vendored block must be inline: {name}"
        assert body.startswith("\n"), f"vendored block must start on a new line: {name}"
        assert kind.lower() == ("style" if name.endswith(".css") else "script"), f"{name}: wrong element <{kind}>"
        content = body[1:]
        digest = hashlib.sha256(content.encode("utf-8")).hexdigest()
        declared = re.search(r'data-sha256="([0-9a-f]{64})"', attrs)
        assert declared and declared.group(1) == digest, f"{name}: data-sha256 does not match the block content"
        upstream = content
        if name == CSS_NAME:
            assert content.count(CSS_SPACE_LINE + "\n") == 1, f"{name}: the line that upstream ends with a space is missing or repeated"
            upstream = content.replace(CSS_SPACE_LINE + "\n", CSS_SPACE_LINE + " \n")
        assert VENDORED.get(name) == hashlib.sha256(upstream.encode("utf-8")).hexdigest(), f"{name}: content differs from the pinned upstream file"
        if name.endswith(".js"):
            assert content.startswith(MIT_HEADER), f"{name}: upstream MIT notice missing"
        found[name] = digest
        order.append(name)
    assert set(found) == set(VENDORED), f"vendored blocks differ from the pinned set: {sorted(set(found) ^ set(VENDORED))}"
    # load order matters: the core first, then the add-ons that extend it, and each add-on after what it needs
    for earlier, later in [("lib/codemirror.js", "mode/shell/shell.js"), ("lib/codemirror.js", "addon/dialog/dialog.js"),
                           ("addon/search/searchcursor.js", "addon/search/search.js"), ("addon/dialog/dialog.js", "addon/search/search.js"),
                           # the PHP mode is built on the HTML-mixed and C-like modes, and HTML-mixed on XML, JavaScript and CSS
                           ("mode/xml/xml.js", "mode/htmlmixed/htmlmixed.js"), ("mode/javascript/javascript.js", "mode/htmlmixed/htmlmixed.js"),
                           ("mode/css/css.js", "mode/htmlmixed/htmlmixed.js"), ("mode/htmlmixed/htmlmixed.js", "mode/php/php.js"),
                           ("mode/clike/clike.js", "mode/php/php.js"),
                           # the Rust mode is built on the simple-mode add-on
                           ("addon/mode/simple.js", "mode/rust/rust.js"),
                           # the Lua mode only needs the core
                           ("lib/codemirror.js", "mode/lua/lua.js")]:
        e = next(n for n in order if n.endswith(earlier))
        l = next(n for n in order if n.endswith(later))
        assert order.index(e) < order.index(l), f"{e} must load before {l}"
    return len(found)


# The page declares its own Content-Security-Policy (a <meta>, because the file is opened from disk or served by anything).
# 'unsafe-inline' stays for script and style because the application is one hand-editable file; everything else is closed.
CSP_ALLOWED = {
    "default-src": {"'none'"},
    "script-src": {"'unsafe-inline'"},
    "style-src": {"'unsafe-inline'"},
    "img-src": {"data:", "blob:"},
    "font-src": {"data:"},
    "connect-src": {"http:", "https:", "ws:", "wss:"},   # the only open door: the model server the person chooses
    "object-src": {"'none'"},
    "base-uri": {"'none'"},
    "form-action": {"'none'"},
}
CSP_REQUIRED_EXACT = ("default-src", "script-src", "style-src", "object-src", "base-uri", "form-action")


def assert_content_security_policy(text: str) -> int:
    metas = re.findall(r"<meta\b[^>]*http-equiv=\"Content-Security-Policy\"[^>]*>", text, re.I)
    assert len(metas) == 1, f"expected exactly one Content-Security-Policy meta, found {len(metas)}"
    head = text[: text.index("</head>")]
    assert head.index(metas[0]) < min(i for i in (head.find("<script"), head.find("<style"), head.find("<link")) if i >= 0), \
        "the policy must come before the first script, style or link: it only governs what follows it"
    content = re.search(r'content="([^"]*)"', metas[0]).group(1)
    policy: dict[str, list[str]] = {}
    for part in filter(None, (p.strip() for p in content.split(";"))):
        name, *values = part.split()
        assert name not in policy, f"duplicate CSP directive {name}"
        policy[name] = values
    unknown = set(policy) - set(CSP_ALLOWED)
    assert not unknown, "unexpected CSP directive(s): " + ", ".join(sorted(unknown))
    for name in CSP_REQUIRED_EXACT:
        assert set(policy.get(name, [])) == CSP_ALLOWED[name], f"CSP {name} must be exactly {sorted(CSP_ALLOWED[name])}, got {policy.get(name)}"
    for name, values in policy.items():
        assert set(values) <= CSP_ALLOWED[name], f"CSP {name} allows more than intended: {sorted(set(values) - CSP_ALLOWED[name])}"
    assert not re.search(r"unsafe-eval|wasm-unsafe-eval|\*|https?://|'unsafe-hashes'", content), "CSP must not open eval, wildcards or named hosts"
    # the closed doors must not be needed by the page itself
    assert not re.search(r"<(?:form|base|object|embed|iframe|frame)\b", strip_data_blocks(text), re.I), "the page uses an element the policy forbids"
    return len(policy)


def strip_data_blocks(text: str) -> str:
    """Remove embedded third-party blocks and fonts so markup checks look at the application only."""
    return re.sub(r"<(script|style)\b[^>]*\b(?:data-vendor|data-font)=[^>]*>.*?</\1\s*>", "", text, flags=re.S | re.I)


def assert_crypto_contract(text: str) -> None:
    assert re.search(r"const PWD_KDF_ITERATIONS = 600000;", text), "PBKDF2 baseline changed unexpectedly"
    assert "hash:'SHA-256'" in text
    assert "const PWD_MIN_LENGTH = 8;" in text, "minimum length for a new encryption password changed unexpectedly"
    assert re.search(r"needsConfirm && Array\.from\(p1\)\.length < PWD_MIN_LENGTH", text), "a new encryption password is not checked against the minimum length"
    assert "passwordCandidates(password)[0]" in text, "new files must derive the key from the NFC form of the password"
    assert "name:'AES-GCM', length:256" in text
    assert "crypto.getRandomValues(new Uint8Array(16))" in text
    assert "crypto.getRandomValues(new Uint8Array(12))" in text
    assert "salt.length !== 16 || iv.length !== 12" in text
    assert "ciphertext.length < 17" in text
    assert "encObj.encrypted !== true" in text


def main() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    parser = ResourceParser()
    parser.feed(text)
    assert_template_interpolation_is_scanned()
    assert_no_dynamic_code(text)
    assert_storage_boundaries(text)
    stored_keys = assert_local_data_registry(text)
    assert_html_escaping(text)
    assert_cloud_hint_uses_dom_text(text)
    assert_external_navigation(text)
    assert_dependencies(parser, text)
    vendored = assert_vendored_code(text)
    fonts = assert_self_hosted_fonts(text)
    policy = assert_content_security_policy(text)
    assert_crypto_contract(text)
    print(f"PASS  security: no dynamic code, storage boundaries, {stored_keys} storage keys all covered by the local-data wipe, HTML escaping, navigation, nothing loaded from the network, {vendored} pinned vendored blocks, {fonts} embedded fonts (no font service), CSP with {policy} directives, crypto contract")


if __name__ == "__main__":
    main()
