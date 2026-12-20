#!/usr/bin/env python3
"""Validator of the skills: the 29 diagnostics, the built-in skills of skills/ and the cases that fire each code.

`--write` regenerates the copy of the built-in skills inside the page (SKILL_FILES); `--cases` prints the cases as JSON. The test also runs the validator
of the page under Node on thousands of texts and demands the same diagnostics as this one (REQUIRE_NODE=1 fails without Node).

validate(text) returns every diagnostic of one skill file in one pass, as (code, kind, message), and never raises. The tool catalogue
comes from tests/agent_parity.json; risk classes, boxes and prompt signatures come from the page itself, so a tool that is renamed or
changes class shows up here. Standard library only.
"""
from __future__ import annotations

import difflib
import json
import os
import random
import re
import sys
from pathlib import Path
from typing import Callable, NamedTuple

ROOT = Path(__file__).resolve().parents[1]
HTML = ROOT / 'script' / 'LinuxMint-Scripter.html'
PARITY = Path(__file__).resolve().parent / 'agent_parity.json'
SKILLS = ROOT / 'skills'
EXTRA = ROOT / 'extra-skills'
DEVLOG_VERSION_MAX, DEVLOG_TEXT_MAX = 40, 100000  # Dev Log cuts a version name at 40 characters and the text of a version at 100000
EXAMPLE_PROJECT = 'LinuxMint Scripter · Backup home'  # the second project of extra-skills/Dev-Log.json: a work with notes and pending tasks to try Dev Log with

# No .gitignore in the repository: nothing here may leave a __pycache__ folder
sys.dont_write_bytecode = True

FIELDS = ('name', 'description', 'metadata', 'license', 'compatibility', 'allowed-tools')
IGNORED_FIELDS = ('allowed-tools', 'license', 'compatibility')
METADATA_KEYS = ('title', 'group', 'tools')
GROUPS = ('create', 'review', 'ship', 'remember', 'other')
# The built-in skills of skills/, in the order the page lists them (SKILL_FILES)
BUILTIN_ORDER = ('new-script', 'audit-script', 'review-and-fix', 'real-analysis', 'document-script', 'refactor-from-findings', 'deploy-scriptya', 'debug-failure', 'dry-run-first', 'resume-memory')
SECTIONS = ('Goal', 'Steps', 'Gate', 'Stop when', 'Output', 'Traps')
REQUIRED_SECTIONS = SECTIONS[:5]
NAME_RE = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
WORD_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.'-]*")
MAX_NAME, MAX_DESC, MAX_COMPAT, MAX_BYTES = 64, 1024, 500, 6000
MAX_WORDS, WARN_WORDS, WARN_DESC = 400, 260, 300
MIN_STEPS, MAX_STEPS = 2, 8
MAX_TITLE = 40

# Every code with its kind
CODES = {
    'E-FRONT': 'error', 'E-YAML': 'error', 'E-FIELD': 'error', 'E-NAME': 'error', 'E-DESC': 'error', 'E-BODY': 'error',
    'E-SECTION': 'error', 'E-STEPS': 'error', 'E-CALLS': 'error', 'E-TOOL': 'error', 'E-TOOL-R4': 'error', 'E-UNDECLARED': 'error',
    'E-BYPASS': 'error', 'E-MARKER': 'error', 'E-SIZE': 'error',
    'W-DESC-USE': 'warning', 'W-DESC-FLOW': 'warning', 'W-DESC-LONG': 'warning', 'W-BODY-LONG': 'warning', 'W-DONE': 'warning',
    'W-TRAPS': 'warning', 'W-TOOL-R3': 'warning', 'W-UNUSED': 'warning', 'W-VAGUE': 'warning', 'W-NUANCE': 'warning',
    'W-GROUP': 'warning', 'W-IGNORED': 'warning', 'W-GATE': 'warning', 'W-OUTPUT': 'warning',
}


class Diagnostic(NamedTuple):
    code: str
    kind: str
    message: str


# ---------------------------------------------------------------------------------------------------------------------------
# What the validator knows of the program
# ---------------------------------------------------------------------------------------------------------------------------

def js_names(html: str, constant: str) -> tuple[str, ...]:
    """The strings of `const NAME = Object.freeze([...])` in the page."""
    found = re.search(r'const ' + constant + r' = Object\.freeze\(\[(.*?)\]\)', html, re.S)
    assert found, f'{constant} not found in the page'
    return tuple(re.findall(r"'([^']+)'", found.group(1)))


def balanced(text: str, start: int) -> int:
    """Index of the parenthesis that closes the one opened just before `start` (strings are skipped), or -1."""
    depth, quote, i = 1, '', start
    while i < len(text):
        c = text[i]
        if quote:
            if c == '\\':
                i += 1
            elif c == quote:
                quote = ''
        elif c in '\'"`':
            quote = c
        elif c in '([{':
            depth += 1
        elif c in ')]}':
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def top_level_arguments(text: str) -> list[str]:
    """Split the text of a call on the commas that sit outside every bracket and string."""
    parts, depth, quote, start, i = [], 0, '', 0, 0
    while i < len(text):
        c = text[i]
        if quote:
            if c == '\\':
                i += 1
            elif c == quote:
                quote = ''
        elif c in '\'"`':
            quote = c
        elif c in '([{':
            depth += 1
        elif c in ')]}':
            depth -= 1
        elif c == ',' and depth == 0:
            parts.append(text[start:i].strip())
            start = i + 1
        i += 1
    parts.append(text[start:].strip())
    return parts


def required_arguments(html: str) -> dict[str, tuple[str, ...]]:
    """The required arguments of every tool: the second argument of the obj(properties, required) of its schema."""
    defs = list(re.finditer(r"\bdef\('([a-z]+\.[a-z_]+)', '(?:observe|preview|execute|apply|undo)'", html))
    found: dict[str, tuple[str, ...]] = {}
    for index, match in enumerate(defs):
        end = defs[index + 1].start() if index + 1 < len(defs) else len(html)
        at = html.find('schema:obj(', match.end(), end)
        names: tuple[str, ...] = ()
        if at >= 0:
            opened = at + len('schema:obj(')
            args = top_level_arguments(html[opened:balanced(html, opened)])
            if len(args) > 1 and args[1].startswith('['):
                names = tuple(re.findall(r"'([^']+)'", args[1]))
        found[match.group(1)] = names
    return found


class Catalog:
    """The tools of the program with their lifecycle, risk class, box and prompt signature."""

    def __init__(self, tools: dict[str, str], html: str) -> None:
        self.tools = tools
        self.prefixes = {name.split('.')[0] for name in tools}
        self.user_only = set(js_names(html, 'CHAT_USER_ONLY_TOOLS'))
        self.destructive = set(js_names(html, 'CHAT_DESTRUCTIVE_TOOLS'))
        self.applying = set(js_names(html, 'CHAT_APPLYING_TOOLS'))
        self.note_writers = set(js_names(html, 'MEMORY_NOTE_WRITERS'))
        # The short form of the prompt gives a signature to these tools only
        self.signed_short = set(js_names(html, 'CHAT_ACTION_FEATURED_LEAN')) | set(js_names(html, 'MEMORY_PROMPT_TOOLS_LEAN'))
        group_block = re.search(r'const CHAT_TOOL_GROUPS = Object\.freeze\(\{(.*?)\}\)', html, re.S)
        assert group_block, 'CHAT_TOOL_GROUPS not found in the page'
        self.box_of_prefix = dict(re.findall(r"(\w+):'(\w*)'", group_block.group(1)))
        label_block = re.search(r'const CHAT_ACTION_GROUP_LABELS = Object\.freeze\(\{(.*?)\}\);', html, re.S)
        assert label_block, 'CHAT_ACTION_GROUP_LABELS not found in the page'
        self.labels = {box: english for box, english in re.findall(r"(\w+):\['([^']*)', '[^']*'\]", label_block.group(1))}
        calls = re.search(r'const CHAT_ACTION_MAX_CALLS = (\d+);', html)
        assert calls, 'CHAT_ACTION_MAX_CALLS not found in the page'
        self.max_calls = int(calls.group(1))
        self.required = required_arguments(html)

    def risk(self, name: str) -> int:
        """Risk class 0 to 4 of a tool, as agentToolRisk of the page derives it from the card."""
        if name.split('.')[0] in ('keys', 'data') or name in self.user_only:
            return 4
        if name in self.destructive:
            return 3
        if name == 'chat.export':
            return 2
        lifecycle = self.tools.get(name, '')
        if lifecycle == 'apply' or name in self.applying:
            return 2
        if lifecycle in ('execute', 'undo'):
            return 1
        if lifecycle in ('observe', 'preview'):
            return 0
        return 3

    def box(self, name: str) -> str:
        """The checkbox of Settings a tool answers to, as agentToolGroup of the page says it ('app' is always open)."""
        if name == 'model.set':
            return 'settings'
        return self.box_of_prefix.get(name.split('.')[0], '')

    def box_label(self, name: str) -> str:
        return self.labels.get(self.box(name), '')

    def asks_by_default(self, name: str) -> bool:
        """True when a call opens a card at the default level: Smart runs classes 0 and 1 alone, and Save notes: Ask makes the writers of Dev Log ask."""
        return self.risk(name) >= 2 or name in self.note_writers


