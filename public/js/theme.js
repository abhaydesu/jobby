// Runs before first paint so the page never flashes the wrong theme
(() => {
  let t = null;
  try {
    t = localStorage.getItem('jobby_theme');
  } catch {}
  if (t !== 'dark' && t !== 'light') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
})();
