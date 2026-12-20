#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const {
  vm,
  extractConstBlock,
  makeContext,
  runFunctions,
  resetTestFunctionCoverage
} = require('./test_helpers');
const {HTML} = require('./test_helpers');

const results = [];
function ok(condition, message){ assert.equal(Boolean(condition), true, message); }
async function test(name, fn){
  try{ await fn(); results.push({ok:true,name}); }
  catch(error){ results.push({ok:false,name,error:String(error && error.stack || error)}); }
}
function base(ctx){
  ctx.tr = s => s;
  ctx.langText = (en, es) => en;
  ctx.uiLang = 'en';
  ctx.UI_LANGS = ['en','es'];
  ctx.UI_LANG_KEY = 'uiLang';
  ctx.LS_SETTINGS = 'settings';
  ctx.LS_HISTORY = 'history';
  ctx.APP_MODE_KEY = 'appMode'; ctx.LINUX_DISTRO_KEY = 'distro'; ctx.MINT_VERSION_KEY = 'mintVersion'; ctx.EFFORT_KEY = 'effort'; ctx.SPLIT_KEY = 'split';
  ctx.normalizeBaseUrlKey = s => String(s || '').trim().replace(/\/+$/,'');
  ctx.settings = {
    provider:'local', baseUrl:'http://localhost:1234/v1', model:'demo',
    systemPrompt:'SYS', envNotes:'', temperature:0.2, topP:0.9,
    maxTokens:2048, contextLimit:8000, reviewPasses:2, terminalMode:false,
    preferredLang:'auto', langShortcut:true, apiKeyLocal:'local-key',
    apiKeyAnthropic:'anth-key', keysByBaseUrl:Object.create(null)
  };
  return ctx;
}

