'use strict';

/* End-to-end harness for the iterative review: the REAL application functions (streaming,
   router, loop, chat rendering, translation, scoring, diff, budget) run in a VM against a
   fake provider that is a real HTTP server on 127.0.0.1. Only the browser-bound pieces
   (CodeMirror, DOM elements, history persistence, connection ping) are replaced. */

const http = require('node:http');
const {HTML, vm, makeContext, runFunctions, runClass, extractConstBlock} = require('./test_helpers');
const {FakeEl, fakeDocument, loadTranslationLayer, setLang} = require('./review_fixtures');

function mulberry32(seed){
  return function(){
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ----------------------------- fake provider ----------------------------- */

function openAiSse(text, seed){
  const rnd = mulberry32(seed || 1);
  const chars = Array.from(text);
  let out = '';
  for(let i = 0; i < chars.length;){
    const n = 1 + Math.floor(rnd() * 6);
    out += 'data: ' + JSON.stringify({choices: [{index: 0, delta: {content: chars.slice(i, i + n).join('')}}]}) + '\n\n';
    i += n;
  }
  out += 'data: ' + JSON.stringify({choices: [{index: 0, delta: {}, finish_reason: 'stop'}]}) + '\n\n' + 'data: [DONE]\n\n';
  return Buffer.from(out, 'utf8');
}

function anthropicSse(text, seed){
  const rnd = mulberry32(seed || 1);
  const chars = Array.from(text);
  let out = 'event: message_start\ndata: ' + JSON.stringify({type: 'message_start', message: {id: 'msg_1', role: 'assistant', content: []}}) + '\n\n';
  for(let i = 0; i < chars.length;){
    const n = 1 + Math.floor(rnd() * 6);
    out += 'event: content_block_delta\ndata: ' + JSON.stringify({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: chars.slice(i, i + n).join('')}}) + '\n\n';
    i += n;
  }
  out += 'event: message_stop\ndata: ' + JSON.stringify({type: 'message_stop'}) + '\n\n';
  return Buffer.from(out, 'utf8');
}

/* Writes `bytes` in arbitrary byte chunks (they may cut JSON, separators and multi-byte
   characters anywhere). plan: {seed, chunk (fixed size) | maxChunk, delayMs, cutAt (stop early)}. */
async function writeChunked(res, bytes, plan){
  plan = plan || {};
  const rnd = mulberry32(plan.seed || 1);
  const end = plan.cutAt === undefined ? bytes.length : Math.min(plan.cutAt, bytes.length);
  let pos = 0;
  while(pos < end){
    const n = plan.chunk || 1 + Math.floor(rnd() * (plan.maxChunk || 60));
    res.write(bytes.subarray(pos, Math.min(end, pos + n)));
    pos += n;
    await delay(plan.delayMs === undefined ? 1 : plan.delayMs);
  }
}

async function startServer(handler){
  const requests = [];
  const server = http.createServer((req, res) => {
    req.socket.setNoDelay(true);
    const parts = [];
    req.on('data', chunk => parts.push(chunk));
    req.on('end', async () => {
      const raw = Buffer.concat(parts).toString('utf8');
      let body = null;
      try{ body = raw ? JSON.parse(raw) : null; }catch(error){ body = {unparsable: raw}; }
      const record = {url: req.url, method: req.method, headers: req.headers, body, index: requests.length, clientClosed: false};
      res.on('close', () => { record.clientClosed = !res.writableFinished; });
      requests.push(record);
      try{ await handler(record, req, res); }catch(error){ try{ res.destroy(); }catch(ignored){ /* already gone */ } }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    requests,
    port: server.address().port,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  };
}

/* ------------------------------ fake editor ------------------------------ */

/* A CodeMirror 5 document with what the application relies on: a ranged replace, line classes and an Undo history in which the consecutive
   changes of one origin that starts with «*» are one event (as CodeMirror merges them). getHistory/setHistory copy the history. */
class FakeDoc {
  constructor(text, mode){
    this.text = String(text == null ? '' : text);
    this.mode = mode;
    this.done = [];
    this.undone = [];
    this.lastOrigin = null;
    this.classes = [];
    this.origins = []; // the origin of every change this document has received, in order (setHistory does not erase it)
  }
  getValue(){ return this.text; }
  lineCount(){ return this.text.split('\n').length; }
  lastLine(){ return this.lineCount() - 1; }
  getLine(n){ return this.text.split('\n')[n] || ''; }
  getRange(from, to){ return this.text.slice(this.indexFromPos(from), this.indexFromPos(to)); }
  indexFromPos(pos){
    const lines = this.text.split('\n');
    const line = Math.min(Math.max(pos.line, 0), lines.length - 1);
    let index = 0;
    for(let i = 0; i < line; i++) index += lines[i].length + 1;
    return index + Math.min(Math.max(pos.ch, 0), lines[line].length);
  }
  posFromIndex(index){
    const head = this.text.slice(0, Math.min(Math.max(index, 0), this.text.length)).split('\n');
    return {line: head.length - 1, ch: head[head.length - 1].length};
  }
  change(from, to, added, origin){
    const removed = this.text.slice(from, to);
    this.text = this.text.slice(0, from) + added + this.text.slice(to);
    this.undone.length = 0;
    this.origins.push(origin || '');
    const entry = {at: from, removed, added};
    if(origin && origin.charAt(0) === '*' && origin === this.lastOrigin && this.done.length) this.done[this.done.length - 1].changes.push(entry);
    else this.done.push({changes: [entry]});
    this.lastOrigin = origin || null;
  }
  replaceRange(text, from, to, origin){
    const a = this.indexFromPos(from);
    this.change(a, to ? this.indexFromPos(to) : a, String(text), origin);
  }
  setValue(text){ this.change(0, this.text.length, String(text), 'setValue'); }
  undo(){
    const event = this.done.pop();
    if(!event) return false;
    for(const c of event.changes.slice().reverse()) this.text = this.text.slice(0, c.at) + c.removed + this.text.slice(c.at + c.added.length);
    this.undone.push(event);
    this.lastOrigin = null;
    return true;
  }
  historySize(){ return {undo: this.done.length, redo: this.undone.length}; }
  getHistory(){ return JSON.parse(JSON.stringify({done: this.done, undone: this.undone})); }
  setHistory(history){
    this.done = JSON.parse(JSON.stringify(history.done));
    this.undone = JSON.parse(JSON.stringify(history.undone));
    this.lastOrigin = null;
  }
  addLineClass(line, where, cls){ const handle = {line, where, cls}; this.classes.push(handle); return handle; }
  removeLineClass(handle){ const at = this.classes.indexOf(handle); if(at >= 0) this.classes.splice(at, 1); return handle; }
}

/* The editor shows one document at a time (swapDoc, as the tabs do); everything it is asked about the text goes to that document */
class FakeEditor {
  constructor(doc){
    this.doc = doc;
    this.scroll = {top: 0};
    this.scrolls = [];
  }
  getDoc(){ return this.doc; }
  swapDoc(doc){ const old = this.doc; this.doc = doc; return old; }
  getScrollInfo(){ return {top: this.scroll.top, left: 0, height: 400, clientHeight: 400}; }
  scrollIntoView(pos){ const line = typeof pos === 'number' ? pos : pos.line; this.scrolls.push(line); this.scroll.top = line * 16; }
}
for(const name of ['getValue', 'setValue', 'lineCount', 'lastLine', 'getLine', 'getRange', 'indexFromPos', 'posFromIndex', 'replaceRange', 'undo', 'historySize', 'getHistory', 'setHistory', 'addLineClass', 'removeLineClass']){
  FakeEditor.prototype[name] = function(...args){ return this.doc[name](...args); };
}

/* ------------------------------ app under test ------------------------------ */

function looseElement(){
  const el = new FakeEl('div');
  return new Proxy(el, {
    get: (target, key) => (key in target ? target[key] : (typeof key === 'string' ? () => {} : undefined)),
    set: (target, key, value) => { target[key] = value; return true; }
  });
}

function constStatement(name, oneLine){
  const match = new RegExp('const ' + name + ' =' + (oneLine ? '[^\\n]*\\n' : '[\\s\\S]*?;\\n')).exec(HTML);
  if(!match) throw new Error('constant not found in the application: ' + name);
  return match[0];
}

/* fetch for the VM: same network stack as a browser would use, with the Anthropic URL
   redirected to the fake server, and the size of every body read recorded. */
function makeFetch(serverRef, readSizes){
  return async (url, init) => {
    let target = String(url);
    if(target.startsWith('https://api.anthropic.com')) target = `http://127.0.0.1:${serverRef.port}/anthropic` + target.slice('https://api.anthropic.com'.length);
    const response = await fetch(target, init);
    const sizes = [];
    readSizes.push(sizes);
    const original = response.body;
    return {
      ok: response.ok, status: response.status, statusText: response.statusText, headers: response.headers,
      json: () => response.json(), text: () => response.text(),
      body: original && {
        getReader(){
          const reader = original.getReader();
          return {
            async read(){ const result = await reader.read(); if(!result.done) sizes.push(result.value.length); return result; },
            cancel: (...args) => reader.cancel(...args),
            releaseLock: () => reader.releaseLock()
          };
        }
      }
    };
  };
}

function createApp(options){
  options = options || {};
  const chat = new FakeEl('div');
  const log = {history: [], sendButton: 0, connection: 0, editorLang: []};
  const editor = new FakeEditor(new FakeDoc(options.script === undefined ? 'echo old\n' : options.script, 'shell'));
  // «the editor» of the scenarios: the script of the tab in front
  const editorState = {get value(){ return editor.getValue(); }, set value(text){ editor.setValue(text); }};
  const cm = new Proxy(editor, {get: (target, key) => (key in target ? (typeof target[key] === 'function' ? target[key].bind(target) : target[key]) : (typeof key === 'string' ? () => {} : undefined))});
  const elements = {toastStack: looseElement()};
  const readSizes = [];
  const serverRef = options.server || {port: 1};
  const ctx = makeContext({
    document: fakeDocument(),
    chatMessages: chat,
    cm,
    $: id => (elements[id] = elements[id] || looseElement()),
    editorFilename: looseElement(), emptyHint: looseElement(), lineMenu: looseElement(),
    dangerBanner: looseElement(), dangerList: looseElement(), syntaxList: looseElement(),
    dangerGroup: looseElement(), syntaxGroup: looseElement(),
    AbortController, TextDecoder, setTimeout, clearTimeout,
    fetch: makeFetch(serverRef, readSizes),
    hideLineMenu(){}, updateSendButton(){ log.sendButton++; }, checkConnection(){ log.connection++; },
    CodeMirror: {Doc: (text, mode) => new FakeDoc(text, mode)},
    setEditorLang(lang){ log.editorLang.push(lang); ctx.currentLang = lang || 'bash'; }, // as the real one: the language of the script in front
    ensureHistoryLineage(){ log.history.push(['lineage']); },
    appendHistoryVersion(...args){ log.history.push(['version', ...args]); },
    updateContextIndicator(){}
  });
  loadTranslationLayer(ctx);
  vm.runInContext(constStatement('planTab', true) + constStatement('scriptTabs', true), ctx); // the tabs of the editor, as the page declares them
  for(const name of ['DEFAULT_SYSTEM_PROMPT_ES', 'DEFAULT_SYSTEM_PROMPT_EN', 'DEFAULT_SYSTEM_PROMPT_LOW_ES', 'DEFAULT_SYSTEM_PROMPT_LOW_EN', 'TERMINAL_SYSTEM_PROMPT_ES', 'TERMINAL_SYSTEM_PROMPT_EN']) vm.runInContext(constStatement(name), ctx);
  for(const name of ['TOKEN_CHARS_PER_TOKEN', 'TOKEN_OVERHEAD_PER_MSG', 'TOKEN_ESTIMATE_PER_IMAGE', 'CONTEXT_SAFETY_MARGIN', 'MASK_MIN_BLOCK_LINES', 'SUMMARY_MAX_TOKENS', 'SUMMARY_MAX_SHARE', 'SUMMARY_MIN_TOKENS', 'SUMMARY_FIRST_CHARS', 'SUMMARY_USER_CHARS', 'SUMMARY_ASSISTANT_CHARS', 'MAX_ATTACHMENT_CHARS', 'MAX_HTTP_AUTO_RETRIES', 'MAX_ENTRY_TABS']) vm.runInContext(constStatement(name, true), ctx);
  vm.runInContext(extractConstBlock(HTML, 'BASH_DANGEROUS_PATTERNS', '[', ']') + ';', ctx);
  vm.runInContext(extractConstBlock(HTML, 'PYTHON_DANGEROUS_PATTERNS', '[', ']') + ';', ctx);
  vm.runInContext(extractConstBlock(HTML, 'ANTHROPIC_ERROR_TYPE_STATUS', '{', '}') + ';', ctx);
  vm.runInContext("var conversation = [], exportTranscript = [], historyItems = [], isStreaming = false, abortController = null, currentLang = 'bash', currentAssistantBubble = null, currentAssistantRaw = '', currentAssistantExportEntry = null, assistantPaint = null, pendingAttachment = null, terminalMode = false, lastScriptNameHint = '', currentHistoryId = null, contextTrimWarned = false, lastGeneratedCode = '', lastGeneratedLang = 'bash', pendingRetry = null;", ctx);
  vm.runInContext(extractConstBlock(HTML, 'LANGUAGE_PROFILES', '[', ']') + ';', ctx); // fenceForLang: the fence word of each language
  runFunctions(ctx, [
    'approxTokenCount', 'messageImageTokens', 'estimateMessagesTokens', 'answerRoom', 'extractFencedBlocks', 'fenceFor', 'scriptCompareKey', 'textCarriesScript', 'scriptWindowForModel', 'scriptWindowNote',
    'buildEditorScriptNote', 'buildOtherScriptsNote', 'buildBlockMask', 'listMaskableBlocks', 'condenseTurnText', 'buildSummaryLine', 'makeHistorySummarizer', 'planRequestContext', 'planCurrentRequest', 'memoryCountLine', 'memoryContextText', 'memoryContextBlock',
    'formatContextOverflowNotice', 'formatContextTrimNotice', 'announceContextPlan',
    'getLocalizedDefaultSystemPrompt', 'getLocalizedTerminalSystemPrompt', 'buildResponseLanguageInstruction', 'buildSystemPrompt', 'buildActiveSystemText',
    'langToMode', 'extForLang', 'settingNumber', 'normalizeSseChunk', 'toOpenAIMessage', 'toAnthropicMessage',
    'parseErrorResponse', 'httpStatusHint', 'detectCloudProviderFromBaseUrl', 'sleepAbortable', 'connectionErrorMessage',
    'streamOpenAICompatible', 'streamAnthropicResponse', 'streamAssistantResponse', 'pushUserTurn',
    'escapeHtml', 'inlineFormat', 'renderMarkdownToHtml', 'reviewVerdictBlockHtml', 'ensureAssistantBubble', 'patchHtml', 'flushAssistantPaint', 'scheduleAssistantPaint', 'appendAssistantChatText', 'splitNoticeGlyph', 'noticeIconHtml','spriteIcon','paintIconText', 'offerRetry', 'liveRetry', 'retryRefusal', 'startRetry', 'pressRetry', 'addMessage', 'pushExportEntry',
    'patternMatchesText', 'buildDangerScanUnits', 'findDangerousPattern', 'maskInertMessages', 'findDangerMatches', 'scanDangerous', 'analyzeBashSyntax', 'analyzePythonSyntax', 'endsWithOddBackslashes', 'resetCodeIssuesUI', 'summarizeStaticFindings',
    'buildReviewScoreInstruction', 'buildReviewFirstPassPrompt', 'buildReviewFollowupPassPrompt', 'adaptReviewForTarget',
    'reviewScoreLineRegex', 'parseReviewScoreLine', 'buildFallbackReviewScore', 'scoreTierClass', 'normalizeReviewScore', 'computeReviewScores',
    'normalizeForCompare', 'compactReviewPassHistory', 'prepareIterativePassCode', 'evaluateReviewPassBudget', 'formatReviewBudgetNotice',
    'diffLinesLCS', 'diffHunks', 'buildDiffHtml', 'buildReviewScoreCardHtml', 'buildReviewPassBadgeHtml', 'recordAppEvent', 'showToast',
    'ensureScriptTabs', 'activeScriptTab', 'syncActiveScriptTab', 'scriptTabLabels', 'renderScriptTabs', 'showScriptTab', 'scriptTabsFull', 'warnScriptTabsFull', 'openScriptTab', 'discardScriptTab', 'readScriptHeader',
    'fenceLanguageWord', 'sameScriptLanguage', 'requestWantsNewScript', 'scriptKeepShare', 'replaceEditorText', 'flashEditorLines', 'applyScriptVersion', 'followLines', 'makeStepSync',
    'startReviewLive', 'abortReviewLive', 'finishReviewLive',
    'blockSeparator', 'makeRouter', 'commitRouterCode', 'showHeldCode',
    // Review / Fix / Ask on a selection: the menu actions, the router that writes the correction in the selected lines, and the cards they leave
    'languageProfile', 'fenceForLang', 'lineLabelFor', 'lineActionIcon', 'lineActionLabel', 'endPosAfterInsert', 'registerReviewCard', 'applyReviewProposal', 'undoAppliedFix',
    'renderAppliedFixCard', 'renderInlineCodeCard', 'addLineActionUserMessage', 'looksLikeFullScriptNotFragment', 'tryExtractFocusedFix',
    'applyFixToEditor', 'applyExtractedFixToEditor', 'makeRangeSync', 'makeLineActionRouter', 'startLineAction', 'runLineActionTurn',
    'runIterativeReview', 'effectiveReviewPasses', 'stopGeneration'
  ]);
  vm.runInContext('var reviewCards = [], reviewCardSeq = 0, MAX_REVIEW_CARDS = 30, lineActionPaint = new WeakMap();', ctx);
  vm.runInContext('var reviewLiveSeq = 0, routerSyncSeq = 0, codeBlockCount = 0, codeStartedThisTurn = false, lastGeneratedCode = "", lastGeneratedLang = "bash";', ctx);
  vm.runInContext('var appEvents = [];', ctx);
  runClass(ctx, 'StreamRouter');
  vm.runInContext(constStatement('EFFORT_PASS_DELTA') + "var effortLevel = 'medium';", ctx); // the pass count follows the effort level, Medium unless the options set another
  if(options.effort){ // the effort level shapes the system text of every request; the page loads it before the first request
    vm.runInContext(extractConstBlock(HTML, 'EFFORT_LEVELS', '[', ']') + ';', ctx);
    vm.runInContext(constStatement('DEFAULT_SYSTEM_PROMPT', true), ctx);
    vm.runInContext('var effortLevel = ' + JSON.stringify(options.effort) + ';', ctx);
    runFunctions(ctx, ['effortInstruction', 'effortIsLow', 'effortIsLean', 'withEffort', 'isBuiltInSystemPrompt']);
  }
  if(options.target){ // the Linux tab: the review must audit against the chosen distro
    for(const name of ['DISTRO_SVG_OPEN', 'DISTRO_DOT', 'DEB_PY', 'DEB_PY_ES']) vm.runInContext(constStatement(name), ctx);
    vm.runInContext(extractConstBlock(HTML, 'LINUX_DISTROS', '[', ']') + ';', ctx);
    vm.runInContext('var appMode = ' + JSON.stringify(options.target.mode) + ', linuxDistro = ' + JSON.stringify(options.target.distro) + ';', ctx);
    runFunctions(ctx, ['currentDistro']);
  }
  ctx.settings = Object.assign({
    provider: 'openai', baseUrl: `http://127.0.0.1:${serverRef.port}/v1`, model: 'demo', temperature: 0.2, topP: 0.9,
    maxTokens: 2048, contextLimit: 8000, reviewPasses: 2, apiKeyLocal: '', apiKeyAnthropic: '', envNotes: ''
  }, options.settings || {});
  setLang(ctx, options.lang || 'en');
  ctx.settings.systemPrompt = vm.runInContext('getLocalizedDefaultSystemPrompt(uiLang)', ctx);
  const read = expression => vm.runInContext(expression, ctx);
  return {
    ctx, chat, cm, editor, log, readSizes, editorState,
    /* the scripts open in the tabs of the editor, the one in front marked, each with the size of its Undo history */
    tabs: () => { read('ensureScriptTabs()'); return read('scriptTabs.list').map(tab => ({id: tab.id, lang: tab.lang, name: tab.name, active: read('scriptTabs.active') === tab.id, text: tab.doc.getValue(), undo: tab.doc.historySize().undo, history: tab.doc.getHistory()})); },
    run: () => read('runIterativeReview()'),
    stop: () => read('stopGeneration()'),
    isStreaming: () => read('isStreaming'),
    hasAbortController: () => read('abortController') !== null,
    conversation: () => JSON.parse(read('JSON.stringify(conversation)')),
    toasts: () => elements.toastStack.children.map(el => ({text: el.textContent, className: el.className})),
    /* Everything shown in the chat: plain text for text messages, markup for app-built or markdown ones. */
    messages: () => chat.children.map(wrap => {
      // the last child is the notice itself, unless a button (Retry, Send anyway, Keep reviewing) follows it
      const parts = wrap.children.filter(c => !/\bmsg-retry-btn\b/.test(c.className || ''));
      const body = parts[parts.length - 1];
      return {text: body ? body.textContent : '', html: body ? body.innerHTML : ''};
    })
  };
}

module.exports = {mulberry32, delay, openAiSse, anthropicSse, writeChunked, startServer, createApp};
