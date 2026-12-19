/** Opportunity draft pickers and company identity. */
(() => {
  // This embed is in the dialog's hidden wrapper, before its form.
  const modal = document.currentScript?.closest('[data-modal-target="post-opportunity-tp"]');
  if (!modal) return;
  if (modal.dataset.tpOpportunitiesInitialized) return;
  modal.dataset.tpOpportunitiesInitialized = 'true';
  const formSelector = 'form[data-tp-opp-form="create"]';

  // The inline submit guard must stay ahead of this deferred script.
  const init = () => {
    const form = modal.querySelector(formSelector);
    if (!form) return;
    form.method = 'dialog';

    // Opportunity title and company details
    const title = form.querySelector('#tp-Opportunity-title');
    if (title) {
      title.placeholder = 'e.g. Looking for retention leads at $20M+ brands';
      title.maxLength = 120;
      const label = form.querySelector('[data-tp-field="title"] label');
      if (label) label.htmlFor = title.id;
    }
    const company = form.querySelector('[data-tp-company-name]');
    const logo = form.querySelector('[data-tp-logo]');
    const domain = form.querySelector('[data-tp-domain]');
    const updateIdentity = () => {
      const name = company?.textContent.trim();
      if (logo && !logo.querySelector('img'))
        logo.textContent = name && name !== 'Company name' ? [...name][0].toUpperCase() : '—';
      if (domain)
        domain.hidden =
          !domain.textContent.trim() || domain.textContent.trim() === 'Company website';
    };
    updateIdentity();
    const identity = new MutationObserver(updateIdentity);
    for (const target of [company, domain])
      if (target)
        identity.observe(target, { childList: true, characterData: true, subtree: true });

    // Update picker labels from the checked options.
    const pickers = [...form.querySelectorAll('details[data-tp-picker]')];
    for (const picker of pickers) {
      const summary = picker.querySelector('summary');
      const hint = summary.textContent.trim();
      const caption = picker.parentElement.querySelector('.form_label')?.textContent.trim();
      const update = () => {
        const selected = [...picker.querySelectorAll('input[data-tp-value]:checked')].map(
          (el) => el.dataset.tpValue,
        );
        summary.textContent = selected.length ? selected.join(', ') : hint;
        summary.dataset.tpEmpty = String(!selected.length);
        summary.setAttribute('aria-label', caption + ': ' + summary.textContent);
      };
      update();
      picker.addEventListener('change', update);
      picker.addEventListener('toggle', () => {
        if (picker.open) for (const other of pickers) if (other !== picker) other.open = false;
      });
      picker.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && picker.open) {
          e.preventDefault();
          e.stopPropagation();
          picker.open = false;
          summary.focus();
        }
      });
      form.addEventListener('reset', () => {
        picker.open = false;
        requestAnimationFrame(update);
      });
    }
    form.addEventListener('click', (e) => {
      for (const picker of pickers) if (!picker.contains(e.target)) picker.open = false;
    });
    form.closest('dialog')?.addEventListener('close', () => {
      for (const picker of pickers) picker.open = false;
    });
  };
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
