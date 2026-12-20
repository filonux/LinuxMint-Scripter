#!/usr/bin/env node
'use strict';

/* Iterative-review suite. It covers:
   - the markup the review loop injects into the chat (score card, pass badge, diff),
     parsed by a strict validator in English and Spanish with hostile inputs, and
     addMessage(), which must hand it to the chat untouched;
   - the streaming router and the SCORE line, which must not depend on where the
     reply is split into fragments, or invent a score when it is cut off;
   - the token budget of one pass: arithmetic, thresholds, fallbacks and notices.

   The validator is deliberately stricter than a browser: it rejects unknown tags
   and attributes, unescaped "<", ">" and "&", comments and mismatched tags, so
   any text that is not properly escaped shows up as a failure instead of being
   silently repaired by a tolerant HTML parser. */

const assert = require('node:assert/strict');
const {
  HTML,
  vm,
  makeContext,
  runFunctions,
  runClass,
  getTestFunctionCoverage,
  resetTestFunctionCoverage
} = require('./test_helpers');

const {
  parseMarkup, textOf, elementsOf, classesOf, countElements, shapeOf,
  STYLE_WIDTH_RE, FakeEl, fakeDocument, loadTranslationLayer, setLang
} = require('./review_fixtures');

const results = [];
const covered = new Set();
function covers(...names){ names.forEach(name => covered.add(name)); }
async function test(name, fn){
  try{ await fn(); results.push({ok:true, name}); }
  catch(error){ results.push({ok:false, name, error:String(error && error.stack || error)}); }
}
function ok(condition, message){ assert.equal(Boolean(condition), true, message); }

function makeCardContext(){
  const ctx = makeContext({document: fakeDocument()});
  loadTranslationLayer(ctx);
  runFunctions(ctx, ['escapeHtml', 'scoreTierClass', 'normalizeReviewScore', 'computeReviewScores', 'normalizeForCompare', 'diffLinesLCS', 'diffHunks', 'buildDiffHtml', 'buildReviewScoreCardHtml', 'buildReviewPassBadgeHtml']);
  covers('escapeHtml', 'scoreTierClass', 'normalizeReviewScore', 'computeReviewScores', 'normalizeForCompare', 'diffLinesLCS', 'diffHunks', 'buildDiffHtml', 'buildReviewScoreCardHtml', 'buildReviewPassBadgeHtml');
  return ctx;
}

function renderCard(ctx, scores, scan, meta){
  ctx.__scores = scores; ctx.__scan = scan; ctx.__meta = meta;
  return vm.runInContext('buildReviewScoreCardHtml(__scores, __scan, __meta)', ctx);
}

const NO_ISSUES = {dangerMatches: [], syntaxIssues: []};
const EXPECTED_LABELS = {
  en: ['Mint correctness', 'Security', 'Robustness', 'Style'],
  es: ['Corrección Mint', 'Seguridad', 'Robustez', 'Estilo']
};

/* Reads the card tree into plain data and asserts its exact shape on the way. */
function readCard(html){
  const tree = parseMarkup(html);
  assert.equal(tree.children.length, 1, 'the card must be a single root element');
  const card = tree.children[0];
  assert.deepEqual(classesOf(card), ['review-score']);
  assert.equal(card.attrs.role, 'group', 'the card must be a named group');
  ok(card.attrs['aria-label'] && card.attrs['aria-label'].length > 5, 'the card group needs an accessible name');
  const [head, cats, foot, ...extra] = elementsOf(card);
  assert.equal(extra.length, 0, 'unexpected extra elements in the card');
  assert.deepEqual(classesOf(head), ['review-score-head']);
  assert.deepEqual(classesOf(cats), ['review-score-cats']);
  assert.deepEqual(classesOf(foot), ['review-score-foot']);
  const [grade, headline] = elementsOf(head);
  assert.equal(classesOf(grade)[0], 'review-score-grade');
  assert.equal(grade.attrs.role, 'img', 'the grade must be exposed as one labelled image');
  ok(/\d\.\d/.test(grade.attrs['aria-label'] || ''), 'the grade label must carry the number');
  assert.deepEqual(classesOf(headline), ['review-score-headline']);
  const rows = elementsOf(cats).map(row => {
    assert.equal(classesOf(row)[0], 'review-score-cat');
    const [label, bar, val] = elementsOf(row);
    assert.deepEqual(classesOf(label), ['label']);
    assert.deepEqual(classesOf(bar), ['review-score-bar']);
    assert.equal(bar.attrs['aria-hidden'], 'true', 'the bar is decorative: the number is already text beside it');
    assert.equal(label.attrs['aria-hidden'], undefined, 'the label text must stay readable');
    assert.equal(val.attrs['aria-hidden'], undefined, 'the value text must stay readable');
    assert.deepEqual(classesOf(val), ['val']);
    const fill = elementsOf(bar);
    assert.equal(fill.length, 1, 'the bar must hold exactly one fill element');
    return {
      label: textOf(label),
      width: Number(STYLE_WIDTH_RE.exec(fill[0].attrs.style)[1]),
      val: textOf(val),
      tier: classesOf(row).slice(1)
    };
  });
  return {tree, card, gradeLabel: grade.attrs['aria-label'], grade: textOf(grade), gradeClasses: classesOf(grade), headline: textOf(headline), foot: textOf(foot), rows};
}

