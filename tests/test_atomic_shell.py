#!/usr/bin/env python3
from __future__ import annotations

import base64
import hashlib
import json
import os
import pty
import sys
import re
import shlex
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# No .gitignore in the repository: importing a sibling module must not leave a __pycache__ folder
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_quality import SPANISH_STRONG, SPANISH_WEAK  # noqa: E402
HELPER = ROOT / 'tests' / 'test_helpers.js'

NODE_GENERATOR = r'''
'use strict';
const {vm, makeContext, runFunctions, HTML} = require(process.env.HELPER);
const plan = JSON.parse(process.env.PLAN_JSON);
const ctx = makeContext({
  uiLang: 'en',
  currentLang: plan.lang || 'bash',
  tr: s => s,
  langText: (en, es) => en
});
runFunctions(ctx, [
  'langToMode','sanitizeFilenamePart','suggestScriptName','readScriptHeader','scriptLikelyNeedsRoot',
  'ensureShebang','pickHeredocDelimiter','shDq','shPath','expandLeadingTilde','defaultInstallPath',
  'unitNameFromPath','taskLabel','singleLineText','systemdExecPath',
  'syntaxCheckKind','buildScriptUpdateWrite','javaCheckLines','modeLines','swapLines','buildCompiledInstallWrite','languageInstallAdvice','buildAtomicHeredocWrite','scriptyaMenuName','installedScript','buildCopyBlock','cronTagFilterAwk','buildCronBlock',
  'buildServiceUnitContent','buildServiceBlock','buildServiceOnlyBlock',
  'buildTimerBlock','buildDeploymentSteps','buildInstallerScript','shSq','buildUninstallerScript'
]);
vm.runInContext(HTML.match(/^const INSTALL_BACKUP_SUFFIX = .*;$/m)[0], ctx);
const steps = vm.runInContext(`buildDeploymentSteps(${JSON.stringify(plan)})`, ctx);
const installer = vm.runInContext(`buildInstallerScript(${JSON.stringify(plan)},${JSON.stringify(steps)})`, ctx);
process.stdout.write(installer);
'''


