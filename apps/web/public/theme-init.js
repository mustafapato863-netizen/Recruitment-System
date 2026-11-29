/* global document, localStorage */
(() => {
  try {
    localStorage.setItem('recruitflow.theme', 'light');
    document.documentElement.dataset.theme = 'light';
    document.documentElement.classList.remove('dark');
    document.documentElement.style.colorScheme = 'light';
  } catch {
    document.documentElement.dataset.theme = 'light';
    document.documentElement.classList.remove('dark');
    document.documentElement.style.colorScheme = 'light';
  }

  const fontLink = document.getElementById('rf-google-fonts');
  if (fontLink) {
    const activate = () => {
      fontLink.media = 'all';
    };
    if (fontLink.sheet) {
      activate();
    } else {
      fontLink.addEventListener('load', activate, { once: true });
    }
  }
})();
