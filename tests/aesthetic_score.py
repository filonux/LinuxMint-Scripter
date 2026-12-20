#!/usr/bin/env python3
"""Aesthetic scorecard: objective, repeatable measurements of the application's CSS (standard library only).

Run `python3 tests/aesthetic_score.py` for the full report. test_aesthetics.py fails when the total
score drops below the recorded floor (a ratchet: raise the floor when the design improves).
"""
from __future__ import annotations

import colorsys
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'script' / 'LinuxMint-Scripter.html'

SURFACES = ('--bg-void', '--bg-panel', '--bg-panel-2', '--bg-elevated', '--bg-input')
# (text token, minimum WCAG contrast): primary text AAA; secondary, accent, status and hint text AA.
READING_TOKENS = (('--text-primary', 7.0), ('--text-dim', 4.5), ('--accent', 4.5), ('--accent-soft', 4.5),
                  ('--danger', 4.5), ('--warn', 4.5), ('--text-faint', 4.5))
WEIGHTS = {
    'contrast': 20, 'token_discipline': 15, 'states': 15, 'type_scale': 10, 'spacing_rhythm': 10,
    'responsive': 8, 'touch_targets': 7, 'radius_consistency': 5, 'motion': 5, 'polish_details': 5,
}
COLOR_LITERAL_RE = re.compile(r'#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(')
COLOR_PROPERTIES = ('color', 'background', 'background-color', 'border', 'border-color', 'border-left', 'border-right',
                    'border-top', 'border-bottom', 'outline', 'outline-color', 'fill', 'stroke', 'box-shadow',
                    'text-shadow', 'caret-color', 'accent-color')


