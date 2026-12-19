const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'signup.js'), 'utf8');
const load = context => vm.runInNewContext(source, context);

test('keeps signup closed outside staging', () => {
  const notice = {};
  const account = { dataset: {} };
  const form = { getAttribute: () => 'wrong-plan' };
  account.querySelectorAll = () => [];
  const nodes = {
    '[data-tp-purpose-hint]': {setAttribute() {}},
    '[data-tp-account]': account,
    '[data-tp-company]': {},
    '[data-tp-proof]': { closest: () => ({}) },
    '[data-tp-account-notice]': notice,
    'form[data-tp-partner-signup]': form,
  };
  const root = { dataset: {}, querySelector: s => nodes[s], querySelectorAll: () => [] };
  account.querySelector = root.querySelector;
  nodes['[data-tp-company]'].querySelectorAll = () => [];
  load({ document: {querySelector: () => root}, location: {origin: 'https://example.org'} });
  assert.match(notice.textContent, /staging/);
  assert.equal(account.dataset.tpSafe, undefined);
});

test('missing company markup leaves the account form hidden on staging', () => {
  const account = {
    dataset: {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const nodes = {
    '[data-tp-account]': account,
    '[data-tp-purpose-hint]': { setAttribute() {} },
  };
  const root = {
    dataset: {},
    querySelector: selector => nodes[selector],
    querySelectorAll: () => [],
  };
  load({
    document: { querySelector: () => root },
    location: { origin: 'https://the-starters-3-0.webflow.io', pathname: '/sign-up-tp' },
  });
  assert.equal(account.dataset.tpSafe, undefined);
});
