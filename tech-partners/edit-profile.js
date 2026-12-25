/** Starter call preferences and brand preview. */
(() => {
  'use strict';

  // Find the tab and isolate preview fields from the main form.
  const pane = document.currentScript?.closest('.edit-pane');
  const tabs = pane?.closest('.edit-tabs');
  const tab = tabs?.querySelector('[data-tp-calls-icon]')?.closest('.edit-link');
  if (!tab || !pane) return;
  if (pane.dataset.tpEditProfileInitialized) return;
  pane.dataset.tpEditProfileInitialized = 'true';
  const menu = tab.closest('.edit-nav');
  // Repeat the inline isolation for any controls added during parsing.
  for (const input of pane.querySelectorAll('[data-tp-calls] input,[data-tp-calls] select')) {
    input.disabled = true;
    input.setAttribute('form', 'tp-calls-preview-only');
    input.removeAttribute('name');
    input.removeAttribute('required');
  }
  const entries = () =>
    [...menu.querySelectorAll('.edit-link')].filter((n) => n !== tab && !n.hidden);
  let allowed = false;
  let initialized = false;
  // Keep native tab order intact when the unavailable pair is hidden.
  menu.addEventListener(
    'keydown',
    (e) => {
      if (allowed || !e.target.closest('.edit-link')) return;
      const links = entries(),
        i = links.indexOf(e.target.closest('.edit-link'));
      let next = null;
      if (e.key === 'End' || (i === 0 && ['ArrowUp', 'ArrowLeft'].includes(e.key)))
        next = links.at(-1);
      if (i === links.length - 1 && ['ArrowDown', 'ArrowRight'].includes(e.key))
        next = links[0];
      if (next) {
        e.preventDefault();
        e.stopImmediatePropagation();
        next.click();
        next.focus();
      }
    },
    true,
  );
  tab.addEventListener(
    'click',
    (e) => {
      if (!allowed) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );
  let owner = null;
  let revoked = false;

  // Show the tab only to eligible Starters.
  function grant(member) {
    const root = pane.querySelector('[data-tp-calls]');
    const eligible = member?.planConnections?.some(
      (p) =>
        p.planId === 'pln_dorxata-test-free-plan-dvcg0k8o' &&
        ['ACTIVE', 'TRIALING'].includes(p.status),
    );
    if (initialized && (!eligible || !member?.id || owner !== member.id)) {
      revoked = true;
      for (const row of pane.querySelectorAll('[data-tp-brand]')) {
        row.removeAttribute('data-tp-revealed');
        if (Number(row.dataset.tpBrand) > 3) row.remove();
      }
      for (const field of pane.querySelectorAll(
        '[data-tp-calls] input,[data-tp-calls] select',
      )) {
        field.value = '';
        field.disabled = true;
      }
      for (const btn of pane.querySelectorAll('[data-tp-choice]'))
        btn.setAttribute('aria-pressed', 'false');
    }
    allowed = Boolean(
      !revoked && eligible && member?.id && root && tab.querySelector('[data-tp-calls-label]'),
    );
    if (allowed) owner = member.id;
    if (allowed && !initialized) {
      init(root);
      initialized = true;
    }
    for (const node of [tab, pane]) node.toggleAttribute('data-tp-enabled', allowed);
    if (!allowed && tab.classList.contains('w--current')) entries()[0]?.click();
  }
  let started = false;
  async function start() {
    const sdk = window.$memberstackDom;
    if (started || !sdk?.getCurrentMember) return;
    started = true;
    try {
      let updated = false;
      sdk.onAuthChange?.((m) => {
        updated = true;
        grant(m?.data ?? m);
      });
      const response = await sdk.getCurrentMember();
      if (!updated) grant(response?.data);
    } catch {
      grant(null);
    }
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
  if (!window.$memberstackDom) window.addEventListener('load', start, { once: true });

  // Initialize the preview controls.
  function init(root) {
    const one = (s, n = root) => n.querySelector(s);
    const all = (s, n = root) => [...n.querySelectorAll(s)];
    const rows = one('[data-tp-rows]');
    const banner = one('[data-tp-status]');
    const confirm = one('[data-tp-do=confirm]');
    const setup = one('[data-tp-do=setup]');
    const toggle = one('[data-tp-switch]');
    const helper = one('[data-tp-field=open] [data-tp-helper]');
    const choices = {
      size: ['Under $1M', '$1M-$5M', '$5M-$20M', '$20M-$100M', '$100M+', 'Not sure'].map(
        (v) => [v, v],
      ),
      budget: [
        ['Owns tool budget', 'Yes, I own it'],
        ['Influences tool budget', 'I influence the decision'],
        ['No', 'No'],
      ],
    };
    function detach(input) {
      input.setAttribute('form', 'tp-calls-preview-only');
      input.removeAttribute('name');
      input.removeAttribute('required');
      input.disabled = false;
      if (input.dataset.tpExample) input.placeholder = input.dataset.tpExample;
    }

    // Prepare each brand row and its dropdowns.
    function prepare(row, index) {
      row.dataset.tpBrand = String(index);
      one('h4', row).textContent = 'Brand ' + index + (index >= 3 ? ' (optional)' : '');
      const remove = one('[data-tp-do=remove]', row);
      remove.hidden = index <= 3;
      remove.setAttribute('aria-label', 'Remove brand ' + index);
      for (const field of all('[data-tp-detail]', row)) {
        const key = field.dataset.tpDetail;
        const input = one('input,select', field);
        input.id = 'tp-call-brand-' + index + '-' + key;
        one('label', field).htmlFor = input.id;
        detach(input);
        if (input.tagName === 'SELECT') {
          const options = [['', 'Select...'], ...choices[key]];
          if (
            input.options.length !== options.length ||
            options.some(
              ([v, t], i) => input.options[i].value !== v || input.options[i].text !== t,
            )
          ) {
            const prior = input.value;
            input.replaceChildren(...options.map(([v, t]) => new Option(t, v)));
            if (options.some(([v]) => v === prior)) input.value = prior;
          }
        }
      }
    }
    const rate = one('[data-tp-price] input');
    detach(rate);
    one('[data-tp-field=rate] .form_label').id = 'tp-call-rate-label';
    rate.setAttribute('aria-labelledby', 'tp-call-rate-label');
    function renumber() {
      all('[data-tp-brand]', rows).forEach((row, i) => prepare(row, i + 1));
    }
    renumber();
    const pristine = one('[data-tp-brand]', rows).cloneNode(true);

    // Keep availability and confirmation in sync.
    function show(on) {
      const ready = on && root.dataset.tpSetupReady === 'true';
      toggle.setAttribute('aria-disabled', 'false');
      toggle.setAttribute('aria-checked', String(on));
      confirm.hidden = true;
      setup.hidden = !on || ready;
      banner.dataset.tpStatus = ready ? 'ready' : on ? 'setup' : 'off';
      one('p', banner).textContent = ready
        ? 'Preview: your profile is ready for call requests.'
        : on
          ? 'Preview: finish Get paid and Call hours before your profile can be visible.'
          : 'Preview: your answers stay here while calls are off.';
      helper.textContent = ready
        ? 'On in this preview. No changes have been saved.'
        : on
          ? 'On in this preview. Get paid and Call hours are required.'
          : 'Off. Turn this on any time to preview availability again.';
    }
    const controls = '[data-tp-choice],[data-tp-do],[data-tp-switch]';
    for (const evt of ['input', 'change', 'focusout'])
      root.addEventListener(evt, (e) => e.stopPropagation());
    root.addEventListener('keydown', (e) => {
      e.stopPropagation();
      const button = e.target.closest(controls);
      if (button && ['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        if (!e.repeat) button.click();
      } else if (e.target.matches('input') && e.key === 'Enter') e.preventDefault();
    });
    root.addEventListener('click', (e) => {
      e.stopPropagation();
      const button = e.target.closest(controls);
      if (!button) return;
      e.preventDefault();
      if (!allowed || button.getAttribute('aria-disabled') === 'true') return;
      const action = button.dataset.tpDo;
      if (button === toggle) return show(toggle.getAttribute('aria-checked') !== 'true');
      if (action === 'confirm') return show(true);
      if (action === 'setup') {
        const calls = entries().find((n) => n.textContent.trim() === 'Calls');
        if (calls) {
          calls.click();
          calls.focus();
        }
        return;
      }
      if (action === 'add') {
        const pending = one(
          '[data-tp-brand]:not([data-tp-brand="1"]):not([data-tp-revealed])',
          rows,
        );
        if (pending) {
          pending.setAttribute('data-tp-revealed', 'true');
          one('input', pending).focus();
          return;
        }
        const row = pristine.cloneNode(true);
        row.setAttribute('data-tp-revealed', 'true');
        for (const input of all('input,select', row)) input.value = '';
        prepare(row, all('[data-tp-brand]', rows).length + 1);
        rows.appendChild(row);
        one('input', row).focus();
        return;
      }
      if (action === 'remove') {
        const row = button.closest('[data-tp-brand]');
        if (Number(row.dataset.tpBrand) > 3) {
          row.remove();
          renumber();
          one('[data-tp-do=add]').focus();
        }
        return;
      }
      if (!button.dataset.tpChoice) return;
      const group = button.closest('[data-tp-choices]');
      const multiple = group.dataset.tpChoices === 'purpose';
      if (!multiple)
        all('[data-tp-choice]', group).forEach((el) =>
          el.setAttribute('aria-pressed', 'false'),
        );
      button.setAttribute(
        'aria-pressed',
        String(!multiple || button.getAttribute('aria-pressed') !== 'true'),
      );
      if (group.dataset.tpChoices === 'active')
        one('[data-tp-field=commitment]').hidden = button.dataset.tpChoice === 'No';
    });
  }
})();
