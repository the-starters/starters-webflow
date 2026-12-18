// Unit tests for lint-templates.mjs: tags in comments, and date directives
// TalkJS does not know. No network.
//   node --test talkjs-themes/tools/lint-templates.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DATE_DIRECTIVES, lintThemes } from './lint-templates.mjs';
import { REPO_THEMES_DIR } from './lib.mjs';

function themeWith(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'talkjs-lint-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'zz-theme'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, 'zz-theme', name), body);
  return dir;
}

test('the committed themes pass the lint', () => {
  assert.deepEqual(lintThemes(REPO_THEMES_DIR, ['the-starters-3-0', 'the-starters-3-0-profile']), []);
});

test('the card uses no no-padding flag (TalkJS printed %-e and %-l as written)', () => {
  const card = readFileSync(join(REPO_THEMES_DIR, 'the-starters-3-0', 'UserMessage.template'), 'utf8');
  assert.equal(card.includes('%-'), false);
});

test('the card passes no timezone to the date filter (TalkJS ignores it and uses the device zone)', () => {
  const card = readFileSync(join(REPO_THEMES_DIR, 'the-starters-3-0', 'UserMessage.template'), 'utf8');
  const calls = card.match(/\|\s*date:\s*'[^']*'[^|}]*/g) || [];
  assert.ok(calls.length >= 14, `found ${calls.length} date calls`);
  for (const call of calls) assert.doesNotMatch(call, /'\s*,/, call);
  assert.equal(/starterTz\s*\||brandTz\s*\||viewerTz/.test(card), false);
});

test('a date directive TalkJS is not known to support is a lint problem, with its line', (t) => {
  const dir = themeWith(t, {
    'UserMessage.template':
      '<template>\n' +
      "  <t:set a=\"{{ x | date: '%a, %-e %b · %-l:%M %p', tz }}\"/>\n" +
      '  <t:set b="{{ x | date: "%e %I %Z" }}"/>\n' +
      '</template>\n',
  });
  const problems = lintThemes(dir, ['zz-theme']);
  assert.equal(problems.length, 5, problems.join('\n'));
  assert.match(problems[0], /^zz-theme\/UserMessage\.template:2 {2}"%-e" — a date directive not known to work on TalkJS/);
  assert.match(problems[1], /^zz-theme\/UserMessage\.template:2 {2}"%-l"/);
  assert.match(problems[2], /^zz-theme\/UserMessage\.template:3 {2}"%e"/);
  assert.match(problems[3], /"%I"/);
  assert.match(problems[4], /"%Z"/);
});

test('the directives the card uses, and the existing templates use, are clean', (t) => {
  const dir = themeWith(t, {
    'UserMessage.template':
      '<template>\n' +
      "  {{ x | date: '%a', tz }} {{ x | date: '%d', tz | plus: 0 }} {{ x | date: '%b', tz }}\n" +
      "  {{ x | date: '%H', tz | plus: 11 | modulo: 12 | plus: 1 }} {{ x | date: '%M %p', tz }}\n" +
      "  {{ timestamp | date: '%Y-%m-%d' }} {{ timestamp | date: '%b %d, %Y · %H:%M' }} {{ x | date: '100%%' }}\n" +
      '</template>\n',
  });
  assert.deepEqual(lintThemes(dir, ['zz-theme']), []);
  assert.deepEqual([...DATE_DIRECTIVES].sort(), ['%', 'H', 'M', 'Y', 'a', 'b', 'd', 'm', 'p']);
});

test('the card\'s number filters give the mockup\'s day and 12-hour clock', () => {
  // The same arithmetic the template runs on %d and %H output.
  const day = (dd) => Number(dd) + 0;
  const hour12 = (hh) => ((Number(hh) + 11) % 12) + 1;
  assert.equal(day('05'), 5);
  assert.equal(day('17'), 17);
  const expected = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let h = 0; h < 24; h += 1) assert.equal(hour12(String(h).padStart(2, '0')), expected[h], `hour ${h}`);
});
