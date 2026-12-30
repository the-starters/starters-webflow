const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'booking.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('binds only once on a staging profile', () => {
  const events = [];
  const popup = { dataset: {}, addEventListener(type) {events.push(type);} };
  const template = {closest: () => popup, matches: () => true};
  const document = {currentScript: {previousElementSibling: template}};
  const location = {origin: 'https://www.thestarters.com', pathname:'/hire/demo'};
  load({document, location});
  assert.equal(events.length, 0);
  location.origin = 'https://the-starters-3-0.webflow.io';
  const context = {document, location, window: {addEventListener() {}}};
  load(context);
  load(context);
  assert.equal(events.filter(type => type === 'tp:booking-details').length, 1);
});
