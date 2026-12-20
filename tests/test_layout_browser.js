#!/usr/bin/env node
'use strict';
// Layout checks in a real Chromium: width of the request-mode buttons, the chat | editor divider driven with a real mouse and keyboard, and the resizable language and quick-template menus.
// Optional like test_ui_jsdom.js: without playwright-core or a Chromium it prints SKIP and exits 0.
// Needs playwright-core and either CHROMIUM_PATH (a Chromium or Chrome binary) or the npm package @sparticuz/chromium; run it with
// NODE_PATH=<folder>/node_modules node tests/test_layout_browser.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP = pathToFileURL(path.join(__dirname, '..', 'script', 'LinuxMint-Scripter.html')).href;
const SPLIT_STORAGE_KEY = 'mintforge_split_v1';

async function launch() {
  let chromium;
  try { ({ chromium } = require('playwright-core')); } catch (_e) { return null; }
  let executablePath = process.env.CHROMIUM_PATH || '';
  if (!executablePath) {
    try { const pkg = require('@sparticuz/chromium'); executablePath = await (pkg.default || pkg).executablePath(); } catch (_e) { return null; }
  }
  return chromium.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--force-device-scale-factor=1'] });
}

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; } catch (e) { failed++; console.log('FAIL  ' + name + '\n  ' + String(e && e.message).split('\n').slice(0, 4).join('\n  ')); }
}
const panelSize = (page, id, axis) => page.evaluate(([panel, key]) => Math.round(document.getElementById(panel).getBoundingClientRect()[key]), [id, axis]);