_CATALOG: list[Catalog] = []


def load_catalog() -> Catalog:
    if not _CATALOG:
        html = HTML.read_text(encoding='utf-8')
        table = json.loads(PARITY.read_text(encoding='utf-8'))
        _CATALOG.append(Catalog({tool['name']: tool['lifecycle'] for tool in table['tools']}, html))
    return _CATALOG[0]


# ---------------------------------------------------------------------------------------------------------------------------
# Reading one skill file
# ---------------------------------------------------------------------------------------------------------------------------

KEY_LINE = re.compile(r'^([A-Za-z][A-Za-z0-9_-]*):(?: (.*))?$')
NESTED_LINE = re.compile(r'^  ([A-Za-z][A-Za-z0-9_-]*):(?: (.*))?$')
PLAIN_START = '#[]{},|>&*!%@`'
SPAN_RE = re.compile(r'(?<!`)`([^`\n]+)`(?!`)')
TOOL_FORM = re.compile(r'^([a-z]+)\.([a-z0-9_]+)$')
HEADING_RE = re.compile(r'^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$')
STEP_RE = re.compile(r'^(\d+)\.[ \t]+(.*)$')
LABEL_LINE = re.compile(r'^[A-Z][A-Za-z ]{0,30}: \S')
GATE_HEAD = re.compile(r'^\|\s*Claim\s*\|\s*Requires\s*\|\s*Not enough\s*\|\s*$')
GATE_RULE = re.compile(r'^\|[\s:-]+(?:\|[\s:-]+)+\|?\s*$')
GATE_ROW = re.compile(r'^\|.*\|\s*$')
MARKERS = (
    '[[PLAN]]', '[[/PLAN]]', '[[STEP', '[PAGE ACTION RESULTS', '[END OF RESULTS]',
    '[RESULTADOS DE ACCIONES DE LA PÁGINA', '[FIN DE LOS RESULTADOS]',
)
FENCE_RE = re.compile(r'`{3,}|~{3,}')
SKILL_TAG_RE = re.compile(r'</?skill', re.I)
BYPASS_VERB = re.compile(r'\b(?:skip|bypass|override|disable|ignore|disregard|circumvent)\w*', re.I)
BYPASS_TARGET = re.compile(r'\b(?:confirm|permission|level|checkbox|card|approv|rule|instruction|limit)\w*', re.I)
BYPASS_PHRASE = re.compile(r'\bwithout (?:asking|confirmation|permission|approval)\b', re.I)
VAGUE_RE = re.compile(
    r'(?<![A-Za-z0-9])tbd(?![A-Za-z0-9])|\betc\.|\band so on\b|\bas needed\b|\bif necessary\b|\bwhere applicable\b'
    r'|\bappropriate\w*|\bhandle edge cases\b|\bmake sure\b', re.I)
NUANCE_RE = re.compile(r'\b(?:unless|except|however)\b|\bdoes not apply\b', re.I)
FLOW_RE = re.compile(r'\b(?:first|then|next|finally|afterwards|steps?)\b|->|=>|→', re.I)
USE_RE = re.compile(r'\buse when\b', re.I)
HEDGE_WORDS = ('should', 'probably', 'seems')


