/** Brand disclosure, profile navigation and reviews. */
(() => {
  // Show more brands when the list exceeds the initial rows.
  const group = document.querySelector('[data-tp-profile="partner"] [data-tp-brands]');
  const table = group?.querySelector('[data-tp-brand-table]');
  const toggle = group?.querySelector('[data-tp-more-brands]');
  if (!table || !toggle) return;
  if (toggle.dataset.tpProfileInitialized) return;
  toggle.dataset.tpProfileInitialized = 'true';
  if (toggle.tagName !== 'BUTTON') {
    toggle.setAttribute('role', 'button');
    toggle.tabIndex = 0;
    toggle.addEventListener('keydown', (event) => {
      if (['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        toggle.click();
      }
    });
  }
  function refresh() {
    const rows = Array.from(table.querySelectorAll('[data-tp-brand-row]')).filter((row) =>
      row.querySelector('[data-tp-brand-field="name"]')?.textContent.trim(),
    );
    const extra = rows.length - 3;
    const expanded = extra > 0 && toggle.getAttribute('aria-expanded') === 'true';
    rows.forEach((row, index) => {
      row.hidden = !expanded && index >= 3;
    });
    toggle.hidden = extra <= 0;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded
      ? 'Show fewer brands'
      : extra > 0
        ? '+' + extra + ' more brand' + (extra === 1 ? '' : 's')
        : 'More brands';
  }
  toggle.addEventListener('click', (event) => {
    event.preventDefault();
    toggle.setAttribute(
      'aria-expanded',
      String(toggle.getAttribute('aria-expanded') !== 'true'),
    );
    refresh();
  });
  new MutationObserver(refresh).observe(table, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  refresh();
})();

;(() => {
  // Initialize the partner profile after Memberstack resolves the visible section.
  const root = document.querySelector(
    '[data-tp-profile="partner"][data-ms-content="tech-partners"]',
  );
  if (!root || root.dataset.tpWired) return;
  root.dataset.tpWired = 'true';
  const parent = root.parentElement;
  const watch = new MutationObserver(start);
  function start() {
    if (!root.isConnected) {
      watch.disconnect();
      return;
    }
    if (document.querySelector('.profile-content') !== root) return;
    watch.disconnect();
    for (const key of ['overview', 'reviews']) {
      const section = root.querySelector('#tp-' + key);
      if (!section || document.getElementById(key)) continue;
      section.id = key;
      section.dataset.tocSection = key;
      section.dataset.hideWhenEmptySection = key;
    }
    window.StartersSectionToc?.refresh?.();
    (window.WfXano = window.WfXano || []).push((wfx) => {
      if (!root.isConnected) return;
      for (const el of root.querySelectorAll(
        '[wf-xano-element="wrapper"][wf-xano-defer="true"]',
      )) {
        const key = el.getAttribute('wf-xano-instance');
        const review = key === 'starter-reviews';
        const target = el.querySelector('[wf-xano-element="template"]');
        if (!target || !key || el.closest('.profile-services_wr,.profile-hightlights_wr'))
          continue;
        const instance = wfx.get(key);
        if (review && !window.StartersReviewsV3) {
          const list = el.querySelector('[data-reviews-v3-list="reviews"]');
          if (!list) continue;
          // A late reviews.js must not initialize another copy of an in-flight list.
          if (instance) list.removeAttribute('data-reviews-v3-list');
          const loaded = () => {
            if (!window.StartersReviewsV3) return;
            document.removeEventListener('load', loaded, true);
            if (!root.isConnected) return;
            list.setAttribute('data-reviews-v3-list', 'reviews');
            const source = el.__wfXano || instance;
            if (source) source.on('results', paint);
          };
          document.addEventListener('load', loaded, true);
          setTimeout(() => {
            document.removeEventListener('load', loaded, true);
            list.setAttribute('data-reviews-v3-list', 'reviews');
          }, 15000);
          continue;
        }
        if (!instance && !el.__wfXano) {
          if (review) {
            const slug = window.StartersReviewsV3?.profileSlug(location.pathname);
            if (!slug) continue;
            el.setAttribute('wf-xano-param-starter_slug', slug);
          }
          wfx.init(el);
        }
        const source = el.__wfXano || instance;
        if (!source) continue;
        source.on('results', paint);

        // Render the review summary
        function paint(result) {
          const source = el.__wfXano || instance;
          if (!root.isConnected) return;
          if (source.root !== el) {
            const rows = [...source.root.querySelectorAll('[wf-xano-item]')];
            target.parentElement.querySelectorAll('[wf-xano-item]').forEach((n) => n.remove());
            for (const row of rows) target.parentElement.appendChild(row.cloneNode(true));
            el.classList.toggle('is-wf-xano-empty', rows.length === 0);
          }
          if (review) {
            const valid = el.querySelector('[wf-xano-item]') && result.items?.length;
            el.toggleAttribute('data-tp-populated', !!valid);
            if (window.StartersReviewsV3)
              window.StartersReviewsV3.paintProfile(document, el, result);
            window.StartersSectionToc?.refresh?.();
          }
        }
      }
    });
  }
  function ready() {
    watch.observe(parent, { childList: true });
    start();
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
})();