def node_installer(plan: dict) -> str:
    env = os.environ.copy()
    env['HELPER'] = str(HELPER)
    env['PLAN_JSON'] = json.dumps(plan, ensure_ascii=False)
    result = subprocess.run(
        ['node', '-e', NODE_GENERATOR],
        cwd=ROOT,
        env=env,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if result.returncode:
        raise AssertionError(f'installer generation failed: {result.stderr}')
    return result.stdout


def node_uninstaller(plan: dict) -> str:
    env = {**os.environ, 'HELPER': str(HELPER), 'PLAN_JSON': json.dumps(plan, ensure_ascii=False)}
    js = NODE_GENERATOR.replace('process.stdout.write(installer);',
                                'process.stdout.write(vm.runInContext(`buildUninstallerScript(${JSON.stringify(plan)})`, ctx));')
    result = subprocess.run(['node', '-e', js], cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, f'uninstaller generation failed: {result.stderr}'
    return result.stdout


def node_steps(plan: dict) -> list[str]:
    """The commands of each step exactly as the modal offers them for pasting into a terminal."""
    env = {**os.environ, 'HELPER': str(HELPER), 'PLAN_JSON': json.dumps(plan, ensure_ascii=False)}
    js = NODE_GENERATOR.replace(
        "const installer = vm.runInContext(`buildInstallerScript(${JSON.stringify(plan)},${JSON.stringify(steps)})`, ctx);",
        "const installer = JSON.stringify(steps.map(s => s.cmd));"
    )
    result = subprocess.run(['node', '-e', js], cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def run_pasted(steps: list[str], *, env: dict[str, str], probe: str = '') -> subprocess.CompletedProcess[str]:
    """Run the steps one after another in ONE shell without -e, as a person pasting them into a terminal."""
    script = "trap 'echo USER_EXIT_TRAP >&2' EXIT\ntmp=USER_TMP; cron_tmp=USER_CRON\n"
    script += '\n'.join(steps) + '\necho SESSION_STILL_ALIVE\n' + probe
    return subprocess.run(['bash', '--norc', '--noprofile'], input=script, text=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, env=env, timeout=20, check=False)


def fake_tools(root: Path) -> tuple[Path, Path]:
    """Stub systemctl/loginctl that only record their calls, so no real unit is ever touched."""
    bin_dir = root / 'fakebin'; bin_dir.mkdir()
    log = root / 'calls.log'; log.write_text('')
    for name in ('systemctl', 'loginctl'):
        tool = bin_dir / name
        tool.write_text('#!/bin/sh\necho "' + name + ' $*" >> "$CALL_LOG"\n')
        tool.chmod(0o755)
    return bin_dir, log


def run_bash(script: str, *, env: dict[str, str] | None = None, timeout: float = 10.0) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ['bash', '-e'], input=script, text=True, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, env=env or os.environ.copy(), timeout=timeout, check=False
    )


def assert_bash_syntax(script: str) -> None:
    result = subprocess.run(['bash', '-n'], input=script, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, result.stderr


def test_installer_normal_install_and_permissions() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-atomic-shell-') as td:
        root = Path(td)
        target = root / 'bin' / 'hello.sh'
        plan = {
            'scope': 'user', 'task': 'none', 'path': str(target), 'unitName': 'hello',
            'desc': 'normal install', 'cronExpr': '0 3 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False,
            'code': 'echo hello\n'
        }
        installer = node_installer(plan)
        assert_bash_syntax(installer)
        result = run_bash(installer, env={**os.environ, 'HOME': str(root)})
        assert result.returncode == 0, result.stderr
        assert target.read_text() == '#!/bin/bash\necho hello\n'
        assert stat.S_IMODE(target.stat().st_mode) == 0o755


def test_hostile_path_is_literal_and_does_not_expand() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-hostile-') as td:
        root = Path(td)
        hostile_relative = 'dir with spaces/$still-literal/`tick`/"quoted".sh'
        target = root / 'home' / hostile_relative
        plan = {
            'scope': 'user', 'task': 'none', 'path': '$HOME/' + hostile_relative,
            'unitName': 'hostile', 'desc': 'hostile path', 'cronExpr': '0 3 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False,
            'code': 'printf "%s\\n" "literal"\n'
        }
        installer = node_installer(plan)
        assert_bash_syntax(installer)
        result = run_bash(installer, env={**os.environ, 'HOME': str(root / 'home')})
        assert result.returncode == 0, result.stderr
        assert target.exists(), f'hostile path was not created: {target}'


def test_interrupted_atomic_writer_preserves_existing_target_and_cleans_temp() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-interrupt-') as td:
        root = Path(td)
        target = root / 'target.sh'
        target.write_text('OLD\n')
        plan = {
            'scope': 'user', 'task': 'none', 'path': str(target), 'unitName': 'target',
            'desc': 'interrupt', 'cronExpr': '0 3 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False,
            'code': 'echo NEW\n'
        }
        installer = node_installer(plan)
        failing_tee = root / 'tee'
        failing_tee.write_text('#!/bin/sh\ncat >/dev/null\nexit 77\n')
        failing_tee.chmod(0o755)
        result = run_bash(installer, env={**os.environ, 'PATH': f'{root}:{os.environ.get("PATH", "")}'})
        assert result.returncode != 0
        assert target.read_text() == 'OLD\n'
        assert not any(p.name.startswith('.linuxmint-scripter.') for p in root.iterdir())


def test_destination_directory_is_never_used_as_move_target() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-destdir-') as td:
        root = Path(td)
        target = root / 'target.sh'
        target.mkdir()
        plan = {
            'scope': 'user', 'task': 'none', 'path': str(target), 'unitName': 'target',
            'desc': 'directory target', 'cronExpr': '0 3 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False,
            'code': 'echo NEW\n'
        }
        installer = node_installer(plan)
        result = run_bash(installer)
        assert result.returncode != 0
        assert list(target.iterdir()) == []


def test_cron_snapshot_preserves_existing_entries() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-cron-shell-') as td:
        root = Path(td)
        target = root / 'cron'
        target.write_text('17 4 * * * /usr/bin/keep-job # existing\n0 1 * * * "/old/place.sh" # mintforge:daily\n0 5 * * 0 "/x/other.sh" # mintforge:daily-weekly\n0 6 * * * /x/spaced.sh # mintforge:daily  \n')
        bin_dir = root / 'bin'; bin_dir.mkdir()
        stub = bin_dir / 'crontab'
        stub.write_text(
            '#!/bin/sh\n'
            'if [ "$1" = "-l" ]; then cat "$CRON_STORE"; exit 0; fi\n'
            'cat "$1" > "$CRON_STORE"\n'
        )
        stub.chmod(0o755)
        plan = {
            'scope': 'user', 'task': 'cron', 'path': '$HOME/.local/bin/daily.sh',
            'unitName': 'daily', 'desc': 'daily', 'cronExpr': '15 2 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False,
            'code': 'echo daily\n'
        }
        installer = node_installer(plan)
        result = run_bash(installer, env={**os.environ, 'PATH': f'{bin_dir}:{os.environ.get("PATH", "")}', 'CRON_STORE': str(target), 'HOME': str(root)})
        assert result.returncode == 0, result.stderr
        saved = target.read_text()
        assert '17 4 * * * /usr/bin/keep-job # existing' in saved
        assert '/old/place.sh' not in saved, 'the previous entry of the same unit was not replaced'
        assert '/x/spaced.sh' not in saved, 'an entry of the same unit with trailing blanks was not replaced'
        assert '0 5 * * 0 "/x/other.sh" # mintforge:daily-weekly' in saved, 'the task of ANOTHER unit whose name starts the same was deleted'
        assert len(re.findall(r'# mintforge:daily$', saved, re.M)) == 1
        assert '15 2 * * *' in saved


def test_service_generation_has_valid_systemd_unit_when_tool_exists() -> None:
    analyzer = shutil.which('systemd-analyze')
    if analyzer is None:
        print('SKIP atomic_shell: systemd-analyze not installed')
        return
    with tempfile.TemporaryDirectory(prefix='mint-systemd-') as td:
        root = Path(td)
        executable = root / 'job.sh'
        executable.write_text('#!/bin/bash\necho service\n')
        executable.chmod(0o755)
        plan = {
            'scope': 'user', 'task': 'service', 'path': str(executable),
            'unitName': 'job', 'desc': 'Nightly % backup', 'cronExpr': '0 3 * * *',
            'onCalendar': '*-*-* 03:00:00', 'restart': True, 'useSudo': False,
            'code': 'echo service\n'
        }
        # Validate just the generated unit, not the install side effects.
        env = os.environ.copy(); env['HELPER'] = str(HELPER); env['PLAN_JSON'] = json.dumps(plan, ensure_ascii=False)
        js = NODE_GENERATOR.replace(
            "const installer = vm.runInContext(`buildInstallerScript(${JSON.stringify(plan)},${JSON.stringify(steps)})`, ctx);",
            "const unit = vm.runInContext(`buildServiceUnitContent(${JSON.stringify(plan)},true)`, ctx); process.stdout.write(unit); process.exit(0);"
        ).replace("process.stdout.write(installer);", "")
        result = subprocess.run(['node','-e',js], cwd=ROOT, env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        assert result.returncode == 0, result.stderr
        unit = root / 'job.service'; unit.write_text(result.stdout)
        verify = subprocess.run([analyzer, 'verify', str(unit)], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        assert verify.returncode == 0, verify.stdout + verify.stderr


def test_pasted_steps_leave_the_interactive_session_untouched() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-paste-') as td:
        root = Path(td)
        bin_dir, log = fake_tools(root)
        plan = {'scope': 'user', 'task': 'service', 'path': str(root / 'bin' / 'job.sh'), 'unitName': 'job', 'desc': 'job',
                'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False, 'code': 'echo job\n'}
        trap_file = root / 'trap.txt'
        probe = (f'trap -p EXIT > "{trap_file}"\n'
                 'echo "VARS tmp=$tmp cron_tmp=$cron_tmp"\n'
                 'echo "FUNCS=$(declare -F | grep -c linuxmint_scripter)"\n')
        env = {**os.environ, 'HOME': str(root), 'PATH': f'{bin_dir}:{os.environ.get("PATH", "")}', 'CALL_LOG': str(log)}
        result = run_pasted(node_steps(plan), env=env, probe=probe)
        assert 'SESSION_STILL_ALIVE' in result.stdout, result.stderr
        assert (root / 'bin' / 'job.sh').exists() and (root / '.config' / 'systemd' / 'user' / 'job.service').exists(), result.stderr
        assert 'systemctl --user enable --now job.service' in log.read_text(), 'the pasted service step did not complete'
        assert 'USER_EXIT_TRAP' in trap_file.read_text(), 'a pasted step replaced the EXIT trap of the person\'s shell'
        assert 'VARS tmp=USER_TMP cron_tmp=USER_CRON' in result.stdout, 'a pasted step overwrote variables of the person\'s shell'
        assert 'FUNCS=0' in result.stdout, 'a pasted step left helper functions in the person\'s shell'
        assert result.stderr.count('USER_EXIT_TRAP') == 1, 'the person\'s own EXIT trap must still run, once, at exit'


def test_a_failing_cron_step_never_closes_the_pasted_session_and_leaves_no_temp_files() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-paste-cron-') as td:
        root = Path(td)
        tmpdir = root / 'tmp'; tmpdir.mkdir()
        bin_dir = root / 'bin'; bin_dir.mkdir()
        stub = bin_dir / 'crontab'
        stub.write_text('#!/bin/sh\necho "crontab: simulated hard failure" >&2\nexit 9\n')
        stub.chmod(0o755)
        plan = {'scope': 'user', 'task': 'cron', 'path': str(root / 'job.sh'), 'unitName': 'job', 'desc': 'job',
                'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False, 'code': 'echo job\n'}
        env = {**os.environ, 'HOME': str(root), 'TMPDIR': str(tmpdir), 'PATH': f'{bin_dir}:{os.environ.get("PATH", "")}'}
        result = run_pasted(node_steps(plan), env=env)
        assert 'simulated hard failure' in result.stderr, 'the real cause of the failure was not shown'
        assert 'SESSION_STILL_ALIVE' in result.stdout, 'a failing step closed the terminal where it was pasted'
        assert not list(tmpdir.iterdir()), f'temporary cron files left behind: {[p.name for p in tmpdir.iterdir()]}'
        assert not any(p.name.startswith('.linuxmint-scripter.') for p in root.iterdir()), 'temporary writer file left behind'


def test_a_failed_write_stops_its_own_step_before_reloading_or_enabling_anything() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-paste-fail-') as td:
        root = Path(td)
        bin_dir, log = fake_tools(root)
        failing_tee = bin_dir / 'tee'
        failing_tee.write_text('#!/bin/sh\ncat >/dev/null\nexit 77\n')
        failing_tee.chmod(0o755)
        for task in ('service', 'timer'):
            plan = {'scope': 'user', 'task': task, 'path': str(root / 'job.sh'), 'unitName': 'job', 'desc': 'job',
                    'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False, 'code': 'echo job\n'}
            env = {**os.environ, 'HOME': str(root), 'PATH': f'{bin_dir}:{os.environ.get("PATH", "")}', 'CALL_LOG': str(log)}
            result = run_pasted(node_steps(plan), env=env)
            assert 'SESSION_STILL_ALIVE' in result.stdout, f'{task}: {result.stderr}'
            assert log.read_text() == '', f'{task}: a failed write was followed by: {log.read_text()}'
            assert not any(p.name.startswith('.linuxmint-scripter.') for p in root.iterdir()), f'{task}: temporary file left behind'


def test_every_chain_of_atomic_and_cron_steps_leaves_no_temporary_file() -> None:
    # The steps of one installer run in a single shell; whichever step fails, nothing may stay behind.
    with tempfile.TemporaryDirectory(prefix='mint-chain-') as td:
        root = Path(td)
        tmpdir = root / 'tmp'; tmpdir.mkdir()
        bin_dir = root / 'bin'; bin_dir.mkdir()
        store = root / 'cron.store'; store.write_text('')
        stub = bin_dir / 'crontab'
        stub.write_text('#!/bin/sh\nif [ "$1" = "-l" ]; then cat "$CRON_STORE"; exit 0; fi\nif [ -n "$FAIL_CRONTAB_WRITE" ]; then exit 5; fi\ncat "$1" > "$CRON_STORE"\n')
        stub.chmod(0o755)
        plan = {'scope': 'user', 'task': 'cron', 'path': str(root / 'out' / 'job.sh'), 'unitName': 'job', 'desc': 'job',
                'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': False, 'code': 'echo job\n'}
        installer = node_installer(plan)
        for fail in ('', '1'):
            env = {**os.environ, 'HOME': str(root), 'TMPDIR': str(tmpdir), 'CRON_STORE': str(store), 'FAIL_CRONTAB_WRITE': fail,
                   'PATH': f'{bin_dir}:{os.environ.get("PATH", "")}'}
            result = run_bash(installer, env=env)
            assert (result.returncode != 0) == bool(fail), result.stderr
            assert not list(tmpdir.iterdir()), f'fail={fail!r}: temporary cron files left behind'
            assert not any(p.name.startswith('.linuxmint-scripter.') for p in (root / 'out').iterdir()), f'fail={fail!r}: writer temp left behind'


class Sandbox:
    """A throw-away HOME plus stub crontab/systemctl/loginctl/sudo, so nothing real is ever touched."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.home = root / 'home'; self.home.mkdir()
        self.tmp = root / 'tmp'; self.tmp.mkdir()
        self.store = root / 'cron.store'   # lives OUTSIDE home: its presence mirrors "the user has a crontab"
        self.log = root / 'calls.log'; self.log.write_text('')
        bin_dir = root / 'fakebin'; bin_dir.mkdir()
        self.bin = bin_dir
        stubs = {
            'crontab': ('#!/bin/sh\nif [ "$1" = "-l" ]; then\n  if [ -f "$CRON_STORE" ]; then cat "$CRON_STORE"; exit 0; fi\n  echo "no crontab for test" >&2; exit 1\nfi\n'
                        'if [ "$1" = "-r" ]; then rm -f "$CRON_STORE"; echo "crontab -r" >> "$CALL_LOG"; exit 0; fi\ncat "$1" > "$CRON_STORE"\n'),
            'systemctl': '#!/bin/sh\necho "systemctl $*" >> "$CALL_LOG"\n',
            'loginctl': '#!/bin/sh\necho "loginctl $*" >> "$CALL_LOG"\nif [ "$1" = "show-user" ]; then echo "${LINGER:-no}"; fi\n',
            'sudo': '#!/bin/sh\nexec "$@"\n',
        }
        for name, body in stubs.items():
            (bin_dir / name).write_text(body); (bin_dir / name).chmod(0o755)

    def env(self, **extra: str) -> dict[str, str]:
        # A rustup shim finds its toolchains under the real HOME: with the sandbox HOME alone rustc could not start.
        rust = {name: os.environ.get(name) or str(Path.home() / folder) for name, folder in (('RUSTUP_HOME', '.rustup'), ('CARGO_HOME', '.cargo'))}
        rust = {name: path for name, path in rust.items() if Path(path).exists()}
        return {**os.environ, **rust, 'HOME': str(self.home), 'TMPDIR': str(self.tmp), 'CRON_STORE': str(self.store),
                'CALL_LOG': str(self.log), 'PATH': f'{self.bin}:{os.environ.get("PATH", "")}', **extra}

    def run(self, script: str, *args: str, **extra: str) -> subprocess.CompletedProcess[str]:
        path = self.root / 'run.sh'; path.write_text(script)
        return subprocess.run(['bash', str(path), *args], stdin=subprocess.DEVNULL, text=True, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, env=self.env(**extra), timeout=30, check=False)

    def snapshot(self, base: Path | None = None) -> dict[str, str]:
        base = base or self.home
        out: dict[str, str] = {}
        for p in sorted(base.rglob('*')):
            rel = str(p.relative_to(base))
            if p.is_symlink():
                out[rel] = 'L:' + os.readlink(p)
            elif p.is_dir():
                out[rel] = 'D'
            else:
                out[rel] = 'F:' + hashlib.sha256(p.read_bytes()).hexdigest()[:16] + oct(stat.S_IMODE(p.stat().st_mode))
        if base == self.home:
            out['<crontab exists>'] = str(self.store.exists())
        return out


def uninstall_plan(task: str, *, restart: bool = False, system: bool = False, path: str = '$HOME/.local/bin/check', unit: str = 'check') -> dict:
    return {'scope': 'system' if system else 'user', 'task': task, 'path': path, 'unitName': unit, 'desc': 'Check job',
            'cronExpr': '15 2 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': restart, 'useSudo': system, 'code': 'echo check\n'}


ROUNDTRIP_CASES = [
    ('none', {}), ('cron', {}), ('service', {}), ('service', {'restart': True}), ('timer', {}),
    ('none', {'system': True}),
    ('none', {'path': '$HOME/My Scripts/it\'s "x" `y` $z.sh'}),
    ('service', {'path': '$HOME/My Scripts/it\'s "x" `y` $z.sh'}),
]


def test_uninstall_after_install_restores_the_exact_file_tree_and_is_idempotent() -> None:
    for task, opts in ROUNDTRIP_CASES:
        label = f'{task}/{opts}'
        with tempfile.TemporaryDirectory(prefix='mint-uninstall-') as td:
            box = Sandbox(Path(td))
            plan = uninstall_plan(task, **opts)
            before = box.snapshot()
            installed = box.run(node_installer(plan))
            assert installed.returncode == 0, f'{label}: install failed: {installed.stderr}'
            assert box.snapshot() != before, f'{label}: the install changed nothing, the round trip would be vacuous'
            box.log.write_text('')
            out = box.run(node_uninstaller(plan), '--yes')
            assert out.returncode == 0, f'{label}: {out.stdout}{out.stderr}'
            assert box.snapshot() == before, f'{label}: the tree after uninstall differs from the one before install'
            assert not list(box.tmp.iterdir()), f'{label}: temporary files left in TMPDIR'
            again = box.run(node_uninstaller(plan), '--yes')
            assert again.returncode == 0 and 'Nothing to remove' in again.stdout, f'{label}: second run: {again.stdout}{again.stderr}'
            assert box.snapshot() == before, f'{label}: the second run changed something'
            if task in ('service', 'timer'):
                calls = box.log.read_text().splitlines()
                disable = [i for i, c in enumerate(calls) if c.startswith('systemctl --user disable --now check.')]
                reload_ = [i for i, c in enumerate(calls) if c == 'systemctl --user daemon-reload']
                assert disable and reload_ and max(disable) < reload_[0], f'{label}: units must be stopped before the reload: {calls}'


def test_uninstaller_touches_only_what_the_installer_proved_to_be_its_own() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-own-') as td:
        box = Sandbox(Path(td))
        foreign = ['17 4 * * * /usr/bin/keep-job # existing', '0 5 * * 0 "/x/other.sh" # mintforge:check-weekly', '0 6 * * * /x/b.sh # mintforge:checkpoint']
        box.store.write_text('\n'.join(foreign) + '\n')
        plan = uninstall_plan('cron')
        assert box.run(node_installer(plan)).returncode == 0
        assert '# mintforge:check\n' in box.store.read_text() + '\n'
        out = box.run(node_uninstaller(plan), '--yes')
        assert out.returncode == 0, out.stderr
        assert box.store.read_text().splitlines() == foreign, 'the crontab lost or kept the wrong lines'
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-svc-') as td:
        box = Sandbox(Path(td))
        units = box.home / '.config' / 'systemd' / 'user'; units.mkdir(parents=True)
        mine_not = units / 'check.service'; mine_not.write_text('[Service]\nExecStart=/usr/bin/somebody-else\n')
        other = units / 'check-other.service'; other.write_text('[Service]\nExecStart=/usr/bin/another\n')
        script = box.home / '.local' / 'bin' / 'check'; script.parent.mkdir(parents=True); script.write_text('#!/bin/bash\n')
        out = box.run(node_uninstaller(uninstall_plan('service')), '--yes')
        assert out.returncode == 1 and 'left untouched' in out.stderr, f'a service that does not run our script must be reported: {out.stderr}'
        assert mine_not.exists() and other.exists(), 'a foreign unit was deleted'
        assert not script.exists(), 'the script itself should still be removed'
        assert 'systemctl --user disable' not in box.log.read_text(), 'a foreign unit must not even be disabled'
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-dir-') as td:
        box = Sandbox(Path(td))
        folder = box.home / '.local' / 'bin' / 'check'; folder.mkdir(parents=True); (folder / 'precious').write_text('x')
        out = box.run(node_uninstaller(uninstall_plan('none')), '--yes')
        assert out.returncode == 1 and (folder / 'precious').exists(), 'a folder at the script path must never be removed'
        assert 'not a script' in out.stderr, 'the folder at the script path must be reported, not just survive by luck'


def test_uninstaller_asks_before_acting_and_refuses_without_a_terminal() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-ask-') as td:
        box = Sandbox(Path(td))
        plan = uninstall_plan('none')
        assert box.run(node_installer(plan)).returncode == 0
        script = box.home / '.local' / 'bin' / 'check'
        no_tty = box.run(node_uninstaller(plan))
        assert no_tty.returncode == 1 and script.exists() and '--yes' in no_tty.stderr, 'without a terminal and without --yes nothing may be removed'
        path = box.root / 'un.sh'; path.write_text(node_uninstaller(plan))
        for answer, removed in (('n\n', False), ('\n', False), ('y\n', True)):
            master, slave = pty.openpty()
            proc = subprocess.Popen(['bash', str(path)], stdin=slave, stdout=slave, stderr=slave, env=box.env(), close_fds=True)
            os.close(slave); os.write(master, answer.encode())
            shown = b''
            while True:
                try:
                    chunk = os.read(master, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                shown += chunk
            proc.wait(timeout=20); os.close(master)
            assert b'script:' in shown, 'the inventory must be shown before asking'
            assert script.exists() != removed, f'answer {answer!r}: removed={not script.exists()}'
            assert (proc.returncode == 0) == removed, f'answer {answer!r}: exit code {proc.returncode}'


def test_uninstaller_options_leftovers_and_linger_are_handled_without_surprises() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-opts-') as td:
        box = Sandbox(Path(td))
        plan = uninstall_plan('cron')
        assert box.run(node_installer(plan)).returncode == 0
        script = box.home / '.local' / 'bin' / 'check'
        (script.parent / '.linuxmint-scripter.AbC123').write_text('half written')
        (script.parent / '.linuxmint-scripter.keep').write_text('not a mktemp name')
        out = box.run(node_uninstaller(plan), '--yes', '--keep-script', '--keep-dirs')
        assert out.returncode == 0, out.stderr
        assert script.exists() and not box.store.exists(), '--keep-script must keep the script and still unschedule it'
        assert not (script.parent / '.linuxmint-scripter.AbC123').exists(), 'the orphaned temporary file was not removed'
        assert (script.parent / '.linuxmint-scripter.keep').exists(), 'a file that is not a mktemp name must be left alone'
        out = box.run(node_uninstaller(uninstall_plan('none')), '--yes', '--keep-dirs')
        assert out.returncode == 0 and not script.exists() and script.parent.exists(), '--keep-dirs must keep the folders'
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-linger-') as td:
        box = Sandbox(Path(td))
        plan = uninstall_plan('service')
        assert box.run(node_installer(plan)).returncode == 0
        out = box.run(node_uninstaller(plan), '--yes', LINGER='yes')
        assert out.returncode == 0 and 'loginctl disable-linger' in out.stdout, 'an enabled linger must be pointed out with the command'
        assert 'disable-linger' not in box.log.read_text(), 'linger must never be reverted automatically'
        assert box.run(node_uninstaller(plan), '--yes', LINGER='yes').stdout.count('disable-linger') == 0, 'nothing removed, nothing to point out'
    with tempfile.TemporaryDirectory(prefix='mint-uninstall-bad-') as td:
        bad = Sandbox(Path(td)).run(node_uninstaller(uninstall_plan('none')), '--bogus')
        assert bad.returncode == 2 and 'Usage' in bad.stderr, 'an unknown option must stop with the usage'


def test_system_scope_uninstall_runs_for_real_with_its_system_folders_redirected() -> None:
    # /etc cannot be touched by a test: the generated text runs with its two system folders pointed at a scratch folder.
    for task in ('cron', 'service', 'timer'):
        with tempfile.TemporaryDirectory(prefix='mint-uninstall-sys-') as td:
            box = Sandbox(Path(td))
            etc = box.root / 'etc'
            (etc / 'cron.d').mkdir(parents=True); (etc / 'systemd' / 'system').mkdir(parents=True)
            redirect = lambda text: text.replace('/etc/cron.d', str(etc / 'cron.d')).replace('/etc/systemd/system', str(etc / 'systemd' / 'system'))
            plan = uninstall_plan(task, system=True, path='$HOME/sys/check')
            foreign = etc / 'cron.d' / 'check-other'; foreign.write_text('0 1 * * * root /bin/true\n')
            homonym = etc / 'cron.d' / 'check'  # same name as ours, someone else's content
            home_before, etc_before = box.snapshot(), box.snapshot(etc)
            assert box.run(redirect(node_installer(plan))).returncode == 0
            assert box.snapshot(etc) != etc_before, f'{task}: the install wrote nothing under the redirected /etc'
            box.log.write_text('')
            out = box.run(redirect(node_uninstaller(plan)), '--yes')
            assert out.returncode == 0, f'{task}: {out.stdout}{out.stderr}'
            assert box.snapshot() == home_before and box.snapshot(etc) == etc_before, f'{task}: the trees differ after uninstall'
            if task != 'cron':
                calls = box.log.read_text()
                assert 'systemctl disable --now check.service' in calls and 'systemctl daemon-reload' in calls, f'{task}: {calls}'
            if task == 'cron':
                homonym.write_text('# edited by the administrator\n* * * * * root /usr/bin/other\n')
                out = box.run(redirect(node_uninstaller(plan)), '--yes')
                assert out.returncode == 1 and 'left untouched' in out.stderr and homonym.exists(), 'a cron.d file that is not ours must stay'
            assert foreign.exists(), f'{task}: a neighbouring cron.d file was removed'


def test_every_uninstaller_mode_is_valid_bash_and_shellcheck_clean() -> None:
    binary = shellcheck_binary()
    findings = []
    for label, plan in deployment_variants():
        script = node_uninstaller(plan)
        assert_bash_syntax(script)
        if binary:
            result = subprocess.run([binary, '-s', 'bash', '-'], input=script, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
            if result.returncode:
                findings.append(f'{label}:\n{result.stdout}{result.stderr}')
    assert not findings, 'ShellCheck findings in uninstallers:\n' + '\n'.join(findings)


def test_uninstallers_are_english_in_english_mode_and_spanish_in_spanish_mode() -> None:
    variants = deployment_variants()
    leaks = [f'{label}: {line.strip()[:100]}' for label, plan in variants for line in real_uninstaller_lines(plan, 'en') if looks_spanish(line)]
    assert not leaks, 'Spanish text inside an English-mode uninstaller:\n  ' + '\n  '.join(leaks[:10])
    assert [l for l in real_uninstaller_lines(variants[2][1], 'es') if looks_spanish(l)], 'no Spanish found in a Spanish-mode uninstaller: the check would be vacuous'


# ---------------------------------------------------------------------------------------------------------------------
# Reinstalling is updating (syntax check, backup of the previous version, mode kept, no leftovers)
# ---------------------------------------------------------------------------------------------------------------------

BACKUP_SUFFIX = '.linuxmint-scripter.bak'
BASH_V1, BASH_V2, BASH_V3 = 'echo version-one\n', 'echo version-two\n', 'echo version-three\n'


def script_plan(path: str, code: str, *, system: bool = False, task: str = 'none', lang: str = 'bash') -> dict:
    return {'scope': 'system' if system else 'user', 'task': task, 'path': path, 'unitName': 'job', 'desc': 'job',
            'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'restart': False, 'useSudo': system, 'code': code, 'lang': lang}


def with_shebang(code: str) -> str:
    return '#!/bin/bash\n' + code


def temp_leftovers(folder: Path) -> list[str]:
    return sorted(p.name for p in folder.iterdir() if p.name.startswith('.linuxmint-scripter.'))


def test_installing_never_runs_the_script_it_installs() -> None:
    # The code of a generated script is untrusted until the person has read it: deploying must only put it in place.
    for task in ('none', 'cron', 'service', 'timer'):
        with tempfile.TemporaryDirectory(prefix='mint-never-run-') as td:
            box = Sandbox(Path(td))
            flag = box.home / 'RAN.flag'
            plan = script_plan('$HOME/bin/job.sh', 'echo ran > "$HOME/RAN.flag"\n', task=task)
            for lang_run in (node_installer(plan),):
                run = box.run(lang_run)
                assert run.returncode == 0, f'{task}: {run.stderr}'
                assert not flag.exists(), f'{task}: the installer EXECUTED the script it installed'
            if task == 'none':
                assert 'Not run automatically. To run it: "$HOME/bin/job.sh"' in run.stdout, run.stdout
                assert (box.home / 'bin' / 'job.sh').exists()


def test_reinstall_is_an_update_that_keeps_the_previous_version_and_the_mode() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-update-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'bin' / 'job.sh'
        backup = Path(str(script) + BACKUP_SUFFIX)
        first = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1)))
        assert first.returncode == 0, first.stderr
        assert script.read_text() == with_shebang(BASH_V1) and stat.S_IMODE(script.stat().st_mode) == 0o755
        assert not backup.exists(), 'a first install has nothing to back up'
        script.chmod(0o700)                                    # the person tightened the mode on purpose
        second = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2)))
        assert second.returncode == 0, second.stderr
        assert script.read_text() == with_shebang(BASH_V2)
        assert stat.S_IMODE(script.stat().st_mode) == 0o700, 'the mode of the replaced file must be kept, not reset to 755'
        assert backup.read_text() == with_shebang(BASH_V1), 'the previous version must be kept next to the script'
        assert stat.S_IMODE(backup.stat().st_mode) == 0o700, 'the backup keeps the mode it had'
        assert 'Previous version saved as: ' + str(backup) in second.stdout, second.stdout
        assert not temp_leftovers(script.parent), temp_leftovers(script.parent)
        third = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V3)))
        assert third.returncode == 0 and backup.read_text() == with_shebang(BASH_V2), 'the backup is the version just replaced (rolling, one copy)'
        assert sorted(p.name for p in script.parent.iterdir()) == ['job.sh', 'job.sh' + BACKUP_SUFFIX]
        # the owner always keeps execute, even when the old file had lost it
        for old_mode, expected in ((0o600, 0o700), (0o644, 0o744), (0o4755, 0o755)):
            script.chmod(old_mode)
            run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1 + f'# {oct(old_mode)}\n')))
            assert run.returncode == 0, run.stderr
            assert stat.S_IMODE(script.stat().st_mode) == expected, f'{oct(old_mode)} -> {oct(stat.S_IMODE(script.stat().st_mode))}'


def test_reinstalling_identical_content_changes_nothing() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-same-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'bin' / 'job.sh'
        installer = node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))
        assert box.run(installer).returncode == 0
        before, inode = box.snapshot(), script.stat().st_ino
        again = box.run(installer)
        assert again.returncode == 0 and 'Already up to date: ' + str(script) in again.stdout, again.stdout + again.stderr
        assert box.snapshot() == before and script.stat().st_ino == inode, 'an identical reinstall must not rewrite the file or create a backup'
        script.chmod(0o644)                                    # same content but no longer executable: that IS worth fixing
        fixed = box.run(installer)
        assert fixed.returncode == 0 and stat.S_IMODE(script.stat().st_mode) == 0o744, fixed.stderr


def test_a_script_with_a_syntax_error_is_never_installed_and_nothing_is_left_behind() -> None:
    cases = [('bash', 'echo "unterminated\n', 'echo fine\n'),
             ('sh', '#!/bin/sh\nif then\n', '#!/bin/sh\necho fine\n'),
             ('python', '#!/usr/bin/env python3\nprint("x"\n', '#!/usr/bin/env python3\nprint("fine")\n')]
    for kind, broken, fine in cases:
        with tempfile.TemporaryDirectory(prefix='mint-syntax-') as td:
            box = Sandbox(Path(td))
            script = box.home / 'bin' / 'job.py'
            backup = Path(str(script) + BACKUP_SUFFIX)
            # fresh install: refused, nothing created (not even the folder's leftovers)
            refused = box.run(node_installer(script_plan('$HOME/bin/job.py', broken)))
            assert refused.returncode != 0, f'{kind}: a broken script was installed'
            assert 'syntax error' in refused.stderr and not script.exists(), f'{kind}: {refused.stderr}'
            assert not temp_leftovers(script.parent), f'{kind}: {temp_leftovers(script.parent)}'
            # update: the working version stays, with no backup churn
            assert box.run(node_installer(script_plan('$HOME/bin/job.py', fine))).returncode == 0
            good = script.read_text()
            refused = box.run(node_installer(script_plan('$HOME/bin/job.py', broken)))
            assert refused.returncode != 0 and script.read_text() == good, f'{kind}: the working version was damaged'
            assert not backup.exists() and not temp_leftovers(script.parent), f'{kind}: leftovers after a refused update'
            if kind == 'python':
                assert not (script.parent / '__pycache__').exists(), 'the syntax check must not write bytecode next to the script'


def test_without_python3_a_python_script_still_installs_with_a_clear_notice() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-nopy-') as td:
        box = Sandbox(Path(td))
        lean = Path(td) / 'lean'; lean.mkdir()
        for tool in ('bash', 'mktemp', 'tee', 'chmod', 'truncate', 'sync', 'mv', 'mkdir', 'cmp', 'stat', 'ln', 'cp', 'rm', 'dirname', 'cat'):
            real = shutil.which(tool)
            assert real, f'{tool} not found on this machine'
            (lean / tool).symlink_to(real)
        run = box.run(node_installer(script_plan('$HOME/bin/job.py', '#!/usr/bin/env python3\nprint("x"\n')), PATH=str(lean))
        assert run.returncode == 0, run.stderr
        assert 'python3 was not found, so the syntax check was skipped.' in run.stderr
        assert (box.home / 'bin' / 'job.py').exists()


RUST_OK = 'fn main() {\n    println!("hello from rust");\n}\n'
# A program that would leave a marker if it were ever run: installing must only compile, or only type-check, never run it.
RUST_MARKER = ('fn main() {\n    let home = std::env::var("HOME").unwrap();\n'
               '    std::fs::write(format!("{home}/ran"), "x").unwrap();\n}\n')
RUST_BROKEN = 'fn main() {\n    let x: i32 = "text";\n}\n'


def rust_plan(path: str, code: str, *, source: bool) -> dict:
    """source: the script goes to Scriptya's folder as .rs; otherwise it is compiled and only the program is installed."""
    return {**script_plan(path, code, lang='rust'), 'kind': 'rust', 'scriptyaSource': source, 'compiles': not source}


def rust_tools_available() -> bool:
    found = bool(shutil.which('rustc') and shutil.which('cc'))
    assert found or not os.environ.get('REQUIRE_INTERPRETERS'), 'REQUIRE_INTERPRETERS is set but rustc or cc is not installed'
    if not found:
        print('SKIP atomic_shell: rustc or cc not installed')
    return found


def test_rust_source_in_scriptyas_folder_is_checked_with_rustc_and_installed_as_source() -> None:
    if not rust_tools_available():
        return
    with tempfile.TemporaryDirectory(prefix='mint-rust-src-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'Scripts' / 'tool.rs'
        backup = Path(str(script) + BACKUP_SUFFIX)
        run = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_MARKER, source=True)))
        assert run.returncode == 0, run.stderr
        assert script.read_text() == RUST_MARKER and stat.S_IMODE(script.stat().st_mode) == 0o755
        assert sorted(p.name for p in script.parent.iterdir()) == ['tool.rs'], 'only the source belongs in the folder'
        assert not (box.home / 'ran').exists(), 'the compile check ran the script'
        assert not list(box.tmp.iterdir()), f'the private build folder was left behind: {list(box.tmp.iterdir())}'
        again = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_MARKER, source=True)))
        assert again.returncode == 0 and 'Already up to date' in again.stdout and not backup.exists(), again.stdout + again.stderr
        update = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_OK, source=True)))
        assert update.returncode == 0, update.stderr
        assert script.read_text() == RUST_OK and backup.read_text() == RUST_MARKER, 'an update keeps the previous source'
        assert not temp_leftovers(script.parent) and not list(box.tmp.iterdir())