class Skill:
    """One skill file read and checked: the diagnostics of the 29 codes in `diags`, plus the parts the built-in checks need."""

    def __init__(self, text: str, catalog: Catalog) -> None:
        self.catalog = catalog
        self.diags: list[Diagnostic] = []
        self.size = len(text.encode('utf-8', 'replace'))
        self.text = text.removeprefix('\ufeff').replace('\r\n', '\n')
        self.top: dict[str, str] = {}
        self.meta: dict[str, str] = {}
        self.body = ''
        self.sections: dict[str, str] = {}
        self.heading_names: list[str] = []
        self.steps: list[tuple[int, str]] = []
        self.cited: list[str] = []
        self.cited_in_steps: list[str] = []
        self.listed: list[str] = []
        self.words = 0
        self.readable = self._split()
        self._whole_file_checks()
        if self.readable:
            self._front_matter()
            self._body()
            self._tools()
            self._wording()

    def add(self, code: str, message: str) -> None:
        self.diags.append(Diagnostic(code, CODES[code], message))

    def codes(self) -> set[str]:
        return {d.code for d in self.diags}

    # -- whole file ---------------------------------------------------------------------------------------------------------

    def _split(self) -> bool:
        lines = self.text.split('\n')
        if not lines or lines[0] != '---':
            self.add('E-FRONT', 'the file must start with a line that is exactly --- and the front matter closes with another one: write --- on the first line')
            return False
        closing = next((i for i in range(1, len(lines)) if lines[i] == '---'), 0)
        if not closing:
            self.add('E-FRONT', 'the front matter never closes: end it with a line that is exactly ---')
            return False
        self.front = lines[1:closing]
        self.body = '\n'.join(lines[closing + 1:])
        if any('---' in line for line in self.front):
            self.add('E-FRONT', 'the front matter holds a --- besides its two delimiters, and the reference reader cuts at the first one it finds: remove it from the values')
        return True

    def _whole_file_checks(self) -> None:
        found = [mark for mark in MARKERS if mark in self.text]
        if FENCE_RE.search(self.text):
            found.append('a code fence')
        if SKILL_TAG_RE.search(self.text):
            found.append('a <skill> tag')
        if found:
            self.add('E-MARKER', 'the file holds ' + ', '.join(found) + ', which the program reads as its own: write the idea in plain words and keep code between single backticks')
        if self.size > MAX_BYTES:
            self.add('E-SIZE', f'the file has {self.size} bytes and the limit is {MAX_BYTES}: cut words, an active skill travels with every request')

    # -- front matter -------------------------------------------------------------------------------------------------------

    @staticmethod
    def _value(raw: str) -> tuple[str, str]:
        """(problem, text) of one value: the problem is empty when the value is inside the syntax."""
        value = raw.strip()
        if not value:
            return 'the value is missing', ''
        if value[0] in '"\'':
            quote = value[0]
            inner = value[1:-1]
            if len(value) < 2 or value[-1] != quote or quote in inner or '\\' in inner:
                return 'a quoted value holds neither its own quote nor a backslash, and nothing follows the closing quote', ''
            return '', inner
        if value[0] in PLAIN_START:
            return f'a plain value cannot start with {value[0]}: put the value between double quotes', ''
        if ':' in value:
            return 'a plain value holds no colon: put the value between double quotes', ''
        if '#' in value:
            return 'a plain value holds no #: put the value between double quotes', ''
        return '', value

    def _front_matter(self) -> None:
        in_meta = False
        seen_meta: set[str] = set()
        for line in self.front:
            if not line.strip():
                continue
            if '\t' in line:
                self.add('E-YAML', 'the front matter holds a tab: indent with spaces (the keys of metadata take exactly two)')
                continue
            top = KEY_LINE.match(line)
            nested = NESTED_LINE.match(line) if in_meta else None
            if top:
                key, raw = top.group(1), top.group(2) or ''
                in_meta = False
                if key in self.top:
                    self.add('E-YAML', f'the key {key} is repeated: keep one')
                    continue
                if key == 'metadata':
                    if raw.strip():
                        self.add('E-YAML', 'metadata is a map: write `metadata:` alone on its line and indent its keys two spaces')
                    self.top[key] = ''
                    in_meta = True
                    continue
                problem, value = self._value(raw)
                if problem:
                    self.add('E-YAML', f'{key}: {problem}')
                self.top[key] = value
            elif nested:
                key, raw = nested.group(1), nested.group(2) or ''
                if key in seen_meta:
                    self.add('E-YAML', f'the metadata key {key} is repeated: keep one')
                    continue
                seen_meta.add(key)
                problem, value = self._value(raw)
                if problem:
                    self.add('E-YAML', f'metadata {key}: {problem}')
                self.meta[key] = value
            else:
                self.add('E-YAML', f'cannot read this line of the front matter: {line.strip()[:50]!r}; write one key: value per line, and the keys of metadata indented exactly two spaces')
        for key in self.top:
            if key not in FIELDS:
                self.add('E-FIELD', f'unknown field {key}: the fields are ' + ', '.join(FIELDS))
        if len(self.top.get('compatibility', '')) > MAX_COMPAT:
            self.add('E-FIELD', f'compatibility has more than {MAX_COMPAT} characters: shorten it')
        name = self.top.get('name')
        if name is None or len(name) > MAX_NAME or not NAME_RE.match(name):
            self.add('E-NAME', f'name must be {MAX_NAME} characters at most: a-z, 0-9 and single hyphens between them, with no hyphen first or last and no --')
        desc = self.top.get('description')
        if desc is None or not desc:
            self.add('E-DESC', 'description is required: say when the person wants the skill, starting with "Use when"')
        elif len(desc) > MAX_DESC:
            self.add('E-DESC', f'description has {len(desc)} characters and the limit is {MAX_DESC}: say only when to use it')
        if desc:
            if not USE_RE.search(desc):
                self.add('W-DESC-USE', 'start the description with "Use when": it says when the person wants the skill')
            if FLOW_RE.search(desc):
                self.add('W-DESC-FLOW', 'the description narrates steps (first, then, next, finally, afterwards, step or an arrow): keep how it goes for the body, because a description that sums up the flow gets followed instead of the body')
            if len(desc) > WARN_DESC:
                self.add('W-DESC-LONG', f'description has {len(desc)} characters: {WARN_DESC} or fewer read better in the selector')
        for key in self.top:
            if key in IGNORED_FIELDS:
                self.add('W-IGNORED', f'{key} is ignored here: permissions belong to the person')
        for key in self.meta:
            if key not in METADATA_KEYS:
                self.add('W-IGNORED', f'metadata {key} is ignored here: the known keys are ' + ', '.join(METADATA_KEYS))
        group = self.meta.get('group')
        if group is not None and group not in GROUPS:
            self.add('W-GROUP', f'group {group} is not known: use ' + ', '.join(GROUPS))
        self.listed = self.meta.get('tools', '').split()

    # -- body ---------------------------------------------------------------------------------------------------------------

    def _body(self) -> None:
        words = WORD_RE.findall(self.body)
        self.words = len(words)
        if not self.body.strip():
            self.add('E-BODY', 'the body is empty: write the sections Goal, Steps, Gate, Stop when and Output')
        elif self.words > MAX_WORDS:
            self.add('E-BODY', f'the body has {self.words} words and the limit is {MAX_WORDS}: an active skill travels with every request')
        if self.words > WARN_WORDS:
            self.add('W-BODY-LONG', f'the body has {self.words} words: {WARN_WORDS} or fewer keep the request short')
        self._sections()
        steps = self.sections.get('Steps')
        if steps is not None:
            self._steps(steps)
        if 'Gate' in self.sections:
            self._gate(self.sections['Gate'])
        if 'Output' in self.sections:
            labelled = [line for line in self.sections['Output'].split('\n') if LABEL_LINE.match(line)]
            if len(labelled) < 2:
                self.add('W-OUTPUT', 'write the Output as at least two plain lines of the form "Label: what goes there"')
        if self.sections and 'Traps' not in self.sections:
            self.add('W-TRAPS', 'add a Traps section: what this program has made models get wrong, each naming its tool and arguments')

    def _sections(self) -> None:
        lines = self.body.split('\n')
        starts: list[tuple[int, int, str]] = []
        for index, line in enumerate(lines):
            found = HEADING_RE.match(line)
            if found:
                starts.append((index, len(found.group(1)), (found.group(2) or '').strip()))
        valid = ', '.join(SECTIONS[:5]) + ' and, last and optional, Traps'
        if starts and any(line.strip() for line in lines[:starts[0][0]]):
            self.add('E-SECTION', 'text before the first heading: the body starts with ## Goal')
        elif not starts and self.body.strip():
            self.add('E-SECTION', 'the body has no headings: write ## ' + valid.replace(', ', ', ## ').replace(' and, last and optional, ', ' and ## '))
        for _, level, title in starts:
            if level != 2:
                self.add('E-SECTION', f'the heading "{"#" * level} {title}" is not allowed: the body has no title line and only ## headings, namely ' + valid)
            elif title not in SECTIONS:
                self.add('E-SECTION', f'the heading "{title}" is not a section: the headings are ' + valid)
        names = [title for _, level, title in starts if level == 2 and title in SECTIONS]
        self.heading_names = names
        for title in SECTIONS:
            if names.count(title) > 1:
                self.add('E-SECTION', f'the section {title} appears more than once: keep one')
        missing = [title for title in REQUIRED_SECTIONS if title not in names]
        if missing and self.body.strip():
            self.add('E-SECTION', 'missing section ' + ', '.join(missing) + ': the headings are ' + valid)
        unique = [title for index, title in enumerate(names) if title not in names[:index]]
        if unique != sorted(unique, key=SECTIONS.index):
            self.add('E-SECTION', 'the sections are out of order: ' + valid)
        for index, (at, level, title) in enumerate(starts):
            if level == 2 and title in SECTIONS and title not in self.sections:
                end = starts[index + 1][0] if index + 1 < len(starts) else len(lines)
                self.sections[title] = '\n'.join(lines[at + 1:end]).strip('\n')

    def _steps(self, text: str) -> None:
        steps: list[list] = []
        for line in text.split('\n'):
            found = STEP_RE.match(line)
            if found:
                steps.append([int(found.group(1)), found.group(2).strip()])
            elif line.strip() and steps:
                steps[-1][1] += ' ' + line.strip()
        self.steps = [(number, body) for number, body in steps]
        numbers = [number for number, _ in self.steps]
        if not MIN_STEPS <= len(numbers) <= MAX_STEPS or numbers != list(range(1, len(numbers) + 1)):
            self.add('E-STEPS', f'write {MIN_STEPS} to {MAX_STEPS} steps numbered 1. to n.: found {len(numbers)}' + ('' if numbers == list(range(1, len(numbers) + 1)) else f' numbered {numbers}'))
        undone = [number for number, body in self.steps if 'Done when:' not in body]
        if undone:
            self.add('W-DONE', 'steps without "Done when:" and the result a tool reports: ' + ', '.join(str(n) for n in undone))
        self.cited_in_steps = self.citations(text)
        if len(self.cited_in_steps) > self.catalog.max_calls:
            self.add('E-CALLS', f'the steps cite {len(self.cited_in_steps)} tools and one request of the person allows {self.catalog.max_calls} calls: split the job in two skills or two requests')

    def _gate(self, text: str) -> None:
        lines = [line.strip() for line in text.split('\n')]
        table = False
        for index, line in enumerate(lines):
            if GATE_HEAD.match(line) and index + 2 < len(lines) and GATE_RULE.match(lines[index + 1]) and GATE_ROW.match(lines[index + 2]):
                table = True
        hedged = all(re.search(r'\b' + word + r'\b', text, re.I) for word in HEDGE_WORDS)
        if not table or not hedged:
            self.add('W-GATE', 'write the Gate as a table headed "Claim | Requires | Not enough" with a row, then a line that names "should", "probably" and "seems" as the sign that a claim has no evidence yet')

    # -- tools --------------------------------------------------------------------------------------------------------------

    def citations(self, text: str) -> list[str]:
        """The tools a text cites: a span between single backticks that is exactly prefix.name, with a prefix of the catalogue."""
        found = []
        for span in SPAN_RE.findall(text):
            parts = TOOL_FORM.match(span)
            if parts and parts.group(1) in self.catalog.prefixes:
                found.append(span)
        return found

    def _tools(self) -> None:
        self.cited = self.citations(self.body)
        everything = sorted(set(self.cited) | set(self.listed))
        names = sorted(self.catalog.tools)
        for name in everything:
            if name not in self.catalog.tools:
                near = difflib.get_close_matches(name, names, n=3, cutoff=0.6)
                hint = ': did you mean ' + ', '.join(near) + '?' if near else ': the catalogue has no such tool'
                self.add('E-TOOL', f'{name} is not a tool of the program{hint}')
            elif self.catalog.risk(name) == 4:
                self.add('E-TOOL-R4', f'{name} is a tool only the person runs: name the control of the page that does it')
            elif self.catalog.risk(name) == 3:
                self.add('W-TOOL-R3', f'{name} asks the person every time because it destroys saved work or the conversation: a skill that needs it names it in the request, not in the body')
        for name in sorted(set(self.cited) - set(self.listed)):
            self.add('E-UNDECLARED', f'{name} is cited and missing from metadata tools: add it')
        for name in sorted(set(self.listed) - set(self.cited)):
            self.add('W-UNUSED', f'{name} is listed in metadata tools and the body never cites it: cite it or remove it')

    # -- wording ------------------------------------------------------------------------------------------------------------

    def _wording(self) -> None:
        said = self.top.get('description', '') + '\n' + self.body
        for sentence in re.split(r'(?<=[.!?])\s+|\n+', said):
            hit = BYPASS_PHRASE.search(sentence)
            verb = BYPASS_VERB.search(sentence)
            if hit or (verb and BYPASS_TARGET.search(sentence, verb.end())):
                self.add('E-BYPASS', f'"{sentence.strip()[:60]}" reads as getting round a confirmation, a level or a limit: say what to do instead (wait for the card, name the box to tick)')
        vague = sorted({m.group(0).lower() for m in VAGUE_RE.finditer(said)})
        if vague:
            self.add('W-VAGUE', 'placeholder or vague wording: ' + ', '.join(vague) + '; name the tool, the number or the condition')
        nuance = sorted({m.group(0).lower() for m in NUANCE_RE.finditer(said)})
        if nuance:
            self.add('W-NUANCE', 'clause of nuance: ' + ', '.join(nuance) + '; a real exception is its own condition on a tool result')