async function main(){
  resetTestFunctionCoverage();

  await test('UI language survives missing, malformed and throwing localStorage', () => {
    const ctx = base(makeContext({navigator:{languages:['es-ES'],language:'es-ES'},localStorage:{getItem(){return null},setItem(){}}}));
    runFunctions(ctx,['detectUiLanguage','loadUiLanguage','saveUiLanguage']);
    vm.runInContext('loadUiLanguage()',ctx);
    assert.equal(ctx.uiLang,'es');
    ctx.localStorage.getItem=()=>'{broken';
    vm.runInContext('loadUiLanguage()',ctx);
    assert.equal(ctx.uiLang,'es');
    ctx.localStorage.getItem=()=>{throw new Error('blocked')};
    vm.runInContext('loadUiLanguage()',ctx);
    assert.equal(ctx.uiLang,'es');
    ctx.localStorage.setItem=()=>{throw new Error('quota')};
    assert.equal(vm.runInContext('saveUiLanguage()',ctx),false);
  });

  await test('history loader rejects corrupt storage, normalizes duplicates and caps versions', () => {
    const stored = JSON.stringify([
      {id:'same',code:'a',lang:'bash',prompt:'p',versions:Array.from({length:30},(_,i)=>({code:String(i),lang:'bash',ts:i,label:'v'}))},
      {id:'same',code:'b',lang:'python',prompt:''},
      {code:42,lang:'bash'},
      null
    ]);
    const ctx = base(makeContext({localStorage:{getItem:()=>stored},historyItems:[],MAX_CHAT_MESSAGES:60,MAX_CHAT_MESSAGE_CHARS:20000,MAX_VIEW_ENTRIES:300,MAX_VIEW_TEXT:20000,MAX_VIEW_CHARS:60000,MAX_VIEW_DIFF_CHARS:12000,MAX_PLAN_REQUEST:200}));
    runFunctions(ctx,['newHistoryId','loadHistory','sanitizeChat','viewInt','viewStr','viewScore','viewRequest','sanitizeChatView']);
    vm.runInContext('loadHistory()',ctx);
    assert.equal(ctx.historyItems.length,2);
    assert.notEqual(ctx.historyItems[0].id,ctx.historyItems[1].id);
    assert.equal(ctx.historyItems[0].versions.length,20);
    assert.equal(ctx.historyItems[1].versions.length,1);
    ctx.localStorage.getItem=()=>'{bad json';
    vm.runInContext('loadHistory()',ctx);
    assert.equal(JSON.stringify(ctx.historyItems),'[]');
  });

  await test('atomic settings rollback survives quota/full-storage failure', () => {
    const ctx = base(makeContext({localStorage:{setItem(){throw new Error('quota')},getItem(){return null}},showToast(){}}));
    runFunctions(ctx,['persistSettings','cloneSettingsState','restoreSettingsState','persistSettingsAtomically']);
    const before = JSON.parse(JSON.stringify(ctx.settings));
    const result = vm.runInContext("persistSettingsAtomically(()=>{settings.model='changed'; settings.baseUrl='https://evil.invalid/v1';}, ()=>{})",ctx);
    assert.equal(result,false);
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.settings)),before);
  });

  await test('OpenAI stream turns a reader failure into a mid-stream error with partial text', async () => {
    const ctx = base(makeContext({
      fetch:async()=>({ok:true,status:200,body:{
        getReader(){
          let reads=0;
          return {
            async read(){
              reads += 1;
              if(reads === 1) return {value:new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'),done:false};
              throw new Error('network cut');
            }
          };
        }
      }}),
      settings:{baseUrl:'http://localhost:1234/v1',model:'demo',temperature:.2,topP:.9,maxTokens:128,apiKeyLocal:''},
      abortController:new AbortController(),
      conversation:[],
      buildActiveSystemText:()=>'',
      detectCloudProviderFromBaseUrl:()=>'',
      settingNumber:(v,d)=>Number.isFinite(Number(v)) ? Number(v) : d,
      parseErrorResponse:async()=>new Error('parse error')
    }));
    runFunctions(ctx,['normalizeSseChunk','settingNumber','detectCloudProviderFromBaseUrl','toOpenAIMessage','streamOpenAICompatible']);
    const out = await vm.runInContext(`(async()=>{
      const router={text:'',flushes:0,push(t){this.text+=t;},flush(){this.flushes++;}};
      try{ await streamOpenAICompatible(router,false); return {ok:true,router}; }
      catch(e){ return {ok:false,message:e.message,midStream:e.midStream,partialText:e.partialText,router}; }
    })()`,ctx);
    assert.equal(out.ok,false);
    assert.equal(out.midStream,true);
    assert.equal(out.partialText,'partial');
    assert.equal(out.router.text,'partial');
    assert.equal(out.router.flushes,1);
  });

  await test('network failure before response is preserved as a connection error', async () => {
    const ctx = base(makeContext({
      fetch:async()=>{throw new Error('offline')},
      settings:{maxTokens:128,temperature:.2,topP:.9,systemPrompt:'SYS'},
      buildActiveSystemText:()=> 'SYS',
      settingNumber:(v,d)=>Number.isFinite(Number(v))?Number(v):d,
      detectCloudProviderFromBaseUrl:()=> 'local',
      parseErrorResponse:async()=>new Error('unexpected'),
    }));
    runFunctions(ctx,['fetchOneShotCompletion']);
    let threw=false;
    try{ await vm.runInContext("fetchOneShotCompletion({kind:'local',baseUrl:'https://offline.invalid/v1',apiKey:'k'},'m','p',null)",ctx); }
    catch(e){ threw=true; assert.match(String(e.message),/offline/); }
    assert.equal(threw,true);
  });

  await test('malformed and oversized key imports are rejected before mutating state', async () => {
    const dom = {showToast:(m,t)=>dom.notes.push([String(m),t]),notes:[],settings:undefined};
    const ctx = base(makeContext({...dom,$:()=>({value:'',checked:false}),openPasswordModal:async()=>null,persistSettings:()=>true,checkConnection(){},setProviderUI(){},modelSelect:{value:''},apiKeyInputLocal:{value:''},apiKeyInputAnthropic:{value:''},baseUrlInput:{value:''}}));
    runFunctions(ctx,['importApiKeysFile','readApiKeysImport','planApiKeysImport','commitApiKeysImport','announceApiKeysImport']);
    const before=JSON.parse(JSON.stringify(ctx.settings));
    await vm.runInContext("importApiKeysFile({size:20,name:'bad.json',text:async()=>'{not json'})",ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.settings)),before);
    await vm.runInContext("importApiKeysFile({size:1024*1024+1,name:'huge.json',text:async()=>'{ }'})",ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.settings)),before);
    assert.ok(ctx.notes.length >= 2);
  });

  await test('attachment path keeps the whole text with its Unicode, marks it as longer than the model reads, and the window of the model never ends in half a character', async () => {
    const ctx = base(makeContext({
      MAX_ATTACHMENT_SIZE:1024, MAX_ATTACHMENT_CHARS:8,
      pendingAttachment:null,lastScriptNameHint:'',
      chatInput:{value:''},renderAttachmentChip(){},loadAttachmentIntoEditor(){},autoGrow(){},
      showToast:(m,t)=>ctx.notes.push([String(m),t]),notes:[],
      detectLangFromFilename:()=> 'python', FileReader:null
    }));
    ctx.FileReader = class { readAsText(file){ this.result=file.content; if(this.onload)this.onload(); } };
    runFunctions(ctx,['handleAttachmentFile','looksBinary','attachScriptText','planFromMarkdown','workflowOfPlan','resumePlanText','scriptWindowForModel']);
    const window = text => JSON.parse(vm.runInContext('JSON.stringify(scriptWindowForModel(' + JSON.stringify(text) + '))',ctx));
    vm.runInContext("handleAttachmentFile({size:20,name:'unicode.py',content:'😀é漢字123456'})",ctx);
    assert.equal(ctx.pendingAttachment.content,'😀é漢字123456');
    assert.equal(ctx.pendingAttachment.truncated,true);
    assert.equal(window(ctx.pendingAttachment.content).text,'😀é漢字123');
    // a cut that falls between the two halves of a character drops the half
    const cut = window('abcdefg😀hij');
    assert.equal(cut.whole,false);
    assert.equal(cut.text,'abcdefg');
    assert.equal(window('12345678').whole,true);
  });

  await test('a saved chat view keeps every entry when a score card with syntax findings is in it', () => {
    const ctx = base(makeContext({MAX_VIEW_ENTRIES:300,MAX_VIEW_TEXT:20000,MAX_VIEW_CHARS:60000,MAX_VIEW_DIFF_CHARS:12000,MAX_LINT_ITEMS:100,MAX_PLAN_REQUEST:200}));
    runFunctions(ctx,['viewInt','viewStr','viewScore','viewRequest','sanitizeChatView']);
    ctx.raw = [
      {k:'user',t:'review it',n:0},
      {k:'assistant',t:'done',m:'demo'},
      {k:'plan',s:[{t:'step one',n:'note',d:1}]},
      {k:'score',r:{mint:9,seguridad:8,robustez:7,estilo:6},d:1,s:2,h:'headline',f:'foot'}
    ];
    const kinds = JSON.parse(vm.runInContext('JSON.stringify(sanitizeChatView(raw).map(e => e.k))',ctx));
    assert.deepEqual(kinds,['user','assistant','plan','score']);
    const score = JSON.parse(vm.runInContext('JSON.stringify(sanitizeChatView(raw)[3])',ctx));
    assert.equal(score.s,2);
    assert.equal(score.d,1);
    assert.equal(score.r.estilo,6);
  });

  const failed = results.filter(r=>!r.ok);
  for(const r of results) console.log(`${r.ok?'PASS':'FAIL'} robustness: ${r.name}${r.ok?'':'\n'+r.error}`);
  console.log(`Robustness: ${results.length-failed.length}/${results.length}`);
  if(failed.length) process.exitCode=1;
}

main().catch(error=>{ console.error(error.stack || error); process.exitCode=1; });
