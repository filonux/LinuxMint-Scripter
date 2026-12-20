#!/usr/bin/env node
'use strict';

/* Suite of the generated lint runner (scripter-lint.sh).
   The runner is generated from the application code and EXECUTED for real: against a local fake release
   server (our own archives and SHA-256 values, so no test depends on GitHub) and, when they are installed,
   against the real ShellCheck and Ruff.
     SHELLCHECK_BIN / RUFF_BIN     path of the real tools (default: the one found in PATH)
     REQUIRE_SHELLCHECK=1          a missing ShellCheck is a failure instead of a skip (CI)
     REQUIRE_RUFF=1                the same for Ruff
     REQUIRE_INTERPRETERS=1        the same for node, go, php, ruby, rustc and perl (level 2: the interpreters of the system)
     REQUIRE_EXTRA_INTERPRETERS=1  the same for the tools of the languages added later (luac, gcc, g++ and javac), which CI does not ask for: local use only */

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const {spawn, spawnSync, execFileSync} = require('child_process');
const H = require('./test_helpers');

const results = [];
const skipped = [];
const covered = new Set();
function covers(...names){ names.forEach(name => covered.add(name)); }
/* LINT_TEST_FILTER=text runs only the tests whose name contains it (the mutation check uses it); no match exits with 3. */
const FILTER = process.env.LINT_TEST_FILTER || '';
async function test(name, fn){
  if(FILTER && !name.includes(FILTER)) return;
  try{ await fn(); results.push({ok: true, name}); }
  catch(error){ results.push({ok: false, name, error: String(error && error.stack || error)}); }
}
function skip(name, reason){ skipped.push({name, reason}); }

/* ---------- generator, loaded from the application code ---------- */
function loadGenerator(){
  const ctx = H.makeContext({uiLang: 'en'});
  H.vm.runInContext(H.extractConstBlock(H.HTML, 'LINT_TOOLS', '[', ']') + ';', ctx);
  H.vm.runInContext(H.extractConstBlock(H.HTML, 'LINT_MESSAGES', '{', '}') + ';', ctx);
  H.vm.runInContext(H.extractConstBlock(H.HTML, 'LANGUAGE_PROFILES', '[', ']') + ';', ctx);
  H.runFunctions(ctx, ['shSq', 'lintPinRows', 'lintPkgRows', 'lintMessageLines', 'lintRunnerBashTemplate', 'buildLintRunner']);
  covers('shSq', 'lintPinRows', 'lintPkgRows', 'lintMessageLines', 'lintRunnerBashTemplate', 'buildLintRunner');
  ctx.__options = null;
  const plain = value => JSON.parse(JSON.stringify(value));
  return {
    ctx,
    build(options){
      ctx.__options = options || null;
      return H.vm.runInContext('buildLintRunner(__options || undefined)', ctx);
    },
    tools: plain(H.vm.runInContext('LINT_TOOLS', ctx)),
    messages: plain(H.vm.runInContext('LINT_MESSAGES', ctx)),
    pinRows(pins){
      ctx.__pins = pins;
      return plain(H.vm.runInContext('lintPinRows(__pins)', ctx));
    }
  };
}

/* ---------- sandbox: temporary tree, tool lookup, archives, fake release server ---------- */
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'scripter-lint-test-'));
fs.chmodSync(WORK, 0o755);
let counter = 0;
function fresh(label){
  const dir = path.join(WORK, `${label}-${++counter}`);
  fs.mkdirSync(dir, {recursive: true});
  return dir;
}
function write(file, text, mode){
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
  if(mode) fs.chmodSync(file, mode);
  return file;
}
function sha256(buffer){ return crypto.createHash('sha256').update(buffer).digest('hex'); }
function which(name){
  const found = spawnSync('bash', ['-c', 'command -v -- "$1"', 'bash', name], {encoding: 'utf8'});
  return found.status === 0 ? found.stdout.trim() : '';
}
const REAL = {
  shellcheck: process.env.SHELLCHECK_BIN || which('shellcheck'),
  ruff: process.env.RUFF_BIN || which('ruff')
};
const REQUIRED = {shellcheck: !!process.env.REQUIRE_SHELLCHECK, ruff: !!process.env.REQUIRE_RUFF};
const HAVE = {};
for(const tool of ['curl', 'wget', 'tar', 'xz', 'sha256sum']) HAVE[tool] = !!which(tool);
const BASH = which('bash') || '/bin/bash';
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0;
/* Permission checks need a user that is not root: a normal run is one already; as root the child drops to "nobody". */
const CAN_DROP = !IS_ROOT || !!which('setpriv');
const DROP = IS_ROOT && which('setpriv') ? [which('setpriv'), '--reuid=65534', '--regid=65534', '--clear-groups'] : [];
function openUp(dir){ execFileSync('chmod', ['-R', 'a+rwX', dir]); }

function realVersion(tool){
  const out = spawnSync(REAL[tool], ['--version'], {encoding: 'utf8'}).stdout || '';
  const m = /([0-9]+(?:\.[0-9]+)+)/.exec(out);
  return m ? m[1] : '';
}

/* One archive as the generated script expects it: pin fields + the bytes. */
function makeArchive(tool, {member, body, version, compression}){
  const stage = fresh('stage');
  write(path.join(stage, member), body, 0o755);
  const name = `${tool}-${version}.tar.${compression}`;
  const archive = path.join(WORK, `${name}.${++counter}`);
  execFileSync('tar', [compression === 'xz' ? '-cJf' : '-czf', archive, '-C', stage, member]);
  const bytes = fs.readFileSync(archive);
  return {tool, version, compression, member, bytes, sha256: sha256(bytes), path: `fake/${tool}/${version}/${name}`};
}
function stubBody(version, flavour){
  if(flavour === 'shellcheck') return `#!/bin/sh\ncase "$1" in --version) printf 'ShellCheck - shell script analysis tool\\nversion: ${version}\\n'; exit 0;; esac\nexit 0\n`;
  return `#!/bin/sh\ncase "$1" in --version) echo 'ruff ${version}'; exit 0;; esac\nexit 0\n`;
}
function stubArchives(){
  return {
    shellcheck: makeArchive('shellcheck', {member: 'shellcheck-v0.11.0/shellcheck', body: stubBody('0.11.0', 'shellcheck'), version: '0.11.0', compression: 'xz'}),
    ruff: makeArchive('ruff', {member: 'ruff-x86_64-unknown-linux-gnu/ruff', body: stubBody('0.17.4', 'ruff'), version: '0.17.4', compression: 'gz'})
  };
}
function realArchives(){
  const out = {};
  if(REAL.shellcheck) out.shellcheck = makeArchive('shellcheck', {member: 'shellcheck-real/shellcheck', body: fs.readFileSync(REAL.shellcheck), version: realVersion('shellcheck'), compression: 'xz'});
  if(REAL.ruff) out.ruff = makeArchive('ruff', {member: 'ruff-real/ruff', body: fs.readFileSync(REAL.ruff), version: realVersion('ruff'), compression: 'gz'});
  return out;
}
/* A pin table for both supported architectures (the test machine can be either). */
function pinsFor(archives){
  return Object.values(archives).map(a => ({
    id: a.tool, version: a.version, compression: a.compression,
    platforms: {
      x86_64: {path: a.path, sha256: a.sha256, member: a.member},
      aarch64: {path: a.path, sha256: a.sha256, member: a.member}
    }
  }));
}

/* Fake release server. routes: Map(url path -> {status, body, delayMs}); hits: every requested path. */
function startServer(){
  const routes = new Map();
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const route = routes.get(req.url);
    if(!route){ res.statusCode = 404; res.end('not found'); return; }
    if(route.hang){ return; }
    res.statusCode = route.status || 200;
    res.end(route.body);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    resolve({
      url: `http://127.0.0.1:${server.address().port}`,
      routes, hits,
      serve(archive, body){ routes.set('/' + archive.path, {body: body || archive.bytes}); },
      close(){ server.closeAllConnections && server.closeAllConnections(); return new Promise(r => server.close(r)); }
    });
  }));
}

