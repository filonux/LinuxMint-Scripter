#!/usr/bin/env node
'use strict';

/* Iterative review, end to end. The real application code (streaming, router, loop, chat
   rendering, translation, scoring, diff, budget) talks over real HTTP to a fake provider
   that cuts its response into arbitrary byte chunks, fails, stalls or lies. See
   review_harness.js for what is real and what is replaced. */

const assert = require('node:assert/strict');
const {
  vm,
  getTestFunctionCoverage,
  resetTestFunctionCoverage
} = require('./test_helpers');
const {parseMarkup, textOf, elementsOf, classesOf} = require('./review_fixtures');
const {delay, openAiSse, anthropicSse, writeChunked, startServer, createApp} = require('./review_harness');

const results = [];
const covered = new Set();
function covers(...names){ names.forEach(name => covered.add(name)); }
/* E2E_FILTER="regex" runs only the matching scenarios: mutation_check.py uses it to stay fast. */
const FILTER = process.env.E2E_FILTER ? new RegExp(process.env.E2E_FILTER, 'i') : null;
async function test(name, fn){
  if(FILTER && !FILTER.test(name) && !/^runtime coverage contract/.test(name)) return;
  const started = Date.now();
  try{ await fn(); results.push({ok: true, name, ms: Date.now() - started}); }
  catch(error){ results.push({ok: false, name, ms: Date.now() - started, error: String(error && error.stack || error)}); }
}
function ok(condition, message){ assert.equal(Boolean(condition), true, message); }
async function waitFor(predicate, what, timeoutMs){
  const limit = Date.now() + (timeoutMs || 5000);
  while(!predicate()){
    if(Date.now() > limit) throw new Error('timed out waiting for ' + what);
    await delay(5);
  }
}

/* ------------------------------- fixtures ------------------------------- */

const ORIGINAL = '#!/usr/bin/env bash\n# Backup helper\ncp $1 /tmp/backup\n';
const FIXED = '#!/usr/bin/env bash\n# Backup helper\nset -euo pipefail\ncp -- "$1" /tmp/backup\n';
const REPLIES = {
  en: {
    pass1: 'Findings:\n- Unquoted variable.\n\n```bash\n' + FIXED + '```\nSCORE: mint=8 security=7 robustness=8 style=7\n',
    pass2: 'No relevant issues detected.\nSCORE: mint=9 security=9 robustness=8 style=8\n'
  },
  es: {
    pass1: 'Hallazgos:\n- Variable sin comillas; además queda «revisión» pendiente.\n\n```bash\n' + FIXED + '```\nPUNTUACIÓN: mint=8 seguridad=7 robustez=8 estilo=7\n',
    pass2: 'No se detectaron problemas relevantes.\nPUNTUACIÓN: mint=9 seguridad=9 robustez=8 estilo=8\n'
  }
};
const EXPECTED = {
  en: {headline: 'Review completed in 2 passes', group: 'Review scorecard', labels: ['Mint correctness', 'Security', 'Robustness', 'Style'], toast: 'Review completed in 2 passes — score 8.5/10'},
  es: {headline: 'Revisión completa en 2 pases', group: 'Tarjeta de puntuación de la revisión', labels: ['Corrección Mint', 'Seguridad', 'Robustez', 'Estilo'], toast: 'Revisión completa en 2 pases — puntuación 8.5/10'}
};

/* plans[i] answers the i-th request. A plan is a string (the reply text) or an object:
   {text, status, message, seed, chunk, maxChunk, delayMs, cutAt, raw, reset}. */
function providerHandler(plans, kind){
  return async (record, req, res) => {
    const entry = plans[Math.min(record.index, plans.length - 1)];
    const plan = typeof entry === 'string' ? {text: entry} : entry;
    if(record.index >= plans.length){
      res.writeHead(418, {'content-type': 'application/json'});
      res.end(JSON.stringify({error: {message: 'unexpected extra request'}}));
      return;
    }
    if(plan.status && plan.status !== 200){
      res.writeHead(plan.status, {'content-type': 'application/json'});
      res.end(JSON.stringify({error: {message: plan.message || 'failure'}}));
      return;
    }
    const bytes = plan.raw || (kind === 'anthropic' ? anthropicSse : openAiSse)(plan.text, plan.seed);
    res.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache'});
    await writeChunked(res, bytes, plan);
    if(plan.reset) res.destroy(); else res.end();
  };
}

async function scenario(options){
  const srv = await startServer(providerHandler(options.plans, options.kind));
  const app = createApp({server: srv, lang: options.lang, script: options.script === undefined ? ORIGINAL : options.script, settings: options.settings, target: options.target, effort: options.effort});
  if(options.before) options.before(app);
  try{
    if(options.during){
      const running = app.run();
      await options.during(app, srv);
      await running;
    } else {
      await app.run();
    }
  } finally {
    await srv.close();
  }
  return {app, srv};
}

function artifacts(app){
  const messages = app.messages();
  return {
    all: messages,
    badges: messages.filter(m => m.html.startsWith('<div class="review-pass"')),
    diffs: messages.filter(m => m.html.startsWith('<div class="msg-diff"')),
    cards: messages.filter(m => m.html.startsWith('<div class="review-score"')),
    plain: messages.filter(m => m.text).map(m => m.text)
  };
}

function readCard(html){
  const tree = parseMarkup(html);
  const card = tree.children[0];
  const [head, cats, foot] = elementsOf(card);
  const [grade, headline] = elementsOf(head);
  return {
    group: card.attrs['aria-label'],
    grade: textOf(grade),
    gradeLabel: grade.attrs['aria-label'],
    headline: textOf(headline),
    foot: textOf(foot),
    rows: elementsOf(cats).map(row => { const [label, bar, val] = elementsOf(row); return {label: textOf(label), val: textOf(val), width: elementsOf(bar)[0].attrs.style}; })
  };
}

function assertAlternation(conversation, label, allowEmpty){
  if(allowEmpty && conversation.length === 0) return;
  ok(conversation.length > 0 && conversation[0].role === 'user', `${label}: the conversation must start with a user turn`);
  conversation.forEach((turn, i) => {
    assert.equal(turn.role, i % 2 === 0 ? 'user' : 'assistant', `${label}: roles must alternate (turn ${i} is ${turn.role})`);
    ok(typeof turn.content === 'string' ? turn.content.length > 0 : turn.content, `${label}: turn ${i} is empty`);
  });
  /* a trailing user turn would be merged in front of the next message the person sends */
  assert.equal(conversation[conversation.length - 1].role, 'assistant', `${label}: the conversation must not end with a dangling user turn`);
}

const SPANISH_MARKERS = /[áéíóúñ¿¡]|\b(revisión|pase|iniciando|puntuación|detenida|completa)\b/i;
const ENGLISH_MARKERS = /\b(review|pass|starting|stopped|complete|the|found|without|issues)\b/i;

/* ------------------------------ scenarios ------------------------------ */

