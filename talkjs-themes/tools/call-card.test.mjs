// Static checks on the call request card in the-starters-3-0/UserMessage.template
// (US-005, Figma design). No network, no TalkJS: the template only renders on
// TalkJS, so these pin what can be checked from the file itself.
//   node --test talkjs-themes/tools/call-card.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { REPO_THEMES_DIR } from './lib.mjs';

const TEMPLATE = readFileSync(join(REPO_THEMES_DIR, 'the-starters-3-0', 'UserMessage.template'), 'utf8');
const ASSETS = join(REPO_THEMES_DIR, 'assets', 'call-request-card');
const ICONS = Object.freeze({ cal: 'icon-cal.svg', calok: 'icon-calok.svg', video: 'icon-video.svg' });

function cssRule(selector) {
  const at = TEMPLATE.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `no CSS rule for ${selector}`);
  return TEMPLATE.slice(at, TEMPLATE.indexOf('}', at) + 1);
}

test('each card icon is the exact Figma SVG file, as a data URL at its own root size', () => {
  assert.deepEqual(readdirSync(ASSETS).sort(), Object.values(ICONS).sort());
  for (const [name, file] of Object.entries(ICONS)) {
    const rule = cssRule(`.call-icon-${name}`);
    const match = /background-image: url\("data:image\/svg\+xml,([^"]+)"\);/.exec(rule);
    assert.ok(match, `.call-icon-${name} has no data URL`);
    const svg = readFileSync(join(ASSETS, file), 'utf8');
    assert.equal(decodeURIComponent(match[1]), svg, `${file} differs from the template's data URL`);
    const size = /width="(\d+)" height="(\d+)"/.exec(svg);
    assert.match(rule, new RegExp(`width: ${size[1]}px;`), `${name} box width`);
    assert.match(rule, new RegExp(`height: ${size[2]}px;`), `${name} box height`);
    assert.doesNotMatch(rule, /background-size/, `${name} must not be scaled`);
  }
  // No raw markup in the style block: the template must stay well-formed.
  const style = TEMPLATE.slice(TEMPLATE.indexOf('<style'));
  assert.equal(style.slice(style.indexOf('>') + 1, style.lastIndexOf('</style>')).includes('<'), false);
});

function cssRules(selector) {
  const rules = [];
  for (let at = TEMPLATE.indexOf(`\n${selector} {`); at !== -1; at = TEMPLATE.indexOf(`\n${selector} {`, at + 1)) {
    rules.push(TEMPLATE.slice(at + 1, TEMPLATE.indexOf('}', at) + 1));
  }
  return rules.join('\n');
}

test('card width follows the Figma frames: Brand 300px, Starter (sender) 272px', () => {
  // Brand frames (Ready to book 11183:1807) draw the card 300px; the Starter
  // frames that draw a card (E 11182:1926, F 11182:1971) draw it 272px. The
  // Starter always sends the card, so the Starter's view is the by-me row.
  assert.match(cssRule('.call-card'), /\n    width: 300px;/);
  assert.match(cssRules('.by-me .call-card'), /\n    width: 272px;/);
  assert.doesNotMatch(cssRules('.by-other .call-card'), /width:/);
});

test('the card raises only the two contract actions, with no parameters, on the Brand\'s open card', () => {
  const actions = [...TEMPLATE.matchAll(/action="([^"]+)"/g)].map((m) => m[1]);
  const card = actions.filter((a) => a.startsWith('starters-call-request'));
  assert.deepEqual(card.sort(), ['starters-call-request-book', 'starters-call-request-decline']);
  const block = /<div t:if="\{\{ crStatus == 'open' and sender\.isMe == false \}\}" class="call-actions">([\s\S]*?)<\/div>/.exec(TEMPLATE);
  assert.ok(block, 'the buttons sit only in the Brand-on-open-card block');
  assert.match(block[1], /<ActionButton class="call-book" action="starters-call-request-book">Book this call<\/ActionButton>/);
  assert.match(block[1], /<ActionButton class="call-decline" action="starters-call-request-decline">Decline<\/ActionButton>/);
  assert.doesNotMatch(block[1], /data-/);
});

test('the card keeps the completeness check, the plain-bubble fallback and the device-zone dates', () => {
  assert.match(TEMPLATE, /isCallRequest="\{\{ custom\.type == 'call_request' and crKnownStatus and custom\.startUtc and custom\.starterTz and custom\.brandTz \}\}"/);
  assert.match(TEMPLATE, /<div t:if="\{\{ isCallRequest \}\}" class="call-card[^"]*">/);
  assert.match(TEMPLATE, /<div t:else class="message /);
  // The date pieces proven on the test app, unchanged.
  for (const piece of [
    "custom.startUtc | date: '%a' }}",
    "custom.startUtc | date: '%d' | plus: 0 }}",
    "custom.startUtc | date: '%b' }}",
    "custom.startUtc | date: '%H' | plus: 11 | modulo: 12 | plus: 1 }}",
    "custom.startUtc | date: '%M %p' }}",
  ]) assert.ok(TEMPLATE.includes(piece), piece);
});

test('the Figma copy for each state is in the card', () => {
  for (const text of [
    'Call request sent', '>Call request<', 'Call booked', 'Call request · Replaced', 'Call request · Cancelled',
    'Call request · Declined', 'Call request · Closed', '· your time', 'Video call · link sent when booked',
    'Free Call · 30 min · Video call', 'Book by {{ crBookBy }}', 'Closes {{ crBookBy }}', 'Waiting for {{ crName }} to book',
    '{{ crName }} sent a new time below.', '{{ crName }} cancelled this request.', '{{ crName }} declined this time.',
    'Booking closed 2 hours before the call. Ask {{ crName }} for a new time.',
    "Booking closed 2 hours before the call. {{ crName }} didn't book.",
  ]) assert.ok(TEMPLATE.includes(text), text);
});
