/** Signup steps, company validation and FAQs. */
(() => {
  // Account and company steps
  const root = document.querySelector('[data-tp-signup]');
  if (!root) return;
  if (root.dataset.tpSignupInitialized) return;
  root.dataset.tpSignupInitialized = 'true';
  const one = (s, r = root) => r.querySelector(s),
    all = (s, r = root) => [...r.querySelectorAll(s)];
  const account = one('[data-tp-account]'),
    company = one('[data-tp-company]');
  const intro = one('[data-tp-proof]')?.closest('.auth_info'),
    title = one('[data-tp-company-title]');
  const fields = company ? all('[data-tp-field]', company) : [],
    terms = account && one('input[type=checkbox]', account);
  const err = one('[data-tp-error]'),
    finish = one('[data-tp-finish]');
  let busy = false;
  function show(second) {
    account.hidden = intro.hidden = second;
    title.hidden = company.hidden = !second;
    root.dataset.step = second ? 'company' : 'account';
    for (const node of all(
      '[data-tp-meet],[data-tp-operators],[data-tp-how],.section_faq,[data-tp-close]',
    ))
      node.hidden = second;
    err.textContent = '';
    one('.section_auth').scrollIntoView({ block: 'start' });
    (second ? fields[0] : terms).focus({ preventScroll: true });
  }

  // Validate the company details before continuing.
  function second() {
    if (busy || company.hidden) return;
    err.textContent = '';
    for (const input of fields) {
      const value = input.value.trim();
      let invalid = !value;
      if (!invalid && input.dataset.tpField === 'website') {
        try {
          const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
          invalid =
            !url.hostname.includes('.') ||
            !!url.username ||
            !!url.password ||
            value.includes(' ');
        } catch {
          invalid = true;
        }
      }
      input.setAttribute('aria-invalid', String(invalid));
      if (invalid) {
        err.textContent = value
          ? 'Enter a valid company website.'
          : 'Please fill in ' + input.getAttribute('aria-label').toLowerCase();
        input.focus();
        return;
      }
    }
    location.assign('/all-starters');
  }
  function bind(el, run) {
    if (!el) return;
    if (!el.matches('button') && !one('button', el)) {
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
    }
    const handle = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      run();
    };
    el.addEventListener('click', handle, true);
    el.addEventListener(
      'keydown',
      (e) => {
        if (e.key === ' ' || e.key === 'Enter') handle(e);
      },
      true,
    );
  }

  // Sample Starter cards
  const list = [
    {
      'name': 'Liz Ahern',
      'photo':
        'https://cdn.prod.website-files.com/69cccb525710adfc97070cec/6ae1296ce7ba7071cec28b5b_freelancer-223.jpeg',
      'slug': 'liz-a',
    },
    {
      'name': 'Kiel Faulkner',
      'photo':
        'https://cdn.prod.website-files.com/69cccb525710adfc97070cec/6aff3f464a0757b4276c9c8a_freelancer-200.jpeg',
      'slug': 'kiel',
    },
    {
      'name': 'Angela Ubias',
      'photo':
        'https://cdn.prod.website-files.com/69cccb525710adfc97070cec/6ad78dbac03a31f5d11165ed_freelancer-1007.jpeg',
      'slug': 'angela-u',
    },
    {
      'name': 'Tim Chard',
      'photo':
        'https://cdn.prod.website-files.com/69cccb525710adfc97070cec/6ad87796e756ff99bd44995e_freelancer-341.jpeg',
      'slug': 'tim',
    },
  ];
  all('[data-tp-operators] .expert-card_item').forEach((item, i) => {
    const person = list[i],
      img = one('img.expert-card_profile-image', item);
    if (img) {
      img.removeAttribute('srcset');
      img.src = person.photo;
      img.alt = person.name;
    }
    const path = '/hire/' + person.slug;
    for (const a of all('a', item)) {
      a.setAttribute('href', path);
      a.setAttribute('aria-label', 'View ' + person.name + '’s profile');
    }
    const call = one('.expert-card_button-group .button_main-wrap', item);
    if (call) {
      const label = 'Talk to ' + person.name.split(' ')[0];
      for (const text of all('.button_main-text', call))
        if (text.textContent.trim() === 'Work with') text.textContent = 'Talk to';
      for (const text of all('[wf-algolia-text="first-name"]', call))
        text.textContent = person.name.split(' ')[0];
      call.setAttribute('aria-label', label);
      if (!call.matches('a') && !one('a', call)) bind(call, () => location.assign(path));
    }
    const eye = one('.expert-card_hire-profile-button', item);
    if (eye) {
      eye.setAttribute('aria-label', 'View ' + person.name + '’s profile');
      bind(eye, () => location.assign(path));
    }
  });

  // Call purpose tabs
  const hint = one('[data-tp-purpose-hint]'),
    purposes = all('[data-tp-purpose]');
  const hints = {
    demo: hint.textContent,
    feedback: 'Ask an operator for feedback on your product.',
    referral: 'Discuss a referral or affiliate partnership.',
  };
  hint.setAttribute('aria-live', 'polite');
  purposes.forEach((p) =>
    bind(p, () => {
      purposes.forEach((b) => b.setAttribute('aria-pressed', String(b === p)));
      hint.textContent = hints[p.dataset.tpPurpose];
    }),
  );

  // FAQ accordion
  const wrap = one('.section_faq [data-accordion="wrapper"]');
  if (wrap) {
    const slot = one('[data-accordion="list"][data-slot]', wrap);
    if (slot) {
      for (const c of all('[data-accordion="component"]', wrap)) {
        if (!slot.contains(c)) c.removeAttribute('data-accordion');
      }
      window.addEventListener(
        'load',
        () => {
          if (wrap.dataset.scriptInitialized) return;
          wrap.dataset.scriptInitialized = 'true';
          const items = all('[data-accordion="component"]', slot);
          function open(index) {
            items.forEach((item, i) => {
              const button = one('[data-accordion="toggle-button"]', item),
                panel = one('[data-accordion="content-wrap"]', item);
              item.classList.toggle('is-active', i === index);
              button.setAttribute('aria-expanded', String(i === index));
              panel.style.display = i === index ? 'block' : 'none';
            });
          }
          items.forEach((item, i) => {
            const button = one('[data-accordion="toggle-button"]', item),
              panel = one('[data-accordion="content-wrap"]', item);
            button.id = 'tp-question-' + i;
            panel.id = 'tp-answer-' + i;
            button.setAttribute('aria-controls', panel.id);
            panel.setAttribute('aria-labelledby', button.id);
            button.addEventListener('click', () =>
              open(item.classList.contains('is-active') ? -1 : i),
            );
          });
          open(0);
        },
        { once: true },
      );
    }
  }
  const login = all('a[href="/login"]', account)
    .find((a) => !a.closest('[hidden]'))
    ?.closest('.button_main-wrap');
  if (login)
    for (const label of all('.button_main-text', login))
      label.textContent = 'Already have an account? Log in';

  // Check the signup form and staging domain before enabling it.
  const nativeForm = account && one('form[data-tp-partner-signup]', account);
  const notice = one('[data-tp-account-notice]');
  const isStage =
    location.origin === 'https://the-starters-3-0.webflow.io' &&
    /^\/sign-up-tp\/?$/.test(location.pathname);
  if (!isStage) {
    if (notice) notice.textContent = 'Account creation is only available on the staging site.';
    return;
  }
  // Keep the head guard in control when Webflow omits part of the form.
  if (
    !nativeForm || nativeForm.inert || !notice || !intro || !title || !terms ||
    !company || fields.length !== 4 || !err || !finish ||
    !one('[data-tp-reset]') ||
    nativeForm.getAttribute('data-ms-redirect') !== '/sign-up-tp?step=company'
  ) {
    if (notice) notice.textContent = 'Signup is unavailable. Please refresh the page and try again.';
    return;
  }
  bind(finish, second);
  bind(one('[data-tp-reset]'), () => {
    fields.forEach((f) => {
      f.value = '';
      f.removeAttribute('aria-invalid');
    });
    err.textContent = '';
  });
  company.addEventListener('tp:continue', second);
  company.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && e.target.matches('input')) {
        e.preventDefault();
        e.stopImmediatePropagation();
        second();
      }
    },
    true,
  );
  // The native Steps component links to the form without a custom attribute.
  for (const signup of all('[data-tp-signup-link], a[href="#signup-form"]')) {
    signup.setAttribute('href', '#signup-form');
    signup.addEventListener('click', (e) => {
      e.preventDefault();
      one('.section_auth').scrollIntoView({ block: 'start' });
      if (account.dataset.tpSafe)
        one('input[type=email]', account)?.focus({ preventScroll: true });
    });
  }
  const unavailable = () => {
    notice.textContent = 'Signup is unavailable. Please refresh the page and try again.';
  };

  // Choose the correct step for the current membership.
  async function initialize() {
    try {
      const ms = window.$memberstackDom;
      if (!ms?.getCurrentMember) return unavailable();
      const result = await ms.getCurrentMember();
      if (!result || !('data' in result) || result.error) return unavailable();
      const member = result.data;
      if (member === null) {
        if (
          nativeForm.getAttribute('data-ms-plan:add') !== 'pln_tech-partner-nay0tuj' ||
          nativeForm.getAttribute('data-ms-form') !== 'signup'
        )
          return unavailable();
        const trigger = one('[ms-code-submit-button]', nativeForm);
        if (trigger) {
          trigger.removeAttribute('ms-code-submit-button');
          const button = one('button', trigger);
          if (button) button.setAttribute('aria-label', 'Create account');
          trigger.addEventListener(
            'click',
            (event) => {
              event.preventDefault();
              event.stopImmediatePropagation();
              if (
                button?.disabled ||
                trigger.getAttribute('aria-disabled') === 'true' ||
                trigger.getAttribute('data-opp-loading') === 'true' ||
                !window.$memberstackDom
              )
                return;
              nativeForm.requestSubmit();
            },
            true,
          );
        }
        account.dataset.tpSafe = 'true';
        return;
      }
      if (
        member?.planConnections?.some(
          (p) =>
            p.planId === 'pln_tech-partner-nay0tuj' &&
            ['ACTIVE', 'TRIALING'].includes(p.status),
        )
      ) {
        company.dataset.tpSafe = 'true';
        show(true);
      } else
        notice.textContent =
          'You’re already signed in. Use a Tech Partner account to continue.';
    } catch {
      unavailable();
    }
  }
  if (document.readyState === 'complete') initialize();
  else window.addEventListener('load', initialize, { once: true });
})();