def test_rust_source_that_does_not_compile_is_never_installed_and_nothing_is_left_behind() -> None:
    if not rust_tools_available():
        return
    with tempfile.TemporaryDirectory(prefix='mint-rust-bad-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'Scripts' / 'tool.rs'
        refused = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_BROKEN, source=True)))
        assert refused.returncode != 0 and not script.exists(), refused.stderr
        assert 'does not compile' in refused.stderr and 'mismatched types' in refused.stderr, refused.stderr
        assert not temp_leftovers(script.parent) and not list(box.tmp.iterdir())
        assert box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_OK, source=True))).returncode == 0
        refused = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_BROKEN, source=True)))
        assert refused.returncode != 0 and script.read_text() == RUST_OK, 'the working version was damaged'
        assert not Path(str(script) + BACKUP_SUFFIX).exists() and not temp_leftovers(script.parent) and not list(box.tmp.iterdir())


def test_without_rustc_a_rust_source_still_installs_with_a_clear_notice() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-rust-norustc-') as td:
        box = Sandbox(Path(td))
        lean = Path(td) / 'lean'; lean.mkdir()
        for tool in ('bash', 'mktemp', 'tee', 'chmod', 'truncate', 'sync', 'mv', 'mkdir', 'cmp', 'stat', 'ln', 'cp', 'rm', 'dirname', 'cat'):
            real = shutil.which(tool)
            assert real, f'{tool} not found on this machine'
            (lean / tool).symlink_to(real)
        run = box.run(node_installer(rust_plan('$HOME/Scripts/tool.rs', RUST_OK, source=True)), PATH=str(lean))
        assert run.returncode == 0, run.stderr
        assert 'rustc was not found, so the compile check was skipped' in run.stderr and 'Scriptya needs it' in run.stderr
        assert (box.home / 'Scripts' / 'tool.rs').read_text() == RUST_OK