(async () => {
  const browser = await launch();
  if (!browser) { console.log('SKIP: needs playwright-core and a Chromium (CHROMIUM_PATH or @sparticuz/chromium)'); process.exit(0); }
  const open = async (width, height) => { const page = await browser.newPage({ viewport: { width, height } }); await page.goto(APP); await page.waitForSelector('#paneSplitter'); return page; };

  await test('the mode buttons: Compare is as wide as its text, Skills has room and no label is clipped or leaves its row (EN and ES)', async () => {
    const page = await open(1440, 900);
    for (const lang of ['en', 'es']) {
      if (lang === 'es') await page.click('text=ES');
      for (const width of [1920, 1440, 1280, 1100, 920, 760, 700, 600, 500]) {
        await page.setViewportSize({ width, height: 900 });
        const r = await page.evaluate(() => {
          const row = document.querySelector('.opt-modes').getBoundingClientRect();
          const box = (selector) => {
            const el = document.querySelector(selector), rect = el.getBoundingClientRect(), label = el.querySelector('.opt-label');
            return { w: rect.width, inside: rect.left >= row.left - 1 && rect.right <= row.right + 1, clipped: !!label && getComputedStyle(label).display !== 'none' && label.scrollWidth > label.clientWidth + 1 };
          };
          return { agentic: box('#agenticToggleWrap'), skills: box('#btnSkills'), compare: box('#btnCompare'), verify: box('#verifyToggleWrap'), terminal: box('#terminalToggleWrap') };
        });
        for (const [name, b] of Object.entries(r)) {
          assert.ok(!b.clipped, `${lang} ${width}: the label of ${name} is clipped`);
          assert.ok(b.inside, `${lang} ${width}: ${name} leaves its row`);
        }
        assert.ok(r.compare.w <= 100, `${lang} ${width}: Compare is ${Math.round(r.compare.w)} px wide`);
        assert.ok(r.skills.w >= 90, `${lang} ${width}: Skills is only ${Math.round(r.skills.w)} px wide`);
        if (width === 1440) assert.ok(r.skills.w >= 125, `${lang} 1440: Skills is only ${Math.round(r.skills.w)} px wide and did not take the width Compare left`);
      }
    }
    await page.close();
  });

  await test('the divider: a mouse drag moves it, the floors hold, it is remembered across a reload and a double click resets it', async () => {
    const page = await open(1440, 900);
    const chat = () => panelSize(page, 'chatPanel', 'width'), editor = () => panelSize(page, 'editorPanel', 'width');
    const center = async () => { const b = await page.locator('#paneSplitter').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    assert.ok(Math.abs(await chat() - 720) <= 2, 'starts in the middle');
    let c = await center();
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(1000, c.y, { steps: 12 }); await page.mouse.up();
    assert.ok(Math.abs(await chat() - 1000) <= 3, `a drag to x=1000 leaves the chat at ${await chat()} px`);
    c = await center();
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(1435, c.y, { steps: 8 }); await page.mouse.up();
    assert.ok(await editor() >= 319, `the editor keeps its floor (${await editor()} px)`);
    c = await center();
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(5, c.y, { steps: 8 }); await page.mouse.up();
    assert.ok(await chat() >= 339, `the chat keeps its floor (${await chat()} px)`);
    c = await center();
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(900, c.y, { steps: 6 }); await page.mouse.up();
    const saved = await chat();
    await page.reload(); await page.waitForSelector('#paneSplitter');
    assert.ok(Math.abs(await chat() - saved) <= 2, `after a reload the chat is ${await chat()} px and not ${saved}`);
    await page.dblclick('#paneSplitter');
    assert.ok(Math.abs(await chat() - 720) <= 2, `a double click goes back to the middle (${await chat()} px)`);
    assert.equal(await page.evaluate(() => document.querySelector('.main').style.gridTemplateColumns), '', 'the inline tracks are removed');
    await page.close();
  });

  await test('the divider: keyboard (arrows, Shift, Home, End, Enter) and the focus ring', async () => {
    const page = await open(1440, 900);
    const chat = () => panelSize(page, 'chatPanel', 'width');
    await page.focus('#paneSplitter');
    const start = await chat();
    await page.keyboard.press('ArrowRight');
    const step = (await chat()) - start;
    assert.ok(step >= 20 && step <= 40, `an arrow moves the divider by ${step} px (2 % of the width)`);
    await page.keyboard.press('Shift+ArrowLeft');
    assert.ok((await chat()) < start, 'Shift + arrow moves 10 %');
    await page.keyboard.press('Home'); assert.ok(Math.abs(await chat() - 340) <= 2, `Home gives the chat floor (${await chat()} px)`);
    await page.keyboard.press('End'); assert.ok((await panelSize(page, 'editorPanel', 'width')) >= 319, 'End keeps the editor floor');
    await page.keyboard.press('Enter'); assert.ok(Math.abs(await chat() - 720) <= 2, 'Enter resets');
    assert.equal(await page.evaluate(() => document.getElementById('paneSplitter').getAttribute('aria-valuenow')), '50');
    await page.close();
  });

  await test('the divider: stacked below 920 px it is horizontal and a vertical drag moves it (it needs height: the floors of both panels take about 720 px)', async () => {
    const page = await open(800, 1300);
    const chat = () => panelSize(page, 'chatPanel', 'height');
    assert.equal(await page.evaluate(() => document.getElementById('paneSplitter').getAttribute('aria-orientation')), 'horizontal');
    const before = await chat();
    const b = await page.locator('#paneSplitter').boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 120, { steps: 10 }); await page.mouse.up();
    const after = await chat();
    assert.ok(after > before + 60, `a drag down gives the chat ${after} px (it had ${before})`);
    await page.close();
  });

  await test('the divider: a drag does not stall the page (frame gaps stay short)', async () => {
    const page = await open(1440, 900);
    await page.evaluate(() => { window.__gaps = []; let last = performance.now(); (function tick(now) { window.__gaps.push(now - last); last = now; requestAnimationFrame(tick); })(last); });
    const b = await page.locator('#paneSplitter').boundingBox();
    await page.mouse.move(b.x + 0.5, b.y + 100); await page.mouse.down();
    for (let i = 0; i < 80; i++) await page.mouse.move(b.x + 0.5 + Math.round(100 * Math.sin(i / 8)), b.y + 100);
    await page.mouse.up();
    const gaps = (await page.evaluate(() => window.__gaps)).slice(2).sort((x, y) => x - y);
    const p95 = gaps[Math.floor(gaps.length * 0.95)], max = gaps[gaps.length - 1];
    assert.ok(max < 400, `the longest frame took ${Math.round(max)} ms (p95 ${Math.round(p95)} ms)`);
    console.log(`  info: ${gaps.length} frames during the drag, p95 ${Math.round(p95)} ms, longest ${Math.round(max)} ms`);
    await page.close();
  });

  // ---- The language and quick-template menus: the person sets their size and the window may change under them ----
  const rectOf = (page, selector) => page.evaluate((sel) => { const e = document.querySelector(sel), r = e.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height), hidden: !!e.hidden }; }, selector);
  const inside = (r, width, height) => r.l >= 0 && r.t >= 0 && r.r <= width && r.b <= height;
  const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const MENUS = [['langSelect', 'language'], ['templateSelect', 'quick templates']];

  await test('the language and quick-template menus: the grip resizes them, a smaller window trims them without closing and a larger one gives the chosen size back, Ctrl + arrows and a double click reset', async () => {
    const page = await open(1280, 800);
    for (const [id, name] of MENUS) {
      const menu = `#${id}Menu`, grip = `.tsel-for-${id} .tsel-grip`;
      assert.equal((await rectOf(page, grip)).hidden, true, `${name}: no grip while the menu is closed`);
      await page.click(`#${id}Btn`);
      const natural = await rectOf(page, menu), g = await rectOf(page, grip);
      assert.ok(!g.hidden && g.w >= 16, `${name}: the grip shows with the menu`);
      assert.ok(inside(g, 1280, 800) && g.l >= natural.r - 40 && g.l < natural.r, `${name}: the grip sits in the right corner of the menu`);
      const up = await page.evaluate((sel) => document.querySelector(sel).classList.contains('up'), menu);
      assert.ok(up ? g.t <= natural.t + 6 : g.b >= natural.b - 6, `${name}: the grip is at the corner far from the button`);
      // a drag of 60 px to the right widens it by 60 and the menu stays open
      await page.mouse.move(g.l + g.w / 2, g.t + g.h / 2); await page.mouse.down(); await page.mouse.move(g.l + g.w / 2 + 60, g.t + g.h / 2, { steps: 8 }); await page.mouse.up();
      const wide = await rectOf(page, menu);
      assert.ok(!wide.hidden, `${name}: releasing the grip outside the menu does not close it`);
      assert.ok(Math.abs(wide.w - natural.w - 60) <= 2 && wide.h === natural.h, `${name}: ${natural.w}×${natural.h} became ${wide.w}×${wide.h} after a drag of 60 px`);
      // a smaller window trims it and keeps it open; a larger one brings back the size that was chosen
      await page.setViewportSize({ width: 700, height: 600 }); await settle(page);
      const small = await rectOf(page, menu);
      assert.ok(!small.hidden && inside(small, 700, 600), `${name}: at 700×600 the menu stays open and inside the window (${JSON.stringify(small)})`);
      assert.ok(small.h < wide.h, `${name}: it is trimmed to the room there is (${small.h} < ${wide.h})`);
      assert.ok(inside(await rectOf(page, grip), 700, 600), `${name}: the grip follows the corner`);
      await page.setViewportSize({ width: 1280, height: 800 }); await settle(page);
      const back = await rectOf(page, menu);
      assert.deepEqual([back.w, back.h], [wide.w, wide.h], `${name}: the chosen size comes back when the window grows`);
      // the keyboard: Ctrl + arrow keys, Shift for bigger steps, Ctrl + Enter for the natural size
      await page.focus(menu);
      await page.keyboard.press('Control+ArrowRight'); const k1 = await rectOf(page, menu);
      await page.keyboard.press('Control+Shift+ArrowRight'); const k2 = await rectOf(page, menu);
      await page.keyboard.press('Control+ArrowLeft'); const k3 = await rectOf(page, menu);
      assert.deepEqual([k1.w - back.w, k2.w - k1.w, k3.w - k2.w], [24, 96, -24], `${name}: Ctrl + Right adds 24 px, with Shift 96, Ctrl + Left takes 24`);
      await page.keyboard.press('Control+Enter');
      const reset = await rectOf(page, menu);
      assert.deepEqual([reset.w, reset.h], [natural.w, natural.h], `${name}: Ctrl + Enter goes back to the natural size`);
      assert.ok(!reset.hidden && (await page.evaluate(() => document.activeElement.id)) === `${id}Menu`, `${name}: it stays open with the focus in the list`);
      // a double click on the grip does the same
      await page.keyboard.press('Control+ArrowRight');
      const g2 = await rectOf(page, grip); await page.mouse.dblclick(g2.l + g2.w / 2, g2.t + g2.h / 2);
      const dbl = await rectOf(page, menu);
      assert.deepEqual([dbl.w, dbl.h], [natural.w, natural.h], `${name}: a double click on the grip goes back to the natural size`);
      await page.keyboard.press('Escape');
      assert.equal((await rectOf(page, menu)).hidden && (await rectOf(page, grip)).hidden, true, `${name}: Escape closes the menu and hides the grip`);
    }
    await page.close();
  });

  await test('the language and quick-template menus fit the window at 390×740, 1280×560 and 820×700, upwards or downwards, even when dragged far past its edge', async () => {
    const page = await open(1280, 800);
    for (const [width, height] of [[390, 740], [1280, 560], [820, 700]]) {
      await page.setViewportSize({ width, height }); await settle(page);
      for (const [id, name] of MENUS) {
        await page.click(`#${id}Btn`);
        const g = await rectOf(page, `.tsel-for-${id} .tsel-grip`), up = await page.evaluate((sel) => document.querySelector(sel).classList.contains('up'), `#${id}Menu`);
        await page.mouse.move(g.l + g.w / 2, g.t + g.h / 2); await page.mouse.down();
        await page.mouse.move(width - 1, Math.max(1, Math.min(height - 1, g.t + g.h / 2 + (up ? -900 : 900))), { steps: 6 }); await page.mouse.up();
        const m = await rectOf(page, `#${id}Menu`);
        assert.ok(!m.hidden && inside(m, width, height), `${name} at ${width}×${height} (${up ? 'up' : 'down'}): ${JSON.stringify(m)}`);
        assert.ok(inside(await rectOf(page, `.tsel-for-${id} .tsel-grip`), width, height), `${name} at ${width}×${height}: the grip is inside the window`);
        await page.keyboard.press('Escape');
      }
    }
    await page.close();
  });

  await test('an open menu stays open and in place when the chat | editor divider moves under it, and the other menus have no grip', async () => {
    const page = await open(1280, 800);
    await page.click('#langSelectBtn');
    const before = await rectOf(page, '#langSelectBtn');
    await page.focus('#paneSplitter'); await page.keyboard.press('Home'); await settle(page);
    const after = await rectOf(page, '#langSelectBtn'), menu = await rectOf(page, '#langSelectMenu');
    assert.notDeepEqual([before.l, before.w], [after.l, after.w], 'the divider moved the button');
    assert.ok(!menu.hidden && inside(menu, 1280, 800), `the menu is open and inside the window (${JSON.stringify(menu)})`);
    assert.ok(Math.abs(menu.l - after.l) <= 1 || menu.r === 1272, 'it is anchored to its button');
    assert.ok(menu.b <= after.t || menu.t >= after.b, 'it does not cover its button');
    const grips = await page.evaluate(() => Array.from(document.querySelectorAll('.tsel')).filter((w) => w.querySelector('.tsel-grip')).map((w) => w.className.split(' ')[1]));
    assert.deepEqual(grips, ['tsel-for-langSelect', 'tsel-for-templateSelect'], 'only the language and template menus can be resized');
    await page.close();
  });

  await browser.close();
  console.log(failed ? `\nFAIL layout_browser: ${passed} passed, ${failed} failed` : `\nPASS layout_browser: ${passed}/${passed} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL layout_browser:', e && e.stack || e); process.exit(1); });
