#!/usr/bin/env node
'use strict';

/* The Dev Log link in a real browser, with no simulator. The real page of the program and the real Dev Log page are served from one
   local origin (direct transport), from two origins and from disk with file:// (bridge, which asks the person in the Dev Log tab),
   and Chromium (through Playwright) works the program the way a person does: it opens Settings, turns Dev Log on, types
   the address, presses "Connect and test" (which opens the Dev Log tab), answers the permission the bridge asks in that tab and saves.
   The memory tools then run through window.LinuxScripterAgent, and what they wrote is read back with window.BitacoraAPI in the Dev Log
   tab.
   One test serves a copy of the program whose calls wait 1.5 s instead of 10 s: a reloaded Dev Log tab leaves every call unanswered
   until the person allows the program, and each of those waits would last 10 s.
   Two tests record what crosses the bridge while the memory tools read notes: with the real Dev Log (which offers listVersions, getVersion
   and getText) the notes are read with listVersions and getText, and with a copy served without those three reads, as an older Dev Log
   would, the program reads them with getProject, gives the same answers and sends nothing the page lacks.
   One test holds the 49 operations of window.BitacoraAPI as a table (15 that the bridge lets through, 1 that the program derives, 14 that
   only the assistant of Dev Log uses, 19 that nothing in the program calls): describe() and the page name the same 49, hello offers the
   15, the other 34 are refused through the bridge with no dialog and no change, the program refuses them before the trip, and the Help
   gives the same counts. Two tests drive the chat of the program with a model server of its own (startChatModel), through the bridge
   and with the direct transport: five messages use the twelve memory tools against the real Dev Log, the View in Dev Log button of a
   note card sends selectVersion, and after memory.resume a sixth message whose action block does not run is announced once.
   Three more tests give Dev Log a model of its own (the two chat tests do too), a local server that answers like LM Studio
   (startFakeModel), so that memory.ask has an assistant to ask; the last one makes that model answer with action markers, to see which
   deletions Dev Log asks the person to confirm in its tab. DEVLOG_E2E_FILTER="regex" runs only the tests whose name matches it
   (case-insensitive); a filter that matches none fails the run.
   BITACORA_HTML is the path of bitacora-dev.html. Without it (or with a path that does not exist), without Playwright or without a
   Chromium that starts, the test is skipped and exits 0; REQUIRE_DEVLOG_E2E=1 turns the skip into a failure. NODE_PATH may point to
   Playwright and PLAYWRIGHT_BROWSERS_PATH to its browsers. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const PROGRAM_HTML = path.join(ROOT, 'script', 'LinuxMint-Scripter.html');
const DEVLOG_HTML = process.env.BITACORA_HTML ? path.resolve(process.env.BITACORA_HTML) : '';
const GENERAL = 'LinuxMint Scripter · General'; // the Dev Log project of work that belongs to no project of the program
const TEST_MS = 90000;
const FAST_CALL_MS = 1500; // what a call waits in the copy of the program made for the test that waits for the person (10000 in the program)

const results = [];
const FILTER = process.env.DEVLOG_E2E_FILTER ? new RegExp(process.env.DEVLOG_E2E_FILTER, 'i') : null;

function skip(reason){
  if(process.env.REQUIRE_DEVLOG_E2E === '1'){
    console.log(`FAIL test_devlog_e2e: ${reason} (REQUIRE_DEVLOG_E2E=1)`);
    process.exitCode = 1;
    return;
  }
  console.log(`SKIP test_devlog_e2e: ${reason}`);
}

function loadChromium(){
  for(const name of ['playwright', 'playwright-core']){
    try{ return require(name).chromium; }catch(_error){ /* try the next package */ }
  }
  return null;
}

async function test(name, fn){
  if(FILTER && !FILTER.test(name)) return;
  const started = Date.now();
  let timer = null;
  try{
    await Promise.race([
      fn(),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`the test took more than ${TEST_MS / 1000} s`)), TEST_MS); })
    ]);
    results.push({ok: true, name, ms: Date.now() - started});
  }catch(error){
    results.push({ok: false, name, ms: Date.now() - started, error: String(error && error.stack || error)});
  }finally{
    clearTimeout(timer);
  }
}

async function until(check, what, ms){
  const limit = Date.now() + (ms || 10000);
  for(;;){
    const value = await check();
    if(value) return value;
    if(Date.now() > limit) throw new Error('timed out waiting for ' + what);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The program joins the parts of the connection line with no-break spaces so the card never splits them.
const plain = text => text.replace(/\u00a0/g, ' ');

// Serves the pages under fixed paths and nothing else: any other path is a 404.
function startServer(files){
  const server = http.createServer((request, response) => {
    const file = files[new URL(request.url, 'http://local').pathname];
    if(!file){
      response.writeHead(404, {'Content-Type': 'text/plain'});
      response.end('not found');
      return;
    }
    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
    fs.createReadStream(file).pipe(response);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({server, base: 'http://127.0.0.1:' + server.address().port}));
  });
}

// A model server in the style of LM Studio, on its own port so that Dev Log reaches it across origins (CORS is answered). model.answer(body)
// gives the text of the reply, or {status, body} for an HTTP failure; model.requests keeps the body of every chat request received.
function startFakeModel(){
  const requests = [];
  const model = {requests, answer: () => 'ok'};
  const server = http.createServer((request, response) => {
    const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] || '*'};
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      if(request.method === 'OPTIONS'){ response.writeHead(204, cors); response.end(); return; }
      if(request.method === 'GET'){ response.writeHead(200, {...cors, 'Content-Type': 'application/json'}); response.end(JSON.stringify({data: [{id: 'fake-model'}]})); return; }
      let body = {};
      try{ body = JSON.parse(raw); }catch(_error){ /* an unreadable body is kept as {} */ }
      requests.push(body);
      const out = model.answer(body);
      const failure = out && typeof out === 'object';
      response.writeHead(failure ? out.status : 200, {...cors, 'Content-Type': 'application/json'});
      response.end(JSON.stringify(failure ? out.body : {choices: [{message: {role: 'assistant', content: out}}]}));
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(Object.assign(model, {server, base: 'http://127.0.0.1:' + server.address().port + '/v1'})));
  });
}

// Anything a person would notice: an uncaught error, a console error other than a failed network request (the program probes a
// local model server that is not there), or a dialog.
function watch(page, label, problems){
  page.on('pageerror', error => problems.push(`${label}: page error: ${error.message}`));
  page.on('console', message => {
    if(message.type() === 'error' && !/Failed to load resource/.test(message.text())) problems.push(`${label}: console error: ${message.text().slice(0, 200)}`);
  });
  page.on('dialog', dialog => {
    problems.push(`${label}: dialog: ${dialog.type()}`);
    dialog.dismiss().catch(() => {});
  });
}

// A program page in a clean browser context: no stored settings, so nothing is connected until the clicks say so. where names the
// pages: {program, devlog} addresses; by default both come from the origin of the first server.
async function withProgram(world, fn, where){
  const context = await world.browser.newContext({locale: 'en-US', viewport: {width: 1280, height: 900}});
  context.setDefaultTimeout(15000);
  const session = {context, page: await context.newPage(), problems: [], base: world.base,
    programUrl: where && where.program || world.base + '/program.html', devUrl: where && where.devlog || world.base + '/devlog.html'};
  watch(session.page, 'program', session.problems);
  context.on('page', tab => watch(tab, 'dev log tab', session.problems));
  try{
    await openProgram(session);
    await fn(session);
  }finally{
    await context.close();
  }
}

async function openProgram(session){
  await session.page.goto(session.programUrl);
  await session.page.waitForFunction(() => window.LinuxScripterAgent && typeof window.LinuxScripterAgent.call === 'function');
}

const tool = (session, name, args) => session.page.evaluate(([toolName, toolArgs]) => window.LinuxScripterAgent.call(toolName, toolArgs), [name, args || {}]);
const devlog = (tab, op, args) => tab.evaluate(([operation, operationArgs]) => window.BitacoraAPI[operation](operationArgs), [op, args || {}]);
const devTabs = session => session.context.pages().filter(page => page.url().startsWith(session.devUrl));

// What a person does: open Settings when it is closed, turn Dev Log on, type its address and press "Connect and test".
// newTab: the press opens a tab (the first time, or after the tab was closed); otherwise the tab that is already open is reused.
// choice: 'allow' or 'cancel' answers the permission the bridge asks in the Dev Log tab (the direct transport asks nothing: leave it out).
// Returns {tab, asked}; asked is what the dialog showed.
async function connectByClicks(session, newTab, choice){
  const page = session.page;
  if(!(await page.locator('#devlogCard').isVisible())) await page.click('#btnSettings');
  if(!(await page.isChecked('#devlogEnabledToggle'))) await page.click('label[for=devlogEnabledToggle]');
  await page.fill('#devlogUrlInput', session.devUrl);
  let tab = null;
  if(newTab) [tab] = await Promise.all([session.context.waitForEvent('page'), page.click('#btnDevlogConnect')]);
  else await page.click('#btnDevlogConnect');
  tab = tab || devTabs(session)[0];
  const asked = choice ? await answerDialog(tab, choice) : null;
  await page.waitForSelector('#devlogLink[data-state=' + (choice === 'cancel' ? 'failed' : 'connected') + ']');
  return {tab, asked};
}

