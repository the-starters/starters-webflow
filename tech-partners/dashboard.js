/** Dashboard action items and profile photo. */
(() => {
  const hero = document.currentScript?.closest('[data-tp-dashboard="hero"]');
  if (!hero) return;
  if (hero.dataset.tpDashboardInitialized) return;
  hero.dataset.tpDashboardInitialized = 'true';

  // Profile photo and dismissed action items
  function init() {
    const photo = hero.querySelector('[data-ms-member="profile-image"]');
    if (photo?.srcset.includes('6a50887a6af69760b974704d_')) photo.removeAttribute('srcset');
    const mobile = matchMedia('(max-width:767px)');
    for (const row of hero.querySelectorAll('[data-tp-onboarding]')) {
      const title = row.querySelector('.action-item_title');
      if (!title) continue;
      const desktopText = title.textContent;
      const mobileText =
        row.dataset.tpOnboarding === 'post'
          ? 'Post an opportunity and let Starters apply.'
          : 'Find Starters who work with the brands you sell to.';
      const render = () => {
        title.textContent = mobile.matches ? mobileText : desktopText;
      };
      render();
      mobile.addEventListener('change', render);
      row.querySelector('[data-tp-dismiss]')?.addEventListener('click', (event) => {
        event.preventDefault();
        row.hidden = true;
        row.style.display = 'none';
      });
    }
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
