const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'edit-profile.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('isolates preview fields before account resolution', () => {
  const input = {name: 'private', required: true,
    setAttribute(key, value) {this[key] = value;}, removeAttribute(key) {delete this[key];}};
  const menu = {addEventListener() {}};
  const tab = {closest: () => menu, addEventListener() {}};
  const tabs = {querySelector: () => ({closest: () => tab})};
  const pane = {dataset: {}, closest: () => tabs, querySelectorAll: () => [input]};
  const document = {currentScript: {closest: () => pane}, readyState:'loading', addEventListener() {}};
  load({document, window: {addEventListener() {}}});
  assert.equal(input.disabled, true);
  assert.equal(input.name, undefined);
  assert.equal(input.form, 'tp-calls-preview-only');
});
