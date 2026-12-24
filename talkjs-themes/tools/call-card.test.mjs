// Static checks on the call request card in the-starters-3-0/UserMessage.template
// (US-005, Figma design). No network, no TalkJS: the template only renders on
// TalkJS, so these pin what can be checked from the file itself.
//   node --test talkjs-themes/tools/call-card.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { REPO_THEMES_DIR } from './lib.mjs';
import { cardLines, renderCard } from './render-card.mjs';

const TEMPLATE = readFileSync(join(REPO_THEMES_DIR, 'the-starters-3-0', 'UserMessage.template'), 'utf8');
const ASSETS = join(REPO_THEMES_DIR, 'assets', 'call-request-card');
const ICONS = Object.freeze({ alert: 'icon-alert.svg', cal: 'icon-cal.svg', calok: 'icon-calok.svg', video: 'icon-video.svg' });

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

test('the card raises only its three actions, with no parameters: the Brand\'s two on an open card, and Join', () => {
  const actions = [...TEMPLATE.matchAll(/action="([^"]+)"/g)].map((m) => m[1]);
  const card = actions.filter((a) => a.startsWith('starters-call-request'));
  assert.deepEqual(card.sort(), ['starters-call-request-book', 'starters-call-request-decline', 'starters-call-request-join']);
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
    'Booking closed 24 hours before the call. Ask {{ crName }} for a new time.',
    "Booking closed 24 hours before the call. {{ crName }} didn't book.",
    'Booking closed before the call. Ask {{ crName }} for a new time.',
    "Booking closed before the call. {{ crName }} didn't book.",
  ]) assert.ok(TEMPLATE.includes(text), text);
});

// The card's own markup, run for both people (tools/render-card.mjs).
const CARD = Object.freeze({
  type: 'call_request', requestId: 'req-1', status: 'open', startUtc: '2026-11-26T23:00:00.000Z', closesUtc: '2026-11-25T23:00:00.000Z',
  starterTz: 'Asia/Dubai', brandTz: 'America/New_York', callTypes: 'free,paid',
});
const LINK = 'https://meet.google.com/abc-defg-hij';
const WHEN = Object.freeze(['Thu, 26 Nov', '6:00 PM · your time']);