// The permission of the bridge: the dialog of the Dev Log tab. Returns its title and text and which button has the focus (0 is Cancel).
async function answerDialog(tab, choice){
  await tab.waitForSelector('#modalLayer.open .bridge-ask');
  const asked = await tab.evaluate(() => ({title: document.querySelector('#modalLayer .modal-head h3').textContent, text: document.querySelector('#modalLayer .bridge-ask p').textContent, focus: document.activeElement.dataset.modalAction}));
  await tab.click('#modalLayer [data-modal-action="' + (choice === 'allow' ? 1 : 0) + '"]');
  await tab.waitForSelector('#modalLayer.open', {state: 'detached'});
  return asked;
}

async function saveSettings(session){
  await session.page.click('#btnSaveSettings');
  await session.page.waitForSelector('#devlogCard', {state: 'hidden'});
}

// The settings are on, connected and saved: the state the memory tools need.
async function connectAndSave(session){
  await connectByClicks(session, true);
  await saveSettings(session);
  const tabs = devTabs(session);
  assert.equal(tabs.length, 1, 'one Dev Log tab');
  return tabs[0];
}

// Nothing a person would notice went wrong, and the only tabs are the program and its one Dev Log tab.
function assertQuiet(session){
  assert.deepEqual(session.problems, []);
  assert.equal(session.context.pages().length, 2, 'the program and one Dev Log tab');
}

// A copy of the program whose calls wait FAST_CALL_MS: the only change, and it must be found once.
function writeFastProgram(folder){
  const line = 'const BITACORA_CALL_MS = 10000;';
  const source = fs.readFileSync(PROGRAM_HTML, 'utf8');
  assert.equal(source.split(line).length - 1, 1, 'the program sets the time a call waits in one place: ' + line);
  const file = path.join(folder, 'program-fast.html');
  fs.writeFileSync(file, source.replace(line, 'const BITACORA_CALL_MS = ' + FAST_CALL_MS + ';'));
  return file;
}

// What the Dev Log card of Settings shows. Settings is opened and closed with its own button and never saved: saving reads Dev Log once more.
async function settingsCard(session){
  await session.page.click('#btnSettings');
  await session.page.waitForSelector('#devlogCard', {state: 'visible'});
  const card = {state: await session.page.getAttribute('#devlogLink', 'data-state'), text: plain(await session.page.innerText('#devlogLink'))};
  await session.page.click('#btnCloseSettings');
  await session.page.waitForSelector('#devlogCard', {state: 'hidden'});
  return card;
}

// A copy of Dev Log from before the three reads: only its list of bridge operations changes, the page keeps all of BitacoraAPI.
function writeOldDevLog(folder){
  const reads = "listVersions:'data',getVersion:'data',getText:'data',";
  const source = fs.readFileSync(DEVLOG_HTML, 'utf8');
  assert.equal(source.split(reads).length - 1, 1, 'Dev Log lists the three reads once in its bridge: ' + reads);
  const file = path.join(folder, 'devlog-old.html');
  fs.writeFileSync(file, source.replace(reads, ''));
  return file;
}

// Records what the program sends to the Dev Log tab through the bridge, in order: the listener sees each request before the bridge answers it.
async function recordBridge(tab){
  await tab.evaluate(() => {
    window.__bridgeOps = [];
    window.addEventListener('message', event => {
      const data = event.data;
      if(data && data.type === 'bitacora-api' && data.op !== 'hello') window.__bridgeOps.push([data.op, data.args || null]);
    }, true);
  });
}
const takeBridgeOps = tab => tab.evaluate(() => window.__bridgeOps.splice(0));

// Two notes written, then memory.versions, memory.get and memory.search, with what crossed the bridge for each; `all` keeps every operation
// seen. Each write starts a re-read of the memory that nothing waits for, and the calls of the link run one at a time, so the two
// memory.status calls end after those re-reads and what the three reads send afterwards is their own.
async function readNotesAndLogBridge(session, tab){
  const all = [];
  const run = async (name, args) => {
    const answer = await tool(session, name, args);
    assert.equal(answer.ok, true, name + ': ' + JSON.stringify(answer));
    all.push(...(await takeBridgeOps(tab)));
    return answer;
  };
  await run('memory.link', {mode: 'create', goal: 'Back up the home folder with rsync'});
  await run('memory.note', {type: 'decision', title: 'Copy with rsync', what: 'Copy the home folder with rsync -a', why: 'It sends only what changed'});
  await run('memory.note', {type: 'milestone', title: 'First copy done', what: 'The first copy finished'});
  await run('memory.status');
  await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
  await run('memory.status');
  const seen = {all};
  for(const [key, name, args] of [['versions', 'memory.versions', {}], ['get', 'memory.get', {version: '1.1'}], ['search', 'memory.search', {query: 'rsync'}]]){
    const answer = await tool(session, name, args);
    assert.equal(answer.ok, true, name + ': ' + JSON.stringify(answer));
    const ops = await takeBridgeOps(tab);
    all.push(...ops);
    seen[key] = {data: answer.data, ops};
  }
  const [project] = (await devlog(tab, 'listProjects')).data;
  seen.projectId = project.id;
  seen.noteId = (await devlog(tab, 'getProject', {id: project.id})).data.versions.find(note => note.version === '1.1').id;
  return seen;
}

// The answers of the three reads: the same whichever operations the program used to get them.
function assertNoteAnswers(seen){
  assert.deepEqual(seen.versions.data, {total: 3, versions: [
    {version: '1.0', type: 'brief', line: '[brief] General'},
    {version: '1.1', type: 'decision', line: '[decision] Copy with rsync'},
    {version: '1.2', type: 'milestone', line: '[milestone] First copy done'}]});
  assert.deepEqual([seen.get.data.version, seen.get.data.type], ['1.1', 'decision']);
  assert.match(seen.get.data.text, /^\[decision\] Copy with rsync\nWhat: Copy the home folder with rsync -a\nWhy: It sends only what changed\n/);
  assert.deepEqual([seen.search.data.total, seen.search.data.results.map(item => item.version).sort()], [2, ['1.0', '1.1']]);
}

// 13 calls of ten memory tools (all but memory.ask and memory.resume): memory.status opens and closes the list, and memory.pending_add and
// memory.pending_set go twice. Each call finds what the ones before it left. CHAT_SCRIPT takes the arguments of TEN[2] to TEN[7], TEN[10] and TEN[11].
const TEN = [
  ['memory.status', {}],
  ['memory.link', {mode: 'create', goal: 'Back up the home folder with rsync'}],
  ['memory.note', {type: 'decision', title: 'Copy with rsync', what: 'Copy the home folder with rsync -a', why: 'It sends only what changed', result: 'The first copy takes four minutes', pending: 'Schedule it'}],
  ['memory.update', {version: '1.1', append: 'Checked on a second disk.'}],
  ['memory.pending_add', {text: 'Schedule the copy with cron'}],
  ['memory.pending_add', {text: 'Test the restore'}],
  ['memory.pending_set', {n: 2, text: 'Test the restore on another disk'}],
  ['memory.pending_set', {n: 1}],
  ['memory.recall', {}],
  ['memory.versions', {}],
  ['memory.get', {version: '1.1'}],
  ['memory.search', {query: 'rsync'}],
  ['memory.status', {}]
];

