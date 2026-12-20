#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const HTML_FULL = fs.readFileSync(path.join(ROOT, 'script', 'LinuxMint-Scripter.html'), 'utf8');
// Third-party code embedded as <script|style data-vendor=...> is verified by test_security.py;
// every application-level extraction works on the application code only.
const HTML = HTML_FULL.replace(/<(script|style)\b[^>]*\bdata-vendor=[^>]*>[\s\S]*?<\/\1\s*>\n?/gi, '');
const TEST_FUNCTION_COVERAGE = new Set();

function previousSignificant(source, pos, lowerBound){
  for(let i = pos - 1; i >= lowerBound; i--){
    if(!/\s/.test(source[i])) return source[i];
  }
  return '';
}

function scanBalanced(source, open, openIndex){
  const close = open === '{' ? '}' : open === '[' ? ']' : ')';
  let depth = 0;
  let state = 'code';
  let quote = '';
  let escaped = false;
  let inRegexClass = false;
  let templateExprDepth = 0;
  for(let i = openIndex; i < source.length; i++){
    const ch = source[i];
    if(state === 'code'){
      if(ch === "'" || ch === '"'){
        state = 'string'; quote = ch; escaped = false; continue;
      }
      if(ch === '`'){
        state = 'template'; quote = '`'; escaped = false; templateExprDepth = 0; continue;
      }
      if(ch === '/' && source[i + 1] === '/') { state = 'line-comment'; i++; continue; }
      if(ch === '/' && source[i + 1] === '*') { state = 'block-comment'; i++; continue; }
      if(ch === '/'){
        const prev = previousSignificant(source, i, openIndex);
        if(!prev || '=(:,[!&|?{};>'.includes(prev)){
          state = 'regex'; inRegexClass = false; escaped = false; continue;
        }
      }
      if(ch === open) depth++;
      else if(ch === close){ depth--; if(depth === 0) return source.slice(openIndex, i + 1); }
      continue;
    }
    if(state === 'string'){
      if(escaped) escaped = false;
      else if(ch === '\\') escaped = true;
      else if(ch === quote) state = 'code';
      continue;
    }
    if(state === 'template'){
      if(escaped) escaped = false;
      else if(ch === '\\') escaped = true;
      else if(ch === '`' && templateExprDepth === 0) state = 'code';
      else if(ch === '$' && source[i + 1] === '{'){
        templateExprDepth++;
        i++;
      } else if(ch === '}' && templateExprDepth > 0) templateExprDepth--;
      continue;
    }
    if(state === 'regex'){
      if(escaped) escaped = false;
      else if(ch === '\\') escaped = true;
      else if(ch === '[') inRegexClass = true;
      else if(ch === ']' && inRegexClass) inRegexClass = false;
      else if(ch === '/' && !inRegexClass) state = 'code';
      continue;
    }
    if(state === 'line-comment'){
      if(ch === '\n') state = 'code';
      continue;
    }
    if(state === 'block-comment'){
      if(ch === '*' && source[i + 1] === '/') { state = 'code'; i++; }
      continue;
    }
  }
  throw new Error('Unclosed balanced block');
}

