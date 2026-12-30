/** Staging paid call details and confirmation. */
(() => {
  // Enable the preview only on a staging profile.
  if (
    location.origin !== 'https://the-starters-3-0.webflow.io' ||
    !/^\/hire\/[^/]+\/?$/.test(location.pathname)
  )
    return;
  const template = document.currentScript?.previousElementSibling;
  const popup = template?.closest('[popup-booking]');
  if (!popup || !template?.matches('template[data-tp-booking-template]')) return;
  if (popup.dataset.tpBookingInitialized) return;
  popup.dataset.tpBookingInitialized = 'true';
  let revision = 0,
    active,
    title,
    sdk,
    owner;
  const eligible = (member) =>
    member?.id &&
    member.planConnections?.some(
      (p) =>
        p.planId === 'pln_tech-partner-nay0tuj' && ['ACTIVE', 'TRIALING'].includes(p.status),
    );

  // Invalidate pending lookups when the dialog closes.
  function clear() {
    revision++;
    active?.remove();
    title?.remove();
    active = title = null;
  }
  popup.addEventListener('tp:booking-reset', clear);
  popup.addEventListener('close', clear);
  popup.addEventListener(
    'click',
    (e) => {
      if (e.target.closest('[data-modal-close],[booking-popup-close]')) clear();
    },
    true,
  );
  window.addEventListener('pagehide', clear);
  window.addEventListener('modal-close', (e) => {
    if (e.detail?.modal === popup) clear();
  });
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');

  // Check membership and request data before rendering.
  async function show(event) {
    clear();
    const ticket = revision;
    const sent = event.type === 'tp:booking-confirmed';
    const data = event.detail || {};
    const memberstack = window.$memberstackDom;
    if (!memberstack?.onAuthChange || !memberstack.getCurrentMember) return;
    if (sdk !== memberstack) {
      owner = null;
      memberstack.onAuthChange((next) => {
        if (!eligible(next) || (owner && owner !== next.id)) clear();
        owner = next?.id;
      });
      sdk = memberstack;
    }
    const { data: member } = await memberstack.getCurrentMember();
    if (ticket !== revision || !eligible(member) || (owner && owner !== member.id)) return;
    owner = member.id;
    const { company, productUrl, starter, price, dateTime, note, last4 } = data;
    if (
      ![company, productUrl, starter, dateTime].every(clean) ||
      !Number.isFinite(price) ||
      price <= 0
    )
      return;
    const url = new URL(productUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    const options = ['Sales demo', 'Product feedback', 'Referral / affiliate'].filter(
      (p) => Array.isArray(data.purposes) && data.purposes.includes(p),
    );
    if (!options.length || (sent && (!clean(note) || !/^\d{4}$/.test(clean(last4))))) return;
    const mount = popup.querySelector(
      sent ? '[schedule-step="success"]' : '[schedule-step="default"] .call-details_layout',
    );
    const heading = popup.querySelector('[booking-popup-title]');
    if (!mount || !heading) return;
    const panel = template.content
      .querySelector(sent ? '[data-tp-booking="confirmed"]' : '[data-tp-booking="details"]')
      .cloneNode(true);
    const get = (key) => panel.querySelector('[data-tpb-' + key + ']');
    const amount = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
    }).format(price);
    get('date').textContent = dateTime;
    get('company').textContent = company;
    get('link').href = url.href;
    get('link').textContent = url.host + (url.pathname === '/' ? '' : url.pathname);
    get('note-label').textContent = 'Note to ' + starter;
    if (sent) {
      get('message').textContent =
        'Your request has been sent to ' +
        starter +
        ". They'll accept, decline or suggest a new time, typically within 48 hours.";
      get('price').textContent = amount;
      get('purpose').textContent = options.join(', ');
      get('note').textContent = note;
      get('card').textContent =
        'Your card ending in ' + last4 + ' will be charged after the call.';
      get('close').onclick = () => popup.querySelector('[booking-popup-close]')?.click();
    } else {
      for (const purpose of options) {
        const label = document.createElement('label'),
          box = document.createElement('input');
        box.type = 'checkbox';
        box.value = purpose;
        box.checked = Array.isArray(data.selected) && data.selected.includes(purpose);
        label.append(box, purpose);
        get('options').append(label);
      }
      get('note').value = clean(note);
      const update = () => {
        const selected = [...panel.querySelectorAll('input:checked')].map((b) => b.value);
        const value = get('note').value.trim();
        const summary = panel.querySelector('summary');
        summary.firstElementChild.textContent = selected.join(', ') || 'Pick one or more';
        summary.setAttribute(
          'aria-label',
          'What is the call for? ' + summary.firstElementChild.textContent,
        );
        popup.dispatchEvent(
          new CustomEvent('tp:booking-input', {
            detail: { purposes: selected, note: value, valid: !!(selected.length && value) },
          }),
        );
      };
      panel.addEventListener('input', update);
      panel.refresh = update;
    }
    panel.append(template.content.querySelector('style').cloneNode(true));

    // Mount the panel inside the existing scheduling step.
    title = document.createElement('div');
    title.className = heading.className;
    title.textContent = 'Tech Demo Call · 30 min · ' + amount;
    heading.after(title);
    active = panel;
    mount.prepend(panel);
    panel.refresh?.();
  }
  for (const event of ['tp:booking-details', 'tp:booking-confirmed'])
    popup.addEventListener(event, (e) => show(e).catch(clear));
})();
