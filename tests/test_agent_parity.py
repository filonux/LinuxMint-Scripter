#!/usr/bin/env python3
"""Agent parity: whatever the user can do with a control, an agent can do with a tool.

tests/agent_parity.json maps every interactive control of the interface to the agent tool that reproduces it, or to the reason why it
needs none. This test keeps that table complete and honest:
  * every control in the markup has a row and no row points at a control that no longer exists;
  * every row names a tool of the catalogue; tool names and lifecycles are valid and every apply tool has its preview;
  * the tools marked as implemented really exist in the application, and no registered tool is missing from the catalogue;
  * the number of event listeners is pinned, so a new control cannot slip in without a row in the table.
It reports the parity reached and fails if it drops. While "allow_planned" is true, planned tools are tolerated; with it false every
tool of the catalogue must be implemented.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / 'script' / 'LinuxMint-Scripter.html'
TABLE = Path(__file__).resolve().parent / 'agent_parity.json'
LIFECYCLES = {'observe', 'preview', 'execute', 'apply', 'undo'}
TOOL_NAME = re.compile(r'^[a-z]+\.[a-z_]+$')
# Parity can only go up: raise these when tools land (never lower them).
MIN_TOOLS_IMPLEMENTED = 109
MIN_ITEMS_DONE = 221


def split_page(text: str) -> tuple[str, str]:
    body = text[text.index('<body'):]
    first_script = re.search(r'<script(?![^>]*data-vendor)[^>]*>', body)
    markup = body[:first_script.start()]
    script_start = [m.start() for m in re.finditer(r'<script(?![^>]*data-vendor)[^>]*>', text)][0]
    return markup, text[script_start:]


def find_controls(markup: str) -> tuple[set[str], dict[str, int]]:
    """Ids of the interactive elements, and a count per data-attribute family for those that have no id."""
    ids: set[str] = set()
    families: dict[str, int] = {}
    for m in re.finditer(r'<(button|select|input|textarea|a)\b([^>]*)>', markup, re.I):
        attrs = m.group(2)
        if m.group(1).lower() == 'input' and re.search(r'type="hidden"', attrs):
            continue
        found_id = re.search(r'\bid="([^"]+)"', attrs)
        if found_id:
            ids.add(found_id.group(1))
            continue
        data = re.search(r'\b(data-[\w-]+)=', attrs)
        assert data, f'interactive element without id or data attribute cannot be tracked: {attrs.strip()[:80]}'
        key = f'[{data.group(1)}]'
        families[key] = families.get(key, 0) + 1
    return ids, families


def table_gaps(table: dict, ids: set[str], families: dict[str, int]) -> list[str]:
    """Differences between the interface and the controls table."""
    problems: list[str] = []
    controls = table['controls']
    tools = {t['name'] for t in table['tools']}
    wanted = {'#' + i for i in ids} | set(families)
    for key in sorted(wanted - set(controls)):
        problems.append(f'control without a row in agent_parity.json: {key}')
    for key in sorted(set(controls) - wanted):
        problems.append(f'row for a control that no longer exists: {key}')
    for key, row in controls.items():
        if key in families and row.get('count') != families[key]:
            problems.append(f'{key}: the page has {families[key]} elements, the table says {row.get("count")}')
        if ('tool' in row) == ('exempt' in row):
            problems.append(f'{key}: needs exactly one of "tool" or "exempt"')
        if 'tool' in row and row['tool'] not in tools:
            problems.append(f'{key}: unknown tool {row["tool"]}')
        if 'exempt' in row and len(str(row['exempt'])) < 20:
            problems.append(f'{key}: the exemption needs a real reason')
    return problems


def catalogue_problems(table: dict) -> list[str]:
    problems: list[str] = []
    names = [t['name'] for t in table['tools']]
    if len(set(names)) != len(names):
        problems.append('duplicate tool names')
    by_name = {t['name']: t for t in table['tools']}
    for tool in table['tools']:
        if not TOOL_NAME.match(tool['name']):
            problems.append(f'{tool["name"]}: names are domain.action in lower case')
        if tool['lifecycle'] not in LIFECYCLES:
            problems.append(f'{tool["name"]}: unknown lifecycle {tool["lifecycle"]}')
        if tool['lifecycle'] == 'apply':
            preview = by_name.get(tool.get('preview', ''))
            if not preview or preview['lifecycle'] != 'preview':
                problems.append(f'{tool["name"]}: an apply tool needs a preview tool')
        if tool['name'].endswith('_preview') and tool['lifecycle'] != 'preview':
            problems.append(f'{tool["name"]}: a _preview tool has the preview lifecycle')
    for item in table['dynamic'] + table['shortcuts']:
        if 'tool' in item and item['tool'] not in by_name:
            problems.append(f'unknown tool {item["tool"]} in the dynamic controls or shortcuts')
        if ('tool' in item) == ('exempt' in item):
            problems.append(f'{item.get("control") or item.get("key")}: needs exactly one of "tool" or "exempt"')
    return problems


def registered_tools(script: str) -> dict[str, str]:
    """Tools the page registers with def('domain.action', 'lifecycle', ...) and the lifecycle each one declares."""
    return {name: lifecycle for name, lifecycle in re.findall(r"\bdef\('([a-z]+\.[a-z_]+)', '(observe|preview|execute|apply|undo)'", script)}


def registered_previews(script: str) -> dict[str, str]:
    """The preview tool each implemented apply tool declares (def('x.y', 'apply', {preview:'x.y_preview', ...}))."""
    return dict(re.findall(r"\bdef\('([a-z]+\.[a-z_]+)', 'apply', \{preview:'([a-z]+\.[a-z_]+)'", script))


AGENT_START = "(function(){\n  const wait = async ctx =>"
AGENT_END = "window.dispatchEvent(new CustomEvent('linuxscripter:agent-ready'));\n})();"


def agent_source(text: str) -> str:
    start = text.index(AGENT_START)
    return text[start:text.index(AGENT_END, start) + len(AGENT_END)]


def call_arguments(src: str, start: int) -> list[str]:
    """Top-level arguments of the call whose opening parenthesis is src[start] (strings and nesting are skipped correctly)."""
    depth, quote, args, current, i = 0, None, [], [], start
    while i < len(src):
        c = src[i]
        if quote:
            current.append(c)
            if c == '\\':
                current.append(src[i + 1])
                i += 1
            elif c == quote:
                quote = None
        elif c in '\'"`':
            quote = c
            current.append(c)
        elif c in '([{':
            depth += 1
            if depth > 1:
                current.append(c)
        elif c in ')]}':
            depth -= 1
            if depth == 0:
                args.append(''.join(current).strip())
                return args
            current.append(c)
        elif c == ',' and depth == 1:
            args.append(''.join(current).strip())
            current = []
        else:
            current.append(c)
        i += 1
    raise AssertionError('unbalanced call in the agent block')


def bilingual_problems(agent: str) -> list[str]:
    """The program is bilingual: every error of the agent is written in English and in Spanish at the place where it is raised."""
    problems: list[str] = []
    line_of = lambda pos: agent.count('\n', 0, pos) + 1
    for m in re.finditer(r'\binvalid\(', agent):
        if agent[max(0, m.start() - 6):m.start()] == 'const ':
            continue
        n = len(call_arguments(agent, m.end() - 1))
        if n != 2:
            problems.append(f'line {line_of(m.start())}: invalid() takes the English and the Spanish message, found {n} argument(s)')
    for m in re.finditer(r'new AgentError\(', agent):
        args = call_arguments(agent, m.end() - 1)
        if len(args) < 2 or not args[1].startswith('[') or (len(args) > 2 and not args[2].startswith('[')):
            problems.append(f'line {line_of(m.start())}: AgentError takes [English, Spanish] pairs for the message and for next')
    for m in re.finditer(r'\bfail\(', agent):
        if agent[max(0, m.start() - 6):m.start()] == 'const ':
            continue
        args = call_arguments(agent, m.end() - 1)
        optional_pair = lambda arg: arg.startswith('[') or arg == 'undefined' or (' ? [' in arg and arg.endswith(': undefined'))
        if len(args) < 2 or not args[1].startswith('[') or (len(args) > 2 and not optional_pair(args[2])):
            problems.append(f'line {line_of(m.start())}: fail() takes [English, Spanish] pairs for the message and for next')
    return problems


def test_bilingual_guard() -> None:
    clean = "throw invalid('a, (b)', 'x'); new AgentError('C', ['a', 'b'], ['c', 'd']); fail('C', ['a', 'b'])"
    assert not bilingual_problems(clean), 'the bilingual guard must accept correct calls'
    for label, bad in {
        'invalid with one language': "throw invalid('only English');",
        'AgentError with a plain message': "throw new AgentError('C', 'plain');",
        'AgentError with a plain next': "throw new AgentError('C', ['a', 'b'], 'next');",
        'fail with a plain message': "return fail('C', 'plain');",
    }.items():
        assert bilingual_problems(bad), f'the bilingual guard missed: {label}'


MAP_BEGIN, MAP_END = '/* AGENT-CONTROLS-BEGIN */', '/* AGENT-CONTROLS-END */'


def control_map_block(table: dict) -> str:
    """The data-agent map the page must carry: every control that has a tool, in table order."""
    lines = [f"  {key[1:]}: '{row['tool']}'," for key, row in table['controls'].items() if key.startswith('#') and 'tool' in row]
    return '\n'.join(lines)


def page_control_map(script: str) -> str:
    start = script.index(MAP_BEGIN) + len(MAP_BEGIN)
    return script[start:script.index(MAP_END)].strip('\n').rstrip()


def parity(table: dict) -> dict[str, int]:
    implemented = {t['name'] for t in table['tools'] if t.get('current')}
    counts = {'done': 0, 'exempt': 0, 'planned': 0}
    rows = list(table['controls'].values())
    for row in rows:  # a family row stands for several elements
        weight = row.get('count', 1)
        state = 'exempt' if 'exempt' in row else ('done' if row['tool'] in implemented else 'planned')
        counts[state] += weight
    for item in table['dynamic'] + table['shortcuts']:
        state = 'exempt' if 'exempt' in item else ('done' if item['tool'] in implemented else 'planned')
        counts[state] += 1
    counts['items'] = sum(counts.values())
    counts['tools'] = len(table['tools'])
    counts['tools_done'] = len(implemented)
    return counts


def test_guard_detects_gaps(table: dict) -> None:
    ids = {key[1:] for key in table['controls'] if key.startswith('#')}
    families = {key: row['count'] for key, row in table['controls'].items() if key.startswith('[')}
    assert not table_gaps(table, ids, families), 'the self-test baseline must be clean'
    cases = {
        'control without a row': (ids | {'btnBrandNew'}, families),
        'row for a control that no longer exists': (ids - {'btnCopy'}, families),
        'elements, the table says': (ids, {**families, '[data-preset]': families['[data-preset]'] + 1}),
    }
    for label, (case_ids, case_families) in cases.items():
        assert any(label in item for item in table_gaps(table, case_ids, case_families)), f'the guard missed: {label}'
    broken = json.loads(json.dumps(table))
    broken['controls']['#btnCopy'] = {'tool': 'script.nowhere'}
    assert any('unknown tool' in item for item in table_gaps(broken, ids, families)), 'the guard missed an unknown tool'
    broken['controls']['#btnCopy'] = {'tool': 'script.get', 'exempt': 'both at once is not allowed here'}
    assert any('exactly one' in item for item in table_gaps(broken, ids, families)), 'the guard missed a double row'


def main() -> None:
    text = HTML.read_text(encoding='utf-8')
    table = json.loads(TABLE.read_text(encoding='utf-8'))
    markup, script = split_page(text)
    ids, families = find_controls(markup)

    problems = table_gaps(table, ids, families) + catalogue_problems(table)
    assert not problems, 'agent parity table: ' + '; '.join(problems[:6])

    registered = registered_tools(script)
    by_name = {t['name']: t for t in table['tools']}
    implemented = {t['name'] for t in table['tools'] if t.get('current')}
    assert all(by_name[name]['current'] == name for name in implemented), 'an implemented tool keeps its canonical name in "current"'
    assert implemented <= set(registered), f'tools marked as implemented but missing from the application: {sorted(implemented - set(registered))}'
    assert set(registered) <= set(by_name), f'tools registered but absent from the catalogue: {sorted(set(registered) - set(by_name))}'
    assert set(registered) <= implemented, f'tools registered but not marked as implemented: {sorted(set(registered) - implemented)}'
    wrong = [n for n, life in registered.items() if by_name[n]['lifecycle'] != life]
    assert not wrong, f'the page and the catalogue disagree on the lifecycle of: {wrong}'
    previews = registered_previews(script)
    apply_tools = sorted(n for n, life in registered.items() if life == 'apply')
    assert sorted(previews) == apply_tools, f'every apply tool declares its preview first in the page: {sorted(set(apply_tools) - set(previews))}'
    assert all(by_name[n].get('preview') == previews[n] and previews[n] in registered for n in previews), \
        'an apply tool must name the same implemented preview tool in the page and in the catalogue'
    if '--write' in sys.argv:
        start = text.index(MAP_BEGIN) + len(MAP_BEGIN)
        end = text.index(MAP_END)
        HTML.write_text(text[:start] + '\n' + control_map_block(table) + '\n  ' + text[end:], encoding='utf-8')
        print('data-agent map written to the page')
        text = HTML.read_text(encoding='utf-8')
        markup, script = split_page(text)
    assert page_control_map(script) == control_map_block(table), (
        'the data-agent map of the page is out of date with tests/agent_parity.json: run python3 tests/test_agent_parity.py --write')
    for item in table['dynamic']:
        assert item['token'] in script or item['token'] in markup, f'{item["control"]}: the code no longer contains {item["token"]}'

    listeners = len(re.findall(r"\.addEventListener\('", script))
    assert listeners == table['listeners_total'], (
        f'the page registers {listeners} event listeners and the table accounts for {table["listeners_total"]}: '
        'a control was added or removed, give it a row (or update the count) in tests/agent_parity.json')

    test_guard_detects_gaps(table)
    test_bilingual_guard()
    gaps = bilingual_problems(agent_source(text))
    assert not gaps, 'agent errors must be bilingual: ' + '; '.join(gaps[:4])

    result = parity(table)
    assert result['tools_done'] >= MIN_TOOLS_IMPLEMENTED, f'fewer tools than before: {result["tools_done"]}'
    assert result['done'] >= MIN_ITEMS_DONE, f'agent parity dropped to {result["done"]} items'
    if not table.get('allow_planned', True):
        assert result['planned'] == 0, f'{result["planned"]} controls still have no agent tool'
    print(f'PASS agent parity: {result["done"]} done, {result["exempt"]} exempt, {result["planned"]} planned of {result["items"]} controls, '
          f'shortcuts and dynamic items; {result["tools_done"]}/{result["tools"]} tools implemented; {listeners} listeners accounted for')


if __name__ == '__main__':
    sys.exit(main())