function extractFunctionBlock(source, name){
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b(?:async\\s+)?function\\s+${escapedName}\\s*\\(`);
  const match = re.exec(source);
  if(!match) throw new Error(`Function not found: ${name}`);
  const open = source.indexOf('{', match.index + match[0].length);
  if(open < 0) throw new Error(`Function body not found: ${name}`);
  return source.slice(match.index, open) + scanBalanced(source, '{', open);
}

function extractClassBlock(source, name){
  const re = new RegExp(`\\bclass\\s+${name}\\b`);
  const match = re.exec(source);
  if(!match) throw new Error(`Class not found: ${name}`);
  const open = source.indexOf('{', match.index + match[0].length);
  if(open < 0) throw new Error(`Class body not found: ${name}`);
  const body = scanBalanced(source, '{', open);
  return source.slice(match.index, open + 1) + body.slice(1);
}

function extractConstBlock(source, name, openChar, closeChar){
  const marker = `const ${name} = ${openChar}`;
  const start = source.indexOf(marker);
  if(start < 0) throw new Error(`Constant not found: ${name}`);
  const open = start + marker.length - 1;
  const block = scanBalanced(source, openChar, open);
  return source.slice(start, open) + block;
}

function extractScriptBlocks(html){
  const blocks = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while((m = re.exec(html))){
    if(/\bsrc\s*=/.test(m[1])) continue;
    blocks.push(m[2]);
  }
  return blocks;
}

function createRuntime(){
  return {
    console,
    TextEncoder,
    TextDecoder,
    ReadableStream,
    AbortController,
    AbortSignal,
    Response,
    Blob,
    performance,
    crypto: require('crypto').webcrypto,
    btoa: global.btoa,
    atob: global.atob,
    setTimeout,
    clearTimeout
  };
}

function makeContext(overrides = {}){
  return vm.createContext({
    ...createRuntime(),
    __recordTestFunctionCoverage: name => TEST_FUNCTION_COVERAGE.add(String(name)),
    // The application declares this as a top-level `let` that every storage write reads; extracted functions need it too.
    localDataFrozen: false,
    ...overrides
  });
}

function instrumentFunctionBlock(block, name){
  const open = block.indexOf('{');
  if(open < 0) throw new Error(`Function body not found: ${name}`);
  const hook = `\n__recordTestFunctionCoverage(${JSON.stringify(name)});\n`;
  return block.slice(0, open + 1) + hook + block.slice(open + 1);
}

// Table and helpers that language-aware functions read as globals; loaded once per context, before the requested functions.
const LANGUAGE_PRELUDE_FUNCTIONS = ['documentLangId', 'documentKind', 'editorDocumentKind', 'looksLikeSkillDocument', 'documentFileName', 'languageProfile', 'languageHasScriptya', 'languageBuiltByScriptya', 'fenceForLang', 'shebangProgram', 'skipLeadingComments', 'hasRubyMagicComment', 'startsLikeRust', 'startsLikeLua', 'startsLikeC', 'startsLikeJava', 'hasTypeScriptSyntax', 'sniffLanguage', 'fenceLanguageWord', 'resolveBlockLanguage'];

function ensureLanguagePrelude(ctx){
  // a test may have loaded the table itself: then only the functions it does not define yet are added
  const hasTable = vm.runInContext('typeof LANGUAGE_PROFILES', ctx) !== 'undefined';
  const names = hasTable ? LANGUAGE_PRELUDE_FUNCTIONS.filter(name => vm.runInContext(`typeof ${name}`, ctx) === 'undefined') : LANGUAGE_PRELUDE_FUNCTIONS;
  if(!hasTable) vm.runInContext(extractConstBlock(HTML, 'LANGUAGE_PROFILES', '[', ']') + ';', ctx);
  if(names.length) vm.runInContext(names.map(name => instrumentFunctionBlock(extractFunctionBlock(HTML, name), name)).join('\n\n'), ctx);
}

// Per-language analyzers and prompt rules: loaded only when the code being loaded names one of them.
const LANGUAGE_ANALYSIS_NEEDLE = /\b(?:dangerLanguageId|maskLanguageComments|maskInertLanguageText|analyzeBraceSyntax|LANGUAGE_DANGER_PATTERNS|INERT_LANGUAGE_PRINT)\b/;
const LANGUAGE_RULES_NEEDLE = /\b(?:buildLanguageRulesBlock|namedLanguages|languageInstallCommand|LANGUAGE_RULES)\b/;

function ensureLoaded(ctx, probe, consts, functions){
  if(vm.runInContext(`typeof ${probe}`, ctx) !== 'undefined') return;
  consts.forEach(([name, open, close]) => vm.runInContext(extractConstBlock(HTML, name, open, close) + ';', ctx));
  vm.runInContext(functions.map(name => instrumentFunctionBlock(extractFunctionBlock(HTML, name), name)).join('\n\n'), ctx);
}

function ensureLanguageAnalysis(ctx){
  ensureLoaded(ctx, 'LANGUAGE_DANGER_PATTERNS', [
    ['JS_DANGEROUS_PATTERNS', '[', ']'], ['GO_DANGEROUS_PATTERNS', '[', ']'], ['PHP_DANGEROUS_PATTERNS', '[', ']'],
    ['PERL_DANGEROUS_PATTERNS', '[', ']'], ['RUBY_DANGEROUS_PATTERNS', '[', ']'], ['RUST_DANGEROUS_PATTERNS', '[', ']'],
    ['TS_DANGEROUS_PATTERNS', '[', ']'], ['LUA_DANGEROUS_PATTERNS', '[', ']'], ['C_DANGEROUS_PATTERNS', '[', ']'], ['JAVA_DANGEROUS_PATTERNS', '[', ']'], ['LANGUAGE_DANGER_PATTERNS', '{', '}'], ['INERT_LANGUAGE_PRINT', '{', '}']
  ], ['dangerLanguageId', 'maskRustComments', 'maskRubyComments', 'maskTypeScriptComments', 'maskLanguageComments', 'maskInertLanguageText', 'findNonErasableTypeScript', 'analyzeRustSyntax', 'maskRubyCode', 'analyzeRubySyntax', 'maskLuaComments', 'analyzeLuaSyntax', 'maskCComments', 'analyzeCSyntax', 'maskJavaComments', 'hasJavaMain', 'analyzeJavaSyntax', 'analyzeBraceSyntax']);
}

function ensureLanguageRules(ctx){
  ensureLoaded(ctx, 'LANGUAGE_RULES', [['LANGUAGE_RULES', '{', '}']], ['namedLanguages', 'languageInstallCommand', 'buildLanguageRulesBlock']);
}

// Dev Log settings (constants, validation, normalization) and no-op syncs of the Dev Log and Scriptya forms, for code that reads or writes settings.devlog.
const DEVLOG_NEEDLE = /\b(?:normalizeDevlog|validateDevlogUrl|devlogHasData|cleanDevlogProjectId|DEVLOG_DEFAULTS)\b/;

/* The sizes of the model window and of its reply, read from the page so a test follows the real defaults. */
const CONTEXT_SIZE_NAMES = ['DEFAULT_CONTEXT_LIMIT', 'DEFAULT_OUTPUT_TOKENS', 'CONTEXT_LIMIT_MIN', 'CONTEXT_LIMIT_MAX', 'OUTPUT_TOKENS_MIN', 'OUTPUT_TOKENS_MAX', 'PREVIOUS_DEFAULT_SIZES'];
const CONTEXT_SIZE_NEEDLE = new RegExp('\\b(' + CONTEXT_SIZE_NAMES.join('|') + ')\\b');
function ensureContextSizes(ctx){
  for(const name of CONTEXT_SIZE_NAMES){
    if(vm.runInContext('typeof ' + name, ctx) !== 'undefined') continue;
    const found = new RegExp('^const ' + name + ' = [^;]+;', 'm').exec(HTML);
    if(!found) throw new Error('constant not found in the page: ' + name);
    vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
  }
}

/* The table of setting limits and its two readers, loaded from the page for code that reads a range from it. */
const SETTING_RULES_NEEDLE = /\b(?:SETTING_RULES|settingBounds|clampSetting)\b/;
function ensureSettingRules(ctx){
  ensureContextSizes(ctx);
  if(vm.runInContext('typeof SETTING_RULES', ctx) === 'undefined'){
    const found = /^const SETTING_RULES = [^;]+;/m.exec(HTML);
    if(!found) throw new Error('constant not found in the page: SETTING_RULES');
    vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
  }
  for(const name of ['settingBounds', 'clampSetting']){
    if(vm.runInContext('typeof ' + name, ctx) === 'undefined') vm.runInContext(extractFunctionBlock(HTML, name), ctx);
  }
}

// The guard on the steps of a plan, read from the page so a test follows the real value (a mutated one must be seen by the test).
const PLAN_STEPS_NEEDLE = /\bMAX_PLAN_STEPS\b/;
function ensurePlanSteps(ctx){
  if(vm.runInContext('typeof MAX_PLAN_STEPS', ctx) !== 'undefined') return;
  ['MAX_PLAN_STEPS', 'MAX_PLAN_SKILLS'].forEach(name => {
    const found = new RegExp('^const ' + name + ' = [^;]+;', 'm').exec(HTML);
    if(!found) throw new Error('constant not found in the page: ' + name);
    vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
  });
}

// The size limit of a keys file, read from the page so a test follows the real value (the Import button and keys.import share it).
const KEYS_IMPORT_NEEDLE = /\bMAX_KEYS_IMPORT_BYTES\b/;
function ensureKeysImportSize(ctx){
  if(vm.runInContext('typeof MAX_KEYS_IMPORT_BYTES', ctx) !== 'undefined') return;
  const found = /^const MAX_KEYS_IMPORT_BYTES = [^;]+;/m.exec(HTML);
  if(!found) throw new Error('constant not found in the page: MAX_KEYS_IMPORT_BYTES');
  vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
}

// The Model size profiles (Auto, Small, Medium, Large), read from the page; they are built from the size defaults.
const MODEL_SIZE_NEEDLE = /\bMODEL_SIZE_PROFILES\b/;
function ensureModelSizeProfiles(ctx){
  if(vm.runInContext('typeof MODEL_SIZE_PROFILES', ctx) !== 'undefined') return;
  ensureContextSizes(ctx);
  const found = /^const MODEL_SIZE_PROFILES = Object\.freeze\(\{[\s\S]*?\n\}\);/m.exec(HTML);
  if(!found) throw new Error('constant not found in the page: MODEL_SIZE_PROFILES');
  vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
}

const ATTACH_ICON_NEEDLE = /\battachmentIconId\b/;
function ensureAttachIcons(ctx){
  if(vm.runInContext('typeof ATTACH_ICON_EXT', ctx) !== 'undefined') return;
  vm.runInContext(extractConstBlock(HTML, 'ATTACH_ICON_EXT', '[', ']') + ';', ctx);
  vm.runInContext(extractConstBlock(HTML, 'ATTACH_ICON_LANG', '{', '}') + ';', ctx);
  const dotfile = /^const ATTACH_DOTFILE_SHELL = [^;]+;/m.exec(HTML);
  if(!dotfile) throw new Error('constant not found in the page: ATTACH_DOTFILE_SHELL');
  vm.runInContext(dotfile[0], ctx);
}

// How the last reply ended (cut at the output limit, reasoning streamed) and what the readers use to keep the reasoning out of the answer (the think
// splitter): the readers and performAssistantTurn share them as globals, read from the page.
const REPLY_END_NEEDLE = /\b(?:replyEnd|resetReplyEnd|noteFinish|noteThought|emptyReplyNotice|cutReplyNotice|ThinkSplitter|keepContent|splitThinkWhole)\b/;
function ensureReplyEnd(ctx){
  if(vm.runInContext('typeof resetReplyEnd', ctx) !== 'undefined') return;
  vm.runInContext('var replyEnd = {cut: false, cap: 0, thought: 0};', ctx);
  ['THINK_OPEN'].forEach(name => {
    const found = new RegExp('^const ' + name + ' = [^\\n]+;', 'm').exec(HTML);
    if(!found) throw new Error('constant not found in the page: ' + name);
    vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
  });
  const names = ['resetReplyEnd', 'noteFinish', 'noteThought', 'thinkTagState', 'keepContent', 'splitThinkWhole', 'emptyReplyNotice', 'cutReplyNotice', 'planUnfinished'];
  vm.runInContext(names.map(name => instrumentFunctionBlock(extractFunctionBlock(HTML, name), name)).join('\n\n'), ctx);
  if(vm.runInContext('typeof ThinkSplitter', ctx) === 'undefined') vm.runInContext(extractClassBlock(HTML, 'ThinkSplitter'), ctx);
}

function ensureDevlog(ctx){
  if(vm.runInContext('typeof normalizeDevlog', ctx) === 'undefined'){
    const from = HTML.indexOf('const DEVLOG_URL_MAX');
    const last = extractFunctionBlock(HTML, 'devlogHasData');
    const to = HTML.indexOf(last) + last.length;
    if(from < 0 || to <= from) throw new Error('Dev Log settings block not found');
    vm.runInContext(HTML.slice(from, to), ctx);
  }
  if(vm.runInContext('typeof syncDevlogForm', ctx) === 'undefined') vm.runInContext('function syncDevlogForm(){}', ctx);
  if(vm.runInContext('typeof syncScriptyaForm', ctx) === 'undefined') vm.runInContext('function syncScriptyaForm(){}', ctx);
  // devlogHasData reads the projects of the history, which the application declares as a top-level `let`.
  if(vm.runInContext('typeof projects', ctx) === 'undefined') ctx.projects = [];
}

// The memory over Dev Log: the batch engine and the layer that reads and writes through BitacoraLink, read from the page. Their functions name page
// globals (settings, BitacoraLink, the history) only when called, so a sandbox that never calls one needs none of them.
const MEMORY_NEEDLE = /\b(?:fnv1a32|redactMemoryText|memoryScope|memoryFail|memoryReadProject|memoryStatus|memoryRecall|memoryVersionsList|memoryGetNote|memorySearchNotes|memoryWriteNote|memoryAppendNote|memoryPendingAdd|memoryPendingSet|memoryLinkWork|memoryNextVersion|memoryComposeNote|memoryWritable|MEMORY_NOTE_TYPES|MEMORY_WRITE_TYPES|MEMORY_VERSIONS_MAX|MEMORY_SEARCH_MAX|planMemoryBatches|memoryBatchText)\b/;
function ensureMemory(ctx){
  if(vm.runInContext('typeof memorySearchNotes', ctx) !== 'undefined') return;
  ensureDevlog(ctx);
  const slice = (from, endMarker) => {
    const start = HTML.indexOf(from), end = HTML.indexOf(endMarker, start);
    if(start < 0 || end <= start) throw new Error('Memory block not found: ' + from);
    return HTML.slice(start, end);
  };
  // A sandbox may declare the batch constants itself: then only the layer is loaded.
  if(vm.runInContext('typeof MEMORY_BATCH_MIN_TOKENS', ctx) === 'undefined') vm.runInContext(slice('const MEMORY_BATCH_MIN_TOKENS', '/* ============================================================\n   DEV LOG LINK'), ctx);
  // What the batch engine calls on the page: the token estimate (and its constant) and the clamp of its budget.
  if(vm.runInContext('typeof TOKEN_CHARS_PER_TOKEN', ctx) === 'undefined') vm.runInContext(/^const TOKEN_CHARS_PER_TOKEN = [^;]+;/m.exec(HTML)[0], ctx);
  for(const name of ['approxTokenCount', 'boundedInt']) if(vm.runInContext('typeof ' + name, ctx) === 'undefined') vm.runInContext(extractFunctionBlock(HTML, name), ctx);
  vm.runInContext(slice('function fnv1a32', '\n/* ============================================================\n   STATE'), ctx);
}

// The chat-actions block (levels, domains, risk classes and the policy), read from the page for code that normalizes settings.chatActions or classifies a tool.
const CHAT_ACTIONS_NEEDLE = /\b(?:normalizeChatActions|agentToolRisk|agentToolGroup|chatActionPolicy|CHAT_ACTION_LEVELS|CHAT_ACTION_DOMAINS|CHAT_ACTIONS_DEFAULTS|CHAT_ACTION_GROUP_LABELS|syncChatActionsForm|paintChatActionsForm)\b/;
function ensureChatActions(ctx){
  // the card in Settings repaints from settings.chatActions; a sandbox has no card
  for(const name of ['syncChatActionsForm', 'paintChatActionsForm']){
    if(vm.runInContext('typeof ' + name, ctx) === 'undefined') vm.runInContext('function ' + name + '(){}', ctx);
  }
  if(vm.runInContext('typeof normalizeChatActions', ctx) !== 'undefined') return;
  const from = HTML.indexOf('const CHAT_ACTION_LEVELS');
  const last = extractFunctionBlock(HTML, 'chatActionPolicy');
  const to = HTML.indexOf(last) + last.length;
  if(from < 0 || to <= from) throw new Error('Chat actions block not found');
  vm.runInContext(HTML.slice(from, to), ctx);
}

// The chat-actions protocol and loop: the constants, the reader of an action block, the formatter of results and the functions of the loop, read from the page.
// The loop functions only name the page's globals (addMessage, pushUserTurn, chatAgentApi...), so a sandbox that never runs one needs none of them.
const CHAT_LOOP_NAMES = ['chatActionLoopActive', 'chatActionLine', 'chatActionErrorText', 'chatActionFail', 'parseChatActionBlock', 'formatChatActionResults', 'chatActionsEnabled', 'beginChatActionSession',
  'endChatActionSession', 'chatActionLive', 'closeActionCards', 'setActionCardState', 'settleActionCard', 'openActionCard', 'addActionCard', 'askChatActionConfirmation', 'runChatAction', 'offerNoteButtons', 'advanceChatActions'];
const CHAT_LOOP_NEEDLE = new RegExp('\\b(?:chatActionSession|CHAT_ACTION_MAX_[A-Z]+|CHAT_ACTION_KEYS|' + CHAT_LOOP_NAMES.join('|') + ')\\b');
function ensureChatActionLoop(ctx){
  ensureChatActions(ctx);
  if(vm.runInContext('typeof chatActionLoopActive', ctx) !== 'undefined') return;
  const from = HTML.indexOf('const CHAT_ACTION_MAX_BLOCKS');
  if(from < 0) throw new Error('Chat actions protocol not found');
  // everything from the constants up to the Dev Log block: constants, state, parser and formatter
  const to = HTML.indexOf('/* ============================================================\n   DEV LOG MEMORY IN BATCHES', from);
  vm.runInContext(HTML.slice(from, to), ctx);
  for(const name of CHAT_LOOP_NAMES.slice(6)) vm.runInContext(extractFunctionBlock(HTML, name), ctx);
}

// Helpers of the history entries that keep every script tab, and the check of which scripts are too long for the history: their constants and functions load from the page; snapshotScriptTabs (it reads the editor tabs) gets a one-script stand-in unless the test defines it
const ENTRY_TABS_NAMES = ['cleanTabText', 'cleanTabFile', 'sanitizeEntryTabs', 'tabsMatching', 'applyEntryTabs', 'sameEntryTabs', 'entryScriptTabs', 'historyKeepsScript', 'noticeBigScript'];
const ENTRY_TABS_NEEDLE = new RegExp('\\b(snapshotScriptTabs|' + ENTRY_TABS_NAMES.join('|') + ')\\b');
function ensureEntryTabs(ctx){
  for(const name of ['MAX_ENTRY_TABS', 'MAX_ENTRY_TAB_CODE']){
    if(vm.runInContext('typeof ' + name, ctx) !== 'undefined') continue;
    const found = new RegExp('^const ' + name + ' = [^;]+;', 'm').exec(HTML);
    if(!found) throw new Error('constant not found in the page: ' + name);
    vm.runInContext(found[0].replace(/^const /, 'var '), ctx);
  }
  for(const name of ENTRY_TABS_NAMES){
    if(vm.runInContext('typeof ' + name, ctx) === 'undefined') vm.runInContext(extractFunctionBlock(HTML, name), ctx);
  }
  // the throttle of noticeBigScript is a `let` in the page, which the constant search above does not take
  if(vm.runInContext('typeof bigScriptNoticeAt', ctx) === 'undefined') vm.runInContext('var bigScriptNoticeAt = 0;', ctx);
  if(vm.runInContext('typeof snapshotScriptTabs', ctx) === 'undefined'){
    vm.runInContext("function snapshotScriptTabs(){ const code = typeof cm !== 'undefined' && cm && cm.getValue ? cm.getValue() : ''; return {tabs: null, tab: 0, code, lang: typeof currentLang !== 'undefined' ? currentLang : 'bash'}; }", ctx);
  }
}

function runFunctions(ctx, names){
  const code = names.map(name => instrumentFunctionBlock(extractFunctionBlock(HTML, name), name)).join('\n\n');
  ensureLanguagePrelude(ctx);
  if(LANGUAGE_ANALYSIS_NEEDLE.test(code)) ensureLanguageAnalysis(ctx);
  if(LANGUAGE_RULES_NEEDLE.test(code)) ensureLanguageRules(ctx);
  if(DEVLOG_NEEDLE.test(code)) ensureDevlog(ctx);
  if(MEMORY_NEEDLE.test(code)) ensureMemory(ctx);
  if(CHAT_ACTIONS_NEEDLE.test(code)) ensureChatActions(ctx);
  if(CHAT_LOOP_NEEDLE.test(code)) ensureChatActionLoop(ctx);
  if(CONTEXT_SIZE_NEEDLE.test(code)) ensureContextSizes(ctx);
  if(SETTING_RULES_NEEDLE.test(code)) ensureSettingRules(ctx);
  if(MODEL_SIZE_NEEDLE.test(code)) ensureModelSizeProfiles(ctx);
  if(ENTRY_TABS_NEEDLE.test(code)) ensureEntryTabs(ctx);
  if(PLAN_STEPS_NEEDLE.test(code)) ensurePlanSteps(ctx);
  if(KEYS_IMPORT_NEEDLE.test(code)) ensureKeysImportSize(ctx);
  if(ATTACH_ICON_NEEDLE.test(code)) ensureAttachIcons(ctx);
  if(REPLY_END_NEEDLE.test(code)) ensureReplyEnd(ctx);
  vm.runInContext(code, ctx);
}

function getTestFunctionCoverage(){
  return new Set(TEST_FUNCTION_COVERAGE);
}

function resetTestFunctionCoverage(){
  TEST_FUNCTION_COVERAGE.clear();
}

function runClass(ctx, name){
  const code = extractClassBlock(HTML, name);
  if(PLAN_STEPS_NEEDLE.test(code)) ensurePlanSteps(ctx);
  if(CHAT_LOOP_NEEDLE.test(code)) ensureChatActionLoop(ctx);
  if(name === 'StreamRouter') ensureLanguagePrelude(ctx);
  vm.runInContext(code, ctx);
}

/* A simulated Dev Log for the tests of the memory tools: the eleven operations the program uses, answering as Dev Log does
   ({ok, data} or {ok:false, error:{code, message}}), plus what a test needs to break it on purpose. With no options it is an older
   Dev Log: it has no askAI, the twelfth operation, which only options.assistant adds, and none of the reads listVersions, getVersion
   and getText, which only options.reads adds.
   - api: the operations as a Dev Log tab offers them (its window.BitacoraAPI).
   - link: a stand-in for BitacoraLink on top of api, with its call, status, offers, connect, disconnect, subscribe and focus and its failure codes.
   - calls: every call that reached Dev Log as {op, args}, including the state read the link makes after each write.
   - focusCount(): how many times link.focus() asked for the Dev Log tab while the link was connected.
   Faults: fail(op, code) makes Dev Log answer a coded error, throws(op) makes it throw and timeout(op, {applied}) makes the link give up
   waiting (applied: the write happened anyway); each takes {times} (1 by default). The data can change behind the program's back, as it
   does when the person works in the Dev Log tab: seed, removePending, closePending, removeProject and setStorage.
   Assistant (options.assistant): askAI answers as the assistant of Dev Log does, {reply, pendingChanged}, or with ai-busy, ai-not-configured,
   project-not-found or invalid-argument, and state also says ai and aiBusy. setAssistant({ai, busy, reply}) sets whether a model is set, whether
   it is answering and what it replies (a text, or a function (asked, project) → text that may change the project through removePending and
   closePending). As in Dev Log, asking about another project opens it: selectedId() tells which one is open. An askAI that times out carries
   bitacora: 'ask-pending', as BitacoraLink gives it.
   Every message Dev Log gives carries DEVLOG_SIM_WORDS, so a test can check that none of Dev Log's own words reaches a model. */
const DEVLOG_SIM_OPS = Object.freeze(['state', 'listProjects', 'getProject', 'listPending', 'createProject', 'addVersion', 'setText', 'addPending', 'setPending', 'editPending', 'selectVersion']);
const DEVLOG_SIM_OPTIONAL = Object.freeze(['askAI']); // not counted in the eleven: an older Dev Log lacks it
const DEVLOG_SIM_READS = Object.freeze(['listVersions', 'getVersion', 'getText']); // optional too: the reads of the notes (a Dev Log without them still connects)
const DEVLOG_SIM_WRITES = Object.freeze(['createProject', 'addVersion', 'setText', 'addPending', 'setPending', 'editPending']);
const DEVLOG_SIM_WORDS = 'DEVLOG-OWN-WORDS';

function createDevLogSim(options){
  // shape: how getProject names the list of notes and their text; created: what createProject answers with (the id, a project object or nothing)
  const opts = Object.assign({version: '3.2.2', transport: 'bridge', url: 'https://devlog.test/', shape: 'versions', created: 'id', assistant: false, reads: false, ai: true}, options);
  const projects = [];
  const calls = [];
  const listeners = new Set();
  const faults = [];
  let seq = 0;
  let storage = 'local'; // where Dev Log keeps its data: 'local' (the disk of the browser) or 'memory' (lost when its tab closes)
  let selected = ''; // the project the person has open in the Dev Log tab
  let linkState = 'connected', problem = '', seen = 'local'; // seen: the storage as the link last read it
  let chain = Promise.resolve();
  let focuses = 0; // times the link was asked to bring the Dev Log tab forward
  let aiSet = opts.ai !== false; // whether a model is set in Dev Log
  let aiWorking = false; // whether its assistant is answering something (the state says so)
  let aiReply = null; // what the assistant answers: a text, or a function (asked, project) → text; null answers 'Answer to <what was asked>'
  let seenAi = opts.assistant && aiSet, seenBusy = false; // ai and aiBusy as the link last read them

  const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const ok = data => ({ok: true, data});
  const bad = code => ({ok: false, error: {code, message: DEVLOG_SIM_WORDS + ' ' + code}});
  const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
  const byId = id => projects.find(p => p.id === id) || null;
  const scope = args => byId(args.projectId === undefined ? selected : args.projectId);
  const sorted = p => { p.pending = p.pending.filter(t => !t.done).concat(p.pending.filter(t => t.done)); }; // open tasks first, done ones last
  const numberOf = (p, task) => p.pending.indexOf(task) + 1;
  const addNote = (p, version, body, reverts) => {
    const note = {id: 'v' + (++seq), version, index: p.versions.length, text: body, reverts: reverts || ''};
    p.versions.push(note);
    return note;
  };
  const newProject = (name, description) => {
    const p = {id: 'p' + (++seq), name, description: description || '', versions: [], pending: []};
    addNote(p, '1.0', ''); // a new project comes with an empty 1.0
    projects.push(p);
    return p;
  };
  const taskOf = args => { const p = scope(args); return {p, task: p ? p.pending.find(t => t.id === args.id) || null : null}; };
  const noteRow = (v, brief) => ({id: v.id, index: v.index, version: v.version, instructions: brief ? v.text.slice(0, 120) : v.text, revertsVersionId: v.reverts || ''});
  // a note by id, in the project of args.projectId or, with none, in any (as Dev Log looks for it)
  const noteById = args => { for(const p of args.projectId ? projects.filter(x => x.id === args.projectId) : projects){ const v = p.versions.find(x => x.id === args.id); if(v) return v; } return null; };

  const model = {
    state: () => ok(Object.assign({version: opts.version, storage, unsaved: false, projects: projects.length}, opts.assistant ? {ai: aiSet, aiBusy: aiWorking} : {})),
    listProjects: () => ok(projects.map(p => ({id: p.id, name: p.name, versions: p.versions.length}))),
    getProject: args => {
      const p = byId(args.id === undefined ? selected : args.id); // getProject names its project id, the other operations projectId
      if(!p) return bad('project-not-found');
      const notes = opts.shape === 'notes';
      const rows = p.versions.map(v => (notes ? {id: v.id, version: v.version, index: v.index, text: v.text} : {id: v.id, version: v.version, index: v.index, instructions: v.text}));
      return ok(Object.assign({id: p.id, name: p.name, description: p.description}, notes ? {notes: rows} : {versions: rows}));
    },
    // the optional reads of the notes: one row per note (index is only for ordering here), the text cut to 120 characters when brief
    listVersions: args => {
      const p = scope(args);
      return p ? ok(p.versions.map(v => noteRow(v, args.brief === true))) : bad('project-not-found');
    },
    getVersion: args => { const v = noteById(args); return v ? ok(Object.assign(noteRow(v, false), {changeAnalyses: []})) : bad('version-not-found'); },
    getText: args => { const v = noteById(args); return v ? ok({id: v.id, version: v.version, text: v.text}) : bad('version-not-found'); },
    listPending: args => {
      const p = scope(args);
      return p ? ok(p.pending.map((t, i) => ({id: t.id, n: i + 1, text: t.text, done: t.done, source: t.source}))) : bad('project-not-found');
    },
    createProject: args => {
      if(!text(args.name, 200) || (args.description !== undefined && (typeof args.description !== 'string' || args.description.length > 2000))) return bad('invalid-argument');
      const p = newProject(args.name, args.description);
      if(args.select !== false) selected = p.id;
      return ok(opts.created === 'project' ? {project: {id: p.id, name: p.name}} : opts.created === 'none' ? {} : {id: p.id, name: p.name});
    },
    addVersion: args => {
      const p = scope(args);
      if(!p) return bad('project-not-found');
      if(!text(args.version, 40) || typeof args.instructions !== 'string') return bad('invalid-argument');
      if(args.revertsVersionId !== undefined && !p.versions.some(v => v.id === args.revertsVersionId)) return bad('version-not-found');
      const note = addNote(p, args.version, args.instructions, args.revertsVersionId);
      return ok({id: note.id, version: note.version, index: note.index});
    },
    setText: args => {
      const p = scope(args);
      if(!p) return bad('project-not-found');
      const note = p.versions.find(v => v.id === args.id);
      if(!note) return bad('version-not-found');
      if(typeof args.text !== 'string') return bad('invalid-argument');
      note.text = args.append === true ? note.text + args.text : args.text; // append joins with no separator
      return ok({id: note.id, version: note.version, length: note.text.length});
    },
    addPending: args => {
      const p = scope(args);
      if(!p) return bad('project-not-found');
      if(!text(args.text, 500)) return bad('invalid-argument');
      const task = {id: 't' + (++seq), text: args.text, done: false, source: 'manual'}; // no check for a twin: that is the caller's job
      p.pending.push(task);
      sorted(p);
      return ok({id: task.id, text: task.text, n: numberOf(p, task)});
    },
    setPending: args => {
      const {p, task} = taskOf(args);
      if(!task) return bad('pending-not-found'); // also for a project that does not exist
      if(args.done !== undefined && typeof args.done !== 'boolean') return bad('invalid-argument');
      task.done = args.done !== false; // left out counts as true
      sorted(p);
      return ok({id: task.id, done: task.done, n: numberOf(p, task)});
    },
    editPending: args => {
      const {p, task} = taskOf(args);
      if(!task) return bad('pending-not-found');
      if(!text(args.text, 500)) return bad('invalid-argument');
      task.text = args.text;
      return ok({id: task.id, text: task.text, n: numberOf(p, task)});
    },
    selectVersion: args => {
      const p = scope(args);
      if(!p) return bad('project-not-found');
      const note = p.versions.find(v => v.id === args.id);
      if(!note) return bad('version-not-found');
      selected = p.id;
      return ok({id: note.id, version: note.version});
    },
    askAI: args => { // the checks come in the order of Dev Log
      const quick = ['summary', 'changes', 'contradictions', 'pending'];
      if(args.action !== undefined && !quick.includes(args.action)) return bad('invalid-argument');
      const asked = args.action ? 'action:' + args.action : (typeof args.text === 'string' ? args.text.trim().slice(0, 4000) : '');
      if(!asked) return bad('invalid-argument');
      if(args.projectId && args.projectId !== selected){ // asking about another project opens it in Dev Log
        if(!byId(args.projectId)) return bad('project-not-found');
        selected = args.projectId;
      }
      const p = byId(selected);
      if(!p) return bad('project-not-found');
      if(aiWorking) return bad('ai-busy');
      if(!aiSet) return bad('ai-not-configured');
      const before = JSON.stringify(p.pending);
      const said = typeof aiReply === 'function' ? aiReply(asked, p) : aiReply === null ? 'Answer to ' + asked : aiReply;
      return ok({reply: said, pendingChanged: before !== JSON.stringify(p.pending)});
    }
  };

  const takeFault = (op, kinds) => {
    const at = faults.findIndex(f => f.op === op && kinds.includes(f.kind));
    if(at < 0) return null;
    const fault = faults[at];
    if(--fault.times <= 0) faults.splice(at, 1);
    return fault;
  };
  // What Dev Log itself does with a call, faults of its own included.
  function execute(op, args){
    calls.push({op, args: plain(args)});
    const dead = takeFault(op, ['fail', 'throws']);
    if(dead && dead.kind === 'throws') throw new Error(DEVLOG_SIM_WORDS + ' exception');
    return dead ? bad(dead.code) : plain(model[op](plain(args)));
  }
  const optionalOffered = (opts.assistant ? DEVLOG_SIM_OPTIONAL : []).concat(opts.reads ? DEVLOG_SIM_READS : []); // the optional operations this Dev Log offers
  const offered = DEVLOG_SIM_OPS.concat(optionalOffered); // what this Dev Log offers
  const api = Object.freeze(Object.fromEntries(offered.map(op => [op, args => execute(op, args === undefined ? {} : args)])));

  // ---- the link ----
  const DISCONNECTED = 'Dev Log is not connected: ask the person to press "Connect and test" in Settings.';
  const failed = (code, message, extra) => ({ok: false, error: Object.assign({code, message}, extra)});
  const readAnswer = raw => (raw.ok ? {ok: true, data: raw.data} : failed('BITACORA_ERROR', String(raw.error.message || '').slice(0, 300), {bitacora: String(raw.error.code || 'exception').slice(0, 60)}));
  const notify = type => listeners.forEach(listener => { try{ listener({type}); }catch(_e){ /* a listener must not break the link */ } });
  const setLink = (next, why) => { linkState = next; problem = why || ''; notify('status'); };
  const refresh = () => { const before = seen; seen = storage; seenAi = opts.assistant && aiSet; seenBusy = opts.assistant && aiWorking; if(seen !== before) notify(seen === 'memory' ? 'storage' : 'status'); };
  const status = () => {
    const on = linkState === 'connected';
    return {state: linkState, problem, detail: '', transport: on ? opts.transport : '', url: opts.url, version: on ? opts.version : '', operations: on ? DEVLOG_SIM_OPS.slice() : [], optional: on ? optionalOffered.slice() : [], storage: on ? seen : '', unsaved: false,
      assistant: on && opts.assistant, ai: on && seenAi, aiBusy: on && seenBusy};
  };
  function perform(op, args){
    if(linkState !== 'connected') return failed('BITACORA_DISCONNECTED', DISCONNECTED);
    // as the link does: an optional operation the Dev Log lacks is not asked
    if(DEVLOG_SIM_OPTIONAL.concat(DEVLOG_SIM_READS).includes(op) && !optionalOffered.includes(op)) return failed('BITACORA_ERROR', op === 'askAI' ? 'That Dev Log page does not offer its assistant.' : 'That Dev Log page does not offer ' + op + '.', {bitacora: 'BRIDGE_OP_NOT_ALLOWED'});
    const slow = takeFault(op, ['timeout']);
    let raw = null;
    if(!slow || slow.applied){
      try{ raw = execute(op, args); }catch(_e){ raw = bad('exception'); }
    }
    // an assistant that outlasts its time is not silence: it may still be answering
    return slow ? failed('BITACORA_TIMEOUT', 'Dev Log did not answer in time: the result is unknown.', op === 'askAI' ? {bitacora: 'ask-pending'} : undefined) : readAnswer(raw);
  }
  // Calls run one after the other; after a write the state is read again before the answer is given, as BitacoraLink does.
  function call(op, args){
    if(typeof op !== 'string' || !(DEVLOG_SIM_OPS.includes(op) || DEVLOG_SIM_OPTIONAL.includes(op) || DEVLOG_SIM_READS.includes(op))) return Promise.resolve(failed('BITACORA_ERROR', 'Operation not allowed: ' + String(op).slice(0, 40) + '.', {bitacora: 'op-not-allowed'}));
    const payload = plain(args === undefined ? {} : args);
    if(!payload || typeof payload !== 'object' || Array.isArray(payload)) return Promise.resolve(failed('BITACORA_ERROR', 'The arguments must be a plain object.', {bitacora: 'invalid-argument'}));
    const job = chain.then(() => {
      const result = perform(op, payload);
      if(op === 'state' && result.ok) refresh(); // a state read by a caller brings storage, ai and aiBusy up to date
      if(result.ok && (DEVLOG_SIM_WRITES.includes(op) || op === 'askAI')){ execute('state', {}); refresh(); } // the assistant counts as a write: its reply can change the tasks
      return result;
    });
    chain = job.then(() => {}, () => {});
    return job;
  }
  const link = Object.freeze({
    connect: async () => { seen = storage; seenAi = opts.assistant && aiSet; seenBusy = opts.assistant && aiWorking; setLink('connected'); if(seen === 'memory') notify('storage'); return {ok: true, data: status()}; },
    disconnect: () => setLink('idle'),
    call,
    status,
    offers: op => linkState === 'connected' && optionalOffered.includes(op), // as BitacoraLink.offers: an optional operation of this Dev Log, while linked
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    focus: () => { if(linkState !== 'connected') return false; focuses++; return true; } // asks the Dev Log tab to come forward, as BitacoraLink.focus does
  });

  const addFault = (kind, op, more) => { faults.push(Object.assign({kind, op, times: 1}, more)); };
  const find = (p, match) => p.pending.find(t => t.id === match || t.text === match) || null;
  return {
    api, link, calls,
    focusCount: () => focuses,
    ops: () => calls.map(c => c.op).filter(op => op !== 'state'),
    callsOf: op => calls.filter(c => c.op === op).map(c => c.args),
    clearCalls: () => { calls.length = 0; },
    fail: (op, code, more) => addFault('fail', op, Object.assign({code}, more)),
    throws: (op, more) => addFault('throws', op, more),
    timeout: (op, more) => addFault('timeout', op, Object.assign({applied: false}, more)),
    clearFaults: () => { faults.length = 0; },
    drop: why => setLink('failed', why || 'closed'),
    setStorage: value => { storage = value === 'memory' ? 'memory' : 'local'; },
    // the assistant of Dev Log: ai (a model is set), busy (it is answering something else), reply (a text, a function (asked, project) → text, or null)
    setAssistant: more => { if('ai' in more) aiSet = !!more.ai; if('busy' in more) aiWorking = !!more.busy; if('reply' in more) aiReply = more.reply; },
    selectedId: () => selected, // the project open in the Dev Log tab
    // a project made by the person: {name, description, brief, notes:[{version, text, reverts}], pending:[{text, done}], select}; returns its id
    seed: spec => {
      const s = spec || {};
      const p = newProject(s.name || 'LinuxMint Scripter · General', s.description);
      p.versions[0].text = s.brief || '';
      (s.notes || []).forEach(n => addNote(p, n.version, n.text, n.reverts));
      (s.pending || []).forEach(t => p.pending.push({id: 't' + (++seq), text: t.text, done: !!t.done, source: t.source || 'manual'}));
      sorted(p);
      if(s.select) selected = p.id;
      return p.id;
    },
    removePending: (projectId, match) => { const p = byId(projectId), t = p && find(p, match); if(t) p.pending.splice(p.pending.indexOf(t), 1); return !!t; },
    closePending: (projectId, match) => { const p = byId(projectId), t = p && find(p, match); if(t){ t.done = true; sorted(p); } return !!t; },
    removeProject: projectId => { const at = projects.findIndex(p => p.id === projectId); if(at >= 0) projects.splice(at, 1); return at >= 0; },
    project: projectId => { const p = byId(projectId); return p ? plain(Object.assign({}, p, {pending: p.pending.map((t, i) => Object.assign({n: i + 1}, t))})) : null; },
    projectNamed: name => { const p = projects.find(x => x.name === name); return p ? p.id : ''; }
  };
}

module.exports = {
  ROOT,
  HTML,
  HTML_FULL,
  vm,
  extractFunctionBlock,
  extractClassBlock,
  extractConstBlock,
  extractScriptBlocks,
  createRuntime,
  makeContext,
  runFunctions,
  ensureLanguagePrelude,
  ensureDevlog,
  ensureChatActions,
  ensureMemory,
  createDevLogSim,
  DEVLOG_SIM_OPS,
  DEVLOG_SIM_OPTIONAL,
  DEVLOG_SIM_READS,
  DEVLOG_SIM_WRITES,
  DEVLOG_SIM_WORDS,
  ensureChatActionLoop,
  ensureContextSizes,
  ensureSettingRules,
  ensurePlanSteps,
  runClass,
  getTestFunctionCoverage,
  resetTestFunctionCoverage
};