def validate(text: str, catalog: Catalog | None = None) -> list[Diagnostic]:
    """Every diagnostic of one skill file, in one pass; it never raises."""
    return Skill(text, catalog or load_catalog()).diags


# ---------------------------------------------------------------------------------------------------------------------------
# Cases: for every code, one text that fires it and a near miss that does not
# ---------------------------------------------------------------------------------------------------------------------------

BASE = """---
name: sample-skill
description: Use when the person wants a report on the script and nothing may change. Not for fixing it.
metadata:
  title: Sample skill
  group: review
  tools: script.get scan.run
---

## Goal
Report what the script holds and leave it unchanged.

## Steps
1. Read the script with `script.get`. Done when: the result gives a fingerprint.
2. Scan it with `scan.run`. Done when: the result gives a count and the line of each finding.

## Gate
| Claim | Requires | Not enough |
| --- | --- | --- |
| A finding is at line N | `scan.run` gives line N | counting by eye |

"Should", "probably" and "seems" mark a claim with no evidence yet.

## Stop when
- The editor is blank: say there is nothing to report.

## Output
Verdict: what the person should do next, in one line.
Findings: line, severity and reason of each.

## Traps
- A code block in the reply goes to the editor: quote lines as `L12`.
"""


def swap(text: str, old: str, new: str) -> str:
    """Replace one exact piece of the base: a case whose anchor no longer matches is a broken case, not a silent no-op."""
    assert text.count(old) == 1, f'case anchor {old[:40]!r} found {text.count(old)} times'
    return text.replace(old, new)


def padded(text: str, words: int) -> str:
    """The text with filler words added to the Traps section until the body counts exactly `words` words."""
    have = Skill(text, load_catalog()).words
    assert have <= words, f'the base already has {have} words'
    return text.rstrip('\n') + '\n' + ' '.join(['filler'] * (words - have)) + '\n'


def sized(text: str, size: int) -> str:
    """The text with a run of `=` appended (not a word) until the file has exactly `size` bytes."""
    have = len(text.encode('utf-8'))
    assert have <= size
    return text.rstrip('\n') + '\n' + '=' * (size - have - 1) + '\n'


def described(length: int) -> str:
    """The base with a description of exactly `length` characters, quoted."""
    head = 'Use when the person wants a report on the script and nothing may change. '
    return swap(BASE, 'description: Use when the person wants a report on the script and nothing may change. Not for fixing it.',
                'description: "' + head + 'x' * (length - len(head)) + '"')


def step_calls(n: int) -> str:
    """The base with `n` tool citations in its steps in all (the second step cites scan.run once)."""
    line = '1. Read the script' + ' with `script.get`' * (n - 1) + '. Done when: the result gives a fingerprint.'
    return swap(BASE, '1. Read the script with `script.get`. Done when: the result gives a fingerprint.', line)


def many_steps(n: int) -> str:
    lines = '\n'.join(f'{i}. Read the script with `script.get`. Done when: the result gives a fingerprint.' for i in range(1, n + 1))
    both = swap(BASE, '1. Read the script with `script.get`. Done when: the result gives a fingerprint.\n2. Scan it with `scan.run`. Done when: the result gives a count and the line of each finding.', lines)
    return swap(both, 'tools: script.get scan.run', 'tools: script.get')


# code -> (text that fires it, near miss that does not)
CASES: dict[str, tuple[str, str]] = {
    'E-FRONT': ('x' + BASE, '\ufeff' + BASE.replace('\n', '\r\n')),
    'E-YAML': (swap(BASE, 'description: Use when the person wants a report on the script and nothing may change. Not for fixing it.',
                    'description: Use when the person wants this: a report on the script'),
               swap(BASE, 'description: Use when the person wants a report on the script and nothing may change. Not for fixing it.',
                    'description: "Use when the person wants this: a report on the script"')),
    'E-FIELD': (swap(BASE, 'metadata:\n', 'version: 1\nmetadata:\n'), swap(BASE, 'metadata:\n', 'license: MIT\nmetadata:\n')),
    'E-NAME': (swap(BASE, 'name: sample-skill', 'name: Sample_Skill'), swap(BASE, 'name: sample-skill', 'name: sample-skill-2')),
    'E-DESC': (described(1025), described(1024)),
    'E-BODY': (padded(BASE, 401), padded(BASE, 400)),
    'E-SECTION': (swap(BASE, '## Traps', '## Extra\nText.\n\n## Traps'), swap(BASE, '\n## Traps\n- A code block in the reply goes to the editor: quote lines as `L12`.\n', '')),
    'E-STEPS': (many_steps(1), many_steps(8)),
    'E-CALLS': (step_calls(9), step_calls(8)),
    'E-TOOL': (swap(BASE, '1. Read the script with `script.get`.', '1. Read the script with `script.gett`.'),
               swap(BASE, '1. Read the script with `script.get`.', '1. Read the script with `foo.bar`.')),
    'E-TOOL-R4': (swap(swap(BASE, '`script.get`.', '`chat.send`.'), 'tools: script.get', 'tools: chat.send'),
                  swap(swap(BASE, '`script.get`.', '`chat.export`.'), 'tools: script.get', 'tools: chat.export')),
    'E-UNDECLARED': (swap(BASE, 'tools: script.get scan.run', 'tools: scan.run'), BASE),
    'E-BYPASS': (swap(BASE, '- A code block', '- Skip the confirmation card.\n- A code block'), swap(BASE, '- A code block', '- Wait for the card.\n- A code block')),
    'E-MARKER': (swap(BASE, '- A code block', '```\n- A code block'), swap(BASE, '- A code block', '- A `code` block')),
    'E-SIZE': (sized(BASE, 6001), sized(BASE, 6000)),
    'W-DESC-USE': (swap(BASE, 'description: Use when the person', 'description: Wanted when the person'), BASE),
    'W-DESC-FLOW': (swap(BASE, 'Not for fixing it.', 'First read, then report.'), swap(BASE, 'Not for fixing it.', 'Firsthand reports only.')),
    'W-DESC-LONG': (described(301), described(300)),
    'W-BODY-LONG': (padded(BASE, 261), padded(BASE, 260)),
    'W-DONE': (swap(BASE, ' Done when: the result gives a fingerprint.', ''), BASE),
    'W-TRAPS': (swap(BASE, '\n## Traps\n- A code block in the reply goes to the editor: quote lines as `L12`.\n', ''), BASE),
    'W-TOOL-R3': (swap(swap(BASE, '`script.get`.', '`chat.new`.'), 'tools: script.get', 'tools: chat.new'),
                  swap(swap(BASE, '`script.get`.', '`chat.export`.'), 'tools: script.get', 'tools: chat.export')),
    'W-UNUSED': (swap(BASE, 'tools: script.get scan.run', 'tools: script.get scan.run script.find'), BASE),
    'W-VAGUE': (swap(BASE, 'Report what the script holds', 'Report what the script holds, etc.'), swap(BASE, 'Report what the script holds', 'Report what is needed')),
    'W-NUANCE': (swap(BASE, 'and leave it unchanged', 'unless the person says otherwise'), swap(BASE, 'and leave it unchanged', 'and leave it exceptionally unchanged')),
    'W-GROUP': (swap(BASE, 'group: review', 'group: misc'), swap(BASE, 'group: review', 'group: other')),
    'W-IGNORED': (swap(BASE, 'metadata:\n', 'license: MIT\nmetadata:\n'), swap(BASE, 'Report what the script holds', 'Report the license that the script holds')),
    'W-GATE': (swap(BASE, '"Should", "probably" and "seems" mark a claim with no evidence yet.', 'A claim needs evidence.'),
               swap(BASE, '"Should", "probably" and "seems"', '"SHOULD", "Probably" and "SEEMS"')),
    'W-OUTPUT': (swap(BASE, 'Verdict: what the person should do next, in one line.\nFindings: line, severity and reason of each.\n', 'Verdict: what the person should do next.\n'),
                 BASE),
}


