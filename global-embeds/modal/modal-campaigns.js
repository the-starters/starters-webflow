(function () {
  const ENABLED_HOSTS = ['the-starters-3-0.webflow.io', 'www.thestarters.com', 'thestarters.com'];
  if (!ENABLED_HOSTS.includes(window.location.hostname)) return;
  if (window.__startersModalCampaignsInit) return;
  window.__startersModalCampaignsInit = true;

  const params = new URLSearchParams(window.location.hostname === 'the-starters-3-0.webflow.io' ? window.location.search : '');
  const overrides = params.has('popup-as') ? new Set(params.get('popup-as').split(',').map((value) => value.trim())) : null;
  const resetRequested = params.get('popup-reset') === '1';
  if (resetRequested) {
    try { window.localStorage.removeItem('thestarters:modal-popups'); } catch (_) {}
  }
  const debug = (key, reason) => {
    if (params.get('popup-debug') === '1') console.log('[popups] ' + key + ' → ' + (reason ? 'skipped: ' + reason : 'matched'));
  };

  const SKIP_PATHS = [
    '/login', '/starter-login', '/sign-up', '/build-profile', '/starter-onboarding',
    '/stripe-connect-callback', '/checkout', '/cancel', '/modals',
  ];
  const AUDIENCES = {
    'signed-out': 'aud-signed-out', 'brand-free': 'aud-brand-free',
    'brand-paid': 'aud-brand-paid', talent: 'aud-starter',
  };
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  const normalize = (path) => path.replace(/\/+$/, '') || '/';
  const currentPath = () => normalize(window.location.pathname);
  // The setup pop-up (v3/starter-setup-gate.js) does not block a campaign: the campaign gets ready
  // behind it and opens once it has closed. Any other open dialog still stops the campaign.
  const setupOpen = () => Boolean(document.querySelector('dialog[data-setup-gate][open]'));
  const blocked = () => SKIP_PATHS.some((path) => currentPath() === path || currentPath().startsWith(path + '/')) ||
    Array.from(document.querySelectorAll('dialog[open]')).some((dialog) => !dialog.hasAttribute('data-setup-gate'));

  function dateBoundary(value, end) {
    if (!value) return end ? Infinity : -Infinity;
    const match = /^([A-Za-z]+) ([1-9]|[12]\d|3[01]), (\d{4})$/.exec(value);
    if (!match) return NaN;
    const month = MONTHS.indexOf(match[1]);
    if (month === -1) return NaN;
    const day = Number(match[2]);
    const year = Number(match[3]);
    const date = new Date(0);
    date.setFullYear(year, month, day);
    date.setHours(end ? 23 : 0, end ? 59 : 0, end ? 59 : 0, end ? 999 : 0);
    if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) return NaN;
    return date.getTime();
  }

  function destinationMatches(value, path) {
    if (!value) return false;
    const segments = path.split('/');
    return value.split(/,|\r?\n|<br\s*\/?\s*>/i).map((destination) => destination.trim()).filter(Boolean).some((destination) => {
      const pattern = normalize(destination.trim());
      if (!destination.trim().startsWith('/')) return false;
      const parts = pattern.split('/');
      return parts.length === segments.length && parts.every((part, index) =>
        part === segments[index] || (part === '*' && segments[index] !== ''));
    });
  }

  function campaign(row, audience, path, skip) {
    const value = (name) => row.getAttribute('data-popup-' + name);
    if (value('active') !== 'true') return skip('inactive');
    if (value(AUDIENCES[audience]) !== 'true') return skip('audience');
    if (!destinationMatches(value('destinations'), path)) return skip('destination');
    const key = value('campaign');
    const priority = Number(value('priority'));
    const start = dateBoundary(value('start'), false);
    const end = dateBoundary(value('end'), true);
    const now = Date.now();
    if (!key || !Number.isInteger(priority)) return skip('rules');
    if (Number.isNaN(start) || Number.isNaN(end) || start > now || end < now) return skip('dates');
    return { key, priority, start, end, value };
  }

  const DATE_RULES = [
    { attribute: 'new-days', override: 'new', field: 'createdAt',
      outside: (time, now, days) => time > now || time < now - days * 86400000 },
    { attribute: 'min-age-days', override: 'established', field: 'createdAt',
      outside: (time, now, days) => time > now - days * 86400000 },
    { attribute: 'renew-days', override: 'renewing', field: 'nextBillingDate', audience: 'brand-paid',
      outside: (time, now, days, signals) => signals.cancelAt === undefined ? 'signal-unknown'
        : signals.cancelAt !== null || time < now || time > now + days * 86400000 },
  ];
  const ruleValue = (candidate, rule) => {
    const raw = candidate.value(rule.attribute);
    return raw === null || raw === '' ? null : raw;
  };

  function behaviourProblem(candidate, audience) {
    for (const rule of DATE_RULES) {
      const raw = ruleValue(candidate, rule);
      if (raw === null) continue;
      if (!Number.isInteger(Number(raw)) || Number(raw) < 0) return rule.attribute;
      if (audience === 'signed-out' || (rule.audience && audience !== rule.audience)) return 'audience';
    }
    return null;
  }

  function behaviour(candidate, audience, signals) {
    const problem = behaviourProblem(candidate, audience);
    if (problem) return problem;
    const now = Date.now();
    for (const rule of DATE_RULES) {
      const raw = ruleValue(candidate, rule);
      if (raw === null) continue;
      if (overrides) {
        if (!overrides.has(rule.override)) return rule.attribute;
        continue;
      }
      const time = signals?.[rule.field];
      if (!Number.isFinite(time)) return 'signal-unknown';
      const outside = rule.outside(time, now, Number(raw), signals);
      if (outside) return outside === true ? rule.attribute : outside;
    }
    return null;
  }

  // Rows with data-popup-skip-affiliates="true" (the Friends of The Starters invite) do not show
  // to signed-in members who already joined the affiliate program. The answer comes from our own
  // affiliate server (aff-api /me, the-starters/marketplace-ops), asked once per page with the
  // member's Memberstack token; a joined member is then remembered in this browser under
  // thestarters:aff-joined:<member id> (the sign-up page v3/affiliate-join.js writes it too).
  // Any failure or timeout skips the row for this page view only. Under ?popup-as= the rule
  // follows the override list: "affiliate" counts as joined, otherwise not.
  const AFF_API = 'https://fquyhwkttuhxjzfrdhjt.supabase.co/functions/v1/aff-api';
  const AFF_JOINED_PREFIX = 'thestarters:aff-joined:';
  const AFF_JOINED_STATUSES = ['ready', 'pending', 'suspended', 'needs_review'];
  const AFF_TIMEOUT_MS = 4000;
  // aff-api runs next to its database (Singapore), not near the visitor: it makes several
  // database calls per request (same pin as v3/affiliate-join.js).
  const AFF_REGION_PIN = '?forceFunctionRegion=ap-southeast-1';
  const skipsAffiliates = (entry) => entry.value('skip-affiliates') === 'true';

  function affApiBase() {
    const value = typeof window.STARTERS_AFF_API_BASE === 'string' ? window.STARTERS_AFF_API_BASE.trim() : '';
    return /^https:\/\/[^\s/]+(\/\S*)?$/.test(value) ? value.replace(/\/+$/, '') : AFF_API;
  }

  async function askAffiliateServer() {
    const memberstack = window.$memberstackDom;
    if (!memberstack || typeof memberstack.getMemberCookie !== 'function') return 'affiliate-unknown';
    const current = await memberstack.getCurrentMember();
    const id = current?.data?.id;
    if (typeof id !== 'string' || !id) return 'affiliate-unknown';
    try { if (window.localStorage.getItem(AFF_JOINED_PREFIX + id) === '1') return 'affiliate'; } catch (_) {}
    const token = await memberstack.getMemberCookie();
    if (typeof token !== 'string' || !token) return 'affiliate-unknown';
    const response = await window.fetch(affApiBase() + '/me' + AFF_REGION_PIN, {
      method: 'POST', mode: 'cors', credentials: 'omit',
      headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ member_token: token }),
    });
    const reply = response?.ok ? await response.json() : null;
    if (reply?.ok !== true) return 'affiliate-unknown';
    if (reply.status === 'none') return null;
    if (reply.status === 'not_eligible') return 'affiliate-not-eligible';
    if (!AFF_JOINED_STATUSES.includes(reply.status)) return 'affiliate-unknown';
    try { window.localStorage.setItem(AFF_JOINED_PREFIX + id, '1'); } catch (_) {}
    return 'affiliate';
  }

  let affiliateCheck;
  function affiliateReason() {
    if (overrides) return Promise.resolve(overrides.has('affiliate') ? 'affiliate' : null);
    if (!affiliateCheck) {
      affiliateCheck = Promise.race([
        askAffiliateServer(),
        new Promise((resolve) => setTimeout(() => resolve('affiliate-timeout'), AFF_TIMEOUT_MS)),
      ]).catch(() => 'affiliate-unknown');
    }
    return affiliateCheck;
  }

  function openOffsiteLinksInNewTab(dialog) {
    for (const link of dialog.querySelectorAll('a[href]')) {
      let url;
      try { url = new URL(link.getAttribute('href'), window.location.href); } catch (_) { continue; }
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || ENABLED_HOSTS.includes(url.hostname)) continue;
      link.setAttribute('target', '_blank');
      const relTokens = (link.getAttribute('rel') || '').split(/\s+/).filter(Boolean);
      if (!relTokens.some(token => token.toLowerCase() === 'noopener')) {
        relTokens.push('noopener');
        link.setAttribute('rel', relTokens.join(' '));
      }
    }
  }

  function wireHistory(modal, entry, key, audience, path) {
    const reported = new Set();
    async function record(event) {
      if (!reported.has(event)) {
        reported.add(event);
        try {
          window.dispatchEvent(new CustomEvent('modal-campaign', {
            detail: { key, event, audience, path, at: new Date().toISOString() },
          }));
        } catch (_) {}
        try {
          if (Array.isArray(window.dataLayer)) {
            window.dataLayer.push({ event: 'modal_campaign', modal_key: key, modal_event: event, audience });
          }
        } catch (_) {}
      }
      try { return await modal.history.record(key, event); }
      catch (_) { return false; }
    }
    window.addEventListener('modal-close', (event) => {
      if (event.detail?.modal === entry.el) record('dismissed');
    });
    entry.el.addEventListener('click', (event) => {
      if (event.target?.closest?.('[data-modal-close]')) return;
      const control = event.target?.closest?.('a, button');
      if (control && entry.el.contains(control)) record('cta');
    });
    return record('shown');
  }

  // Waits for the next modal-close, which modal.js fires after the fade. Resolves true when this
  // tab was hidden meanwhile: Connect Stripe opens a new tab and returns to the dashboard there,
  // so the campaign may already have been shown in that tab.
  function modalClosed() {
    return new Promise((resolve) => {
      let wasHidden = false;
      document.addEventListener('visibilitychange', () => { wasHidden = true; }, { once: true });
      window.addEventListener('modal-close', () => resolve(wasHidden), { once: true });
    });
  }

  async function choose(sourceUrl) {
    try {
      if (blocked()) return null;
      const modal = window.lumos.modal;
      if (resetRequested && typeof modal.history?.reset === 'function') {
        try { await modal.history.reset(); } catch (_) {}
      }
      const audience = await modal.audience();
      if (!Object.hasOwn(AUDIENCES, audience) || blocked()) return null;
      const doc = await modal.source(sourceUrl);
      if (!doc || blocked()) return null;
      const path = currentPath();
      const candidates = [];
      for (const row of doc.querySelectorAll('.w-dyn-item[data-popup-campaign]')) {
        const skip = (reason) => { debug(row.getAttribute('data-popup-campaign') || '', reason); return null; };
        const candidate = campaign(row, audience, path, skip);
        if (candidate) {
          if (await modal.history.hasShown(candidate.key) === false) {
            const problem = behaviourProblem(candidate, audience);
            if (problem) debug(candidate.key, problem);
            else candidates.push(candidate);
          }
          else debug(candidate.key, 'seen');
        }
        if (blocked() || currentPath() !== path) return null;
      }
      if (audience !== 'signed-out' && candidates.some(skipsAffiliates)) {
        const reason = await affiliateReason();
        if (blocked() || currentPath() !== path) return null;
        if (reason) {
          for (let i = candidates.length - 1; i >= 0; i -= 1) {
            if (!skipsAffiliates(candidates[i])) continue;
            debug(candidates[i].key, reason);
            candidates.splice(i, 1);
          }
        }
      }
      const requiresSignals = candidates.some((entry) => DATE_RULES.some((rule) => ruleValue(entry, rule) !== null));
      let signals;
      if (requiresSignals && !overrides) {
        try { signals = await modal.signals(); } catch (_) {}
      }
      const unseen = candidates.filter((entry) => {
        const reason = behaviour(entry, audience, signals);
        debug(entry.key, reason);
        return reason === null;
      });
      unseen.sort((a, b) => b.priority - a.priority || (b.start > a.start ? 1 : b.start < a.start ? -1 : 0));
      const selected = unseen[0];
      if (!selected || blocked()) return null;
      const entry = await modal.load(sourceUrl, selected.key, { open: false });
      while (entry && setupOpen()) {
        const wasHidden = await modalClosed();
        if (await modal.audience() !== audience) return null;
        if (wasHidden && await modal.history.hasShown(selected.key) !== false) return null;
      }
      if (!entry || blocked() || currentPath() !== path || selected.start > Date.now() || selected.end < Date.now() || behaviour(selected, audience, signals)) return null;
      openOffsiteLinksInNewTab(entry.el);
      entry.open();
      if (entry.el.open !== true) return null;
      await wireHistory(modal, entry, selected.key, audience, path);
      return entry;
    } catch (_) {
      return null;
    }
  }

  let result;
  function run(sourceUrl = '/modals') {
    if (!result) result = choose(sourceUrl);
    return result;
  }

  function startInstall() {
    const started = Date.now();
    (function install() {
      const modal = window.lumos?.modal;
      if (typeof modal?.init === 'function') modal.campaigns = { run };
      else if (Date.now() - started < 4000) setTimeout(install, 50);
    })();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startInstall, { once: true });
  else startInstall();
})();