test('what each person sees in every state the backend can set', () => {
  const free = 'Free Call · 30 min · Video call';
  const paid = 'Paid Call · 60 min · Video call';
  const refund = ' Refunds follow the usual booking policy.';
  // [custom data, what the Brand reads, what the Starter reads (when it differs)]
  const states = [
    [{}, ['Call request', ...WHEN, 'Video call · link sent when booked', 'Book this call', 'Decline', 'Book by Wed, 25 Nov · 6:00 PM'],
      ['Call request sent', ...WHEN, 'Video call · link sent when booked', 'Waiting for Kai to book', 'Closes Wed, 25 Nov · 6:00 PM']],
    [{ status: 'replaced' }, ['Call request · Replaced', ...WHEN, 'Kai sent a new time below.'], ['Call request · Replaced', ...WHEN, 'You sent a new time below.']],
    [{ status: 'cancelled' }, ['Call request · Cancelled', ...WHEN, 'Kai cancelled this request.'], ['Call request · Cancelled', ...WHEN, 'You cancelled this request.']],
    [{ status: 'declined' }, ['Call request · Declined', ...WHEN, 'You declined this time.'], ['Call request · Declined', ...WHEN, 'Kai declined this time.']],
    [{ status: 'expired' }, ['Call request · Closed', ...WHEN, 'Booking closed 24 hours before the call. Ask Kai for a new time.'],
      ['Call request · Closed', ...WHEN, "Booking closed 24 hours before the call. Kai didn't book."]],
    [{ status: 'slot_taken' }, ['Call request', ...WHEN, 'This time is no longer free', 'We let Kai know so they can send a new time.'],
      ['Call request', ...WHEN, 'This time is no longer free', 'Send Kai a new time.']],
    [{ status: 'booked', callType: 'free' }, ['Call booked', ...WHEN, free]],
    [{ status: 'booked', callType: 'paid', bookingState: 'pending' }, ['Call booked', ...WHEN, paid, 'Waiting for Kai to confirm'],
      ['Call booked', ...WHEN, paid, 'Waiting for you to confirm']],
    [{ status: 'booked', callType: 'free', bookingState: 'confirmed', joinUrl: LINK }, ['Call booked', ...WHEN, free, 'Join']],
    // Confirmed, with no link yet; and over, when the backend keeps the link.
    [{ status: 'booked', callType: 'free', bookingState: 'confirmed' }, ['Call booked', ...WHEN, free]],
    [{ status: 'booked', callType: 'free', bookingState: 'completed', joinUrl: LINK }, ['Call booked', ...WHEN, free]],
    [{ status: 'booked', callType: 'free', bookingState: 'confirmed', joinUrl: LINK, startUtc: '2026-11-27T20:00:00.000Z', previousStartUtc: CARD.startUtc },
      ['Call moved', 'Fri, 27 Nov', '3:00 PM · your time', 'Was Thu, 26 Nov · 6:00 PM', free, 'Join']],
    [{ status: 'call_cancelled', callType: 'paid', cancelledBy: 'brand' }, ['Call · Cancelled', ...WHEN, 'You cancelled this call.' + refund],
      ['Call · Cancelled', ...WHEN, 'Kai cancelled this call.']],
    [{ status: 'call_cancelled', callType: 'paid', cancelledBy: 'starter' }, ['Call · Cancelled', ...WHEN, 'Kai cancelled this call.' + refund],
      ['Call · Cancelled', ...WHEN, 'You cancelled this call.']],
    // Nobody paid for a Free Call.
    [{ status: 'call_cancelled', callType: 'free', cancelledBy: 'brand' }, ['Call · Cancelled', ...WHEN, 'You cancelled this call.'],
      ['Call · Cancelled', ...WHEN, 'Kai cancelled this call.']],
    [{ status: 'call_cancelled', callType: 'paid', cancelledBy: 'expired' }, ['Call · Cancelled', ...WHEN, "This call wasn't confirmed in time."]],
    [{ status: 'call_cancelled', callType: 'free' }, ['Call · Cancelled', ...WHEN, 'This call was cancelled.']],
  ];
  for (const [extra, brand, starter] of states) {
    const custom = { ...CARD, ...extra };
    assert.deepEqual(cardLines(custom, { viewer: 'brand' }), brand, JSON.stringify(extra));
    assert.deepEqual(cardLines(custom, { viewer: 'starter' }), starter || brand, JSON.stringify(extra));
  }
  // A status the card does not know, or a message that is not a card, stays a bubble.
  for (const extra of [{ status: 'something_new' }, { type: 'other' }, { startUtc: '' }]) {
    for (const viewer of ['brand', 'starter']) assert.equal(renderCard({ ...CARD, ...extra }, { viewer }), '');
  }
});

test('buttons: Book and Decline only for the Brand on an open card, Join for both only on a confirmed call with a link', () => {
  const actions = (extra, viewer) => [...renderCard({ ...CARD, ...extra }, { viewer }).matchAll(/data-action="([^"]+)"/g)].map((match) => match[1].replace('starters-call-request-', ''));
  assert.deepEqual(actions({}, 'brand'), ['book', 'decline']);
  assert.deepEqual(actions({}, 'starter'), []);
  const confirmed = { status: 'booked', callType: 'free', bookingState: 'confirmed', joinUrl: LINK };
  for (const viewer of ['brand', 'starter']) {
    assert.deepEqual(actions(confirmed, viewer), ['join']);
    for (const other of [{ bookingState: 'pending' }, { bookingState: 'completed' }, { bookingState: undefined }, { joinUrl: '' }, { status: 'call_cancelled' }, { status: 'slot_taken' }, { status: 'expired' }]) {
      assert.deepEqual(actions({ ...confirmed, ...other }, viewer), [], JSON.stringify(other));
    }
    // The link itself never reaches the markup: a forged card could hold any.
    for (const joinUrl of [LINK, 'javascript:alert(1)']) assert.equal(renderCard({ ...confirmed, joinUrl }, { viewer }).includes(joinUrl), false);
  }
});