const HOSTILE_TEXTS = [
  '<img src=x onerror=alert(1)>',
  '"><script>alert(1)</script>',
  "'; DROP TABLE scores; --",
  '&lt;b&gt;already escaped&amp;',
  '</div></div><div class="review-score">spoofed card',
  '<svg/onload=alert(1)>',
  '<!-- comment --><b>bold</b>',
  '&#x3C;script&#x3E; &#60; &',
  'javascript:alert(1)',
  '${7*7} {{7*7}} `tick`',
  '\u202e right-to-left override \u200b zero width',
  'a\u00a0b non-breaking space',
  '<'.repeat(200) + '>'.repeat(200),
  'x'.repeat(6000)
];

async function main(){
  resetTestFunctionCoverage();
  const ctx = makeCardContext();

  /* ------------------------ score card ------------------------ */

  await test('score card renders as well-formed, allowlisted markup in English and Spanish with the same structure', () => {
    const shapes = {};
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      const html = renderCard(ctx, {mint: 9, seguridad: 7, robustez: 5, estilo: 3}, NO_ISSUES, {headline: 'Review completed in 2 passes', foot: 'Model self-assessment.'});
      const card = readCard(html);
      assert.deepEqual(card.rows.map(row => row.label), EXPECTED_LABELS[lang], `category labels in ${lang}`);
      assert.deepEqual(card.rows.map(row => row.width), [90, 70, 50, 30]);
      assert.deepEqual(card.rows.map(row => row.val), ['9/10', '7/10', '5/10', '3/10']);
      assert.deepEqual(card.rows.map(row => row.tier), [[], ['warn'], ['warn'], ['bad']]);
      assert.equal(card.grade, '6.0');
      assert.deepEqual(card.gradeClasses, ['review-score-grade', 'warn']);
      assert.equal(card.headline, 'Review completed in 2 passes');
      shapes[lang] = shapeOf(card.tree);
    }
    assert.equal(shapes.en, shapes.es, 'English and Spanish renderings must differ only in text');
  });

  await test('English rendering contains no Spanish card labels and Spanish rendering no English ones', () => {
    setLang(ctx, 'en');
    const en = textOf(readCard(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, {dangerMatches: [{}], syntaxIssues: [{}]}, {headline: 'h', foot: 'f'})).tree);
    ok(!/Corrección|Seguridad|Robustez|Estilo|patrón|aviso|editor todavía/i.test(en), 'Spanish residue in the English card: ' + en);
    setLang(ctx, 'es');
    const es = textOf(readCard(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, {dangerMatches: [{}], syntaxIssues: [{}]}, {headline: 'h', foot: 'f'})).tree);
    ok(!/Mint correctness|Security|Robustness|Style|unresolved|still flags/.test(es), 'English residue in the Spanish card: ' + es);
    ok(/El editor todavía señala 1 patrón de riesgo y 1 aviso de sintaxis/.test(es), 'Spanish cap notice missing or malformed: ' + es);
  });

  await test('score sweep: widths, labels, tiers, caps and the average hold for every combination', () => {
    const values = [0, 3, 5, 7, 8, 10];
    let combos = 0;
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      for(const danger of [0, 1, 3]) for(const syntax of [0, 2]){
        for(const m of values) for(const s of values) for(const r of [0, 6, 10]) for(const st of [1, 9]){
          const scan = {dangerMatches: Array.from({length: danger}, () => ({})), syntaxIssues: Array.from({length: syntax}, () => ({}))};
          const card = readCard(renderCard(ctx, {mint: m, seguridad: s, robustez: r, estilo: st}, scan, {headline: 'h', foot: 'f'}));
          const expected = [m, danger ? Math.min(s, 5) : s, syntax ? Math.min(r, 6) : r, st];
          assert.deepEqual(card.rows.map(row => row.width), expected.map(v => v * 10));
          assert.deepEqual(card.rows.map(row => row.val), expected.map(v => v + '/10'));
          card.rows.forEach((row, index) => {
            const v = expected[index];
            const tier = v >= 8 ? [] : v >= 5 ? ['warn'] : ['bad'];
            assert.deepEqual(row.tier, tier, `tier of ${v}`);
          });
          const avg = expected.reduce((a, b) => a + b, 0) / 4;
          assert.equal(card.grade, avg.toFixed(1));
          assert.equal(card.gradeClasses[1], avg >= 8 ? 'good' : avg >= 5 ? 'warn' : 'bad');
          combos++;
        }
      }
    }
    ok(combos > 2000, 'sweep too small: ' + combos);
  });

  await test('the cap notice names exactly the pending findings, singular and plural, in English', () => {
    setLang(ctx, 'en');
    const one = readCard(renderCard(ctx, {mint: 9, seguridad: 9, robustez: 9, estilo: 9}, {dangerMatches: [{}], syntaxIssues: []}, {headline: 'h', foot: 'base.'})).foot;
    const many = readCard(renderCard(ctx, {mint: 9, seguridad: 9, robustez: 9, estilo: 9}, {dangerMatches: [{}, {}], syntaxIssues: [{}, {}, {}]}, {headline: 'h', foot: 'base.'})).foot;
    const none = readCard(renderCard(ctx, {mint: 9, seguridad: 9, robustez: 9, estilo: 9}, NO_ISSUES, {headline: 'h', foot: 'base.'})).foot;
    ok(one.includes('1 risk pattern') && !one.includes('syntax'), one);
    ok(many.includes('2 risk patterns and 3 syntax warnings'), many);
    assert.equal(none, 'base.');
  });

  await test('hostile headline and foot text stay inert: same element count as a benign card and the text round-trips', () => {
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      const baseline = countElements(readCard(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, NO_ISSUES, {headline: 'ok', foot: 'ok'})).tree);
      for(const hostile of HOSTILE_TEXTS){
        const card = readCard(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, {dangerMatches: [{}], syntaxIssues: [{}]}, {headline: hostile, foot: hostile}));
        assert.equal(countElements(card.tree), baseline, 'extra element created by: ' + hostile.slice(0, 40));
        assert.equal(card.headline, hostile, 'headline text altered for: ' + hostile.slice(0, 40));
        ok(card.foot.startsWith(hostile), 'foot text altered for: ' + hostile.slice(0, 40));
      }
    }
  });

  await test('hostile score values are normalised to integers 0-10 and cannot reach the markup', () => {
    setLang(ctx, 'en');
    const hostile = {mint: '<b>x</b>', seguridad: NaN, robustez: Infinity, estilo: '9;background:url(//evil.example)'};
    const card = readCard(renderCard(ctx, hostile, NO_ISSUES, {headline: 'h', foot: 'f'}));
    assert.deepEqual(card.rows.map(row => row.width), [0, 0, 0, 0]);
    assert.deepEqual(card.rows.map(row => row.val), ['0/10', '0/10', '0/10', '0/10']);
    const odd = readCard(renderCard(ctx, {mint: -5, seguridad: 99, robustez: 7.5, estilo: '8'}, NO_ISSUES, {headline: 'h', foot: 'f'}));
    assert.deepEqual(odd.rows.map(row => row.val), ['0/10', '10/10', '8/10', '8/10']);
    const missing = readCard(renderCard(ctx, {}, NO_ISSUES, {headline: 'h', foot: 'f'}));
    assert.deepEqual(missing.rows.map(row => row.val), ['0/10', '0/10', '0/10', '0/10']);
  });

  await test('normalizeReviewScore is total: integers 0-10 for every input type', () => {
    const run = (expr) => vm.runInContext(expr, ctx);
    assert.equal(run('normalizeReviewScore(7.4)'), 7);
    assert.equal(run('normalizeReviewScore("6")'), 6);
    assert.equal(run('normalizeReviewScore(-1)'), 0);
    assert.equal(run('normalizeReviewScore(11)'), 10);
    for(const bad of ['undefined', 'null', 'NaN', 'Infinity', '-Infinity', '({})', '[]', '"abc"', '"<b>"']){
      const out = run(`normalizeReviewScore(${bad})`);
      ok(out === 0 || out === 10 || Number.isInteger(out), `${bad} -> ${out}`);
      ok(out >= 0 && out <= 10, `${bad} out of range`);
    }
  });

  await test('card accessibility: named group, labelled grade matching the visible number, decorative bars, localized', () => {
    const expected = {
      en: {group: 'Review scorecard', grade: n => `Overall score: ${n} out of 10`},
      es: {group: 'Tarjeta de puntuación de la revisión', grade: n => `Puntuación global: ${n} sobre 10`}
    };
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      for(const scores of [{mint: 9, seguridad: 7, robustez: 5, estilo: 3}, {mint: 10, seguridad: 10, robustez: 10, estilo: 10}, {mint: 0, seguridad: 0, robustez: 0, estilo: 1}]){
        const card = readCard(renderCard(ctx, scores, NO_ISSUES, {headline: 'h', foot: 'f'}));
        assert.equal(card.card.attrs['aria-label'], expected[lang].group);
        assert.equal(card.gradeLabel, expected[lang].grade(card.grade), 'the spoken grade must equal the visible one');
        const allAttrs = [];
        (function walk(node){ if(node.tag){ allAttrs.push(...Object.entries(node.attrs)); node.children.forEach(walk); } })(card.tree);
        ok(allAttrs.every(([name, value]) => !/[&<>]/.test(value)), 'attribute values must be plain text');
        ok(!allAttrs.some(([name]) => name === 'id' || name === 'tabindex'), 'the card must add no ids or tab stops');
      }
    }
  });

  await test('card attributes never depend on model-controlled text', () => {
    setLang(ctx, 'en');
    const attrsOf = html => { const out = []; (function walk(node){ if(node.tag){ out.push(node.tag + JSON.stringify(Object.entries(node.attrs))); node.children.forEach(walk); } })(parseMarkup(html)); return out.join('|'); };
    const base = attrsOf(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, NO_ISSUES, {headline: 'ok', foot: 'ok'}));
    for(const hostile of HOSTILE_TEXTS){
      assert.equal(attrsOf(renderCard(ctx, {mint: 8, seguridad: 8, robustez: 8, estilo: 8}, NO_ISSUES, {headline: hostile, foot: hostile})), base, 'attributes changed with: ' + hostile.slice(0, 40));
    }
  });

  await test('computeReviewScores is the single source of the card numbers: caps, average and counts', () => {
    const run = (raw, scan) => { ctx.__raw = raw; ctx.__scan = scan; return JSON.parse(JSON.stringify(vm.runInContext('computeReviewScores(__raw, __scan)', ctx))); };
    const clean = run({mint: 9, seguridad: 9, robustez: 9, estilo: 9}, NO_ISSUES);
    assert.deepEqual(clean.scores, {mint: 9, seguridad: 9, robustez: 9, estilo: 9});
    assert.equal(clean.avg, 9);
    const capped = run({mint: 9, seguridad: 9, robustez: 9, estilo: 9}, {dangerMatches: [{}, {}], syntaxIssues: [{}]});
    assert.deepEqual(capped.scores, {mint: 9, seguridad: 5, robustez: 6, estilo: 9});
    assert.equal(capped.avg, 7.25);
    assert.equal(capped.danger, 2);
    assert.equal(capped.syntax, 1);
    setLang(ctx, 'en');
    ctx.__raw = {mint: 9, seguridad: 9, robustez: 9, estilo: 9}; ctx.__scan = {dangerMatches: [{}, {}], syntaxIssues: [{}]};
    assert.equal(readCard(vm.runInContext('buildReviewScoreCardHtml(__raw, __scan, {headline: "h", foot: "f"})', ctx)).grade, capped.avg.toFixed(1), 'the card and the announcement must show the same number');
  });

  /* ------------------------ pass badge ------------------------ */

  await test('pass badge renders counters and label as inert text in both languages, even with hostile values', () => {
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      for(const hostile of HOSTILE_TEXTS){
        const tree = parseMarkup(vm.runInContext(`buildReviewPassBadgeHtml(2, 3, ${JSON.stringify(hostile)})`, ctx));
        const badge = tree.children[0];
        assert.deepEqual(classesOf(badge), ['review-pass']);
        assert.equal(countElements(badge), 2, 'extra element created by: ' + hostile.slice(0, 40));
        const [n, label] = elementsOf(badge);
        assert.equal(textOf(n), '2');
        assert.equal(textOf(label), (lang === 'en' ? 'pass' : 'pase') + ' 2/3 · ' + hostile);
      }
      const odd = parseMarkup(vm.runInContext('buildReviewPassBadgeHtml("1<img>", "3</div>", "x")', ctx));
      assert.equal(countElements(odd.children[0]), 2);
      assert.equal(textOf(elementsOf(odd.children[0])[0]), '0', 'a non-numeric counter must render as 0');
      const nan = parseMarkup(vm.runInContext('buildReviewPassBadgeHtml(NaN, undefined, "x")', ctx));
      assert.equal(textOf(elementsOf(nan.children[0])[0]), '0');
    }
  });

  /* --------------------------- diff --------------------------- */

  await test('diff markup escapes hostile script lines in both languages and keeps its structure', () => {
    const DIFF_CLASSES = new Set(['msg-diff', 'msg-diff-summary', 'add', 'del', 'msg-diff-hunk', 'msg-diff-hunk-head', 'msg-diff-line', 'ctx', 'msg-diff-more']);
    for(const lang of ['en', 'es']){
      setLang(ctx, lang);
      for(const hostile of HOSTILE_TEXTS.slice(0, 13)){
        ctx.__before = 'echo start\nold line\necho end';
        ctx.__after = 'echo start\n' + hostile + '\necho end';
        const html = vm.runInContext('buildDiffHtml(__before, __after)', ctx);
        const tree = parseMarkup(html);
        const root = tree.children[0];
        assert.deepEqual(classesOf(root), ['msg-diff']);
        const walk = (node) => { elementsOf(node).forEach(child => { classesOf(child).forEach(c => ok(DIFF_CLASSES.has(c), 'unknown diff class ' + c)); walk(child); }); };
        walk(root);
        const lines = [];
        const collect = (node) => { elementsOf(node).forEach(child => { if(classesOf(child).includes('msg-diff-line')) lines.push(textOf(child)); else collect(child); }); };
        collect(root);
        ok(lines.includes('+ ' + hostile), 'added hostile line not rendered verbatim as text: ' + hostile.slice(0, 40));
        ok(lines.includes('- old line'), 'removed line missing');
      }
    }
  });

  /* --------------- addMessage: markup must reach the DOM untouched --------------- */

  const chat = new FakeEl('div');
  const exported = [];
  const chatCtx = makeContext({document: fakeDocument(), chatMessages: chat, settings: {model: 'demo'}, pushExportEntry: (...args) => exported.push(args), renderMarkdownToHtml: text => text});
  loadTranslationLayer(chatCtx);
  runFunctions(chatCtx, ['escapeHtml', 'scoreTierClass', 'normalizeReviewScore', 'computeReviewScores', 'normalizeForCompare', 'diffLinesLCS', 'diffHunks', 'buildDiffHtml', 'buildReviewScoreCardHtml', 'buildReviewPassBadgeHtml', 'splitNoticeGlyph', 'noticeIconHtml','spriteIcon','paintIconText', 'addMessage']);
  covers('addMessage');
  const lastBubble = () => chat.children[chat.children.length - 1].children[1];

  await test('addMessage inserts app-built markup (card, pass badge, diff) verbatim in both languages', () => {
    for(const lang of ['en', 'es']){
      setLang(chatCtx, lang);
      chatCtx.__scan = {dangerMatches: [{}], syntaxIssues: []};
      const card = vm.runInContext('buildReviewScoreCardHtml({mint: 8, seguridad: 7, robustez: 9, estilo: 6}, __scan, {headline: "Review completed in 2 passes", foot: "Model self-assessment."})', chatCtx);
      const badge = vm.runInContext('buildReviewPassBadgeHtml(2, 3, tr("segunda opinión independiente"))', chatCtx);
      chatCtx.__before = 'echo review pass\nold line\necho revisa el pase';
      chatCtx.__after = 'echo review pass\nnew line with review and pass\necho revisa el pase';
      const diff = vm.runInContext('buildDiffHtml(__before, __after)', chatCtx);
      for(const [name, html] of [['card', card], ['badge', badge], ['diff', diff]]){
        chatCtx.__html = html;
        vm.runInContext('addMessage("system", __html, {html: true})', chatCtx);
        assert.equal(lastBubble().innerHTML, html, `${name} markup was altered on its way into the chat (${lang})`);
        parseMarkup(lastBubble().innerHTML);
      }
    }
  });

  await test('Spanish mode keeps every CSS class of the card and the badge (no "review" -> "revisa" rewriting)', () => {
    setLang(chatCtx, 'es');
    chatCtx.__scan = NO_ISSUES;
    chatCtx.__html = vm.runInContext('buildReviewScoreCardHtml({mint: 8, seguridad: 8, robustez: 8, estilo: 8}, __scan, {headline: "h", foot: "f"})', chatCtx) + vm.runInContext('buildReviewPassBadgeHtml(1, 2, "x")', chatCtx);
    vm.runInContext('addMessage("system", __html, {html: true})', chatCtx);
    const classes = new Set();
    parseMarkup(lastBubble().innerHTML).children.forEach(function walk(node){ if(node.tag){ classesOf(node).forEach(c => classes.add(c)); node.children.forEach(walk); } });
    for(const required of ['review-score', 'review-score-head', 'review-score-grade', 'review-score-headline', 'review-score-cats', 'review-score-cat', 'review-score-bar', 'review-score-foot', 'review-pass']){
      ok(classes.has(required), 'missing CSS class in Spanish mode: ' + required);
    }
    ok(![...classes].some(c => /revisa|pase/.test(c)), 'translated class names found: ' + [...classes].join(' '));
  });

  await test('plain system messages are still translated, and the export keeps them', () => {
    setLang(chatCtx, 'en');
    exported.length = 0;
    vm.runInContext('addMessage("system", "Error de conexión")', chatCtx);
    assert.equal(lastBubble().textContent, 'Connection error');
    assert.deepEqual(exported.map(entry => entry[2].text), ['Connection error']);
    setLang(chatCtx, 'es');
    vm.runInContext('addMessage("system", "Connection error")', chatCtx);
    assert.equal(lastBubble().textContent, 'Error de conexión');
  });

  /* ------------- streaming router: the SCORE line split across fragments ------------- */

  const routerCtx = makeContext({});
  runClass(routerCtx, 'StreamRouter');
  runFunctions(routerCtx, ['normalizeForCompare', 'reviewScoreLineRegex', 'parseReviewScoreLine', 'prepareIterativePassCode']);
  covers('normalizeForCompare', 'reviewScoreLineRegex', 'parseReviewScoreLine', 'prepareIterativePassCode');
  const driveRouterRaw = vm.runInContext(`(function(fragments){
    const chat = []; const blocks = []; let active = null;
    const router = new StreamRouter({
      onChat: t => chat.push(t),
      onCodeStart: lang => { active = {lang, code: ''}; },
      onCode: t => { active.code += t; },
      onCodeEnd: () => { blocks.push(active); active = null; }
    });
    fragments.forEach(f => router.push(f));
    router.flush();
    const chatText = chat.join('');
    const lastCode = blocks.length ? blocks[blocks.length - 1].code : '';
    const cleaned = prepareIterativePassCode(router, lastCode, '').code;
    return JSON.stringify({chat: chatText, blocks, forced: router.forcedCodeClose, score: parseReviewScoreLine(fragments.join('')), cleaned});
  })`, routerCtx);
  const driveRouter = fragments => JSON.parse(driveRouterRaw(fragments));

  const SPLIT_RESPONSES = {
    'English, score after the code block': 'Problems found:\n- unquoted variable\n\n```bash\n#!/usr/bin/env bash\necho "$1"\n```\nSCORE: mint=9 security=8 robustness=7 style=10\n',
    'Spanish with accent, score after the code block': 'Se encontró un problema.\n```bash\necho "$1"\n```\nPUNTUACIÓN: mint=9 seguridad=8 robustez=7 estilo=10',
    'no code block, English': 'No relevant issues detected.\nSCORE: mint=10 security=10 robustness=10 style=10',
    'no code block, Spanish': 'REVISION_OK\nPUNTUACIÓN: mint=10 seguridad=10 robustez=10 estilo=10',
    'score line inside the code block': '```bash\necho hi\n# SCORE: mint=8 security=8 robustness=8 style=8\n```\n',
    'commas and /10 suffixes': 'Fixed.\n```python\nprint(1)\n```\nSCORE: mint=8/10, security=9/10, robustness=7/10, style=8/10',
    'two code blocks and a fence without language': 'A\n```\nfirst\n```\nB\n``` bash  \nsecond\n```\nPUNTUACIÓN: mint=1 seguridad=2 robustez=3 estilo=4',
    'inline backticks in the narrative': 'Use `echo` and ``printf`` here.\n```bash\nx=`date`\n```\nSCORE: mint=5 security=5 robustness=5 style=5'
  };

  function mulberry32(seed){
    return function(){
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  /* Cuts `text` at the given sorted positions (by UTF-16 code unit, like a decoded stream). */
  function cutAt(text, positions){
    const out = []; let last = 0;
    for(const pos of positions){ out.push(text.slice(last, pos)); last = pos; }
    out.push(text.slice(last));
    return out;
  }

  await test('router output and score are identical for every 2-way split and every 3-way split of short responses', () => {
    let runs = 0;
    for(const [name, text] of Object.entries(SPLIT_RESPONSES)){
      const reference = driveRouter([text]);
      for(let i = 1; i < text.length; i++){
        assert.deepEqual(driveRouter(cutAt(text, [i])), reference, `${name}: split at ${i}`);
        runs++;
      }
      if(text.length <= 130){
        for(let i = 1; i < text.length; i++) for(let j = i + 1; j < text.length; j++){
          assert.deepEqual(driveRouter(cutAt(text, [i, j])), reference, `${name}: split at ${i},${j}`);
          runs++;
        }
      }
    }
    ok(runs > 5000, 'too few split runs: ' + runs);
  });

  await test('router output and score are identical for character-by-character and seeded random k-way splits', () => {
    const random = mulberry32(20261021);
    for(const [name, text] of Object.entries(SPLIT_RESPONSES)){
      const reference = driveRouter([text]);
      assert.deepEqual(driveRouter(text.split('')), reference, `${name}: one character per fragment`);
      for(let round = 0; round < 300; round++){
        const k = 1 + Math.floor(random() * 12);
        const positions = [...new Set(Array.from({length: k}, () => 1 + Math.floor(random() * (text.length - 1))))].sort((a, b) => a - b);
        assert.deepEqual(driveRouter(cutAt(text, positions)), reference, `${name}: random split ${positions}`);
      }
    }
  });

  await test('the reference routing is correct: chat text, code blocks, language and the parsed score', () => {
    const en = driveRouter([SPLIT_RESPONSES['English, score after the code block']]);
    assert.equal(en.blocks.length, 1);
    assert.equal(en.blocks[0].lang, 'bash');
    assert.equal(en.blocks[0].code, '#!/usr/bin/env bash\necho "$1"\n');
    assert.deepEqual(en.score, {mint: 9, seguridad: 8, robustez: 7, estilo: 10});
    ok(en.chat.includes('SCORE: mint=9 security=8 robustness=7 style=10'), 'the score line must stay in the chat text');
    assert.equal(en.forced, false);
    const es = driveRouter([SPLIT_RESPONSES['Spanish with accent, score after the code block']]);
    assert.deepEqual(es.score, {mint: 9, seguridad: 8, robustez: 7, estilo: 10});
    const inside = driveRouter([SPLIT_RESPONSES['score line inside the code block']]);
    assert.deepEqual(inside.score, {mint: 8, seguridad: 8, robustez: 8, estilo: 8});
    assert.equal(inside.cleaned.trim(), 'echo hi', 'a score line inside the code block must not stay in the script');
    const two = driveRouter([SPLIT_RESPONSES['two code blocks and a fence without language']]);
    assert.deepEqual(two.blocks.map(b => b.lang), ['', 'bash']);
    const inline = driveRouter([SPLIT_RESPONSES['inline backticks in the narrative']]);
    assert.equal(inline.blocks.length, 1);
    ok(inline.chat.includes('`echo`') && inline.chat.includes('``printf``'), 'inline backticks must reach the chat untouched');
  });

  /* Independent oracle: is a code block still open at the end of `prefix`? An opening fence only
     starts a block once its language line is complete (a newline follows it). */
  function codeBlockStillOpen(prefix){
    let inCode = false;
    let from = 0;
    for(;;){
      const fence = prefix.indexOf('```', from);
      if(fence < 0) return inCode;
      if(inCode){ inCode = false; from = fence + 3; continue; }
      const newline = prefix.indexOf('\n', fence + 3);
      if(newline < 0) return false;
      inCode = true;
      from = newline + 1;
    }
  }

  await test('a response cut anywhere (output limit) never invents a score and flags an unfinished code block', () => {
    let cuts = 0;
    for(const [name, text] of Object.entries(SPLIT_RESPONSES)){
      const full = driveRouter([text]);
      for(let cut = 1; cut < text.length; cut++){
        const prefix = text.slice(0, cut);
        const half = Math.ceil(cut / 2);
        const out = driveRouter([prefix.slice(0, half), prefix.slice(half)]);
        assert.equal(out.forced, codeBlockStillOpen(prefix), `${name}: cut at ${cut}`);
        if(!/SCORE|PUNTUACI/i.test(prefix)) assert.equal(out.score, null, `${name}: score found before any score text (cut at ${cut})`);
        if(out.score){
          ok(full.score, `${name}: score invented from a prefix (cut at ${cut})`);
          ['mint', 'seguridad', 'robustez'].forEach(key => assert.equal(out.score[key], full.score[key], `${name}: cut at ${cut} changed ${key}`));
          /* Known ambiguity of any plain-text format: a cut inside the last number ("style=1" of "style=10")
             cannot be told from a real 1. It only happens when the limit hits exactly there. */
          ok(out.score.estilo === full.score.estilo || (full.score.estilo === 10 && out.score.estilo === 1), `${name}: cut at ${cut} changed estilo`);
        }
        cuts++;
      }
    }
    ok(cuts > 500, 'too few cuts exercised: ' + cuts);
  });

  /* ------------------------ per-pass token budget ------------------------ */

  const budgetCtx = makeContext({});
  loadTranslationLayer(budgetCtx);
  for(const name of ['TOKEN_CHARS_PER_TOKEN', 'TOKEN_OVERHEAD_PER_MSG', 'CONTEXT_SAFETY_MARGIN']){
    const m = new RegExp(`const ${name} = \\d+;`).exec(HTML);
    assert.ok(m, `${name} not found in the application`);
    vm.runInContext(m[0], budgetCtx);
  }
  budgetCtx.buildActiveSystemText = () => 's'.repeat(3200);
  runFunctions(budgetCtx, ['approxTokenCount', 'answerRoom', 'buildOtherScriptsNote', 'evaluateReviewPassBudget', 'formatReviewBudgetNotice']);
  covers('approxTokenCount', 'answerRoom', 'buildOtherScriptsNote', 'evaluateReviewPassBudget', 'formatReviewBudgetNotice');
  const budgetOf = (settings, instructionChars, scriptChars) => {
    budgetCtx.settings = settings;
    budgetCtx.__instruction = 'i'.repeat(instructionChars);
    budgetCtx.__script = 'c'.repeat(scriptChars);
    return JSON.parse(JSON.stringify(vm.runInContext('evaluateReviewPassBudget(__instruction, __script)', budgetCtx)));
  };

  await test('budget: the list of the other editor tabs counts with the instruction, in the interface language', () => {
    const rows = [{name: 'backup.sh', lang: 'bash', lines: 12}, {name: 'script.py', lang: 'python', lines: 1}];
    const settings = {contextLimit: 8000, maxTokens: 2048};
    const plain = budgetOf(settings, 4000, 4000);
    const prevLang = vm.runInContext('uiLang', budgetCtx);
    budgetCtx.otherScriptsInfo = () => rows;
    try{
      for(const [lang, en] of [['en', true], ['es', false]]){
        setLang(budgetCtx, lang);
        budgetCtx.__rows = rows;
        const added = vm.runInContext('approxTokenCount(buildOtherScriptsNote(__rows, ' + en + '))', budgetCtx);
        const b = budgetOf(settings, 4000, 4000);
        assert.ok(added > 20, 'the list has weight');
        assert.equal(b.instructionTokens, plain.instructionTokens + added, lang);
        assert.equal(b.required, plain.required + added, lang);
      }
      budgetCtx.otherScriptsInfo = () => [];
      assert.equal(budgetOf(settings, 4000, 4000).required, plain.required, 'no other tab, no change');
    } finally {
      delete budgetCtx.otherScriptsInfo;
      setLang(budgetCtx, prevLang);
    }
  });

  await test('budget arithmetic: system + instruction + room for the rewrite + margin, with exact boundaries', () => {
    const b = budgetOf({contextLimit: 8000, maxTokens: 2048}, 4000, 4000);
    assert.equal(b.systemTokens, 800);
    assert.equal(b.instructionTokens, 1004);
    assert.equal(b.scriptTokens, 1000);
    assert.equal(b.margin, 200);
    assert.equal(b.reserve, 2048, 'the setting is the ceiling of the answer');
    assert.equal(b.room, 1506, 'the pass rewrites the whole script: ceil(1000 * 1.25) + 256');
    assert.equal(b.required, 800 + 1004 + 1506 + 200);
    assert.equal(b.overflow, false);
    assert.equal(b.outputTight, false);
    assert.equal(b.contextTight, false);
    const exact = b.required;
    assert.equal(budgetOf({contextLimit: exact, maxTokens: 2048}, 4000, 4000).overflow, false, 'required == limit still fits');
    assert.equal(budgetOf({contextLimit: exact - 1, maxTokens: 2048}, 4000, 4000).overflow, true, 'one token over the limit must overflow');
  });

  await test('budget: the room kept for the answer is the floor for a short script, grows with the script and stops at the ceiling', () => {
    assert.equal(budgetOf({contextLimit: 8000, maxTokens: 2048}, 100, 400).room, 1024, '100 tokens: the floor');
    assert.equal(budgetOf({contextLimit: 8000, maxTokens: 2048}, 100, 20000).room, 2048, '5000 tokens: the ceiling');
    assert.equal(budgetOf({contextLimit: 8000, maxTokens: 512}, 100, 400).room, 512, 'the floor never exceeds a small ceiling');
  });

  await test('budget: output-tight threshold is 80% of the output reserve and the context-tight threshold 85% of the limit', () => {
    assert.equal(budgetOf({contextLimit: 100000, maxTokens: 1000}, 400, 3200).outputTight, false, 'script of exactly 800 tokens vs a 1000 reserve');
    assert.equal(budgetOf({contextLimit: 100000, maxTokens: 1000}, 400, 3204).outputTight, true, 'script of 801 tokens vs a 1000 reserve');
    const b = budgetOf({contextLimit: 8000, maxTokens: 2048}, 4000, 4000);
    const limitAt85 = b.required / 0.85;
    assert.equal(budgetOf({contextLimit: Math.ceil(limitAt85) + 1, maxTokens: 2048}, 4000, 4000).contextTight, false);
    assert.equal(budgetOf({contextLimit: Math.floor(limitAt85) - 1, maxTokens: 2048}, 4000, 4000).contextTight, true);
  });

  await test('budget: unset, zero or garbage settings fall back to the default context and output sizes and the limit has a floor of 1000', () => {
    const defaultLimit = vm.runInContext('DEFAULT_CONTEXT_LIMIT', budgetCtx), defaultOutput = vm.runInContext('DEFAULT_OUTPUT_TOKENS', budgetCtx);
    for(const settings of [{}, {contextLimit: 0, maxTokens: 0}, {contextLimit: 'abc', maxTokens: null}, {contextLimit: undefined, maxTokens: NaN}]){
      const b = budgetOf(settings, 100, 100);
      assert.equal(b.limit, defaultLimit, JSON.stringify(settings));
      assert.equal(b.reserve, defaultOutput, JSON.stringify(settings));
      assert.equal(b.room, 1024, JSON.stringify(settings));
    }
    assert.equal(budgetOf({contextLimit: 500, maxTokens: 100}, 100, 100).limit, 1000, 'a limit below 1000 is raised to the floor');
  });

  await test('budget: an oversized instruction overflows, and suggestions are rounded up and sufficient', () => {
    const b = budgetOf({contextLimit: 8000, maxTokens: 2048}, 20000, 20000);
    assert.equal(b.overflow, true);
    assert.equal(b.suggestedOutput % 128, 0);
    ok(b.suggestedOutput >= b.scriptTokens * 1.3, 'suggested output limit is too small');
    assert.equal(b.suggestedContext % 1000, 0);
    ok(b.suggestedContext >= b.required * 1.1, 'suggested context limit is too small');
    const fits = budgetOf({contextLimit: b.suggestedContext, maxTokens: 2048}, 20000, 20000);
    assert.equal(fits.overflow, false, 'raising the limit to the suggestion must let the pass through');
  });

  await test('budget notices are localized, carry the real numbers, and never mix languages', () => {
    const b = budgetOf({contextLimit: 8000, maxTokens: 2048}, 20000, 20000);
    budgetCtx.__budget = b;
    for(const kind of ['overflow', 'output', 'context']){
      for(const pass of [1, 2]){
        setLang(budgetCtx, 'en');
        const en = vm.runInContext(`formatReviewBudgetNotice(${JSON.stringify(kind)}, __budget, ${pass})`, budgetCtx);
        setLang(budgetCtx, 'es');
        const es = vm.runInContext(`formatReviewBudgetNotice(${JSON.stringify(kind)}, __budget, ${pass})`, budgetCtx);
        const numbers = kind === 'overflow' ? [b.required, b.limit, b.suggestedContext, b.systemTokens, b.room] : kind === 'output' ? [b.scriptTokens, b.reserve, b.suggestedOutput] : [b.required, b.limit];
        for(const n of numbers){ ok(en.includes(String(n)) && es.includes(String(n)), `${kind}/${pass}: number ${n} missing`); }
        ok(!/Límite|Ajustes|pase|script e|tokens y el|no se/i.test(en.replace(/“Context limit”|“Max output tokens”/g, '')), `Spanish residue in the English notice: ${en}`);
        ok(!/Context limit|Max output|Settings|was not sent|Increase/.test(es), `English residue in the Spanish notice: ${es}`);
        if(kind === 'overflow') ok(en.includes(`Pass ${pass} was not sent`) && es.includes(`No se envió el pase ${pass}`), 'pass number missing from the overflow notice');
      }
    }
    setLang(budgetCtx, 'en');
    ok(vm.runInContext('formatReviewBudgetNotice("overflow", __budget, 1)', budgetCtx).includes('Nothing was changed'));
    ok(vm.runInContext('formatReviewBudgetNotice("overflow", __budget, 2)', budgetCtx).includes('keeps the result of the last completed pass'));
  });

  /* ------------------------- wrap-up -------------------------- */

  await test('runtime coverage contract: every function marked here is actually invoked', () => {
    const actual = getTestFunctionCoverage();
    const missing = [...covered].filter(name => !actual.has(name));
    if(missing.length) throw new Error('marked functions never invoked: ' + missing.join(', '));
  });

  const failed = results.filter(r => !r.ok);
  for(const r of results){ console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`); if(!r.ok) console.log(r.error); }
  console.log(`\n${results.length - failed.length}/${results.length} review tests passed`);
  if(failed.length) process.exitCode = 1;
}

main().catch(error => { console.error(error && error.stack || error); process.exitCode = 1; });