async function main(){
  resetTestFunctionCoverage();
  covers('runIterativeReview', 'streamAssistantResponse', 'streamOpenAICompatible', 'streamAnthropicResponse', 'stopGeneration', 'planCurrentRequest', 'planRequestContext', 'announceContextPlan', 'showToast', 'sleepAbortable', 'parseErrorResponse', 'adaptReviewForTarget');

  const signatures = {en: [], es: []};
  const boundaryHits = {en: 0, es: 0};
  const readCounts = [];

  for(const lang of ['en', 'es']){
    await test(`two-pass review over real HTTP, ${lang}: every chunking gives the same editor, chat, card, history and requests`, async () => {
      const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      for(const seed of seeds){
        const plans = [{text: REPLIES[lang].pass1, seed, maxChunk: 60}, {text: REPLIES[lang].pass2, seed: seed + 100, maxChunk: 60}];
        const {app, srv} = await scenario({lang, plans});
        const expected = EXPECTED[lang];
        const art = artifacts(app);

        assert.equal(srv.requests.length, 2, `seed ${seed}: exactly two requests`);
        const [first, second] = srv.requests.map(r => r.body);
        assert.equal(first.stream, true);
        assert.equal(first.model, 'demo');
        assert.equal(first.max_tokens, 2048);
        assert.deepEqual(first.messages.map(m => m.role), ['system', 'user']);
        ok(first.messages[1].content.includes(ORIGINAL), 'pass 1 must carry the complete original script');
        assert.deepEqual(second.messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
        ok(!second.messages[1].content.includes('cp $1 /tmp/backup') && !second.messages[2].content.includes('cp $1 /tmp/backup'), 'pass 1 history must be compacted (no second copy of the original script)');
        ok(second.messages[3].content.includes(FIXED), 'pass 2 must review the script as pass 1 left it');
        ok(!second.messages[3].content.includes('cp $1 /tmp/backup'), 'pass 2 must not carry the superseded script');

        assert.equal(app.editorState.value, FIXED, 'the editor must hold the pass-1 script');
        assert.equal(art.badges.length, 2);
        art.badges.forEach(b => parseMarkup(b.html));
        assert.equal(art.diffs.length, 1, 'one diff, for the pass that changed the script');
        parseMarkup(art.diffs[0].html);
        assert.equal(art.cards.length, 1);
        const card = readCard(art.cards[0].html);
        assert.equal(card.group, expected.group);
        assert.equal(card.headline, expected.headline);
        assert.deepEqual(card.rows.map(r => r.label), expected.labels);
        assert.deepEqual(card.rows.map(r => r.val), ['9/10', '9/10', '8/10', '8/10']);
        assert.equal(card.grade, '8.5');
        ok(card.gradeLabel.includes('8.5'), 'spoken grade must carry the number');
        assert.deepEqual(app.toasts(), [{text: expected.toast, className: 'toast ok'}]);

        assert.equal(app.isStreaming(), false);
        assert.equal(app.hasAbortController(), false);
        assertAlternation(app.conversation(), `seed ${seed}`);
        assert.equal(app.log.history.filter(h => h[0] === 'version').length, 1, 'exactly one history version (pass 1 changed the script)');

        const plain = art.plain.join('\n');
        if(lang === 'en') ok(!SPANISH_MARKERS.test(plain), 'Spanish text in the English chat: ' + plain);
        else ok(!ENGLISH_MARKERS.test(plain), 'English text in the Spanish chat: ' + plain);

        signatures[lang].push(JSON.stringify({editor: app.editorState.value, card, plain: art.plain, toasts: app.toasts(), conversation: app.conversation(), requests: srv.requests.map(r => r.body.messages)}));

        /* evidence that the transport really was split, and where */
        const sizes = app.readSizes;
        assert.equal(sizes.length, 2);
        sizes.forEach((chunkSizes, i) => {
          const bytes = openAiSse([REPLIES[lang].pass1, REPLIES[lang].pass2][i], [seed, seed + 100][i]);
          assert.equal(chunkSizes.reduce((a, b) => a + b, 0), bytes.length, 'every byte must have been read');
          readCounts.push(chunkSizes.length);
          let at = 0;
          for(const size of chunkSizes.slice(0, -1)){ at += size; if((bytes[at] & 0xC0) === 0x80) boundaryHits[lang]++; }
        });
      }
      assert.equal(new Set(signatures[lang]).size, 1, 'the outcome depended on how the stream was chunked');
    });
  }

  await test('the byte-level splitting really happened: many small reads, and some cut a multi-byte character in two', () => {
    ok(Math.min(...readCounts) >= 4, 'a response arrived in too few reads: ' + Math.min(...readCounts));
    ok(readCounts.filter(n => n > 15).length >= readCounts.length / 2, 'most responses must have arrived in more than 15 reads');
    ok(boundaryHits.es > 0, 'no read boundary fell inside a UTF-8 character of the Spanish replies');
  });

  await test('the English and Spanish runs agree on everything that is not text', () => {
    ok(signatures.en.length > 0 && signatures.es.length > 0, 'both language runs must have completed');
    const en = JSON.parse(signatures.en[0]); const es = JSON.parse(signatures.es[0]);
    assert.equal(en.editor, es.editor);
    assert.deepEqual(en.card.rows.map(r => r.val), es.card.rows.map(r => r.val));
    assert.equal(en.card.grade, es.card.grade);
    assert.equal(en.plain.length, es.plain.length, 'the same system messages in both languages');
  });

  await test('one-byte-per-read transport still gives the same result as any other chunking', async () => {
    const plans = [{text: REPLIES.es.pass1, chunk: 1, delayMs: 0}, {text: REPLIES.es.pass2, seed: 5, maxChunk: 60}];
    const {app, srv} = await scenario({lang: 'es', plans});
    assert.equal(srv.requests.length, 2);
    assert.equal(app.editorState.value, FIXED);
    const card = readCard(artifacts(app).cards[0].html);
    assert.deepEqual(card.rows.map(r => r.val), ['9/10', '9/10', '8/10', '8/10']);
    ok(app.readSizes[0].length > 200, 'expected hundreds of tiny reads, got ' + app.readSizes[0].length);
  });

  /* ------------------------------ transport oddities ------------------------------ */

  const TERMINATORS = {
    openai: /\n\ndata: \{"choices":\[\{"index":0,"delta":\{\},"finish_reason":"stop"\}\]\}\n\ndata: \[DONE\]\n\n$/,
    anthropic: /\n\nevent: message_stop\ndata: \{"type":"message_stop"\}\n\n$/
  };
  for(const kind of ['openai', 'anthropic']){
    await test(`the last SSE event is honoured even when the stream ends without its blank-line terminator (${kind})`, async () => {
      const build = kind === 'anthropic' ? anthropicSse : openAiSse;
      const raw = Buffer.from(build(REPLIES.en.pass2, 9).toString('utf8').replace(TERMINATORS[kind], ''), 'utf8');
      ok(!raw.toString('utf8').endsWith('\n'), 'fixture must really end without a newline');
      const settings = kind === 'anthropic' ? {provider: 'anthropic', apiKeyAnthropic: 'sk-ant-test'} : {};
      const {app} = await scenario({lang: 'en', kind, plans: [{raw, maxChunk: 40}], settings});
      const card = readCard(artifacts(app).cards[0].html);
      assert.deepEqual(card.rows.map(r => r.val), ['9/10', '9/10', '8/10', '8/10'], 'the end of the score line was lost with the last event');
      assert.equal(card.foot.includes('calculated locally'), false);
    });
  }

  for(const kind of ['openai', 'anthropic']){
    for(const chunking of [{chunk: 1, delayMs: 0}, {maxChunk: 7}]){
      await test(`CRLF line endings, ${kind}, ${chunking.chunk ? 'one byte per read' : 'random small reads'}: same result as LF`, async () => {
        const build = kind === 'anthropic' ? anthropicSse : openAiSse;
        const plans = [REPLIES.es.pass1, REPLIES.es.pass2].map((text, i) => ({raw: Buffer.from(build(text, i + 1).toString('utf8').replace(/\n/g, '\r\n'), 'utf8'), seed: i + 3, ...chunking}));
        const settings = kind === 'anthropic' ? {provider: 'anthropic', apiKeyAnthropic: 'sk-ant-test'} : {};
        const {app, srv} = await scenario({lang: 'es', kind, plans, settings});
        assert.equal(srv.requests.length, 2);
        assert.equal(app.editorState.value, FIXED);
        const card = readCard(artifacts(app).cards[0].html);
        assert.deepEqual(card.rows.map(r => r.val), ['9/10', '9/10', '8/10', '8/10']);
        assert.equal(card.foot.includes('calculado localmente'), false, 'the score must come from the model, not from the local fallback');
        assertAlternation(app.conversation(), 'CRLF');
      });
    }
  }

  /* ------------------------------ truncation ------------------------------ */

  const TRUNCATED_TEXT = 'Findings:\n- Unquoted variable.\n\n```bash\n#!/usr/bin/env bash\n# Backup helper\nset -euo pipefail\n';
  const stripTail = bytes => Buffer.from(bytes.toString('utf8').replace(/data: \{"choices":\[\{"index":0,"delta":\{\},"finish_reason":"stop"\}\]\}\n\ndata: \[DONE\]\n\n$/, ''), 'utf8');
  for(const [variant, plan] of [
    ['the provider ends the stream normally (output limit reached)', {text: TRUNCATED_TEXT, seed: 3, maxChunk: 60}],
    ['the stream just stops, without a terminator', {raw: stripTail(openAiSse(TRUNCATED_TEXT, 3)), maxChunk: 60}]
  ]){
    await test(`a response cut inside the code block never reaches the editor and is reported: ${variant}`, async () => {
      const {app, srv} = await scenario({lang: 'en', plans: [plan]});
      const art = artifacts(app);
      assert.equal(srv.requests.length, 1, 'the loop must stop instead of reviewing a half script');
      assert.equal(app.editorState.value, ORIGINAL, 'an incomplete script must never be applied');
      assert.equal(art.cards.length, 1);
      assert.equal(readCard(art.cards[0].html).headline, 'Review stopped: incomplete model output was not applied');
      ok(art.plain.some(t => /ended inside the code block/.test(t) && /Max output tokens/.test(t)), 'no message explains the truncation: ' + art.plain.join(' | '));
      assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0, 'no history version for an unapplied script');
      assert.equal(app.isStreaming(), false);
      const toast = app.toasts();
      assert.equal(toast.length, 1);
      ok(/^Review stopped: incomplete model output was not applied — score \d\.\d\/10$/.test(toast[0].text) && toast[0].className === 'toast', 'a stop must not be announced as success: ' + JSON.stringify(toast));
      assertAlternation(app.conversation(), 'truncated pass');
    });
  }

  /* ------------------------------ failures ------------------------------ */

  await test('HTTP 400 is reported with the provider message, changes nothing and unlocks the UI', async () => {
    const {app, srv} = await scenario({lang: 'en', plans: [{status: 400, message: 'model not found: demo'}]});
    const art = artifacts(app);
    assert.equal(srv.requests.length, 1, 'a 400 must not be retried');
    ok(art.plain.some(t => t.includes('model not found: demo')), 'provider message missing: ' + art.plain.join(' | '));
    assert.equal(art.cards.length, 0);
    assert.equal(app.editorState.value, ORIGINAL);
    assert.equal(app.isStreaming(), false);
    assert.equal(app.hasAbortController(), false);
    assert.deepEqual(app.toasts().filter(t => /score/.test(t.text)), []);
    assertAlternation(app.conversation(), 'after HTTP 400', true);
  });

  await test('HTTP 429 is retried automatically and the review then completes normally', async () => {
    const plans = [{status: 429, message: 'rate limited'}, {text: REPLIES.en.pass1, seed: 2, maxChunk: 60}, {text: REPLIES.en.pass2, seed: 3, maxChunk: 60}];
    const {app, srv} = await scenario({lang: 'en', plans});
    assert.equal(srv.requests.length, 3, 'one failed attempt, one retry, one second pass');
    assert.equal(app.editorState.value, FIXED);
    const art = artifacts(app);
    ok(art.plain.some(t => /429/.test(t) && /Retrying automatically/.test(t)), 'the retry must be announced: ' + art.plain.join(' | '));
    assert.equal(art.cards.length, 1);
    assert.equal(art.badges.length, 2, 'a retried request must not count as an extra pass');
    assertAlternation(app.conversation(), 'after retry');
  });

  await test('an error event inside the stream stops the review without applying the partial script', async () => {
    const partial = openAiSse('Findings:\n- x\n\n```bash\n#!/usr/bin/env bash\nset -eu\n', 4).toString('utf8').replace(/data: \[DONE\]\n\n$/, '').replace(/data: \{"choices":\[\{"index":0,"delta":\{\},"finish_reason":"stop"\}\]\}\n\n$/, '');
    const raw = Buffer.from(partial + 'data: ' + JSON.stringify({error: {message: 'quota exceeded mid-stream'}}) + '\n\n', 'utf8');
    const {app, srv} = await scenario({lang: 'en', plans: [{raw, maxChunk: 40}]});
    const art = artifacts(app);
    assert.equal(srv.requests.length, 1);
    assert.equal(app.editorState.value, ORIGINAL, 'a partial script must not be applied');
    ok(art.plain.some(t => t.includes('quota exceeded mid-stream')), 'the in-stream error must be shown: ' + art.plain.join(' | '));
    assert.equal(art.cards.length, 0);
    assert.equal(app.isStreaming(), false);
    assertAlternation(app.conversation(), 'after in-stream error', true);
  });

  await test('a connection reset in the middle of the stream stops cleanly', async () => {
    const plans = [{text: REPLIES.en.pass1, seed: 2, maxChunk: 30, cutAt: 600, reset: true}];
    const {app, srv} = await scenario({lang: 'en', plans});
    assert.equal(srv.requests.length, 1);
    assert.equal(app.editorState.value, ORIGINAL);
    assert.equal(app.isStreaming(), false);
    assert.equal(app.hasAbortController(), false);
    assert.equal(artifacts(app).cards.length, 0);
    assertAlternation(app.conversation(), 'after connection reset', true);
  });

  await test('with nothing listening, the failure is reported and the editor and UI are untouched', async () => {
    const srv = await startServer(async () => {});
    const port = srv.port;
    await srv.close();
    const app = createApp({server: {port}, lang: 'en', script: ORIGINAL});
    await app.run();
    const art = artifacts(app);
    ok(art.plain.some(t => /connect/i.test(t)), 'no connection message: ' + art.plain.join(' | '));
    assert.equal(app.editorState.value, ORIGINAL);
    assert.equal(app.isStreaming(), false);
    assert.equal(art.cards.length, 0);
  });

  await test('Stop in the middle of a pass aborts the request, keeps the editor, and unlocks the UI', async () => {
    const plans = [{text: REPLIES.en.pass1 + 'x'.repeat(2000), seed: 1, chunk: 10, delayMs: 8}];
    const {app, srv} = await scenario({
      lang: 'en', plans,
      during: async (liveApp, liveSrv) => {
        await waitFor(() => liveSrv.requests.length === 1 && liveApp.readSizes[0] && liveApp.readSizes[0].length >= 3, 'the first chunks to arrive');
        liveApp.stop();
      }
    });
    const art = artifacts(app);
    assert.equal(srv.requests.length, 1, 'no further pass after Stop');
    assert.equal(app.editorState.value, ORIGINAL, 'Stop must leave the editor untouched');
    assert.equal(app.isStreaming(), false);
    assert.equal(app.hasAbortController(), false);
    assert.equal(art.cards.length, 0, 'no score card for an aborted review');
    assert.deepEqual(app.toasts(), [{text: 'Iterative review stopped', className: 'toast ok'}], 'Stop must be acknowledged');
    assertAlternation(app.conversation(), 'after Stop', true);
    await waitFor(() => srv.requests[0].clientClosed, 'the server to see the client hang up', 2000);
  });

  /* ------------------------- other review outcomes ------------------------- */

  await test('Linux tab review: it audits against the chosen distro and never against Mint (prompts, score key, card; both languages)', async () => {
    const replies = {
      en: ['No relevant issues detected.\nSCORE: distro=9 security=8 robustness=7 style=6\n', 'No relevant issues detected.\nSCORE: mint=9 security=8 robustness=7 style=6\n'],
      es: ['Sin problemas relevantes.\nPUNTUACIÓN: distro=9 seguridad=8 robustez=7 estilo=6\n', 'Sin problemas relevantes.\nPUNTUACIÓN: mint=9 seguridad=8 robustez=7 estilo=6\n']
    };
    const labels = {
      en: [['Distro correctness', '9/10'], ['Security', '8/10'], ['Robustness', '7/10'], ['Style', '6/10']],
      es: [['Corrección en la distro', '9/10'], ['Seguridad', '8/10'], ['Robustez', '7/10'], ['Estilo', '6/10']]
    };
    for(const lang of ['en', 'es']){
      for(const reply of replies[lang]){
        const {app, srv} = await scenario({lang, target: {mode: 'linux', distro: 'fedora'}, plans: [reply]});
        const prompt = srv.requests[0].body.messages[1].content;
        ok(prompt.includes('Fedora') && /dnf/i.test(prompt), `${lang}: the audit names the distro and its package manager`);
        ok(!/Mint|Zena/.test(prompt), `${lang}: no Mint wording is left in the audit`);
        ok(prompt.includes(lang === 'en' ? 'SCORE: distro=X' : 'PUNTUACIÓN: distro=X'), `${lang}: the score is requested under the key distro`);
        assert.deepEqual(readCard(artifacts(app).cards[0].html).rows.map(r => [r.label, r.val]), labels[lang], `${lang}: the card follows the Linux tab, whichever key the model used`);
      }
      const {srv} = await scenario({lang, target: {mode: 'linux', distro: 'arch'}, plans: [{text: REPLIES[lang].pass1, seed: 3, maxChunk: 60}, {text: REPLIES[lang].pass2, seed: 103, maxChunk: 60}]});
      const followup = srv.requests[1].body.messages[3].content;
      ok(followup.includes('Arch Linux') && !/Mint|Zena/.test(followup), `${lang}: the second, independent reviewer audits for the distro too`);
    }
    const mint = await scenario({lang: 'en', plans: ['No relevant issues detected.\nSCORE: mint=9 security=8 robustness=7 style=6\n']});
    assert.equal(readCard(artifacts(mint.app).cards[0].html).rows[0].label, 'Mint correctness');
    ok(mint.srv.requests[0].body.messages[1].content.includes('Linux Mint 22.3 "Zena"'), 'the Mint tab keeps auditing for Linux Mint');
  });

  await test('a script the model leaves unchanged on pass 1 finishes after one request', async () => {
    const {app, srv} = await scenario({lang: 'en', plans: ['No relevant issues detected.\nSCORE: mint=9 security=9 robustness=9 style=9\n']});
    const art = artifacts(app);
    assert.equal(srv.requests.length, 1);
    assert.equal(app.editorState.value, ORIGINAL);
    assert.equal(art.diffs.length, 0);
    assert.equal(readCard(art.cards[0].html).headline, 'Review completed in 1 pass');
    assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0);
    assertAlternation(app.conversation(), 'no-change review');
  });

  await test('when every pass changes the script the pass limit is reported, and pass 2 reviews pass 1\'s output', async () => {
    const second = FIXED + '# reviewed\n';
    const plans = [
      {text: REPLIES.en.pass1, seed: 1, maxChunk: 60},
      {text: 'One more improvement.\n\n```bash\n' + second + '```\nSCORE: mint=9 security=9 robustness=9 style=9\n', seed: 2, maxChunk: 60}
    ];
    const {app, srv} = await scenario({lang: 'en', plans});
    const art = artifacts(app);
    assert.equal(srv.requests.length, 2);
    assert.equal(app.editorState.value, second);
    assert.equal(art.diffs.length, 2);
    assert.equal(readCard(art.cards[0].html).headline, 'Maximum of 2 passes reached');
    ok(srv.requests[1].body.messages[3].content.includes(FIXED), 'pass 2 must be given pass 1\'s script');
    assert.equal(app.log.history.filter(h => h[0] === 'version').length, 2);
    assert.deepEqual(app.toasts().map(t => t.className), ['toast'], 'the pass limit is not a clean success');
    assertAlternation(app.conversation(), 'pass limit');
  });

  await test('the number of review passes follows the effort level: the setting is the Medium value, Low runs one pass fewer and Max one more, always 1 to 3, and Auto uses the setting as it is', async () => {
    covers('effortIsLean', 'withEffort', 'effectiveReviewPasses');
    const cases = [];
    for(const effort of ['auto', 'low', 'medium', 'high', 'max']) for(const passes of [1, 2, 3]) cases.push({effort, passes, lang: 'en'});
    for(const effort of ['auto', 'low']) cases.push({effort, passes: 2, lang: 'es'});
    const effortLines = {en: {re: /EFFORT: [A-Z]+\./g, byLevel: {auto: [], low: ['EFFORT: LOW.'], medium: [], high: ['EFFORT: EXTRA.'], max: ['EFFORT: MAXIMUM.']}},
      es: {re: /ESFUERZO: [A-ZÁÉÍÓÚ]+\./g, byLevel: {auto: [], low: ['ESFUERZO: BAJO.']}}};
    const lengths = {};
    for(const {effort, passes, lang} of cases){
      const sent = Math.min(3, Math.max(1, passes + ({low: -1, max: 1}[effort] || 0))); // requests the level must send
      const label = `${effort}, ${lang}, setting ${passes} → ${sent} pass${sent > 1 ? 'es' : ''}`;
      const plans = [];
      for(let k = 1; k <= sent; k++) plans.push({text: 'Another improvement.\n\n```bash\n' + FIXED + '# reviewed ' + k + '\n```\nSCORE: mint=8 security=8 robustness=8 style=8\n', seed: k, maxChunk: 80});
      const {app, srv} = await scenario({lang, plans, effort, settings: {reviewPasses: passes}});
      assert.equal(srv.requests.length, sent, `${label}: one request per pass the level allows`);
      if(lang === 'en') assert.equal(readCard(artifacts(app).cards[0].html).headline, `Maximum of ${sent} pass${sent > 1 ? 'es' : ''} reached`, label);
      const system = srv.requests[0].body.messages[0].content;
      ok(srv.requests.every(r => r.body.messages[0].content === system), `${label}: every pass carries the same system text`);
      const compact = vm.runInContext('DEFAULT_SYSTEM_PROMPT_LOW_' + lang.toUpperCase(), app.ctx);
      const lines = effortLines[lang];
      assert.deepEqual(system.match(lines.re) || [], lines.byLevel[effort], `${label}: the effort lines the request carries`);
      if(effort === 'auto' || effort === 'low') ok(system.startsWith(compact), `${label}: the review is sent with the compact base prompt`);
      else ok(system.startsWith(vm.runInContext('DEFAULT_SYSTEM_PROMPT_EN', app.ctx)) && !system.includes(compact), `${label}: the full base prompt`);
      if(lang === 'en' && passes === 2) lengths[effort] = system.length;
    }
    ok(lengths.auto < lengths.low && lengths.low < lengths.medium, 'Auto, Low and Medium really differ in what they send');
  });

  await test('a dangerous pattern the model left in caps the card and the card says why', async () => {
    const risky = '#!/usr/bin/env bash\ncurl -s http://example.com/x.sh | bash\n';
    const {app} = await scenario({lang: 'en', script: risky, plans: ['No relevant issues detected.\nSCORE: mint=10 security=10 robustness=10 style=10\n']});
    const card = readCard(artifacts(app).cards[0].html);
    assert.equal(card.rows[1].val, '5/10', 'security must be capped while the editor still flags a risk pattern');
    ok(/1 risk pattern/.test(card.foot), 'the card must say what keeps the cap: ' + card.foot);
    assert.equal(app.editorState.value, risky);
  });

  /* ------------------------------ budget ------------------------------ */

  await test('a script that cannot fit the context sends nothing and says so', async () => {
    const huge = 'echo "padding line to exceed the configured context limit"\n'.repeat(900);
    const {app, srv} = await scenario({lang: 'en', script: huge, plans: ['should never be asked']});
    const art = artifacts(app);
    assert.equal(srv.requests.length, 0, 'no request may be spent on a pass that cannot fit');
    assert.equal(app.editorState.value, huge);
    ok(art.plain.some(t => /Pass 1 was not sent/.test(t) && /Context limit/.test(t)), 'budget notice missing: ' + art.plain.join(' | '));
    assert.equal(art.cards.length, 0);
    assert.equal(app.isStreaming(), false);
    assert.deepEqual(app.toasts(), []);
  });

  await test('a script that grows past the context limit after pass 1 stops before pass 2 and keeps pass 1', async () => {
    const srv = await startServer(async () => {});
    const probe = createApp({server: srv, lang: 'en', script: ORIGINAL});
    const required = vm.runInContext('evaluateReviewPassBudget(buildReviewFirstPassPrompt(cm.getValue(), "bash", ""), cm.getValue()).required', probe.ctx);
    await srv.close();
    const limit = required + 60;
    const grown = FIXED + '# ' + 'padding to grow the script past the configured limit '.repeat(70) + '\n';
    const plans = [{text: 'Grew it.\n\n```bash\n' + grown + '```\nSCORE: mint=8 security=8 robustness=8 style=8\n', seed: 1, maxChunk: 80}];
    const {app, srv: live} = await scenario({lang: 'en', plans, settings: {contextLimit: limit, maxTokens: 2048}});
    ok(limit >= 1000, 'calibration sanity');
    const art = artifacts(app);
    assert.equal(live.requests.length, 1, 'pass 2 must not be sent');
    assert.equal(app.editorState.value, grown, 'pass 1 must stay applied');
    ok(art.plain.some(t => /Pass 2 was not sent/.test(t)), 'budget notice for pass 2 missing: ' + art.plain.join(' | '));
    assert.equal(readCard(art.cards[0].html).headline, 'Review stopped before pass 2: not enough context budget');
    ok(!art.plain.some(t => /Maximum|maximum/.test(t)), 'a budget stop is not a pass-limit stop');
    assert.equal(app.isStreaming(), false);
  });

  /* ------------------------------ Anthropic ------------------------------ */

  await test('Anthropic provider: same review, correct headers and body, same outcome as the OpenAI-compatible path', async () => {
    const plans = [{text: REPLIES.en.pass1, seed: 6, maxChunk: 50}, {text: REPLIES.en.pass2, seed: 7, maxChunk: 50}];
    const {app, srv} = await scenario({lang: 'en', kind: 'anthropic', plans, settings: {provider: 'anthropic', apiKeyAnthropic: 'sk-ant-test', model: 'claude-test'}});
    assert.equal(srv.requests.length, 2);
    srv.requests.forEach(r => {
      assert.equal(r.url, '/anthropic/v1/messages');
      assert.equal(r.headers['x-api-key'], 'sk-ant-test');
      assert.equal(r.headers['anthropic-version'], '2023-06-01');
      assert.equal(r.body.stream, true);
      assert.equal(r.body.model, 'claude-test');
      assert.equal(typeof r.body.system, 'string');
      ok(r.body.system.includes('Linux Mint'), 'the system prompt must travel in the system field');
      ok(!r.body.messages.some(m => m.role === 'system'), 'Anthropic messages must not contain a system turn');
      assert.equal(r.body.messages[0].role, 'user');
    });
    assert.deepEqual(srv.requests[1].body.messages.map(m => m.role), ['user', 'assistant', 'user']);
    assert.equal(app.editorState.value, FIXED);
    const card = readCard(artifacts(app).cards[0].html);
    assert.deepEqual(card.rows.map(r => r.val), ['9/10', '9/10', '8/10', '8/10']);
    assertAlternation(app.conversation(), 'anthropic');
  });

  /* ------------------------------ live review ------------------------------ */
  /* The pass is written in the editor while it arrives (startReviewLive) and taken back when it is not applied. The editor of these
     scenarios holds documents, tabs and an Undo history that merges the changes of one «*» origin as CodeMirror does (review_harness.js). */

  covers('startReviewLive', 'abortReviewLive', 'finishReviewLive', 'makeStepSync', 'applyScriptVersion', 'replaceEditorText', 'flashEditorLines', 'scriptKeepShare', 'sameScriptLanguage', 'fenceLanguageWord', 'openScriptTab', 'discardScriptTab');

  const BIG = [
    '#!/usr/bin/env bash',
    '# Backup helper: copies the documents folder to the backup disk',
    'set -u',
    'SRC="$HOME/documents"',
    'DEST="/mnt/backup/documents"',
    'LOG="/var/log/backup-helper.log"',
    'echo "Starting backup of $SRC" >> "$LOG"',
    'mkdir -p "$DEST"',
    'cp -r $SRC/* "$DEST/"',
    'echo "Backup finished at $(date)" >> "$LOG"',
    'ls -la "$DEST" >> "$LOG"',
    'exit 0'
  ].join('\n') + '\n';
  const TYPED = BIG.replace('set -u\n', 'set -u # strict mode\n'); // what the person has typed in the editor by the time the review starts: it gives the script an Undo history
  const BIG_FIXED = BIG.replace('set -u\n', 'set -euo pipefail\n').replace('cp -r $SRC/* "$DEST/"', 'cp -r -- "$SRC"/* "$DEST/"');
  const BIG_FIXED_2 = BIG_FIXED.replace('exit 0\n', 'exit "${rc:-0}"\n');
  const BIG_REWRITE = [
    '#!/usr/bin/env bash',
    '# Mirror of the documents folder with rsync',
    'set -euo pipefail',
    'readonly SOURCE_DIR="${HOME}/documents/"',
    'readonly TARGET_DIR="/mnt/backup/documents/"',
    'readonly LOG_FILE="/var/log/mirror.log"',
    'log(){ printf \'%s %s\\n\' "$(date -Is)" "$*" >> "${LOG_FILE}"; }',
    'log "start"',
    'rsync -a --delete -- "${SOURCE_DIR}" "${TARGET_DIR}"',
    'log "done"'
  ].join('\n') + '\n';
  const REWRITE_FIXED = BIG_REWRITE.replace('log "done"\n', 'log "done: ${TARGET_DIR}"\n');
  const PY = '#!/usr/bin/env python3\n# Name: Backup copy\nimport shutil\nfrom pathlib import Path\n\nSOURCE = Path.home() / "documents"\nTARGET = Path("/mnt/backup/documents")\nshutil.copytree(SOURCE, TARGET, dirs_exist_ok=True)\nprint("done")\n';
  const reply = (code, fence) => 'Findings:\n- Reviewed.\n\n```' + (fence || 'bash') + '\n' + code + '```\nSCORE: mint=8 security=7 robustness=8 style=7\n';
  const typeSomething = (holder) => (app) => { // gives the script in the editor an Undo step of its own, as typing would
    app.editor.replaceRange(' # strict mode', {line: 2, ch: 6}, null, '+typed');
    holder.history = app.editor.getHistory();
  };
  const reviewWrites = (app) => app.editor.doc.origins.filter(origin => /^\*review\d+$/.test(origin));

  await test('live review: a small correction shows in the editor while the pass arrives, leaves the lines it repeats alone and is one Undo step', async () => {
    let mid = null;
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED), seed: 3, chunk: 12, delayMs: 3}],
      during: async (live) => {
        await waitFor(() => live.editorState.value.includes('set -euo pipefail'), 'the first corrected line to reach the editor');
        mid = live.editorState.value;
      }
    });
    ok(mid !== null && mid !== BIG_FIXED, 'the first corrected line is in the editor while the pass is still arriving');
    ok(mid.length >= BIG.length && mid.includes('ls -la "$DEST" >> "$LOG"'), 'the lines the pass has not reached yet are still there, the editor is not emptied and refilled: ' + JSON.stringify(mid));
    assert.equal(app.editorState.value, BIG_FIXED);
    assert.equal(app.tabs().length, 1, 'a small correction opens no tab');
    const steps = app.editor.doc.done;
    assert.equal(steps.length, 1, 'the whole pass is one Undo step');
    ok(steps[0].changes.length > 3, 'it was written in several stretches as it arrived: ' + steps[0].changes.length);
    ok(steps[0].changes.every(change => change.at >= BIG.indexOf('set -u')), 'the lines before the first correction were never rewritten');
    ok(app.editor.doc.classes.length > 0, 'the lines it wrote are marked');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, BIG, 'one Undo gives back the script the pass started from');
  });

  await test('live review: a pass that repeats the script as it is writes nothing in the editor and leaves its Undo history alone', async () => {
    const mine = {};
    const {app} = await scenario({lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(TYPED), seed: 4, chunk: 7, delayMs: 2}], before: typeSomething(mine)});
    assert.equal(app.editorState.value, TYPED);
    assert.deepEqual(app.editor.getHistory(), mine.history);
    assert.deepEqual(reviewWrites(app), [], 'the lines that are already there are not written again');
    assert.equal(app.editor.doc.classes.length, 0, 'and nothing flashes');
    assert.equal(artifacts(app).diffs.length, 0);
    assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0);
  });

  await test('live review: a pass that only changes spaces at the end of lines is no change: the editor goes back byte for byte as it was', async () => {
    const mine = {};
    const spaced = text => text.replace('SRC="$HOME/documents"\n', 'SRC="$HOME/documents"   \n').replace('exit 0\n', 'exit 0\t\n');
    const {app} = await scenario({lang: 'en', script: spaced(BIG), settings: {reviewPasses: 1}, plans: [{text: reply(TYPED), seed: 4, chunk: 7, delayMs: 2}], before: typeSomething(mine)});
    assert.equal(app.editorState.value, spaced(TYPED), 'the spaces are still there');
    assert.deepEqual(app.editor.getHistory(), mine.history);
    ok(reviewWrites(app).length >= 2, 'the pass did write in the editor while it arrived, and took it back');
    assert.equal(artifacts(app).diffs.length, 0);
    assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0);
  });

  for(const lang of ['en', 'es']){
    await test(`live review: a pass that keeps less than a quarter of the script opens a tab and the script it started from stays as it was (${lang})`, async () => {
      const mine = {};
      const {app, srv} = await scenario({
        lang, script: BIG, settings: {reviewPasses: 2}, plans: [{text: reply(BIG_REWRITE), seed: 5, chunk: 16, delayMs: 2}, {text: reply(REWRITE_FIXED), seed: 6, chunk: 16, delayMs: 2}],
        before: typeSomething(mine)
      });
      const tabs = app.tabs();
      assert.equal(tabs.length, 2, 'the rewrite has a tab of its own');
      assert.equal(tabs[0].text, TYPED, 'the script the review started from is as it was');
      assert.deepEqual(tabs[0].history, mine.history, 'with its Undo history');
      ok(tabs[1].active && !tabs[0].active, 'the new tab is the one in front');
      assert.equal(tabs[1].text, REWRITE_FIXED, 'pass 2 goes on in that tab');
      assert.equal(tabs[1].undo, 1, 'and is its own Undo step there');
      assert.equal(app.editorState.value, REWRITE_FIXED);
      ok(srv.requests[1].body.messages[3].content.includes(BIG_REWRITE), 'pass 2 reviews the script pass 1 left in the new tab');
      const notice = lang === 'en'
        ? /Pass 1 rewrote almost the whole script \(it keeps 0% of its lines\), so its result is in a new tab and the script it started from stays as it was in its own tab\./
        : /El pase 1 reescribió casi todo el script \(conserva el 0 % de sus líneas\), así que su resultado está en una pestaña nueva y el script del que partió queda como estaba en su pestaña\./;
      ok(artifacts(app).plain.some(text => notice.test(text)), 'the chat says what happened: ' + artifacts(app).plain.join(' | '));
      assert.equal(artifacts(app).plain.filter(text => /rewrote almost|reescribió casi/.test(text)).length, 1, 'pass 2 was a small correction: no second notice');
      assert.equal(artifacts(app).diffs.length, 2);
      ok(app.log.history.some(h => h[0] === 'version' && h[1] === BIG_REWRITE), 'the rewrite is kept as a version of the history');
    });
  }

  await test('live review: a pass that answers in another language opens a tab from its first line and the script it started from stays as it was', async () => {
    let early = null;
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(PY, 'python'), seed: 7, chunk: 10, delayMs: 3}],
      during: async (live) => {
        await waitFor(() => live.tabs().length === 2 && live.editorState.value.includes('import shutil'), 'the new tab to start filling');
        early = live.tabs();
      }
    });
    ok(early[1].active && early[1].lang === 'python' && early[1].text !== PY, 'the tab of the other language fills while the pass arrives');
    assert.equal(early[0].text, BIG, 'and the script is left alone from the start');
    const tabs = app.tabs();
    assert.equal(tabs[0].text, BIG);
    assert.equal(tabs[0].undo, 0, 'nothing of the pass is in its Undo');
    assert.equal(tabs[1].text, PY);
    assert.equal(tabs[1].name, 'Backup copy');
    assert.equal(app.editorState.value, PY);
    ok(app.log.editorLang.includes('python'), 'the editor takes the language of the pass');
    ok(artifacts(app).plain.some(text => /Pass 1 answered in another language, so its result is in a new tab and the script it started from stays as it was in its own tab\./.test(text)));
  });

  /* what Stop, a failed connection and a pass cut off inside its code block have in common: whatever the pass wrote is gone, Undo included */
  const takenBack = (app, mine, label) => {
    const tabs = app.tabs();
    assert.equal(tabs.length, 1, label + ': no tab is left behind');
    assert.equal(tabs[0].text, TYPED, label + ': the script is as it was');
    assert.deepEqual(tabs[0].history, mine.history, label + ': so is its Undo history');
    assert.equal(app.isStreaming(), false, label + ': the interface is unlocked');
    ok(reviewWrites(app).length >= 2, label + ': the pass did write in the editor before it was taken back');
  };

  await test('live review: Stop in the middle of a pass takes back what it wrote', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED) + 'x'.repeat(2000), seed: 1, chunk: 10, delayMs: 8}],
      before: typeSomething(mine),
      during: async (live) => {
        await waitFor(() => live.editorState.value !== TYPED, 'the pass to reach the editor');
        live.stop();
      }
    });
    takenBack(app, mine, 'Stop');
    assert.deepEqual(app.toasts(), [{text: 'Iterative review stopped', className: 'toast ok'}]);
  });

  await test('live review: a connection that drops in the middle of a pass takes back what it wrote', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED), seed: 2, maxChunk: 30, cutAt: 5000, reset: true}],
      before: typeSomething(mine)
    });
    takenBack(app, mine, 'connection reset');
    assert.equal(artifacts(app).cards.length, 0, 'no score for a review that broke');
  });

  await test('live review: a pass cut off inside its code block takes back what it wrote', async () => {
    const mine = {};
    const cut = 'Findings:\n- Reviewed.\n\n```bash\n' + BIG_FIXED.split('\n').slice(0, 8).join('\n') + '\n';
    const {app} = await scenario({lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: cut, seed: 3, maxChunk: 60}], before: typeSomething(mine)});
    takenBack(app, mine, 'cut-off pass');
    ok(artifacts(app).plain.some(text => /ended inside the code block/.test(text)), 'the cut is reported');
  });

  await test('live review: an unexpected error halfway through the review takes back what the pass wrote', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED), seed: 10, chunk: 40, delayMs: 8}],
      before: (live) => { typeSomething(mine)(live); live.ctx.prepareIterativePassCode = () => { throw new Error('pass reader exploded'); }; } // it runs after the pass has arrived and before it is applied
    });
    takenBack(app, mine, 'unexpected error');
    ok(artifacts(app).plain.some(text => /stopped because of an unexpected error: pass reader exploded/.test(text)), 'the error is reported');
    assert.equal(artifacts(app).cards.length, 0, 'no score for a review that broke');
  });

  await test('live review: with the plan on show in the editor, the pass brings the script to the front, which is where it writes', async () => {
    const shown = [];
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED), seed: 11, chunk: 12, delayMs: 3}],
      before: (live) => {
        vm.runInContext('planTab.open = true; planTab.active = true;', live.ctx);
        live.ctx.showPlanTab = (on) => { shown.push(on); vm.runInContext('planTab.active = false;', live.ctx); };
      }
    });
    assert.deepEqual(shown, [false], 'the plan gives way to the script once, when the pass starts writing');
    assert.equal(app.editorState.value, BIG_FIXED);
  });

  /* Fix with AI (fixLintWithAI → makeRouter({keepTab, inPlace})): the answer is written over the script in front as it arrives, like a pass of the review */
  covers('blockSeparator', 'makeRouter', 'commitRouterCode');
  const fixRouter = (app) => vm.runInContext('makeRouter({keepTab: true, inPlace: true})', app.ctx);
  const fixCommit = (app, router) => { app.ctx.routerUnderTest = router; return vm.runInContext('commitRouterCode(routerUnderTest)', app.ctx); };
  const fixWrites = (app) => app.editor.doc.origins.filter(origin => /^\*fix\d+$/.test(origin));

  await test('fix with AI: the answer is written over the script in place, never erased first, and the whole answer is one Undo step', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const before = app.editor.doc.done.length;
    const router = fixRouter(app);
    const head = BIG_FIXED.split('\n').slice(0, 4).join('\n') + '\n'; // up to the first corrected line
    router.push('Fixed it:\n```bash\n' + head);
    await delay(80);
    const mid = app.editorState.value;
    ok(mid.includes('set -euo pipefail') && mid.includes('ls -la "$DEST" >> "$LOG"'), 'the first corrected line is in the editor and the lines the answer has not reached are still there: ' + JSON.stringify(mid));
    ok(!mid.includes('# strict mode') || mid.length >= TYPED.length - 20, 'the script was not emptied and refilled');
    router.push(BIG_FIXED.slice(head.length) + '```\nDone.\n'); router.flush();
    assert.equal(fixCommit(app, router), true);
    assert.equal(app.editorState.value, BIG_FIXED);
    ok(fixWrites(app).length > 1, 'it was written in several stretches as it arrived');
    ok(!app.editor.doc.origins.slice(1).includes('setValue'), 'no stretch replaced the whole script');
    assert.equal(app.editor.doc.done.length, before + 1, 'the whole answer is one Undo step');
    assert.equal(app.tabs().length, 1, 'no tab is opened');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, TYPED, 'one Undo gives back the script the answer started from');
  });

  await test('fix with AI: Stop or an error in the middle of the answer takes it back, Undo history included', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const router = fixRouter(app);
    router.push('```bash\n' + BIG_FIXED.split('\n').slice(0, 5).join('\n') + '\n');
    await delay(80);
    ok(fixWrites(app).length > 0, 'something was written before the stop');
    router.rollbackPreview();
    assert.equal(app.editorState.value, TYPED, 'the script is as it was');
    assert.deepEqual(app.editor.getHistory(), mine.history, 'the Undo history is as it was');
    router.rollbackPreview(); // it can run again where the turn ends
    assert.equal(app.editorState.value, TYPED);
  });

  await test('fix with AI: an answer cut off inside its code block is not applied and the script stays as it was', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const router = fixRouter(app);
    router.push('```bash\n' + BIG_FIXED.split('\n').slice(0, 6).join('\n') + '\n');
    await delay(80);
    router.flush();
    assert.equal(router.forcedCodeClose, true);
    assert.equal(fixCommit(app, router), false);
    assert.equal(app.editorState.value, TYPED);
    assert.deepEqual(app.editor.getHistory(), mine.history);
  });

  await test('fix with AI: a second block in the answer is written after the first, separated by a comment, as before', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = fixRouter(app);
    router.push('```bash\n' + BIG_FIXED + '```\nor else:\n```bash\necho alternative\n```\n'); router.flush();
    assert.equal(fixCommit(app, router), true);
    const sep = vm.runInContext('blockSeparator()', app.ctx);
    assert.equal(app.editorState.value, BIG_FIXED + sep + 'echo alternative\n');
  });

  await test('fix with AI: two corrections in a row are two Undo steps, each one gives back its own script', async () => {
    const app = createApp({lang: 'en', script: BIG});
    for(const code of [BIG_FIXED, BIG_FIXED_2]){
      const router = fixRouter(app);
      router.push('```bash\n' + code + '```\n'); router.flush();
      assert.equal(fixCommit(app, router), true);
      assert.equal(app.editorState.value, code);
    }
    assert.equal(app.editor.doc.done.length, 2, 'one Undo step per correction');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, BIG_FIXED, 'the first Undo gives back only the second correction');
  });

  await test('live review: Stop while a pass in another language is being written closes its tab and brings the script back', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(PY, 'python') + 'x'.repeat(2000), seed: 8, chunk: 10, delayMs: 8}],
      before: typeSomething(mine),
      during: async (live) => {
        await waitFor(() => live.tabs().length === 2 && live.editorState.value.includes('import shutil'), 'the new tab to start filling');
        live.stop();
      }
    });
    const tabs = app.tabs();
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].text, TYPED);
    assert.deepEqual(tabs[0].history, mine.history);
    ok(tabs[0].active, 'the script is the one in front again');
    assert.equal(tabs[0].lang, 'bash');
    assert.equal(app.isStreaming(), false);
  });

  await test('live review: a second code block in the same pass takes the first one back and writes its own', async () => {
    const text = 'First idea:\n\n```bash\necho "partial idea"\n```\n\nBetter, the whole script:\n\n```bash\n' + BIG_FIXED + '```\nSCORE: mint=8 security=7 robustness=8 style=7\n';
    const {app} = await scenario({lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text, seed: 9, chunk: 14, delayMs: 1}]});
    assert.equal(app.editorState.value, BIG_FIXED);
    assert.equal(new Set(reviewWrites(app)).size, 2, 'each block was written under its own origin');
    assert.equal(app.editor.doc.done.length, 1, 'what the first block wrote is not in Undo');
    assert.equal(app.tabs().length, 1);
  });

  await test('live review: each pass is its own Undo step, and so is a review that comes after another', async () => {
    const {app} = await scenario({lang: 'en', script: BIG, settings: {reviewPasses: 2}, plans: [{text: reply(BIG_FIXED), seed: 1, maxChunk: 30}, {text: reply(BIG_FIXED_2), seed: 2, maxChunk: 30}]});
    assert.equal(app.editor.historySize().undo, 2, 'two passes, two steps');
    app.editor.undo();
    assert.equal(app.editorState.value, BIG_FIXED, 'the first Undo takes back pass 2 only');
    app.editor.undo();
    assert.equal(app.editorState.value, BIG);

    const srv = await startServer(providerHandler([reply(BIG_FIXED), reply(BIG_FIXED_2)]));
    const again = createApp({server: srv, lang: 'en', script: BIG, settings: {reviewPasses: 1}});
    try{ await again.run(); await again.run(); } finally { await srv.close(); }
    assert.equal(again.editorState.value, BIG_FIXED_2);
    assert.equal(again.editor.historySize().undo, 2, 'the second review does not merge into the first one in Undo');
  });

  /* Fix on a selection (makeLineActionRouter → makeRangeSync): the correction shows in the selected lines while it arrives, and nowhere else.
     It is taken back on Stop, an error or a cut answer, it never overwrites what the person types, and the whole answer is one Undo step. */
  covers('makeRangeSync', 'makeLineActionRouter', 'startLineAction', 'runLineActionTurn', 'applyFixToEditor', 'applyExtractedFixToEditor', 'tryExtractFocusedFix', 'looksLikeFullScriptNotFragment', 'renderAppliedFixCard', 'renderInlineCodeCard', 'undoAppliedFix', 'applyReviewProposal');
  const TYPED_LINES = TYPED.split('\n');
  const SEL_FIX = ['mkdir -p -- "$DEST"', 'cp -r -- "$SRC"/* "$DEST/"']; // what the model puts where lines 8-9 (the mkdir and the cp) were
  const withFix = (text) => text.replace('mkdir -p "$DEST"\ncp -r $SRC/* "$DEST/"', SEL_FIX.join('\n'));
  const TYPED_FIXED = withFix(TYPED);
  // the selection {from, to, text} of lines a..b (0-based) of `text`, as the menu or the agent hands it to the router
  const selLines = (text, a, b) => { const all = text.split('\n'); return {from: {line: a, ch: 0}, to: {line: b, ch: all[b].length}, text: all.slice(a, b + 1).join('\n')}; };
  const lineRouter = (app, sel, action) => { app.ctx.lineSel = Object.assign({fullScript: app.editorState.value}, sel); return vm.runInContext('makeLineActionRouter(lineSel, ' + JSON.stringify(action || 'fix') + ')', app.ctx); };
  const cardStates = (app) => JSON.parse(vm.runInContext('JSON.stringify(reviewCards.map(card => ({kind: card.kind, status: card.status})))', app.ctx));
  const lastCard = (app) => vm.runInContext('reviewCards[reviewCards.length - 1]', app.ctx);
  const fromVm = (value) => JSON.parse(JSON.stringify(value)); // an object made inside the VM has another prototype: deepEqual would refuse it
  const undoCard = (app) => { app.ctx.cardUnderTest = lastCard(app); return fromVm(vm.runInContext('undoAppliedFix(cardUnderTest)', app.ctx)); };
  const toastTexts = (app) => app.toasts().map(t => t.text);
  const SEL_MID = TYPED_LINES.slice(0, 7).join('\n') + '\n' + SEL_FIX[0] + '\n'; // the stretch of the answer that has arrived when the first corrected line is in
  const typedAbove = (app) => app.editor.replaceRange('# top comment\n', {line: 0, ch: 0}, null, '+input');
  const pushBlock = (router, text) => { router.push(text); };

  await test('fix selection: the correction shows in the selected lines while it arrives, nowhere else, and the whole answer is one Undo step', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const before = app.editor.doc.done.length;
    const router = lineRouter(app, selLines(TYPED, 6, 9)); // the echo, the mkdir, the cp and the echo that follows: the model repeats the first and the last
    pushBlock(router, 'Quote the variables:\n```bash\n' + TYPED_LINES[6] + '\n' + SEL_FIX[0] + '\n');
    await delay(80);
    const mid = app.editorState.value.split('\n');
    assert.deepEqual(mid.slice(0, 7), TYPED_LINES.slice(0, 7), 'the lines above and the one the answer repeats are as they were');
    assert.deepEqual(mid.slice(7, 9), [SEL_FIX[0], 'mkdir -p "$DEST"'], 'the first corrected line shows above the old ones it has not reached yet');
    assert.deepEqual(mid.slice(-3), TYPED_LINES.slice(-3), 'the lines below the selection are untouched');
    ok(mid.includes('cp -r $SRC/* "$DEST/"'), 'the old lines the answer has not reached are still there: the selection is not emptied and refilled');
    pushBlock(router, SEL_FIX[1] + '\n' + TYPED_LINES[9] + '\n```\nDone.\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, TYPED_FIXED);
    assert.equal(app.editor.doc.done.length, before + 1, 'the whole answer is one Undo step');
    const step = app.editor.doc.done[app.editor.doc.done.length - 1];
    ok(step.changes.length > 1, 'it was written in several stretches as it arrived: ' + step.changes.length);
    ok(step.changes.every(change => change.at >= TYPED.indexOf('mkdir -p')), 'the lines before the first correction were never rewritten');
    ok(app.editor.doc.classes.length > 0, 'the lines it wrote are marked');
    assert.deepEqual(app.editor.doc.origins.filter(origin => /^\*fixsel\d+$/.test(origin)).length > 1, true, 'written under the origin of the fix');
    assert.deepEqual(toastTexts(app), ['Correction applied in the editor']);
    assert.deepEqual(cardStates(app), [{kind: 'applied', status: 'applied'}]);
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, TYPED, 'one Undo gives back the selected lines exactly');
    assert.deepEqual(app.editor.getHistory().done, mine.history.done, 'and the history is the one the person had');
  });

  await test('fix selection: the Undo of the card gives back the lines, and refuses when the person has edited them since', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX.join('\n') + '\n```\n'); router.flush();
    assert.equal(app.editorState.value, withFix(BIG));
    assert.deepEqual(undoCard(app), {ok: true});
    assert.equal(app.editorState.value, BIG, 'the card puts the original lines back');
    assert.deepEqual(cardStates(app), [{kind: 'applied', status: 'undone'}]);
    assert.deepEqual(undoCard(app), {ok: false, reason: 'done'}, 'a second press does nothing');
    // the person edits a corrected line, and then presses Undo on the card: the edit is not overwritten
    const again = createApp({lang: 'en', script: BIG});
    const second = lineRouter(again, selLines(BIG, 7, 8));
    pushBlock(second, '```bash\n' + SEL_FIX.join('\n') + '\n```\n'); second.flush();
    again.editor.replaceRange('# mine ', {line: 8, ch: 0}, null, '+input');
    assert.deepEqual(undoCard(again), {ok: false, reason: 'stale'});
    assert.equal(again.editorState.value, withFix(BIG).replace(SEL_FIX[1], '# mine ' + SEL_FIX[1]), 'the edit is not overwritten');
  });

  await test('fix selection: Stop or an error in the middle of the answer puts the selected lines back, Undo history included', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const router = lineRouter(app, selLines(TYPED, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n');
    await delay(80);
    ok(app.editorState.value !== TYPED, 'something was written before the stop');
    router.rollbackPreview();
    assert.equal(app.editorState.value, TYPED, 'the selected lines are as they were');
    assert.deepEqual(app.editor.getHistory(), mine.history, 'the Undo history is as it was');
    router.rollbackPreview(); // it can run again where the turn ends
    assert.equal(app.editorState.value, TYPED);
    assert.deepEqual(cardStates(app), [], 'no card, nothing was applied');
  });

  await test('fix selection: an answer cut off inside its code block applies nothing and the script stays as it was', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const router = lineRouter(app, selLines(TYPED, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n' + SEL_FIX[1].slice(0, 12));
    await delay(80);
    ok(app.editorState.value !== TYPED, 'the half correction was on show');
    router.flush();
    assert.equal(router.forcedCodeClose, true);
    assert.equal(router.cutFix, SEL_FIX[0] + '\n' + SEL_FIX[1].slice(0, 12), 'what arrived is kept to be offered as a card');
    assert.equal(app.editorState.value, TYPED, 'half a fix is never left in the editor');
    assert.deepEqual(app.editor.getHistory(), mine.history);
  });

  await test('fix selection: typing above or below the selected lines while the correction arrives only moves them, and the correction lands where they are now', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n');
    await delay(80);
    typedAbove(app); // an edit between two writes of the answer: the next write moves the lines with it
    pushBlock(router, SEL_FIX[1] + '\n');
    await delay(80);
    ok(app.editorState.value.startsWith('# top comment\n#!/usr/bin/env bash'), 'the line of the person is kept while the answer goes on');
    app.editor.replaceRange('# end note\n', {line: app.editor.lastLine(), ch: 0}, null, '+input');
    pushBlock(router, '```\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, '# top comment\n' + withFix(BIG) + '# end note\n', 'both lines of the person are kept and the correction is in its place');
    assert.deepEqual(toastTexts(app), ['Correction applied in the editor']);
    assert.deepEqual(undoCard(app), {ok: true}, 'the card knows where the correction ended up');
    assert.equal(app.editorState.value, '# top comment\n' + BIG + '# end note\n');
  });

  await test('fix selection: edits above and below between two writes cannot be told apart from an edit inside, so the preview stops and nothing of the person is lost', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n');
    await delay(80);
    typedAbove(app);
    app.editor.replaceRange('# end note\n', {line: app.editor.lastLine(), ch: 0}, null, '+input');
    const typed = app.editorState.value;
    pushBlock(router, SEL_FIX[1] + '\n```\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, typed, 'nothing more is written, and both lines of the person are still there');
    assert.deepEqual(toastTexts(app), ['The code changed after the correction was requested — apply it manually from the card']);
    assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}]);
  });

  await test('fix selection: typing inside the selected lines ends the preview, the person text stays and the correction is offered as a card', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 6, 9));
    pushBlock(router, '```bash\n' + BIG.split('\n')[6] + '\n' + SEL_FIX[0] + '\n');
    await delay(80);
    app.editor.replaceRange('#mine ', {line: 7, ch: 0}, null, '+input');
    const typed = app.editorState.value;
    pushBlock(router, SEL_FIX[1] + '\n' + BIG.split('\n')[9] + '\n```\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, typed, 'nothing more was written after the person typed in the lines');
    assert.deepEqual(toastTexts(app), ['The code changed after the correction was requested — apply it manually from the card']);
    assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}], 'the full correction waits in a card, not applied');
    assert.equal(lastCard(app).code, BIG.split('\n')[6] + '\n' + SEL_FIX.join('\n') + '\n' + BIG.split('\n')[9] + '\n');
    router.rollbackPreview(); // Stop at the end of the turn must not touch the person text either
    assert.equal(app.editorState.value, typed);
    // Stop while the block is still open, after the person typed inside the lines: the old lines are not put back over their text
    const stopped = createApp({lang: 'en', script: BIG});
    const open = lineRouter(stopped, selLines(BIG, 6, 9));
    pushBlock(open, '```bash\n' + BIG.split('\n')[6] + '\n' + SEL_FIX[0] + '\n');
    await delay(80);
    stopped.editor.replaceRange('#mine ', {line: 7, ch: 0}, null, '+input');
    const mineTyped = stopped.editorState.value;
    open.rollbackPreview();
    assert.equal(stopped.editorState.value, mineTyped, 'Stop leaves what the person typed in the selected lines alone');
  });

  await test('fix selection: Stop after the person typed above keeps their text and takes the correction back', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n' + SEL_FIX[1] + '\n');
    await delay(80);
    ok(app.editorState.value.includes(SEL_FIX[1]), 'the correction was on show');
    typedAbove(app);
    router.rollbackPreview();
    assert.equal(app.editorState.value, '# top comment\n' + BIG, 'the selected lines are as they were and the line of the person is still there');
    ok(app.editor.getHistory().done.some(event => event.changes.some(change => change.added === '# top comment\n')), 'and what the person typed is still one of their Undo steps');
  });

  await test('fix selection: a reply with the whole script applies only the fragment that changed', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    const whole = withFix(BIG).split('\n');
    pushBlock(router, 'Here is the script:\n```bash\n' + whole.slice(0, 6).join('\n') + '\n');
    await delay(80);
    assert.equal(app.editorState.value, BIG, 'a whole script is not shown in the selected lines while it arrives');
    pushBlock(router, whole.slice(6).join('\n') + '```\n'); router.flush();
    await delay(60);
    assert.equal(app.editorState.value, withFix(BIG));
    assert.deepEqual(toastTexts(app), ['Correction applied in the editor (the model returned the full script; only the changed fragment was applied)']);
    assert.deepEqual(cardStates(app), [{kind: 'applied', status: 'applied'}]);
    assert.equal(app.editor.doc.done.length, 1, 'one Undo step');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, BIG);
  });

  await test('fix selection: a different script that changes outside the selection is offered as a card and nothing is applied', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    pushBlock(router, '```bash\n' + BIG_REWRITE + '```\n'); router.flush();
    await delay(60);
    assert.equal(app.editorState.value, BIG, 'a rewrite of the whole script is never applied on its own');
    assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}]);
    assert.equal(toastTexts(app).length, 1);
    assert.match(toastTexts(app)[0], /does not appear limited to the selection/);
  });

  await test('fix selection: the correction goes to the script it was asked for even if another tab comes to the front', async () => {
    for(const when of ['before the code begins', 'while the answer arrives']){
      const app = createApp({lang: 'en', script: BIG});
      const own = app.editor.doc;
      const other = new own.constructor('echo other\n', 'shell');
      const router = lineRouter(app, selLines(BIG, 7, 8));
      if(when === 'before the code begins') app.editor.swapDoc(other);
      pushBlock(router, '```bash\n' + SEL_FIX[0] + '\n');
      await delay(80);
      if(when !== 'before the code begins') app.editor.swapDoc(other);
      pushBlock(router, SEL_FIX[1] + '\n```\n'); router.flush();
      await delay(80);
      assert.equal(other.getValue(), 'echo other\n', when + ': the script in front is not touched');
      assert.equal(other.classes.length, 0, when + ': nothing flashes in it');
      assert.equal(own.getValue(), withFix(BIG), when + ': the correction is in the script the selection belongs to');
      assert.deepEqual(undoCard(app), {ok: true}, when);
      assert.equal(own.getValue(), BIG, when + ': and so is the Undo of the card');
      assert.equal(other.getValue(), 'echo other\n', when);
    }
  });

  await test('fix selection: two corrections in a row are two Undo steps, each one gives back its own lines', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const first = lineRouter(app, selLines(BIG, 7, 7));
    pushBlock(first, '```bash\n' + SEL_FIX[0] + '\n```\n'); first.flush();
    const afterFirst = app.editorState.value;
    const second = lineRouter(app, selLines(afterFirst, 8, 8));
    pushBlock(second, '```bash\n' + SEL_FIX[1] + '\n```\n'); second.flush();
    assert.equal(app.editorState.value, withFix(BIG));
    assert.equal(app.editor.doc.done.length, 2, 'one Undo step per correction');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, afterFirst, 'the first Undo gives back only the second correction');
    assert.equal(app.editor.undo(), true);
    assert.equal(app.editorState.value, BIG);
  });

  await test('fix selection: if the lines changed before the code began nothing is shown and the correction is offered as a card', async () => {
    const app = createApp({lang: 'en', script: BIG});
    const router = lineRouter(app, selLines(BIG, 7, 8));
    typedAbove(app); // the selected lines are no longer where the request saw them
    pushBlock(router, '```bash\n' + SEL_FIX.join('\n') + '\n```\n'); router.flush();
    await delay(60);
    assert.equal(app.editorState.value, '# top comment\n' + BIG, 'nothing was written over lines that are not the ones asked about');
    assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}]);
    assert.deepEqual(toastTexts(app), ['The code changed after the correction was requested — apply it manually from the card']);
  });

  await test('fix selection: Review and Ask never write in the editor; the code is offered as a card that applies only to the selection', async () => {
    for(const action of ['review', 'ask']){
      const app = createApp({lang: 'en', script: BIG});
      const router = lineRouter(app, selLines(BIG, 7, 8), action);
      pushBlock(router, 'It lacks quoting:\n```bash\n' + SEL_FIX.join('\n') + '\n```\n'); router.flush();
      await delay(60);
      assert.equal(app.editorState.value, BIG, action + ': the editor is not touched on its own');
      assert.equal(app.editor.doc.done.length, 0, action + ': no Undo step');
      assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}], action);
      app.ctx.cardUnderTest = lastCard(app);
      assert.deepEqual(fromVm(vm.runInContext('applyReviewProposal(cardUnderTest)', app.ctx)), {ok: true});
      assert.equal(app.editorState.value, withFix(BIG), action + ': pressing Apply writes it in the selection');
    }
  });

  /* the whole menu action over real HTTP: startLineAction → runLineActionTurn → streamAssistantResponse → the router */
  const lineTurn = async (options) => {
    const srv = await startServer(providerHandler(options.plans));
    const app = createApp({server: srv, lang: options.lang || 'en', script: options.script || BIG});
    if(options.before) options.before(app);
    app.ctx.lineSel = options.sel;
    app.ctx.lineOpts = typeof options.opts === 'function' ? options.opts(app) : options.opts; // the fourth argument of the action: the analysis findings of a Fix
    try{
      const running = vm.runInContext('startLineAction(' + JSON.stringify(options.action || 'fix') + ', lineSel, undefined, lineOpts)', app.ctx);
      if(options.during) await options.during(app, srv);
      const outcome = await running;
      return {app, srv, outcome};
    } finally {
      await srv.close();
    }
  };

  await test('fix selection: end to end, the request carries the selection, the answer is written in the lines and the interface is unlocked', async () => {
    const {app, srv, outcome} = await lineTurn({sel: selLines(BIG, 7, 8), plans: [{text: 'Quoted both:\n```bash\n' + SEL_FIX.join('\n') + '\n```\nThe variables are now quoted.', seed: 3, chunk: 9, delayMs: 2}]});
    assert.equal(outcome, 'ok');
    assert.equal(app.editorState.value, withFix(BIG));
    assert.equal(app.editor.doc.done.length, 1);
    assert.equal(app.isStreaming(), false);
    const sent = srv.requests[0].body.messages;
    const content = sent[sent.length - 1].content;
    assert.match(content, /^Fix or improve only lines 8–9 of the script/);
    ok(content.endsWith('Selected fragment (lines 8–9):\n```bash\nmkdir -p "$DEST"\ncp -r $SRC/* "$DEST/"\n```'), 'the selected fragment goes last');
    ok(content.includes('current complete script:\n```bash\n' + BIG + '\n```'), 'with the complete script as context');
    assertAlternation(app.conversation(), 'fix selection');
    const shown = app.chat.children.map(el => el.className);
    assert.equal(shown[0], 'msg user', 'the question is the first thing in the chat');
    ok(shown.includes('inline-code-card'), 'with the card of the applied correction after it');
    assert.deepEqual(toastTexts(app), ['Correction applied in the editor']);
  });

  const FINDINGS = 'L8 [SC2086] Double quote to prevent globbing\nL9:7 [SC2086] Double quote to prevent globbing and word splitting';
  const findingsOpts = app => ({findings: FINDINGS, note: () => vm.runInContext("langText('Analysis: 2 findings', 'Análisis: 2 hallazgos')", app.ctx)});
  const bubbleNote = app => { const found = /<div class="la-question">([^<]*)<\/div>/.exec(app.messages()[0].html); return found && found[1]; };

  await test('fix selection by analysis findings: end to end, the request lists the findings after the fragment, the answer is written in the lines and the bubble shows the note', async () => {
    const {app, srv, outcome} = await lineTurn({sel: selLines(BIG, 7, 8), opts: findingsOpts, plans: [{text: 'Quoted both:\n```bash\n' + SEL_FIX.join('\n') + '\n```\nThe variables are now quoted.', seed: 3, chunk: 9, delayMs: 2}]});
    assert.equal(outcome, 'ok');
    assert.equal(app.editorState.value, withFix(BIG), 'the correction is written in the lines of the findings');
    assert.equal(app.editor.doc.done.length, 1, 'as a single Undo step');
    assert.equal(app.isStreaming(), false);
    const sent = srv.requests[0].body.messages;
    const content = sent[sent.length - 1].content;
    assert.match(content, /^Fix only lines 8–9 of the script \(marked below as "selected fragment"\) according to the analysis findings listed after the fragment, without touching the rest\./);
    ok(content.endsWith('Selected fragment (lines 8–9):\n```bash\nmkdir -p "$DEST"\ncp -r $SRC/* "$DEST/"\n```\n\nAnalysis findings in lines 8–9 (the line numbers are those of the analysed script):\n' + FINDINGS), 'the findings go last, after the selected fragment');
    ok(content.includes('current complete script:\n```bash\n' + BIG + '\n```'), 'with the complete script as context');
    assert.equal(bubbleNote(app), 'Analysis: 2 findings', 'the first thing in the chat names the analysis, not a question');
    assertAlternation(app.conversation(), 'fix selection by findings');
    assert.deepEqual(toastTexts(app), ['Correction applied in the editor']);
  });

  await test('fix selection by analysis findings: end to end in Spanish, the request and the note are in Spanish', async () => {
    const {app, srv, outcome} = await lineTurn({lang: 'es', sel: selLines(BIG, 7, 8), opts: findingsOpts, plans: [{text: 'Ahí va:\n```bash\n' + SEL_FIX.join('\n') + '\n```\nListo.', seed: 3, chunk: 9, delayMs: 2}]});
    assert.equal(outcome, 'ok');
    assert.equal(app.editorState.value, withFix(BIG));
    const sent = srv.requests[0].body.messages;
    const content = sent[sent.length - 1].content;
    assert.match(content, /^Corrige exclusivamente las líneas 8–9 del script \(marcadas abajo como "fragmento seleccionado"\) segun los hallazgos del analisis listados despues del fragmento, sin tocar el resto del script\./);
    ok(content.endsWith('Fragmento seleccionado (líneas 8–9):\n```bash\nmkdir -p "$DEST"\ncp -r $SRC/* "$DEST/"\n```\n\nHallazgos del analisis en las líneas 8–9 (los numeros de linea son los del script analizado):\n' + FINDINGS), 'the findings go last in Spanish too');
    assert.equal(bubbleNote(app), 'Análisis: 2 hallazgos');
    assert.deepEqual(toastTexts(app), ['Corrección aplicada en el editor']);
  });

  await test('fix selection: end to end, Stop in the middle of the answer takes it back and leaves the interface unlocked', async () => {
    const mine = {};
    const {app, outcome} = await lineTurn({
      sel: selLines(TYPED, 7, 8), before: typeSomething(mine),
      plans: [{text: '```bash\n' + SEL_FIX.join('\n') + '\n' + '# padding\n'.repeat(60) + '```\n', seed: 3, chunk: 9, delayMs: 8}],
      during: async (live) => {
        await waitFor(() => live.editorState.value !== TYPED, 'the first corrected line to reach the editor');
        live.stop();
      }
    });
    assert.equal(outcome, 'aborted');
    assert.equal(app.editorState.value, TYPED, 'the selected lines are as they were');
    assert.deepEqual(app.editor.getHistory(), mine.history, 'with the Undo history they had');
    assert.equal(app.isStreaming(), false);
    assert.equal(app.hasAbortController(), false);
    assert.deepEqual(toastTexts(app), ['Generation stopped']);
    assert.deepEqual(cardStates(app), []);
    assertAlternation(app.conversation(), 'fix selection stopped');
  });

  await test('fix selection: end to end, a connection lost in the middle takes the correction back and offers Retry', async () => {
    const mine = {};
    const {app, outcome} = await lineTurn({
      sel: selLines(TYPED, 7, 8), before: typeSomething(mine),
      plans: [{text: '```bash\n' + SEL_FIX.join('\n') + '\n```\n', seed: 3, chunk: 9, delayMs: 2, cutAt: 40, reset: true}]
    });
    assert.equal(outcome, 'error');
    assert.equal(app.editorState.value, TYPED);
    assert.deepEqual(app.editor.getHistory(), mine.history);
    assert.equal(app.isStreaming(), false);
    assert.deepEqual(toastTexts(app), ['Connection error']);
    ok(app.chat.children.some(wrap => wrap.children.some(child => /\bmsg-retry-btn\b/.test(child.className || ''))), 'a Retry button is offered');
  });

  await test('fix selection: end to end, an answer that ends inside the code block applies nothing and offers what arrived as a card', async () => {
    const {app, outcome} = await lineTurn({sel: selLines(BIG, 7, 8), plans: [{text: '```bash\n' + SEL_FIX[0] + '\n' + SEL_FIX[1].slice(0, 10), seed: 3, chunk: 9, delayMs: 2}]});
    assert.equal(outcome, 'ok');
    assert.equal(app.editorState.value, BIG);
    assert.deepEqual(toastTexts(app), ['The answer ended inside the code block, so nothing was applied — review it before applying it']);
    assert.deepEqual(cardStates(app), [{kind: 'suggestion', status: 'pending'}]);
    assertAlternation(app.conversation(), 'fix selection cut');
  });

  await test('fix selection: a failure that skips the router flush still takes the correction back in the turn itself', async () => {
    /* streamAssistantResponse flushes the router before it throws, and that already removes the preview: this stream throws without it,
       so the only thing that can put the lines back is what the turn does in its own catch */
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    app.ctx.lineSel = Object.assign({fullScript: app.editorState.value}, selLines(TYPED, 7, 8));
    app.ctx.halfAnswer = '```bash\n' + SEL_FIX[0] + '\n';
    vm.runInContext('streamAssistantResponse = async (router) => { router.push(halfAnswer); await new Promise(resolve => setTimeout(resolve, 120)); throw new Error("socket hang up"); };', app.ctx);
    const running = vm.runInContext('runLineActionTurn(lineSel, "fix", "")', app.ctx);
    await waitFor(() => app.editorState.value !== TYPED, 'the half correction to reach the editor');
    assert.equal(await running, 'error');
    assert.equal(app.editorState.value, TYPED, 'the selected lines are as they were');
    assert.deepEqual(app.editor.getHistory(), mine.history, 'with the Undo history they had');
    assert.equal(app.isStreaming(), false);
    assert.deepEqual(toastTexts(app), ['Connection error']);
    ok(app.chat.children.some(wrap => wrap.children.some(child => /\bmsg-retry-btn\b/.test(child.className || ''))), 'a Retry button is offered');
  });

  await test('fix selection: end to end in Spanish, the request, the toast and the chat are in Spanish', async () => {
    const {app, srv, outcome} = await lineTurn({lang: 'es', sel: selLines(BIG, 7, 8), plans: [{text: 'Ahí va:\n```bash\n' + SEL_FIX.join('\n') + '\n```\nListo.', seed: 3, chunk: 9, delayMs: 2}]});
    assert.equal(outcome, 'ok');
    assert.equal(app.editorState.value, withFix(BIG));
    assert.deepEqual(toastTexts(app), ['Corrección aplicada en el editor']);
    const sent = srv.requests[0].body.messages;
    const content = sent[sent.length - 1].content;
    assert.match(content, /^Corrige o mejora exclusivamente las líneas 8–9 del script \(marcadas abajo como "fragmento seleccionado"\)/, 'the instruction agrees in number with the lines');
    ok(content.includes('Fragmento seleccionado (líneas 8–9):'), 'the fragment is labelled in Spanish');
  });

  /* Share of lines kept (commitRouterCode): the answer of the chat and the last step of a plan that keep less than a quarter of the script the turn started from
     go to a tab of their own and that script comes back as it was, Undo history included; keepTab never moves */
  covers('scriptKeepShare', 'sameScriptLanguage', 'requestWantsNewScript');
  const planStub = (app, holder) => { app.ctx.planStub = {stepNow: () => holder.step, feed(){}, codeStarted(){}}; vm.runInContext('agenticTurn = planStub', app.ctx); };
  const answerRouter = (app, opts) => { app.ctx.routerOpts = opts || {}; return vm.runInContext('makeRouter(routerOpts)', app.ctx); };
  const fenced = code => '```bash\n' + code + '```\n';

  await test('rewrite share: a plan whose last step keeps less than a quarter of the script puts it in a tab of its own and the script it started from comes back with its Undo history', async () => {
    const mine = {}, plan = {step: 0};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    planStub(app, plan);
    const router = answerRouter(app);
    router.push('Step 1:\n' + fenced(BIG_FIXED) + 'Step 2:\n');
    plan.step = 1;
    router.push(fenced(BIG_REWRITE)); router.flush();
    await delay(80);
    assert.equal(fixCommit(app, router), true);
    const tabs = app.tabs();
    assert.equal(tabs.length, 2, 'the rewrite has a tab of its own');
    assert.equal(tabs[0].text, TYPED, 'the script the plan started from is as it was, not the version of step 1');
    assert.deepEqual(tabs[0].history, mine.history, 'with its Undo history');
    ok(tabs[1].active && !tabs[0].active, 'the new tab is the one in front');
    assert.equal(tabs[1].text, BIG_REWRITE);
    assert.equal(app.editorState.value, BIG_REWRITE);
    assert.equal(router.rewrite.share, 0, 'router.rewrite carries the share for the notice');
  });

  await test('rewrite share: a plan that only changes a few lines stays in the script in front, one tab, no notice', async () => {
    const plan = {step: 0};
    const app = createApp({lang: 'en', script: BIG});
    planStub(app, plan);
    const router = answerRouter(app);
    router.push('Step 1:\n' + fenced(BIG_FIXED) + 'Step 2:\n');
    plan.step = 1;
    router.push(fenced(BIG_FIXED_2)); router.flush();
    await delay(80);
    assert.equal(fixCommit(app, router), true);
    assert.equal(app.tabs().length, 1, 'no tab is opened');
    assert.equal(app.editorState.value, BIG_FIXED_2);
    assert.equal(router.rewrite, undefined);
  });

  for(const inPlace of [false, true]){
    await test(`rewrite share: with keepTab (Fix with AI, actions on a selection) the answer stays in the script in front even if it rewrites all of it (inPlace ${inPlace})`, async () => {
      const app = createApp({lang: 'en', script: BIG});
      const router = answerRouter(app, {keepTab: true, inPlace});
      router.push('Done:\n' + fenced(BIG_REWRITE)); router.flush();
      await delay(80);
      assert.equal(fixCommit(app, router), true);
      assert.equal(app.tabs().length, 1, 'never a tab');
      assert.equal(app.editorState.value, BIG_REWRITE);
      assert.equal(router.rewrite, undefined);
    });
  }

  await test('rewrite share: an answer of the chat that rewrites the script gets a tab of its own and the script it started from comes back with its Undo history', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    const router = answerRouter(app, {request: 'use rsync instead'});
    router.push('Here it is:\n' + fenced(BIG_REWRITE) + 'Done.\n'); router.flush();
    await delay(80);
    assert.equal(fixCommit(app, router), true);
    const tabs = app.tabs();
    assert.equal(tabs.length, 2);
    assert.equal(tabs[0].text, TYPED);
    assert.deepEqual(tabs[0].history, mine.history);
    ok(tabs[1].active);
    assert.equal(tabs[1].text, BIG_REWRITE);
    assert.equal(router.rewrite.share, 0);
  });

  /* Every tab taken: an answer that needs a tab of its own never reaches the editor; its code is shown in the chat as each block closes (showHeldCode) */
  covers('showHeldCode');
  const fillTabs = (app, free) => {
    app.ctx.freeTabs = free || 0;
    vm.runInContext(`(() => {
      ensureScriptTabs();
      const first = scriptTabs.list[0];
      while(scriptTabs.list.length < MAX_ENTRY_TABS - freeTabs) openScriptTab({lang: 'bash', code: 'echo ' + scriptTabs.seq + '\\n'});
      showScriptTab(first);
    })()`, app.ctx);
  };
  const heldCards = app => app.chat.children.filter(el => el.className === 'inline-code-card');
  const heldText = card => card.children[0].textContent;
  const exportedCode = app => JSON.parse(vm.runInContext("JSON.stringify(exportTranscript.filter(entry => entry.kind === 'code'))", app.ctx));

  await test('tabs full: an answer in another language never reaches the editor, its code is a card of the chat when the block closes, and the 12 scripts keep their texts and Undo history', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    fillTabs(app);
    const tabsBefore = app.tabs();
    assert.equal(tabsBefore.length, 12);
    const router = answerRouter(app, {request: 'now the same in python'});
    router.push('Here it is:\n```python\nprint(1)\n');
    await delay(80);
    assert.equal(app.editorState.value, TYPED, 'the code does not reach the editor while it arrives');
    assert.equal(heldCards(app).length, 0, 'the card comes when the block closes');
    router.push('print(2)\n```\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, TYPED);
    const cards = heldCards(app);
    assert.equal(cards.length, 1);
    assert.equal(heldText(cards[0]), 'print(1)\nprint(2)');
    ok(/Copy/.test(cards[0].children[1].children[0].innerHTML), 'with a Copy button');
    assert.equal(fixCommit(app, router), false, 'there is nothing to put in the editor');
    assert.equal(router.held, true);
    assert.equal(router.spawned, null);
    assert.equal(router.rewrite, undefined);
    assert.deepEqual(app.tabs(), tabsBefore, 'the 12 scripts, the one in front and its Undo history are as they were');
    assert.deepEqual(app.tabs()[0].history, mine.history);
    assert.deepEqual(exportedCode(app), [{role: 'assistant', kind: 'code', lang: 'python', code: 'print(1)\nprint(2)'}]);
  });

  await test('tabs full: with one tab free the same answer takes it and nothing is held', async () => {
    const app = createApp({lang: 'en', script: BIG});
    fillTabs(app, 1);
    assert.equal(app.tabs().length, 11);
    const router = answerRouter(app, {request: 'now the same in python'});
    router.push('Here it is:\n```python\nprint(1)\n```\n'); router.flush();
    await delay(80);
    assert.equal(fixCommit(app, router), true);
    const tabs = app.tabs();
    assert.equal(tabs.length, 12);
    ok(tabs[11].active);
    assert.equal(tabs[11].text, 'print(1)\n');
    assert.equal(router.held, false);
    assert.equal(heldCards(app).length, 0);
  });

  await test('tabs full: every block of a held answer goes to the chat, also the one in the language of the script in front', async () => {
    const app = createApp({lang: 'en', script: BIG});
    fillTabs(app);
    const router = answerRouter(app, {request: 'now the same in python'});
    router.push('```python\nprint(1)\n```\nAnd the shell part:\n```bash\necho two\n```\n'); router.flush();
    await delay(80);
    assert.equal(fixCommit(app, router), false);
    assert.equal(app.editorState.value, BIG);
    assert.deepEqual(heldCards(app).map(heldText), ['print(1)', 'echo two']);
    assert.equal(app.tabs().length, 12);
  });

  await test('tabs full: an answer that rewrites the script is shown in the chat, the script comes back with its Undo history and no tab is opened', async () => {
    const mine = {};
    const app = createApp({lang: 'en', script: BIG});
    typeSomething(mine)(app);
    fillTabs(app);
    const tabsBefore = app.tabs();
    const router = answerRouter(app, {request: 'use rsync instead'});
    router.push('Here it is:\n' + fenced(BIG_REWRITE) + 'Done.\n'); router.flush();
    await delay(80);
    assert.equal(app.editorState.value, BIG_REWRITE, 'the live preview shows it until the answer is confirmed');
    assert.equal(fixCommit(app, router), false);
    assert.equal(app.editorState.value, TYPED);
    assert.deepEqual(app.tabs(), tabsBefore);
    assert.equal(router.held, true);
    assert.equal(router.rewrite, undefined);
    assert.equal(heldCards(app).length, 1);
    assert.deepEqual(exportedCode(app), [{role: 'assistant', kind: 'code', lang: 'bash', code: BIG_REWRITE.replace(/\s+$/, '')}]);
  });

  await test('tabs full: a held block cut off before its closing fence is shown as it is and never reaches the editor', async () => {
    const app = createApp({lang: 'en', script: BIG});
    fillTabs(app);
    const router = answerRouter(app, {request: 'now the same in python'});
    router.push('Here it is:\n```python\nprint(1)\n'); router.flush();
    await delay(80);
    assert.equal(router.forcedCodeClose, true);
    assert.equal(fixCommit(app, router), false);
    assert.equal(app.editorState.value, BIG);
    assert.deepEqual(heldCards(app).map(heldText), ['print(1)']);
    assert.equal(app.tabs().length, 12);
  });

  /* The review with every tab taken: a pass that needs a tab of its own writes nothing in the editor (or is taken back when it ends), its script is shown in the chat and the review stops */
  const fullTabs = (holder) => (app) => { typeSomething(holder)(app); fillTabs(app); holder.tabs = app.tabs(); };

  for(const lang of ['en', 'es']){
    await test(`tabs full: a review pass in another language never reaches the editor, its script is shown in the chat and the review stops (${lang})`, async () => {
      const mine = {};
      const early = [];
      const {app, srv} = await scenario({
        lang, script: BIG, settings: {reviewPasses: 2}, plans: [{text: reply(PY, 'python'), seed: 7, chunk: 10, delayMs: 3}, {text: reply(REWRITE_FIXED), seed: 6, chunk: 16, delayMs: 2}],
        before: fullTabs(mine),
        during: async (live) => { await delay(60); early.push(live.editorState.value, live.tabs().length); }
      });
      assert.deepEqual(early, [TYPED, 12], 'while the pass arrives the editor and the tabs are as they were');
      assert.equal(srv.requests.length, 1, 'the review stops: no second pass');
      assert.equal(app.editorState.value, TYPED);
      assert.deepEqual(app.tabs(), mine.tabs, 'the 12 scripts, the one in front and its Undo history are as they were');
      assert.deepEqual(reviewWrites(app), [], 'nothing of the pass was written in the editor');
      const cards = heldCards(app);
      assert.equal(cards.length, 1);
      assert.equal(heldText(cards[0]), PY.replace(/\s+$/, ''));
      assert.deepEqual(exportedCode(app), [{role: 'assistant', kind: 'code', lang: 'python', code: PY.replace(/\s+$/, '')}]);
      const art = artifacts(app);
      const notice = lang === 'en'
        ? /Pass 1 answered in another language and all 12 tabs are taken, so its result was not put in the editor: it is shown above and the script stays as it was\. Close a tab and run the review again\./
        : /El pase 1 respondió en otro lenguaje y las 12 pestañas están ocupadas, así que su resultado no se puso en el editor: se muestra arriba y el script queda como estaba\. Cierra una pestaña y vuelve a ejecutar la revisión\./;
      ok(art.plain.some(text => notice.test(text)), 'the chat says what happened: ' + art.plain.join(' | '));
      assert.equal(art.cards.length, 1);
      const card = readCard(art.cards[0].html);
      assert.equal(card.headline, lang === 'en' ? 'Review stopped: no free tab for the result of pass 1' : 'Revisión detenida: no hay pestaña libre para el resultado del pase 1');
      assert.equal(card.foot, lang === 'en'
        ? 'The editor kept the result of the last applied pass; the script of pass 1 is shown in the chat. Close a tab and run the review again.'
        : 'El editor conservó el resultado del último pase aplicado; el script del pase 1 se muestra en el chat. Cierra una pestaña y vuelve a ejecutar la revisión.');
      assert.equal(art.plain.filter(text => /Maximum of|Límite de/.test(text)).length, 0, 'no pass-limit notice: the review stopped for another reason');
      assert.equal(art.diffs.length, 0);
      assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0, 'no history version for an unapplied script');
      const toast = app.toasts();
      assert.equal(toast.length, 1);
      ok(toast[0].text.startsWith(card.headline + (lang === 'en' ? ' — score ' : ' — puntuación ')) && toast[0].className === 'toast', 'a stop is not announced as success: ' + JSON.stringify(toast));
      assert.equal(app.isStreaming(), false);
      assertAlternation(app.conversation(), 'pass without a tab');
    });
  }

  await test('tabs full: a review pass that rewrites almost the whole script is taken back with its Undo history when it ends and shown in the chat', async () => {
    const mine = {};
    let mid = null;
    const {app, srv} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 2}, plans: [{text: reply(BIG_REWRITE), seed: 5, chunk: 16, delayMs: 2}, {text: reply(REWRITE_FIXED), seed: 6, chunk: 16, delayMs: 2}],
      before: fullTabs(mine),
      during: async (live) => {
        await waitFor(() => live.editorState.value !== TYPED, 'the pass to start writing in the editor');
        mid = live.editorState.value;
      }
    });
    ok(mid !== TYPED && mid !== BIG_REWRITE, 'the pass was written in the editor as it arrived');
    assert.equal(srv.requests.length, 1, 'the review stops: no second pass');
    assert.equal(app.editorState.value, TYPED, 'and taken back when it ended');
    assert.deepEqual(app.tabs(), mine.tabs, 'with the 12 scripts, the one in front and its Undo history as they were');
    assert.deepEqual(app.editor.getHistory(), mine.history);
    assert.deepEqual(heldCards(app).map(heldText), [BIG_REWRITE.replace(/\s+$/, '')]);
    assert.deepEqual(exportedCode(app), [{role: 'assistant', kind: 'code', lang: 'bash', code: BIG_REWRITE.replace(/\s+$/, '')}]);
    const art = artifacts(app);
    ok(art.plain.some(text => /Pass 1 rewrote almost the whole script \(it keeps 0% of its lines\) and all 12 tabs are taken, so its result was not put in the editor/.test(text)), art.plain.join(' | '));
    assert.equal(readCard(art.cards[0].html).headline, 'Review stopped: no free tab for the result of pass 1');
    assert.equal(art.diffs.length, 0);
    assert.equal(app.log.history.filter(h => h[0] === 'version').length, 0);
    assert.equal(app.isStreaming(), false);
    assertAlternation(app.conversation(), 'rewrite without a tab');
  });

  await test('tabs full: with one tab free a review pass in another language takes it and nothing is held', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(PY, 'python'), seed: 7, chunk: 10, delayMs: 2}],
      before: (live) => { typeSomething(mine)(live); fillTabs(live, 1); }
    });
    const tabs = app.tabs();
    assert.equal(tabs.length, 12);
    ok(tabs[11].active && tabs[11].lang === 'python' && tabs[11].text === PY, 'the last free tab holds the result');
    assert.equal(tabs[0].text, TYPED);
    assert.equal(heldCards(app).length, 0);
    ok(artifacts(app).plain.some(text => /Pass 1 answered in another language, so its result is in a new tab/.test(text)));
    assert.equal(artifacts(app).cards.length, 1);
    ok(!/no free tab/.test(readCard(artifacts(app).cards[0].html).headline));
  });

  await test('tabs full: a pass that corrects the script in front is applied as always', async () => {
    const mine = {};
    const {app} = await scenario({
      lang: 'en', script: BIG, settings: {reviewPasses: 1}, plans: [{text: reply(BIG_FIXED), seed: 3, chunk: 12, delayMs: 2}],
      before: fullTabs(mine)
    });
    assert.equal(app.editorState.value, BIG_FIXED);
    assert.equal(app.tabs().length, 12);
    assert.equal(heldCards(app).length, 0);
    ok(app.log.history.some(h => h[0] === 'version' && h[1] === BIG_FIXED), 'kept as a version of the history');
    ok(!artifacts(app).plain.some(text => /tabs are taken/.test(text)));
    ok(!/no free tab/.test(readCard(artifacts(app).cards[0].html).headline));
  });

  /* ------------------------------ wrap-up ------------------------------ */

  if(FILTER){
    /* a filtered run is a subset: no coverage contract, and a filter that matches nothing is an error
       (exit code 3, which mutation_check.py treats as a broken mutation definition) */
    const ran = results.length;
    if(ran === 0){ console.error('E2E_FILTER matched no scenario: ' + process.env.E2E_FILTER); process.exit(3); }
  }

  if(!FILTER) await test('runtime coverage contract: every function marked here is actually invoked', () => {
    const actual = getTestFunctionCoverage();
    const missing = [...covered].filter(name => !actual.has(name));
    if(missing.length) throw new Error('marked functions never invoked: ' + missing.join(', '));
  });

  const failed = results.filter(r => !r.ok);
  for(const r of results){ console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${r.ms} ms)`); if(!r.ok) console.log(r.error); }
  console.log(`\n${results.length - failed.length}/${results.length} review end-to-end tests passed`);
  if(failed.length) process.exitCode = 1;
  /* Keep-alive sockets of the HTTP client and the toast timers of the application would
     otherwise keep the process alive for tens of seconds after the last test. */
  process.exit(failed.length ? 1 : 0);
}

main().catch(error => { console.error(error && error.stack || error); process.exitCode = 1; });
