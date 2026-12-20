#!/usr/bin/env python3
from __future__ import annotations

import base64
import math
import colorsys
import re
import sys
import struct
import zlib
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# No .gitignore in the repository: importing a sibling module must not leave a __pycache__ folder
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import aesthetic_score  # noqa: E402
HTML = ROOT / 'script' / 'LinuxMint-Scripter.html'


def hex_to_luminance(value: str) -> float:
    value = value.lstrip('#')
    if len(value) == 3:
        value = ''.join(ch * 2 for ch in value)
    channels = [int(value[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]


def contrast(fg: str, bg: str) -> float:
    a, b = hex_to_luminance(fg), hex_to_luminance(bg)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)


class A11yParser(HTMLParser):
    VOID = {'area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr'}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.labels: set[str] = set()
        self.elements: list[dict[str, str]] = []
        self.stack: list[dict[str, str]] = []
        self.text_stack: list[list[str]] = []
        self.images: list[dict[str, str]] = []
        self.label_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {k: v or '' for k, v in attrs}
        if tag == 'label':
            if data.get('for'):
                self.labels.add(data['for'])
            self.label_depth += 1
        if tag in {'button', 'input', 'textarea', 'select'}:
            item = {'tag': tag, **data}
            if self.label_depth > 0:
                item['_wrapped_label'] = '1'
            self.elements.append(item)
            if tag not in self.VOID:
                self.stack.append(item)
                self.text_stack.append([])
        elif tag == 'img':
            self.images.append(data)
        elif tag not in self.VOID and self.stack:
            self.stack[-1]['_nested'] = '1'

    def handle_endtag(self, tag: str) -> None:
        if tag == 'label' and self.label_depth:
            self.label_depth -= 1
        if tag in {'button','input','textarea','select'} and self.stack and self.stack[-1].get('tag') == tag:
            item = self.stack.pop()
            item['_text'] = ' '.join(self.text_stack.pop()).strip()
            for existing in self.elements:
                if existing is item:
                    existing.update(item)
                    break

    def handle_data(self, data: str) -> None:
        if self.text_stack:
            self.text_stack[-1].append(data)


def test_metadata(text: str) -> None:
    assert re.search(r'<meta[^>]+name=["\']viewport["\'][^>]+content=["\']width=device-width,\s*initial-scale=1(?:\.0)?', text, re.I), 'viewport meta missing or incomplete'
    assert re.search(r'<html\b[^>]*\blang=["\']en["\']', text, re.I), 'HTML lang=en missing'


# Matte palettes, pinned token by token: flat dark surfaces, no tint layers. "default" is the Linux Mint tab (green accent);
# "linux" is the Linux tab (graphite surfaces, amber accent) and only overrides what differs.
PALETTES = {
    'default': {
        '--bg-void': '#020a06', '--bg-panel': '#04120b', '--bg-panel-2': '#061a11', '--bg-elevated': '#0a2117',
        '--bg-input': '#020e08', '--border': '#0e3122', '--border-bright': '#1e4d39', '--text-primary': '#c4d9ce',
        '--text-dim': '#8bb19e', '--text-faint': '#779988', '--scrim': 'rgba(2,8,5,.78)', '--accent': '#86be43',
        '--accent-soft': '#5f9330', '--accent-ink': '#0b1605', '--danger': '#ff6f61', '--warn': '#ffb454',
    },
    'linux': {
        '--bg-void': '#05080c', '--bg-panel': '#0a0e15', '--bg-panel-2': '#0f151c', '--bg-elevated': '#141b24',
        '--bg-input': '#070b10', '--border': '#1f2834', '--border-bright': '#344153', '--text-primary': '#cdd4de',
        '--text-dim': '#9aa8ba', '--text-faint': '#8490a1', '--scrim': 'rgba(3,5,9,.78)', '--accent': '#f0b43c',
        '--accent-soft': '#c98f1d', '--accent-ink': '#14100a', '--danger': '#ff6f61', '--warn': '#ffb454',
    },
}
# (foreground token, background token, minimum WCAG ratio, what it protects): checked on every theme.
CONTRAST_PAIRS = (
    ('--text-primary', '--bg-void', 7.0, 'primary text on the page background'),
    ('--text-dim', '--bg-panel', 6.0, 'secondary text on panels'),
    ('--text-faint', '--bg-elevated', 4.5, 'hint text on the lightest surface'),
    ('--accent-ink', '--accent', 7.0, 'text on the accent button'),
    ('--accent', '--bg-void', 7.0, 'accent on the page background'),
    ('--accent', '--bg-elevated', 7.0, 'accent on elevated surfaces'),
    ('--accent-soft', '--bg-elevated', 4.5, 'soft accent text on elevated surfaces'),
    ('--danger', '--bg-panel', 4.5, 'danger text on panels'),
    ('--warn', '--bg-panel', 4.5, 'warning text on panels'),
)
EDITOR_KEYWORD = '#b5e07a'


def parsed_themes(text: str) -> dict[str, dict[str, str]]:
    rules = aesthetic_score.parse_rules(aesthetic_score.extract_css(text))
    return aesthetic_score.theme_token_sets(rules)


def test_css_tokens_and_contrast(text: str) -> None:
    themes = parsed_themes(text)
    assert set(themes) == set(PALETTES), f'unexpected themes {sorted(themes)}: pin the new theme in PALETTES'
    assert re.search(r'\.cm-s-mintforge \.cm-keyword\s*\{\s*color\s*:\s*' + EDITOR_KEYWORD, text, re.I), 'editor keyword colour changed'
    for theme, palette in PALETTES.items():
        for token, expected in palette.items():
            actual = re.sub(r'\s+', '', themes[theme].get(token, '')).lower()
            assert actual == expected, f'{theme}: {token} is {actual or "missing"}, expected {expected}'
        # WCAG AA/AAA checks for the combinations intentionally used by the UI.
        for fg, bg, minimum, label in CONTRAST_PAIRS:
            value = contrast(palette[fg], palette[bg])
            assert value >= minimum, f'{theme}: {label} contrast {value:.2f}:1 is below {minimum}:1'
        value = contrast(EDITOR_KEYWORD, palette['--bg-panel'])
        assert value >= 4.5, f'{theme}: editor keyword colour on panels contrast {value:.2f}:1 is below 4.5:1'


def veil_report(css: str) -> list[str]:
    rules = aesthetic_score.parse_rules(css)
    return aesthetic_score.veil_findings(rules, aesthetic_score.theme_token_sets(rules))


def test_no_veil(text: str) -> None:
    """Matte surfaces: nothing may paint a haze over the content (the old whitish glow looked like opaque lenses)."""
    found = aesthetic_score.veil_findings(*(lambda rules: (rules, aesthetic_score.theme_token_sets(rules)))(
        aesthetic_score.parse_rules(aesthetic_score.extract_css(text))))
    assert not found, 'the interface is veiled by: ' + '; '.join(found[:8])


def test_veil_detector_detects_regressions() -> None:
    clean = ':root{--scrim:rgba(2,8,5,.78)} .overlay{position:fixed; inset:0; background:var(--scrim)} .box{background:var(--bg-panel); box-shadow:0 14px 34px rgba(0,0,0,.6), 0 0 0 3px color-mix(in srgb, var(--accent) 10%, transparent)}'
    assert veil_report(clean) == [], 'a flat stylesheet was reported as veiled'
    # The old look: every row is one way of putting a haze over the page; each must be reported by its own rule.
    regressions = {
        'gradient layer': ':root{--scrim:rgba(2,8,5,.78)} body{background:radial-gradient(900px 500px at 80% -10%, rgba(134,190,67,.12), transparent 60%), #020a06}',
        'frosted glass': ':root{--scrim:rgba(2,8,5,.78)} .overlay{backdrop-filter:blur(6px)}',
        'coloured glow': ':root{--scrim:rgba(2,8,5,.78)} .panel{box-shadow:0 0 40px var(--accent-glow)}',
        'light translucent layer': ':root{--scrim:rgba(2,8,5,.78)} .card{background:rgba(255,255,255,.05)}',
        'full-bleed painted pseudo-element': ':root{--scrim:rgba(2,8,5,.78)} .app::after{content:""; position:fixed; inset:0; background:#101010}',
        'full-screen layer without the solid --scrim': ':root{--scrim:rgba(2,8,5,.78)} .overlay{position:fixed; inset:0; background:rgba(5,12,9,.55)}',
        '--scrim must be a dark colour': ':root{--scrim:rgba(220,230,225,.5)} .overlay{position:fixed; inset:0; background:var(--scrim)}',
    }
    for label, css in regressions.items():
        assert any(label in item for item in veil_report(css)), f'veil went unnoticed: {label}'


SCORE_FLOOR = 95.0
METRIC_FLOORS = {'contrast': 100, 'states': 95, 'type_scale': 100, 'responsive': 100, 'touch_targets': 100,
                 'radius_consistency': 100, 'motion': 100, 'polish_details': 100, 'token_discipline': 90, 'spacing_rhythm': 80}


def test_scorecard(text: str) -> float:
    result = aesthetic_score.compute(text)
    weak = {name: round(score, 1) for name, (score, _) in result['parts'].items() if score < METRIC_FLOORS[name]}
    assert not weak, f'aesthetic metrics below their floor: {weak}'
    assert result['total'] >= SCORE_FLOOR, f"aesthetic score {result['total']:.1f} is below the floor {SCORE_FLOOR}"
    return result['total']


def test_scorecard_detects_regressions() -> None:
    good = '<meta name="viewport" content="width=device-width"><style>:root{--bg-void:#000000;--bg-panel:#000000;--bg-panel-2:#000000;--bg-elevated:#000000;--bg-input:#000000;--text-primary:#ffffff;--text-dim:#ffffff;--text-faint:#ffffff;--accent:#ffffff;--accent-soft:#ffffff;--danger:#ffffff;--warn:#ffffff}button{cursor:pointer;font-size:14px}</style>'
    assert aesthetic_score.compute(good)['parts']['contrast'][0] == 100
    bad_contrast = good.replace('--text-faint:#ffffff', '--text-faint:#101010')
    assert aesthetic_score.compute(bad_contrast)['parts']['contrast'][0] < 100, 'low-contrast hint text went unnoticed'
    tiny = good.replace('font-size:14px', 'font-size:9px')
    assert aesthetic_score.compute(tiny)['parts']['type_scale'][0] < 100, 'sub-11px text went unnoticed'
    animated = good.replace('button{', 'button{animation:spin 1s infinite;')
    assert aesthetic_score.compute(animated)['parts']['motion'][0] < 100, 'animation without prefers-reduced-motion went unnoticed'
    assert aesthetic_score.compute(good)['parts']['states'][0] < 50, 'a button without focus/hover/active states scored well'


def test_palette_uses_linux_mint_green(text: str) -> None:
    """The brand green is the accent and no vivid cyan/blue colour remains in CSS or JS."""
    app = re.sub(r'<(script|style)\b[^>]*\bdata-vendor=[^>]*>.*?</\1\s*>\n?', '', text, flags=re.S | re.I)
    assert re.search(r'--accent\s*:\s*#86be43', app, re.I), 'accent must be the Linux Mint green #86BE43'
    colours = {m.group(0).lower() for m in re.finditer(r'#[0-9a-fA-F]{6}\b', app)}
    colours |= {'#%02x%02x%02x' % tuple(int(g) for g in m.groups())
                for m in re.finditer(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)', app)}
    cool = []
    for value in sorted(colours):
        r, g, b = (int(value[i:i + 2], 16) / 255 for i in (1, 3, 5))
        hue, lightness, saturation = colorsys.rgb_to_hls(r, g, b)
        if 165 <= hue * 360 <= 260 and saturation >= 0.5 and lightness >= 0.2:
            cool.append(value)
    assert not cool, 'vivid cyan/blue colours found (use the Linux Mint green palette): ' + ', '.join(cool)


def test_focus_contract(text: str) -> None:
    assert ':focus-visible' in text, 'no focus-visible rule exists'
    assert re.search(r':focus-visible\s*\{[^}]*outline\s*:', text), 'focus-visible does not define an outline'
    # Where the stylesheet suppresses outline on :focus, it must replace it
    # with another visible signal (border and/or box-shadow).
    for match in re.finditer(r'[^}]*:focus\s*\{([^}]*)\}', text, re.S):
        body = match.group(1)
        if re.search(r'outline\s*:\s*none', body, re.I):
            assert re.search(r'(?:border(?:-[a-z]+)?\s*:|box-shadow\s*:)', body, re.I), f'outline removed without replacement: {match.group(0)[:180]}'


def test_accessible_names(text: str) -> None:
    parser = A11yParser()
    parser.feed(text)
    for img in parser.images:
        assert 'alt' in img, 'image without alt text'
    for el in parser.elements:
        tag = el['tag']
        eid = el.get('id','')
        aria = el.get('aria-label','') or el.get('aria-labelledby','') or el.get('title','')
        label = eid in parser.labels or el.get('_wrapped_label') == '1'
        text_name = el.get('_text','')
        if tag == 'button':
            assert aria or text_name, f'button lacks an accessible name: {el}'
        elif tag in {'input','textarea','select'}:
            typ = el.get('type','').lower()
            if typ == 'hidden' or 'hidden' in el:
                continue
            assert aria or label, f'{tag} lacks label/aria name: {el}'
    assert any(e.get('aria-label') for e in parser.elements), 'expected at least one explicit ARIA label'


def test_live_regions(text: str) -> None:
    # Toasts are the only transient status messages (including the end of an
    # iterative review): they must be announced politely, and each new toast
    # alone (aria-atomic=false), not the whole stack again.
    match = re.search(r'<div\b[^>]*\bid="toastStack"[^>]*>', text)
    assert match, 'toast stack element not found'
    tag = match.group(0)
    for attribute in ('role="status"', 'aria-live="polite"', 'aria-atomic="false"', 'aria-relevant="additions"'):
        assert attribute in tag, f'toast stack lacks {attribute}: {tag}'


EMOJI_RE = re.compile('[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B50\u2B55\uFE0F]')
ANALYSIS_LABELS = ('Análisis del código', 'Descargar el script', 'Abrir ShellCheck.net', 'Cargar un archivo', 'Mostrar en el chat')
ANALYSIS_BUTTONS = ('btnLintLoadFile', 'btnLintShow', 'btnLintDownloadRunner', 'btnLintDownloadScript', 'btnLintShellCheckNet')


def analysis_icon_report(text: str) -> list[str]:
    """Problems in the look of the analysis section: emoji where a sprite icon belongs, a dialog built unlike Install, dangling icon ids."""
    dialog = re.search(r'id="lintOverlay">(.*?)<!-- =+ ', text, re.S)
    functions = {name: re.search(r'\n(?:async )?function ' + name + r'\(.*?\)\{.*?\n\}\n', text, re.S)
                 for name in ('buildLintCard', 'fixLintWithAI')}
    if not dialog or not all(functions.values()):
        return ['the analysis dialog or the code of its chat card was not found']
    parts = {'dialog': dialog.group(1), **{name + '()': match.group(0) for name, match in functions.items()}}
    problems = [f'emoji {char!r} in the analysis {name}' for name, code in parts.items() for char in sorted(set(EMOJI_RE.findall(code)))]
    icon = r'<svg class="ico"[^>]*><use href="#i-[a-z0-9-]+"/></svg>'
    if not re.search(r'<div class="modal-title">' + icon + r'<h2 id="lintModalTitle">', parts['dialog']):
        problems.append('the dialog title is not an icon plus the h2 inside .modal-title, as in Install')
    problems += [f'{button} has no sprite icon before its label' for button in ANALYSIS_BUTTONS
                 if not re.search(r'id="' + button + r'">' + icon, parts['dialog'])]
    for label in ANALYSIS_LABELS:  # the dictionary is keyed by the plain Spanish label
        prefixes = re.findall(r"'([^'\n]*)" + re.escape(label) + r"':", text)
        if '' not in prefixes or any(EMOJI_RE.search(prefix) for prefix in prefixes):
            problems.append(f'dictionary entry {label!r} is missing or carries an emoji')
    symbols = set(re.findall(r'<symbol\b[^>]*\bid="(i-[a-z0-9-]+)"', text))
    refs = set(re.findall(r'href="#(i-[a-z0-9-]+)"', text)) | set(re.findall(r"""['"](i-[a-z0-9-]+)['"]""", text))
    return problems + [f'{ref} is used but has no symbol in the sprite' for ref in sorted(refs - symbols)]


def test_analysis_section_icons(text: str) -> None:
    problems = analysis_icon_report(text)
    assert not problems, 'the analysis section does not use the program icons: ' + '; '.join(problems[:8])


def test_analysis_section_detects_regressions(text: str) -> None:
    mutations = {
        'emoji in the dialog title': ('<h2 id="lintModalTitle">Code analysis</h2>', '<h2 id="lintModalTitle">\U0001F50D Code analysis</h2>'),
        'dialog button without icon': ('id="btnLintShow"><svg class="ico" aria-hidden="true"><use href="#i-chat"/></svg>', 'id="btnLintShow">'),
        'emoji in the card': ("paintIconText(fix, 'i-fix', langText('Fix with AI', 'Corregir con IA'))",
                              "paintIconText(fix, 'i-fix', langText('\u2728 Fix with AI', 'Corregir con IA'))"),
        'emoji in the Fix with AI message': ("langText('Fix with AI: ', 'Corregir con IA: ')", "langText('\U0001F50D Fix with AI: ', 'Corregir con IA: ')"),
        'emoji in a dictionary key': ("'Cargar un archivo':'Load a file',", "'\U0001F4C2 Cargar un archivo':'Load a file',"),
        'icon id without a symbol': ('<use href="#i-globe"/>', '<use href="#i-planet"/>'),
    }
    assert analysis_icon_report(text) == [], 'the analysis section was reported with problems before any change'
    for label, (old, new) in mutations.items():
        assert text.count(old) == 1, f'the anchor of this check moved: {label}'
        assert analysis_icon_report(text.replace(old, new)), f'regression went unnoticed: {label}'


NOTICE_TITLES = {'dangerGroup': ('', 'i-danger', 'potentially destructive commands detected'),
                 'syntaxGroup': (' warn', 'i-syntax', 'possible syntax issues (automatic check; false positives are possible)')}
NOTICE_LABELS = ('comandos potencialmente destructivos detectados',
                 'posibles problemas de sintaxis (revisión automática, puede tener falsos positivos)')


def notice_icon_report(text: str) -> list[str]:
    """Problems in the look of the notices under the editor: emoji where a sprite icon belongs, a title without its own icon,
    an icon that paints a fixed colour (it must follow the tokens of each tab), a title colour that is not a token."""
    banner = re.search(r'<div class="danger-banner" id="dangerBanner">(.*?)<ul id="syntaxList"></ul>', text, re.S)
    if not banner:
        return ['the notices under the editor were not found']
    problems = [f'emoji {char!r} in the notices under the editor' for char in sorted(set(EMOJI_RE.findall(banner.group(1))))]
    for group, (extra, icon, label) in NOTICE_TITLES.items():
        title = r'<div class="issue-group" id="' + group + r'">\s*<div class="title' + extra + r'">'
        if not re.search(title + r'<svg class="ico" aria-hidden="true" focusable="false"><use href="#' + icon + r'"/></svg>' + re.escape(label) + r'</div>', banner.group(1)):
            problems.append(f'{group}: the title is not the sprite icon {icon} followed by its text')
        symbol = re.search(r'<symbol id="' + icon + r'"[^>]*>.*?</symbol>', text, re.S)
        if not symbol:
            problems.append(f'{icon} has no symbol in the sprite')
            continue
        paints = re.findall(r'\b(?:fill|stroke|color|style)="([^"]*)"', symbol.group(0))
        problems += [f'{icon} paints {value!r}: only currentColor and none follow the tokens of each tab'
                     for value in paints if value not in ('currentColor', 'none') and not re.fullmatch(r'[0-9.]+', value)]
    for rule, token in (('.danger-banner .title', '--danger'), ('.danger-banner .title.warn', '--warn')):
        css = re.search(re.escape(rule) + r'\{[^}]*?\bcolor:([^;}]+)', text)
        if not css or css.group(1).strip() != f'var({token})':
            problems.append(f'{rule} does not take its colour from {token}')
    for label in NOTICE_LABELS:  # the dictionary is keyed by the plain Spanish label
        prefixes = re.findall(r"'([^'\n]*)" + re.escape(label) + r"':", text)
        if '' not in prefixes or any(EMOJI_RE.search(prefix) for prefix in prefixes):
            problems.append(f'dictionary entry {label!r} is missing or carries an emoji')
    return problems


def test_notice_icons(text: str) -> None:
    problems = notice_icon_report(text)
    assert not problems, 'the notices under the editor do not use the program icons: ' + '; '.join(problems[:8])


def test_notice_icons_detect_regressions(text: str) -> None:
    danger = '<div class="title"><svg class="ico" aria-hidden="true" focusable="false"><use href="#i-danger"/></svg>potentially'
    syntax = '<div class="title warn"><svg class="ico" aria-hidden="true" focusable="false"><use href="#i-syntax"/></svg>possible'
    mutations = {
        'emoji instead of the destructive icon': (danger, '<div class="title">\u26a0 potentially'),
        'emoji instead of the syntax icon': (syntax, '<div class="title warn">\U0001F9E9 possible'),
        'syntax title without icon': (syntax, '<div class="title warn">possible'),
        'destructive title with the other icon': (danger, danger.replace('#i-danger', '#i-syntax')),
        'icon id without a symbol': ('<use href="#i-syntax"/></svg>possible', '<use href="#i-puzzle"/></svg>possible'),
        'symbol with a fixed colour': ('<symbol id="i-danger" viewBox="0 0 24 24"><polygon points="12,3 19.8,7.5 19.8,16.5 12,21 4.2,16.5 4.2,7.5" fill="currentColor"',
                                       '<symbol id="i-danger" viewBox="0 0 24 24"><polygon points="12,3 19.8,7.5 19.8,16.5 12,21 4.2,16.5 4.2,7.5" fill="#ff6f61"'),
        'warning title with a fixed colour': ('.danger-banner .title.warn{color:var(--warn);}', '.danger-banner .title.warn{color:#ffb454;}'),
        'emoji in a dictionary key': ("'comandos potencialmente destructivos detectados':", "'\u26a0 comandos potencialmente destructivos detectados':"),
    }
    assert notice_icon_report(text) == [], 'the notices under the editor were reported with problems before any change'
    for label, (old, new) in mutations.items():
        assert text.count(old) == 1, f'the anchor of this check moved: {label}'
        assert notice_icon_report(text.replace(old, new)), f'regression went unnoticed: {label}'


# Chat notices: the glyph that opens a notice is painted as the program's own icon by splitNoticeGlyph. Only pictographs count:
# an arrow is a text character.
PICTOGRAPH = '[\U0001F000-\U0001FAFF\u2300-\u23FF\u25A0-\u27BF\u2B00-\u2BFF]'
GLYPH_OPENERS_THAT_ARE_NOT_NOTICES = {
    '\U0001F4CE': 'attachment label of a user message (the chips paint it)',
    '\U0001F5BC': 'image label of a user message (the chips paint it)',
    '\U0001F9D1': 'role heading of the exported conversation',
    '\U0001F916': 'role heading of the exported conversation',
    '\u2699': 'role heading of the exported conversation',
}


def chat_notice_glyph_report(text: str) -> list[str]:
    """Problems in the icons of the chat notices: the table, the pattern and the sprite of splitNoticeGlyph disagree, an icon paints a
    fixed colour, or a literal opens with a pictograph that no icon replaces (it would reach the chat as an emoji)."""
    function = re.search(r'\nfunction splitNoticeGlyph\(text\)\{(.*?)\n\}\n', text, re.S)
    if not function:
        return ['splitNoticeGlyph was not found']
    table = re.search(r'const icons = \{(.*?)\};', function.group(1), re.S)
    pattern = re.search(r'=\s*/\^\(([^)]*)\)', function.group(1))
    if not table or not pattern:
        return ['splitNoticeGlyph no longer has its table and its pattern']
    pairs = re.findall(r"'([^']+)':\s*'(i-[a-z0-9-]+)'", table.group(1))
    in_table, in_pattern = {glyph for glyph, _ in pairs}, set(pattern.group(1).split('|'))
    problems = [f'{glyph!r} is in the pattern but has no icon in the table' for glyph in sorted(in_pattern - in_table)]
    problems += [f'{glyph!r} has an icon in the table but the pattern never matches it' for glyph in sorted(in_table - in_pattern)]
    for glyph, icon in pairs:
        symbol = re.search(r'<symbol id="' + icon + r'"[^>]*>.*?</symbol>', text, re.S)
        if not symbol:
            problems.append(f'{glyph!r}: {icon} has no symbol in the sprite')
            continue
        paints = re.findall(r'\b(?:fill|stroke|color|style)="([^"]*)"', symbol.group(0))
        problems += [f'{icon} paints {value!r}: only currentColor and none follow the tokens of each tab'
                     for value in paints if value not in ('currentColor', 'none') and not re.fullmatch(r'[0-9.]+', value)]
    code = '\n'.join(re.findall(r'<script(?![^>]*data-vendor)(?![^>]*\bsrc=)[^>]*>(.*?)</script>', text, re.S))
    openers = {m.group(2) for m in re.finditer(r"""(['"`])(""" + PICTOGRAPH + r""")\uFE0F?[ \u00A0]""", code)}
    problems += [f'a literal opens with {glyph!r} and no icon replaces it (add it to splitNoticeGlyph or use a sprite icon)'
                 for glyph in sorted(openers - in_table - set(GLYPH_OPENERS_THAT_ARE_NOT_NOTICES))]
    problems += [f'{glyph!r} is allowed to open a literal but none does any more (remove it from the list)'
                 for glyph in sorted(set(GLYPH_OPENERS_THAT_ARE_NOT_NOTICES) - openers)]
    return problems


def test_chat_notice_glyphs(text: str) -> None:
    problems = chat_notice_glyph_report(text)
    assert not problems, 'the chat notices do not use the program icons: ' + '; '.join(problems[:8])


def test_chat_notice_glyphs_detect_regressions(text: str) -> None:
    pattern = '/^(\u26a0|\U0001F501|\u2705|\u23f3|\u2702|\U0001F9E9|\u270b)'
    mutations = {
        'glyph in the pattern without an icon': (pattern, pattern[:-1] + '|\U0001F514)'),
        'icon in the table the pattern never matches': (pattern, pattern.replace('|\u270b', '')),
        'icon id without a symbol': ("'\u2702': 'i-trim'", "'\u2702': 'i-scissors'"),
        'symbol with a fixed colour': ('<symbol id="i-compact" viewBox="0 0 24 24"><rect x="3.5" y="9.6" width="17" height="4.8" rx="2.2" fill="currentColor"',
                                       '<symbol id="i-compact" viewBox="0 0 24 24"><rect x="3.5" y="9.6" width="17" height="4.8" rx="2.2" fill="#ff6f61"'),
        'notice that opens with an emoji': ('function noticeIconHtml(key){', "const OPEN_NOTICE = '\U0001F514 something';\nfunction noticeIconHtml(key){"),
    }
    assert chat_notice_glyph_report(text) == [], 'the chat notices were reported with problems before any change'
    for label, (old, new) in mutations.items():
        assert text.count(old) == 1, f'the anchor of this check moved: {label}'
        assert chat_notice_glyph_report(text.replace(old, new)), f'regression went unnoticed: {label}'


def png_rgba_rows(data: bytes, name: str) -> tuple[int, int, list[bytearray]]:
    """Decode a non-interlaced 8-bit RGBA PNG into (width, height, rows of R, G, B, A bytes)."""
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'{name} is not a PNG'
    pos = 8
    width = height = bit_depth = color_type = interlace = None
    idat: list[bytes] = []
    while pos < len(data):
        assert pos + 8 <= len(data), f'{name} has a truncated chunk header'
        length = struct.unpack('>I', data[pos:pos + 4])[0]
        kind = data[pos + 4:pos + 8]
        chunk_end = pos + 12 + length
        assert chunk_end <= len(data), f'{name} has a truncated {kind.decode("ascii", "replace")} chunk'
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b'IHDR':
            assert length == 13, f'{name} has an invalid IHDR'
            width, height, bit_depth, color_type, compression, filtering, interlace = struct.unpack('>IIBBBBB', chunk)
            assert compression == 0 and filtering == 0, f'{name} uses unsupported PNG compression/filter method'
        elif kind == b'IDAT':
            idat.append(chunk)
        elif kind == b'IEND':
            break
        pos = chunk_end
    assert width and height and bit_depth == 8 and color_type == 6 and interlace == 0, f'{name} is not a non-interlaced 8-bit RGBA PNG'
    raw = zlib.decompress(b''.join(idat))
    stride = width * 4
    expected_len = height * (stride + 1)
    assert len(raw) == expected_len, f'{name} has unexpected decompressed pixel data length'
    prev = bytearray(stride)
    rows: list[bytearray] = []
    i = 0
    for _y in range(height):
        filter_type = raw[i]
        i += 1
        cur = bytearray(raw[i:i + stride])
        i += stride
        assert filter_type in {0,1,2,3,4}, f'{name} uses unsupported PNG filter {filter_type}'
        for x in range(stride):
            left = cur[x - 4] if x >= 4 else 0
            up = prev[x]
            up_left = prev[x - 4] if x >= 4 else 0
            if filter_type == 1:
                cur[x] = (cur[x] + left) & 0xFF
            elif filter_type == 2:
                cur[x] = (cur[x] + up) & 0xFF
            elif filter_type == 3:
                cur[x] = (cur[x] + ((left + up) // 2)) & 0xFF
            elif filter_type == 4:
                p = left + up - up_left
                pa = abs(p - left)
                pb = abs(p - up)
                pc = abs(p - up_left)
                predictor = left if pa <= pb and pa <= pc else (up if pb <= pc else up_left)
                cur[x] = (cur[x] + predictor) & 0xFF
        rows.append(cur)
        prev = cur
    return width, height, rows


def test_same_icon_everywhere(text: str) -> None:
    favicon = re.search(r'<link rel="icon" id="favicon" type="image/png" href="data:image/png;base64,([A-Za-z0-9+/=]+)"', text)
    assert favicon, 'the embedded PNG favicon was not found'
    try:
        f_width, f_height, _ = png_rgba_rows(base64.b64decode(favicon.group(1)), 'embedded favicon')
    except (zlib.error, struct.error, ValueError) as exc:
        raise AssertionError(f'the embedded favicon is not a readable PNG: {exc}') from exc
    assert (f_width, f_height) == (64, 64), f'the embedded favicon is {f_width}x{f_height}, not 64x64'
    header = re.search(r'<g class="logo-mint"><g transform="scale\(\.125\)">(.*?)</g></g>', text, re.S)
    assert header, 'the Mint logo of the header (.logo-mint) was not found'
    art = re.search(r'const mintArt = "((?:[^"\\]|\\.)*)";', text)
    assert art, 'mintArt (applyBrandIcon) was not found'
    assert header.group(1).replace('"', "'") == art.group(1), '.logo-mint and mintArt (applyBrandIcon) draw different artwork'
    assert "viewBox='0 0 256 256'>\" + mintArt" in text, 'the Mint favicon must draw mintArt on its own 256 x 256 grid'


def main() -> None:
    text = HTML.read_text(encoding='utf-8')
    test_metadata(text)
    test_css_tokens_and_contrast(text)
    test_no_veil(text)
    test_veil_detector_detects_regressions()
    test_palette_uses_linux_mint_green(text)
    score = test_scorecard(text)
    test_scorecard_detects_regressions()
    test_focus_contract(text)
    test_accessible_names(text)
    test_live_regions(text)
    test_analysis_section_icons(text)
    test_analysis_section_detects_regressions(text)
    test_notice_icons(text)
    test_notice_icons_detect_regressions(text)
    test_chat_notice_glyphs(text)
    test_chat_notice_glyphs_detect_regressions(text)
    test_same_icon_everywhere(text)
    print(f'PASS aesthetics: score {score:.1f}/100, viewport/lang, matte palettes pinned for both themes + WCAG contrasts, no veil (frosted glass, gradients, glows), Linux Mint green palette, visible focus, accessible names, toast live region, analysis section, editor notices and chat notices with own icons and no emoji')


if __name__ == '__main__':
    main()
