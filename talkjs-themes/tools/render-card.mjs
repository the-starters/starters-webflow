// Runs the call request card's own markup from the-starters-3-0/
// UserMessage.template, so the tests can check what each person sees in every
// state. TalkJS renders the real thing: this knows only the template language
// the card uses (t:set, t:if, t:else-if, t:else, ==, and, or, and the filters
// below) and throws on anything else, so an expression nobody has proven on
// TalkJS cannot slip in unnoticed. It says nothing about TalkJS itself; a new
// state still needs a look on the TalkJS test app.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_THEMES_DIR } from './lib.mjs';

const TEMPLATE = readFileSync(join(REPO_THEMES_DIR, 'the-starters-3-0', 'UserMessage.template'), 'utf8');

/* ---------- expressions ---------- */

const TOKEN = /\s*(?:'([^']*)'|(\d+)|(==|\||:|,)|([A-Za-z_][\w.[\]]*))/y;

function tokens(source) {
  const list = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    if (!source.slice(TOKEN.lastIndex).trim()) break;
    const at = TOKEN.lastIndex;
    const match = TOKEN.exec(source);
    if (!match) throw new Error(`not known to work on TalkJS: ${source.slice(at)}`);
    if (match[1] !== undefined) list.push({ value: match[1] });
    else if (match[2] !== undefined) list.push({ value: Number(match[2]) });
    else if (match[3]) list.push({ mark: match[3] });
    else list.push({ name: match[4] });
  }
  return list;
}

// strftime parts the card uses, in the viewer's own timezone.
function strftime(value, format, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  const month = new Intl.DateTimeFormat('en-US', { timeZone, month: '2-digit' }).format(new Date(value));
  const known = {
    a: parts.weekday, b: parts.month, d: parts.day, H: parts.hour, M: parts.minute, p: Number(parts.hour) < 12 ? 'AM' : 'PM', Y: parts.year, m: month,
  };
  return format.replace(/%(.)/g, (whole, letter) => {
    if (!(letter in known)) throw new Error(`date directive ${whole} is not known to work on TalkJS`);
    return known[letter];
  });
}

const FILTERS = {
  date: (value, [format], scope) => (value ? strftime(value, format, scope.timeZone) : ''),
  plus: (value, [by]) => Number(value) + by,
  modulo: (value, [by]) => Number(value) % by,
  append: (value, [tail]) => `${value ?? ''}${tail ?? ''}`,
  default: (value, [other]) => value || other,
};

function evaluate(source, scope) {
  const list = tokens(source);
  let at = 0;
  const read = () => {
    const token = list[at];
    at += 1;
    if (!token || token.mark) throw new Error(`unexpected end of ${source}`);
    if ('value' in token) return token.value;
    if (token.name === 'true' || token.name === 'false') return token.name === 'true';
    return token.name.split(/[.[\]]+/).filter(Boolean).reduce((value, key) => (value === undefined || value === null ? undefined : value[key]), scope.values);
  };
  const compare = () => {
    let value = read();
    if (list[at]?.mark === '==') {
      at += 1;
      value = value === read();
    }
    return value;
  };
  let value = compare();
  const joined = new Set();
  while (list[at]?.name === 'and' || list[at]?.name === 'or') {
    const word = list[at].name;
    joined.add(word);
    // Which of the two TalkJS runs first is not something the card may rely on.
    if (joined.size > 1) throw new Error(`"and" mixed with "or" in ${source}`);
    at += 1;
    const next = compare();
    value = word === 'and' ? value && next : value || next;
  }
  let chosen = null;
  while (list[at]?.mark === '|') {
    const name = list[at + 1].name;
    at += 2;
    const args = [];
    if (list[at]?.mark === ':') {
      at += 1;
      args.push(read());
    }
    if (name === 'then') chosen = { on: Boolean(value), value: value ? args[0] : '' };
    else if (name === 'else') chosen = { on: true, value: chosen.on ? chosen.value : args[0] };
    else if (FILTERS[name]) value = FILTERS[name](value, args, scope);
    else throw new Error(`filter ${name} is not known to work on TalkJS`);
  }
  if (at < list.length) throw new Error(`could not read all of ${source}`);
  return chosen ? chosen.value : value;
}

