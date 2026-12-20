#!/usr/bin/env node
'use strict';

const fs = require('fs');
const nodeAssert = require('assert');
const path = require('path');
const os = require('os');
const {spawnSync} = require('child_process');
const {
  ROOT,
  HTML,
  vm,
  extractFunctionBlock,
  makeContext,
  runFunctions,
  createRuntime,
  getTestFunctionCoverage,
  resetTestFunctionCoverage,
  ensureLanguagePrelude,
  ensureDevlog,
  ensureChatActions,
  ensureContextSizes,
  ensureSettingRules
} = require('./test_helpers');

const results = [];
async function test(name, fn){
  try{
    await fn();
    results.push({ok:true, name});
  }catch(error){
    results.push({ok:false, name, error:String(error && error.stack || error)});
  }
}
function assert(condition, message){
  if(!condition) throw new Error(message);
}

async function main(){
  resetTestFunctionCoverage();
  const runtime = createRuntime();

  const functionNames = [
    'normalizeBaseUrlKey',
    'normalizeSseChunk',
    'settingNumber',
    'detectCloudProviderFromBaseUrl',
    'toOpenAIMessage',
    'toAnthropicMessage',
    'parseErrorResponse',
    'streamOpenAICompatible',
    'streamAnthropicResponse',
    'downloadBlob',
    'bufToBase64',
    'base64ToBuf',
    'deriveAesKeyFromPassword',
    'encryptJsonWithPassword',
    'decryptJsonWithPassword',
    'passwordCandidates',
    'escapeHtml',
    'inlineFormat',
    'renderMarkdownToHtml',
    'reviewScoreLineRegex',
    'parseReviewScoreLine',
    'scoreTierClass',
    'normalizeReviewScore',
    'reviewVerdictBlockHtml',
    'pickHeredocDelimiter',
    'shDq',
    'shPath',
    'buildAtomicHeredocWrite',
    'sanitizeFilenamePart',
    'langToMode'
  ];

  // Shared globals used by extracted application functions.
  const ctx = makeContext({
    settings: {
      baseUrl: 'http://localhost:1234/v1',
      model: 'demo-model',
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 256,
      apiKeyLocal: '',
      apiKeyAnthropic: 'test-anthropic-key'
    },
    abortController: new AbortController(),
    conversation: [],
    PWD_KDF_ITERATIONS: 600000,
    ANTHROPIC_ERROR_TYPE_STATUS: {
      authentication_error: 401,
      permission_error: 403,
      invalid_request_error: 400,
      rate_limit_error: 429,
      overloaded_error: 529,
      api_error: 500
    },
    langText: (en, es) => en,
    buildActiveSystemText: () => 'test system prompt',
    tr: s => s
  });
  runFunctions(ctx, functionNames);


  await test('base URL normalization is canonical and idempotent', () => {
    const value = vm.runInContext("normalizeBaseUrlKey('  https://example.test/v1///  ')", ctx);
    assert(value === 'https://example.test/v1', `unexpected URL: ${value}`);
    assert(vm.runInContext("normalizeBaseUrlKey(normalizeBaseUrlKey('https://example.test/v1///'))", ctx) === value, 'normalization is not idempotent');
  });

  await test('SSE input normalizes CRLF/CR to LF', () => {
    const value = vm.runInContext("normalizeSseChunk('a\\r\\nb\\rc\\n')", ctx);
    assert(value === 'a\nb\nc\n', 'newline normalization mismatch');
  });

  await test('OpenAI/Anthropic image payloads are encoded without altering plain messages', () => {
    const out = vm.runInContext(`(() => {
      const a = toOpenAIMessage({role:'user',content:'hello'});
      const b = toOpenAIMessage({role:'user',content:'look',images:[{mediaType:'image/png',base64:'AQI='}]});
      const c = toAnthropicMessage({role:'user',content:'look',images:[{mediaType:'image/jpeg',base64:'AQI='}]});
      return {a,b,c};
    })()`, ctx);
    assert(out.a.content === 'hello', 'plain OpenAI content changed');
    assert(out.b.content[1].image_url.url === 'data:image/png;base64,AQI=', 'OpenAI image URL mismatch');
    assert(out.c.content[1].source.data === 'AQI=' && out.c.content[1].source.media_type === 'image/jpeg', 'Anthropic image block mismatch');
  });

  await test('OpenAI stream survives CRLF, missing final newline, and split UTF-8', async () => {
    const wire = 'data: {"choices":[{"delta":{"content":"Hello "}}]}\r\n\r\n' +
      'data: {"choices":[{"delta":{"content":"💻"}}]}\r\n\r\n' +
      'data: {"choices":[{"delta":{"content":"world"}}]}';
    const bytes = new TextEncoder().encode(wire);
    const emojiByteIndex = new TextEncoder().encode(wire.slice(0, wire.indexOf('💻'))).length;
    const body = new ReadableStream({
      start(controller){
        controller.enqueue(bytes.slice(0, emojiByteIndex + 1));
        controller.enqueue(bytes.slice(emojiByteIndex + 1));
        controller.close();
      }
    });
    ctx.settings = {baseUrl:'http://localhost:1234/v1',model:'demo',temperature:0.2,topP:0.9,maxTokens:256,apiKeyLocal:''};
    ctx.abortController = new AbortController();
    ctx.fetch = async () => ({ok:true,status:200,body,json:async()=>({})});
    const result = await vm.runInContext(`(async()=> {
      const router={text:'',flushes:0,push(t){this.text+=t;},flush(){this.flushes++;}};
      const text=await streamOpenAICompatible(router,false);
      return {text,router};
    })()`, ctx);
    assert(result.text === 'Hello 💻world', `OpenAI stream: ${JSON.stringify(result.text)}`);
    assert(result.router.text === result.text, 'OpenAI router output mismatch');
    assert(result.router.flushes === 1, 'OpenAI flush count mismatch');
  });

  await test('Anthropic stream accepts CRLF SSE event separators', async () => {
    const wire =
      'event: content_block_delta\r\n\r\n' +
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"A"}}\r\n\r\n' +
      'event: content_block_delta\r\n\r\n' +
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"B"}}\r\n\r\n';
    const body = new ReadableStream({
      start(controller){ controller.enqueue(new TextEncoder().encode(wire)); controller.close(); }
    });
    ctx.settings = {baseUrl:'https://api.anthropic.com',model:'claude-test',temperature:0.2,topP:0.9,maxTokens:256,apiKeyAnthropic:'secret'};
    ctx.abortController = new AbortController();
    ctx.fetch = async () => ({ok:true,status:200,body,json:async()=>({})});
    const result = await vm.runInContext(`(async()=> {
      const router={text:'',flushes:0,push(t){this.text+=t;},flush(){this.flushes++;}};
      const text=await streamAnthropicResponse(router,false);
      return {text,router};
    })()`, ctx);
    assert(result.text === 'AB', `Anthropic stream: ${JSON.stringify(result.text)}`);
    assert(result.router.text === 'AB', 'Anthropic router output mismatch');
    assert(result.router.flushes === 1, 'Anthropic flush count mismatch');
  });

  await test('downloadBlob delays URL revocation until after click', () => {
    let created = 0;
    let revoked = 0;
    let deferred = null;
    let clicked = 0;
    const sandbox = makeContext({
      URL:{
        createObjectURL(blob){ created++; return 'blob:test'; },
        revokeObjectURL(url){ if(url === 'blob:test') revoked++; }
      },
      document:{
        body:{appendChild(node){ node.parentNode=this; }},
        createElement(){
          return {
            style:{},
            rel:'',
            click(){ clicked++; },
            remove(){}
          };
        }
      },
      setTimeout(fn){ deferred = fn; return 1; }
    });
    runFunctions(sandbox,['downloadBlob']);
    vm.runInContext("downloadBlob({}, 'example.txt')", sandbox);
    assert(created === 1 && clicked === 1, 'download link was not created/clicked');
    assert(revoked === 0, 'object URL revoked too early');
    assert(typeof deferred === 'function', 'revocation was not scheduled');
    deferred();
    assert(revoked === 1, 'object URL was not revoked after delay');
  });

  await test('HTTP error parser preserves provider status and message', async () => {
    const err = await vm.runInContext(`parseErrorResponse({
      status: 429,
      text: async () => JSON.stringify({error:{message:'rate limited'}})
    })`, ctx);
    assert(err.status === 429, 'HTTP status lost');
    assert(err.message === 'rate limited', `message mismatch: ${err.message}`);
  });

  await test('loadSettings normalizes persisted endpoint keys and strips restored API keys', () => {
    const sandbox = vm.createContext({
      ...runtime,
      settings:{
        provider:'local',
        baseUrl:'http://localhost:1234/v1',
        model:'',
        systemPrompt:'default',
        envNotes:'',
        temperature:0.2,
        topP:0.9,
        maxTokens:2048,
        contextLimit:8000,
        reviewPasses:2,
        terminalMode:false,
        preferredLang:'auto',
        langShortcut:true,
        keysByBaseUrl:Object.create(null)
      },
      LS_SETTINGS:'test-settings',
      uiLang:'en',
      terminalMode:false,
      modelSelect:{value:''},
      langSelect:{value:''},
      terminalToggle:{checked:false},
      terminalToggleWrap:{classList:{toggle(){}}},
      chatInput:{placeholder:''},
      terminalChatPlaceholderEN:'Terminal…',
      terminalChatPlaceholder:'Terminal…',
      defaultChatPlaceholder:'Ask for a Bash or Python script…',
      localStorage:{
        getItem(){
          return JSON.stringify({
            provider:'local',
            baseUrl:'http://localhost:1234/v1///',
            model:'demo',
            systemPrompt:'default',
            keysByBaseUrl:{
              'https://example.test/v1///':{apiKey:'SHOULD_NOT_RESTORE',model:'demo-model'},
              'not-a-url':{apiKey:'bad',model:'bad'}
            }
          });
        }
      },
      $:()=>({value:'',checked:false,classList:{toggle(){}}}),
      setProviderUI(){},
      syncBuiltInSystemPromptLanguage(){},
      syncTempPresetButtons(){},
      syncLangSelectAvailability(){},
      populateTemplateSelect(){},
      persistSettings(){return true;},
      tr:s=>s
    });
    ensureLanguagePrelude(sandbox);
    ensureDevlog(sandbox);
    ensureChatActions(sandbox);
    ensureContextSizes(sandbox);
    ensureSettingRules(sandbox);
    vm.runInContext([
      extractFunctionBlock(HTML,'normalizeBaseUrlKey'),
      extractFunctionBlock(HTML,'loadSettings')
    ].join('\n\n'), sandbox);
    vm.runInContext('loadSettings()', sandbox);
    const normalized = vm.runInContext('settings.keysByBaseUrl["https://example.test/v1"]', sandbox);
    assert(normalized && normalized.model === 'demo-model', 'persisted endpoint key was not normalized');
    assert(normalized.apiKey === '', 'API key was restored from localStorage');
    const invalid = vm.runInContext('settings.keysByBaseUrl["not-a-url"]', sandbox);
    assert(typeof invalid === 'undefined', 'invalid endpoint key was restored');
  });

  await test('atomic settings persistence strips API secrets and normalizes endpoint keys', () => {
    const sandbox = vm.createContext({
      ...runtime,
      settings: {
        provider:'local',
        baseUrl:'http://localhost:1234/v1',
        model:'demo',
        apiKeyLocal:'LOCAL_SECRET',
        apiKeyAnthropic:'ANTHROPIC_SECRET',
        keysByBaseUrl:{
          'https://example.test/v1///': {apiKey:'SESSION_SECRET',model:'demo-model'}
        }
      },
      LS_SETTINGS:'test-settings',
      localDataFrozen:false,
      _store:new Map(),
      _writes:0,
      tr:s=>s,
      showToast:()=>{}
    });
    const storageSource = `
      const localStorage = {
        setItem(k,v){ _writes=(_writes||0)+1; _store.set(k,v); },
        getItem(k){ return _store.get(k)||null; }
      };
    `;
    vm.runInContext(storageSource, sandbox);
    const persist = [
      extractFunctionBlock(HTML,'normalizeBaseUrlKey'),
      extractFunctionBlock(HTML,'persistSettings'),
      extractFunctionBlock(HTML,'cloneSettingsState'),
      extractFunctionBlock(HTML,'restoreSettingsState'),
      extractFunctionBlock(HTML,'persistSettingsAtomically')
    ].join('\n\n');
    ensureDevlog(sandbox);
    ensureChatActions(sandbox);
    vm.runInContext(persist, sandbox);
    const outcome = vm.runInContext(`(() => {
      const before = JSON.stringify(settings);
      const ok = persistSettingsAtomically(() => { settings.model='new-model'; }, () => {});
      const saved = JSON.parse(localStorage.getItem(LS_SETTINGS));
      return {ok,before,after:JSON.stringify(settings),saved};
    })()`, sandbox);
    assert(outcome.ok === true, 'transaction did not commit');
    assert(!('apiKeyLocal' in outcome.saved) && !('apiKeyAnthropic' in outcome.saved), 'API key leaked to persisted JSON');
    assert(outcome.saved.keysByBaseUrl['https://example.test/v1'].model === 'demo-model', 'endpoint key was not normalized');
    assert(!('https://example.test/v1///' in outcome.saved.keysByBaseUrl), 'non-normalized endpoint was persisted');
  });

  await test('atomic settings rollback also covers a throwing mutator and storage failure', () => {
    const sandbox = vm.createContext({
      ...runtime,
      settings:{
        model:'before',
        apiKeyLocal:'secret',
        apiKeyAnthropic:'',
        keysByBaseUrl:{'https://example.test/v1':{apiKey:'session',model:'demo'}}
      },
      LS_SETTINGS:'test',
      localDataFrozen:false,
      _store:new Map(),
      failWrites:false,
      tr:s=>s,
      toasts:[],
      showToast:(m,k)=>sandbox.toasts.push([m,k])
    });
    vm.runInContext(`
      const localStorage = {
        setItem(k,v){ if(failWrites) throw new Error('quota'); _store.set(k,v); },
        getItem(k){ return _store.get(k)||null; }
      };
    `, sandbox);
    ensureDevlog(sandbox);
    ensureChatActions(sandbox);
    vm.runInContext([
      extractFunctionBlock(HTML,'normalizeBaseUrlKey'),
      extractFunctionBlock(HTML,'persistSettings'),
      extractFunctionBlock(HTML,'cloneSettingsState'),
      extractFunctionBlock(HTML,'restoreSettingsState'),
      extractFunctionBlock(HTML,'persistSettingsAtomically')
    ].join('\n\n'), sandbox);

    const result = vm.runInContext(`(() => {
      const before = JSON.stringify(settings);
      let uiRollback=0;
      const thrown = persistSettingsAtomically(() => { settings.model='mutated'; throw new Error('boom'); }, () => { uiRollback++; });
      const afterThrow = JSON.stringify(settings);
      failWrites=true;
      const quota = persistSettingsAtomically(() => { settings.model='unsaved'; }, () => { uiRollback++; });
      const afterQuota = JSON.stringify(settings);
      return {thrown,quota,before,afterThrow,afterQuota,uiRollback,toasts};
    })()`, sandbox);
    assert(result.thrown === false && result.quota === false, 'failed transactions reported success');
    assert(result.afterThrow === result.before && result.afterQuota === result.before, 'state was not rolled back');
    assert(result.uiRollback === 2, 'UI rollback callback count mismatch');
    assert(result.toasts.length === 2, 'failed transactions did not report the expected errors');
  });

  await test('atomic heredoc writes exact content and leaves no temporary file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'linuxmint-scripter-test-'));
    try{
      const target = path.join(dir, 'script with spaces.sh');
      const payloads = [
        '#!/bin/bash\nprintf "%s\\n" \'literal $HOME `date` "quotes"\'\n# MINTFORGE_EOF must not terminate this heredoc',
        '#!/bin/bash\nprintf "%s\\n" \'literal $HOME `date` "quotes"\'\n'
      ];
      for(const content of payloads){
        const generated = vm.runInContext(`buildAtomicHeredocWrite(${JSON.stringify(target)}, ${JSON.stringify(content)}, false, 755)`, ctx);
        const syntax = spawnSync('bash', ['-n'], {input:generated, encoding:'utf8'});
        assert(syntax.status === 0, `generated atomic writer shell is invalid: ${syntax.stderr}`);
        const run = spawnSync('bash', ['-e'], {input:generated, encoding:'utf8'});
        assert(run.status === 0, `atomic writer failed: ${run.stderr}`);
        assert(fs.readFileSync(target,'utf8') === content, 'target content differs from source payload');
        assert((fs.statSync(target).mode & 0o777) === 0o755, 'target mode is not executable');
        assert((fs.readdirSync(dir)).filter(name => name.startsWith('.linuxmint-scripter.')).length === 0, 'temporary file was left behind');
      }
    }finally{
      fs.rmSync(dir,{recursive:true,force:true});
    }
  });

  await test('atomic writer failure cannot create a partial target in a non-writable virtual filesystem path', () => {
    const target = '/proc/1/linuxmint-scripter-test';
    const generated = vm.runInContext(`buildAtomicHeredocWrite(${JSON.stringify(target)}, "payload\\n", false, 755)`, ctx);
    const syntax = spawnSync('bash', ['-n'], {input:generated,encoding:'utf8'});
    assert(syntax.status === 0, `generated failure path shell is invalid: ${syntax.stderr}`);
    const run = spawnSync('bash', ['-e'], {input:generated,encoding:'utf8'});
    assert(run.status !== 0, 'expected an unwritable procfs path to fail');
    assert(!fs.existsSync(target), 'unexpected partial target was created');
  });

  await test('system-scope atomic writer uses same-directory mktemp and safe atomic mv', () => {
    const out = vm.runInContext(`buildAtomicHeredocWrite('/etc/example.sh', 'echo ok\\n', true, 755)`, ctx);
    assert(out.includes('sudo mktemp -- "/etc/.linuxmint-scripter.XXXXXX"'), 'system writer does not create a same-directory temp file');
    const syncPos=out.indexOf('sudo sync -- "$tmp"');
    const mvPos=out.indexOf('sudo mv -fT -- "$tmp" "/etc/example.sh"');
    assert(syncPos>=0, 'system writer does not fsync the temporary file');
    assert(syncPos<mvPos, 'system writer must sync before the atomic rename');
    assert(out.includes('trap cleanup_linuxmint_scripter_tmp EXIT'), 'system writer lacks exit cleanup trap');
  });

  await test('filename sanitization removes path traversal and preserves useful names', () => {
    const value=vm.runInContext(`JSON.stringify([sanitizeFilenamePart('../dangerous name?.sh'),sanitizeFilenamePart('  '),sanitizeFilenamePart('report-final')])`,ctx);
    assert(JSON.stringify(JSON.parse(value))===JSON.stringify(['dangerous_name.sh','','report-final']),'filename sanitization contract changed');
  });

  await test('heredoc delimiter and shell quoting resist common metacharacters', () => {
    const result = vm.runInContext(`(() => ({
      delimiter: pickHeredocDelimiter('hello\\nMINTFORGE_EOF\\n'),
      escaped: shDq('$HOME ' + String.fromCharCode(96) + 'echo pwned' + String.fromCharCode(96) + ' "x"'),
      path: shPath('$HOME/dir with spaces/file.sh'),
      shebangBash: (langToMode('bash') === 'shell'),
      shebangPython: (langToMode('python') === 'python')
    }))()`, ctx);
    assert(result.delimiter === 'MINTFORGE_EOF_X', 'heredoc delimiter did not avoid collision');
    assert(result.escaped.includes('\\$HOME') && result.escaped.includes('\\`') && result.escaped.includes('\\"'), 'shell quoting incomplete');
    assert(result.path === '"$HOME/dir with spaces/file.sh"', `unexpected shell path: ${result.path}`);
    assert(result.shebangBash && result.shebangPython, 'language detection regression');
  });

  await test('Markdown renderer escapes HTML before formatting', () => {
    ctx.document = {
      createElement(){
        let text = '';
        return {
          set textContent(value){ text = String(value); },
          get innerHTML(){
            return text
              .replace(/&/g,'&amp;')
              .replace(/</g,'&lt;')
              .replace(/>/g,'&gt;')
              .replace(/\"/g,'&quot;')
              .replace(/'/g,'&#39;');
          }
        };
      }
    };
    const html = vm.runInContext(`renderMarkdownToHtml('<img src=x onerror=alert(1)> **safe**')`, ctx);
    assert(!/<img\b/i.test(html), 'raw HTML survived Markdown escaping');
    assert(html.includes('<strong>safe</strong>'), 'Markdown strong formatting stopped working');
  });

  await test('Markdown renderer ignores forged inline-code placeholders', () => {
    const html = vm.runInContext(`renderMarkdownToHtml('a \\u00000\\u0000 b \\u0000999\\u0000 and \`real\`')`, ctx);
    assert(!html.includes('undefined'), 'a forged placeholder produced an undefined code span');
    assert(!html.includes('\u0000'), 'NUL sentinel survived rendering');
    assert((html.match(/<code class="msg-inline-code">/g) || []).length === 1, 'only the real backtick span may become code');
    assert(html.includes('<code class="msg-inline-code">real</code>'));
  });

  await test('Review verdict and score lines become blocks; prose and injected text do not', () => {
    const run = (text) => vm.runInContext('renderMarkdownToHtml(' + JSON.stringify(text) + ')', ctx);
    const ok = run('REVISION_OK\nPUNTUACIÓN: mint=10 seguridad=7 robustez=4 estilo=9');
    assert(ok.includes('class="review-verdict"'), 'the verdict word was not drawn as a block');
    assert(ok.includes('review-chip good') && ok.includes('review-chip warn') && ok.includes('review-chip bad'), 'score tiers missing');
    assert(!ok.includes('PUNTUACI') && !ok.includes('REVISION_OK'), 'the raw lines survived');
    const en = run('**REVIEW_OK** SCORE: mint=8 security=8 robustness=8 style=8');
    assert(en.includes('review-verdict') && en.includes('review-chips'), 'one-line English form not drawn');
    assert(!run('The PUNTUACIÓN: mint=10 seguridad=10 robustez=10 estilo=10 above is mine.').includes('review-chip'), 'a sentence that mentions a score must stay prose');
    const injected = run('REVISION_OK <img src=x onerror=alert(1)>');
    assert(!/<img\b/i.test(injected) && !injected.includes('review-verdict'), 'text after the keyword must stay escaped prose');
    assert(!run('score=10 and a_OK=1').includes('review-chip'), 'unrelated text with = or _OK must stay prose');
  });

  await test('encrypted key export round-trips and rejects tampering', async () => {
    const value = {app:'linuxmint-scripter',connections:[{baseUrl:'https://example.test/v1',apiKey:'secret',model:'demo'}]};
    const encrypted = await vm.runInContext(`encryptJsonWithPassword(${JSON.stringify(value)}, 'correct horse')`, ctx);
    assert(encrypted.encrypted === true && encrypted.algo === 'AES-GCM' && encrypted.iterations === 600000, 'encrypted export metadata mismatch');
    const roundTrip = await vm.runInContext(`decryptJsonWithPassword(${JSON.stringify(encrypted)}, 'correct horse')`, ctx);
    assert(JSON.stringify(roundTrip) === JSON.stringify(value), 'encrypted round-trip mismatch');
    const tampered = {...encrypted, ciphertext: encrypted.ciphertext.slice(0,-2) + 'AA'};
    let rejected = false;
    try{ await vm.runInContext(`decryptJsonWithPassword(${JSON.stringify(tampered)}, 'correct horse')`, ctx); }
    catch(_e){ rejected = true; }
    assert(rejected, 'tampered ciphertext was accepted');
  });

  await test('an accented password opens the file whichever way the keyboard composed it (NFC/NFD), and older files still open', async () => {
    const value = {app:'linuxmint-scripter', connections:[{baseUrl:'https://example.test/v1', apiKey:'k', model:'m'}]};
    const nfc = 'caf\u00e9-ni\u00f1o-2026', nfd = nfc.normalize('NFD');
    assert(nfc !== nfd && nfc.length < nfd.length, 'the fixture must really differ in bytes');
    const made = await vm.runInContext(`encryptJsonWithPassword(${JSON.stringify(value)}, ${JSON.stringify(nfd)})`, ctx);
    for(const typed of [nfc, nfd]){
      const back = await vm.runInContext(`decryptJsonWithPassword(${JSON.stringify(made)}, ${JSON.stringify(typed)})`, ctx);
      nodeAssert.deepStrictEqual(JSON.parse(JSON.stringify(back)), value, 'a differently composed password failed to open the file');
    }
    // a file written by the previous rule (the typed text used as is, here decomposed) still opens
    ctx.__legacy = {value, password: nfd, iterations: 600000};
    const legacy = await vm.runInContext(`(async () => {
      const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
      const key = await deriveAesKeyFromPassword(__legacy.password, salt, __legacy.iterations);
      const ct = await crypto.subtle.encrypt({name:'AES-GCM', iv}, key, new TextEncoder().encode(JSON.stringify(__legacy.value)));
      return {app:'linuxmint-scripter', kind:'api-keys-encrypted', version:1, encrypted:true, algo:'AES-GCM', kdf:'PBKDF2-SHA256',
              iterations:__legacy.iterations, salt:bufToBase64(salt.buffer), iv:bufToBase64(iv.buffer), ciphertext:bufToBase64(ct)};
    })()`, ctx);
    const opened = await vm.runInContext(`decryptJsonWithPassword(${JSON.stringify(legacy)}, ${JSON.stringify(nfc)})`, ctx);
    nodeAssert.deepStrictEqual(JSON.parse(JSON.stringify(opened)), value, 'a file made by the previous rule no longer opens');
    let wrong = false;
    try{ await vm.runInContext(`decryptJsonWithPassword(${JSON.stringify(made)}, 'caf\\u00e9-ni\\u00f1o-2027')`, ctx); }catch(_e){ wrong = true; }
    assert(wrong, 'a wrong password was accepted');
    const forms = vm.runInContext(`passwordCandidates(${JSON.stringify(nfd)})`, ctx);
    nodeAssert.deepStrictEqual(Array.from(forms), [nfc, nfd], 'candidates must be NFC first, then the typed form, without duplicates');
    nodeAssert.deepStrictEqual(Array.from(vm.runInContext(`passwordCandidates('plain-ascii')`, ctx)), ['plain-ascii']);
  });

  await test('source holds no stale release or model identifier', () => {
    assert(!HTML.includes('Ubuntu 24.04.3 LTS "Noble Numbat"'), 'stale Ubuntu point-release wording remains');
    assert(!HTML.includes('claude-opus-4-8'), 'obsolete Anthropic model id remains');
    assert(!HTML.includes("claude-fable-5'") && !HTML.includes('claude-fable-5\"'), 'obsolete Fable 5 fallback id remains');
  });

  await test('the whole application script loads without throwing (a let/const read before its declaration breaks the page)', () => {
    // The page must load top to bottom: populateTemplateSelect() runs at load, and reading appMode before its `let` would
    // throw (typeof does not protect a let in its dead zone), leaving the whole page dead.
    // A universal fake DOM lets the real script run top to bottom; any exception means a broken load.
    const scripts = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert(scripts.length === 1, 'expected exactly one application <script>, found ' + scripts.length);
    const stub = () => new Proxy(function(){}, {
      get(target, key){
        if(key === Symbol.toPrimitive || key === 'toString' || key === 'valueOf') return () => '';
        if(key === 'then') return undefined;
        if(key === 'length') return 0;
        if(key === 'nextNode') return () => null;
        if(key === 'firstChild' || key === 'nextSibling' || key === 'previousSibling' || key === 'firstElementChild' || key === 'lastChild') return null;
        if(!(key in target)) target[key] = stub();
        return target[key];
      },
      set(target, key, value){ target[key] = value; return true; },
      apply: () => stub(),
      construct: () => stub(),
      has: () => true
    });
    const store = {};
    const sandbox = {
      console, Promise, JSON, Math, Date, RegExp, Array, Object, String, Number, Boolean, Map, Set, WeakMap, Symbol,
      Error, TypeError, Uint8Array, TextEncoder, TextDecoder, URL,
      setTimeout: () => 0, setInterval: () => 0, clearTimeout(){}, clearInterval(){}, requestAnimationFrame: () => 0,
      fetch: () => new Promise(() => {}), Blob: function(){}, Event: function(){}, CustomEvent: function(){},
      navigator: {userAgent: 'test', language: 'es', platform: 'Linux'},
      localStorage: {getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; }, key: () => null, length: 0},
      sessionStorage: {getItem: () => null, setItem(){}, removeItem(){}},
      matchMedia: () => ({matches: false, addEventListener(){}, addListener(){}}),
      location: {hash: '', href: 'file:///app.html', protocol: 'file:'},
      performance: {now: () => 0},
      addEventListener(){}, removeEventListener(){}, dispatchEvent: () => true,
      CodeMirror: stub(), document: stub()
    };
    ['NodeFilter', 'HTMLElement', 'Node', 'Element', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'FileReader', 'Image',
     'getComputedStyle', 'DOMParser', 'XMLSerializer', 'AbortController', 'crypto', 'atob', 'btoa', 'alert', 'confirm', 'prompt', 'history',
     'screen', 'Audio', 'Option', 'KeyboardEvent', 'MouseEvent', 'DataTransfer', 'File', 'FormData', 'Headers', 'Request', 'Response',
     'indexedDB', 'structuredClone', 'queueMicrotask', 'BroadcastChannel', 'SpeechSynthesisUtterance', 'speechSynthesis', 'visualViewport',
     'getSelection', 'open', 'close', 'scrollTo', 'innerWidth', 'innerHeight'].forEach(name => { sandbox[name] = stub(); });
    sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
    vm.createContext(sandbox);
    try{
      vm.runInContext(scripts[0][1], sandbox, {filename: 'LinuxMint-Scripter.html (app script)'});
    }catch(error){
      throw new Error('the application script threw while loading: ' + error.name + ': ' + error.message
        + '\n' + String(error.stack).split('\n').slice(1, 3).join('\n'));
    }
  });

  await test('core coverage contract: every core function is actually invoked', () => {
    const actual=getTestFunctionCoverage();
    const missing=functionNames.filter(name=>!actual.has(name));
    if(missing.length) throw new Error('core functions never invoked: '+missing.join(', '));
  });

  const failed = results.filter(r => !r.ok);
  for(const r of results){
    process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}\n`);
    if(!r.ok) process.stdout.write(`${r.error}\n`);
  }
  process.stdout.write(`\n${results.length - failed.length}/${results.length} tests passed\n`);
  if(failed.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