def test_rust_outside_scriptyas_folder_is_compiled_and_only_the_program_is_installed() -> None:
    if not rust_tools_available():
        return
    with tempfile.TemporaryDirectory(prefix='mint-rust-bin-') as td:
        box = Sandbox(Path(td))
        program = box.home / 'bin' / 'tool'
        run = box.run(node_installer(rust_plan('$HOME/bin/tool', RUST_OK, source=False)))
        assert run.returncode == 0, run.stderr
        assert sorted(p.name for p in program.parent.iterdir()) == ['tool'], 'the .rs source must not be installed next to the program'
        assert stat.S_IMODE(program.stat().st_mode) == 0o755
        ran = subprocess.run([str(program)], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
        assert ran.stdout == 'hello from rust\n', ran.stdout
        assert not list(box.tmp.iterdir()), 'the private build folder was left behind'
        refused = box.run(node_installer(rust_plan('$HOME/bin/tool', RUST_BROKEN, source=False)))
        assert refused.returncode != 0 and 'does not compile' in refused.stderr, refused.stderr
        assert subprocess.run([str(program)], text=True, stdout=subprocess.PIPE, check=False).stdout == 'hello from rust\n'


LUA_OK = '#!/usr/bin/env lua\nprint("fine")\n'
# Leaves a marker if it is ever run: installing must only parse it
LUA_MARKER = '#!/usr/bin/env lua\nlocal f = assert(io.open(os.getenv("HOME") .. "/ran", "w"))\nf:write("x")\nf:close()\n'
# What luac -p refuses: a bracket that never closes, a break outside a loop (a fault of meaning, not of spelling) and text that opens like
# precompiled code, which luac would load if the bytes were a whole chunk (a shell here-document cannot carry the NUL bytes of one)
LUA_BROKEN = {'a bracket that never closes': '#!/usr/bin/env lua\nprint("x"\n',
              'a break outside a loop': '#!/usr/bin/env lua\nbreak\n',
              'text that opens like precompiled code': '#!/usr/bin/env lua\n\x1bLuaT\nprint(1)\n'}


def lua_plan(path: str, code: str, *, system: bool = False) -> dict:
    return script_plan(path, code, system=system, lang='lua')


def luac_available() -> bool:
    found = bool(shutil.which('luac'))
    assert found or not os.environ.get('REQUIRE_EXTRA_INTERPRETERS'), 'REQUIRE_EXTRA_INTERPRETERS is set but luac is not installed'
    if not found:
        print('SKIP atomic_shell: luac not installed')
    return found


def test_a_lua_script_with_an_error_is_never_installed_and_the_existing_file_is_untouched() -> None:
    if not luac_available():
        return
    for system in (False, True):
        for what, broken in LUA_BROKEN.items():
            label = f'{"system" if system else "user"} scope, {what}'
            with tempfile.TemporaryDirectory(prefix='mint-lua-bad-') as td:
                box = Sandbox(Path(td))
                script = box.home / 'bin' / 'job.lua'
                refused = box.run(node_installer(lua_plan('$HOME/bin/job.lua', broken, system=system)))
                assert refused.returncode != 0 and not script.exists(), f'{label}: {refused.stderr}'
                assert 'luac:' in refused.stderr and 'syntax error: nothing was installed' in refused.stderr, f'{label}: {refused.stderr}'
                assert not temp_leftovers(script.parent), f'{label}: {temp_leftovers(script.parent)}'
                assert box.run(node_installer(lua_plan('$HOME/bin/job.lua', LUA_OK, system=system))).returncode == 0
                refused = box.run(node_installer(lua_plan('$HOME/bin/job.lua', broken, system=system)))
                assert refused.returncode != 0 and script.read_text() == LUA_OK, f'{label}: the working version was damaged'
                assert not Path(str(script) + BACKUP_SUFFIX).exists() and not temp_leftovers(script.parent), f'{label}: leftovers after a refused update'


def test_a_lua_script_is_checked_but_never_run_and_keeps_its_mode_and_previous_version() -> None:
    if not luac_available():
        return
    with tempfile.TemporaryDirectory(prefix='mint-lua-ok-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'bin' / 'job.lua'
        backup = Path(str(script) + BACKUP_SUFFIX)
        run = box.run(node_installer(lua_plan('$HOME/bin/job.lua', LUA_MARKER)))
        assert run.returncode == 0, run.stderr
        assert script.read_text() == LUA_MARKER and stat.S_IMODE(script.stat().st_mode) == 0o755
        assert not (box.home / 'ran').exists(), 'the syntax check ran the script'
        assert not (Path.cwd() / 'luac.out').exists(), 'luac -p must not write a compiled file'
        again = box.run(node_installer(lua_plan('$HOME/bin/job.lua', LUA_MARKER)))
        assert again.returncode == 0 and 'Already up to date' in again.stdout and not backup.exists(), again.stdout + again.stderr
        update = box.run(node_installer(lua_plan('$HOME/bin/job.lua', LUA_OK)))
        assert update.returncode == 0, update.stderr
        assert script.read_text() == LUA_OK and backup.read_text() == LUA_MARKER, 'an update keeps the previous version'
        assert not temp_leftovers(script.parent)
        # Scriptya's header is written with "--" in Lua: it is a comment there, while a "#" line after the first one is a syntax error
        header = '#!/usr/bin/env lua\n-- MENU: job\n-- DESCRIPTION: prints one line\n-- TERMINAL: true\nprint("fine")\n'
        assert box.run(node_installer(lua_plan('$HOME/bin/job.lua', header))).returncode == 0 and script.read_text() == header
        refused = box.run(node_installer(lua_plan('$HOME/bin/job.lua', header.replace('-- ', '# '))))
        assert refused.returncode != 0 and script.read_text() == header, refused.stderr


def test_without_luac_a_lua_script_still_installs_with_a_clear_notice() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-lua-noluac-') as td:
        box = Sandbox(Path(td))
        lean = Path(td) / 'lean'; lean.mkdir()
        for tool in ('bash', 'mktemp', 'tee', 'chmod', 'truncate', 'sync', 'mv', 'mkdir', 'cmp', 'stat', 'ln', 'cp', 'rm', 'dirname', 'cat'):
            real = shutil.which(tool)
            assert real, f'{tool} not found on this machine'
            (lean / tool).symlink_to(real)
        run = box.run(node_installer(lua_plan('$HOME/bin/job.lua', LUA_OK)), PATH=str(lean))
        assert run.returncode == 0, run.stderr
        assert 'luac was not found, so the syntax check was skipped.' in run.stderr and 'sudo apt install lua5.4' in run.stderr, run.stderr
        assert (box.home / 'bin' / 'job.lua').read_text() == LUA_OK


# C and C++ are built like Rust: in Scriptya's folder the source is installed after a check that only parses it, anywhere else the program is
# built and only it is installed. Every "marker" source would leave a file behind if it were ever run, and every "unlinked" one parses but does not link.
C_FAMILY = {
    'c': {
        'tool': 'gcc', 'ext': 'c', 'hello': 'hello from c\n',
        'ok': '#include <stdio.h>\nint main(void){\n    puts("hello from c");\n    return 0;\n}\n',
        'marker': ('#include <stdio.h>\n#include <stdlib.h>\nint main(void){\n    char path[4096];\n    snprintf(path, sizeof path, "%s/ran", getenv("HOME"));\n'
                   '    FILE *f = fopen(path, "w");\n    if(f){ fputs("x", f); fclose(f); }\n    return 0;\n}\n'),
        'broken': '#include <stdio.h>\nint main(void){\n    int x = ;\n    return 0;\n}\n',
        'diagnostic': 'expected expression before',
        'unlinked': 'void missing_function(void);\nint main(void){\n    missing_function();\n    return 0;\n}\n',
    },
    'cpp': {
        'tool': 'g++', 'ext': 'cpp', 'hello': 'hello from cpp\n',
        'ok': '#include <iostream>\nint main(){\n    std::cout << "hello from cpp\\n";\n}\n',
        'marker': ('#include <cstdlib>\n#include <fstream>\n#include <string>\nint main(){\n    std::ofstream(std::string(std::getenv("HOME")) + "/ran") << "x";\n}\n'),
        'broken': '#include <iostream>\nint main(){\n    std::cout << missing_name;\n}\n',
        'diagnostic': 'was not declared in this scope',
        'unlinked': 'void missing_function();\nint main(){\n    missing_function();\n}\n',
    },
}
# The square root of a value that is not a constant needs the math library of C (-lm); a constant is folded by the compiler and would not
C_MATH = '#include <math.h>\n#include <stdio.h>\nint main(int argc, char **argv){\n    (void)argv;\n    printf("%.0f\\n", sqrt((double)argc + 15.0));\n    return 0;\n}\n'


def cc_plan(lang: str, path: str, code: str, *, source: bool) -> dict:
    """source: the script goes to Scriptya's folder as source; otherwise it is built and only the program is installed."""
    return {**script_plan(path, code, lang=lang), 'kind': lang, 'scriptyaSource': source, 'compiles': not source}


def cc_tool_available(lang: str) -> bool:
    tool = C_FAMILY[lang]['tool']
    found = bool(shutil.which(tool))
    assert found or not os.environ.get('REQUIRE_EXTRA_INTERPRETERS'), f'REQUIRE_EXTRA_INTERPRETERS is set but {tool} is not installed'
    if not found:
        print(f'SKIP atomic_shell: {tool} not installed')
    return found


def test_c_and_cpp_source_in_scriptyas_folder_is_checked_without_running_it_and_installed_as_source() -> None:
    for lang, spec in C_FAMILY.items():
        if not cc_tool_available(lang):
            continue
        with tempfile.TemporaryDirectory(prefix=f'mint-{lang}-src-') as td:
            box = Sandbox(Path(td))
            name = 'tool.' + spec['ext']
            path = '$HOME/Scripts/' + name
            script = box.home / 'Scripts' / name
            backup = Path(str(script) + BACKUP_SUFFIX)
            run = box.run(node_installer(cc_plan(lang, path, spec['marker'], source=True)))
            assert run.returncode == 0, f'{lang}: {run.stderr}'
            assert script.read_text() == spec['marker'] and stat.S_IMODE(script.stat().st_mode) == 0o755, lang
            assert sorted(p.name for p in script.parent.iterdir()) == [name], f'{lang}: only the source belongs in the folder'
            assert not (box.home / 'ran').exists(), f'{lang}: the check ran the program'
            assert not list(box.tmp.iterdir()), f'{lang}: the private build folder was left behind: {list(box.tmp.iterdir())}'
            again = box.run(node_installer(cc_plan(lang, path, spec['marker'], source=True)))
            assert again.returncode == 0 and 'Already up to date' in again.stdout and not backup.exists(), f'{lang}: {again.stdout}{again.stderr}'
            update = box.run(node_installer(cc_plan(lang, path, spec['ok'], source=True)))
            assert update.returncode == 0, f'{lang}: {update.stderr}'
            assert script.read_text() == spec['ok'] and backup.read_text() == spec['marker'], f'{lang}: an update keeps the previous source'
            assert not temp_leftovers(script.parent) and not list(box.tmp.iterdir()), lang
            # Scriptya's header is written with "//", a comment in C and C++ (a "#" line would be a preprocessor directive)
            header = '// MENU: tool\n// DESCRIPTION: prints one line\n// TERMINAL: true\n' + spec['ok']
            assert box.run(node_installer(cc_plan(lang, path, header, source=True))).returncode == 0 and script.read_text() == header, lang
            refused = box.run(node_installer(cc_plan(lang, path, header.replace('// ', '# '), source=True)))
            assert refused.returncode != 0 and script.read_text() == header, f'{lang}: {refused.stderr}'


def test_c_and_cpp_source_that_does_not_compile_is_never_installed_and_nothing_is_left_behind() -> None:
    for lang, spec in C_FAMILY.items():
        if not cc_tool_available(lang):
            continue
        with tempfile.TemporaryDirectory(prefix=f'mint-{lang}-bad-') as td:
            box = Sandbox(Path(td))
            name = 'tool.' + spec['ext']
            path = '$HOME/Scripts/' + name
            script = box.home / 'Scripts' / name
            refused = box.run(node_installer(cc_plan(lang, path, spec['broken'], source=True)))
            assert refused.returncode != 0 and not script.exists(), f'{lang}: {refused.stderr}'
            assert 'does not compile' in refused.stderr and spec['diagnostic'] in refused.stderr, f'{lang}: {refused.stderr}'
            assert not temp_leftovers(script.parent) and not list(box.tmp.iterdir()), lang
            assert box.run(node_installer(cc_plan(lang, path, spec['ok'], source=True))).returncode == 0
            refused = box.run(node_installer(cc_plan(lang, path, spec['broken'], source=True)))
            assert refused.returncode != 0 and script.read_text() == spec['ok'], f'{lang}: the working version was damaged'
            assert not Path(str(script) + BACKUP_SUFFIX).exists() and not temp_leftovers(script.parent) and not list(box.tmp.iterdir()), lang


def test_without_gcc_or_gpp_a_c_or_cpp_source_still_installs_with_a_clear_notice() -> None:
    for lang, spec in C_FAMILY.items():
        with tempfile.TemporaryDirectory(prefix=f'mint-{lang}-nogcc-') as td:
            box = Sandbox(Path(td))
            lean = Path(td) / 'lean'; lean.mkdir()
            for tool in ('bash', 'mktemp', 'tee', 'chmod', 'truncate', 'sync', 'mv', 'mkdir', 'cmp', 'stat', 'ln', 'cp', 'rm', 'dirname', 'cat'):
                real = shutil.which(tool)
                assert real, f'{tool} not found on this machine'
                (lean / tool).symlink_to(real)
            name = 'tool.' + spec['ext']
            run = box.run(node_installer(cc_plan(lang, '$HOME/Scripts/' + name, spec['ok'], source=True)), PATH=str(lean))
            assert run.returncode == 0, f'{lang}: {run.stderr}'
            assert spec['tool'] + ' was not found, so the compile check was skipped' in run.stderr and 'sudo apt install ' + spec['tool'] in run.stderr, f'{lang}: {run.stderr}'
            assert (box.home / 'Scripts' / name).read_text() == spec['ok'], lang
            # built for a program, the same tool is required before anything is written
            refused = box.run(node_installer(cc_plan(lang, '$HOME/bin/tool', spec['ok'], source=False)), PATH=str(lean))
            assert refused.returncode != 0 and spec['tool'] + ' was not found' in refused.stderr and 'nothing was installed' in refused.stderr, f'{lang}: {refused.stderr}'
            assert not (box.home / 'bin' / 'tool').exists(), lang


def test_c_and_cpp_outside_scriptyas_folder_are_built_and_only_the_program_is_installed() -> None:
    for lang, spec in C_FAMILY.items():
        if not cc_tool_available(lang):
            continue
        with tempfile.TemporaryDirectory(prefix=f'mint-{lang}-bin-') as td:
            box = Sandbox(Path(td))
            program = box.home / 'bin' / 'tool'
            run = box.run(node_installer(cc_plan(lang, '$HOME/bin/tool', spec['ok'], source=False)))
            assert run.returncode == 0, f'{lang}: {run.stderr}'
            assert sorted(p.name for p in program.parent.iterdir()) == ['tool'], f'{lang}: the source must not be installed next to the program'
            assert stat.S_IMODE(program.stat().st_mode) == 0o755, lang
            ran = subprocess.run([str(program)], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
            assert ran.stdout == spec['hello'], f'{lang}: {ran.stdout}'
            assert not list(box.tmp.iterdir()), f'{lang}: the private build folder was left behind'
            # the check of a source only parses it: a program that parses but does not link fails in the build, which names what is missing
            for what, code in (('does not link', spec['unlinked']), ('does not parse', spec['broken'])):
                refused = box.run(node_installer(cc_plan(lang, '$HOME/bin/tool', code, source=False)))
                assert refused.returncode != 0 and 'does not compile' in refused.stderr, f'{lang} {what}: {refused.stderr}'
                assert ('missing_function' in refused.stderr) == (what == 'does not link'), f'{lang} {what}: {refused.stderr}'
                assert subprocess.run([str(program)], text=True, stdout=subprocess.PIPE, check=False).stdout == spec['hello'], f'{lang} {what}: the installed program changed'
                assert not list(box.tmp.iterdir()) and sorted(p.name for p in program.parent.iterdir()) == ['tool'], f'{lang} {what}'
    if cc_tool_available('c'):
        with tempfile.TemporaryDirectory(prefix='mint-c-math-') as td:
            box = Sandbox(Path(td))
            run = box.run(node_installer(cc_plan('c', '$HOME/bin/root', C_MATH, source=False)))
            assert run.returncode == 0, f'C programs are linked with the math library: {run.stderr}'
            assert subprocess.run([str(box.home / 'bin' / 'root')], text=True, stdout=subprocess.PIPE, check=False).stdout == '4\n'


JAVA_OK = 'public class Job {\n  public static void main(String[] args) throws Exception {\n    java.nio.file.Files.writeString(java.nio.file.Path.of(System.getProperty("user.home"), "ran"), "x");\n  }\n}\n'
JAVA_BROKEN = {
    'missing brace': JAVA_OK[:-2],
    'missing return under a public class name': 'public class Job {\n  static int f(){ }\n  public static void main(String[] args){ }\n}\n',
    'two public classes': JAVA_OK + 'public class Other { }\n',
}


def java_plan(path: str, code: str, *, system: bool = False) -> dict:
    return script_plan(path, code, system=system, lang='java')


def javac_available() -> bool:
    found = bool(shutil.which('javac'))
    assert found or not os.environ.get('REQUIRE_EXTRA_INTERPRETERS'), 'REQUIRE_EXTRA_INTERPRETERS is set but javac is not installed'
    if not found:
        print('SKIP atomic_shell: javac not installed')
    return found


def test_a_java_source_is_compiled_as_a_check_never_run_and_installed_as_java() -> None:
    if not javac_available():
        return
    for system in (False, True):
        with tempfile.TemporaryDirectory(prefix='mint-java-') as td:
            box = Sandbox(Path(td))
            script = box.home / 'bin' / 'job.java'
            run = box.run(node_installer(java_plan('$HOME/bin/job.java', JAVA_OK, system=system)))
            assert run.returncode == 0, run.stderr
            assert script.read_text() == JAVA_OK, 'the source is installed with its extension'
            assert not (box.home / 'ran').exists(), 'the compile check ran the program'
            assert not list(box.tmp.iterdir()) and not temp_leftovers(script.parent), 'leftovers of the check'
            for what, broken in JAVA_BROKEN.items():
                refused = box.run(node_installer(java_plan('$HOME/bin/job.java', broken, system=system)))
                assert refused.returncode != 0 and 'does not compile' in refused.stderr, f'{what}: {refused.stderr}'
                assert str(box.tmp) not in refused.stderr, f'{what}: the private path is shown: {refused.stderr}'
                assert script.read_text() == JAVA_OK and not list(box.tmp.iterdir()) and not temp_leftovers(script.parent), what


def test_without_javac_a_java_source_still_installs_with_a_clear_notice() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-java-nojdk-') as td:
        box = Sandbox(Path(td))
        lean = Path(td) / 'lean'; lean.mkdir()
        for tool in ('bash', 'mktemp', 'tee', 'chmod', 'truncate', 'sync', 'mv', 'mkdir', 'cmp', 'stat', 'ln', 'cp', 'rm', 'dirname', 'cat'):
            real = shutil.which(tool)
            assert real, f'{tool} not found on this machine'
            (lean / tool).symlink_to(real)
        run = box.run(node_installer(java_plan('$HOME/bin/job.java', JAVA_OK)), PATH=str(lean))
        assert run.returncode == 0, run.stderr
        assert 'javac was not found, so the compile check was skipped.' in run.stderr and 'default-jdk-headless' in run.stderr, run.stderr
        assert (box.home / 'bin' / 'job.java').read_text() == JAVA_OK


# The program the scheduled tasks start. It writes where JOB_OUT says: a JVM takes user.home from the account and not from $HOME,
# so a program that wrote there would write in the real home of whoever runs the tests.
JAVA_TASK = ('public class Job {\n  public static void main(String[] args) throws Exception {\n'
             '    java.nio.file.Files.writeString(java.nio.file.Path.of(System.getenv("JOB_OUT")), "ran");\n  }\n}\n')
SCHEDULER_PATH = {'cron': '/usr/bin:/bin', 'systemd': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'}


def java_run_prefix() -> str:
    """What the Java row of LANGUAGE_PROFILES puts before the path in every task, read from the page so a change there shows here."""
    html = (ROOT / 'script' / 'LinuxMint-Scripter.html').read_text(encoding='utf-8')
    row = re.search(r"\{id:'java',(.*?)\n\s*pkg:", html, re.S)
    assert row, 'the Java row of LANGUAGE_PROFILES was not found'
    prefix = re.search(r"runPrefix:'([^']*)'", row.group(1))
    assert prefix and 'keepExt:true' in row.group(1), 'the Java row must run the installed .java with a prefix and keep its extension'
    return prefix.group(1)


def java_task_plan(task: str, *, system: bool, path: str) -> dict:
    plan = java_plan(path, JAVA_TASK, system=system)
    plan.update(task=task, runPrefix=java_run_prefix())  # computeDeploymentPlan adds the prefix of the row; a hand-made plan must too
    return plan


def java_tasks_available() -> bool:
    if not javac_available():
        return False
    assert shutil.which('java'), 'javac is installed but java is not'
    return True


def redirected_etc(box: 'Sandbox'):
    """/etc cannot be touched by a test: the generated text runs with its two system folders pointed at a scratch folder."""
    etc = box.root / 'etc'
    (etc / 'cron.d').mkdir(parents=True); (etc / 'systemd' / 'system').mkdir(parents=True)
    return etc, lambda text: text.replace('/etc/cron.d', str(etc / 'cron.d')).replace('/etc/systemd/system', str(etc / 'systemd' / 'system'))


def run_scheduled(argv: list[str], env: dict[str, str], out: Path) -> None:
    assert not out.exists(), 'the program had already run before its task started it'
    done = subprocess.run(argv, stdin=subprocess.DEVNULL, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=60, check=False)
    assert done.returncode == 0 and not done.stderr, f'{argv}: {done.stdout}{done.stderr}'
    assert out.read_text() == 'ran', f'{argv}: the task did not run the program'


def test_a_cron_task_starts_a_java_source_with_the_launcher_under_the_environment_cron_gives() -> None:
    if not java_tasks_available():
        return
    for system in (False, True):
        with tempfile.TemporaryDirectory(prefix='mint-java-cron-') as td:
            box = Sandbox(Path(td))
            etc, redirect = redirected_etc(box)
            run = box.run(redirect(node_installer(java_task_plan('cron', system=system, path='$HOME/bin/job.java'))))
            assert run.returncode == 0, run.stderr
            assert (box.home / 'bin' / 'job.java').read_text() == JAVA_TASK
            if system:
                (entry,) = (etc / 'cron.d' / 'job').read_text().splitlines()
                fields = re.fullmatch(r'0 3 \* \* \* root (java "\$HOME/bin/job\.java")', entry)
                assert fields, f'cron.d line: {entry}'
                command = fields.group(1)
            else:
                (entry,) = [l for l in box.store.read_text().splitlines() if l.endswith('# mintforge:job')]
                fields = re.fullmatch(r'0 3 \* \* \* (java ".+/bin/job\.java") # mintforge:job', entry)
                assert fields and fields.group(1) == f'java "{box.home}/bin/job.java"', f'crontab line: {entry}'
                command = fields.group(1)
            out = box.root / 'cron-out'
            # cron hands the command to /bin/sh with HOME, LOGNAME, SHELL and a short PATH, and nothing else
            run_scheduled(['/bin/sh', '-c', command], {'HOME': str(box.home), 'LOGNAME': 'test', 'SHELL': '/bin/sh', 'PATH': SCHEDULER_PATH['cron'], 'JOB_OUT': str(out)}, out)


def unit_exec_argv(unit: str, home: Path) -> tuple[list[str], dict[str, str]]:
    """The command and the environment systemd would give the service: %h is the home, %% a percent sign, and the quotes group arguments."""
    (exec_line,) = [l for l in unit.splitlines() if l.startswith('ExecStart=')]
    argv = shlex.split(exec_line[len('ExecStart='):].replace('%%', '\0').replace('%h', str(home)))
    env = {'PATH': SCHEDULER_PATH['systemd'], 'JOB_OUT': ''}
    for line in unit.splitlines():
        if line.startswith('Environment='):
            key, _, value = line[len('Environment='):].partition('=')
            env[key] = value
    return [a.replace('\0', '%') for a in argv], env


def test_a_service_and_a_timer_start_a_java_source_through_env_and_the_launcher() -> None:
    if not java_tasks_available():
        return
    analyzer = shutil.which('systemd-analyze')
    for task in ('service', 'timer'):
        for system in (False, True):
            with tempfile.TemporaryDirectory(prefix='mint-java-unit-') as td:
                box = Sandbox(Path(td))
                etc, redirect = redirected_etc(box)
                run = box.run(redirect(node_installer(java_task_plan(task, system=system, path='$HOME/bin/job.java'))))
                assert run.returncode == 0, f'{task}: {run.stderr}'
                units = etc / 'systemd' / 'system' if system else box.home / '.config' / 'systemd' / 'user'
                unit = (units / 'job.service').read_text()
                assert 'ExecStart=/usr/bin/env java "%h/bin/job.java"' in unit.splitlines(), f'{task}: {unit}'
                assert ('Environment=HOME=/root' in unit) == system, f'{task}: only a system service has no HOME of its own: {unit}'
                assert ('[Install]' in unit) == (task == 'service'), f'{task}: the service of a timer is started by the timer, not enabled: {unit}'
                if analyzer:
                    verified = subprocess.run([analyzer, 'verify', str(units / 'job.service')], text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
                    assert verified.returncode == 0, f'{task}: {verified.stdout}{verified.stderr}'
                scope = 'systemctl' if system else 'systemctl --user'
                calls = box.log.read_text()
                assert f'{scope} daemon-reload' in calls, calls
                assert (f'{scope} enable --now job.timer' in calls) == (task == 'timer'), f'{task}: {calls}'
                assert (f'{scope} enable --now job.service' in calls) == (task == 'service'), f'{task}: {calls}'
                if task == 'timer':
                    assert 'OnCalendar=*-*-* 03:00:00' in (units / 'job.timer').read_text()
                argv, env = unit_exec_argv(unit, box.home)
                assert argv == ['/usr/bin/env', 'java', f'{box.home}/bin/job.java'], argv
                out = box.root / 'unit-out'
                env['JOB_OUT'] = str(out)
                run_scheduled(argv, env, out)  # the very command the unit holds, with the PATH systemd gives and no other variable


FAULT_TOOLS = ('mktemp', 'tee', 'chmod', 'truncate', 'sync', 'cmp', 'ln', 'cp', 'mv', 'stat')


def fault_injection_bin(root: Path) -> Path:
    """Wrappers that run the real tool, except that call number N (FAULT_<TOOL>=N, 1-based) or every call (=all) fails."""
    wrappers = root / 'faultbin'; wrappers.mkdir()
    counters = root / 'counters'; counters.mkdir()
    for tool in FAULT_TOOLS:
        real = shutil.which(tool)
        assert real, tool
        (wrappers / tool).write_text(
            '#!/bin/bash\n'
            f'counter="{counters}/{tool}"; n=$(( $(cat "$counter" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$counter"\n'
            f'want="${{FAULT_{tool.upper()}:-}}"\n'
            'if [ "$want" = all ] || { [ -n "$want" ] && [ "$want" = "$n" ]; }; then exit 71; fi\n'
            f'exec {real} "$@"\n')
        (wrappers / tool).chmod(0o755)
    return wrappers


def faulty_env(box: Sandbox, faults: Path, **fail: str) -> dict[str, str]:
    return {'PATH': f'{faults}:{box.bin}:{os.environ.get("PATH", "")}', **{f'FAULT_{k.upper()}': v for k, v in fail.items()}}


# (tool, call number) -> what the person ends up with. 'refused': nothing changed; 'installed': the new version is in place.
FAULTS_THAT_REFUSE_THE_UPDATE = [('mktemp', '1'), ('tee', '1'), ('chmod', '1'), ('sync', '1'), ('mv', '1')]
FAULTS_THAT_DO_NOT_STOP_THE_INSTALL = [('sync', '2'), ('cmp', '1'), ('stat', '1'), ('ln', 'all'), ('cp', 'all')]


def test_a_failure_at_any_step_of_the_script_update_leaves_no_temporary_file_and_no_half_written_script() -> None:
    for fresh in (False, True):
        refusals = FAULTS_THAT_REFUSE_THE_UPDATE + ([] if fresh else [('mktemp', '2')])
        for tool, nth in refusals + FAULTS_THAT_DO_NOT_STOP_THE_INSTALL:
            refused = (tool, nth) in refusals
            with tempfile.TemporaryDirectory(prefix='mint-fault-') as td:
                box = Sandbox(Path(td))
                faults = fault_injection_bin(Path(td))
                script = box.home / 'bin' / 'job.sh'
                backup = Path(str(script) + BACKUP_SUFFIX)
                label = f"{'fresh install' if fresh else 'update'} with {tool} #{nth} failing"
                if not fresh:
                    assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))).returncode == 0
                run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2)), **faulty_env(box, faults, **{tool: nth}))
                names = sorted(p.name for p in script.parent.iterdir()) if script.parent.exists() else []
                assert not [n for n in names if n.startswith('.linuxmint-scripter.')], f'{label}: temporary files left: {names}'
                if refused:
                    assert run.returncode != 0, f'{label}: a failed step must stop the install: {run.stdout}'
                    if tool == 'mktemp':
                        assert 'Could not create a temporary installer file.' in run.stderr, f'{label}: wrong reason given: {run.stderr}'
                    if fresh:
                        assert not script.exists() and not backup.exists(), f'{label}: something was installed: {names}'
                    else:
                        assert script.read_text() == with_shebang(BASH_V1), f'{label}: the working version was damaged'
                        assert not backup.exists(), f'{label}: a refused update must not create a backup'
                else:
                    assert run.returncode == 0, f'{label}: {run.stderr}'
                    assert script.read_text() == with_shebang(BASH_V2), f'{label}: the new version is not in place'
                    if not fresh and tool != 'cmp' and tool != 'stat':
                        assert backup.read_text() == with_shebang(BASH_V1), f'{label}: the previous version was not kept'