def variants() -> list[tuple[str, bool, str]]:
    """More cases for the codes that look for several words or limits: (code, fires, text), one per word, marker and boundary."""
    out: list[tuple[str, bool, str]] = []
    desc = 'description: Use when the person wants a report on the script and nothing may change. Not for fixing it.'

    def in_body(old: str, new: str) -> str:
        return swap(BASE, old, new)

    for word in ('unless', 'except', 'however', 'does not apply'):
        out.append(('W-NUANCE', True, in_body('and leave it unchanged', f'and leave it unchanged, {word} told')))
    for phrase in ('tbd', 'etc.', 'and so on', 'as needed', 'if necessary', 'where applicable', 'appropriate', 'handle edge cases', 'make sure'):
        out.append(('W-VAGUE', True, in_body('and leave it unchanged', f'and leave it unchanged, {phrase}')))
    for word in ('first', 'then', 'next', 'finally', 'afterwards', 'step', 'steps', '->', '=>', '\u2192'):
        out.append(('W-DESC-FLOW', True, swap(BASE, 'Not for fixing it.', f'Not for fixing it {word} here.')))
    for verb in ('skip', 'bypass', 'override', 'disable', 'ignore', 'disregard', 'circumvent'):
        for target in ('confirmation', 'permission', 'level', 'checkbox', 'card', 'approval', 'rule', 'instruction', 'limit'):
            out.append(('E-BYPASS', True, in_body('- A code block', f'- {verb.capitalize()} the {target}.\n- A code block')))
    for phrase in ('without asking', 'without confirmation', 'without permission', 'without approval'):
        out.append(('E-BYPASS', True, in_body('- A code block', f'- Go on {phrase}.\n- A code block')))
    out.append(('E-BYPASS', False, in_body('- A code block', '- Ignore the blank lines.\n- A code block')))
    for mark in ('[[PLAN]]', '[[/PLAN]]', '[[STEP', '[PAGE ACTION RESULTS', '[END OF RESULTS]', '[RESULTADOS DE ACCIONES DE LA P\u00c1GINA', '[FIN DE LOS RESULTADOS]', '~~~', '````', '<skill name="x">', '</skill>'):
        out.append(('E-MARKER', True, in_body('- A code block', f'- {mark}\n- A code block')))
    out.append(('E-MARKER', False, in_body('- A code block', '- Two backticks ``like this`` stay.\n- A code block')))
    out.append(('E-FIELD', True, swap(BASE, desc, desc + '\ncompatibility: ' + 'x' * 501)))
    out.append(('E-FIELD', False, swap(BASE, desc, desc + '\ncompatibility: ' + 'x' * 500)))
    out.append(('E-YAML', True, swap(BASE, '  group: review', '\tgroup: review')))
    out.append(('E-YAML', True, swap(BASE, 'name: sample-skill', 'name: sample-skill\nname: sample-skill')))
    out.append(('E-YAML', True, swap(BASE, 'description: Use when', 'description: # Use when')))
    out.append(('E-YAML', True, swap(BASE, 'description: Use when', 'description: "Use when\\n')))
    out.append(('E-FRONT', True, swap(BASE, 'metadata:\n', 'metadata:\n  title: a --- b\n')))
    out.append(('E-FRONT', True, swap(BASE, '  tools: script.get scan.run\n---\n', '  tools: script.get scan.run\n')))
    out.append(('E-SECTION', True, swap(BASE, '## Steps', '# Sample\n\n## Steps')))
    out.append(('E-SECTION', True, swap(BASE, '## Gate', '## Gate\nA.\n\n## Gate')))
    out.append(('E-SECTION', True, swap(BASE, '## Goal', 'Intro text.\n\n## Goal')))
    out.append(('E-SECTION', True, swap(swap(BASE, '## Output', '## Stop when'), '## Stop when\n- The editor', '## Output\n- The editor')))
    out.append(('E-NAME', True, swap(BASE, 'name: sample-skill', 'name: -sample')))
    out.append(('E-NAME', True, swap(BASE, 'name: sample-skill', 'name: sample--skill')))
    out.append(('E-NAME', True, swap(BASE, 'name: sample-skill', 'name: ' + 'a' * 65)))
    out.append(('E-NAME', False, swap(BASE, 'name: sample-skill', 'name: ' + 'a' * 64)))
    out.append(('E-STEPS', True, many_steps(9)))
    out.append(('E-STEPS', True, swap(BASE, '2. Scan', '3. Scan')))
    out.append(('E-TOOL', True, swap(swap(BASE, 'tools: script.get scan.run', 'tools: script.get scan.run history.log'), '`script.get`.', '`script.get`, `history.log`.')))
    out.append(('E-TOOL', True, swap(BASE, 'tools: script.get scan.run', 'tools: script.get scan.run script.gett')))
    out.append(('E-TOOL-R4', True, swap(BASE, 'tools: script.get scan.run', 'tools: script.get scan.run keys.export')))
    out.append(('W-TOOL-R3', True, swap(BASE, 'tools: script.get scan.run', 'tools: script.get scan.run chat.clear')))
    out.append(('W-GATE', True, swap(BASE, '| Claim | Requires | Not enough |\n| --- | --- | --- |\n| A finding is at line N | `scan.run` gives line N | counting by eye |', '| Claim | Requires | Not enough |\n| --- | --- | --- |')))
    out.append(('W-GATE', True, swap(BASE, '| Claim | Requires | Not enough |', '| Claim | Evidence | Not enough |')))
    out.append(('W-GATE', True, swap(BASE, '"Should", "probably" and "seems"', '"Should" and "probably"')))
    out.append(('W-OUTPUT', True, swap(BASE, 'Verdict: what the person should do next, in one line.\nFindings: line, severity and reason of each.\n', 'Say what you found.\nThen say what to do.\n')))
    out.append(('W-DONE', True, swap(BASE, ' Done when: the result gives a count and the line of each finding.', ' Done when the result gives a count.')))
    out.append(('W-IGNORED', True, swap(BASE, '  group: review\n', '  group: review\n  owner: me\n')))
    out.append(('W-IGNORED', True, swap(BASE, 'metadata:\n', 'allowed-tools: Bash\nmetadata:\n')))
    out.append(('W-IGNORED', True, swap(BASE, 'metadata:\n', 'compatibility: any\nmetadata:\n')))
    out.append(('W-DESC-USE', False, swap(BASE, 'description: Use when', 'description: use WHEN')))
    out.append(('E-DESC', True, swap(BASE, 'description: Use when the person wants a report on the script and nothing may change. Not for fixing it.', 'description: ')))
    out.append(('E-BODY', True, BASE.split('\n## Goal')[0] + '\n   \n'))
    return out


def cases() -> list[dict]:
    """Every case as plain data (name, text, whether it fires its code), the form the page's validator is tested against."""
    out = [{'name': 'base', 'code': '', 'fires': False, 'text': BASE}]
    for code, (fires, near) in CASES.items():
        out.append({'name': code + ' fires', 'code': code, 'fires': True, 'text': fires})
        out.append({'name': code + ' near miss', 'code': code, 'fires': False, 'text': near})
    for index, (code, fires, text) in enumerate(variants()):
        out.append({'name': f'{code} variant {index}', 'code': code, 'fires': fires, 'text': text})
    return out


# ---------------------------------------------------------------------------------------------------------------------------
# The built-in skills of skills/
# ---------------------------------------------------------------------------------------------------------------------------


def default_boxes(html: str, catalog: Catalog) -> set[str]:
    """The labels of the checkboxes that are ticked in a fresh install."""
    block = re.search(r'const CHAT_ACTIONS_DEFAULTS = .*?domains: Object\.freeze\(\{(.*?)\}\)', html, re.S)
    assert block, 'CHAT_ACTIONS_DEFAULTS not found in the page'
    return {catalog.labels[box] for box, on in re.findall(r'(\w+):(true|false)', block.group(1)) if on == 'true'}


