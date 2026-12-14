/**
 * 最小 DOM 桩件：只实现 core.js 用到的 API，供 node 单元测试使用。
 *
 * 支持的选择器子集：tag / #id / .class / [attr] / [attr="value"] /
 * 以及它们的简单组合（如 input[type="radio"]、textarea[name="zgpj"]）。
 */
'use strict';

const EventCtor = class Event {
  constructor(type, init) {
    this.type = type;
    this.bubbles = !!(init && init.bubbles);
    this.cancelable = !!(init && init.cancelable);
    this.target = null;
    this.defaultPrevented = false;
  }
  preventDefault() { this.defaultPrevented = true; }
};

const MouseEventCtor = class MouseEvent extends EventCtor {
  constructor(type, init) {
    super(type, init);
    this.clientX = (init && init.clientX) || 0;
    this.clientY = (init && init.clientY) || 0;
  }
};

class Element {
  constructor(tagName, doc) {
    this.tagName = String(tagName || 'div').toUpperCase();
    this.ownerDocument = doc || null;
    this.childNodes = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.classList = makeClassList(this);
    this._listeners = {};
    this._checked = false;
    this._value = '';
    this._text = '';
    this.id = '';
    this.name = '';
    this.disabled = false;
    this.type = '';
  }

  get value() { return this._value; }
  set value(v) { this._value = String(v); }

  get checked() { return this._checked; }
  set checked(v) { this._checked = !!v; }

  get textContent() {
    if (this._text) return this._text;
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v) { this._text = String(v); this.childNodes = []; }

  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'id') this.id = String(value);
    if (name === 'name') this.name = String(value);
    if (name === 'value') this._value = String(value);
    if (name === 'disabled') this.disabled = true;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }
  removeAttribute(name) { delete this.attributes[name]; }

  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners[type] || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatchEvent(evt) {
    evt.target = evt.target || this;
    const run = (node) => {
      (node._listeners[evt.type] || []).slice().forEach((fn) => fn.call(node, evt));
      if (typeof node['on' + evt.type] === 'function') node['on' + evt.type](evt);
    };
    run(this);
    if (evt.bubbles && this.parentNode) {
      let p = this.parentNode;
      while (p) { run(p); p = p.parentNode; }
    }
    return !evt.defaultPrevented;
  }

  closest(selector) {
    const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
    let node = this;
    while (node) {
      if (parts.some((p) => matches(node, p))) return node;
      node = node.parentNode;
    }
    return null;
  }

  querySelectorAll(selector) {
    const parts = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
    const out = [];
    const walk = (node) => {
      node.childNodes.forEach((child) => {
        if (parts.some((p) => matchesSelector(child, p))) out.push(child);
        walk(child);
      });
    };
    walk(this);
    return out;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class TextNode {
  constructor(text) { this._text = String(text); this.childNodes = []; this.parentNode = null; }
  get textContent() { return this._text; }
  get innerText() { return this._text; }
}

function makeClassList(el) {
  const list = {
    add(...names) {
      const cur = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => cur.add(n));
      el.setAttribute('class', Array.from(cur).join(' '));
    },
    remove(...names) {
      const cur = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean));
      names.forEach((n) => cur.delete(n));
      el.setAttribute('class', Array.from(cur).join(' '));
    },
    contains(name) {
      return (el.getAttribute('class') || '').split(/\s+/).includes(name);
    }
  };
  return list;
}

/** 把 "tag#id.class[attr=\"v\"]" 拆成结构。 */
function parseSimple(sel) {
  const info = { tag: '', id: '', classes: [], attrs: [] };
  let rest = sel;
  const tagMatch = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tagMatch) { info.tag = tagMatch[0].toUpperCase(); rest = rest.slice(tagMatch[0].length); }

  while (rest.length) {
    const idMatch = /^#([\w-]+)/.exec(rest);
    if (idMatch) { info.id = idMatch[1]; rest = rest.slice(idMatch[0].length); continue; }
    const classMatch = /^\.([\w-]+)/.exec(rest);
    if (classMatch) { info.classes.push(classMatch[1]); rest = rest.slice(classMatch[0].length); continue; }
    const attrMatch = /^\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/.exec(rest);
    if (attrMatch) {
      info.attrs.push({ name: attrMatch[1], value: attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? null });
      rest = rest.slice(attrMatch[0].length);
      continue;
    }
    return null;
  }
  return info;
}

function matches(el, sel) {
  const info = parseSimple(sel);
  if (!info) return false;
  if (info.tag && el.tagName !== info.tag) return false;
  if (info.id && el.id !== info.id) return false;
  const classes = (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
  for (const c of info.classes) if (!classes.includes(c)) return false;
  for (const a of info.attrs) {
    const v = el.getAttribute(a.name);
    if (v == null) return false;
    if (a.value != null && v !== a.value) return false;
  }
  return true;
}

function matchesSelector(el, sel) {
  // 仅支持末尾简单选择器，足够覆盖本项目用到的写法
  const last = String(sel).split('>').pop().trim();
  return matches(el, last);
}

class Document {
  constructor() {
    this._store = {};
    const html = new Element('html', this);
    this.documentElement = html;
    const body = new Element('body', this);
    this.body = body;
    html.appendChild(body);
    this.title = '';
  }

  createElement(tag) { return new Element(tag, this); }
  createTextNode(text) { return new TextNode(text); }
  createDocumentFragment() {
    const frag = new Element('fragment', this);
    frag.isFragment = true;
    return frag;
  }

  appendChild(node) { return this.body.appendChild(node); }

  getElementById(id) {
    return this.querySelector('#' + id);
  }
  querySelector(sel) { return this.body.querySelector(sel); }
  querySelectorAll(sel) { return this.body.querySelectorAll(sel); }
}

/** 便捷构造：<tag attr=...>text</tag> */
function el(doc, tag, opts = {}) {
  const node = doc.createElement(tag);
  if (opts.id) node.setAttribute('id', opts.id);
  if (opts.name) node.setAttribute('name', opts.name);
  if (opts.value != null) node.setAttribute('value', opts.value);
  if (opts.type) node.setAttribute('type', opts.type);
  if (opts.class) node.setAttribute('class', opts.class);
  if (opts.disabled) node.setAttribute('disabled', 'disabled');
  if (opts.text != null) node.textContent = opts.text;
  if (opts.parent) opts.parent.appendChild(node);
  return node;
}

module.exports = {
  Document,
  Element,
  Event: EventCtor,
  MouseEvent: MouseEventCtor,
  el
};