def test_a_failed_step_also_cleans_up_when_the_new_script_has_no_trailing_newline() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-notrim-') as td:
        box = Sandbox(Path(td))
        faults = fault_injection_bin(Path(td))
        script = box.home / 'bin' / 'job.sh'
        plan = script_plan('$HOME/bin/job.sh', 'echo no-newline-at-the-end')
        broken = box.run(node_installer(plan), **faulty_env(box, faults, truncate='1'))
        assert broken.returncode != 0 and not script.exists() and not temp_leftovers(script.parent), broken.stderr
        fine = box.run(node_installer(plan))
        assert fine.returncode == 0 and script.read_bytes().endswith(b'no-newline-at-the-end'), 'the heredoc newline must be trimmed'


def test_if_the_old_version_cannot_take_its_usual_backup_name_it_is_kept_under_a_reported_temporary_name() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-keptbackup-') as td:
        box = Sandbox(Path(td))
        faults = fault_injection_bin(Path(td))
        script = box.home / 'bin' / 'job.sh'
        assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))).returncode == 0
        run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2)), **faulty_env(box, faults, mv='2'))
        assert run.returncode == 0 and script.read_text() == with_shebang(BASH_V2), run.stderr
        kept = temp_leftovers(script.parent)
        assert len(kept) == 1 and (script.parent / kept[0]).read_text() == with_shebang(BASH_V1), 'the replaced version must not be deleted'
        assert str(script.parent / kept[0]) in run.stderr, f'the person is not told where it is: {run.stderr}'
        assert not Path(str(script) + BACKUP_SUFFIX).exists()
        # and the uninstaller still finds it, because it is one of its own temporary files
        out = box.run(node_uninstaller(script_plan('$HOME/bin/job.sh', BASH_V1)), '--yes')
        assert out.returncode == 0 and not script.exists() and (not script.parent.exists() or not temp_leftovers(script.parent)), out.stdout + out.stderr