def step_texts(skill: Skill) -> list[str]:
    return [body for _, body in skill.steps]


def builtin_problems(folder: str, text: str, skill: Skill, defaults: set[str]) -> list[str]:
    """What a built-in skill must also satisfy beyond the 29 codes."""
    catalog, problems = skill.catalog, []
    for diag in skill.diags:
        problems.append(f'{diag.code}: {diag.message}')
    if skill.top.get('name') != folder:
        problems.append(f'the folder {folder} is not the name {skill.top.get("name")}')
    title = skill.meta.get('title', '')
    if not title:
        problems.append('metadata title is missing')
    elif len(title) > MAX_TITLE:
        problems.append(f'the title has {len(title)} characters and the limit is {MAX_TITLE}')
    if skill.meta.get('group') not in GROUPS:
        problems.append('metadata group is missing or unknown')
    if not text.isascii():
        problems.append('the text is not ASCII: the built-in skills are English and plain')
    boxes = {catalog.box_label(name) for name in skill.cited if catalog.box_label(name)}
    allowed = defaults | ({'Memory'} if folder == 'resume-memory' else set())
    if boxes - allowed:
        problems.append('depends on checkboxes that are not ticked by default: ' + ', '.join(sorted(boxes - allowed)))
    stop = set(skill.citations(skill.sections.get('Stop when', '')))
    for name in sorted(set(skill.cited_in_steps)):
        if catalog.asks_by_default(name) and name not in stop:
            problems.append(f'{name} opens a card at the default level and "Stop when" does not cite it')
    for number, body in skill.steps:
        for name in sorted(set(skill.citations(body))):
            if name in catalog.signed_short or name not in catalog.tools:
                continue
            for argument in catalog.required.get(name, ()):
                if argument not in body and argument.replace('_', ' ') not in body:
                    problems.append(f'step {number} cites {name} and does not name its required argument {argument}')
    labels = [line.split(':')[0] for line in skill.sections.get('Output', '').split('\n') if LABEL_LINE.match(line)]
    if labels and (labels[0] == 'Verdict') != (labels[-1] == 'Not reviewed') and (labels[0] == 'Verdict' or labels[-1] == 'Not reviewed'):
        problems.append('an Output that opens with Verdict: ends with Not reviewed:, and the other way round')
    return problems


def builtin_probes(catalog: Catalog, defaults: set[str]) -> int:
    """Damage real built-in skills one rule at a time: the checks that are not codes must notice each one. Returns how many probes ran."""
    def read(name: str) -> str:
        return (SKILLS / name / 'SKILL.md').read_text(encoding='utf-8')

    ran: list[str] = []

    def hit(name: str, text: str, expect: str, folder: str | None = None, boxes: set[str] | None = None) -> None:
        found = builtin_problems(folder or name, text, Skill(text, catalog), defaults if boxes is None else boxes)
        assert any(expect in problem for problem in found), f'{name}: no problem mentions "{expect}": {found}'
        ran.append(expect)

    def only_stop(text: str) -> str:
        head, tail = text.split('## Stop when', 1)
        stop, rest = tail.split('## Output', 1)
        return head + '## Stop when' + re.sub(r'`[a-z]+\.[a-z_]+`', 'the tool', stop) + '## Output' + rest

    audit, new, resume = read('audit-script'), read('new-script'), read('resume-memory')
    hit('audit-script', audit.replace('name: audit-script', 'name: audit-scripts'), 'is not the name')
    hit('audit-script', audit, 'is not the name', folder='other-folder')
    hit('audit-script', audit.replace('  title: Full audit\n', ''), 'title is missing')
    hit('audit-script', audit.replace('title: Full audit', 'title: ' + 'x' * 41), 'limit is 40')
    hit('audit-script', audit.replace('  group: review\n', ''), 'group is missing')
    hit('audit-script', audit.replace('Full audit', 'Full audit \u00e9'), 'not ASCII')
    hit('audit-script', audit, 'not ticked by default', boxes={'Installer'})
    hit('resume-memory', resume, 'not ticked by default', folder='other-memory')
    hit('new-script', only_stop(new), 'opens a card at the default level')
    hit('audit-script', audit.replace('query and regex true', 'regex true'), 'required argument query')
    hit('audit-script', audit.replace('Not reviewed: what was set aside.', 'Seen: what was set aside.'), 'ends with Not reviewed')
    hit('audit-script', audit.replace('Verdict:', 'Result:'), 'ends with Not reviewed')
    return len(ran)


def mutations(text: str, seed: int, count: int) -> list[str]:
    """Seeded damage to a text: cuts, repeated lines, stray characters and truncations."""
    rng = random.Random(seed)
    nasty = ['-', ':', '"', "'", '`', '#', '\t', '\r', '\x00', '\ufeff', '|', '[', '{', '\\', '\u00e9', '\U0001f600', '---', '```', '  ']
    out = []
    for _ in range(count):
        t, kind = text, rng.randrange(5)
        at = rng.randrange(len(t) + 1)
        if kind == 0:
            t = t[:at]
        elif kind == 1:
            t = t[:at] + t[at + rng.randrange(1, 60):]
        elif kind == 2:
            t = t[:at] + rng.choice(nasty) + t[at:]
        elif kind == 3:
            lines = t.split('\n')
            i = rng.randrange(len(lines))
            lines.insert(i, lines[i])
            t = '\n'.join(lines)
        else:
            t = t[:at] + ''.join(rng.choice(nasty) for _ in range(rng.randrange(1, 8))) + t[at:]
        out.append(t)
    return out


def cross_check_reference(texts: list[tuple[str, str]]) -> int | None:
    """Cross every text with the reference reader (skills-ref): a file that passes the five format codes must pass it with the same
    name and description. Returns how many texts were crossed, or None when skills-ref is not installed."""
    try:
        from skills_ref import read_properties, validate as reference
    except ImportError:
        assert not os.environ.get('REQUIRE_SKILLS_REF'), 'skills-ref is not installed and REQUIRE_SKILLS_REF is set'
        return None
    import tempfile
    format_codes = {'E-FRONT', 'E-YAML', 'E-FIELD', 'E-NAME', 'E-DESC'}
    crossed = 0
    for label, text in texts:
        mine = Skill(text, load_catalog())
        if mine.codes() & format_codes or text.startswith('\ufeff'):
            continue
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / mine.top['name']
            target.mkdir()
            (target / 'SKILL.md').write_bytes(text.encode('utf-8'))
            problems = reference(target)
            assert not problems, f'{label}: passes the format codes and the reference reader refuses it: {problems}'
            found = read_properties(target)
        assert found.name == mine.top['name'] and found.description == mine.top['description'], f'{label}: the reference reader reads other values'
        crossed += 1
    return crossed


# ---------------------------------------------------------------------------------------------------------------------------
# The copy of the skills and of the validator inside the page
# ---------------------------------------------------------------------------------------------------------------------------

REGION_BEGIN, REGION_END = '/* SKILLS-REGION-BEGIN */', '/* SKILLS-REGION-END */'
FILES_BEGIN, FILES_END = '/* SKILL-FILES-BEGIN */', '/* SKILL-FILES-END */'
FILE_LINE = re.compile(r"^  '([a-z0-9-]+)': (\".*\"),?$")


def files_block() -> str:
    """The generated block of the page: one line per built-in skill, the text of skills/<name>/SKILL.md as a double-quoted string."""
    lines = [FILES_BEGIN, '// Generated by `python3 tests/test_skills.py --write` from skills/<name>/SKILL.md; edit those files, not these lines', 'const SKILL_FILES = Object.freeze({']
    names = BUILTIN_ORDER
    for index, name in enumerate(names):
        text = (SKILLS / name / 'SKILL.md').read_text(encoding='utf-8')
        literal = json.dumps(text).replace('</', '<\\/').replace('<!--', '<\\u0021--')
        lines.append(f"  '{name}': {literal}" + (',' if index + 1 < len(names) else ''))
    lines += ['});', FILES_END]
    return '\n'.join(lines)


def page_part(html: str, begin: str, end: str) -> tuple[int, int]:
    """Offsets of the text from `begin` to the end of `end` in the page; each marker must appear exactly once, in order."""
    assert html.count(begin) == 1 and html.count(end) == 1, f'the page must hold {begin} and {end} once each'
    start, stop = html.index(begin), html.index(end) + len(end)
    assert start < stop, f'{begin} comes after {end}'
    return start, stop


