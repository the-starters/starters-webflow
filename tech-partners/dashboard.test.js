const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'dashboard.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('restores desktop copy and dismisses the item', () => {
  const row = {dataset: {tpOnboarding: 'post'}, style: {},
    querySelector(s) { return s.includes('title') ? title : button; }};
  const title = {textContent: 'Desktop'};
  const button = {addEventListener(type, fn) {this[type] = fn;}};
  const hero = {dataset: {}, querySelector: () => null, querySelectorAll: () => [row]};
  const media = {matches: true, addEventListener(type, fn) {this[type] = fn;}};
  const document = {currentScript: {closest: () => hero}};
  const context = {document, matchMedia: () => media};
  load(context);
  load(context);
  assert.match(title.textContent, /Post an opportunity/);
  media.matches = false;
  media.change();
  assert.equal(title.textContent, 'Desktop');
  button.click({preventDefault() {}});
  assert.equal(row.hidden, true);
});
