const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'opportunities.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('updates the picker summary without enabling submission', () => {
  const summary = {textContent: 'Select', dataset: {}, setAttribute() {}};
  let selected = [];
  const picker = {querySelector: () => summary, querySelectorAll: () => selected,
    parentElement: {querySelector: () => null},
    addEventListener(type, fn) {this[type] = fn;}};
  const form = { querySelector: () => null, querySelectorAll: () => [picker],
    addEventListener() {}, closest: () => null };
  const modal = {dataset: {}, querySelector: () => form};
  const document = {currentScript: {closest: () => modal}};
  load({document, MutationObserver: class {}});
  selected = [{dataset: {tpValue: 'Sales demo'}}];
  picker.change();
  assert.equal(summary.textContent, 'Sales demo');
  assert.equal(form.method, 'dialog');
});