def test_when_neither_a_link_nor_a_copy_of_the_old_file_is_possible_the_update_is_refused_untouched() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-nobackup-') as td:
        box = Sandbox(Path(td))
        faults = fault_injection_bin(Path(td))
        script = box.home / 'bin' / 'job.sh'
        assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))).returncode == 0
        run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2)), **faulty_env(box, faults, ln='all', cp='all'))
        assert run.returncode != 0 and 'Could not save the previous version' in run.stderr, run.stderr
        assert script.read_text() == with_shebang(BASH_V1) and not temp_leftovers(script.parent)
        assert not Path(str(script) + BACKUP_SUFFIX).exists()


def test_the_copy_fallback_keeps_the_backup_when_hard_links_are_not_available() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-copyfallback-') as td:
        box = Sandbox(Path(td))
        faults = fault_injection_bin(Path(td))
        script = box.home / 'bin' / 'job.sh'
        backup = Path(str(script) + BACKUP_SUFFIX)
        assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))).returncode == 0
        script.chmod(0o750)
        run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2)), **faulty_env(box, faults, ln='all'))
        assert run.returncode == 0, run.stderr
        assert backup.read_text() == with_shebang(BASH_V1) and stat.S_IMODE(backup.stat().st_mode) == 0o750
        assert backup.stat().st_ino != script.stat().st_ino and not temp_leftovers(script.parent)


