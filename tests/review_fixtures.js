'use strict';

/* Shared fixtures of the review suites (test_review.js, test_review_e2e.js and
   review_harness.js): a strict markup validator, a browser-faithful fake DOM and a loader
   for the REAL translation layer, which test_browser.js also uses. Nothing here asserts on
   the application by itself. */

const assert = require('node:assert/strict');
const {HTML, vm} = require('./test_helpers');

/* ------------------------------------------------------------------------- */
/* Strict markup validator                                                    */
/* ------------------------------------------------------------------------- */

const STYLE_WIDTH_RE = /^width:(\d{1,3})%$/;
const CLASS_TOKEN_RE = /^[a-z][a-z0-9-]*$/;
const ARIA_NUMBER_RE = /^\d{1,2}$/;
const ALLOWED_ROLES = new Set(['group', 'meter', 'img', 'status']);
const ALLOWED_TAGS = {
  div: new Set(['class', 'style', 'role', 'aria-label', 'aria-hidden', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow', 'aria-valuetext']),
  span: new Set(['class', 'role', 'aria-label', 'aria-hidden']),
  // the diff's «mark in the editor» buttons and their sprite icon (spriteIcon)
  button: new Set(['type', 'class', 'data-hunk', 'title', 'aria-label', 'aria-pressed']),
  svg: new Set(['class', 'aria-hidden', 'focusable']),
  use: new Set(['href'])
};
const ENTITIES = {'&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': '\u00a0'};

function validateAttribute(tag, name, value){
  if(/^on/i.test(name)) throw new Error(`event handler attribute <${tag} ${name}>`);
  if(!ALLOWED_TAGS[tag].has(name)) throw new Error(`attribute not allowed: <${tag} ${name}>`);
  if(name === 'class'){
    const tokens = value.split(/\s+/).filter(Boolean);
    if(!tokens.length || !tokens.every(token => CLASS_TOKEN_RE.test(token))) throw new Error(`bad class value: ${value}`);
  } else if(name === 'style'){
    const m = STYLE_WIDTH_RE.exec(value);
    if(!m || Number(m[1]) > 100) throw new Error(`style other than a 0-100% width: ${value}`);
  } else if(name === 'role'){
    if(!ALLOWED_ROLES.has(value)) throw new Error(`role not allowed: ${value}`);
  } else if(name === 'type'){
    if(value !== 'button') throw new Error(`button type must be "button": ${value}`);
  } else if(name === 'data-hunk'){
    if(!/^(?:all|\d{1,2})$/.test(value)) throw new Error(`bad data-hunk: ${value}`);
  } else if(name === 'aria-pressed'){
    if(value !== 'true' && value !== 'false') throw new Error(`aria-pressed must be true or false: ${value}`);
  } else if(name === 'focusable'){
    if(value !== 'false') throw new Error(`focusable must be "false": ${value}`);
  } else if(name === 'href'){
    if(!/^#i-[a-z0-9-]+$/.test(value)) throw new Error(`href must be a sprite id: ${value}`);
  } else if(name === 'aria-hidden'){
    if(value !== 'true') throw new Error(`aria-hidden must be "true": ${value}`);
  } else if(name === 'aria-valuemin' || name === 'aria-valuemax' || name === 'aria-valuenow'){
    if(!ARIA_NUMBER_RE.test(value)) throw new Error(`non-numeric ${name}: ${value}`);
  }
}

/* Returns a tree {tag, attrs, children}; text nodes are {text}. Throws on any violation. */
function parseMarkup(html){
  const root = {tag: '#root', attrs: {}, children: []};
  const stack = [root];
  const tagRe = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][a-z-]*="[^"<>]*")*)\s*(\/?)>/y;
  const entityRe = /&(?:amp|lt|gt|quot|#39|nbsp);/y;
  const attrRe = /\s+([a-z][a-z-]*)="([^"<>]*)"/g;
  let i = 0;
  let text = '';
  const flush = () => {
    if(text){ stack[stack.length - 1].children.push({text}); text = ''; }
  };
  while(i < html.length){
    const ch = html[i];
    if(ch === '<'){
      tagRe.lastIndex = i;
      const m = tagRe.exec(html);
      if(!m) throw new Error(`malformed tag or unescaped "<" at ${i}: ${JSON.stringify(html.slice(i, i + 40))}`);
      flush();
      const closing = m[1] === '/';
      const tag = m[2];
      const selfClosed = m[4] === '/';
      if(selfClosed && (closing || tag !== 'use')) throw new Error(`self-closing not allowed: <${tag}/>`);
      if(!Object.prototype.hasOwnProperty.call(ALLOWED_TAGS, tag)) throw new Error(`element not allowed: <${tag}>`);
      if(closing){
        if(m[3].trim()) throw new Error(`closing tag with attributes: </${tag}>`);
        const open = stack.pop();
        if(stack.length === 0 || open.tag !== tag) throw new Error(`mismatched closing tag </${tag}>`);
      } else {
        const attrs = Object.create(null);
        let a;
        attrRe.lastIndex = 0;
        while((a = attrRe.exec(m[3]))){
          if(attrs[a[1]] !== undefined) throw new Error(`duplicate attribute ${a[1]}`);
          validateAttribute(tag, a[1], a[2]);
          attrs[a[1]] = a[2];
        }
        const node = {tag, attrs, children: []};
        stack[stack.length - 1].children.push(node);
        if(!selfClosed) stack.push(node);
      }
      i += m[0].length;
    } else if(ch === '>'){
      throw new Error(`unescaped ">" at ${i}`);
    } else if(ch === '&'){
      entityRe.lastIndex = i;
      const m = entityRe.exec(html);
      if(!m) throw new Error(`bare "&" at ${i}: ${JSON.stringify(html.slice(i, i + 20))}`);
      text += ENTITIES[m[0]];
      i += m[0].length;
    } else {
      text += ch;
      i++;
    }
  }
  flush();
  if(stack.length !== 1) throw new Error(`unclosed element <${stack[stack.length - 1].tag}>`);
  return root;
}