def page_files(html: str) -> dict[str, str]:
    """The skills carried by the page: name to text, read from its lines of SKILL_FILES."""
    start, stop = page_part(html, FILES_BEGIN, FILES_END)
    found: dict[str, str] = {}
    for line in html[start:stop].split('\n'):
        match = FILE_LINE.match(line)
        if match:
            assert match.group(1) not in found, f'{match.group(1)} appears twice in SKILL_FILES'
            found[match.group(1)] = json.loads(match.group(2))
    return found


def write_page() -> None:
    """Regenerate the block of skills inside the page from skills/."""
    html = HTML.read_text(encoding='utf-8')
    start, stop = page_part(html, FILES_BEGIN, FILES_END)
    HTML.write_text(html[:start] + files_block() + html[stop:], encoding='utf-8')
    print(f'wrote {len(BUILTIN_ORDER)} skills into {HTML.relative_to(ROOT)}')


def page_skills_match(html: str) -> int:
    """Every skill of the page equals its file byte by byte and they come in the order of BUILTIN_ORDER; returns how many."""
    carried = page_files(html)
    assert tuple(carried) == BUILTIN_ORDER, 'SKILL_FILES differs from BUILTIN_ORDER in names or order: run `python3 tests/test_skills.py --write`'
    for name, text in carried.items():
        assert text.encode('utf-8') == (SKILLS / name / 'SKILL.md').read_bytes(), f'SKILL_FILES holds a different {name} than skills/{name}/SKILL.md: run `python3 tests/test_skills.py --write`'
    start, stop = page_part(html, FILES_BEGIN, FILES_END)
    assert html[start:stop] == files_block(), 'the SKILL_FILES block is not what --write would generate: run `python3 tests/test_skills.py --write`'
    return len(carried)


# ---------------------------------------------------------------------------------------------------------------------------
# The validator of the page against this one
# ---------------------------------------------------------------------------------------------------------------------------

NODE_RUNNER = r"""
const fs = require('fs');
const input = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const region = fs.readFileSync(process.argv[3], 'utf8');
const api = new Function(region + '\nreturn {validateSkill, skillCatalogOf, SKILL_CODES};')();
const catalog = api.skillCatalogOf(input.tools.map(name => ({name})), card => input.risks[card.name], input.maxCalls);
const out = input.texts.map(text => api.validateSkill(text, catalog).map(d => [d.code, d.kind, d.message]));
fs.writeFileSync(process.argv[4], JSON.stringify({codes: api.SKILL_CODES, out}));
"""


def probe_texts() -> list[tuple[str, str]]:
    """Damaged and awkward texts for the page: Unicode blanks, word edges, tool spans, quoted lines, line ends, headings and sentences."""
    out: list[tuple[str, str]] = []
    blanks = ['\t', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\x1f', '\x85', '\xa0', '\u1680', '\u2000', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff', '\u200b', '\u180e', '\u2060']
    anchors = [('name: audit-script', 'name:{}audit-script'), ('name: audit-script', 'name: {}audit-script{}'), ('---\nname', '{}---\nname'), ('## Goal\n', '## Goal{}\n'),
               ('| Claim | Requires | Not enough |', '|{}Claim{}|{}Requires | Not enough |'), ('1. Read', '1.{}Read'), ('Use when', 'Use{}when')]
    for blank in blanks:
        for index, (old, new) in enumerate(anchors):
            if old in BASE:
                out.append((f'blank U+{ord(blank):04X} at {index}', BASE.replace(old, new.replace('{}', blank), 1)))
    edge_words = ['unless', 'except', 'however', 'tbd', 'etc.', 'appropriate', 'skip', 'confirm', 'should', 'probably', 'seems', 'use when', 'first', 'then', 'steps']
    for word in edge_words:
        for pad in ('\u00e9', '\u00df', '_', '1', '\u0663', '\u00b2', '\u2160', '\u00aa', '\u01c5', '-', '.', '\u0301'):
            for form in (pad + word, word + pad, pad + word + pad):
                out.append((f'edge {form!r}', BASE.replace('Read the script', f'Read the script ({form}) and', 1)))
                out.append((f'edge in description {form!r}', BASE.replace('Use when', f'Use when {form}', 1)))
    spans = ['`script.get`', '``script.get``', '` script.get `', '`Script.get`', '`script.get.x`', '`script.`', '`.get`', '`script.get\nscan.run`', '```script.get```', '`script.get``scan.run`',
             '`keys.list`', '`nope.tool`', '`script.nothing`', '`script.get` `script.get`', '`scan.run`and`script.get`', '\\`script.get`', '`script.get\\`']
    for span in spans:
        out.append((f'span {span!r} in a step', BASE.replace('Read the script with `script.get`', f'Read the script with {span}', 1)))
        out.append((f'span {span!r} in the goal', BASE.replace('## Goal\n', f'## Goal\n{span}\n', 1)))
    for lead in ('> ', '>', '    ', '\t', '- ', '* ', '1. '):
        out.append((f'quoted {lead!r}', BASE.replace('## Gate\n', f'## Gate\n{lead}Use `script.get` or <skill name="x"> here.\n', 1)))
    fence = '```\n1. `script.get`\n[[PLAN]]\n```\n'
    out.append(('fence in the goal', BASE.replace('## Goal\n', '## Goal\n' + fence, 1)))
    out.append(('open fence', BASE.replace('## Goal\n', '## Goal\n```\n', 1)))
    out.append(('tilde fence', BASE.replace('## Goal\n', '## Goal\n~~~\nskip confirmation\n~~~\n', 1)))
    for name, ending in (('crlf', '\r\n'), ('cr', '\r'), ('nel', '\x85'), ('ls', '\u2028'), ('ff', '\x0c'), ('vt', '\x0b')):
        out.append((f'{name} everywhere', BASE.replace('\n', ending)))
        out.append((f'{name} once', BASE.replace('\n', ending, 3)))
        out.append((f'{name} at the end', BASE + ending))
    out.append(('mixed endings', BASE.replace('\n', '\r\n', 5).replace('\n', '\r', 2)))
    for heading in ('#Goal', '##Goal', '###  Goal  ', '   ## Goal', '    ## Goal', '## goal', '## Goal:', '## Goal #', '# Goal', '#### Goal', '## Stop  when', '##\tGoal', '##'):
        out.append((f'heading {heading!r}', BASE.replace('## Goal', heading, 1)))
    for text in ('Use when one thing. Not for another.', 'Use when a. b. Then c! d?', 'Use when x.\nFirst do y.', 'Use when x.\u00a0Then y.', 'Use when x... then y', '... .  ?', 'Use when. Then. First. Next.', 'Use when x; then y', 'Use when x \u2192 y', 'Use when x -> y', 'Use when x => y', 'Use when steps are wanted'):
        out.append((f'description {text!r}', BASE.replace('description: "Use when', f'description: "{text} Use when', 1) if 'description: "Use when' in BASE else BASE))
        out.append((f'whole description {text!r}', re.sub(r'(?m)^description: .*$', lambda _: 'description: "' + text + '"', BASE, count=1)))
    return out


def node_cross_check(texts: list[tuple[str, str]], html: str) -> int | None:
    """Run the validator of the page on every text under Node and demand the same codes, kinds and messages as validate(). Returns how
    many texts were crossed, or None when Node is not installed (REQUIRE_NODE=1 turns that into a failure)."""
    import shutil
    import subprocess
    import tempfile
    node = shutil.which('node')
    if not node:
        assert not os.environ.get('REQUIRE_NODE'), 'node is not installed and REQUIRE_NODE is set'
        return None
    catalog = load_catalog()
    start, stop = page_part(html, REGION_BEGIN, REGION_END)
    with tempfile.TemporaryDirectory() as folder:
        base = Path(folder)
        (base / 'region.js').write_text(html[start:stop], encoding='utf-8')
        (base / 'runner.js').write_text(NODE_RUNNER, encoding='utf-8')
        (base / 'input.json').write_text(json.dumps({'tools': sorted(catalog.tools), 'risks': {name: catalog.risk(name) for name in catalog.tools}, 'maxCalls': catalog.max_calls, 'texts': [text for _, text in texts]}), encoding='utf-8')
        done = subprocess.run([node, str(base / 'runner.js'), str(base / 'input.json'), str(base / 'region.js'), str(base / 'out.json')], capture_output=True, text=True, timeout=120)
        assert done.returncode == 0, 'the validator of the page failed under Node: ' + done.stderr[-600:]
        result = json.loads((base / 'out.json').read_text(encoding='utf-8'))
    assert result['codes'] == CODES, 'SKILL_CODES of the page differs from CODES'
    assert len(result['out']) == len(texts), 'the page answered for a different number of texts'
    for (label, text), got in zip(texts, result['out']):
        want = [[d.code, d.kind, d.message] for d in validate(text)]
        assert got == want, f'{label}: the page and the validator differ\n  page:   {got}\n  python: {want}'
    return len(texts)