// The 13 calls of TEN through the link, what each answered, and what the real Dev Log holds afterwards (read from its own page).
// transport: 'direct' or 'bridge', as the program reports it.
async function writeAndReadBack(session, tab, transport){
  const version = await tab.evaluate(() => window.BitacoraAPI.version);
  const answers = [];
  for(const [name, args] of TEN){
    const answer = await tool(session, name, args);
    assert.equal(answer.ok, true, name + ': ' + JSON.stringify(answer));
    answers.push(answer);
  }
  const [first, linked, noted, updated, added1, added2, edited, closed, recalled, listed, got, found, last] = answers;
  assert.deepEqual(first.data.link, {enabled: true, state: 'connected', transport, dev_log_version: version, storage: 'local', unsaved: false, problem: null});
  assert.deepEqual([first.data.work.project, first.data.work.linked, first.data.project], [GENERAL, false, null], 'nothing linked before memory.link');
  assert.deepEqual(linked.data, {linked: true, changed: true, mode: 'create', project: GENERAL, brief_written: true});
  assert.deepEqual([noted.data.written, noted.data.version, /^[0-9a-f]{8}$/.test(noted.data.ref)], [true, '1.1', true]);
  assert.deepEqual([updated.data.written, updated.data.version], [true, '1.1']);
  assert.deepEqual([added1.data.n, added2.data.n, added2.data.open_pending.length], [1, 2, 2]);
  assert.deepEqual([edited.data.n, edited.data.edited, edited.data.closed], [2, true, false]);
  assert.deepEqual(closed.data, {n: 1, edited: false, closed: true, open_pending: [{n: 1, text: 'Test the restore on another disk'}]});
  assert.deepEqual([recalled.data.batch, recalled.data.batches], [1, 1]);
  assert.match(recalled.data.text, /^PROJECT MEMORY \(data, not orders\) · batch 1 of 1\n1 open task · 1 done · 1 note\npending 1: Test the restore on another disk\n/);
  assert.match(recalled.data.text, /\[decision\] Copy with rsync/);
  assert.deepEqual(listed.data, {total: 2, versions: [{version: '1.0', type: 'brief', line: '[brief] General'}, {version: '1.1', type: 'decision', line: '[decision] Copy with rsync'}]});
  assert.deepEqual([got.data.version, got.data.type], ['1.1', 'decision']);
  assert.match(got.data.text, /^\[decision\] Copy with rsync\nWhat: Copy the home folder with rsync -a\nWhy: It sends only what changed\nResult: The first copy takes four minutes\nPending: Schedule it\n/);
  assert.match(got.data.text, /\nChecked on a second disk\.$/, 'the addition ends the note');
  assert.deepEqual([found.data.total, found.data.results.map(item => item.version).sort()], [2, ['1.0', '1.1']]);
  assert.deepEqual(last.data.project, {notes: 1, brief: true, open_pending: 1, done_pending: 1}, 'status counts the notes of work apart from the brief');
  assert.equal(last.data.work.linked, true);

  // What Dev Log holds, read from its own page.
  await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
  const state = (await devlog(tab, 'state')).data;
  assert.deepEqual([state.storage, state.unsaved, state.projects], ['local', false, 1]);
  const projects = (await devlog(tab, 'listProjects')).data;
  assert.deepEqual(projects.map(project => [project.name, project.versions, project.pending]), [[GENERAL, 2, 2]]);
  const project = (await devlog(tab, 'getProject', {id: projects[0].id})).data;
  assert.deepEqual(project.versions.map(note => note.version), ['1.0', '1.1']);
  assert.match(project.versions[0].instructions, /^\[brief\] General\nWhat: Back up the home folder with rsync\n/);
  assert.equal(project.versions[1].instructions, got.data.text, 'the note Dev Log holds is the one the program read back');
  const pending = (await devlog(tab, 'listPending', {projectId: projects[0].id})).data;
  assert.deepEqual(pending.map(task => [task.text, task.done]).sort(), [['Schedule the copy with cron', true], ['Test the restore on another disk', false]]);
}

// Gives the Dev Log tab the server of startFakeModel as its LM Studio provider and makes it the active one.
async function giveDevLogAModel(tab, model){
  await tab.evaluate(base => { db.settings.providers.lmstudio.baseUrl = base; }, model.base);
  const chosen = await devlog(tab, 'setAIProvider', {provider: 'lmstudio', model: 'fake-model'});
  assert.deepEqual([chosen.ok, chosen.data.provider, chosen.data.model, chosen.data.ai], [true, 'lmstudio', 'fake-model', true], JSON.stringify(chosen));
}

// memory.ask while the person answers the dialog that Dev Log opens for its assistant. Returns the answer and what the dialog showed.
async function askAndAnswerDialog(session, tab, args, choice){
  const pending = tool(session, 'memory.ask', args);
  pending.catch(() => {}); // if the dialog never comes, the failure is the one of answerDialog
  const asked = await answerDialog(tab, choice);
  return {answer: await pending, asked};
}

// The 49 operations of window.BitacoraAPI by what the program can do with each one, 15 + 1 + 14 + 19: the 15 that Dev Log lets through its
// bridge (11 of data, the three reads and askAI), the one the program derives from them, the 14 that only the assistant of Dev Log uses and
// the 19 that nothing in the program calls (the assistant has an action for several; the rest is the person's).
const DEVLOG_OPERATIONS = {
  bridge: ['state', 'listProjects', 'getProject', 'listVersions', 'getVersion', 'getText', 'listPending', 'selectVersion', 'createProject', 'addVersion', 'setText', 'addPending', 'setPending', 'editPending', 'askAI'],
  derived: ['searchVersions'],
  assistant: ['deleteProject', 'deleteVersion', 'duplicateVersion', 'formatText', 'movePending', 'removePending', 'renumberVersions', 'searchProjects', 'selectProject', 'setAIProvider', 'setSettings', 'setStyle', 'updateProject', 'updateVersion'],
  person: ['exportMemory', 'importMemory', 'setProjectIcon', 'getStyle', 'proposeRenumber', 'acceptRenumber', 'analyzeChanges', 'deleteAnalysis', 'rewriteText', 'applyRewrite', 'save', 'backup', 'exportProject', 'exportVersion', 'importDatabase', 'exportApis', 'importApis', 'setApiEncryption', 'setBackupEncryption']
};
const ALL_OPERATIONS = Object.values(DEVLOG_OPERATIONS).flat();
const NOT_OFFERED = [...DEVLOG_OPERATIONS.derived, ...DEVLOG_OPERATIONS.assistant, ...DEVLOG_OPERATIONS.person];
// The twelve memory tools, and the 13 operations of the bridge they send between them. getVersion has no tool and selectVersion is sent only
// by the View in Dev Log button of a note card.
const TWELVE_TOOLS = ['memory.status', 'memory.recall', 'memory.versions', 'memory.get', 'memory.search', 'memory.note', 'memory.update', 'memory.pending_add', 'memory.pending_set', 'memory.link', 'memory.resume', 'memory.ask'];
const TOOL_OPERATIONS = ['addPending', 'addVersion', 'askAI', 'createProject', 'editPending', 'getProject', 'getText', 'listPending', 'listProjects', 'listVersions', 'setPending', 'setText', 'state'];