function textOf(node){
  return node.text !== undefined ? node.text : node.children.map(textOf).join('');
}
function elementsOf(node){
  return node.children.filter(child => child.tag);
}
function classesOf(node){
  return (node.attrs.class || '').split(/\s+/).filter(Boolean);
}
function countElements(node){
  return elementsOf(node).reduce((sum, child) => sum + 1 + countElements(child), 0);
}
/* Structure signature: tags, class lists and attribute NAMES, never text or values. */
function shapeOf(node){
  if(node.text !== undefined) return '#text';
  const attrs = Object.keys(node.attrs).sort().join(',');
  return `<${node.tag} .${classesOf(node).join('.')} [${attrs}]>` + node.children.map(shapeOf).join('') + `</${node.tag}>`;
}

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* ------------------------------------------------------------------------- */

/* Serializes text the way the HTML spec's fragment serialization does, which is what
   `div.textContent = s; div.innerHTML` returns in a real browser: &, nbsp, < and > only. */
function serializeText(value){
  return String(value).replace(/&/g, '&amp;').replace(/\u00a0/g, '&nbsp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
class FakeEl {
  constructor(tag){
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.className = '';
    this.style = {};
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this._text = '';
    this._html = '';
    this.dataset = {};
    this.classList = {add(){}, remove(){}, toggle(){}, contains(){ return false; }};
  }
  remove(){ this.removed = true; }
  setAttribute(name, value){ this.attributes = Object.assign(this.attributes || {}, {[name]: String(value)}); }
  set textContent(value){ this._text = String(value ?? ''); this._html = serializeText(this._text); }
  get textContent(){ return this._text; }
  set innerHTML(value){ this._html = String(value ?? ''); }
  get innerHTML(){ return this._html; }
  appendChild(child){ this.children.push(child); return child; }
  addEventListener(){}
}
function fakeDocument(){
  return {createElement: tag => new FakeEl(tag), getElementById: () => null};
}

/* Loads the REAL translation layer (dictionaries, tr, langText), not a stub. */
function loadTranslationLayer(ctx){
  const start = HTML.indexOf('const UI_LANG_KEY');
  const endMarker = "function langText(en, es){ return uiLang === 'en' ? en : es; }";
  const end = HTML.indexOf(endMarker);
  assert.ok(start > 0 && end > start, 'translation layer anchors not found in the application');
  vm.runInContext(HTML.slice(start, end + endMarker.length), ctx);
}

function setLang(ctx, lang){ vm.runInContext(`uiLang = ${JSON.stringify(lang)}`, ctx); }


module.exports = {
  parseMarkup, textOf, elementsOf, classesOf, countElements, shapeOf,
  STYLE_WIDTH_RE, serializeText, FakeEl, fakeDocument, loadTranslationLayer, setLang
};