def luminance(value: str) -> float:
    value = value.lstrip('#')
    channels = [int(value[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]


def contrast(fg: str, bg: str) -> float:
    a, b = luminance(fg), luminance(bg)
    return (max(a, b) + 0.05) / (min(a, b) + 0.05)


def extract_css(html: str) -> str:
    return '\n'.join(body for attrs, body in re.findall(r'<style\b([^>]*)>(.*?)</style\s*>', html, re.S | re.I) if 'data-font=' not in attrs and 'data-vendor=' not in attrs)


def parse_rules(css: str, context: str = '') -> list[tuple[str, str, str]]:
    """Return (media context, selector or at-rule head, body) for every rule, flattening @media/@supports."""
    css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)
    rules, index = [], 0
    while True:
        start = css.find('{', index)
        if start < 0:
            return rules
        head, depth, end = css[index:start].strip(), 1, start + 1
        while end < len(css) and depth:
            depth += {'{': 1, '}': -1}.get(css[end], 0)
            end += 1
        body = css[start + 1:end - 1]
        if head.startswith(('@media', '@supports')):
            rules += parse_rules(body, f'{context} {head}'.strip())
        else:
            rules.append((context, head, body))
        index = end


def declarations(body: str) -> list[tuple[str, str]]:
    return [(m.group(1).strip().lower(), m.group(2).strip()) for m in re.finditer(r'([a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)', body)]


def px_values(value: str) -> list[float]:
    return [float(n) for n in re.findall(r'(?<![\w.#-])(-?\d+(?:\.\d+)?)px\b', value)]


def tokens(css_rules) -> dict[str, str]:
    found: dict[str, str] = {}
    for _, head, body in css_rules:
        if head.strip() == ':root':
            found.update({name: value for name, value in declarations(body) if name.startswith('--')})
    return found


def theme_token_sets(css_rules) -> dict[str, dict[str, str]]:
    base = tokens(css_rules)
    themes = {'default': base}
    for _, head, body in css_rules:
        match = re.fullmatch(r'(?::root|html)\[data-mode="([\w-]+)"\]', head.strip())
        if match:
            themes[match.group(1)] = {**base, **{n: v for n, v in declarations(body) if n.startswith('--')}}
    return themes


def score_contrast(themes: dict[str, dict[str, str]]) -> tuple[float, dict]:
    results = []
    for theme, tok in themes.items():
        for name, minimum in READING_TOKENS:
            for surface in SURFACES:
                fg, bg = tok.get(name, ''), tok.get(surface, '')
                if re.fullmatch(r'#[0-9a-fA-F]{6}', fg) and re.fullmatch(r'#[0-9a-fA-F]{6}', bg):
                    results.append((f'{theme}:{name}', surface, contrast(fg, bg), minimum))
    passed = sum(1 for _, _, ratio, minimum in results if ratio >= minimum)
    worst = min(results, key=lambda r: r[2] / r[3])
    return 100 * passed / len(results), {'pairs': len(results), 'passed': passed,
                                        'weakest': f'{worst[0]} on {worst[1]} = {worst[2]:.2f}:1 (needs {worst[3]})'}


def score_token_discipline(rules) -> tuple[float, dict]:
    literal = variable = 0
    for _, head, body in rules:
        if head.strip() == ':root' or head.startswith('@'):
            continue
        for name, value in declarations(body):
            if name in COLOR_PROPERTIES:
                variable += 'var(--' in value
                literal += bool(COLOR_LITERAL_RE.search(value)) and 'var(--' not in value
    total = variable + literal
    return (100 * variable / total if total else 100.0), {'var()': variable, 'literal colours': literal}


def score_type_scale(rules) -> tuple[float, dict]:
    sizes = []
    for _, head, body in rules:
        if head.startswith('@'):
            continue
        for name, value in declarations(body):
            if name == 'font-size':
                sizes += px_values(value)
    distinct = sorted(set(sizes))
    small = sum(1 for s in sizes if s < 11)
    readable = 100 * (len(sizes) - small) / len(sizes) if sizes else 100.0
    score = max(0.0, readable - 6 * max(0, len(distinct) - 9))
    return score, {'declarations': len(sizes), 'distinct sizes': len(distinct), 'sizes under 11px': small,
                   'smallest': distinct[0] if distinct else None}


def score_spacing(rules) -> tuple[float, dict]:
    values = []
    for _, head, body in rules:
        if head.startswith('@'):
            continue
        for name, value in declarations(body):
            if name in {'padding', 'margin', 'gap', 'row-gap', 'column-gap'} or name.startswith(('padding-', 'margin-')):
                values += [abs(v) for v in px_values(value) if abs(v) > 1]
    if not values:
        return 100.0, {}
    on2 = sum(1 for v in values if v % 2 == 0) / len(values)
    on4 = sum(1 for v in values if v % 4 == 0) / len(values)
    return 100 * (0.7 * on2 + 0.3 * on4), {'values': len(values), 'multiple of 2px': f'{100 * on2:.0f}%', 'multiple of 4px': f'{100 * on4:.0f}%'}


def score_radius(rules) -> tuple[float, dict]:
    radii = set()
    for _, head, body in rules:
        if head.startswith('@'):
            continue
        for name, value in declarations(body):
            if name == 'border-radius':
                radii.update(v for v in px_values(value) if v)
    return max(0.0, 100 - 14 * max(0, len(radii) - 5)), {'distinct radii': len(radii), 'values': sorted(radii)}


def interactive_classes(rules) -> list[str]:
    names: list[str] = []
    for _, head, body in rules:
        if head.startswith('@') or 'cursor' not in body:
            continue
        if not any(n == 'cursor' and v.startswith('pointer') for n, v in declarations(body)):
            continue
        for selector in head.split(','):
            selector = selector.strip()
            if ':' in selector or '[' in selector or ' ' in selector or '>' in selector:
                continue
            if re.fullmatch(r'\.[\w-]+|button', selector) and selector not in names:
                names.append(selector)
    return names


def score_states(rules) -> tuple[float, dict]:
    heads = [h for _, h, _ in rules]
    global_focus = any(part.strip() in {':focus-visible', '*:focus-visible'} for head in heads for part in head.split(','))
    classes = interactive_classes(rules)
    cover = {'hover': 0, 'focus': 0, 'active': 0}
    for cls in classes:
        escaped = re.escape(cls)
        cover['hover'] += any(re.search(escaped + r'[^,{]*:hover', h) for h in heads)
        cover['focus'] += global_focus or any(re.search(escaped + r'[^,{]*:focus', h) for h in heads)
        cover['active'] += any(re.search(escaped + r'[^,{]*:active', h) for h in heads)
    n = max(1, len(classes))
    score = 100 * (0.40 * cover['hover'] + 0.35 * cover['focus'] + 0.25 * cover['active']) / n
    return score, {'interactive selectors': len(classes), **{f'{k} coverage': f'{v}/{len(classes)}' for k, v in cover.items()}}


def score_motion(rules) -> tuple[float, dict]:
    animated = bool(re.search(r'\banimation\s*:|\btransition\s*:', '\n'.join(b for _, h, b in rules)))
    reduced = any('prefers-reduced-motion' in c and 'reduce' in c for c, _, _ in rules)
    durations = [float(n) * (1000 if u == 's' else 1) for n, u in re.findall(r'transition\s*:[^;{}]*?(\d*\.?\d+)(ms|s)\b', '\n'.join(b for _, _, b in rules))]
    short = all(d <= 400 for d in durations if d)
    score = 100.0 if not animated else (60.0 if reduced else 0.0) + (40.0 if short else 0.0)
    return score, {'animated': animated, 'prefers-reduced-motion rule': reduced, 'longest transition ms': max(durations or [0])}


def score_responsive(html: str, rules) -> tuple[float, dict]:
    viewport = bool(re.search(r'<meta[^>]+name="viewport"[^>]+width=device-width', html))
    widths = sorted({int(w) for c, _, _ in rules for w in re.findall(r'max-width:\s*(\d+)px', c)})
    coarse = any('pointer: coarse' in c or 'pointer:coarse' in c for c, _, _ in rules)
    score = (40 if viewport else 0) + (40 if len(widths) >= 2 else 20 if widths else 0) + (20 if coarse else 0)
    return float(score), {'viewport meta': viewport, 'max-width breakpoints': widths, 'coarse-pointer rule': coarse}


def score_touch(rules) -> tuple[float, dict]:
    base = narrow = 0
    for context, head, body in rules:
        if head.startswith('@') or not re.search(r'(^|[\s,])(\.btn|\.icon-btn|button)\b', head):
            continue
        heights = [v for n, val in declarations(body) if n in {'height', 'min-height'} for v in px_values(val)]
        if heights:
            compact = context.replace(' ', '')
            target = narrow if ('max-width' in compact or 'pointer:coarse' in compact) else base
            heights = max(heights)
            if target is base:
                base = max(base, heights)
            else:
                narrow = max(narrow, heights)
    score = (50 if base >= 28 else 0) + (50 if narrow >= 36 else 0)
    return float(score), {'tallest button rule (desktop px)': base, 'tallest button rule (narrow/coarse px)': narrow}


def score_polish(html: str, rules) -> tuple[float, dict]:
    text = '\n'.join(f'{h}{{{b}}}' for _, h, b in rules)
    checks = {
        '::selection colour': '::selection' in text, 'custom scrollbar': 'scrollbar-color' in text or '::-webkit-scrollbar' in text,
        'accent-color on controls': 'accent-color' in text, 'caret-color': 'caret-color' in text,
        'color-scheme': 'color-scheme' in text, 'disabled controls styled': ':disabled' in text,
        'font-display swap': bool(re.search(r'font-display\s*:\s*swap', html)), 'global :focus-visible': ':focus-visible' in text,
    }
    return 100 * sum(checks.values()) / len(checks), {k: v for k, v in checks.items()}


# --- Veil detector: what paints a haze over the content (the "frosted lens" look) --------------------------------------
SHADOW_BLUR_LIMIT = 8  # px: a shadow blurred wider than this must be black (depth), never coloured (glow)


def colour_parts(value: str):
    """(r, g, b, alpha) for rgb()/rgba()/#hex colours; None for var(), color-mix(), keywords."""
    value = value.strip().lower()
    m = re.fullmatch(r'rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*(\d*\.?\d+)\s*)?\)', value)
    if m:
        return int(m[1]), int(m[2]), int(m[3]), float(m[4]) if m[4] is not None else 1.0
    m = re.fullmatch(r'#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?', value)
    if m:
        h = ''.join(c * 2 for c in m[1]) if len(m[1]) == 3 else m[1]
        return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(m[2], 16) / 255 if m[2] else 1.0
    return None


def hls(parts) -> tuple[float, float]:
    """(lightness, saturation) of an (r, g, b, a) colour."""
    _, lightness, saturation = colorsys.rgb_to_hls(*(c / 255 for c in parts[:3]))
    return lightness, saturation


def split_top_level(value: str, separator: str) -> list[str]:
    """Split on a separator that is outside parentheses (box-shadow lists, shadow parts)."""
    parts, current, depth = [], '', 0
    for ch in value:
        depth += {'(': 1, ')': -1}.get(ch, 0)
        if depth == 0 and (ch == separator or (separator == ' ' and ch.isspace())):
            parts.append(current)
            current = ''
        else:
            current += ch
    parts.append(current)
    return [part.strip() for part in parts if part.strip()]


def shadow_blur_and_colour(shadow: str) -> tuple[float, str]:
    tokens = split_top_level(re.sub(r'\binset\b', '', shadow), ' ')
    is_length = lambda t: re.fullmatch(r'-?\d*\.?\d+(?:px)?', t) is not None  # noqa: E731
    lengths = [float(t.removesuffix('px')) for t in tokens if is_length(t)]
    return (lengths[2] if len(lengths) >= 3 else 0.0), ' '.join(t for t in tokens if not is_length(t))


def covers_viewport(body: str) -> bool:
    decl = dict(declarations(body))
    compact = re.sub(r'\s+', '', ';'.join(f'{n}:{v}' for n, v in decl.items()))
    return (decl.get('inset', '').strip() == '0' or all(f'{side}:0' in compact for side in ('top', 'left', 'right', 'bottom'))
            or ('width:100%' in compact and 'height:100%' in compact) or ('width:100vw' in compact and 'height:100vh' in compact))


def veil_findings(rules, themes) -> list[str]:
    """Rules that would veil the interface: frosted glass, gradients, coloured glows, light translucent layers,
    full-screen layers that are not the solid --scrim, and a scrim that is not dark and dense."""
    found: list[str] = []
    for _, head, body in rules:
        if head.startswith('@') or head.strip() == ':root' or re.fullmatch(r'(?::root|html)\[data-mode="[\w-]+"\]', head.strip()):
            continue
        where = head.strip()[:60]
        decl = declarations(body)
        for name, value in decl:
            low = value.lower()
            if name in {'backdrop-filter', '-webkit-backdrop-filter'} and low != 'none':
                found.append(f'frosted glass ({name}: {value[:30]}) in {where}')
            if name in {'background', 'background-image'} and 'gradient(' in low:
                found.append(f'gradient layer in {where}')
            if name in {'box-shadow', 'text-shadow'}:
                for shadow in split_top_level(value, ','):
                    blur, colour = shadow_blur_and_colour(shadow)
                    parts = colour_parts(colour)
                    if blur >= SHADOW_BLUR_LIMIT and (parts is None or hls(parts)[0] > 0.2):
                        found.append(f'coloured glow ({name}: {shadow[:40]}) in {where}')
            if name in {'background', 'background-color'}:
                parts = colour_parts(value)
                if parts and 0.02 <= parts[3] <= 0.95:
                    lightness, saturation = hls(parts)
                    if lightness >= 0.6 and saturation <= 0.3:
                        found.append(f'light translucent layer ({value[:30]}) in {where}')
        values = dict(decl)
        paints = values.get('background', values.get('background-image', '')).strip().lower() not in {'', 'none', 'transparent'}
        if paints and values.get('position', '').strip() in {'fixed', 'absolute'} and covers_viewport(body):
            if re.search(r'::?(?:before|after)\b', head):
                found.append(f'full-bleed painted pseudo-element in {where}')
            elif values.get('position', '').strip() == 'fixed' and values.get('background', '').strip() != 'var(--scrim)':
                found.append(f'full-screen layer without the solid --scrim in {where}')
    for theme, tok in themes.items():
        parts = colour_parts(tok.get('--scrim', ''))
        if not parts or hls(parts)[0] >= 0.1 or not 0.6 <= parts[3] <= 0.95:
            found.append(f'{theme}: --scrim must be a dark colour with alpha between .6 and .95 (found {tok.get("--scrim", "nothing")!r})')
    return found


def compute(html: str) -> dict:
    rules = parse_rules(extract_css(html))
    themes = theme_token_sets(rules)
    parts = {
        'contrast': score_contrast(themes), 'token_discipline': score_token_discipline(rules), 'states': score_states(rules),
        'type_scale': score_type_scale(rules), 'spacing_rhythm': score_spacing(rules), 'responsive': score_responsive(html, rules),
        'touch_targets': score_touch(rules), 'radius_consistency': score_radius(rules), 'motion': score_motion(rules),
        'polish_details': score_polish(html, rules),
    }
    total = sum(WEIGHTS[k] * parts[k][0] for k in parts) / sum(WEIGHTS.values())
    return {'total': total, 'parts': parts}


def report(result: dict) -> str:
    lines = [f"{'metric':20s} {'weight':>6s} {'score':>6s}  detail"]
    for name, (score, detail) in result['parts'].items():
        lines.append(f"{name:20s} {WEIGHTS[name]:6d} {score:6.1f}  {detail}")
    lines.append(f"{'TOTAL':20s} {sum(WEIGHTS.values()):6d} {result['total']:6.1f}")
    return '\n'.join(lines)


if __name__ == '__main__':
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else SCRIPT
    page = path.read_text(encoding='utf-8')
    print(report(compute(page)))
    css_rules = parse_rules(extract_css(page))
    veil = veil_findings(css_rules, theme_token_sets(css_rules))
    print(f"veil findings: {len(veil)}" + ''.join(f'\n  - {item}' for item in veil))