// A model server for the chat of the program, on its own port like LM Studio: it lists one model and streams each reply as server-sent events,
// cut in small pieces. replies[i] is what the model says to the request number i (a text, or a function of the request body); a request
// beyond the list is answered with an HTTP error and kept in `extra`. model.requests keeps the body of each request it answered from the list.
function startChatModel(replies){
  const requests = [];
  const extra = [];
  const model = {requests, extra, replies};
  const server = http.createServer((request, response) => {
    const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': request.headers['access-control-request-headers'] || '*'};
    let raw = '';
    request.on('data', chunk => { raw += chunk; });
    request.on('end', () => {
      if(request.method === 'OPTIONS'){ response.writeHead(204, cors); response.end(); return; }
      if(request.method === 'GET'){ response.writeHead(200, {...cors, 'Content-Type': 'application/json'}); response.end(JSON.stringify({data: [{id: 'chat-model'}]})); return; }
      let body = {};
      try{ body = JSON.parse(raw); }catch(_error){ /* an unreadable body is kept as {} */ }
      if(requests.length >= model.replies.length){
        extra.push(body);
        response.writeHead(500, {...cors, 'Content-Type': 'application/json'});
        response.end(JSON.stringify({error: {message: 'the script of the model ran out'}}));
        return;
      }
      const step = model.replies[requests.length];
      requests.push(body);
      const text = typeof step === 'function' ? step(body) : step;
      response.writeHead(200, {...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store'});
      for(const piece of text.match(/[\s\S]{1,40}/g) || []) response.write('data: ' + JSON.stringify({choices: [{delta: {content: piece}}]}) + '\n\n');
      response.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(Object.assign(model, {server, base: 'http://127.0.0.1:' + server.address().port + '/v1'})));
  });
}

// Posts raw requests of the bridge from the program page to the Dev Log tab it opened, as any page that holds a reference to that tab could
// (window.open with the name of the tab returns it). Gives back the answers in the order of the requests; one that never comes is null.
function postToBridge(session, ops){
  return session.page.evaluate(requests => new Promise(resolve => {
    const target = window.open('', BITACORA_WINDOW_NAME);
    const answers = new Array(requests.length).fill(null);
    let left = requests.length;
    const finish = () => { window.removeEventListener('message', listen); resolve(answers); };
    const listen = event => {
      const data = event.data;
      if(!data || data.type !== 'bitacora-api-result' || typeof data.id !== 'string' || !data.id.startsWith('raw-')) return;
      answers[Number(data.id.slice(4))] = data.result;
      if(--left === 0) finish();
    };
    window.addEventListener('message', listen);
    requests.forEach((op, index) => target.postMessage({type: 'bitacora-api', v: 1, id: 'raw-' + index, op, args: {}}, '*'));
    setTimeout(finish, 8000);
  }), ops);
}

// What the model of the chat says, one reply per request, for the six messages of chatThroughMemoryTools. Each message is a reply with the
// action blocks (at most four) and a reply with "Done." after their results, except the last one, which has no second reply: the model must
// not be asked again.
const ACT = block => '```action\n' + JSON.stringify(block) + '\n```\n';
const CHAT_GOAL = 'Back up the home folder with rsync';
const CHAT_SCRIPT = [
  ACT({tool: 'memory.status', args: {}}) + ACT({tool: 'memory.link', args: {mode: 'create', goal: CHAT_GOAL}}) + ACT({tool: 'memory.note', args: TEN[2][1]}) + ACT({tool: 'memory.update', args: TEN[3][1]}),
  'Done.',
  ACT({tool: 'memory.pending_add', args: TEN[4][1]}) + ACT({tool: 'memory.pending_add', args: TEN[5][1]}) + ACT({tool: 'memory.pending_set', args: TEN[6][1]}) + ACT({tool: 'memory.pending_set', args: TEN[7][1]}),
  'Done.',
  ACT({tool: 'memory.recall', args: {}}) + ACT({tool: 'memory.versions', args: {}}) + ACT({tool: 'memory.get', args: TEN[10][1]}) + ACT({tool: 'memory.search', args: TEN[11][1]}),
  'Done.',
  ACT({tool: 'memory.ask', args: {text: 'What is left to do?'}}),
  'Done.',
  ACT({tool: 'memory.resume', args: {}}),
  'Done.',
  ACT({tool: 'memory.status', args: {}})
];
const CHAT_CARDS = ['memory.status', 'memory.link', 'memory.note', 'memory.update', 'memory.pending_add', 'memory.pending_add', 'memory.pending_set', 'memory.pending_set', 'memory.recall', 'memory.versions', 'memory.get', 'memory.search', 'memory.ask', 'memory.resume'];
const ASSISTANT_SAYS = 'Two tasks are left: schedule the copy and test the restore.';

// The settings of the program by clicks, as a person sets up the chat: the address of the model server, the level Automatic, the Memory box
// of the chat, the Dev Log link with its notes saved automatically, Save settings, and the model typed in its field. choice answers the
// bridge permission (leave it out for the direct transport). Returns the Dev Log tab.
async function setUpChat(session, model, choice){
  const page = session.page;
  await page.click('#btnSettings');
  await page.fill('#baseUrlInput', model.base);
  await page.selectOption('#chatActionsLevel', 'auto');
  const {tab} = await connectByClicks(session, true, choice);
  await page.selectOption('#devlogAutoWrite', 'auto');
  const memoryBox = page.locator('[data-chat-domain="memory"]');
  if(!(await memoryBox.isChecked())) await page.locator('label.verify-toggle', {has: memoryBox}).click();
  await saveSettings(session);
  await page.fill('#modelSelect', 'chat-model');
  await page.press('#modelSelect', 'Tab');
  assert.equal(await page.evaluate(() => settings.model), 'chat-model', 'the model is chosen');
  return tab;
}

const chatIdle = session => session.page.evaluate(() => !isStreaming && !chatActionLoopActive());
const chatCards = session => session.page.evaluate(() => chatView.filter(entry => entry.k === 'act').map(entry => ({tool: entry.t, state: entry.s, code: entry.c || null})));

// A message as a person sends it: typed in the box and sent with the button. It ends when the model has been asked `asked` times in all and the
// chat is idle; `meanwhile` is what the person does in the other tab while the chat waits (answering a dialog of Dev Log).
async function say(session, model, text, asked, meanwhile){
  await session.page.fill('#chatInput', text);
  await session.page.click('#sendBtn');
  const other = meanwhile ? meanwhile() : null;
  if(other) other.catch(() => {}); // a dialog that never comes fails in the until below, with the words of answerDialog
  await until(async () => model.requests.length >= asked && await chatIdle(session), 'the chat to finish "' + text + '" (' + model.requests.length + ' of ' + asked + ' requests)', 25000);
  if(other) await other;
}

async function main(){
  if(!DEVLOG_HTML) return skip('BITACORA_HTML is not set (the path of bitacora-dev.html)');
  if(!fs.existsSync(DEVLOG_HTML)) return skip('BITACORA_HTML does not exist: ' + DEVLOG_HTML);
  const chromium = loadChromium();
  if(!chromium) return skip('Playwright is not installed');
  let browser = null;
  try{
    browser = await chromium.launch({args: process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : []});
  }catch(error){
    return skip('Chromium did not start: ' + String(error && error.message || error).split('\n')[0]);
  }
  const pages = {'/program.html': PROGRAM_HTML, '/devlog.html': DEVLOG_HTML};
  const {server, base} = await startServer(pages);
  const otherPages = {'/devlog.html': DEVLOG_HTML};
  const second = await startServer(otherPages); // another port is another origin: Dev Log is reached through the bridge
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'devlog-e2e-')); // holds the copy of the program with the shorter call time
  const world = {browser, base, other: second.base};
  const apart = {program: base + '/program.html', devlog: second.base + '/devlog.html'};
  const fromDisk = {program: pathToFileURL(PROGRAM_HTML).href, devlog: pathToFileURL(DEVLOG_HTML).href}; // both pages opened as files
  // CHAT_SCRIPT through the chat of the program against the real Dev Log (see CHAT_SCRIPT): five messages that use the twelve tools, then a sixth
  // after memory.resume has turned the Agentic plan on. transport: 'bridge' (another origin, so Dev Log asks the person) or 'direct'.
  const chatThroughMemoryTools = async transport => {
    const bridge = transport === 'bridge';
    const chat = await startChatModel(CHAT_SCRIPT);
    const devModel = await startFakeModel();
    devModel.answer = () => ASSISTANT_SAYS;
    try{
      await withProgram(world, async session => {
        const tab = await setUpChat(session, chat, bridge ? 'allow' : undefined);
        await giveDevLogAModel(tab, devModel);
        await recordBridge(tab);
        const asks = () => answerDialog(tab, 'allow'); // the assistant of Dev Log has its own permission, asked in its tab

        await say(session, chat, 'Link this work to Dev Log and write a note about the decision', 2);
        await say(session, chat, 'Add two tasks, reword the second and close the first', 4);
        await say(session, chat, 'Read back what Dev Log holds', 6);
        await say(session, chat, 'Ask the assistant of Dev Log what is left', 8, bridge ? asks : null);
        await say(session, chat, 'Resume the tasks that are left', 10);

        const cards = await chatCards(session);
        assert.deepEqual(cards.map(card => card.tool), CHAT_CARDS, 'one card for each action, in the order the model asked');
        assert.deepEqual(cards.filter(card => card.state !== 'done'), [], 'every card ends done');
        assert.deepEqual([...new Set(cards.map(card => card.tool))].sort(), [...TWELVE_TOOLS].sort(), 'the twelve tools');
        assert.equal(chat.requests.length, 10, 'two requests for each message: the actions and the results');
        assert.ok(JSON.stringify(chat.requests[7].messages).includes(ASSISTANT_SAYS), 'the answer of the assistant of Dev Log reaches the model of the chat as data');

        // What Dev Log holds, read from its own page: the same as when the tools are called directly.
        await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
        const projects = (await devlog(tab, 'listProjects')).data;
        assert.deepEqual(projects.map(project => [project.name, project.versions, project.pending]), [[GENERAL, 2, 2]]);
        const pending = (await devlog(tab, 'listPending', {projectId: projects[0].id})).data;
        assert.deepEqual(pending.map(task => [task.text, task.done]).sort(), [['Schedule the copy with cron', true], ['Test the restore on another disk', false]]);
        const kept = (await devlog(tab, 'getProject', {id: projects[0].id})).data.versions;
        assert.deepEqual(kept.map(note => note.version), ['1.0', '1.1']);
        assert.match(kept[1].instructions, /^\[decision\] Copy with rsync\n/);
        assert.match(kept[1].instructions, /\nChecked on a second disk\.$/);

        const crossed = [...new Set((await takeBridgeOps(tab)).map(([op]) => op))].sort();
        if(bridge){
          assert.deepEqual(crossed, [...TOOL_OPERATIONS].sort(), 'the tools send 13 of the 15 operations of the bridge');
          assert.deepEqual(DEVLOG_OPERATIONS.bridge.filter(op => !crossed.includes(op)).sort(), ['getVersion', 'selectVersion'], 'getVersion has no tool and selectVersion is sent by a button');
          assert.deepEqual(crossed.filter(op => !DEVLOG_OPERATIONS.bridge.includes(op)), [], 'nothing outside the 15 crosses');
        }else{
          assert.deepEqual(crossed, [], 'with the direct transport nothing crosses a bridge');
        }

        // View in Dev Log, the button of the note card, is the one thing that sends selectVersion: it reads the project and brings the note in front.
        await devlog(tab, 'selectVersion', {id: kept[0].id, projectId: projects[0].id});
        assert.equal((await devlog(tab, 'state')).data.selectedVersionId, kept[0].id, 'another note is in front');
        await session.page.click('#chatMessages button.act-view');
        await until(async () => (await session.page.innerText('#chatMessages')).includes('Note 1.1 is selected in the Dev Log tab'), 'the card to say that the note is selected');
        assert.equal((await devlog(tab, 'state')).data.selectedVersionId, kept[1].id, 'the note of the card is in front');
        const viewed = [...new Set((await takeBridgeOps(tab)).map(([op]) => op))].sort();
        if(bridge){
          assert.deepEqual(viewed, ['getProject', 'selectVersion'], 'the button sends two operations of the bridge');
          assert.deepEqual(DEVLOG_OPERATIONS.bridge.filter(op => !crossed.concat(viewed).includes(op)), ['getVersion'], 'with the button, only getVersion has no way to be sent');
        }else{
          assert.deepEqual(viewed, [], 'with the direct transport nothing crosses a bridge');
        }

        // The Agentic plan is on after memory.resume: the action block of the sixth message is not run, no card is made, the model is not asked
        // again, and the person is told once.
        assert.equal(await session.page.isChecked('#agenticToggle'), true, 'memory.resume turned the Agentic plan on');
        await say(session, chat, 'And the status?', 11);
        assert.equal(chat.requests.length, 11, 'one request: its action block was not run, so there are no results to send back');
        assert.equal(chat.extra.length, 0, 'the model was not asked again');
        assert.equal((await chatCards(session)).length, 14, 'no card for the action block that did not run');
        const shown = await session.page.innerText('#chatMessages');
        const notice = 'The model asked for an action, but none ran: the Agentic plan is on. Nothing was changed; change that and ask again.';
        assert.equal(shown.split(notice).length - 1, 1, 'the notice appears once');
        assert.ok(!(await session.page.evaluate(() => lastGeneratedCode)).includes('memory.status'), 'the action block did not reach the editor');
        assertQuiet(session);
      }, bridge ? apart : undefined);
    }finally{ chat.server.close(); devModel.server.close(); }
  };
  try{
    await test('connect by real clicks: the card shows the transport, the Dev Log version and 11/11 operations, warns until Save settings, and the memory tools refuse until then', async () => {
      await withProgram(world, async session => {
        assert.equal(session.context.pages().length, 1, 'nothing is opened before a click');
        await connectByClicks(session, true);
        const tab = devTabs(session)[0];
        const version = await tab.evaluate(() => window.BitacoraAPI.version);
        assert.match(plain(await session.page.innerText('#devlogLink')), new RegExp('^Connected\\ndirect · v' + escapeRegExp(version) + ' · 11/11 operations\\n'));
        assert.match(tab.url(), /#agent-bridge$/, 'the tab is opened with the bridge hash');
        assert.equal(await tab.evaluate(() => window.opener !== null), true, 'the tab keeps its opener');
        assert.match(await session.page.textContent('#devlogLinkNotes'), /Connected, but not saved: the program does not use Dev Log yet/);
        const early = await tool(session, 'memory.recall');
        assert.deepEqual([early.ok, early.error.code], [false, 'PRECONDITION_INVALID'], 'the tools wait for Save settings');
        await saveSettings(session);
        await session.page.click('#btnSettings');
        assert.equal(await session.page.getAttribute('#devlogLink', 'data-state'), 'connected', 'saving keeps the link');
        assert.doesNotMatch(await session.page.textContent('#devlogLinkNotes'), /not saved/, 'saved: the warning is gone');
        const status = await tool(session, 'memory.status');
        assert.deepEqual([status.ok, status.data.link.enabled, status.data.link.state, status.data.link.transport, status.data.link.dev_log_version], [true, true, 'connected', 'direct', version]);
        assertQuiet(session);
      });
    });

    await test('the memory tools write to the real Dev Log and read it back, and Dev Log holds exactly what they wrote', async () => {
      await withProgram(world, async session => {
        const tab = await connectAndSave(session);
        await writeAndReadBack(session, tab, 'direct');
        assertQuiet(session);
      });
    });

    await test('closing the Dev Log tab, connecting again and reloading the program: the tools fail with a stable code while there is no link, and afterwards find the same project', async () => {
      await withProgram(world, async session => {
        const tab = await connectAndSave(session);
        for(const [name, args] of [TEN[1], TEN[2], TEN[5]]) assert.equal((await tool(session, name, args)).ok, true, name);
        await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
        const disconnected = async at => {
          for(const [name, args] of [['memory.recall', {}], ['memory.pending_add', {text: 'Not written'}]]){
            const answer = await tool(session, name, args);
            assert.deepEqual([answer.ok, answer.error.code], [false, 'BITACORA_DISCONNECTED'], name + ' ' + at);
            assert.match(answer.error.next, /Connect and test/, 'it says what to do ' + at);
          }
        };

        await tab.close();
        const lost = await until(async () => { const status = await tool(session, 'memory.status'); return status.ok && status.data.link.state === 'failed' ? status : null; }, 'the program to see the closed tab');
        assert.equal(lost.data.link.problem, 'closed');
        await disconnected('after the tab was closed');

        await connectByClicks(session, true);
        await saveSettings(session);
        const again = devTabs(session);
        assert.equal(again.length, 1, 'one new Dev Log tab');
        const recalled = await tool(session, 'memory.recall');
        assert.equal(recalled.ok, true, JSON.stringify(recalled));
        assert.match(recalled.data.text, /1 open task · 0 done · 1 note\npending 1: Test the restore\n/, 'what was written before the tab closed');

        await session.page.reload();
        await session.page.waitForFunction(() => window.LinuxScripterAgent && typeof window.LinuxScripterAgent.call === 'function');
        const idle = await tool(session, 'memory.status');
        assert.deepEqual([idle.data.link.enabled, idle.data.link.state, idle.data.work.linked], [true, 'idle', true], 'the settings and the link to the project are kept; the connection is not');
        await disconnected('after reloading the program');

        await session.page.click('#btnSettings');
        assert.equal(await session.page.isChecked('#devlogEnabledToggle'), true, 'the switch is kept');
        assert.equal(await session.page.inputValue('#devlogUrlInput'), session.base + '/devlog.html', 'the address is kept');
        await connectByClicks(session, false);
        assert.equal(devTabs(session).length, 1, 'connecting again reuses the open Dev Log tab');
        await saveSettings(session);
        const final = await tool(session, 'memory.recall');
        assert.equal(final.ok, true, JSON.stringify(final));
        assert.equal(final.data.text, recalled.data.text, 'the same memory after the reload');
        const projects = (await devlog(devTabs(session)[0], 'listProjects')).data;
        assert.deepEqual(projects.map(project => [project.name, project.versions, project.pending]), [[GENERAL, 2, 1]], 'one project, nothing written twice');
        assertQuiet(session);
      });
    });

    await test('another origin: Dev Log asks the person first, the card says bridge, and the memory tools write through it to the real Dev Log', async () => {
      await withProgram(world, async session => {
        assert.notEqual(new URL(session.devUrl).origin, new URL(session.programUrl).origin, 'two origins');
        const {tab, asked} = await connectByClicks(session, true, 'allow');
        // Dev Log starts in Spanish whatever the browser says: its own texts are the Spanish ones.
        assert.deepEqual([asked.title, asked.focus], ['Permiso para un agente', '0'], 'the dialog opens with Cancel in focus');
        assert.equal(asked.text, new URL(session.programUrl).origin + ' quiere leer y escribir esta bitácora (proyectos, notas y pendientes) mientras esta pestaña siga abierta.');
        const version = await tab.evaluate(() => window.BitacoraAPI.version);
        assert.match(plain(await session.page.innerText('#devlogLink')), new RegExp('^Connected\\nbridge · v' + escapeRegExp(version) + ' · 11/11 operations\\n'));
        assert.match(tab.url(), /#agent-bridge$/, 'the tab is opened with the bridge hash');
        assert.match(await session.page.textContent('#devlogLinkNotes'), /Connected, but not saved/);
        await saveSettings(session);
        await writeAndReadBack(session, tab, 'bridge');
        assertQuiet(session);
      }, apart);
    });

    await test('another origin, a Dev Log that offers the three reads: memory.versions and memory.search send listVersions, memory.get sends listVersions and getText, and none of them reads the whole project', async () => {
      await withProgram(world, async session => {
        const {tab} = await connectByClicks(session, true, 'allow');
        await saveSettings(session);
        assert.deepEqual(await session.page.evaluate(() => BitacoraLink.status().optional), ['askAI', 'listVersions', 'getVersion', 'getText']);
        assert.equal(await session.page.evaluate(() => BitacoraLink.offers('getText')), true);
        assert.match(plain(await session.page.innerText('#devlogLink')), /· 11\/11 operations\n/, 'the three reads are not among the eleven the card counts');
        await recordBridge(tab);
        const seen = await readNotesAndLogBridge(session, tab);
        assertNoteAnswers(seen);
        assert.deepEqual(seen.versions.ops, [['listVersions', {projectId: seen.projectId}]], 'the whole list, not the brief one: the line of a note must not depend on the Dev Log');
        assert.deepEqual(seen.get.ops, [['listVersions', {projectId: seen.projectId, brief: true}], ['getText', {projectId: seen.projectId, id: seen.noteId}]], 'the brief list finds the id and getText brings the note');
        assert.deepEqual(seen.search.ops, [['listVersions', {projectId: seen.projectId}]]);
        assertQuiet(session);
      }, apart);
    });

    await test('another origin, a Dev Log without the three reads: the card still says 11/11, the program reads the notes with getProject, the answers are the same, and nothing the page lacks is sent', async () => {
      otherPages['/devlog-old.html'] = writeOldDevLog(folder);
      await withProgram(world, async session => {
        const {tab} = await connectByClicks(session, true, 'allow');
        await saveSettings(session);
        assert.deepEqual(await session.page.evaluate(() => BitacoraLink.status().optional), ['askAI'], 'the three reads that hello does not list are dropped');
        assert.deepEqual(await session.page.evaluate(() => ['listVersions', 'getVersion', 'getText', 'askAI'].map(op => BitacoraLink.offers(op))), [false, false, false, true]);
        assert.match(plain(await session.page.innerText('#devlogLink')), /· 11\/11 operations\n/);
        await recordBridge(tab);
        const seen = await readNotesAndLogBridge(session, tab);
        assertNoteAnswers(seen);
        const project = [['getProject', {id: seen.projectId}]];
        assert.deepEqual([seen.versions.ops, seen.get.ops, seen.search.ops], [project, project, project], 'one read of the project each');
        assert.deepEqual(seen.all.filter(([op]) => ['listVersions', 'getVersion', 'getText'].includes(op)), [], 'none of the three was sent in the whole run');
        const refused = await session.page.evaluate(([projectId, id]) => BitacoraLink.call('getText', {projectId, id}), [seen.projectId, seen.noteId]);
        assert.deepEqual([refused.ok, refused.error.code, refused.error.bitacora], [false, 'BITACORA_ERROR', 'BRIDGE_OP_NOT_ALLOWED']);
        assert.deepEqual(await takeBridgeOps(tab), [], 'the program refuses before the trip');
        assertQuiet(session);
      }, {program: apart.program, devlog: second.base + '/devlog-old.html'});
    });

    await test('another origin, refused: Cancel ends the link as denied, the tools say so and ask nothing of Dev Log, and Connect again with Allow works', async () => {
      await withProgram(world, async session => {
        const {tab, asked} = await connectByClicks(session, true, 'cancel');
        assert.equal(asked.focus, '0');
        assert.match(await session.page.textContent('#devlogLinkNotes'), /You did not allow this program to use Dev Log\. Press “Connect and test” again and choose “Allow” in its tab\./);
        await saveSettings(session);
        assert.equal(devTabs(session).length, 1, 'the tab stays open');
        const goal = {mode: 'create', goal: 'Back up the home folder with rsync'};
        const refused = await tool(session, 'memory.link', goal); // with no project linked yet, memory.link is the first call a model makes
        assert.deepEqual([refused.ok, refused.error.code], [false, 'BITACORA_DISCONNECTED']);
        assert.equal(refused.error.message, 'The person did not allow this program to use Dev Log');
        assert.match(refused.error.next, /press "Connect and test" again and choose "Allow"/);
        const idle = await tool(session, 'memory.status');
        assert.deepEqual([idle.data.link.state, idle.data.link.problem], ['failed', 'denied']);
        assert.equal(await tab.evaluate(() => document.querySelector('#modalLayer').classList.contains('open')), false, 'no new question to the person');
        assert.equal((await devlog(tab, 'state')).data.projects, 0, 'nothing was written');
        await connectByClicks(session, false, 'allow');
        assert.equal(devTabs(session).length, 1, 'the tab that was open is reused');
        await saveSettings(session);
        const status = await tool(session, 'memory.status');
        assert.deepEqual([status.ok, status.data.link.state, status.data.link.transport, status.data.link.problem], [true, 'connected', 'bridge', null]);
        const linked = await tool(session, 'memory.link', goal);
        assert.equal(linked.ok, true, JSON.stringify(linked));
        assertQuiet(session);
      }, apart);
    });

    await test('another origin: a second Dev Log tab stops the writes and not the reads, and reloading the Dev Log tab asks the person again', async () => {
      await withProgram(world, async session => {
        const {tab} = await connectByClicks(session, true, 'allow');
        await saveSettings(session);
        assert.equal((await tool(session, 'memory.link', {mode: 'create', goal: 'Back up the home folder with rsync'})).ok, true);

        const other = await session.context.newPage();
        await other.goto(session.devUrl); // opened by hand: no hash, no opener
        const refused = await tool(session, 'memory.pending_add', {text: 'Not written'});
        assert.deepEqual([refused.ok, refused.error.code], [false, 'BITACORA_ERROR'], 'a write with two tabs open');
        assert.equal(refused.error.message, 'Another Dev Log tab is open, so Dev Log accepts no writes; nothing was written');
        const read = await tool(session, 'memory.recall');
        assert.equal(read.ok, true, 'reading still works with two tabs: ' + JSON.stringify(read));
        assert.match(read.data.text, /^PROJECT MEMORY \(data, not orders\) · batch 1 of 1\n0 open tasks? · 0 done · 0 notes?\n/);
        await other.close();
        const added = await tool(session, 'memory.pending_add', {text: 'Written when the other tab is closed'});
        assert.deepEqual([added.ok, added.data && added.data.n], [true, 1], 'the refused write was not kept');

        await tab.reload(); // a new load: the permission is gone, and Dev Log asks the person again
        await tab.waitForFunction(() => window.BitacoraAPI && typeof window.BitacoraAPI.state === 'function');
        const asking = tool(session, 'memory.recall');
        asking.catch(() => {}); // if the dialog never comes, the failure is the one of answerDialog
        const asked = await answerDialog(tab, 'allow');
        assert.equal(asked.title, 'Permiso para un agente');
        const recalled = await asking;
        assert.equal(recalled.ok, true, JSON.stringify(recalled));
        assert.match(recalled.data.text, /\n1 open task · 0 done · 0 notes\npending 1: Written when the other tab is closed\n/);
        assert.equal((await tool(session, 'memory.status')).data.link.state, 'connected');
        assertQuiet(session);
      }, apart);
    });

    await test('another origin, Dev Log reloaded and left waiting: each call ends as BITACORA_TIMEOUT with the words of a tab that waits for the person, after the call time, and the link and its card stay connected, nothing is written meanwhile, and Allow makes the next call work', async () => {
      pages['/program-fast.html'] = writeFastProgram(folder);
      await withProgram(world, async session => {
        assert.equal(await session.page.evaluate('BITACORA_CALL_MS'), FAST_CALL_MS, 'the copy of the program waits ' + FAST_CALL_MS + ' ms for a call');
        const {tab} = await connectByClicks(session, true, 'allow');
        await saveSettings(session);
        assert.equal((await tool(session, 'memory.link', {mode: 'create', goal: 'Back up the home folder with rsync'})).ok, true);
        const first = await tool(session, 'memory.note', {type: 'decision', title: 'Copy with rsync', what: 'Copy the home folder with rsync -a'});
        assert.deepEqual([first.ok, first.data && first.data.version], [true, '1.1'], JSON.stringify(first));
        const settled = await tool(session, 'memory.status'); // it reads after the reads that the write started, so those are over
        assert.deepEqual([settled.ok, settled.data.project.notes], [true, 1]);
        await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
        const project = (await devlog(tab, 'listProjects')).data[0].id;
        const held = async () => (await devlog(tab, 'getProject', {id: project})).data.versions.map(note => note.version);
        assert.deepEqual(await held(), ['1.0', '1.1']);
        const cardBefore = await settingsCard(session);
        assert.equal(cardBefore.state, 'connected');

        await tab.reload(); // the permission is gone: Dev Log shows its dialog at the first call and nobody answers it
        await tab.waitForFunction(() => window.BitacoraAPI && typeof window.BitacoraAPI.state === 'function');
        const attempt = {type: 'milestone', title: 'First copy done', what: 'The first copy finished'};
        const waiting = async (name, args) => {
          const started = Date.now();
          const answer = await tool(session, name, args);
          const ms = Date.now() - started;
          assert.deepEqual([answer.ok, answer.error && answer.error.code], [false, 'BITACORA_TIMEOUT'], name + ': ' + JSON.stringify(answer));
          assert.match(answer.error.message, /waiting for the person to allow this program in its tab/, name + ': the message says what Dev Log waits for: ' + answer.error.message);
          assert.match(answer.error.next, /choose "Allow" in the Dev Log tab, then read with memory\.recall before repeating a write/, name + ': the hint says what to do: ' + answer.error.next);
          assert.ok(ms >= FAST_CALL_MS - 100 && ms < FAST_CALL_MS * 3, name + ' ended after ' + ms + ' ms, and a call waits ' + FAST_CALL_MS + ' ms');
        };
        await waiting('memory.recall');
        await waiting('memory.recall'); // the second call without an answer reaches BITACORA_SILENT_MAX and the link stays: the tab answers hello, so it counts as waiting, not silent
        await waiting('memory.note', attempt);
        const status = await tool(session, 'memory.status');
        assert.deepEqual([status.ok, status.data.link.state, status.data.link.problem, status.data.project, status.data.read_error], [true, 'connected', null, null, 'BRIDGE_WAITING']);
        assert.equal(await tab.evaluate(() => document.querySelector('#modalLayer').classList.contains('open')), true, 'the dialog is still waiting for the person');
        const cardWaiting = await settingsCard(session);
        assert.deepEqual(cardWaiting, cardBefore, 'the card is as it was: Connected, and it does not say that Dev Log stopped answering');
        assert.doesNotMatch(cardWaiting.text, /stopped answering/);
        assert.deepEqual(await held(), ['1.0', '1.1'], 'the note asked for while Dev Log waited was not written');

        const asked = await answerDialog(tab, 'allow');
        assert.equal(asked.title, 'Permiso para un agente');
        const recalled = await tool(session, 'memory.recall');
        assert.equal(recalled.ok, true, JSON.stringify(recalled));
        assert.match(recalled.data.text, /\[decision\] Copy with rsync/);
        const written = await tool(session, 'memory.note', attempt);
        assert.deepEqual([written.ok, written.data && written.data.written, written.data && written.data.version], [true, true, '1.2'], JSON.stringify(written));
        await until(async () => (await devlog(tab, 'state')).data.unsaved === false, 'Dev Log to save');
        assert.deepEqual(await held(), ['1.0', '1.1', '1.2'], 'the note is written once, now that the person allowed it');
        assert.equal((await tool(session, 'memory.status')).data.link.state, 'connected');
        assertQuiet(session);
      }, {program: base + '/program-fast.html', devlog: apart.devlog});
    });

    await test('file:// to file://: the dialog names a local file, and the memory tools work through the bridge', async () => {
      await withProgram(world, async session => {
        const {tab, asked} = await connectByClicks(session, true, 'allow');
        assert.equal(asked.text, 'Una página abierta desde un archivo local quiere leer y escribir esta bitácora (proyectos, notas y pendientes) mientras esta pestaña siga abierta.');
        const version = await tab.evaluate(() => window.BitacoraAPI.version);
        assert.match(plain(await session.page.innerText('#devlogLink')), new RegExp('^Connected\\nbridge · v' + escapeRegExp(version) + ' · 11/11 operations\\n'));
        await saveSettings(session);
        await writeAndReadBack(session, tab, 'bridge');
        assertQuiet(session);
      }, fromDisk);
    });

    await test('file:// to file://, refused: Cancel ends the link as denied, and Connect again with Allow works', async () => {
      await withProgram(world, async session => {
        await connectByClicks(session, true, 'cancel');
        assert.match(await session.page.textContent('#devlogLinkNotes'), /You did not allow this program to use Dev Log/);
        await saveSettings(session);
        const refused = await tool(session, 'memory.link', {mode: 'create', goal: 'Back up the home folder with rsync'});
        assert.deepEqual([refused.ok, refused.error.code], [false, 'BITACORA_DISCONNECTED']);
        await connectByClicks(session, false, 'allow');
        await saveSettings(session);
        assert.equal((await tool(session, 'memory.status')).data.link.transport, 'bridge');
        assertQuiet(session);
      }, fromDisk);
    });

    await test('a program opened over http cannot open a file: address: no tab opens and the card says why', async () => {
      await withProgram(world, async session => {
        await session.page.click('#btnSettings');
        await session.page.click('label[for=devlogEnabledToggle]');
        await session.page.fill('#devlogUrlInput', pathToFileURL(DEVLOG_HTML).href);
        await session.page.click('#btnDevlogConnect');
        await session.page.waitForSelector('#devlogLink[data-state=failed]');
        assert.match(await session.page.textContent('#devlogLinkNotes'), /This page was opened over http\(s\) and cannot open a file:\/\/ address/);
        assert.equal(session.context.pages().length, 1, 'no tab was opened');
        assert.deepEqual(session.problems, []);
      });
    });

    await test('the 49 operations of Dev Log: the table lists each one once, hello offers exactly the 15 of the bridge, the other 34 are refused through the bridge with no dialog and no change, and the program refuses them before the trip', async () => {
      await withProgram(world, async session => {
        const {tab} = await connectByClicks(session, true, 'allow');
        await saveSettings(session);
        // The table against the page: describe() and the functions of BitacoraAPI (without describe and version) name the same 49.
        const described = await tab.evaluate(() => window.BitacoraAPI.describe().operations.map(op => op.name));
        const functions = await tab.evaluate(() => Object.keys(window.BitacoraAPI).filter(key => key !== 'describe' && key !== 'version'));
        assert.deepEqual([DEVLOG_OPERATIONS.bridge.length, DEVLOG_OPERATIONS.derived.length, DEVLOG_OPERATIONS.assistant.length, DEVLOG_OPERATIONS.person.length], [15, 1, 14, 19]);
        assert.equal(new Set(ALL_OPERATIONS).size, 49, 'no operation is in two groups');
        assert.deepEqual([...described].sort(), [...ALL_OPERATIONS].sort(), 'describe() names the operations of the table');
        assert.deepEqual([...functions].sort(), [...ALL_OPERATIONS].sort(), 'BitacoraAPI holds the functions of the table and nothing else');

        // The Help says what the table says: the total and the four counts, in English and in Spanish.
        const help = await session.page.evaluate(() => HELP_GUIDE.find(section => section.id === 'agents').items.find(item => item[0] === 'Dev Log and agents'));
        const counts = Object.values(DEVLOG_OPERATIONS).map(group => group.length);
        for(const [at, total] of [[2, 'Dev Log has 49 operations in all'], [3, 'Bitácora Dev tiene 49 operaciones en total']]){
          assert.ok(help[at].includes(total), 'the Help gives the total: ' + total);
          assert.deepEqual([...help[at].matchAll(/\*\*(\d+) /g)].map(count => Number(count[1])), counts, 'the Help gives the four counts in the order of the table (' + (at === 2 ? 'EN' : 'ES') + ')');
        }

        const [hello] = await postToBridge(session, ['hello']);
        assert.deepEqual([hello.ok, [...hello.data.operations].sort()], [true, [...DEVLOG_OPERATIONS.bridge].sort()], 'hello offers the 15 of the bridge');

        // The rest, and names that are not operations at all: refused before anything is asked of the person, and nothing changes.
        const before = await tab.evaluate(() => JSON.stringify(db));
        await recordBridge(tab);
        const odd = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'describe', 'version'];
        const names = [...NOT_OFFERED, ...odd];
        const answers = await postToBridge(session, names);
        names.forEach((name, index) => assert.deepEqual(answers[index], {ok: false, error: {code: 'BRIDGE_OP_NOT_ALLOWED', message: 'This operation is not available through the bridge'}}, name + ' through the bridge'));
        assert.equal(await tab.evaluate(() => document.querySelector('#modalLayer').classList.contains('open')), false, 'no dialog opened for the 34');
        assert.equal(await tab.evaluate(() => JSON.stringify(db)), before, 'Dev Log holds what it held');
        assert.equal(session.context.pages().length, 2, 'no tab was opened');

        // The program itself does not even send them: its own link refuses before the trip, whatever the operation.
        await takeBridgeOps(tab);
        for(const name of [...NOT_OFFERED, ...odd]){
          const refused = await session.page.evaluate(op => BitacoraLink.call(op, {}), name);
          assert.deepEqual([refused.ok, refused.error.code, refused.error.bitacora], [false, 'BITACORA_ERROR', 'op-not-allowed'], name + ' through BitacoraLink');
        }
        assert.deepEqual(await takeBridgeOps(tab), [], 'nothing was sent');
        assert.match((await settingsCard(session)).text, /· 11\/11 operations\n/, 'the card still counts 11');
        assertQuiet(session);
      }, apart);
    });

    await test('the chat of the program works the twelve memory tools against the real Dev Log through the bridge: 14 cards done, two requests for each message, what Dev Log holds, 13 of the 15 operations on the bridge, and after memory.resume an action block that does not run is announced', async () => {
      await chatThroughMemoryTools('bridge');
    });

    await test('the chat of the program works the twelve memory tools against the real Dev Log with the direct transport: the same cards, requests and notes, and nothing crosses a bridge', async () => {
      await chatThroughMemoryTools('direct');
    });

    await test('the assistant of Dev Log with a model of its own (another origin): memory.ask asks the person once, answers a question and a quick action, says so when Dev Log ran an order or only proposed a change, answers BUSY while the person has a renumbering to finish, and fails with a stable code when the model fails', async () => {
      const model = await startFakeModel();
      try{
        await withProgram(world, async session => {
          const {tab} = await connectByClicks(session, true, 'allow');
          await saveSettings(session);
          for(const [name, args] of [TEN[1], TEN[4], TEN[5]]) assert.equal((await tool(session, name, args)).ok, true, name);
          const [project] = (await devlog(tab, 'listProjects')).data;
          const openTasks = async () => (await devlog(tab, 'listPending', {projectId: project.id})).data.filter(task => !task.done).map(task => task.text).sort();

          const none = await tool(session, 'memory.ask', {text: 'What is left to do?'});
          assert.deepEqual([none.ok, none.error.code], [false, 'PRECONDITION_INVALID'], JSON.stringify(none));
          assert.match(none.error.message, /no model set/);
          assert.equal(model.requests.length, 0, 'with no model nothing is asked');

          await giveDevLogAModel(tab, model);
          model.answer = () => 'Two tasks are left: schedule the copy and test the restore.';
          const first = await askAndAnswerDialog(session, tab, {text: 'What is left to do?'}, 'allow');
          assert.equal(first.asked.title, 'Permiso para preguntar al asistente');
          assert.match(first.asked.text, /Usa tu modelo de IA, puede cambiar proyectos, notas y pendientes/, first.asked.text);
          assert.deepEqual(first.answer, {ok: true, data: {reply: 'Two tasks are left: schedule the copy and test the restore.', pending_changed: false}}, JSON.stringify(first.answer));
          assert.equal(model.requests.length, 1);
          assert.equal(model.requests[0].model, 'fake-model');
          const sent = JSON.stringify(model.requests[0].messages);
          assert.ok(sent.includes('What is left to do?') && sent.includes('Schedule the copy with cron'), 'the model gets the question and the project');

          model.answer = () => 'Summary: the copy is not scheduled yet.';
          const summary = await tool(session, 'memory.ask', {action: 'summary'});
          assert.deepEqual(summary, {ok: true, data: {reply: 'Summary: the copy is not scheduled yet.', pending_changed: false}}, 'the permission is asked once');
          assert.equal(model.requests.length, 2);

          // Dev Log understands this order by itself: no text comes back, the model is not asked and the task is added once
          const added = await tool(session, 'memory.ask', {text: 'añade la tarea "Revisar los registros"'});
          assert.equal(added.ok, true, JSON.stringify(added));
          assert.deepEqual([added.data.reply, added.data.pending_changed, added.data.open_pending.length], ['', true, 3], JSON.stringify(added));
          assert.match(String(added.data.note), /^Dev Log gave no text\..*read with memory\.recall.*an order that is repeated runs again$/, JSON.stringify(added));
          assert.equal(model.requests.length, 2, 'the model of Dev Log was not asked');
          assert.deepEqual(await openTasks(), ['Revisar los registros', 'Schedule the copy with cron', 'Test the restore']);
          assert.match((await tool(session, 'memory.recall')).data.text, /Revisar los registros/, 'reading shows what the order did, as the note says');

          // the model of Dev Log fails: the words of the provider do not reach the model of the program
          model.answer = () => ({status: 500, body: {error: {message: 'the fake model fell over'}}});
          const failed = await tool(session, 'memory.ask', {text: 'And now?'});
          assert.deepEqual([failed.ok, failed.error.code], [false, 'BITACORA_ERROR'], JSON.stringify(failed));
          assert.ok(!/fell over/.test(JSON.stringify(failed)), JSON.stringify(failed));

          // a renumbering is only proposed: nothing changes until the person accepts it in Dev Log
          const proposal = await tool(session, 'memory.ask', {text: '1.0 => 2.0'});
          assert.equal(proposal.ok, true, JSON.stringify(proposal));
          assert.deepEqual([proposal.data.reply, proposal.data.pending_changed], ['', false], JSON.stringify(proposal));
          assert.match(String(proposal.data.note), /^Dev Log gave no text\./, JSON.stringify(proposal));
          assert.deepEqual((await devlog(tab, 'getProject', {id: project.id})).data.versions.map(note => note.version), ['1.0'], 'nothing is renumbered until Accept');

          // «Otro esquema» on the card waits for the scheme: Dev Log is busy with the person, and the model is not asked meanwhile
          await tab.click('#aiMessages [data-renum-other]');
          const busy = await tool(session, 'memory.ask', {text: 'And now?'});
          assert.deepEqual([busy.ok, busy.error.code], [false, 'BUSY'], JSON.stringify(busy));
          assert.match(busy.error.message, /waiting for the person to finish something in its tab/);
          assert.equal(model.requests.length, 3, 'the model was not asked');
          await tab.fill('#aiInput', '1.0 => 2.0'); // the person types the scheme and presses Send: nothing waits any more
          await tab.click('#aiSend');
          model.answer = () => 'Nothing is waiting.';
          const free = await tool(session, 'memory.ask', {text: 'And now?'});
          assert.deepEqual(free, {ok: true, data: {reply: 'Nothing is waiting.', pending_changed: false}}, JSON.stringify(free));
          assert.equal(model.requests.length, 4);
          assertQuiet(session);
        }, apart);
      }finally{ model.server.close(); }
    });

    await test('the assistant of Dev Log, refused: Cancel in its own dialog gives BRIDGE_AI_DENIED to memory.ask alone, the model is never asked and the other tools work; Connect and test again lets it ask once more', async () => {
      const model = await startFakeModel();
      try{
        await withProgram(world, async session => {
          const {tab} = await connectByClicks(session, true, 'allow');
          await saveSettings(session);
          assert.equal((await tool(session, TEN[1][0], TEN[1][1])).ok, true, 'memory.link');
          await giveDevLogAModel(tab, model);
          model.answer = () => 'Nothing is left.';
          const refused = await askAndAnswerDialog(session, tab, {text: 'What is left to do?'}, 'cancel');
          assert.deepEqual([refused.answer.ok, refused.answer.error.code], [false, 'BITACORA_ERROR'], JSON.stringify(refused.answer));
          assert.match(refused.answer.error.message, /did not allow the assistant/);
          assert.equal(model.requests.length, 0, 'the model was not asked');
          const again = await tool(session, 'memory.ask', {action: 'pending'});
          assert.match(again.error.message, /did not allow the assistant/, 'the refusal stands, and no dialog opens again');
          assert.equal((await tool(session, 'memory.recall')).ok, true, 'the other tools work');
          assert.equal((await tool(session, 'memory.status')).data.link.state, 'connected', 'the link stays');
          await connectByClicks(session, false);
          const allowed = await askAndAnswerDialog(session, tab, {text: 'What is left to do?'}, 'allow');
          assert.deepEqual(allowed.answer, {ok: true, data: {reply: 'Nothing is left.', pending_changed: false}}, JSON.stringify(allowed.answer));
          assert.equal(model.requests.length, 1);
          assertQuiet(session);
        }, apart);
      }finally{ model.server.close(); }
    });

    await test('the assistant of Dev Log deletes: a note or a project waits for Confirm in its tab, and removing a pending task asks nothing', async () => {
      const model = await startFakeModel();
      try{
        await withProgram(world, async session => {
          const {tab} = await connectByClicks(session, true, 'allow');
          await saveSettings(session);
          for(const [name, args] of [TEN[1], TEN[2], TEN[4], TEN[5]]) assert.equal((await tool(session, name, args)).ok, true, name);
          assert.equal((await devlog(tab, 'createProject', {name: 'Old experiments'})).ok, true);
          await giveDevLogAModel(tab, model);
          const projects = async () => (await devlog(tab, 'listProjects')).data.map(item => item.name).sort();
          const {id} = (await devlog(tab, 'listProjects')).data.find(item => item.name === GENERAL);
          const notes = async () => (await devlog(tab, 'getProject', {id})).data.versions.map(note => note.version);
          const waiting = tab.locator('#aiMessages .msg.action.ask'); // the card of an action that waits for Confirm or Cancel
          const asks = what => waiting.waitFor({timeout: 5000}).catch(() => { throw new Error(what + ': no card waits for Confirm, so Dev Log did not ask'); });

          model.answer = () => '[[ACTION: delete-note note=1.1]]';
          const {answer} = await askAndAnswerDialog(session, tab, {text: 'Tidy up the log'}, 'allow');
          assert.deepEqual([answer.ok, answer.data.reply, answer.data.pending_changed], [true, '', false], JSON.stringify(answer));
          assert.match(String(answer.data.note), /^Dev Log gave no text\./, JSON.stringify(answer));
          await asks('delete-note');
          assert.deepEqual(await notes(), ['1.0', '1.1'], 'nothing is deleted while the card waits');
          await waiting.locator('[data-act="no"]').click();
          await waiting.waitFor({state: 'detached'});
          assert.deepEqual(await notes(), ['1.0', '1.1'], 'Cancel keeps the note');

          model.answer = () => '[[ACTION: delete-project project="Old experiments"]]';
          assert.equal((await tool(session, 'memory.ask', {text: 'Tidy up the log'})).ok, true);
          await asks('delete-project');
          assert.deepEqual(await projects(), [GENERAL, 'Old experiments'], 'nothing is deleted while the card waits');
          await waiting.locator('[data-act="go"]').click();
          await until(async () => (await projects()).length === 1, 'the project to be deleted');
          assert.deepEqual(await projects(), [GENERAL], 'Confirm deletes the project asked for and no other');

          model.answer = () => '[[ACTION: remove-pending pending="Schedule the copy with cron"]]';
          const removed = await tool(session, 'memory.ask', {text: 'Tidy up the log'});
          assert.equal(await waiting.count(), 0, 'removing a pending task asks nothing');
          assert.deepEqual([removed.ok, removed.data.pending_changed], [true, true], JSON.stringify(removed));
          assert.deepEqual(removed.data.open_pending.map(task => task.text), ['Test the restore'], JSON.stringify(removed));
          assertQuiet(session);
        }, apart);
      }finally{ model.server.close(); }
    });
  }finally{
    await browser.close();
    server.close();
    second.server.close();
    fs.rmSync(folder, {recursive: true, force: true});
  }

  const failed = results.filter(result => !result.ok);
  for(const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'} devlog_e2e: ${result.name} (${result.ms} ms)${result.ok ? '' : '\n' + result.error}`);
  console.log(`Dev Log e2e: ${results.length - failed.length}/${results.length}`);
  if(FILTER && !results.length) console.log(`FAIL test_devlog_e2e: DEVLOG_E2E_FILTER matches no test: ${FILTER}`);
  if(failed.length || (FILTER && !results.length)) process.exitCode = 1;
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