/* ---------- running the generated script ---------- */
const GENERATOR = loadGenerator();
function scriptFile(options){
  const file = path.join(WORK, `lint-${++counter}.sh`);
  fs.writeFileSync(file, GENERATOR.build(options));
  return file;
}
function baseEnv(sandbox, extra){
  const home = path.join(sandbox, 'home');
  const tmp = path.join(sandbox, 'tmp');
  fs.mkdirSync(home, {recursive: true});
  fs.mkdirSync(tmp, {recursive: true});
  const env = {PATH: process.env.PATH, HOME: home, TMPDIR: tmp, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8'};
  /* A rustup shim finds its toolchains under the real HOME: with the sandbox HOME alone rustc could not start. */
  for(const [name, folder] of [['RUSTUP_HOME', '.rustup'], ['CARGO_HOME', '.cargo']]){
    const real = process.env[name] || path.join(os.homedir(), folder);
    if(fs.existsSync(real)) env[name] = real;
  }
  return Object.assign(env, extra || {});
}
/* run(script, args, {cwd, env, group, timeoutMs, onStart}) -> {code, signal, stdout, stderr}. Asynchronous: the fake server lives in this process. */
function run(script, args, opts){
  const o = opts || {};
  return new Promise(resolve => {
    const argv = o.unprivileged && DROP.length ? [...DROP.slice(1), BASH, script, ...args] : [script, ...args];
    const child = spawn(o.unprivileged && DROP.length ? DROP[0] : BASH, argv, {cwd: o.cwd || path.dirname(script), env: o.env, detached: !!o.group, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const timer = setTimeout(() => { try{ process.kill(o.group ? -child.pid : child.pid, 'SIGKILL'); }catch(e){ /* already gone */ } }, o.timeoutMs || 60000);
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({code, signal, stdout, stderr}); });
    if(o.onStart) o.onStart(child);
  });
}
function leftovers(dir){ return fs.existsSync(dir) ? fs.readdirSync(dir) : []; }
function allFiles(dir){
  const out = [];
  if(!fs.existsSync(dir)) return out;
  for(const entry of fs.readdirSync(dir, {withFileTypes: true})){
    const full = path.join(dir, entry.name);
    if(entry.isDirectory()) out.push(...allFiles(full)); else out.push(full);
  }
  return out;
}
const FIXED_NOW = new Date('2026-01-02T03:04:05Z');
function snapshot(dir){
  return allFiles(dir).sort().map(f => `${f}:${sha256(fs.readFileSync(f))}:${fs.statSync(f).mtimeMs}`).join('\n');
}

async function main(){
  H.resetTestFunctionCoverage();
  const SC_FIXTURE = {
    clean: '#!/usr/bin/env bash\nset -eu\nname=${1:-world}\nprintf \'%s\\n\' "hello $name"\n',
    // SC2034 (warning) and SC2086 (info)
    dirty: '#!/usr/bin/env bash\nunused=1\nfile=$1\nrm $file\n'
  };

  /* ===================== generation ===================== */
  await test('the generated script is valid Bash in English and Spanish and has no placeholder left', () => {
    for(const lang of ['en', 'es']){
      const text = GENERATOR.build({lang});
      assert.ok(text.startsWith('#!/usr/bin/env bash\n'), lang);
      assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'), `${lang}: one final newline`);
      assert.ok(!text.includes('@@'), `${lang}: a marker was left in the text`);
      const file = write(path.join(WORK, `syntax-${lang}.sh`), text);
      const checked = spawnSync('bash', ['-n', file], {encoding: 'utf8'});
      assert.equal(checked.status, 0, `${lang}: bash -n ${checked.stderr}`);
    }
  });

  if(REAL.shellcheck){
    await test('the generated script passes ShellCheck (all severities) in English and Spanish', () => {
      for(const lang of ['en', 'es']){
        const file = write(path.join(WORK, `sc-${lang}.sh`), GENERATOR.build({lang}));
        const checked = spawnSync(REAL.shellcheck, ['-s', 'bash', '-S', 'style', file], {encoding: 'utf8'});
        assert.equal(checked.status, 0, `${lang}:\n${checked.stdout}`);
      }
    });
  } else if(REQUIRED.shellcheck){
    await test('REQUIRE_SHELLCHECK is set and ShellCheck is installed', () => assert.fail('REQUIRE_SHELLCHECK is set but ShellCheck is not installed'));
  } else {
    skip('generated script passes ShellCheck', 'ShellCheck not installed');
  }

  await test('messages: English and Spanish have the same keys and the same %s placeholders, and no other format', () => {
    const keys = Object.keys(GENERATOR.messages);
    assert.ok(keys.length > 50, 'the table looks truncated');
    for(const key of keys){
      const [en, es] = GENERATOR.messages[key];
      assert.ok(en && es && en !== es, `${key}: both languages need their own text`);
      const holes = text => (text.match(/%./g) || []);
      assert.deepEqual(holes(en), holes(es), `${key}: placeholders differ`);
      assert.ok(holes(en).every(h => h === '%s'), `${key}: only %s is allowed, found ${holes(en)}`);
      assert.ok(!/[\u0080-\uFFFF]/.test(en), `${key}: the English text has non-ASCII characters`);
      assert.ok(!/\\/.test(en + es), `${key}: a backslash would be read as a printf escape`);
    }
    const english = GENERATOR.build({lang: 'en'});
    const spanish = GENERATOR.build({lang: 'es'});
    assert.ok(!/[\u0080-\uFFFF]/.test(english), 'English script has non-ASCII characters');
    assert.ok(/Uso: bash scripter-lint\.sh/.test(spanish) && !/Uso: bash/.test(english));
    assert.ok(/Usage: bash scripter-lint\.sh/.test(english) && !/Usage: bash/.test(spanish));
  });

  await test('the language defaults to the interface language and only es and en are accepted', () => {
    assert.ok(GENERATOR.build().includes('generated by LinuxMint Scripter (en)'));
    assert.ok(GENERATOR.build({lang: 'fr'}).includes('(en)'));
    GENERATOR.ctx.uiLang = 'es';
    assert.ok(GENERATOR.build().includes('(es)'));
    GENERATOR.ctx.uiLang = 'en';
    assert.ok(GENERATOR.build({lang: 'en'}).includes('(en)'));
  });

  /* ===================== pins ===================== */
  await test('production pins: the four SHA-256 values, versions and members are the verified ones', () => {
    const table = {};
    for(const tool of GENERATOR.tools) for(const [arch, p] of Object.entries(tool.platforms)) table[`${tool.id} ${tool.version} ${arch}`] = [p.sha256, p.member, tool.compression];
    assert.deepEqual(table, {
      'shellcheck 0.11.0 x86_64': ['8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198', 'shellcheck-v0.11.0/shellcheck', 'xz'],
      'shellcheck 0.11.0 aarch64': ['12b331c1d2db6b9eb13cfca64306b1b157a86eb69db83023e261eaa7e7c14588', 'shellcheck-v0.11.0/shellcheck', 'xz'],
      'ruff 0.17.4 x86_64': ['3ab2b34aeacdbc1ea5c529cdbda3e05792633d587228123fd09f3b5a0facb27a', 'ruff-x86_64-unknown-linux-gnu/ruff', 'gz'],
      'ruff 0.17.4 aarch64': ['b939676db4532f748dc38c41361a29260f18b3e24a787d46d9278e449c25c2cf', 'ruff-aarch64-unknown-linux-gnu/ruff', 'gz']
    });
    for(const tool of GENERATOR.tools) for(const p of Object.values(tool.platforms)){
      assert.ok(p.path.includes(tool.version), `${tool.id}: the version is part of the release path`);
    }
  });

  await test('production pins: ShellCheck has the same SHA-256 as the one the CI workflow installs', () => {
    const workflow = fs.readFileSync(path.join(H.ROOT, '.github', 'workflows', 'quality.yml'), 'utf8');
    const ci = /SHELLCHECK_SHA256:\s*([0-9a-f]{64})/.exec(workflow);
    assert.ok(ci, 'quality.yml no longer pins SHELLCHECK_SHA256');
    const shellcheck = GENERATOR.tools.find(t => t.id === 'shellcheck');
    assert.equal(shellcheck.platforms.x86_64.sha256, ci[1]);
    assert.ok(workflow.includes(`shellcheck-v${shellcheck.version}`) || workflow.includes(shellcheck.version), 'quality.yml installs another ShellCheck version');
  });

  await test('lintPinRows refuses anything that is not plainly a name, a path or a hash', () => {
    const good = GENERATOR.tools;
    assert.equal(GENERATOR.pinRows(good).length, 4);
    const hostile = [
      t => { t.id = 'shell check'; },
      t => { t.id = "x'; touch /tmp/pwned; '"; },
      t => { t.version = '1.0;reboot'; },
      t => { t.version = '1.x'; },
      t => { t.compression = 'zip'; },
      t => { t.platforms.x86_64.path = 'a/../b'; },
      t => { t.platforms.x86_64.path = '/abs/path'; },
      t => { t.platforms.x86_64.path = 'a b/c'; },
      t => { t.platforms.x86_64.path = 'a$(id)/c'; },
      t => { t.platforms.x86_64.path = 'a\nb'; },
      t => { t.platforms.x86_64.member = '../../etc/passwd'; },
      t => { t.platforms.x86_64.member = '`id`'; },
      t => { t.platforms.x86_64.sha256 = 'ABCDEF'.repeat(11).slice(0, 64); },
      t => { t.platforms.x86_64.sha256 = '0'.repeat(63); },
      t => { t.platforms.riscv64 = t.platforms.x86_64; }
    ];
    for(const mutate of hostile){
      const copy = JSON.parse(JSON.stringify(good));
      mutate(copy[0]);
      assert.throws(() => GENERATOR.pinRows(copy), /Invalid lint pin/, mutate.toString());
    }
  });

  await test('--print-pins lists exactly the pinned table and the mirror in use, and nothing from the environment changes it', async () => {
    const sandbox = fresh('pins');
    const script = scriptFile();
    const listed = await run(script, ['--print-pins'], {env: baseEnv(sandbox)});
    assert.equal(listed.code, 0);
    const expected = [];
    for(const tool of GENERATOR.tools) for(const [arch, p] of Object.entries(tool.platforms)) expected.push(`${tool.id} ${tool.version} ${arch} ${p.sha256} https://github.com/${p.path}`);
    assert.deepEqual(listed.stdout.trim().split('\n'), expected);
    const mirrored = await run(script, ['--mirror', 'https://mirror.example/base/', '--print-pins'], {env: baseEnv(sandbox)});
    assert.ok(mirrored.stdout.split('\n')[0].endsWith(' https://mirror.example/base/' + GENERATOR.tools[0].platforms.x86_64.path), mirrored.stdout);
    const hijack = await run(script, ['--print-pins'], {env: baseEnv(sandbox, {PINS: 'evil|x86_64|1.0|a|b|c|xz', DEFAULT_MIRROR: 'https://evil.example', opt_mirror: 'https://evil.example', M_ERR_BASH: 'x'})});
    assert.equal(hijack.stdout, listed.stdout, 'the environment must not change what the script downloads');
  });

  await test('a test table replaces the production one only through the generator', async () => {
    const sandbox = fresh('pins-test');
    const archives = stubArchives();
    const script = scriptFile({pins: pinsFor(archives)});
    const listed = await run(script, ['--mirror', 'http://127.0.0.1:1', '--print-pins'], {env: baseEnv(sandbox)});
    assert.ok(listed.stdout.includes(archives.shellcheck.sha256) && listed.stdout.includes(archives.ruff.sha256));
    assert.ok(!listed.stdout.includes(GENERATOR.tools[0].platforms.x86_64.sha256));
    assert.ok(!fs.readFileSync(script, 'utf8').includes('8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198'));
  });

  /* ===================== download, SHA-256 and cache (fake release server) ===================== */
  async function lab(archives, opts){
    const o = opts || {};
    const server = await startServer();
    const sandbox = fresh('dl');
    for(const a of Object.values(archives)) if(o.serve !== false) server.serve(a);
    const script = scriptFile({pins: o.pins || pinsFor(archives)});
    const cache = path.join(sandbox, 'cache');
    const env = baseEnv(sandbox, o.env);
    const lint = (args, extra) => run(script, [...args], Object.assign({env, cwd: sandbox}, extra));
    const common = ['--mirror', server.url, '--install-dir', cache];
    return {server, sandbox, script, cache, env, lint, common, tmp: env.TMPDIR,
      check: (more, extra) => lint(['--check', ...common, ...(more || [])], extra),
      done: () => server.close()};
  }
  const cached = (L, tool, version) => path.join(L.cache, tool, version, tool);
  const noScratch = L => assert.deepEqual(leftovers(L.tmp), [], 'the runner left scratch folders in TMPDIR');
  const noPartial = L => assert.deepEqual(allFiles(L.cache).filter(f => f.includes('.dl.')), [], 'a partial download was left in the cache');

  if(!HAVE.tar || !HAVE.xz || !(HAVE.curl || HAVE.wget)){
    skip('download group', 'needs tar, xz and curl or wget');
  } else {
    await test('download: --check fetches each pinned archive once, verifies it, installs it and reports where it came from', async () => {
      const archives = stubArchives();
      const L = await lab(archives);
      try{
        const first = await L.check();
        assert.equal(first.code, 0, first.stderr);
        assert.deepEqual([...L.server.hits].sort(), ['/' + archives.ruff.path, '/' + archives.shellcheck.path].sort());
        assert.match(first.stdout, /ShellCheck 0\.11\.0 ready \(downloaded\)/);
        assert.match(first.stdout, /Ruff 0\.17\.4 ready \(downloaded\)/);
        assert.match(first.stderr, /Downloading ShellCheck 0\.11\.0 from http:\/\/127\.0\.0\.1:\d+\/fake\/shellcheck\//);
        for(const [tool, version] of [['shellcheck', '0.11.0'], ['ruff', '0.17.4']]){
          const file = cached(L, tool, version);
          assert.equal(fs.statSync(file).mode & 0o777, 0o755, `${tool}: mode`);
          assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
          assert.equal(fs.statSync(path.dirname(file)).mode & 0o022, 0, `${tool}: folder must not be writable by group or others`);
        }
        assert.deepEqual(allFiles(L.cache).map(f => path.relative(L.cache, f)).sort(), ['ruff/0.17.4/ruff', 'shellcheck/0.11.0/shellcheck']);
        noPartial(L); noScratch(L);
        const before = L.server.hits.length;
        const second = await L.check(['--offline']);
        assert.equal(second.code, 0, second.stderr);
        assert.equal(L.server.hits.length, before, 'a populated cache must not touch the network');
        assert.match(second.stdout, /ShellCheck 0\.11\.0 ready \(cache\)/);
        assert.equal(second.stderr, '');
      } finally { await L.done(); }
    });

    await test('download: --lang limits what --check fetches to the tool of that language', async () => {
      const archives = stubArchives();
      const L = await lab(archives);
      try{
        assert.equal((await L.check(['--lang', 'python'])).code, 0);
        assert.deepEqual(L.server.hits, ['/' + archives.ruff.path]);
        assert.equal((await L.check(['--lang', 'sh'])).code, 0);
        assert.deepEqual(L.server.hits, ['/' + archives.ruff.path, '/' + archives.shellcheck.path]);
      } finally { await L.done(); }
    });

    await test('--offline without a cache exits 3, says why, offers the distribution command and never connects', async () => {
      const archives = stubArchives();
      const L = await lab(archives);
      try{
        const r = await L.check(['--offline']);
        assert.equal(r.code, 3);
        assert.match(r.stderr, /ShellCheck 0\.11\.0 is not in the cache and --offline forbids downloading it/);
        assert.match(r.stderr, /Install it with: sudo apt install shellcheck \(then use --use-system\)/);
        assert.match(r.stderr, /Ruff 0\.17\.4 is not in the cache/);
        assert.deepEqual(L.server.hits, []);
        assert.equal(r.stdout, '');
        assert.deepEqual(allFiles(L.cache), []);
        noScratch(L);
      } finally { await L.done(); }
    });

    await test('a download whose SHA-256 differs is neither extracted nor run, is deleted, and exits 3', async () => {
      const good = stubArchives();
      const marker = path.join(WORK, `pwned-${++counter}`);
      const evil = {
        shellcheck: makeArchive('shellcheck', {member: good.shellcheck.member, version: '0.11.0', compression: 'xz',
          body: `#!/bin/sh\ntouch '${marker}'\ncase "$1" in --version) echo 'version: 0.11.0';; esac\n`}),
        ruff: makeArchive('ruff', {member: good.ruff.member, version: '0.17.4', compression: 'gz', body: `#!/bin/sh\ntouch '${marker}'\necho 'ruff 0.17.4'\n`})
      };
      const L = await lab(good, {serve: false});
      try{
        L.server.serve(good.shellcheck, evil.shellcheck.bytes);
        L.server.serve(good.ruff, evil.ruff.bytes);
        const r = await L.check();
        assert.equal(r.code, 3, r.stderr);
        assert.ok(r.stderr.includes(`ShellCheck: the SHA-256 of the download does not match the pinned one (expected ${good.shellcheck.sha256}, got ${evil.shellcheck.sha256}); nothing was extracted or run`), r.stderr);
        assert.ok(r.stderr.includes(`expected ${good.ruff.sha256}, got ${evil.ruff.sha256}`), r.stderr);
        assert.equal(fs.existsSync(marker), false, 'the downloaded code ran');
        assert.deepEqual(allFiles(L.cache), [], 'nothing from the bad download may stay in the cache');
        noScratch(L);
        const spanish = scriptFile({lang: 'es', pins: pinsFor(good)});
        const es = await run(spanish, ['--check', ...L.common], {env: L.env, cwd: L.sandbox});
        assert.equal(es.code, 3);
        assert.match(es.stderr, /no coincide con el fijado .* no se extrajo ni se ejecut/);
      } finally { await L.done(); }
    });

    await test('download failures (404) exit 3 with the address; the runner keeps going with the other tool', async () => {
      const archives = stubArchives();
      const L = await lab(archives, {serve: false});
      try{
        L.server.serve(archives.ruff);
        const r = await L.check();
        assert.equal(r.code, 3);
        assert.match(r.stderr, /Could not download ShellCheck 0\.11\.0 from http:\/\/127\.0\.0\.1:\d+\/fake\/shellcheck\//);
        assert.match(r.stdout, /Ruff 0\.17\.4 ready \(downloaded\)/, 'Ruff must still be prepared');
        assert.equal(fs.existsSync(cached(L, 'shellcheck', '0.11.0')), false);
        noPartial(L); noScratch(L);
      } finally { await L.done(); }
    });

    await test('a binary that reports another version (even one that merely contains the right digits) is discarded', async () => {
      for(const reported of ['9.9.9', '10.11.0', '0.11.0.1', '']){
        const good = stubArchives();
        const archives = {
          shellcheck: makeArchive('shellcheck', {member: good.shellcheck.member, version: '0.11.0', compression: 'xz',
            body: reported ? stubBody(reported, 'shellcheck') : '#!/bin/sh\nexit 0\n'}),
          ruff: good.ruff
        };
        const L = await lab(archives);
        try{
          const r = await L.check(['--lang', 'bash']);
          assert.equal(r.code, 3, `reported "${reported}": ${r.stderr}`);
          assert.match(r.stderr, /The downloaded ShellCheck does not report version 0\.11\.0; it was discarded/);
          assert.equal(fs.existsSync(cached(L, 'shellcheck', '0.11.0')), false);
          noPartial(L); noScratch(L);
        } finally { await L.done(); }
      }
    });

    await test('an archive without the expected member exits 3 and installs nothing', async () => {
      const good = stubArchives();
      const wrong = makeArchive('shellcheck', {member: 'something-else/shellcheck', body: stubBody('0.11.0', 'shellcheck'), version: '0.11.0', compression: 'xz'});
      const pins = pinsFor({shellcheck: wrong, ruff: good.ruff});
      pins[0].platforms.x86_64.member = 'shellcheck-v0.11.0/shellcheck';
      pins[0].platforms.aarch64.member = 'shellcheck-v0.11.0/shellcheck';
      const L = await lab({shellcheck: wrong, ruff: good.ruff}, {pins});
      try{
        const r = await L.check(['--lang', 'bash']);
        assert.equal(r.code, 3);
        assert.match(r.stderr, /Could not extract shellcheck-v0\.11\.0\/shellcheck|Could not extract ShellCheck from the downloaded archive/);
        assert.deepEqual(allFiles(L.cache), []);
        noScratch(L);
      } finally { await L.done(); }
    });

    await test('the cache is only trusted when it is the pinned version, a regular file and not writable by anyone else', async () => {
      const archives = stubArchives();
      const cases = {
        'another version': file => { write(file, stubBody('0.10.0', 'shellcheck'), 0o755); },
        'group-writable file': file => { write(file, stubBody('0.11.0', 'shellcheck'), 0o775); },
        'world-writable folder': file => { write(file, stubBody('0.11.0', 'shellcheck'), 0o755); fs.chmodSync(path.dirname(file), 0o777); },
        'symbolic link': file => {
          const target = write(path.join(path.dirname(file), '..', 'real-target'), stubBody('0.11.0', 'shellcheck'), 0o755);
          fs.symlinkSync(target, file);
        },
        'not executable': file => { write(file, stubBody('0.11.0', 'shellcheck'), 0o644); }
      };
      // a file that belongs to someone else needs chown, which only root may do
      if(IS_ROOT) cases['file owned by another user'] = file => {
        write(file, stubBody('0.11.0', 'shellcheck'), 0o755);
        fs.chownSync(file, 65534, 65534);
      };
      for(const [label, plant] of Object.entries(cases)){
        const L = await lab(archives);
        try{
          fs.mkdirSync(path.dirname(cached(L, 'shellcheck', '0.11.0')), {recursive: true});
          plant(cached(L, 'shellcheck', '0.11.0'));
          const r = await L.check(['--lang', 'bash']);
          assert.equal(r.code, 0, `${label}: ${r.stderr}`);
          assert.match(r.stdout, /ShellCheck 0\.11\.0 ready \(downloaded\)/, `${label}: must be downloaded again`);
          assert.equal(L.server.hits.length, 1, label);
          const file = cached(L, 'shellcheck', '0.11.0');
          assert.equal(fs.lstatSync(file).isSymbolicLink(), false, label);
          assert.equal(fs.statSync(file).mode & 0o777, 0o755, label);
          assert.equal(fs.statSync(path.dirname(file)).mode & 0o022, 0, `${label}: folder`);
        } finally { await L.done(); }
      }
    });

    await test('platforms: other systems and architectures get an explanation, exit 3 and no download', async () => {
      const archives = stubArchives();
      for(const [os_, arch] of [['Linux', 'armv7l'], ['Linux', 'riscv64'], ['Darwin', 'arm64'], ['Darwin', 'x86_64']]){
        const L = await lab(archives);
        try{
          const fake = path.join(L.sandbox, 'fakebin');
          write(path.join(fake, 'uname'), `#!/bin/sh\ncase "$1" in -s) echo ${os_};; -m) echo ${arch};; *) echo ${os_};; esac\n`, 0o755);
          const r = await L.check(['--lang', 'bash'], {env: Object.assign({}, L.env, {PATH: `${fake}:${process.env.PATH}`})});
          assert.equal(r.code, 3, `${os_} ${arch}`);
          assert.ok(r.stderr.includes(`No pinned download for this platform (${os_} ${arch}). Install ShellCheck with your distribution and use --use-system`), r.stderr);
          assert.deepEqual(L.server.hits, [], `${os_} ${arch}`);
        } finally { await L.done(); }
      }
      for(const arch of ['arm64', 'amd64']){
        const L = await lab(archives);
        try{
          const fake = path.join(L.sandbox, 'fakebin');
          write(path.join(fake, 'uname'), `#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo ${arch};; *) echo Linux;; esac\n`, 0o755);
          const r = await L.check(['--lang', 'bash'], {env: Object.assign({}, L.env, {PATH: `${fake}:${process.env.PATH}`})});
          assert.equal(r.code, 0, `${arch} is an alias of a supported architecture: ${r.stderr}`);
        } finally { await L.done(); }
      }
    });

    await test('missing commands: no curl or wget, or no tar, exit 3 with a clear message and no request', async () => {
      const archives = stubArchives();
      const needed = ['uname', 'mktemp', 'mkdir', 'rm', 'chmod', 'mv', 'find', 'sort', 'grep', 'stat', 'readlink', 'head', 'tr', 'cut', 'sed', 'sha256sum', 'tar', 'xz', 'gzip', 'cat', 'dirname', 'basename'];
      const bin = (L, omit, extra) => {
        const dir = path.join(L.sandbox, 'minbin-' + (++counter));
        fs.mkdirSync(dir, {recursive: true});
        for(const name of needed.concat(extra || [])){
          const real = which(name);
          if(real && !omit.includes(name)) fs.symlinkSync(real, path.join(dir, name));
        }
        return dir;
      };
      let L = await lab(archives);
      try{
        const r = await L.check(['--lang', 'bash'], {env: Object.assign({}, L.env, {PATH: bin(L, ['curl', 'wget'])})});
        assert.equal(r.code, 3);
        assert.match(r.stderr, /Neither curl nor wget is installed; one of them is needed to download the tools/);
        assert.deepEqual(L.server.hits, []);
      } finally { await L.done(); }
      L = await lab(archives);
      try{
        const r = await L.check(['--lang', 'bash'], {env: Object.assign({}, L.env, {PATH: bin(L, ['tar'], ['curl', 'wget'])})});
        assert.equal(r.code, 3);
        assert.match(r.stderr, /Missing command: tar/);
        assert.deepEqual(L.server.hits, []);
      } finally { await L.done(); }
      if(HAVE.wget){
        L = await lab(archives);
        try{
          const r = await L.check(['--lang', 'bash'], {env: Object.assign({}, L.env, {PATH: bin(L, ['curl'], ['wget'])})});
          assert.equal(r.code, 0, `wget alone must be enough: ${r.stderr}`);
          assert.equal(L.server.hits.length, 1);
        } finally { await L.done(); }
      } else skip('wget-only download', 'wget not installed');
    });

    await test('cache location: --install-dir, XDG_CACHE_HOME, then HOME; without any of them exit 3', async () => {
      const archives = stubArchives();
      const L = await lab(archives);
      try{
        const xdg = path.join(L.sandbox, 'xdg');
        const viaXdg = await L.lint(['--check', '--mirror', L.server.url, '--lang', 'bash'], {env: Object.assign({}, L.env, {XDG_CACHE_HOME: xdg})});
        assert.equal(viaXdg.code, 0, viaXdg.stderr);
        assert.ok(fs.existsSync(path.join(xdg, 'linuxmint-scripter', 'tools', 'shellcheck', '0.11.0', 'shellcheck')));
        const viaHome = await L.lint(['--check', '--mirror', L.server.url, '--lang', 'bash'], {});
        assert.equal(viaHome.code, 0, viaHome.stderr);
        assert.ok(fs.existsSync(path.join(L.env.HOME, '.cache', 'linuxmint-scripter', 'tools', 'shellcheck', '0.11.0', 'shellcheck')));
        const slash = await L.lint(['--check', '--mirror', L.server.url + '/', '--install-dir', L.cache + '//', '--lang', 'bash'], {});
        assert.equal(slash.code, 0, slash.stderr);
        assert.ok(fs.existsSync(cached(L, 'shellcheck', '0.11.0')), 'trailing slashes of the folder and of the mirror are removed');
        const bare = {PATH: process.env.PATH, TMPDIR: L.env.TMPDIR, LC_ALL: 'C.UTF-8'};
        const none = await L.lint(['--check', '--mirror', L.server.url, '--lang', 'bash'], {env: bare});
        assert.equal(none.code, 3);
        assert.match(none.stderr, /No cache folder: neither XDG_CACHE_HOME nor HOME is set\. Use --install-dir/);
      } finally { await L.done(); }
    });

    if(!CAN_DROP || process.platform === 'win32'){
      skip('read-only cache folder', 'running as root and setpriv is not available');
    } else {
      await test('a cache folder that cannot be written exits 3 and writes nothing elsewhere', async () => {
        const archives = stubArchives();
        const L = await lab(archives);
        try{
          const locked = path.join(L.sandbox, 'locked');
          fs.mkdirSync(locked);
          openUp(L.sandbox);
          fs.chmodSync(locked, 0o555);
          const r = await L.lint(['--check', '--mirror', L.server.url, '--install-dir', path.join(locked, 'cache'), '--lang', 'bash'], {unprivileged: true});
          fs.chmodSync(locked, 0o755);
          assert.equal(r.code, 3);
          assert.match(r.stderr, /Cannot write to the cache folder: /);
          assert.deepEqual(L.server.hits, []);
          assert.deepEqual(allFiles(locked), []);
        } finally { await L.done(); }
      });
    }

    await test('--use-system takes a tool from PATH only when asked (and says when it is another version)', async () => {
      const archives = stubArchives();
      const L = await lab(archives);
      try{
        const bin = path.join(L.sandbox, 'sysbin');
        write(path.join(bin, 'shellcheck'), stubBody('0.9.0', 'shellcheck'), 0o755);
        const env = Object.assign({}, L.env, {PATH: `${bin}:${process.env.PATH}`});
        const without = await L.check(['--offline', '--lang', 'bash'], {env});
        assert.equal(without.code, 3, 'a PATH tool of another version must be ignored without --use-system');
        const used = await L.check(['--offline', '--use-system', '--lang', 'bash'], {env});
        assert.equal(used.code, 0, used.stderr);
        assert.match(used.stdout, /ShellCheck 0\.9\.0 ready \(system\)/, 'the REAL version is shown, not the pinned one');
        assert.match(used.stderr, /Using the system tool ShellCheck, version: 0\.9\.0 \(pinned version: 0\.11\.0\)/);
        assert.deepEqual(L.server.hits, []);
        write(path.join(bin, 'shellcheck'), stubBody('0.11.0', 'shellcheck'), 0o755);
        const same = await L.check(['--offline', '--use-system', '--lang', 'bash'], {env});
        assert.equal(same.stderr, '', 'the pinned version in PATH needs no warning');
      } finally { await L.done(); }
    });

    await test('SIGTERM during a download stops the runner (143) and removes its scratch files', async () => {
      const archives = stubArchives();
      const L = await lab(archives, {serve: false});
      try{
        L.server.routes.set('/' + archives.shellcheck.path, {hang: true});
        const waiting = L.check(['--lang', 'bash'], {group: true, onStart: child => {
          const poll = setInterval(() => {
            if(L.server.hits.length){ clearInterval(poll); try{ process.kill(-child.pid, 'SIGTERM'); }catch(e){ /* gone */ } }
          }, 50);
        }});
        const r = await waiting;
        assert.equal(r.code, 143, `${r.code} ${r.signal} ${r.stderr}`);
        noScratch(L); noPartial(L);
        assert.deepEqual(allFiles(L.cache), []);
      } finally { await L.done(); }
    });
  }

  /* ===================== what the runner asks of the tools (recording stubs, no real tool needed) ===================== */
  const STUB_TOOL = `#!/bin/bash
# Test double of ShellCheck and Ruff: records argv and the options variable, answers like a clean run.
{ printf '\\001'; printf '%s\\0' "$(basename "$0")" "$@"; printf '%s\\0' "OPTS=\${SHELLCHECK_OPTS-<unset>}"; printf '\\002'; } >> "$LINT_STUB_LOG"
case "$(basename "$0"):$1" in
  shellcheck:--version) printf 'ShellCheck - shell script analysis tool\\nversion: 0.11.0\\n'; exit 0 ;;
  ruff:--version) echo 'ruff 0.17.4'; exit 0 ;;
  *) [ -z "\${LINT_STUB_FAIL:-}" ] || { echo 'stub failure' >&2; exit "$LINT_STUB_FAIL"; } ;;
esac
case "$(basename "$0"):$1" in
  shellcheck:*) case " $* " in *' json '*) echo '[]' ;; esac ;;
  *) ;;
esac
exit 0
`;
  /* A sandbox with a working folder, the stubs first in PATH and every run offline with --use-system. */
  function stubLab(files){
    const sandbox = fresh('stub');
    const work = path.join(sandbox, 'work');
    fs.mkdirSync(work, {recursive: true});
    for(const [rel, spec] of Object.entries(files || {})){
      const content = typeof spec === 'string' ? spec : spec.content;
      write(path.join(work, rel), content, typeof spec === 'string' ? 0 : spec.mode || 0);
    }
    const bin = path.join(sandbox, 'stubbin');
    write(path.join(bin, 'shellcheck'), STUB_TOOL, 0o755);
    write(path.join(bin, 'ruff'), STUB_TOOL, 0o755);
    const log = path.join(sandbox, 'calls.log');
    fs.writeFileSync(log, '');
    const script = scriptFile();
    const env = baseEnv(sandbox, {PATH: `${bin}:${process.env.PATH}`, LINT_STUB_LOG: log});
    const calls = () => fs.readFileSync(log, 'utf8').split('\x01').slice(1).map(chunk => chunk.split('\x02')[0].split('\0').slice(0, -1))
      .filter(argv => argv[1] !== '--version');
    return {
      sandbox, work, env, script, calls,
      go: (args, extra) => run(script, ['--use-system', '--offline', '--install-dir', path.join(sandbox, 'cache'), ...args], Object.assign({cwd: work, env}, extra))
    };
  }

  await test('shell dialect: --shell, then --lang, then the shebang (through env, with its options), then the extension, then bash', async () => {
    const files = {
      'plain.sh': '#!/bin/sh\n:\n', 'a.bash': ':\n', 'b.dash': ':\n', 'c.ksh': ':\n', 'd.bats': ':\n',
      'noext-sh': '#!/bin/sh\n:\n', 'noext-env-dash': '#!/usr/bin/env dash\n:\n', 'noext-env-s': '#!/usr/bin/env -S bash -e\n:\n',
      'noext-ksh': '#! /bin/ksh -p\n:\n', 'noext-busybox': '#!/bin/busybox sh\n:\n', 'noext-var': '#!/usr/bin/env FOO=1 sh\n:\n',
      'directive.sh': '# shellcheck shell=dash\n:\n', 'directive2.sh': '# shellcheck disable=SC2034 shell=ksh\n:\n',
      'nobang.sh': ':\n'
    };
    const expected = {
      'plain.sh': 'sh', 'a.bash': 'bash', 'b.dash': 'dash', 'c.ksh': 'ksh', 'd.bats': 'bash',
      'noext-sh': 'sh', 'noext-env-dash': 'dash', 'noext-env-s': 'bash', 'noext-ksh': 'ksh', 'noext-busybox': 'busybox', 'noext-var': 'sh',
      'directive.sh': null, 'directive2.sh': null, 'nobang.sh': 'bash'
    };
    const L = stubLab(files);
    const r = await L.go(Object.keys(files));
    assert.equal(r.code, 0, r.stderr);
    const seen = {};
    for(const argv of L.calls()){
      assert.equal(argv[0], 'shellcheck');
      const file = argv[argv.indexOf('--') + 1];
      seen[file] = argv.includes('-s') ? argv[argv.indexOf('-s') + 1] : null;
    }
    assert.deepEqual(seen, expected);
    const forced = stubLab({'x.sh': '#!/bin/bash\n:\n', 'y': '#!/bin/dash\n:\n'});
    assert.equal((await forced.go(['--shell', 'ksh', 'x.sh', 'y'])).code, 0);
    assert.deepEqual(forced.calls().map(a => a[a.indexOf('-s') + 1]), ['ksh', 'ksh']);
    const lang = stubLab({'x.sh': '#!/bin/bash\n:\n', 'y': '#!/bin/dash\n:\n'});
    assert.equal((await lang.go(['--lang', 'sh', 'x.sh', 'y'])).code, 0);
    assert.deepEqual(lang.calls().map(a => a[a.indexOf('-s') + 1]), ['sh', 'sh']);
    const langBash = stubLab({'x.sh': '#!/bin/sh\n:\n'});
    assert.equal((await langBash.go(['--lang', 'bash', 'x.sh'])).code, 0);
    assert.equal(langBash.calls()[0][langBash.calls()[0].indexOf('-s') + 1], 'bash');
  });

  await test('language: extension, then shebang; a file of no known language is bad input unless --lang names it', async () => {
    const L = stubLab({
      'a.py': 'x = 1\n', 'b.pyi': 'x: int\n', 'c.pyw': 'x = 1\n', 'noext-py': '#!/usr/bin/env python3\n', 'noext-pypy': '#!/usr/bin/pypy3\n', 'noext-py2': '#!/usr/bin/python2.7 -u\n',
      'script.sh': ':\n', 'noext-bash': '#!/usr/bin/env bash\n', 'notes.txt': 'plain text\n', 'noext-text': 'plain text\n', 'noext-tcl': '#!/usr/bin/tclsh\n'
    });
    const ok = await L.go(['a.py', 'b.pyi', 'c.pyw', 'noext-py', 'noext-pypy', 'noext-py2', 'script.sh', 'noext-bash']);
    assert.equal(ok.code, 0, ok.stderr);
    const tools = {};
    for(const argv of L.calls()) tools[argv[argv.indexOf('--') + 1]] = argv[0];
    assert.deepEqual(tools, {'a.py': 'ruff', 'b.pyi': 'ruff', 'c.pyw': 'ruff', 'noext-py': 'ruff', 'noext-pypy': 'ruff', 'noext-py2': 'ruff', 'script.sh': 'shellcheck', 'noext-bash': 'shellcheck'});
    for(const unknown of ['notes.txt', 'noext-text', 'noext-tcl', 'noext-luajit']){
      const bad = stubLab({[unknown]: unknown === 'noext-luajit' ? '#!/usr/bin/env luajit\n' : '#!/usr/bin/tclsh\n'});
      const r = await bad.go([unknown]);
      assert.equal(r.code, 2, unknown);
      assert.ok(r.stderr.includes(`Cannot tell the language of ${unknown}; use --lang`), r.stderr);
      assert.deepEqual(bad.calls(), [], 'no tool may run on a file of unknown language');
    }
    const forced = stubLab({'notes.txt': 'x = 1\n'});
    assert.equal((await forced.go(['--lang', 'python', 'notes.txt'])).code, 0);
    assert.equal(forced.calls()[0][0], 'ruff');
  });

  await test('Ruff gets a fixed, read-only rule set; --project-config hands the choice to the project', async () => {
    const L = stubLab({'a.py': 'x = 1\n'});
    assert.equal((await L.go(['a.py'])).code, 0);
    assert.deepEqual(L.calls()[0], ['ruff', 'check', '--no-cache', '--no-fix', '--isolated', '--select', 'E4,E7,E9,F', '--output-format', 'concise', '--', 'a.py', 'OPTS=<unset>']);
    const P = stubLab({'a.py': 'x = 1\n'});
    assert.equal((await P.go(['--project-config', 'a.py'])).code, 0);
    assert.deepEqual(P.calls()[0], ['ruff', 'check', '--no-cache', '--no-fix', '--output-format', 'concise', '--', 'a.py', 'OPTS=<unset>']);
    for(const argv of [...L.calls(), ...P.calls()]){
      assert.ok(!argv.some(a => /^--(?:fix|unsafe-fixes|fix-only|add-noqa|watch|exit-zero|config)\b/.test(a)), `a forbidden option reached Ruff: ${argv}`);
    }
  });

  await test('ShellCheck gets --norc and no SHELLCHECK_OPTS unless --project-config; --severity is passed through', async () => {
    const polluted = {SHELLCHECK_OPTS: '-e SC2086'};
    const L = stubLab({'a.sh': ':\n'});
    L.env.SHELLCHECK_OPTS = polluted.SHELLCHECK_OPTS;
    assert.equal((await L.go(['a.sh'])).code, 0);
    assert.deepEqual(L.calls()[0], ['shellcheck', '-S', 'style', '--norc', '-s', 'bash', '-f', 'json', '--', 'a.sh', 'OPTS=<unset>']);
    const P = stubLab({'a.sh': ':\n'});
    P.env.SHELLCHECK_OPTS = polluted.SHELLCHECK_OPTS;
    assert.equal((await P.go(['--project-config', '--severity', 'warning', 'a.sh'])).code, 0);
    assert.deepEqual(P.calls()[0], ['shellcheck', '-S', 'warning', '-s', 'bash', '-f', 'json', '--', 'a.sh', 'OPTS=-e SC2086']);
    for(const level of ['error', 'warning', 'info', 'style']){
      const S = stubLab({'a.sh': ':\n'});
      assert.equal((await S.go(['--severity=' + level, 'a.sh'])).code, 0);
      assert.equal(S.calls()[0][2], level);
    }
  });

  await test('folders: only scripts, sorted, without .git, node_modules, .venv, venv or __pycache__; explicit files always; each file once', async () => {
    const L = stubLab({
      'proj/b.sh': ':\n', 'proj/a.py': 'x = 1\n', 'proj/z/deep.bash': ':\n', 'proj/run': '#!/usr/bin/env bash\n:\n', 'proj/README.md': '# text\n', 'proj/data.json': '{}\n',
      'proj/tool': '#!/usr/bin/env python3\n', 'proj/noext-text': 'hello\n', 'proj/.git/hook.sh': ':\n', 'proj/node_modules/pkg/x.sh': ':\n',
      'proj/.venv/bin/x.py': 'x = 1\n', 'proj/venv/y.py': 'x = 1\n', 'proj/__pycache__/z.py': 'x = 1\n', 'proj/sub/.git/c.sh': ':\n', 'proj/Makefile': 'all:\n'
    });
    fs.symlinkSync(path.join(L.work, 'proj', 'b.sh'), path.join(L.work, 'proj', 'link.sh'));
    const r = await L.go(['proj']);
    assert.equal(r.code, 0, r.stderr);
    const seen = L.calls().map(a => a[a.indexOf('--') + 1]);
    assert.deepEqual(seen, ['proj/a.py', 'proj/b.sh', 'proj/run', 'proj/tool', 'proj/z/deep.bash']);
    const again = stubLab({'p/a.sh': ':\n', 'p/node_modules/x.sh': ':\n', 'p/note.txt': '#!/bin/bash\n'});
    const twice = await again.go(['p', 'p/a.sh', './p//a.sh', 'p/node_modules/x.sh', 'p/note.txt', 'p/']);
    assert.equal(twice.code, 0, twice.stderr);
    assert.deepEqual(again.calls().map(a => a[a.indexOf('--') + 1]).sort(), ['p/a.sh', 'p/node_modules/x.sh', 'p/note.txt']);
    const python = stubLab({'q/a.py': 'x = 1\n', 'q/b.sh': ':\n'});
    assert.equal((await python.go(['--lang', 'python', 'q'])).code, 0);
    assert.deepEqual(python.calls().map(a => a[0]), ['ruff']);
    const shell = stubLab({'q/a.py': 'x = 1\n', 'q/b.sh': ':\n'});
    assert.equal((await shell.go(['--lang', 'sh', 'q'])).code, 0);
    assert.deepEqual(shell.calls().map(a => a[0]), ['shellcheck']);
  });

  await test('hostile names: spaces, quotes, newlines, semicolons, $(), a leading dash and an empty path are plain data', async () => {
    const names = ['a b.sh', "it's.sh", 'q"d.sh', 'semi;colon.sh', '$(touch PWNED).sh', '`touch PWNED`.sh', 'nl\nname.sh', 'tab\tname.sh', 'star*.sh', '-dash.sh', '--help.sh', 'é漢字.sh', 'p y\n,:x.py'];
    const files = {};
    for(const n of names) files[n] = n.endsWith('.py') ? 'x = 1\n' : ':\n';
    const L = stubLab(files);
    const r = await L.go(['--', ...names]);
    assert.equal(r.code, 0, r.stderr);
    const seen = L.calls().map(a => a[a.indexOf('--') + 1]);
    assert.deepEqual(seen, names.map(n => n.startsWith('-') ? './' + n : n), 'each name must reach the tool as one argument, and a leading dash must not look like an option');
    assert.equal(fs.existsSync(path.join(L.work, 'PWNED')), false);
    assert.deepEqual(allFiles(L.sandbox).filter(f => f.endsWith('PWNED')), []);
    assert.ok(!/[\x00-\x08\x0b-\x1f]/.test(r.stdout), 'a control character in a name must not reach the summary');
    assert.match(r.stdout, /nl\?name\.sh: clean/);
    const walk = stubLab(files);
    const w = await walk.go(['.']);
    assert.equal(w.code, 0, w.stderr);
    assert.equal(walk.calls().length, names.length, 'a walk finds the same files');
    const empty = stubLab({'a.sh': ':\n'});
    const e = await empty.go(['']);
    assert.equal(e.code, 2);
    assert.deepEqual(empty.calls(), [], 'an empty path must not mean the current folder');
    assert.ok(e.stderr.includes('Not found: '));
  });

  await test('options: a value is required and validated; unknown options and no files exit 2 without touching a tool', async () => {
    const L = stubLab({'a.sh': ':\n'});
    const cases = [
      [[], /No files or folders given\. Try --help\./], [['--bogus', 'a.sh'], /Unknown option: --bogus/], [['-z', 'a.sh'], /Unknown option: -z/],
      [['--lang'], /Option --lang needs a value/], [['a.sh', '--format'], /Option --format needs a value/],
      [['--lang', 'cobol', 'a.sh'], /Invalid value for --lang: cobol \(expected: bash, sh, python, javascript, typescript, go, php, perl, ruby, rust, lua, c, cpp, java \(js, ts, py, pl, rb, rs, c\+\+\)\)/],
      [['--shell=zsh', 'a.sh'], /Invalid value for --shell: zsh/], [['--severity', 'loud', 'a.sh'], /Invalid value for --severity: loud/],
      [['--format=xml', 'a.sh'], /Invalid value for --format: xml/], [['--mirror', 'ftp://x', 'a.sh'], /Invalid value for --mirror: ftp:\/\/x/],
      [['--mirror', 'https://', 'a.sh'], /Invalid value for --mirror/], [['--install-dir', '', 'a.sh'], /Invalid value for --install-dir/],
      [['--check', '--bogus'], /Unknown option: --bogus/], [['--'], /No files or folders given/]
    ];
    for(const [args, pattern] of cases){
      const r = await L.go(args);
      assert.equal(r.code, 2, `${args.join(' ')} -> ${r.code} ${r.stderr}`);
      assert.match(r.stderr, pattern, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
    }
    assert.deepEqual(L.calls(), []);
    const quiet = await L.go(['-q', '--bogus']);
    assert.equal(quiet.code, 2);
    assert.equal(quiet.stdout + quiet.stderr, '');
    const help = await L.go(['--help']);
    assert.equal(help.code, 0);
    for(const option of ['--lang', '--shell', '--severity', '--format', '--project-config', '--check', '--use-system', '--offline', '--install-dir', '--mirror', '--print-pins', '--quiet', '--help']){
      assert.ok(help.stdout.includes(option), `--help does not mention ${option}`);
    }
    assert.match(help.stdout, /Exit codes: 0 clean, 1 findings, 2 bad usage or input, 3 tool unavailable or failed\./);
    const es = await run(scriptFile({lang: 'es'}), ['--help'], {env: L.env, cwd: L.work});
    assert.match(es.stdout, /Códigos de salida: 0 limpio, 1 hay hallazgos, 2 uso o entrada incorrectos, 3 herramienta no disponible o con error\./);
  });

  await test('a tool that fails on a file makes the run exit 3 (never a green 0) and says what it printed', async () => {
    for(const [name, file, args] of [['ShellCheck', 'a.sh', ['a.sh']], ['Ruff', 'a.py', ['a.py']]]){
      for(const code of ['2', '3', '127']){
        const L = stubLab({[file]: ':\n', 'ok.sh': ':\n'});
        L.env.LINT_STUB_FAIL = code;
        const r = await L.go(['--format', 'concise', ...args]);
        assert.equal(r.code, 3, `${name} exit ${code}: ${r.stdout} ${r.stderr}`);
        assert.ok(r.stderr.includes(`${name} failed on ${file} (exit code ${code})`), r.stderr);
        assert.ok(r.stderr.includes('    stub failure'), 'the first lines of the tool error are shown');
        assert.match(r.stdout, new RegExp(`${file.replace('.', '\\.')}: not analyzed \\(tool unavailable or failed\\)`));
        assert.match(r.stdout, /Files analyzed: 0, with findings: 0/);
      }
    }
    const one = stubLab({'a.sh': ':\n', 'b.py': 'x = 1\n'});
    one.env.LINT_STUB_FAIL = '2';
    const mixed = await one.go(['a.sh', 'b.py']);
    assert.equal(mixed.code, 3);
    assert.ok(mixed.stderr.includes('ShellCheck failed on a.sh') && mixed.stderr.includes('Ruff failed on b.py'), 'every failure is reported, not only the first');
    const quiet = stubLab({'a.sh': ':\n'});
    quiet.env.LINT_STUB_FAIL = '2';
    const q = await quiet.go(['-q', 'a.sh']);
    assert.equal(q.code, 3);
    assert.equal(q.stdout + q.stderr, '');
    const finding = stubLab({'a.sh': ':\n'});
    finding.env.LINT_STUB_FAIL = '1';
    const f = await finding.go(['a.sh']);
    assert.equal(f.code, 1, 'exit 1 of a tool is a finding even when its output cannot be counted');
    assert.match(f.stdout, /a\.sh: error 1, warning 0, info 0, style 0/);
  });

  if(!CAN_DROP){
    skip('unreadable files', 'running as root and setpriv is not available');
  } else {
    await test('an unreadable script (named or found in a folder) is bad input: exit 2, the rest is still analyzed', async () => {
      const L = stubLab({'ok.sh': ':\n', 'dir/locked.sh': ':\n', 'dir/fine.py': 'x = 1\n', 'named.sh': ':\n'});
      openUp(L.sandbox);
      fs.chmodSync(path.join(L.work, 'dir', 'locked.sh'), 0o000);
      fs.chmodSync(path.join(L.work, 'named.sh'), 0o000);
      const r = await L.go(['ok.sh', 'dir', 'named.sh'], {unprivileged: true});
      assert.equal(r.code, 2, r.stderr);
      assert.ok(r.stderr.includes('Cannot read: dir/locked.sh') && r.stderr.includes('Cannot read: named.sh'), r.stderr);
      assert.deepEqual(L.calls().map(a => a[a.indexOf('--') + 1]), ['ok.sh', 'dir/fine.py']);
      assert.ok(!/failed on/.test(r.stderr), 'the tool must not even be started on a file that cannot be read');
    });
  }

  /* ===================== real ShellCheck and Ruff ===================== */
  /* Every expectation about what a tool reports comes from running that tool directly (the oracle), so a new ShellCheck or Ruff
     cannot make these tests lie; the literal numbers are only asserted for the pinned ShellCheck 0.11.0. */
  const PINNED_SC = !!REAL.shellcheck && realVersion('shellcheck') === '0.11.0';
  const VERSION_NOTE = /^Using the system tool .*\n/gm;
  const quiet = text => text.replace(VERSION_NOTE, '');
  const SH = {
    dirty: '#!/usr/bin/env bash\nunused=1\nfile=$1\nrm $file\necho `date`\n',     // warning x2, info x1, style x2
    clean: '#!/usr/bin/env bash\nset -eu\nname=${1:-world}\nprintf \'%s\\n\' "hello $name"\n',
    info: '#!/bin/bash\necho $1\n',                                                // SC2086 (info) only
    style: '#!/bin/bash\nx=$(echo hi)\necho "$x"\n',                               // SC2116 (style) only
    error: '#!/bin/bash\nfor f in $(ls); do :; done\n',                            // SC2045 (error) + SC2034 (warning)
    broken: '#!/bin/bash\nif [ 1 = 1 ]; then\necho hi\n'                           // parse errors only
  };
  const PY = {
    dirty: 'import os\nimport sys\nx = 1\nprint(y)\n',                             // F401 x2, F821
    syntax: 'def f(:\n  pass\n',                                                   // two invalid-syntax findings
    clean: 'x = 1\nprint(x)\n'
  };
  function realLab(files){
    const sandbox = fresh('real');
    const work = path.join(sandbox, 'work');
    fs.mkdirSync(work, {recursive: true});
    for(const [rel, content] of Object.entries(files || {})) write(path.join(work, rel), content);
    const bin = path.join(sandbox, 'realbin');
    fs.mkdirSync(bin, {recursive: true});
    for(const tool of ['shellcheck', 'ruff']) if(REAL[tool]) fs.symlinkSync(path.resolve(REAL[tool]), path.join(bin, tool));
    const script = scriptFile();
    const env = baseEnv(sandbox, {PATH: `${bin}:${process.env.PATH}`});
    const base = ['--use-system', '--offline', '--install-dir', path.join(sandbox, 'cache')];
    return {sandbox, work, env, script, tmp: env.TMPDIR,
      go: (args, extra) => run(script, [...base, ...args], Object.assign({cwd: work, env}, extra))};
  }
  const levelsOf = items => { const n = {error: 0, warning: 0, info: 0, style: 0}; for(const i of items) n[i.level]++; return n; };
  const scLine = n => `error ${n.error}, warning ${n.warning}, info ${n.info}, style ${n.style}`;
  function scOracle(L, file, severity){
    const r = spawnSync(REAL.shellcheck, ['-S', severity || 'style', '--norc', '-s', 'bash', '-f', 'json', '--', file], {cwd: L.work, encoding: 'utf8', env: L.env});
    const items = JSON.parse(r.stdout || '[]');
    return {items, n: levelsOf(items), total: items.length};
  }
  function ruffOracle(L, file, extra){
    const r = spawnSync(REAL.ruff, ['check', '--no-cache', '--no-fix', ...(extra || ['--isolated', '--select', 'E4,E7,E9,F']), '--output-format', 'json', '--', file], {cwd: L.work, encoding: 'utf8', env: L.env});
    return JSON.parse(r.stdout || '[]');
  }
  const summaryOf = (format, r) => (format === 'json' || format === 'github') ? quiet(r.stderr) : r.stdout;
  const lines = text => text.split('\n').filter(Boolean);

  if(REAL.shellcheck){
    await test('ShellCheck: text, concise, github and json show the same findings and the same summary; machine formats keep stdout clean', async () => {
      const L = realLab({'dirty.sh': SH.dirty, 'clean.sh': SH.clean});
      const want = scOracle(L, 'dirty.sh');
      assert.ok(want.n.warning > 0 && want.n.info > 0 && want.n.style > 0, 'the fixture must hold warning, info and style findings');
      const summary = ['Summary:', `  dirty.sh: ${scLine(want.n)}`, '  clean.sh: clean', 'Files analyzed: 2, with findings: 1', `Findings: ${scLine(want.n)}, Ruff 0`].join('\n') + '\n';
      for(const format of ['text', 'concise', 'github', 'json']){
        const r = await L.go(['--format', format, 'dirty.sh', 'clean.sh']);
        assert.equal(r.code, 1, `${format}: ${r.stderr}`);
        assert.ok(summaryOf(format, r).includes(summary), `${format}: summary\n${summaryOf(format, r)}`);
        assert.equal(r.stdout.includes('Summary:'), format === 'text' || format === 'concise', `${format}: the summary is on the wrong stream`);
        assert.ok(!/\x1b\[/.test(r.stdout), `${format}: colour codes on a pipe`);
        const out = lines(r.stdout).filter(l => !/^(Summary:|  (dirty|clean)\.sh: |Files analyzed:|Findings:)/.test(l));
        if(format === 'text'){
          for(const i of want.items) assert.ok(r.stdout.includes(`SC${i.code} (${i.level})`), `text: SC${i.code}`);
        } else if(format === 'concise'){
          assert.equal(out.length, want.total, out.join('\n'));
          for(const l of out) assert.match(l, /^dirty\.sh:\d+:\d+: (error|warning|note): .* \[SC\d{4}\]$/);
          assert.deepEqual(out.map(l => /\[(SC\d{4})\]$/.exec(l)[1]).sort(), want.items.map(i => 'SC' + i.code).sort());
        } else if(format === 'github'){
          assert.equal(out.length, want.total, out.join('\n'));
          const command = {error: 'error', warning: 'warning', info: 'notice', style: 'notice'};
          const got = out.map(l => { const m = /^::(error|warning|notice) file=dirty\.sh,line=\d+,col=\d+,title=(SC\d{4})::.+$/.exec(l); assert.ok(m, l); return `${m[1]} ${m[2]}`; }).sort();
          assert.deepEqual(got, want.items.map(i => `${command[i.level]} SC${i.code}`).sort());
        } else {
          const parsed = JSON.parse(r.stdout);
          assert.ok(Array.isArray(parsed) && parsed.length === want.total);
          assert.deepEqual(parsed.map(i => `${i.level} ${i.code}`).sort(), want.items.map(i => `${i.level} ${i.code}`).sort());
          assert.ok(parsed.every(i => i.file === 'dirty.sh'));
        }
      }
      for(const format of ['text', 'concise', 'github', 'json']){
        const r = await L.go(['--format', format, 'clean.sh']);
        assert.equal(r.code, 0, `${format} clean: ${r.stderr}`);
        const body = lines(r.stdout).filter(l => !/^(Summary:|  clean\.sh: |Files analyzed:|Findings:)/.test(l));
        assert.deepEqual(body, format === 'json' ? ['[]'] : [], `${format} clean: nothing but the summary`);
      }
    });

    await test('ShellCheck counts: each severity is counted as ShellCheck gives it (info is not style), and --severity limits what is shown and counted', async () => {
      const L = realLab({'info.sh': SH.info, 'style.sh': SH.style, 'error.sh': SH.error, 'broken.sh': SH.broken, 'dirty.sh': SH.dirty});
      for(const file of ['info.sh', 'style.sh', 'error.sh', 'broken.sh', 'dirty.sh']){
        const want = scOracle(L, file);
        const r = await L.go(['--format', 'concise', file]);
        assert.equal(r.code, 1, `${file}: ${r.stdout}`);
        assert.ok(r.stdout.includes(`  ${file}: ${scLine(want.n)}\n`), `${file}: ${r.stdout}`);
        assert.ok(r.stdout.includes(`Findings: ${scLine(want.n)}, Ruff 0\n`));
      }
      if(PINNED_SC){
        const literal = {'info.sh': 'error 0, warning 0, info 1, style 0', 'style.sh': 'error 0, warning 0, info 0, style 1',
          'error.sh': 'error 1, warning 1, info 0, style 0', 'dirty.sh': 'error 0, warning 2, info 1, style 2'};
        for(const [file, line] of Object.entries(literal)){
          assert.ok((await L.go([file])).stdout.includes(`  ${file}: ${line}\n`), `${file}: ${line}`);
        }
        const parse = await L.go(['broken.sh']);
        assert.match(parse.stdout, /broken\.sh: error [1-9]\d*, warning 0, info 0, style 0/, 'parse errors are errors');
      }
      for(const severity of ['error', 'warning', 'info', 'style']){
        const r = await L.go(['--severity', severity, '--format', 'concise', 'dirty.sh', 'error.sh']);
        const a = scOracle(L, 'dirty.sh', severity);
        const b = scOracle(L, 'error.sh', severity);
        const dirty = a.total ? scLine(a.n) : 'clean';
        const failing = b.total ? scLine(b.n) : 'clean';
        assert.ok(r.stdout.includes(`  dirty.sh: ${dirty}\n`) && r.stdout.includes(`  error.sh: ${failing}\n`), `${severity}: ${r.stdout}`);
        assert.equal(r.code, a.total + b.total > 0 ? 1 : 0, `${severity}: only what is shown makes the run fail`);
        assert.equal(lines(r.stdout).filter(l => /^(dirty|error)\.sh:\d+:\d+: /.test(l)).length, a.total + b.total, `${severity}: shown findings`);
      }
      assert.equal((await L.go(['--severity', 'error', 'info.sh', 'style.sh'])).code, 0, 'info and style findings do not fail a run limited to errors');
    });
  } else if(REQUIRED.shellcheck){
    await test('REQUIRE_SHELLCHECK is set and ShellCheck is installed (real-tool group)', () => assert.fail('REQUIRE_SHELLCHECK is set but ShellCheck is not installed'));
  } else {
    skip('real ShellCheck group', 'ShellCheck not installed');
  }

  if(REAL.ruff){
    await test('Ruff: text, concise, github and json show the same findings and the same summary; footers of Ruff are not repeated', async () => {
      const L = realLab({'dirty.py': PY.dirty, 'syntax.py': PY.syntax, 'clean.py': PY.clean});
      const wantDirty = ruffOracle(L, 'dirty.py');
      const wantSyntax = ruffOracle(L, 'syntax.py');
      assert.ok(wantDirty.length >= 3 && wantSyntax.length >= 1, 'the fixtures must have findings');
      const codes = items => items.map(i => i.code || 'invalid-syntax').sort();
      const summary = ['Summary:', `  dirty.py: ${wantDirty.length} finding(s)`, `  syntax.py: ${wantSyntax.length} finding(s)`, '  clean.py: clean',
        'Files analyzed: 3, with findings: 2', `Findings: error 0, warning 0, info 0, style 0, Ruff ${wantDirty.length + wantSyntax.length}`].join('\n') + '\n';
      const total = wantDirty.length + wantSyntax.length;
      for(const format of ['text', 'concise', 'github', 'json']){
        const r = await L.go(['--format', format, 'dirty.py', 'syntax.py', 'clean.py']);
        assert.equal(r.code, 1, `${format}: ${r.stderr}`);
        assert.ok(summaryOf(format, r).includes(summary), `${format}: summary\n${summaryOf(format, r)}`);
        assert.equal(r.stdout.includes('Summary:'), format === 'text' || format === 'concise', `${format}: the summary is on the wrong stream`);
        assert.ok(!/^(Found \d+ errors?\.|\[\*\] \d+ (potentially )?fixable|No fixes available)/m.test(r.stdout), `${format}: a footer of Ruff leaked\n${r.stdout}`);
        const out = lines(r.stdout).filter(l => !/^(Summary:|  (dirty|syntax|clean)\.py: |Files analyzed:|Findings:)/.test(l));
        if(format === 'text'){
          for(const i of wantDirty) assert.ok(r.stdout.includes(i.code), `text: ${i.code}`);
          assert.ok(/syntax\.py:1:\d+/.test(r.stdout), 'text: location of the syntax error');
        } else if(format === 'concise'){
          assert.equal(out.length, total, out.join('\n'));
          for(const l of out) assert.match(l, /^(dirty|syntax)\.py:\d+:\d+: \S+/);
        } else if(format === 'github'){
          assert.equal(out.length, total, out.join('\n'));
          for(const l of out) assert.match(l, /^::error title=[Rr]uff \([^)]+\),file=(dirty|syntax)\.py,line=\d+(,col=\d+)?,endLine=\d+(,endColumn=\d+)?::.+$/, `relative file= and no absolute path: ${l}`);
        } else {
          const parsed = JSON.parse(r.stdout);
          assert.equal(parsed.length, total);
          assert.deepEqual(codes(parsed), codes([...wantDirty, ...wantSyntax]));
        }
      }
      for(const format of ['text', 'concise', 'github', 'json']){
        const r = await L.go(['--format', format, 'clean.py']);
        assert.equal(r.code, 0, `${format} clean: ${r.stderr}`);
        const body = lines(r.stdout).filter(l => !/^(Summary:|  clean\.py: |Files analyzed:|Findings:)/.test(l));
        assert.deepEqual(body, format === 'json' ? ['[]'] : [], `${format} clean: nothing but the summary`);
      }
    });
  } else if(REQUIRED.ruff){
    await test('REQUIRE_RUFF is set and Ruff is installed (real-tool group)', () => assert.fail('REQUIRE_RUFF is set but Ruff is not installed'));
  } else {
    skip('real Ruff group', 'Ruff not installed');
  }

  if(REAL.shellcheck && REAL.ruff){
    await test('exit codes with the real tools: 0 clean, 1 findings, 2 bad input beats 1, 3 a tool that fails beats 2; -q keeps the code and prints nothing', async () => {
      const L = realLab({
        'dirty.sh': SH.dirty, 'clean.sh': SH.clean, 'dirty.py': PY.dirty, 'clean.py': PY.clean,
        'ok/ruff.toml': 'select = ["F401"]\n', 'ok/found.py': PY.dirty,
        'broken/ruff.toml': 'select = [\n', 'broken/x.py': PY.clean
      });
      const cases = [
        [['clean.sh', 'clean.py'], 0], [['dirty.sh'], 1], [['dirty.py'], 1], [['dirty.sh', 'clean.py'], 1],
        [['clean.sh', 'nope.sh'], 2], [['dirty.sh', 'nope.py', 'dirty.py'], 2], [['nope.sh'], 2],
        [['--project-config', 'ok/found.py'], 1], [['--project-config', 'broken/x.py'], 3],
        [['--project-config', 'dirty.sh', 'broken/x.py'], 3], [['--project-config', 'ok/found.py', 'nope.sh', 'broken/x.py'], 3]
      ];
      for(const [args, code] of cases){
        const r = await L.go(args);
        assert.equal(r.code, code, `${args.join(' ')}: expected ${code}\n${r.stdout}\n${r.stderr}`);
        const q = await L.go(['-q', ...args]);
        assert.equal(q.code, code, `-q ${args.join(' ')}`);
        assert.equal(q.stdout + q.stderr, '', `-q ${args.join(' ')} printed something`);
        for(const format of ['json', 'github', 'concise']){
          const qf = await L.go(['-q', '--format', format, ...args]);
          assert.equal(qf.code, code, `-q --format ${format} ${args.join(' ')}`);
          assert.equal(qf.stdout + qf.stderr, '', `-q --format ${format} ${args.join(' ')} printed something`);
        }
      }
      const mixed = await L.go(['--project-config', 'dirty.sh', 'broken/x.py', 'nope.sh']);
      assert.equal(mixed.code, 3);
      assert.match(mixed.stdout, /  dirty\.sh: error \d+, warning \d+, info \d+, style \d+\n/, 'the findings before the failure are still shown');
      assert.match(mixed.stdout, /  broken\/x\.py: not analyzed \(tool unavailable or failed\)\n/);
      assert.match(mixed.stdout, /Files analyzed: 1, with findings: 1\n/);
      assert.ok(mixed.stderr.includes('Not found: nope.sh') && mixed.stderr.includes('Ruff failed on broken/x.py (exit code 2)'), mixed.stderr);
    });
  }

  if(REAL.shellcheck || REAL.ruff){
    await test('--project-config hands the choice to the project (ruff.toml, .shellcheckrc, SHELLCHECK_OPTS); without it they are ignored', async () => {
      const L = realLab({
        'ruff.toml': 'line-length = 10\nselect = ["E501"]\n', 'long.py': 'value = "a line that is longer than ten characters"\n',
        'f401/ruff.toml': 'select = ["F401"]\n', 'f401/dirty.py': PY.dirty,
        '.shellcheckrc': 'disable=SC2086\n', 'info.sh': SH.info
      });
      if(REAL.ruff){
        const fixed = await L.go(['long.py']);
        assert.equal(fixed.code, 0, `the fixed rule set ignores the project's choice: ${fixed.stdout}`);
        assert.match(fixed.stdout, /  long\.py: clean\n/);
        const own = await L.go(['--project-config', '--format', 'concise', 'long.py']);
        assert.equal(own.code, 1, own.stdout + own.stderr);
        assert.match(own.stdout, /^long\.py:1:\d+: E501 /m);
        const sub = ruffOracle(L, 'f401/dirty.py', []);
        const narrowed = await L.go(['--project-config', '--format', 'concise', 'f401/dirty.py']);
        assert.equal(narrowed.code, 1, narrowed.stdout + narrowed.stderr);
        assert.deepEqual(lines(narrowed.stdout).filter(l => /^f401\/dirty\.py:\d+:\d+: /.test(l)).map(l => /: (\S+) /.exec(l)[1]).sort(), ['F401', 'F401']);
        assert.deepEqual(sub.map(i => i.code).sort(), ['F401', 'F401'], 'the project file really narrows the rules');
        const wide = await L.go(['--format', 'concise', 'f401/dirty.py']);
        assert.ok(/F821/.test(wide.stdout), 'without --project-config the fixed set still reports F821');
      }
      if(REAL.shellcheck){
        const fixed = await L.go(['info.sh']);
        assert.equal(fixed.code, 1, 'the .shellcheckrc of the project is ignored by default');
        assert.match(fixed.stdout, /  info\.sh: error 0, warning 0, info 1, style 0\n/);
        const own = await L.go(['--project-config', 'info.sh']);
        assert.equal(own.code, 0, own.stdout + own.stderr);
        assert.match(own.stdout, /  info\.sh: clean\n/);
        const L2 = realLab({'info.sh': SH.info});
        L2.env.SHELLCHECK_OPTS = '-e SC2086';
        assert.equal((await L2.go(['info.sh'])).code, 1, 'SHELLCHECK_OPTS is ignored by default');
        assert.equal((await L2.go(['--project-config', 'info.sh'])).code, 0, 'SHELLCHECK_OPTS is honoured with --project-config');
      }
    });

    await test('nothing is modified or left behind: files keep their bytes and times, no .ruff_cache, no scratch files, HOME untouched (all formats)', async () => {
      const L = realLab({
        'fix.py': 'import os\nimport sys\nprint(1)\n', 'pkg/also.py': PY.dirty, 'fix.sh': SH.dirty, 'dir/info.sh': SH.info,
        'ruff.toml': 'select = ["F"]\ncache-dir = ".ruff_cache"\n'
      });
      const stamp = new Date('2026-01-02T03:04:05Z');
      for(const f of allFiles(L.work)) fs.utimesSync(f, stamp, stamp);
      const before = snapshot(L.work);
      const targets = [];
      if(REAL.shellcheck) targets.push('fix.sh', 'dir');
      if(REAL.ruff) targets.push('fix.py', 'pkg');
      for(const format of ['text', 'concise', 'github', 'json']){
        for(const project of [[], ['--project-config']]){
          const r = await L.go([...project, '--format', format, ...targets]);
          assert.equal(r.code, 1, `${format} ${project}: ${r.stdout}${r.stderr}`);
        }
      }
      assert.equal(snapshot(L.work), before, 'an analyzed file or the tree changed');
      assert.deepEqual(allFiles(L.work).filter(f => f.includes('.ruff_cache')), [], 'Ruff left its cache');
      assert.deepEqual(allFiles(L.sandbox).filter(f => /\.ruff_cache|\.orig$|\.bak$|~$/.test(f)), []);
      assert.deepEqual(allFiles(L.env.HOME), [], 'the runner or a tool wrote to HOME');
      assert.deepEqual(leftovers(L.tmp), [], 'the runner left scratch folders in TMPDIR');
    });
  }

  if(REAL.shellcheck && REAL.ruff){
    await test('hostile names with the real tools: , : % and spaces in the annotation properties are escaped, names stay relative, Unicode survives', async () => {
      const L = realLab({'a,b:c%d e.sh': SH.info, 'x,y:z%w.py': 'import os\n', 'ñandú.sh': SH.info, 'sub dir/q:r.py': 'import os\n'});
      const gh = await L.go(['--format', 'github', 'a,b:c%d e.sh', 'x,y:z%w.py', 'ñandú.sh', 'sub dir/q:r.py']);
      assert.equal(gh.code, 1, gh.stderr);
      const out = lines(gh.stdout);
      assert.equal(out.length, 4, gh.stdout);
      const files = out.map(l => { const m = /^::(?:error|warning|notice) (?:title=[^,]*,)?file=([^,]*),line=\d+/.exec(l); assert.ok(m, `the annotation cannot be read back (a raw , or : in file=): ${l}`); return m[1]; }).sort();
      assert.deepEqual(files, ['a%2Cb%3Ac%25d e.sh', 'sub dir/q%3Ar.py', 'x%2Cy%3Az%25w.py', 'ñandú.sh'].sort());
      assert.ok(out.every(l => !l.includes('/home/') && !l.includes(L.sandbox)), 'no absolute path in an annotation');
      const concise = await L.go(['--format', 'concise', 'a,b:c%d e.sh', 'x,y:z%w.py', 'ñandú.sh']);
      assert.equal(concise.code, 1);
      assert.match(concise.stdout, /^a,b:c%d e\.sh:2:\d+: note: .*\[SC2086\]$/m);
      assert.match(concise.stdout, /^x,y:z%w\.py:1:8: F401 /m);
      assert.match(concise.stdout, /  ñandú\.sh: error 0, warning 0, info 1, style 0\n/);
      const json = JSON.parse((await L.go(['--format', 'json', 'a,b:c%d e.sh', 'ñandú.sh'])).stdout);
      assert.deepEqual(json.map(i => i.file).sort(), ['a,b:c%d e.sh', 'ñandú.sh']);
    });
  }

  if(REAL.shellcheck){
    await test('Spanish runner with the real ShellCheck: summary in Spanish, the tool text as the tool gives it', async () => {
      const L = realLab({'ñandú.sh': SH.info});
      const r = await run(scriptFile({lang: 'es'}), ['--use-system', '--offline', '--format', 'concise', 'ñandú.sh'], {env: L.env, cwd: L.work});
      assert.equal(r.code, 1, r.stderr);
      assert.match(r.stdout, /ñandú\.sh:2:\d+: note: Double quote to prevent globbing and word splitting\. \[SC2086\]/);
      assert.ok(r.stdout.includes('Resumen:\n  ñandú.sh: errores 0, avisos 0, info 1, estilo 0\nArchivos analizados: 1, con hallazgos: 1\nHallazgos: errores 0, avisos 0, info 1, estilo 0, Ruff 0\n'), r.stdout);
    });
  }

  if((REAL.shellcheck || REAL.ruff) && HAVE.tar && HAVE.xz && (HAVE.curl || HAVE.wget)){
    await test('end to end: the real tools are downloaded from the release server, verified, cached and used; the second run needs no network', async () => {
      const archives = realArchives();
      const L = await lab(archives);
      try{
        fs.mkdirSync(path.join(L.sandbox, 'work'));
        const targets = [];
        if(archives.shellcheck){ write(path.join(L.sandbox, 'work', 'dirty.sh'), SH.dirty); targets.push('work/dirty.sh'); }
        if(archives.ruff){ write(path.join(L.sandbox, 'work', 'dirty.py'), PY.dirty); targets.push('work/dirty.py'); }
        const args = ['--mirror', L.server.url, '--install-dir', L.cache, '--format', 'concise', ...targets];
        const first = await L.lint(args);
        assert.equal(first.code, 1, first.stderr);
        assert.equal(L.server.hits.length, Object.keys(archives).length, 'one request per tool');
        for(const a of Object.values(archives)){
          assert.ok(fs.existsSync(cached(L, a.tool, a.version)), `${a.tool} was not cached`);
          assert.match(first.stderr, new RegExp(`Downloading .*${a.version}`));
        }
        if(archives.shellcheck) assert.match(first.stdout, /^work\/dirty\.sh:\d+:\d+: (warning|note): .*\[SC\d{4}\]$/m);
        if(archives.ruff) assert.match(first.stdout, /^work\/dirty\.py:\d+:\d+: F401 /m);
        noPartial(L);
        noScratch(L);
        const hits = L.server.hits.length;
        const second = await L.lint(['--offline', ...args]);
        assert.equal(second.code, 1, second.stderr);
        assert.equal(second.stdout, first.stdout, 'the cached tools give the same analysis');
        assert.equal(L.server.hits.length, hits, 'the second run used the network');
        assert.ok(!/Downloading/.test(second.stderr));
      } finally { await L.done(); }
    });
  }


  /* ===================== level 2: the interpreters of the system (real ones; nothing is downloaded) ===================== */
  const INTERP_CMD = {javascript: 'node', typescript: 'node', go: 'go', php: 'php', perl: 'perl', ruby: 'ruby', rust: 'rustc', lua: 'luac', c: 'gcc', cpp: 'g++', java: 'javac'};
  /* The languages whose tools CI does not ask for: REQUIRE_INTERPRETERS does not ask for them, REQUIRE_EXTRA_INTERPRETERS does. */
  const EXTRA_LANGS = new Set(['lua', 'c', 'cpp', 'java']);
  const REAL_INTERP = {};
  for(const [lang, cmd] of Object.entries(INTERP_CMD)) REAL_INTERP[lang] = which(cmd);
  const REQUIRE_INTERP = !!process.env.REQUIRE_INTERPRETERS;
  const REQUIRE_EXTRA = !!process.env.REQUIRE_EXTRA_INTERPRETERS;
  const requiredReported = new Set();
  /* A test of one language: it runs when its interpreter is installed, is skipped when it is not, and fails when REQUIRE_INTERPRETERS
     (REQUIRE_EXTRA_INTERPRETERS for an extra language) is set. */
  async function interpTest(lang, name, fn){
    if(REAL_INTERP[lang]){ await test(`${lang}: ${name}`, fn); return; }
    const variable = EXTRA_LANGS.has(lang) ? 'REQUIRE_EXTRA_INTERPRETERS' : 'REQUIRE_INTERPRETERS';
    if(EXTRA_LANGS.has(lang) ? REQUIRE_EXTRA : REQUIRE_INTERP){
      if(!requiredReported.has(INTERP_CMD[lang])){
        requiredReported.add(INTERP_CMD[lang]);
        await test(`${variable} is set and ${INTERP_CMD[lang]} is installed`, () => assert.fail(`${variable} is set but ${INTERP_CMD[lang]} is not installed`));
      }
      return;
    }
    skip(`${lang}: ${name}`, `${INTERP_CMD[lang]} not installed`);
  }
  function interpLab(files, extraEnv){
    const sandbox = fresh('interp');
    const work = path.join(sandbox, 'work');
    fs.mkdirSync(work, {recursive: true});
    for(const [rel, content] of Object.entries(files || {})) write(path.join(work, rel), content);
    const script = scriptFile();
    const env = baseEnv(sandbox, extraEnv);
    return {sandbox, work, env, script, tmp: env.TMPDIR,
      go: (args, extra) => run(script, ['--offline', '--install-dir', path.join(sandbox, 'cache'), ...args], Object.assign({cwd: work, env}, extra))};
  }
  /* The findings of a run, read back from each machine format: [{level, line, message}] (line is null when the tool gave none). */
  const NO_LINE = null;
  function parseFindings(format, r, file){
    const esc = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if(format === 'json') return JSON.parse(r.stdout).map(i => ({level: i.level, line: i.line, column: i.column, message: i.message, tool: i.tool}));
    return lines(r.stdout).map(l => {
      let m;
      if(format === 'concise'){
        m = new RegExp(`^${esc}(?::(\\d+))?(?::(\\d+))?: (error|warning): (.*)$`).exec(l);
        return m && {level: m[3], line: m[1] ? +m[1] : NO_LINE, column: m[2] ? +m[2] : NO_LINE, message: m[4]};
      }
      m = new RegExp(`^::(error|warning|notice) file=${esc}(?:,line=(\\d+))?(?:,col=(\\d+))?,title=([^:]*)::(.*)$`).exec(l);
      return m && {level: m[1], line: m[2] ? +m[2] : NO_LINE, column: m[3] ? +m[3] : NO_LINE, message: m[5], tool: m[4]};
    }).filter(Boolean);
  }
  const brief = list => list.map(i => `${i.level}:${i.line}:${i.column}:${i.message}`);
  const levelCount = (list, level) => list.filter(i => i.level === level).length;
  const sumLine = (name, e, w) => e + w === 0 ? `  ${name}: clean` : `  ${name}: error ${e}, warning ${w}`;
  /* The shared contract of every language: concise, github and json show the same findings; text shows the tool's own words; the summary agrees. */
  async function assertFormats(L, file, expectedCode, check){
    const base = await L.go(['--format', 'concise', file]);
    assert.equal(base.code, expectedCode, `${file}: ${base.stdout}${base.stderr}`);
    const wanted = parseFindings('concise', base, file);
    assert.equal(lines(base.stdout).filter(l => !/^(Summary:|  .*: |Files analyzed:|Findings:)/.test(l)).length, wanted.length, `${file}: a concise line was not read\n${base.stdout}`);
    for(const format of ['github', 'json']){
      const r = await L.go(['--format', format, file]);
      assert.equal(r.code, expectedCode, `${file} ${format}: ${r.stderr}`);
      assert.deepEqual(brief(parseFindings(format, r, file)), brief(wanted), `${file}: ${format} differs from concise`);
      assert.ok(r.stderr.includes(sumLine(file, levelCount(wanted, 'error'), levelCount(wanted, 'warning'))), `${file} ${format}: summary\n${r.stderr}`);
      assert.ok(!/Summary:/.test(r.stdout), `${file} ${format}: the summary must stay off stdout`);
    }
    assert.ok(base.stdout.includes(sumLine(file, levelCount(wanted, 'error'), levelCount(wanted, 'warning'))), `${file}: summary\n${base.stdout}`);
    const text = await L.go([file]);
    assert.equal(text.code, expectedCode, `${file} text`);
    assert.ok(text.stdout.includes(sumLine(file, levelCount(wanted, 'error'), levelCount(wanted, 'warning'))), `${file}: text summary`);
    if(check) check({wanted, text: text.stdout});
    return wanted;
  }

  const RUBY = {
    bad: 'x = (1 +\nputs x\n',                                    // syntax error on line 2
    warn: 'def f\n  y = 1\n  puts 2\nend\nf\n',                     // warning only: unused variable on line 2
    ok: 'puts "ok"\n'
  };
  await interpTest('ruby', 'syntax errors and warnings: four formats show the same findings, --severity error keeps only the errors', async () => {
    const L = interpLab({'bad.rb': RUBY.bad, 'warn.rb': RUBY.warn, 'ok.rb': RUBY.ok, 'noext-ruby': '#!/usr/bin/env ruby\ndef f(\n', 'task.rake': 'task :x do\n'});
    const bad = await assertFormats(L, 'bad.rb', 1, ({text}) => assert.match(text, /^(bad\.rb|\S*ruby): bad\.rb:2: .*\(SyntaxError\)$/m, 'text keeps the words of ruby (Ruby before 3.3 repeats the file name, 3.3 on writes the program)'));
    assert.equal(levelCount(bad, 'error'), 1);
    assert.equal(bad.find(i => i.level === 'error').line, 2);
    assert.ok(!/SyntaxError/.test(bad.find(i => i.level === 'error').message), 'the marker (SyntaxError) is not part of the message');
    const warn = await assertFormats(L, 'warn.rb', 1, ({text}) => assert.match(text, /^warn\.rb:2: warning: assigned but unused variable - y$/m));
    assert.deepEqual(warn.map(i => `${i.level}:${i.line}`), ['warning:2']);
    const ok = await assertFormats(L, 'ok.rb', 0);
    assert.deepEqual(ok, []);
    assert.ok((await L.go(['ok.rb'])).stdout.includes('  ok.rb: clean\n'));
    for(const file of ['noext-ruby', 'task.rake']) assert.equal((await L.go(['--format', 'concise', file])).code, 1, `${file} is Ruby by shebang or extension`);
    for(const format of ['text', 'concise', 'github', 'json']){
      const quietWarn = await L.go(['--severity', 'error', '--format', format, 'warn.rb']);
      assert.equal(quietWarn.code, 0, `${format}: only a warning, so nothing is left at --severity error`);
      assert.ok(!/warning:|warning file|"level":"warning"/.test(quietWarn.stdout), `${format}: a warning was shown`);
      assert.ok((format === 'json' || format === 'github' ? quietWarn.stderr : quietWarn.stdout).includes('  warn.rb: clean\n'), `${format}: summary`);
    }
    const mixed = await L.go(['--severity', 'error', '--format', 'concise', 'bad.rb']);
    assert.equal(mixed.code, 1);
    assert.deepEqual(parseFindings('concise', mixed, 'bad.rb').map(i => `${i.level}:${i.line}`), ['error:2']);
    assert.ok(mixed.stdout.includes('Findings: error 1, warning 0, info 0, style 0, Ruff 0'), mixed.stdout);
    const q = await L.go(['-q', 'bad.rb', 'warn.rb']);
    assert.equal(q.code, 1);
    assert.equal(q.stdout + q.stderr, '');
  });

  await interpTest('ruby', 'the file is only parsed: BEGIN blocks and backticks do not run, and RUBYOPT and RUBYLIB are ignored', async () => {
    const L = interpLab({
      'evil.rb': 'BEGIN { File.write("ran-begin", "x") }\nFile.write("ran-body", "x")\n`touch ran-backtick`\nputs 1\n',
      'plug.rb': 'File.write("ran-rubyopt", "x")\n',
      'clean.rb': 'puts 1\n'
    }, {RUBYOPT: '-r./plug', RUBYLIB: '.'});
    const r = await L.go(['evil.rb', 'clean.rb']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(leftovers(L.work).sort(), ['clean.rb', 'evil.rb', 'plug.rb'], 'nothing was created next to the scripts');
  });

  /* perl -c runs BEGIN blocks and loads modules, so every Perl run below passes --allow-perl-c unless it tests the refusal. */
  const PERL = {
    bad: 'my $x = ;\nprint "a\\n";\n',                                    // syntax error on line 1
    warn: 'use warnings;\nmy $y = 1;\nmy $y = 2;\nprint "$y\\n";\n',       // warning only: "my" variable $y masks an earlier one on line 3
    ok: 'use strict;\nprint "ok\\n";\n'
  };
  const withPerlC = L => Object.assign({}, L, {go: (args, extra) => L.go(['--allow-perl-c', ...args], extra)});

  await interpTest('perl', 'syntax errors and warnings: four formats show the same findings, --severity error keeps only the errors', async () => {
    const L = withPerlC(interpLab({'bad.pl': PERL.bad, 'warn.pl': PERL.warn, 'ok.pl': PERL.ok, 'noext-perl': '#!/usr/bin/env perl\nmy $x = ;\n'}));
    const bad = await assertFormats(L, 'bad.pl', 1, ({text}) => assert.match(text, /^syntax error at bad\.pl line 1, near /m, 'text keeps the words of perl'));
    assert.deepEqual(bad.map(i => `${i.level}:${i.line}`), ['error:1']);
    const warn = await assertFormats(L, 'warn.pl', 1);
    assert.deepEqual(warn.map(i => `${i.level}:${i.line}`), ['warning:3']);
    assert.deepEqual(await assertFormats(L, 'ok.pl', 0), []);
    assert.equal((await L.go(['--format', 'concise', 'noext-perl'])).code, 1, 'a file without extension is Perl by its shebang');
    const quiet = await L.go(['--severity', 'error', '--format', 'concise', 'warn.pl']);
    assert.equal(quiet.code, 0, 'only a warning, so nothing is left at --severity error');
    assert.ok(quiet.stdout.includes('  warn.pl: clean\n'), quiet.stdout);
  });

  await interpTest('perl', 'without --allow-perl-c no Perl file is started: one message, exit 3, nothing run or created', async () => {
    const L = interpLab({'a.pl': 'BEGIN { open my $f, ">", "ran-a"; close $f }\n', 'b.pl': 'BEGIN { open my $f, ">", "ran-b"; close $f }\n', 'c.py': 'x = 1\n'});
    const r = await L.go(['a.pl', 'b.pl']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.equal(r.stderr.split('Perl files need --allow-perl-c').length - 1, 1, 'reported once for the whole run');
    assert.deepEqual(leftovers(L.work).sort(), ['a.pl', 'b.pl', 'c.py']);
  });

  await interpTest('perl', 'a -T or -t on the #! line is given to perl -c, not reported as an error', async () => {
    const L = withPerlC(interpLab({'t.pl': '#!/usr/bin/perl -wT\nuse strict;\nprint "x\\n";\n', 'lt.pl': '#!/usr/bin/perl -t\nprint "x\\n";\n', 'env.pl': '#!/usr/bin/env perl\nprint "x\\n";\n'}));
    const r = await L.go(['--format', 'concise', 't.pl', 'lt.pl', 'env.pl']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!/#! line/.test(r.stdout + r.stderr), r.stdout + r.stderr);
  });

  await interpTest('perl', 'PERL5OPT is ignored (it would load code before the file), PERL5LIB is kept', async () => {
    const L = withPerlC(interpLab({
      'plug.pm': 'open my $f, ">", "ran-perl5opt"; close $f; 1;\n',
      'clean.pl': 'print 1;\n',
      'lib.pl': 'use plug;\nprint 1;\n'
    }, {PERL5OPT: '-Mplug', PERL5LIB: '.'}));
    const r = await L.go(['clean.pl']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!fs.existsSync(path.join(L.work, 'ran-perl5opt')), 'PERL5OPT loaded plug.pm');
    fs.rmSync(path.join(L.work, 'ran-perl5opt'), {force: true});
    assert.equal((await L.go(['lib.pl'])).code, 0, 'a module found through PERL5LIB is not an error');
  });

  /* The first word of a Ruby syntax error: before 3.3 the file name again, from 3.3 the program exactly as it was started ("ruby", a whole path, or a shim's target). */
  await test('ruby: whatever comes before the file name in the syntax error (the file, "ruby", the path it was started with, a shim target), the error keeps its line', async () => {
    const heads = {
      'the file name (Ruby up to 3.2)': '$f',
      '"ruby" (3.3 started by name)': 'ruby',
      'the path it was started with (3.3)': '$0',
      'the target of a shim': '/opt/rbenv/versions/3.3.8/bin/ruby',
      'a path with spaces': '/opt/my tools/ruby'
    };
    for(const [label, head] of Object.entries(heads)){
      const fake = fresh('fake-ruby');
      write(path.join(fake, 'ruby'), [
        '#!/bin/bash',
        '[ "$1" = --version ] && { echo "ruby 3.3.6 (2024-11-05 revision 75015d4c1f) [x86_64-linux]"; exit 0; }',
        'f=${@: -1}',
        `printf "%s\\n" "${head}: $f:2: syntax error found (SyntaxError)" "  1 | x = 1" "> 2 | def" >&2`,
        'exit 1', ''].join('\n'));
      fs.chmodSync(path.join(fake, 'ruby'), 0o755);
      const L = interpLab({'bad.rb': 'x = 1\ndef\n'}, {PATH: `${fake}:${process.env.PATH}`});
      const r = await L.go(['--format', 'concise', 'bad.rb']);
      assert.equal(r.code, 1, `${label}: ${r.stdout}${r.stderr}`);
      assert.deepEqual(parseFindings('concise', r, 'bad.rb').map(i => `${i.level}:${i.line}:${i.message}`), ['error:2:syntax error found'], label);
      assert.ok(!/ruby/.test(r.stdout.replace(/^Summary:[\s\S]*$/m, '')), `${label}: the program name is not part of the message\n${r.stdout}`);
    }
  });

  const RUST = {
    bad: 'fn main() {\n    let x: i32 = "a";\n}\n',                // E0308 on line 2
    syntax: 'fn main() {\n    let x = ;\n}\n',                      // a syntax error on line 2
    warn: 'fn main() {\n    let y = 1;\n}\n',                      // warning only: unused variable on line 2
    nomain: 'fn helper() {}\n',                                     // E0601: a script is one file with a main
    ok: 'use std::process::ExitCode;\nfn main() -> ExitCode {\n    println!("hi");\n    ExitCode::SUCCESS\n}\n'
  };
  await interpTest('rust', 'type errors, syntax errors and warnings: four formats show the same findings, --severity error keeps only the errors', async () => {
    const L = interpLab({'bad.rs': RUST.bad, 'syntax.rs': RUST.syntax, 'warn.rs': RUST.warn, 'nomain.rs': RUST.nomain, 'ok.rs': RUST.ok});
    const bad = await assertFormats(L, 'bad.rs', 1, ({text}) => {
      assert.match(text, /error\[E0308\]: mismatched types/, 'text keeps the human diagnostics of rustc');
      assert.match(text, /--> bad\.rs:2:18/);
      assert.ok(text.includes('let x: i32 = "a";'), 'the code frame is shown');
      assert.ok(!/aborting due to/.test(text), 'the closing line is not repeated');
    });
    assert.equal(bad.length, 1);
    assert.equal(bad[0].level, 'error');
    assert.equal(bad[0].line, 2);
    assert.equal(typeof bad[0].column, 'number');
    assert.match(bad[0].message, /^mismatched types(: .*)? \[E0308\]$/, 'the message and the code of rustc (newer versions add what was expected and found)');
    const syntax = await assertFormats(L, 'syntax.rs', 1);
    assert.deepEqual(syntax.map(i => `${i.level}:${i.line}`), ['error:2']);
    assert.ok(!/\[E\d+\]/.test(syntax[0].message), 'a syntax error has no code');
    const warn = await assertFormats(L, 'warn.rs', 1, ({text}) => assert.match(text, /warning: unused variable: `y`/));
    assert.deepEqual(warn.map(i => `${i.level}:${i.line}`), ['warning:2']);
    const nomain = await assertFormats(L, 'nomain.rs', 1);
    assert.match(nomain[0].message, /E0601/, 'a file without main is reported, not ignored');
    assert.deepEqual(await assertFormats(L, 'ok.rs', 0), []);
    for(const format of ['text', 'concise', 'github', 'json']){
      const r = await L.go(['--severity', 'error', '--format', format, 'warn.rs']);
      assert.equal(r.code, 0, `${format}: nothing is left at --severity error`);
      assert.ok((format === 'json' || format === 'github' ? r.stderr : r.stdout).includes('  warn.rs: clean\n'), `${format}: summary`);
      assert.ok(!/warning/.test(r.stdout.replace(/^Findings:.*$/m, '')), `${format}: a warning was shown`);
    }
    const quiet = await L.go(['-q', 'bad.rs']);
    assert.equal(quiet.code, 1);
    assert.equal(quiet.stdout + quiet.stderr, '');
    assert.deepEqual(leftovers(L.work).sort(), ['bad.rs', 'nomain.rs', 'ok.rs', 'syntax.rs', 'warn.rs'], 'no lib*.rmeta or binary was left in the folder');
  });

  await interpTest('rust', 'a rustup shim without a toolchain and a compiler crash (101) are tool failures, not findings', async () => {
    const L = interpLab({'ok.rs': RUST.ok, 'only-warning.rs': RUST.warn});
    const bin = path.join(L.sandbox, 'shimbin');
    write(path.join(bin, 'rustc'), '#!/bin/sh\necho "error: rustup could not choose a version of rustc to run" >&2\nexit 1\n', 0o755);
    const r = await L.go(['--format', 'concise', 'ok.rs'], {env: Object.assign({}, L.env, {PATH: `${bin}:${L.env.PATH}`})});
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stderr, /Cannot run: rustc --version \(needed for Rust files\)/);
    assert.ok(r.stdout.includes('  ok.rs: not analyzed (tool unavailable or failed)\n'), r.stdout);
    const crash = path.join(L.sandbox, 'crashbin');
    write(path.join(crash, 'rustc'), '#!/bin/sh\ncase "$1" in --version) echo "rustc 1.75.0"; exit 0;; esac\necho "error: the compiler unexpectedly panicked" >&2\nexit 101\n', 0o755);
    const c = await L.go(['--format', 'concise', 'ok.rs'], {env: Object.assign({}, L.env, {PATH: `${crash}:${L.env.PATH}`})});
    assert.equal(c.code, 3, 'an internal compiler error (101) is a failure of the tool');
    assert.match(c.stderr, /Rust failed on ok\.rs \(exit code 101\)/);
    assert.deepEqual(leftovers(L.work).sort(), ['ok.rs', 'only-warning.rs']);
  });

  /* ---------- Lua: luac -p (it only parses; lua would run the file, so it is never used) ---------- */
  const LUA = {
    bad: 'local x = (1 +\nprint(x)\n',                                   // ')' expected: luac reports it where the file ends (line 3)
    ok: 'print("ok")\n'
  };
  const LUAC_VERSION = 'Lua 5.4.6  Copyright (C) 1994-2023 Lua.org, PUC-Rio';
  /* A luac that is not the real one: its script is the whole program, and the environment puts it first in PATH. */
  function luacShim(L, name, script){
    const bin = path.join(L.sandbox, name);
    write(path.join(bin, 'luac'), `#!/bin/sh\n${script}\n`, 0o755);
    return Object.assign({}, L.env, {PATH: `${bin}:${L.env.PATH}`});
  }
  await interpTest('java', 'a public class under another file name is checked whole, errors keep the name of the file and nothing runs', async () => {
    const main = body => `public class Job {\n  ${body}\n  public static void main(String[] args){ }\n}\n`;
    const L = interpLab({
      'ok.java': main('static int f(){ return 1; }'), 'syntax.java': main('int x = ;'), 'flow.java': main('static int f(){ }'),
      'two.java': main('static int f(){ return 1; }') + 'public class Other { }\n'
    });
    assert.deepEqual(await assertFormats(L, 'ok.java', 0), []);
    assert.equal(brief(await assertFormats(L, 'syntax.java', 1))[0].split(':').slice(0, 2).join(':'), 'error:2');
    assert.match(brief(await assertFormats(L, 'flow.java', 1)).join('\n'), /missing return statement/);
    assert.match(brief(await assertFormats(L, 'two.java', 1)).join('\n'), /Other is public/);
    const text = (await L.go(['flow.java'])).stdout;
    assert.ok(text.includes('flow.java:') && !/Job\.java:\d|Main\.java:\d/.test(text), text);
    assert.deepEqual(fs.readdirSync(L.work).sort(), ['flow.java', 'ok.java', 'syntax.java', 'two.java'], 'no class file is left next to the sources');
  });

  await interpTest('lua', 'errors: four formats show the same findings; the extension or the shebang picks the language', async () => {
    const L = interpLab({
      'bad.lua': LUA.bad, 'ok.lua': LUA.ok, 'const.lua': 'local x <const> = 1\nx = 2\n', 'string.lua': 'print("abc\n',
      'hash.lua': '#!/usr/bin/env lua\nprint(1)\n#second\n', 'shebang.lua': '#!/usr/bin/env lua\nprint(1)\n',
      'noext-lua': '#!/usr/bin/env lua\nx = = 2\n', 'noext-lua54': '#!/usr/bin/lua5.4\nx = = 2\n'
    });
    const bad = await assertFormats(L, 'bad.lua', 1, ({text}) => assert.match(text, /^\S*luac: bad\.lua:3: '\)' expected \(to close '\(' at line 1\) near <eof>$/m, 'text keeps the words of luac, whatever program name it prints'));
    assert.deepEqual(brief(bad), ["error:3:null:')' expected (to close '(' at line 1) near <eof>"]);
    assert.deepEqual(brief(await assertFormats(L, 'const.lua', 1)), ["error:2:null:attempt to assign to const variable 'x'"], 'a semantic error is a finding too');
    assert.deepEqual(brief(await assertFormats(L, 'string.lua', 1)), ["error:1:null:unfinished string near '\"abc'"]);
    assert.deepEqual(brief(await assertFormats(L, 'hash.lua', 1)), ["error:3:null:unexpected symbol near '#'"], 'only the first line may start with #');
    assert.deepEqual(await assertFormats(L, 'shebang.lua', 0), [], 'a #! first line is not an error');
    assert.deepEqual(await assertFormats(L, 'ok.lua', 0), []);
    for(const file of ['noext-lua', 'noext-lua54']){
      assert.deepEqual(brief(await assertFormats(L, file, 1)), ["error:2:null:unexpected symbol near '='"], `${file} is Lua by its shebang`);
    }
    for(const format of ['text', 'concise', 'github', 'json']){
      assert.equal((await L.go(['--severity', 'error', '--format', format, 'bad.lua'])).code, 1, `${format}: luac only reports errors, so --severity error keeps them`);
    }
  });

  await interpTest('lua', 'the file is only parsed: nothing runs or is created, LUA_INIT is ignored, and a name that luac shortens keeps its findings', async () => {
    const deep = path.join('d'.repeat(30), 'e'.repeat(30), 'script.lua');
    const accented = 'ñ'.repeat(40) + 'x.lua';                           // 85 bytes in 45 characters: luac cuts bytes, here in the middle of a character
    const L = interpLab({
      'evil.lua': 'os.execute("touch ran-execute")\nio.open("ran-open", "w"):close()\nerror("ran-body")\n',
      'clean.lua': 'print(1)\n', [deep]: LUA.bad, [accented]: LUA.bad
    }, {LUA_INIT: 'os.execute("touch ran-init")', LUA_INIT_5_4: 'os.execute("touch ran-init54")'});
    const r = await L.go(['--format', 'concise', 'evil.lua', 'clean.lua']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    for(const name of [deep, accented]){
      assert.deepEqual(brief(await assertFormats(L, name, 1)), ["error:3:null:')' expected (to close '(' at line 1) near <eof>"], `${Buffer.byteLength(name)} bytes: luac writes the name shortened`);
    }
    assert.deepEqual(allFiles(L.work).map(f => path.relative(L.work, f)).sort(), ['clean.lua', deep, 'evil.lua', accented].sort(), 'nothing was created: no luac.out, no file of the scripts');
  });

  await test('lua: precompiled code is refused before luac sees it, with or without a #! line; the version is asked with -v', async () => {
    const L = interpLab({'ok.lua': LUA.ok});
    const header = Buffer.from('1b4c7561540019930d0a1a0a0408087856000000000000000000000028774001', 'hex');   // the start of a Lua 5.4 chunk
    fs.writeFileSync(path.join(L.work, 'chunk.lua'), header);
    fs.writeFileSync(path.join(L.work, 'shebang-chunk.lua'), Buffer.concat([Buffer.from('#!/usr/bin/env lua\n'), header]));
    const log = path.join(L.sandbox, 'luac.log');
    const env = luacShim(L, 'logbin', `printf '%s\\n' "$*" >> '${log}'\ncase "$1" in -v) echo '${LUAC_VERSION}'; exit 0;; esac\nexit 0`);
    const checked = await L.go(['--check', '--lang', 'lua'], {env});
    assert.equal(checked.code, 0, checked.stderr);
    assert.ok(checked.stdout.includes('luac 5.4.6 ready (system)'), checked.stdout);
    const r = await L.go(['--format', 'concise', 'chunk.lua', 'shebang-chunk.lua', 'ok.lua'], {env});
    assert.equal(r.code, 1, r.stdout + r.stderr);
    for(const name of ['chunk.lua', 'shebang-chunk.lua']) assert.match(r.stdout, new RegExp(`^${name.replace('.', '\\.')}: error: ${name.replace('.', '\\.')} is precompiled Lua code, not text: it is not loaded, so it was not checked$`, 'm'));
    assert.deepEqual(lines(fs.readFileSync(log, 'utf8')), ['-v', '-v', '-p -- ok.lua'], 'luac was asked its version and given only the text file');
  });

  await test('lua: a luac that cannot start or crashes is a tool failure; a plain exit 1 is a finding', async () => {
    const L = interpLab({'ok.lua': LUA.ok});
    const cannot = await L.go(['--format', 'concise', 'ok.lua'], {env: luacShim(L, 'deadbin', 'echo "luac: unrecognized option \'-v\'" >&2\nexit 1')});
    assert.equal(cannot.code, 3, cannot.stdout + cannot.stderr);
    assert.match(cannot.stderr, /Cannot run: luac -v \(needed for Lua files\)/);
    assert.ok(cannot.stdout.includes('  ok.lua: not analyzed (tool unavailable or failed)\n'), cannot.stdout);
    const crash = await L.go(['--format', 'concise', 'ok.lua'], {env: luacShim(L, 'crashbin', `case "$1" in -v) echo '${LUAC_VERSION}'; exit 0;; esac\necho "luac: internal error" >&2\nexit 101`)});
    assert.equal(crash.code, 3, 'a crash is a failure of the tool, not a finding');
    assert.match(crash.stderr, /Lua failed on ok\.lua \(exit code 101\)/);
    const plain = await L.go(['--format', 'concise', 'ok.lua'], {env: luacShim(L, 'plainbin', `case "$1" in -v) echo '${LUAC_VERSION}'; exit 0;; esac\necho "luac: cannot open ok.lua" >&2\nexit 1`)});
    assert.equal(plain.code, 1, plain.stdout + plain.stderr);
    assert.match(plain.stdout, /^ok\.lua: error: luac: cannot open ok\.lua$/m);
    assert.deepEqual(leftovers(L.work), ['ok.lua']);
  });

  /* ---------- C and C++: gcc and g++ with -fsyntax-only (they parse and type check: nothing is linked, written or run) ---------- */
  const CC = {c: {ext: 'c', tool: 'gcc', label: 'C', dialect: 'c'}, cpp: {ext: 'cpp', tool: 'g++', label: 'C++', dialect: 'c++'}};
  const CC_SOURCE = {
    undeclared: 'int main(void){\n  return undeclared_name;\n}\n',                        // error on line 2
    semicolon: 'int main(void){\n  return 0\n}\n',                                       // error on line 2
    sign: 'int main(void){\n  unsigned u = 1;\n  int i = -1;\n  return u < i;\n}\n',      // a warning only (-Wextra, line 4): gcc itself exits 0
    args: 'int main(int argc, char **argv){ return 0; }\n',                              // unused parameters are not reported
    ok: '#include <stdio.h>\nint main(void){\n  puts("ok");\n  return 0;\n}\n'
  };
  const MALLOC = '#include <stdlib.h>\nint main(void){\n  int *p = malloc(4);\n  free(p);\n  return 0;\n}\n';   // valid C; an error in C++ (void* to int*)
  const reEscape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /* gcc quotes with ‘…’ in a UTF-8 locale and with '…' without one. */
  const plainQuotes = text => text.replace(/[‘’]/g, "'");
  const ccBrief = list => brief(list).map(plainQuotes);
  const ccProfile = lang => JSON.parse(JSON.stringify(H.vm.runInContext(`LANGUAGE_PROFILES.find(row => row.id === '${lang}')`, GENERATOR.ctx)));
  /* A gcc or g++ that is not the real one: its script is the whole program, and the environment puts it first in PATH. */
  function ccShim(L, tool, script){
    const bin = path.join(L.sandbox, `shim-${tool.replace(/\W/g, '')}`);
    write(path.join(bin, tool), `#!/bin/sh\n${script}\n`, 0o755);
    return Object.assign({}, L.env, {PATH: `${bin}:${L.env.PATH}`});
  }

  for(const lang of ['c', 'cpp']){
    const {ext, tool, label} = CC[lang];
    await interpTest(lang, 'errors and warnings: four formats show the same findings, --severity error keeps only the errors', async () => {
      const files = Object.fromEntries(Object.entries(CC_SOURCE).map(([name, text]) => [`${name}.${ext}`, text]));
      const L = interpLab(files);
      const undeclared = await assertFormats(L, `undeclared.${ext}`, 1, ({text}) => {
        assert.match(text, /^undeclared\.\w+: In function [‘'][^’']*main[^’']*[’']:$/m, 'text keeps the words of gcc: the function it names');
        assert.ok(text.includes('  return undeclared_name;'), 'the source line is shown');
        if(lang === 'c') assert.match(text, /^undeclared\.c:2:10: note: /m, 'the notes are in the text format');
      });
      assert.deepEqual(undeclared.map(i => `${i.level}:${i.line}:${i.column}`), ['error:2:10']);
      assert.match(plainQuotes(undeclared[0].message), /^'undeclared_name' (undeclared \(first use in this function\)|was not declared in this scope)$/);
      assert.ok(!/note:/.test((await L.go(['--format', 'concise', `undeclared.${ext}`])).stdout), 'the notes are not findings');
      assert.deepEqual(ccBrief(await assertFormats(L, `semicolon.${ext}`, 1)), ["error:2:11:expected ';' before '}' token"]);
      const sign = await assertFormats(L, `sign.${ext}`, 1, ({text}) => assert.match(text, /warning: comparison of integer expressions of different signedness/));
      assert.deepEqual(sign.map(i => `${i.level}:${i.line}`), ['warning:4']);
      assert.match(sign[0].message, /^comparison of integer expressions of different signedness.* \[-Wsign-compare\]$/, '-Wextra is on');
      assert.deepEqual(await assertFormats(L, `args.${ext}`, 0), [], 'argc and argv without use give no warning');
      assert.deepEqual(await assertFormats(L, `ok.${ext}`, 0), []);
      for(const format of ['text', 'concise', 'github', 'json']){
        const r = await L.go(['--severity', 'error', '--format', format, `sign.${ext}`]);
        assert.equal(r.code, 0, `${format}: nothing is left at --severity error`);
        assert.ok((format === 'json' || format === 'github' ? r.stderr : r.stdout).includes(`  sign.${ext}: clean\n`), `${format}: summary`);
        assert.ok(!/warning/.test(r.stdout.replace(/^Findings:.*$/m, '')), `${format}: a warning was shown`);
      }
      assert.equal((await L.go(['--severity', 'error', '--format', 'concise', `undeclared.${ext}`])).code, 1, 'an error stays');
      const quiet = await L.go(['-q', `undeclared.${ext}`]);
      assert.equal(quiet.code, 1);
      assert.equal(quiet.stdout + quiet.stderr, '');
      assert.deepEqual(leftovers(L.work).sort(), Object.keys(files).sort(), 'no a.out, object or dependency file was left in the folder');
    });

    await interpTest(lang, 'an error inside a header is a finding of the file that includes it, at the line of its #include', async () => {
      const L = interpLab({
        'local.h': '#error stop\n', 'a.h': '#include "b.h"\n', 'b.h': '#error deep\n',
        [`inc.${ext}`]: '#include <stdio.h>\n#include "local.h"\nint main(void){ return 0; }\n',
        [`nested.${ext}`]: '#include "a.h"\nint main(void){ return 0; }\n'
      });
      assert.deepEqual(brief(await assertFormats(L, `inc.${ext}`, 1)), ['error:2:null:local.h:1:2: #error stop']);
      assert.deepEqual(brief(await assertFormats(L, `nested.${ext}`, 1)), ['error:1:null:b.h:1:2: #error deep'], 'the chain of includes ends at this file');
    });

    await interpTest(lang, 'the file is only analyzed: nothing is run or created, and the variables that steer the compiler are ignored', async () => {
      const sub = lang === 'c' ? 'cc1' : 'cc1plus';
      const L = interpLab({
        [`evil.${ext}`]: '#include <stdlib.h>\nint main(void){\n  system("touch ran-system");\n  return 0;\n}\n',
        [`inc.${ext}`]: '#include <steered.h>\nint main(void){ return 0; }\n'
      });
      const steered = path.join(L.sandbox, 'steered');
      const fake = path.join(L.sandbox, 'fake-programs');
      write(path.join(steered, 'steered.h'), 'int steered;\n');
      write(path.join(fake, sub), `#!/bin/sh\ntouch ran-${sub}\nexit 1\n`, 0o755);
      const deps = path.join(L.work, 'deps.out');
      const sunpro = path.join(L.work, 'sunpro.out');
      const steer = Object.assign({}, L.env, {CPATH: steered, C_INCLUDE_PATH: steered, CPLUS_INCLUDE_PATH: steered, COMPILER_PATH: fake, DEPENDENCIES_OUTPUT: deps, SUNPRO_DEPENDENCIES: sunpro});
      /* The control: the same variables do steer the compiler when nothing removes them. */
      spawnSync(tool, ['-fsyntax-only', `evil.${ext}`], {cwd: L.work, env: steer});
      assert.ok(fs.existsSync(path.join(L.work, `ran-${sub}`)), `COMPILER_PATH did not make ${tool} run the program that is there`);
      fs.rmSync(path.join(L.work, `ran-${sub}`));
      const without = (env, ...names) => Object.fromEntries(Object.entries(env).filter(([name]) => !names.includes(name)));
      const viaCpath = spawnSync(tool, ['-fsyntax-only', `inc.${ext}`], {cwd: L.work, env: without(steer, 'COMPILER_PATH', 'SUNPRO_DEPENDENCIES')});
      assert.equal(viaCpath.status, 0, `CPATH did not give ${tool} the folder to search: ${viaCpath.stderr}`);
      assert.ok(fs.existsSync(deps), `DEPENDENCIES_OUTPUT did not make ${tool} write a file`);
      fs.rmSync(deps);
      spawnSync(tool, ['-fsyntax-only', `inc.${ext}`], {cwd: L.work, env: without(steer, 'COMPILER_PATH', 'DEPENDENCIES_OUTPUT')});
      assert.ok(fs.existsSync(sunpro), `SUNPRO_DEPENDENCIES did not make ${tool} write a file`);
      fs.rmSync(sunpro);
      const r = await L.go(['--format', 'concise', `evil.${ext}`, `inc.${ext}`], {env: steer});
      assert.equal(r.code, 1, r.stdout + r.stderr);
      assert.match(plainQuotes(r.stdout), new RegExp(`^inc\\.${ext}:1:\\d+: error: steered\\.h: No such file or directory$`, 'm'), 'CPATH and the other include variables are not followed');
      assert.deepEqual(brief(parseFindings('concise', r, `evil.${ext}`)), [], 'the program that would run a command is only parsed');
      assert.deepEqual(allFiles(L.work).map(f => path.relative(L.work, f)).sort(), [`evil.${ext}`, `inc.${ext}`].sort(), `nothing was created: no ran-${sub}, ran-system, a.out or dependency file`);
    });

    await test(`${lang}: the check runs ${tool} like the build does: the same standard, parsing only, and the short format without colors or source lines, and the readable one only to show the text`, async () => {
      const L = interpLab({[`ok.${ext}`]: CC_SOURCE.ok});
      const log = path.join(L.sandbox, 'tool.log');
      const env = ccShim(L, tool, `printf '%s\\n' "$*" >> '${log}'\ncase "$1" in --version) echo '${tool} (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0'; exit 0;; esac\necho "ok.${ext}:1:1: error: boom"\nexit 1`);
      const checked = await L.go(['--check', '--lang', lang], {env});
      assert.equal(checked.code, 0, checked.stderr);
      assert.ok(checked.stdout.includes(`${tool} 13.3.0 ready (system)`), checked.stdout);
      for(const args of [['--format', 'concise'], []]){
        const r = await L.go([...args, `ok.${ext}`], {env});
        assert.equal(r.code, 1, r.stdout + r.stderr);
      }
      const row = ccProfile(lang);
      const std = /-std=(\S+)/.exec(row.build.command)[1];
      assert.equal(/-std=(\S+)/.exec(row.syntax)[1], std, 'the profile checks with the standard it builds with');
      const common = `-x ${CC[lang].dialect} -std=${std} -fsyntax-only -Wall -Wextra -Wno-unused-parameter -fdiagnostics-color=never`;
      assert.deepEqual(lines(fs.readFileSync(log, 'utf8')), ['--version', '--version', `${common} -fno-diagnostics-show-caret -fno-diagnostics-show-line-numbers ok.${ext}`, '--version', `${common} -fno-diagnostics-show-caret -fno-diagnostics-show-line-numbers ok.${ext}`, `${common} ok.${ext}`], 'the version is asked once per run');
    });

    await test(`${lang}: a ${tool} that cannot start or crashes is a tool failure; an exit 1 without a diagnostic is a finding`, async () => {
      const L = interpLab({[`ok.${ext}`]: CC_SOURCE.ok});
      const version = `case "$1" in --version) echo '${tool} (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0'; exit 0;; esac`;
      const cannot = await L.go(['--format', 'concise', `ok.${ext}`], {env: ccShim(L, tool, `echo "${tool}: unrecognized option" >&2\nexit 1`)});
      assert.equal(cannot.code, 3, cannot.stdout + cannot.stderr);
      assert.match(cannot.stderr, new RegExp(`Cannot run: ${reEscape(tool)} --version \\(needed for ${reEscape(label)} files\\)`));
      assert.ok(cannot.stdout.includes(`  ok.${ext}: not analyzed (tool unavailable or failed)\n`), cannot.stdout);
      const crash = await L.go(['--format', 'concise', `ok.${ext}`], {env: ccShim(L, tool, `${version}\necho "${tool}: internal compiler error: Segmentation fault" >&2\nexit 4`)});
      assert.equal(crash.code, 3, 'an internal compiler error is a failure of the tool, not a finding');
      assert.match(crash.stderr, new RegExp(`${reEscape(label)} failed on ok\\.${ext} \\(exit code 4\\)`));
      const plain = await L.go(['--format', 'concise', `ok.${ext}`], {env: ccShim(L, tool, `${version}\necho "${tool}: fatal error: cannot execute 'cc1': execvp: No such file or directory" >&2\necho "compilation terminated." >&2\nexit 1`)});
      assert.equal(plain.code, 1, plain.stdout + plain.stderr);
      assert.match(plain.stdout, new RegExp(`^ok\\.${ext}: error: ${reEscape(tool)}: fatal error: cannot execute`, 'm'));
      assert.deepEqual(leftovers(L.work), [`ok.${ext}`]);
    });

    await test(`${lang}: ${tool} gets 1 GiB of memory at most, the locale C.UTF-8 and an empty LANGUAGE; a lower limit of the person is kept`, async () => {
      const L = interpLab({[`ok.${ext}`]: CC_SOURCE.ok}, {LANGUAGE: 'es_ES:es', LC_ALL: 'es_ES.UTF-8'});
      const log = path.join(L.sandbox, 'seen.log');
      const env = ccShim(L, tool, `case "$1" in --version) echo '${tool} (Ubuntu 13.3.0-6ubuntu2~24.04.1) 13.3.0'; exit 0;; esac\nprintf 'limit=%s lc_all=%s language=[%s]\\n' "$(ulimit -v)" "$LC_ALL" "\${LANGUAGE-unset}" >> '${log}'\nexit 0`);
      const inherited = spawnSync(BASH, ['-c', 'ulimit -v']).stdout.toString().trim();
      const start = inherited === 'unlimited' ? Infinity : +inherited;
      const seen = (kib) => `limit=${Math.min(kib, 1048576)} lc_all=C.UTF-8 language=[]`;
      const check = async prefixKib => {
        fs.writeFileSync(log, '');
        let script = L.script;
        if(prefixKib){
          script = path.join(L.sandbox, `limit-${prefixKib}.sh`);
          write(script, `ulimit -v ${prefixKib}\nexec '${BASH}' '${L.script}' "$@"\n`);
        }
        const r = await run(script, ['--offline', '--install-dir', path.join(L.sandbox, 'cache'), '--format', 'concise', `ok.${ext}`], {cwd: L.work, env});
        assert.equal(r.code, 0, r.stdout + r.stderr);
        return lines(fs.readFileSync(log, 'utf8'));
      };
      assert.deepEqual(await check(0), [seen(start)], 'a person with no limit: 1 GiB, the locale of the runner and no LANGUAGE (the person exports es_ES:es and es_ES.UTF-8)');
      assert.deepEqual(await check(524288), [seen(Math.min(524288, start))], 'a lower limit of the person stays');
      assert.deepEqual(await check(3145728), [seen(Math.min(3145728, start))], 'a higher limit of the person is brought down to 1 GiB');
    });

    await interpTest(lang, 'a source that makes the compiler ask for memory without end stops at the limit of 1 GiB and is an error; a heavy valid source still passes', async () => {
      const heavy = lang === 'cpp'
        ? '#include <bits/stdc++.h>\n#include <ranges>\n#include <regex>\n#include <filesystem>\ntemplate<int N> struct Fib { static constexpr long long v = Fib<N - 1>::v + Fib<N - 2>::v; };\ntemplate<> struct Fib<1> { static constexpr long long v = 1; };\ntemplate<> struct Fib<0> { static constexpr long long v = 0; };\nint main(){\n  std::vector<int> v{1, 2, 3};\n  for(int x : v | std::views::transform([](int i){ return i * 2; })) std::cout << x << "\\n";\n  std::regex re("a+b");\n  std::filesystem::path p("/tmp");\n  return Fib<40>::v > 0 ? 0 : 1;\n}\n'
        : '#define _GNU_SOURCE\n#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <math.h>\n#include <unistd.h>\n#include <pthread.h>\n#include <sys/socket.h>\n#include <netinet/in.h>\nint main(void){\n  printf("%f %d\\n", sqrt(2.0), (int)getpid());\n  return 0;\n}\n';
      const L = interpLab({[`zero.${ext}`]: '#include "/dev/zero"\nint main(void){ return 0; }\n', [`heavy.${ext}`]: heavy});
      /* The person's own limit is 3 GiB: the check has to bring it down to 1 GiB, or the compiler would ask for 2 GiB and go on. */
      const wide = path.join(L.sandbox, 'wide.sh');
      write(wide, `ulimit -v 3145728\nexec '${BASH}' '${L.script}' "$@"\n`);
      const started = Date.now();
      const r = await run(wide, ['--offline', '--install-dir', path.join(L.sandbox, 'cache'), '--format', 'concise', `zero.${ext}`], {cwd: L.work, env: L.env});
      assert.equal(r.code, 1, r.stdout + r.stderr);
      const asked = new RegExp(`^zero\\.${ext}: error: cc1(?:plus)?: out of memory allocating (\\d+) bytes`, 'm').exec(r.stdout);
      assert.ok(asked, `the check says why it stopped: ${r.stdout}${r.stderr}`);
      assert.ok(+asked[1] <= 1024 ** 3 + 4096, `the compiler asked for ${asked[1]} bytes: it ran without the limit`);
      assert.ok(Date.now() - started < 30000, 'it stops at once');
      assert.deepEqual(await assertFormats(L, `heavy.${ext}`, 0), [], 'the limit leaves room for a heavy valid source');
      assert.deepEqual(leftovers(L.work).sort(), [`heavy.${ext}`, `zero.${ext}`], 'nothing was created in the folder');
    });
  }

  /* The extension picks the language; a header says nothing about it (it lacks what the file that includes it declares), so it needs --lang. */
  await interpTest('c', 'the extension picks C, --lang overrides it, and the standard is the one the program is built with (gnu17)', async () => {
    const L = interpLab({
      'nobool.c': 'int main(void){ bool b = 1; return !b; }\n', 'stdbool.c': '#include <stdbool.h>\nint main(void){ bool b = 1; return !b; }\n',
      'class.c': 'class A {};\nint main(void){ return 0; }\n', 'only.h': '#pragma once\nint f(void);\n', 'malloc.cpp': MALLOC
    });
    assert.deepEqual(ccBrief(await assertFormats(L, 'nobool.c', 1)).map(s => s.replace(/^error:1:\d+:/, 'error:1:')), ["error:1:unknown type name 'bool'"], 'gnu17 has no bool without <stdbool.h>');
    assert.deepEqual(await assertFormats(L, 'stdbool.c', 0), []);
    const keyword = await L.go(['--format', 'concise', 'class.c']);
    assert.equal(keyword.code, 1, 'a C++ keyword is not C');
    assert.match(keyword.stdout, /^class\.c:1:\d+: error: /m);
    const header = await L.go(['--format', 'concise', 'only.h']);
    assert.equal(header.code, 2, header.stdout + header.stderr);
    assert.match(header.stdout + header.stderr, /Cannot tell the language of only\.h; use --lang/);
    const named = await L.go(['--lang', 'c', '--format', 'concise', 'only.h']);
    assert.equal(named.code, 1, named.stdout + named.stderr);
    assert.deepEqual(brief(parseFindings('concise', named, 'only.h')).map(s => s.replace(/^warning:1:\d+:/, 'warning:1:')), ['warning:1:#pragma once in main file'], 'with --lang the header is checked as the main file');
    const asC = await L.go(['--lang', 'c', '--format', 'concise', 'malloc.cpp']);
    assert.equal(asC.code, 0, `--lang c beats the .cpp extension: ${asC.stdout}${asC.stderr}`);
  });

  await interpTest('cpp', 'the extension picks C++ (.cpp, .cc, .cxx), --lang c++ is --lang cpp, and the standard is the one the program is built with (gnu++20)', async () => {
    const L = interpLab({
      'a.cpp': CC_SOURCE.semicolon, 'b.cc': CC_SOURCE.semicolon, 'c.cxx': CC_SOURCE.semicolon, 'only.hpp': '#pragma once\nint f();\n',
      'cmp20.cpp': '#include <compare>\nint main(){ return (1 <=> 2) < 0 ? 0 : 1; }\n', 'malloc.c': MALLOC
    });
    for(const file of ['a.cpp', 'b.cc', 'c.cxx']) assert.deepEqual(ccBrief(await assertFormats(L, file, 1)), ["error:2:11:expected ';' before '}' token"], `${file} is C++`);
    assert.deepEqual(await assertFormats(L, 'cmp20.cpp', 0), [], '<=> needs C++20');
    const header = await L.go(['--format', 'concise', 'only.hpp']);
    assert.equal(header.code, 2, header.stdout + header.stderr);
    assert.match(header.stdout + header.stderr, /Cannot tell the language of only\.hpp; use --lang/);
    const asCpp = await L.go(['--lang', 'cpp', '--format', 'concise', 'malloc.c']);
    assert.equal(asCpp.code, 1, `--lang cpp beats the .c extension: ${asCpp.stdout}${asCpp.stderr}`);
    assert.match(plainQuotes(asCpp.stdout), /^malloc\.c:3:\d+: error: invalid conversion from 'void\*' to 'int\*' \[-fpermissive\]$/m, 'C++ does not convert void* by itself');
    const alias = await L.go(['--lang', 'c++', '--format', 'concise', 'malloc.c']);
    assert.equal(alias.code, 1);
    assert.equal(alias.stdout, asCpp.stdout, '--lang c++ is --lang cpp');
  });

  /* An error inside a template is a finding of the file that instantiates it. */
  await interpTest('cpp', 'an error in a template is a finding at the place that instantiates it', async () => {
    const L = interpLab({'tmpl.h': 'template<class T> struct W { void f(){ T::missing(); } };\n', 'inst.cpp': '#include "tmpl.h"\nstruct A{};\nint main(){ W<A> w; w.f(); }\n'});
    const found = await assertFormats(L, 'inst.cpp', 1, ({text}) => assert.match(text, /^inst\.cpp:3:\d+:\s+required from here$/m, 'text keeps the chain of instantiations'));
    assert.deepEqual(found.map(i => `${i.level}:${i.line}`), ['error:3']);
    assert.equal(typeof found[0].column, 'number');
    assert.match(plainQuotes(found[0].message), /^tmpl\.h:1:\d+: 'missing' is not a member of 'A'$/);
  });

  /* ---------- JavaScript and TypeScript: Node.js ---------- */
  const nodeHasTypeScript = !!REAL_INTERP.typescript && spawnSync(REAL_INTERP.typescript, ['--no-warnings', '-e', 'process.exit(typeof require("node:module").stripTypeScriptTypes === "function" ? 0 : 1)']).status === 0;
  async function tsTest(name, fn){
    if(REAL_INTERP.typescript && !nodeHasTypeScript){ skip(`typescript: ${name}`, 'Node without stripTypeScriptTypes (before 22.13)'); return; }
    await interpTest('typescript', name, fn);
  }
  /* A fake interpreter that goes first in PATH. It answers the version probe and runs `body` for anything else, with $f set to the last argument
     (the file). Returns the environment patch to pass with `using`. */
  function fakeInterp(name, banner, body, probe){
    const dir = fresh(`fake-${name}`);
    write(path.join(dir, name), ['#!/bin/bash', `case "$1" in ${probe || '--version'}) echo "${banner}"; exit 0;; esac`, 'f=${@: -1}', body, ''].join('\n'), 0o755);
    return {PATH: `${dir}:${process.env.PATH}`};
  }
  const using = (L, patch) => ({env: Object.assign({}, L.env, patch)});

  const JS = {
    bad: 'const x = ;\nconsole.log(x);\n',                   // SyntaxError on line 1
    dup: 'let a = 1;\nlet a = 2;\n',                          // redeclaration: the error is on line 2
    ok: 'console.log(1);\n'
  };
  await interpTest('javascript', 'syntax errors: four formats show the same findings; the extension or the shebang picks the language', async () => {
    const L = interpLab({
      'bad.js': JS.bad, 'dup.js': JS.dup, 'ok.js': JS.ok,
      'bad.mjs': 'import fs from "node:fs";\nconst = 1;\n', 'bad.cjs': 'module.exports = {;\n',
      'noext-node': '#!/usr/bin/env node\nfunction (\n', 'noext-nodejs': '#!/usr/bin/nodejs\nfunction (\n'
    });
    const bad = await assertFormats(L, 'bad.js', 1, ({text}) => {
      assert.match(text, /^bad\.js:1\nconst x = ;\n\s+\^\nSyntaxError: Unexpected token ';'$/m, 'text keeps the words of node: the place, the line, the marker and the diagnostic');
      assert.ok(!/^\s+at .*\)$|Node\.js v\d/m.test(text.replace(/^Summary:[\s\S]*$/m, '')), 'the stack and the version of node are not repeated');
    });
    assert.deepEqual(bad.map(i => `${i.level}:${i.line}:${i.message}`), ["error:1:Unexpected token ';'"]);
    const dup = await assertFormats(L, 'dup.js', 1);
    assert.deepEqual(dup.map(i => `${i.level}:${i.line}:${i.message}`), ["error:2:Identifier 'a' has already been declared"]);
    assert.deepEqual(await assertFormats(L, 'ok.js', 0), []);
    for(const [file, line] of [['bad.mjs', 2], ['bad.cjs', 1], ['noext-node', 2], ['noext-nodejs', 2]]){
      const r = await L.go(['--format', 'concise', file]);
      assert.equal(r.code, 1, `${file} is JavaScript by its extension or shebang\n${r.stdout}${r.stderr}`);
      assert.deepEqual(parseFindings('concise', r, file).map(i => `${i.level}:${i.line}`), [`error:${line}`], file);
    }
    for(const format of ['text', 'concise', 'github', 'json']){
      const r = await L.go(['--severity', 'error', '--format', format, 'bad.js']);
      assert.equal(r.code, 1, `${format}: --severity error never hides an error`);
    }
    const q = await L.go(['-q', 'bad.js', 'dup.js']);
    assert.equal(q.code, 1);
    assert.equal(q.stdout + q.stderr, '');
    assert.deepEqual(leftovers(L.work).sort(), ['bad.cjs', 'bad.js', 'bad.mjs', 'dup.js', 'noext-node', 'noext-nodejs', 'ok.js']);
  });

  await interpTest('javascript', 'the file is only parsed: nothing runs or is created, and NODE_OPTIONS is ignored', async () => {
    const L = interpLab({
      'body.js': 'require("fs").writeFileSync("ran-body", "x");\nconsole.log(1);\n',
      'plug.js': 'require("fs").writeFileSync("ran-nodeopts", "x");\n',
      'ok.js': JS.ok
    }, {NODE_OPTIONS: '--require ./plug.js'});
    const r = await L.go(['body.js', 'ok.js']);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.deepEqual(leftovers(L.work).sort(), ['body.js', 'ok.js', 'plug.js'], 'the script ran, or NODE_OPTIONS preloaded plug.js');
  });

  await interpTest('javascript', 'a file with import or export is judged exactly as the installed Node judges it', async () => {
    const L = interpLab({'esm.js': 'import fs from "node:fs";\nexport const x = fs;\n', 'top.js': 'const v = await Promise.resolve(1);\nexport default v;\n'});
    for(const file of ['esm.js', 'top.js']){
      const direct = spawnSync(REAL_INTERP.javascript, ['--check', '--', file], {cwd: L.work, env: L.env, encoding: 'utf8'});
      const r = await L.go(['--format', 'concise', file]);
      assert.equal(r.code, direct.status === 0 ? 0 : 1, `${file}: node --check says ${direct.status}, the runner ${r.code}\n${r.stdout}${r.stderr}`);
    }
  });

  /* What the real Node cannot be made to print on demand: odd shapes of the output and bad exit codes. */
  await test('javascript: odd shapes of the output (a source line that reads like a diagnostic, no diagnostic, silence) and exit codes of a failing node, with a fake node', async () => {
    const fake = fakeInterp('node', 'v22.23.4', `case $f in
  lookalike.js) printf '%s\\n' "$PWD/$f:7" '' 'SyntaxError: lookalike source line' '        ^^^^' '' "SyntaxError: Unexpected token ';'" '    at wrapSafe (node:internal/modules/cjs/loader:1713:18)' '' 'Node.js v22.23.4' >&2; exit 1 ;;
  source-only.js) printf '%s\\n' "$PWD/$f:3" 'Error: a source line, not a diagnostic' '^^^^^' >&2; exit 1 ;;
  garbage.js) echo 'boom: something odd' >&2; exit 1 ;;
  silent.js) exit 1 ;;
  nine.js) echo 'node: bad option: --check' >&2; exit 9 ;;
  killed.js) exit 137 ;;
  *) exit 0 ;;
esac`);
    const names = ['lookalike.js', 'source-only.js', 'garbage.js', 'silent.js', 'nine.js', 'killed.js', 'fine.js'];
    const L = interpLab(Object.fromEntries(names.map(n => [n, ':\n'])));
    const r = await L.go(['--format', 'concise', ...names], using(L, fake));
    assert.equal(r.code, 3, `a tool failure wins over the findings\n${r.stdout}${r.stderr}`);
    const found = file => parseFindings('concise', r, file).map(i => `${i.level}:${i.line}:${i.message}`);
    assert.deepEqual(found('lookalike.js'), ["error:7:Unexpected token ';'"], 'the last diagnostic after a blank line wins and the line comes from the first line of the output');
    const sourceOnly = parseFindings('concise', r, 'source-only.js');
    assert.equal(sourceOnly.length, 1);
    assert.equal(sourceOnly[0].line, NO_LINE, 'a source line is not a diagnostic: the finding has no line');
    assert.ok(!/a source line/.test(sourceOnly[0].message), sourceOnly[0].message);
    assert.deepEqual(found('garbage.js'), ['error:null:boom: something odd'], 'an exit code of 1 with nothing recognized is an error with the first message');
    assert.deepEqual(found('silent.js'), ['error:null:Node.js failed on silent.js (exit code 1)']);
    for(const [file, code] of [['nine.js', 9], ['killed.js', 137]]){
      assert.deepEqual(found(file), [], `${file}: an exit code that node does not use for findings is not a finding`);
      assert.ok(r.stderr.includes(`Node.js failed on ${file} (exit code ${code})`), r.stderr);
      assert.ok(r.stdout.includes(`  ${file}: not analyzed (tool unavailable or failed)\n`), r.stdout);
    }
    assert.ok(r.stderr.includes('    node: bad option: --check\n'), 'the first lines of the tool error are shown');
    assert.ok(r.stdout.includes('  fine.js: clean\n'));
  });

  const TS = {
    bad: 'const x: number = ;\nconsole.log(x);\n',                                                   // line 1
    enum: 'const n = 1;\nenum Color { Red, Green }\nconsole.log(Color.Red, n);\n',                   // Node does not run enum without a transform: line 2
    ok: 'interface Point { x: number; y: number }\nfunction norm<T extends Point>(p: T): number {\n  return Math.hypot(p.x, p.y);\n}\nconsole.log(norm({x: 3, y: 4}));\n'
  };
  await tsTest('syntax errors and syntax Node does not run: four formats show the same findings; .tsx is not TypeScript', async () => {
    const L = interpLab({'bad.ts': TS.bad, 'enum.ts': TS.enum, 'ok.ts': TS.ok, 'bad.mts': TS.bad, 'bad.cts': TS.bad, 'page.tsx': 'const a = <div/>;\n'});
    const bad = await assertFormats(L, 'bad.ts', 1, ({text}) => {
      assert.match(text, /^bad\.ts:1\nconst x: number = ;\n/m, 'text keeps the place and the source line of node');
      assert.ok(text.includes('SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: '), 'and the diagnostic with its code');
      assert.ok(!/^\s+at .*\)$/m.test(text), 'without the stack');
    });
    assert.equal(bad.length, 1);
    assert.equal(bad[0].line, 1);
    assert.ok(bad[0].message.endsWith(' [ERR_INVALID_TYPESCRIPT_SYNTAX]'), `the code of the error closes the message: ${bad[0].message}`);
    const en = await assertFormats(L, 'enum.ts', 1);
    assert.equal(en.length, 1);
    assert.equal(en[0].line, 2, 'syntax that Node strips only with a transform is a finding on its line');
    assert.ok(en[0].message.endsWith(' [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]'), en[0].message);
    assert.deepEqual(await assertFormats(L, 'ok.ts', 0), [], 'interfaces and generics are only types and pass');
    for(const file of ['bad.mts', 'bad.cts']){
      const r = await L.go(['--format', 'concise', file]);
      assert.equal(r.code, 1, `${file} is TypeScript by its extension`);
      assert.deepEqual(parseFindings('concise', r, file).map(i => `${i.level}:${i.line}`), ['error:1'], file);
    }
    const tsx = await L.go(['page.tsx']);
    assert.equal(tsx.code, 2, '.tsx needs JSX, which this check does not read: it is not taken for TypeScript');
    assert.deepEqual(leftovers(L.work).sort(), ['bad.cts', 'bad.mts', 'bad.ts', 'enum.ts', 'ok.ts', 'page.tsx']);
  });

  await test('typescript: an error without a place and a node that crashes, with a fake node', async () => {
    const fake = fakeInterp('node', 'v22.23.4', `case "$*" in *'process.exit(typeof'*) exit 0 ;; esac
case $f in
  noplace.ts) echo "SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: Expression expected" >&2; exit 1 ;;
  crash.ts) echo "node: out of memory" >&2; exit 134 ;;
  *) exit 0 ;;
esac`);
    const L = interpLab({'noplace.ts': ':\n', 'crash.ts': ':\n', 'fine.ts': ':\n'});
    const r = await L.go(['--format', 'concise', 'noplace.ts', 'crash.ts', 'fine.ts'], using(L, fake));
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.deepEqual(parseFindings('concise', r, 'noplace.ts').map(i => `${i.level}:${i.line}:${i.message}`), ['error:null:Expression expected [ERR_INVALID_TYPESCRIPT_SYNTAX]']);
    assert.ok(r.stderr.includes('Node.js failed on crash.ts (exit code 134)'), r.stderr);
    assert.ok(r.stdout.includes('  fine.ts: clean\n'));
  });

  /* The Node of the system with one function changed by a preload: module.stripTypeScriptTypes missing (a Node before 22.13) or failing with a plain string. */
  function nodeWith(mode){
    const dir = fresh('node-with');
    const preload = write(path.join(dir, 'preload.js'), mode === 'missing'
      ? 'delete require("node:module").stripTypeScriptTypes;\n'
      : 'require("node:module").stripTypeScriptTypes = () => { throw "a plain string failure"; };\n');
    write(path.join(dir, 'node'), `#!/bin/bash\nexec "${REAL_INTERP.typescript}" --require "${preload}" "$@"\n`, 0o755);
    return {PATH: `${dir}:${process.env.PATH}`};
  }
  await tsTest('a Node without module.stripTypeScriptTypes (before 22.13) cannot check: said once, exit 3, never a finding; JavaScript is still checked', async () => {
    const L = interpLab({'a.ts': 'const a: number = 1;\n', 'b.ts': 'const b: number = ;\n', 'ok.js': JS.ok});
    const r = await L.go(['--format', 'concise', 'a.ts', 'b.ts', 'ok.js'], using(L, nodeWith('missing')));
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stderr, /This Node\.js \(\S*\d+\.\d+\.\d+\S*\) cannot check TypeScript: module\.stripTypeScriptTypes is missing/);
    assert.ok(r.stderr.includes('Node.js 22.13 or later'), 'it says which Node is needed');
    assert.equal(r.stderr.split('cannot check TypeScript').length - 1, 1, 'said once, not once per file');
    assert.deepEqual(parseFindings('concise', r, 'b.ts'), [], 'a Node that cannot check says nothing about the syntax error');
    for(const file of ['a.ts', 'b.ts']) assert.ok(r.stdout.includes(`  ${file}: not analyzed (tool unavailable or failed)\n`), `${file}\n${r.stdout}`);
    assert.ok(r.stdout.includes('  ok.js: clean\n'), 'the same Node still checks JavaScript');
  });
  await tsTest('a failure of the check that Node does not describe as an error of the source is still an error, never a green', async () => {
    const L = interpLab({'a.ts': 'const a: number = 1;\n'});
    const r = await L.go(['--format', 'concise', 'a.ts'], using(L, nodeWith('throw')));
    assert.equal(r.code, 1, r.stdout + r.stderr);
    assert.deepEqual(parseFindings('concise', r, 'a.ts').map(i => `${i.level}:${i.line}:${i.message}`), ['error:null:a plain string failure']);
  });

  /* A source line of the context that reads like a stack frame (four spaces and "at ") comes before the diagnostic: it is not a frame. */
  await tsTest('a source line that reads like a stack frame (four spaces and "at ") keeps its diagnostic: only the closing frames are cut', async () => {
    const L = interpLab({
      'plain.ts': 'let x: number = 1;\n    at foo bar\nlet y = 2;\n',   // a plain syntax error: the context shows the line as it is
      'enum.ts': 'enum E {\nat = 1,\nB = 2\n}\n'                      // syntax Node does not run: its context carries a prefix of four spaces
    });
    const plain = await assertFormats(L, 'plain.ts', 1, ({text}) => {
      assert.ok(text.includes('\n    at foo bar\n'), `the source line stays in the text\n${text}`);
      assert.ok(text.includes('SyntaxError [ERR_INVALID_TYPESCRIPT_SYNTAX]: '), `and so does the diagnostic\n${text}`);
      assert.ok(!/node:internal/.test(text), `without the stack\n${text}`);
    });
    assert.deepEqual(plain.map(i => `${i.level}:${i.line}`), ['error:2']);
    assert.ok(plain[0].message.endsWith(' [ERR_INVALID_TYPESCRIPT_SYNTAX]'), `the diagnostic is not lost: ${plain[0].message}`);
    const en = await assertFormats(L, 'enum.ts', 1, ({text}) => {
      assert.ok(text.includes('\n    at = 1,\n'), `the line of the context with its prefix stays\n${text}`);
      assert.ok(!/node:internal/.test(text), `without the stack\n${text}`);
    });
    assert.deepEqual(en.map(i => `${i.level}:${i.line}`), ['error:1']);
    assert.ok(en[0].message.endsWith(' [ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX]'), `the diagnostic is not lost: ${en[0].message}`);
  });
  await interpTest('javascript', 'a source line that reads like a stack frame stays in the text, and the frames after the diagnostic do not', async () => {
    const L = interpLab({'at.js': 'const a = 1;\n    at foo bar\n'});
    const found = await assertFormats(L, 'at.js', 1, ({text}) => {
      assert.ok(text.includes('\n    at foo bar\n'), `the source line stays in the text\n${text}`);
      assert.match(text, /^SyntaxError: /m, 'with its diagnostic');
      assert.ok(!/node:internal|Node\.js v\d/.test(text), `and the stack and the version of node are not repeated\n${text}`);
    });
    assert.deepEqual(found.map(i => `${i.level}:${i.line}`), ['error:2']);
  });

  /* ===================== hostile text never reaches the terminal ===================== */
  /* A terminal acts on ESC sequences, on BEL, backspace, CR and the like, and a UTF-8 terminal also on the C1 characters (U+009B is a CSI). Neither the
     names of the analyzed files nor what the tools print may carry any of them, in any format and whatever the locale: [[:cntrl:]] alone knows only
     ASCII in the C and POSIX locales. TAB and newline are the only controls the output may keep. */
  const HOSTILE = '\x1b[31m\u009b31m\x7f\x07';
  const HOSTILE_NAMES = ['a\x1b[31mred', 'a\u009b31mc1', 'a\x7fdel', 'a\x07bel', 'a\x1b]0;pwned\x07osc', 'a\b\r\x0bbs', 'a\nb\x0cnl'];
  const RAW_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;
  const LOCALES = ['C.UTF-8', 'C'];
  const rawControl = text => { const m = RAW_CONTROL.exec(text); return m ? JSON.stringify(text.slice(Math.max(0, m.index - 30), m.index + 30)) : ''; };
  /* The same source in each language, with the hostile text where the tool echoes it (the source line of the diagnostic). */
  const CONTROL_SOURCE = {
    bash: ['sh', `#!/bin/bash\necho $x ${HOSTILE}\n`],
    python: ['py', `x = (${HOSTILE}\n`],
    javascript: ['js', `var a = ${HOSTILE};\n`],
    typescript: ['ts', `const a: number = ${HOSTILE};\n`],
    go: ['go', `package main\nfunc main() {\n\t${HOSTILE}\n}\n`],
    php: ['php', `<?php\n$a = ${HOSTILE};\n`],
    perl: ['pl', `my $x = ${HOSTILE};\nprint "a" "b";\n`],
    ruby: ['rb', `x = ${HOSTILE}\ny = = 2\n`],
    rust: ['rs', `fn main() { let x: i32 = ${HOSTILE}; }\n`],
    lua: ['lua', `x = "${HOSTILE}\n`],
    c: ['c', `#error ${HOSTILE}\n`],
    cpp: ['cpp', `#error ${HOSTILE}\n`]
  };
  /* Runs the four formats in both locales over every hostile name; the tool must see a finding each time (exit 1) so an empty output proves nothing. */
  async function assertNoRawControls(L, lang, extraArgs){
    const [ext, body] = CONTROL_SOURCE[lang];
    const files = HOSTILE_NAMES.map(name => `${name}.${ext}`);
    for(const file of files) write(path.join(L.work, file), body);
    for(const locale of LOCALES) for(const format of ['text', 'concise', 'json', 'github']){
      const label = `${lang} ${format} ${locale}`;
      const r = await L.go([...(extraArgs || []), '--lang', lang, '--format', format, '--', ...files], {env: Object.assign({}, L.env, {LC_ALL: locale, LANG: locale})});
      assert.equal(r.code, 1, `${label}: ${JSON.stringify(r.stdout + r.stderr)}`);
      assert.ok(r.stdout.length > 0, `${label}: nothing on stdout`);
      assert.equal(rawControl(r.stdout + r.stderr), '', `${label}: a raw control character reached the terminal`);
      if(format === 'json'){
        const items = JSON.parse(r.stdout);
        assert.ok(items.length >= files.length, `${label}: ${items.length} findings for ${files.length} files`);
        assert.ok(items.some(i => String(i.file || i.filename).includes('a\x7fdel')), `${label}: the JSON no longer carries the name (escaped) for consumers`);
      }
    }
    assert.deepEqual(leftovers(L.work).sort(), files.slice().sort(), `${lang}: nothing was left next to the scripts`);
  }
  if(REAL.shellcheck) await test('bash: hostile names and source lines never reach the terminal, in four formats and with and without UTF-8 (real ShellCheck)', () => assertNoRawControls(realLab(), 'bash'));
  else skip('bash: hostile names and source lines never reach the terminal', 'ShellCheck not installed');
  /* ShellCheck prints with the encoding of the locale: in C or POSIX its text format stops at the first non-ASCII character of the source line. */
  if(REAL.shellcheck) await test('ShellCheck: a non-ASCII source line is shown whole in the C locale too (the runner gives ShellCheck a UTF-8 locale)', async () => {
    const L = realLab({'acc.sh': '#!/bin/bash\necho $x café ñ\n'});
    for(const locale of LOCALES) for(const format of ['text', 'concise', 'github']){
      const r = await L.go(['--format', format, 'acc.sh'], {env: Object.assign({}, L.env, {LC_ALL: locale, LANG: locale})});
      assert.equal(r.code, 1, `${format} ${locale}: ${r.stderr}`);
      assert.ok(/SC2086/.test(r.stdout), `${format} ${locale}: the findings are complete\n${r.stdout}`);
      if(format === 'text') assert.ok(r.stdout.includes('echo $x café ñ'), `${locale}: the source line is shown whole\n${r.stdout}`);
      assert.ok(!/commitBuffer|cannot encode/.test(r.stdout + r.stderr), `${format} ${locale}: ShellCheck could not print\n${r.stderr}`);
    }
  });
  if(REAL.ruff) await test('python: hostile names and source lines never reach the terminal, in four formats and with and without UTF-8 (real Ruff)', () => assertNoRawControls(realLab(), 'python'));
  else skip('python: hostile names and source lines never reach the terminal', 'Ruff not installed');
  for(const lang of ['javascript', 'typescript', 'go', 'php', 'perl', 'ruby', 'rust', 'lua', 'c', 'cpp']){
    if(lang === 'typescript' && REAL_INTERP.typescript && !nodeHasTypeScript){ skip('typescript: hostile names never reach the terminal', 'Node without stripTypeScriptTypes (before 22.13)'); continue; }
    await interpTest(lang, 'hostile names and source lines never reach the terminal, in four formats and with and without UTF-8', () => assertNoRawControls(interpLab({}), lang, lang === 'perl' ? ['--allow-perl-c'] : []));
  }

  /* What the real tools cannot be made to print on demand: hostile text in every message, in a failure and in the JSON of the tools themselves. */
  const HOSTILE_SC = `#!/bin/bash
case "$1" in --version) printf 'ShellCheck - shell script analysis tool\\nversion: 0.11.0\\n'; exit 0;; esac
fmt=; prev=; for a in "$@"; do [ "$prev" = -f ] && fmt=$a; prev=$a; done
H=$'\\x1b[31m\\xc2\\x9b31m\\x7f\\x07'
HJ='\\u001b[31m'$'\\xc2\\x9b31m\\x7f''\\u0007'  # in JSON the tools write ESC and BEL escaped; DEL and the C1 characters raw
[ -z "\${HOSTILE_FAIL:-}" ] || { printf 'boom %s\\n' "$H" >&2; exit "$HOSTILE_FAIL"; }
case $fmt in tty|gcc) [ -z "\${HOSTILE_NOISE:-}" ] || printf 'noise %s\\n' "$H" >&2 ;; *) ;; esac
case $fmt in
  json) printf '[{"file":"a.sh","line":1,"endLine":1,"column":1,"endColumn":2,"level":"warning","code":2086,"message":"hostile %s","fix":null}]' "$HJ" ;;
  gcc) printf 'a.sh:1:1: warning: hostile %s [SC2086]\\n' "$H" ;;
  tty) printf '\\nIn a.sh line 1:\\nhostile %s\\n\\n' "$H" ;;
  *) ;;
esac
exit 1
`;
  const HOSTILE_RUFF = `#!/bin/bash
case "$1" in --version) echo 'ruff 0.17.4'; exit 0;; esac
fmt=; prev=; for a in "$@"; do [ "$prev" = --output-format ] && fmt=$a; prev=$a; done
H=$'\\x1b[31m\\xc2\\x9b31m\\x7f\\x07'
HJ='\\u001b[31m'$'\\xc2\\x9b31m\\x7f''\\u0007'
[ -z "\${HOSTILE_FAIL:-}" ] || { printf 'boom %s\\n' "$H" >&2; exit "$HOSTILE_FAIL"; }
case $fmt in
  json) printf '[{"cell":null,"code":"F401","end_location":{"column":9,"row":1},"filename":"%s/a.py","fix":null,"location":{"column":8,"row":1},"message":"hostile %s","noqa_row":1,"url":null}]' "$PWD" "$HJ" ;;
  github) printf '::error title=Ruff (F401),file=%s/a.py,line=1,col=8,endLine=1,endColumn=9::a.py:1:8: F401 hostile %s\\n' "$PWD" "$H" ;;
  concise) printf 'a.py:1:8: F401 hostile %s\\n' "$H" ;;
  *) printf 'a.py:1:8: F401 hostile %s\\n  |\\n1 | import os %s\\n  |        ^^ F401\\n' "$H" "$H" ;;
esac
exit 1
`;
  await test('hostile tool output: messages, source lines, the JSON of ShellCheck and Ruff and a failure text never reach the terminal, in four formats and with and without UTF-8', async () => {
    for(const [name, file, body] of [['ShellCheck', 'a.sh', HOSTILE_SC], ['Ruff', 'a.py', HOSTILE_RUFF]]){
      const L = stubLab({[file]: ':\n'});
      write(path.join(L.sandbox, 'stubbin', name.toLowerCase()), body, 0o755);
      for(const locale of LOCALES){
        const env = Object.assign({}, L.env, {LC_ALL: locale, LANG: locale});
        for(const format of ['text', 'concise', 'json', 'github']){
          const label = `${name} ${format} ${locale}`;
          const r = await L.go(['--format', format, file], {env});
          assert.equal(r.code, 1, `${label}: ${JSON.stringify(r.stdout + r.stderr)}`);
          assert.ok(r.stdout.includes('hostile'), `${label}: the message is shown\n${JSON.stringify(r.stdout)}`);
          assert.equal(rawControl(r.stdout + r.stderr), '', `${label}: a raw control character reached the terminal`);
          if(format === 'json'){
            const [item] = JSON.parse(r.stdout);
            assert.equal(item.message, `hostile ${HOSTILE}`, `${label}: JSON consumers get the message back intact`);
          }
        }
        if(name === 'ShellCheck') for(const format of ['text', 'concise', 'github']){
          const noisy = await L.go(['--format', format, file], {env: Object.assign({}, env, {HOSTILE_NOISE: '1'})});
          assert.equal(noisy.code, 1, `${name} ${format} ${locale} with stderr noise: ${JSON.stringify(noisy.stdout + noisy.stderr)}`);
          assert.equal(rawControl(noisy.stdout + noisy.stderr), '', `${name} ${format} ${locale}: what ShellCheck writes to stderr while displaying reached the terminal raw`);
        }
        const failed = await L.go(['--format', 'concise', file], {env: Object.assign({}, env, {HOSTILE_FAIL: '2'})});
        assert.equal(failed.code, 3, `${name} ${locale}: ${JSON.stringify(failed.stdout + failed.stderr)}`);
        assert.ok(failed.stderr.includes('    boom '), `${name} ${locale}: the first lines of the tool error are shown`);
        assert.equal(rawControl(failed.stdout + failed.stderr), '', `${name} ${locale}: the text of a failure reached the terminal raw`);
      }
    }
  });

  await test('hostile interpreter output (a fake ruby): messages in warnings and errors never reach the terminal, in four formats and with and without UTF-8', async () => {
    const fake = fresh('fake-ruby');
    write(path.join(fake, 'ruby'), [
      '#!/bin/bash',
      '[ "$1" = --version ] && { echo "ruby 3.3.6 (2024-11-05 revision 75015d4c1f) [x86_64-linux]"; exit 0; }',
      'f=${@: -1}',
      "H=$'\\x1b[31m\\xc2\\x9b31m\\x7f\\x07'",
      'printf "%s:2: warning: hostile %s\\n" "$f" "$H" >&2',
      'printf "ruby: %s:3: syntax error found, hostile %s (SyntaxError)\\n  1 | x = %s\\n> 3 | def\\n" "$f" "$H" "$H" >&2',
      'exit 1', ''].join('\n'), 0o755);
    const L = interpLab({'bad.rb': 'x = 1\n'}, {PATH: `${fake}:${process.env.PATH}`});
    for(const locale of LOCALES) for(const format of ['text', 'concise', 'json', 'github']){
      const label = `${format} ${locale}`;
      const r = await L.go(['--format', format, 'bad.rb'], {env: Object.assign({}, L.env, {LC_ALL: locale, LANG: locale})});
      assert.equal(r.code, 1, `${label}: ${JSON.stringify(r.stdout + r.stderr)}`);
      assert.ok(r.stdout.includes('hostile'), `${label}: the message is shown`);
      assert.equal(rawControl(r.stdout + r.stderr), '', `${label}: a raw control character reached the terminal`);
      if(format === 'json') assert.deepEqual(JSON.parse(r.stdout).map(i => i.message), [`hostile ${HOSTILE}`, `syntax error found, hostile ${HOSTILE}`].map(m => m.replace(/ \(SyntaxError\)$/, '')));
    }
  });

  if(!FILTER) await test('runtime coverage contract: every function marked here is actually invoked', () => {
    const actual = H.getTestFunctionCoverage();
    const missing = [...covered].filter(name => !actual.has(name));
    assert.deepEqual(missing, [], 'marked functions never invoked: ' + missing.join(', '));
  });

  const failed = results.filter(r => !r.ok);
  for(const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} lint_runner: ${r.name}${r.ok ? '' : '\n' + r.error}`);
  for(const s of skipped) console.log(`SKIP lint_runner: ${s.name} (${s.reason})`);
  console.log(`Lint runner: ${results.length - failed.length}/${results.length}${skipped.length ? `, ${skipped.length} skipped` : ''}`);
  if(FILTER && results.length === 0){ console.error(`No test matches LINT_TEST_FILTER=${FILTER}`); process.exitCode = 3; }
  else if(failed.length) process.exitCode = 1;
}

main()
  .catch(error => { console.error(error.stack || error); process.exitCode = 1; })
  .finally(() => { try{ fs.rmSync(WORK, {recursive: true, force: true}); }catch(e){ /* best effort */ } });