def test_the_backup_is_the_old_file_itself_not_a_rewrite_and_a_symlink_target_is_just_replaced() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-links-') as td:
        box = Sandbox(Path(td))
        script = box.home / 'bin' / 'job.sh'
        assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1))).returncode == 0
        old_inode = script.stat().st_ino
        assert box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V2))).returncode == 0
        assert Path(str(script) + BACKUP_SUFFIX).stat().st_ino == old_inode, 'the old inode must be the one kept (nothing was copied or rewritten)'
        # a symlink at the destination is replaced like before (it is only a pointer): the file it pointed to is untouched
        other = box.home / 'elsewhere.sh'; other.write_text('PRECIOUS\n')
        script.unlink(); script.symlink_to(other)
        run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V3)))
        assert run.returncode == 0 and not script.is_symlink() and script.read_text() == with_shebang(BASH_V3), run.stderr
        assert other.read_text() == 'PRECIOUS\n'


def test_hostile_destination_names_get_their_backup_and_system_scope_uses_sudo_for_every_step() -> None:
    hostile = 'dir with spaces/$still-literal/`tick`/"quoted" it\'s.sh'
    for system in (False, True):
        with tempfile.TemporaryDirectory(prefix='mint-hostile-update-') as td:
            box = Sandbox(Path(td))
            path = '$HOME/' + hostile
            script = box.home / hostile
            assert box.run(node_installer(script_plan(path, BASH_V1, system=system))).returncode == 0
            run = box.run(node_installer(script_plan(path, BASH_V2, system=system)))
            assert run.returncode == 0, run.stderr
            assert Path(str(script) + BACKUP_SUFFIX).read_text() == with_shebang(BASH_V1), f'system={system}'
            assert script.read_text() == with_shebang(BASH_V2) and not temp_leftovers(script.parent)


def test_the_parent_folder_is_synced_after_the_rename_and_a_failing_sync_never_fails_the_install() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-dirsync-') as td:
        box = Sandbox(Path(td))
        log = Path(td) / 'sync.log'
        (box.bin / 'sync').write_text(f'#!/bin/bash\nprintf "%s\\n" "$*" >> "{log}"\nexec {shutil.which("sync")} "$@"\n')
        (box.bin / 'sync').chmod(0o755)
        run = box.run(node_installer(script_plan('$HOME/bin/job.sh', BASH_V1)))
        assert run.returncode == 0, run.stderr
        calls = log.read_text().splitlines()
        assert calls[0].startswith('-- ') and '.linuxmint-scripter.' in calls[0], f'the temporary file is synced first: {calls}'
        assert calls[-1] == '-- ' + str(box.home / 'bin'), f'the last sync must be the parent folder: {calls}'


def test_uninstaller_removes_the_backup_with_the_script_and_never_a_lookalike() -> None:
    for system in (False, True):
        with tempfile.TemporaryDirectory(prefix='mint-uninstall-backup-') as td:
            box = Sandbox(Path(td))
            plan_path = '$HOME/bin/job.sh'
            plan = script_plan(plan_path, BASH_V1, system=system)
            before = box.snapshot()
            assert box.run(node_installer(plan)).returncode == 0
            assert box.run(node_installer({**plan, 'code': BASH_V2})).returncode == 0
            script = box.home / 'bin' / 'job.sh'
            assert Path(str(script) + BACKUP_SUFFIX).exists()
            lookalike = box.home / 'bin' / 'job.sh.bak'; lookalike.write_text('the person\'s own editor backup\n')
            listing = box.run(node_uninstaller(plan), '--keep-script')
            assert 'job.sh' + BACKUP_SUFFIX not in listing.stdout and script.exists() and Path(str(script) + BACKUP_SUFFIX).exists(), \
                '--keep-script keeps the script AND its backup'
            out = box.run(node_uninstaller(plan), '--yes')
            assert out.returncode == 0, out.stdout + out.stderr
            assert 'job.sh' + BACKUP_SUFFIX in out.stdout, 'the confirmation list must name the backup'
            assert not script.exists() and not Path(str(script) + BACKUP_SUFFIX).exists()
            assert lookalike.read_text() == 'the person\'s own editor backup\n', 'a file that merely looks like our backup must survive'
            lookalike.unlink(); lookalike.parent.rmdir()       # the folder stayed because of the lookalike, as it should
            assert box.snapshot() == before, f'system={system}: the tree is not what it was before the installs'
            again = box.run(node_uninstaller(plan), '--yes')
            assert again.returncode == 0 and 'Nothing to remove' in again.stdout


def test_an_orphan_backup_is_still_listed_and_removed_when_the_script_itself_is_gone() -> None:
    with tempfile.TemporaryDirectory(prefix='mint-orphan-backup-') as td:
        box = Sandbox(Path(td))
        plan = script_plan('$HOME/bin/job.sh', BASH_V1)
        before = box.snapshot()
        assert box.run(node_installer(plan)).returncode == 0
        assert box.run(node_installer({**plan, 'code': BASH_V2})).returncode == 0
        (box.home / 'bin' / 'job.sh').unlink()                 # the person deleted the script by hand
        out = box.run(node_uninstaller(plan), '--yes')
        assert out.returncode == 0 and box.snapshot() == before, out.stdout + out.stderr


