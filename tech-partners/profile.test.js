const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'profile.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('expands the fourth brand on demand', () => {
  const rows = Array.from({length: 4}, () => ({querySelector: () => ({textContent: 'Brand'})}));
  const table = {querySelectorAll: () => rows};
  const toggle = {
    tagName: 'BUTTON', dataset: {},
    addEventListener(type, fn) { this[type] = fn; },
    getAttribute(key) { return this[key]; },
    setAttribute(key, value) { this[key] = value; },
  };
  const group = {querySelector: s => s.includes('table') ? table : toggle};
  const document = {querySelector: s => s.includes('[data-tp-brands]') ? group : null};
  load({document, MutationObserver: class {observe() {}}});
  assert.equal(rows[3].hidden, true);
  toggle.click({preventDefault() {}});
  assert.equal(rows[3].hidden, false);
  assert.equal(toggle.textContent, 'Show fewer brands');
});