const whole = (text, scope) => evaluate(/^\{\{([\s\S]*)\}\}$/.exec(text)[1], scope);
const escape = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fill = (text, scope) => text.replace(/\{\{([\s\S]*?)\}\}/g, (match, source) => escape(evaluate(source, scope) ?? ''));

/* ---------- markup ---------- */

function parse(markup) {
  const root = { children: [] };
  const stack = [root];
  const pattern = /<!--[\s\S]*?-->|<(\/?)([A-Za-z:]+)((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>|[^<]+/g;
  for (const match of markup.matchAll(pattern)) {
    const parent = stack[stack.length - 1];
    if (match[0].startsWith('<!--')) continue;
    if (!match[2]) parent.children.push(match[0]);
    else if (match[1]) stack.pop();
    else {
      const attributes = Object.fromEntries([...match[3].matchAll(/([\w:-]+)="([^"]*)"/g)].map((pair) => [pair[1], pair[2]]));
      const node = { tag: match[2], attributes, children: [] };
      parent.children.push(node);
      if (!match[4]) stack.push(node);
    }
  }
  if (stack.length !== 1) throw new Error('the card markup is not balanced');
  return root;
}

function draw(children, scope) {
  let html = '';
  // Whether an earlier branch of the current t:if chain was drawn.
  let taken = false;
  for (const node of children) {
    if (typeof node === 'string') {
      html += fill(node, scope);
      continue;
    }
    const { 't:if': test, 't:else-if': otherwiseTest, 't:else': otherwise, ...attributes } = node.attributes;
    if (test !== undefined) taken = false;
    const condition = test ?? otherwiseTest;
    const on = condition === undefined ? !(otherwise !== undefined && taken) : !(otherwiseTest !== undefined && taken) && Boolean(whole(condition, scope));
    if (!on) continue;
    if (condition !== undefined) taken = true;
    if (node.tag === 't:set') {
      for (const [name, value] of Object.entries(attributes)) scope.values[name] = whole(value, scope);
      continue;
    }
    const tag = node.tag === 'ActionButton' ? 'button' : node.tag;
    const drawn = Object.entries(attributes)
      .map(([name, value]) => ` ${node.tag === 'ActionButton' && name === 'action' ? 'data-action' : name}="${fill(value, scope).replace(/\s+/g, ' ').trim()}"`)
      .join('');
    html += `<${tag}${drawn}>${draw(node.children, scope)}</${tag}>`;
  }
  return html;
}

// `<span t:else>` has no value; the parser above only reads name="value".
const CARD = (() => {
  const start = TEMPLATE.indexOf('<t:set crStatus=');
  const end = TEMPLATE.indexOf('<div t:else class="message ');
  if (start === -1 || end === -1) throw new Error('the card is not in UserMessage.template');
  return parse(TEMPLATE.slice(start, end).replace(/ t:else>/g, ' t:else="">').replace(/ t:else /g, ' t:else="" '));
})();

/** The theme's own style block, for a preview page. */
export const CARD_CSS = TEMPLATE.slice(TEMPLATE.indexOf('>', TEMPLATE.indexOf('<style')) + 1, TEMPLATE.lastIndexOf('</style>'));

/**
 * The card as HTML, or '' when the message stays a plain bubble.
 * @param {object} custom the message's custom data
 * @param {{viewer: 'brand'|'starter', name?: string, timeZone?: string}} options
 *   viewer sees the card; name is the other person's
 */
export function renderCard(custom, { viewer, name = 'Kai', timeZone = 'America/New_York' }) {
  const isMe = viewer === 'starter';
  const values = {
    custom,
    sender: { isMe, name: isMe ? 'Me' : name },
    conversation: { otherParticipants: [{ name }] },
  };
  return draw(CARD.children, { values, timeZone }).trim();
}

/** The card's words, one line per part. */
export function cardLines(custom, options) {
  return renderCard(custom, options)
    .replace(/<\/(?:div|button)>|<\/span>(?=\s*\n)/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}