def deployment_variants() -> list[tuple[str, dict]]:
    base = {'unitName': 'check', 'desc': 'Check job', 'cronExpr': '0 3 * * *', 'onCalendar': '*-*-* 03:00:00', 'code': 'echo check\n'}
    variants = []
    for scope in ('user', 'system'):
        path = '/usr/local/bin/check' if scope == 'system' else '$HOME/.local/bin/check'
        for task, restart in (('none', False), ('cron', False), ('service', False), ('service', True), ('timer', False)):
            variants.append((f'{scope}/{task}/restart={restart}', {**base, 'scope': scope, 'task': task, 'restart': restart, 'path': path, 'useSudo': scope == 'system'}))
    variants.append(('user/service/hostile-path', {**base, 'scope': 'user', 'task': 'service', 'restart': False, 'useSudo': False, 'path': '$HOME/My Scripts/it\'s "x" `y` $z.sh', 'code': 'echo "it\'s"\n'}))
    variants.append(('system/cron/hostile-path', {**base, 'scope': 'system', 'task': 'cron', 'restart': False, 'useSudo': True, 'path': '/opt/my scripts/it\'s "x".sh', 'code': 'echo hi\n'}))
    variants.append(('user/none/python', {**base, 'scope': 'user', 'task': 'none', 'restart': False, 'useSudo': False, 'path': '$HOME/.local/bin/check', 'code': '#!/usr/bin/env python3\nprint("x")\n'}))
    variants.append(('system/none/sh', {**base, 'scope': 'system', 'task': 'none', 'restart': False, 'useSudo': True, 'path': '/usr/local/bin/check', 'code': '#!/bin/sh\necho x\n'}))
    variants.append(('user/none/no-trailing-newline', {**base, 'scope': 'user', 'task': 'none', 'restart': False, 'useSudo': False, 'path': '$HOME/.local/bin/check', 'code': 'echo no newline'}))
    variants.append(('system/service/no-trailing-newline', {**base, 'scope': 'system', 'task': 'service', 'restart': False, 'useSudo': True, 'path': '/usr/local/bin/check', 'code': 'echo no newline'}))
    rust = {**base, 'lang': 'rust', 'task': 'none', 'code': 'fn main() {\n    println!(\"check\");\n}\n'}
    for scope, path in (('user', '$HOME/.local/bin/check'), ('system', '/usr/local/bin/check')):
        sudo = scope == 'system'
        variants.append((f'{scope}/none/rust-program', {**rust, 'scope': scope, 'useSudo': sudo, 'path': path, 'kind': 'rust', 'compiles': True, 'scriptyaSource': False}))
        variants.append((f'{scope}/none/rust-source', {**rust, 'scope': scope, 'useSudo': sudo, 'path': path + '.rs', 'kind': 'rust', 'compiles': False, 'scriptyaSource': True}))
    lua = {**base, 'lang': 'lua', 'code': '#!/usr/bin/env lua\nprint("check")\n'}
    variants.append(('user/cron/lua', {**lua, 'scope': 'user', 'task': 'cron', 'restart': False, 'useSudo': False, 'path': '$HOME/.local/bin/check.lua'}))
    variants.append(('system/service/lua', {**lua, 'scope': 'system', 'task': 'service', 'restart': True, 'useSudo': True, 'path': '/usr/local/bin/check.lua'}))
    variants.append(('user/timer/lua', {**lua, 'scope': 'user', 'task': 'timer', 'restart': False, 'useSudo': False, 'path': '$HOME/.local/bin/check.lua'}))
    return variants


def shellcheck_binary() -> str | None:
    binary = os.environ.get('SHELLCHECK_BIN') or shutil.which('shellcheck')
    assert binary or not os.environ.get('REQUIRE_SHELLCHECK'), 'REQUIRE_SHELLCHECK is set but ShellCheck is not installed'
    return binary


# Same generator, but with the application's real translation layer instead of an identity tr().
NODE_GENERATOR_REAL = r'''
'use strict';
const {vm, makeContext, runFunctions, HTML} = require(process.env.HELPER);
const lines = HTML.split('\n');
const start = lines.findIndex(l => l.startsWith('const UI_LANG_KEY')), end = lines.findIndex(l => l.startsWith('function langText'));
const plan = JSON.parse(process.env.PLAN_JSON);
const ctx = makeContext({localStorage: {getItem: () => null, setItem() {}}, navigator: {language: 'en-US', languages: ['en-US']}, document: {documentElement: {}}, currentLang: plan.lang || 'bash'});
vm.runInContext(lines.slice(start, end + 1).join('\n'), ctx);
vm.runInContext(`uiLang = '${process.env.UI_LANG}'`, ctx);
runFunctions(ctx, [
  'langToMode','sanitizeFilenamePart','suggestScriptName','readScriptHeader','scriptLikelyNeedsRoot','ensureShebang','pickHeredocDelimiter',
  'shDq','shPath','expandLeadingTilde','defaultInstallPath','unitNameFromPath','taskLabel','singleLineText','systemdExecPath','syntaxCheckKind','buildScriptUpdateWrite','javaCheckLines','modeLines','swapLines','buildCompiledInstallWrite','languageInstallAdvice','buildAtomicHeredocWrite',
  'scriptyaMenuName','installedScript','buildCopyBlock','cronTagFilterAwk','buildCronBlock','buildServiceUnitContent','buildServiceBlock','buildServiceOnlyBlock','buildTimerBlock',
  'buildDeploymentSteps','buildInstallerScript','shSq','buildUninstallerScript'
]);
vm.runInContext(HTML.match(/^const INSTALL_BACKUP_SUFFIX = .*;$/m)[0], ctx);
const steps = vm.runInContext(`buildDeploymentSteps(${JSON.stringify(plan)})`, ctx);
const installer = vm.runInContext(`buildInstallerScript(${JSON.stringify(plan)},${JSON.stringify(steps)})`, ctx);
const uninstaller = vm.runInContext(`buildUninstallerScript(${JSON.stringify(plan)})`, ctx);
process.stdout.write(JSON.stringify({installer, uninstaller, texts: steps.flatMap(s => [s.title, s.note || ''])}));
'''


def real_installer_texts(plan: dict, lang: str) -> list[str]:
    env = {**os.environ, 'HELPER': str(ROOT / 'tests' / 'test_helpers.js'), 'PLAN_JSON': json.dumps(plan), 'UI_LANG': lang}
    result = subprocess.run(['node', '-e', NODE_GENERATOR_REAL], env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, result.stderr
    data = json.loads(result.stdout)
    return data['installer'].split('\n') + data['texts']


def real_uninstaller_lines(plan: dict, lang: str) -> list[str]:
    env = {**os.environ, 'HELPER': str(ROOT / 'tests' / 'test_helpers.js'), 'PLAN_JSON': json.dumps(plan), 'UI_LANG': lang}
    result = subprocess.run(['node', '-e', NODE_GENERATOR_REAL], env=env, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)['uninstaller'].split('\n')


def looks_spanish(line: str) -> bool:
    words = set(re.findall(r'[a-záéíóúñ]+', line.lower()))
    return bool(re.search(r'[áéíóúñ¿¡]', line)) or bool(words & SPANISH_STRONG) or len(words & SPANISH_WEAK) >= 2


def test_installers_are_english_in_english_mode_with_the_real_translation_layer() -> None:
    variants = deployment_variants()
    leaks = [f'{label}: {line.strip()[:100]}' for label, plan in variants for line in real_installer_texts(plan, 'en') if looks_spanish(line)]
    assert not leaks, 'Spanish text inside an English-mode installer:\n  ' + '\n  '.join(leaks[:10])
    spanish = [line for line in real_installer_texts(variants[2][1], 'es') if looks_spanish(line)]
    assert spanish, 'the detector found no Spanish in a Spanish-mode installer: the check would be vacuous'


def test_every_deployment_mode_is_valid_bash_and_shellcheck_clean() -> None:
    binary = shellcheck_binary()
    findings = []
    variants = deployment_variants()
    for label, plan in variants:
        script = node_installer(plan)
        assert_bash_syntax(script)
        if binary:
            result = subprocess.run([binary, '-s', 'bash', '-'], input=script, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
            if result.returncode:
                findings.append(f'{label}:\n{result.stdout}{result.stderr}')
    assert not findings, 'ShellCheck findings:\n' + '\n'.join(findings)
    if not binary:
        print(f'SKIP atomic_shell: ShellCheck not installed (bash -n still checked {len(variants)} deployment modes)')


def main() -> int:
    tests = [
        test_installer_normal_install_and_permissions,
        test_hostile_path_is_literal_and_does_not_expand,
        test_interrupted_atomic_writer_preserves_existing_target_and_cleans_temp,
        test_installing_never_runs_the_script_it_installs,
        test_reinstall_is_an_update_that_keeps_the_previous_version_and_the_mode,
        test_reinstalling_identical_content_changes_nothing,
        test_a_script_with_a_syntax_error_is_never_installed_and_nothing_is_left_behind,
        test_without_python3_a_python_script_still_installs_with_a_clear_notice,
        test_rust_source_in_scriptyas_folder_is_checked_with_rustc_and_installed_as_source,
        test_rust_source_that_does_not_compile_is_never_installed_and_nothing_is_left_behind,
        test_without_rustc_a_rust_source_still_installs_with_a_clear_notice,
        test_rust_outside_scriptyas_folder_is_compiled_and_only_the_program_is_installed,
        test_a_lua_script_with_an_error_is_never_installed_and_the_existing_file_is_untouched,
        test_a_lua_script_is_checked_but_never_run_and_keeps_its_mode_and_previous_version,
        test_without_luac_a_lua_script_still_installs_with_a_clear_notice,
        test_c_and_cpp_source_in_scriptyas_folder_is_checked_without_running_it_and_installed_as_source,
        test_c_and_cpp_source_that_does_not_compile_is_never_installed_and_nothing_is_left_behind,
        test_without_gcc_or_gpp_a_c_or_cpp_source_still_installs_with_a_clear_notice,
        test_c_and_cpp_outside_scriptyas_folder_are_built_and_only_the_program_is_installed,
        test_a_failure_at_any_step_of_the_script_update_leaves_no_temporary_file_and_no_half_written_script,
        test_a_failed_step_also_cleans_up_when_the_new_script_has_no_trailing_newline,
        test_if_the_old_version_cannot_take_its_usual_backup_name_it_is_kept_under_a_reported_temporary_name,
        test_when_neither_a_link_nor_a_copy_of_the_old_file_is_possible_the_update_is_refused_untouched,
        test_the_copy_fallback_keeps_the_backup_when_hard_links_are_not_available,
        test_the_backup_is_the_old_file_itself_not_a_rewrite_and_a_symlink_target_is_just_replaced,
        test_hostile_destination_names_get_their_backup_and_system_scope_uses_sudo_for_every_step,
        test_the_parent_folder_is_synced_after_the_rename_and_a_failing_sync_never_fails_the_install,
        test_uninstaller_removes_the_backup_with_the_script_and_never_a_lookalike,
        test_an_orphan_backup_is_still_listed_and_removed_when_the_script_itself_is_gone,
        test_destination_directory_is_never_used_as_move_target,
        test_cron_snapshot_preserves_existing_entries,
        test_pasted_steps_leave_the_interactive_session_untouched,
        test_a_failing_cron_step_never_closes_the_pasted_session_and_leaves_no_temp_files,
        test_a_failed_write_stops_its_own_step_before_reloading_or_enabling_anything,
        test_every_chain_of_atomic_and_cron_steps_leaves_no_temporary_file,
        test_service_generation_has_valid_systemd_unit_when_tool_exists,
        test_every_deployment_mode_is_valid_bash_and_shellcheck_clean,
        test_installers_are_english_in_english_mode_with_the_real_translation_layer,
        test_uninstall_after_install_restores_the_exact_file_tree_and_is_idempotent,
        test_uninstaller_touches_only_what_the_installer_proved_to_be_its_own,
        test_uninstaller_asks_before_acting_and_refuses_without_a_terminal,
        test_uninstaller_options_leftovers_and_linger_are_handled_without_surprises,
        test_system_scope_uninstall_runs_for_real_with_its_system_folders_redirected,
        test_every_uninstaller_mode_is_valid_bash_and_shellcheck_clean,
        test_uninstallers_are_english_in_english_mode_and_spanish_in_spanish_mode,
        test_a_java_source_is_compiled_as_a_check_never_run_and_installed_as_java,
        test_without_javac_a_java_source_still_installs_with_a_clear_notice,
        test_a_cron_task_starts_a_java_source_with_the_launcher_under_the_environment_cron_gives,
        test_a_service_and_a_timer_start_a_java_source_through_env_and_the_launcher,
    ]
    failures = []
    for test in tests:
        try:
            test()
            print(f'PASS atomic_shell: {test.__name__}')
        except Exception as exc:
            failures.append((test.__name__, exc))
            print(f'FAIL atomic_shell: {test.__name__}: {exc}')
    print(f'Atomic shell: {len(tests) - len(failures)}/{len(tests)} core checks passed')
    if failures:
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