test('the new states wear the Figma look: the silver alert pill, the struck old time, the greyed cancelled call, the 30px button', () => {
  const html = (extra) => renderCard({ ...CARD, ...extra }, { viewer: 'brand' });
  assert.match(html({ status: 'slot_taken' }), /^<div class="call-card">/);
  assert.match(html({ status: 'slot_taken' }), /<span class="call-status taken"><span class="call-icon call-icon-alert" aria-hidden="true"><\/span>/);
  assert.match(html({ status: 'call_cancelled' }), /^<div class="call-card dead">/);
  assert.match(html({ status: 'booked', previousStartUtc: CARD.startUtc }), /^<div class="call-card booked moved">/);
  assert.match(cssRule('.call-status.taken'), /gap: 8px;[\s\S]*background: #EEE;/);
  assert.match(cssRule('.call-was'), /font-size: 13px;[\s\S]*color: #434B43;[\s\S]*text-decoration: line-through;/);
  assert.match(cssRules('.by-me .call-card button.call-join[data-action],\n.by-other .call-card button.call-join[data-action]'), /height: 30px;[\s\S]*border: 1\.25px solid #1E211E;[\s\S]*font-size: 13px;\n    font-weight: 500;/);
});

test('the Closed copy says 24 hours only for a card that closed exactly 24 hours before the call', () => {
  // The number shows only behind crFullDay, and the lines without it follow.
  const closed = [...TEMPLATE.matchAll(/<span t:else-if="\{\{ (crStatus == 'expired'[^}]*) \}\}" class="call-note small">([^<]*)</g)]
    .map((match) => [match[1], /24 hours/.test(match[2])]);
  assert.deepEqual(closed, [
    ["crStatus == 'expired' and sender.isMe and crFullDay", true],
    ["crStatus == 'expired' and sender.isMe", false],
    ["crStatus == 'expired' and crFullDay", true],
    ["crStatus == 'expired'", false],
  ]);
  assert.ok(TEMPLATE.includes('<t:set crClosesToStart="{{ crClosesWeekday | append: crStartWeekday }}"/>'));
  assert.ok(TEMPLATE.includes('<t:set crFullDay="{{ crDayBefore and crClosesTime == crTimeLine }}"/>'));

  // The template's own weekday pairs, run over real dates in the viewer's zone.
  const rule = /<t:set crDayBefore="\{\{ ([^}]*) \}\}"\/>/.exec(TEMPLATE)[1];
  const pairs = rule.split(' or ').map((part) => /^crClosesToStart == '([A-Za-z]{6})'$/.exec(part)[1]);
  assert.equal(new Set(pairs).size, 7);
  const hour = 3600 * 1000;
  const says24 = (startMs, hoursBefore, timeZone) => {
    const weekday = (ms) => new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(ms);
    const clock = (ms) => new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(ms);
    const closesMs = startMs - hoursBefore * hour;
    return pairs.includes(weekday(closesMs) + weekday(startMs)) && clock(closesMs) === clock(startMs);
  };
  // Every day of a year, so every month's end, in a zone without clock changes.
  for (let day = 0; day < 366; day += 1) {
    const start = Date.parse('2026-12-17T13:00:00.000Z') + day * 24 * hour;
    assert.equal(says24(start, 24, 'Asia/Dubai'), true, new Date(start).toISOString());
    for (const other of [2, 12, 23, 25, 48, 72]) assert.equal(says24(start, other, 'Asia/Dubai'), false, `${other} hours`);
  }
  // Berlin's clocks go forward on 28 March 2027: the number is left out, never wrong.
  assert.equal(says24(Date.parse('2027-03-28T13:00:00.000Z'), 24, 'Europe/Berlin'), false);
  assert.equal(says24(Date.parse('2027-03-29T13:00:00.000Z'), 24, 'Europe/Berlin'), true);
});