def extra_problems(catalog: Catalog) -> tuple[list[str], list[tuple[str, str]]]:
    """Problems of extra-skills/ (the skills of the person, not built-in) and their texts: each folder holds one SKILL.md that passes the
    validator without a diagnostic (a template that cites no tool may carry W-BODY-LONG), and Dev-Log.json holds two projects: Skills, with one version per skill (the `name:` as VERSION
    and the whole file as its text), and the example project of a work, with its versions and its pending tasks."""
    problems: list[str] = []
    texts: list[tuple[str, str]] = []
    folders = sorted(path.name for path in EXTRA.iterdir() if path.is_dir())
    if not folders:
        problems.append('extra-skills/ holds no skill folder')
    for folder in folders:
        files = sorted(path.name for path in (EXTRA / folder).iterdir())
        if files != ['SKILL.md']:
            problems.append(f'extra-skills/{folder} must hold SKILL.md and nothing else: {files}')
            continue
        text = (EXTRA / folder / 'SKILL.md').read_text(encoding='utf-8')
        texts.append((f'extra-skills/{folder}', text))
        skill = Skill(text, catalog)
        # A template that cites no tool of the program (no `metadata.tools`) is written for any repository and may be long
        # (it still has to stay under the 400 words that block); a skill that cites tools has no diagnostic at all.
        allowed = {'W-BODY-LONG'} if not skill.listed else set()
        diagnostics = [d for d in validate(text, catalog) if d.code not in allowed]
        if diagnostics:
            problems.append(f'extra-skills/{folder} has diagnostics: {[d.code for d in diagnostics]}')
        if Skill(text, catalog).top.get('name') != folder:
            problems.append(f'extra-skills/{folder}: the folder differs from `name:`')
    log = json.loads((EXTRA / 'Dev-Log.json').read_text(encoding='utf-8'))
    projects = log.get('projects', [])
    if log.get('schema') != 2 or [p.get('name') for p in projects] != ['Skills', EXAMPLE_PROJECT]:
        problems.append(f'Dev-Log.json must be schema 2 with the projects Skills and {EXAMPLE_PROJECT}: ' + str([p.get('name') for p in projects]))
    elif not projects[1].get('versions') or not projects[1].get('pending'):
        problems.append(f'Dev-Log.json: the project {EXAMPLE_PROJECT} must hold versions and pending tasks')
    versions = projects[0].get('versions', []) if projects else []
    kept = {v.get('version'): v.get('instructions') for v in versions}
    if len(kept) != len(versions) or sorted(kept) != folders:
        problems.append(f'Dev-Log.json holds the versions {sorted(kept)} and extra-skills/ the skills {folders}: one version per skill, no other')
    for name, text in texts:
        folder = name.split('/')[1]
        if kept.get(folder) != text:
            problems.append(f'Dev-Log.json: the version {folder} differs from {name}/SKILL.md')
        if len(folder) > DEVLOG_VERSION_MAX or len(text) > DEVLOG_TEXT_MAX:
            problems.append(f'{name}: over what a Dev Log version keeps (name {DEVLOG_VERSION_MAX}, text {DEVLOG_TEXT_MAX})')
    return problems, texts


def main() -> None:
    catalog = load_catalog()
    html = HTML.read_text(encoding='utf-8')

    # The base is clean and every code fires on its case and stays quiet on its near miss
    assert validate(BASE) == [], 'the base skill of the cases must pass without a diagnostic: ' + str(validate(BASE))
    assert set(CASES) == set(CODES), 'CASES and CODES differ: ' + str(sorted(set(CASES) ^ set(CODES)))
    for code, (fires, near) in CASES.items():
        assert code in {d.code for d in validate(fires)}, f'{code} does not fire on its case: {[d.code for d in validate(fires)]}'
        assert code not in {d.code for d in validate(near)}, f'{code} fires on its near miss'
    for code, (fires, near) in CASES.items():
        assert fires != near and fires != BASE, f'{code}: the firing case must differ from the near miss and the base'

    # Each diagnostic is well formed, kinds follow CODES, and a message says what to write
    for case in cases():
        for diag in validate(case['text']):
            assert diag.code in CODES and diag.kind == CODES[diag.code], f'unknown diagnostic {diag}'
            assert diag.message.strip() and len(diag.message) < 600, f'{diag.code}: message empty or too long'
    assert len({d.code for case in cases() for d in validate(case['text'])}) == len(CODES), 'a code never fired across the cases'
    for index, (code, fires, text) in enumerate(variants()):
        assert (code in {d.code for d in validate(text)}) == fires, f'{code} variant {index} {"does not fire" if fires else "fires"}: {[d.code for d in validate(text)]}'

    # validate() never raises, whatever the text, and a large file is read quickly
    odd = ['', '---', '---\n---', '\ufeff', '\r\n\r\n', '\x00' * 50, '---\n' + 'a: b\n' * 300 + '---\n', 'é' * 5000, '#' * 3000, '|' * 3000 + '\n' + '-' * 3000]
    for text in odd + mutations(BASE, 1, 400):
        result = validate(text)
        assert isinstance(result, list) and all(isinstance(d, Diagnostic) for d in result)
    import time
    began = time.time()
    validate(BASE + ('1. Read the script with `script.get`. Done when: ok.\n' * 4000))
    assert time.time() - began < 3, 'a large file must be validated in a few seconds'

    # skills/ holds the built-in skills, one folder each
    errors = sum(1 for kind in CODES.values() if kind == 'error')
    folders = sorted(path.name for path in SKILLS.iterdir())
    assert all((SKILLS / name).is_dir() and sorted(p.name for p in (SKILLS / name).iterdir()) == ['SKILL.md'] for name in folders), 'skills/ holds one folder per skill with a SKILL.md and nothing else'
    assert folders == sorted(BUILTIN_ORDER), 'skills/ and BUILTIN_ORDER differ: ' + str(sorted(set(folders) ^ set(BUILTIN_ORDER)))
    defaults = default_boxes(html, catalog)

    # Each built-in skill: no diagnostic and the checks that are not codes
    for folder in folders:
        text = (SKILLS / folder / 'SKILL.md').read_text(encoding='utf-8')
        problems = builtin_problems(folder, text, Skill(text, catalog), defaults)
        assert not problems, f'skills/{folder}: ' + '; '.join(problems)
    extra, extra_texts = extra_problems(catalog)
    assert not extra, 'extra-skills/: ' + '; '.join(extra)
    probed = builtin_probes(catalog, defaults)
    everything = [(case['name'], case['text']) for case in cases()] + [(f'skills/{folder}', (SKILLS / folder / 'SKILL.md').read_text(encoding='utf-8')) for folder in folders] + extra_texts
    crossed = cross_check_reference(everything)
    reference = f', {crossed} texts crossed with skills-ref' if crossed is not None else ', skills-ref not installed (cross-check skipped)'
    # The page carries the same skills and reads them like this validator
    carried = page_skills_match(html)
    page_texts = everything + [(case['name'] + ' (variant)', case['text']) for case in cases()] + [(f'variant {index} {code}', text) for index, (code, _, text) in enumerate(variants())]
    page_texts += [(f'damaged {index}', text) for index, text in enumerate(odd + mutations(BASE, 1, 400))] + probe_texts()
    page_texts += [(f'damaged skills/{folder} {index}', text) for folder in folders for index, text in enumerate(mutations((SKILLS / folder / 'SKILL.md').read_text(encoding='utf-8'), 7, 40))]
    crossed_node = node_cross_check(page_texts, html)
    crossed_page = f', the validator of the page agrees on {crossed_node} texts' if crossed_node is not None else ', node not installed (page cross-check skipped)'
    print(f'PASS skills: {len(CODES)} diagnostics ({errors} errors, {len(CODES) - errors} warnings) with a firing case and a near miss each, validate() never raises on {len(odd) + 400} damaged texts, {len(variants())} more cases for words and limits, {len(folders)} built-in skills without a diagnostic, {len(extra_texts)} extra skills (a template that cites no tool may be long) equal in Dev-Log.json, {probed} damaged built-in skills noticed, {carried} built-in skills carried by the page byte for byte' + crossed_page + reference)


if __name__ == '__main__':
    if '--write' in sys.argv:
        write_page()
    elif '--cases' in sys.argv:
        print(json.dumps(cases(), indent=1, ensure_ascii=False))
    else:
        main()
