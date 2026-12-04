(() => {
  const shell = document.querySelector('.wb-shell');
  if (!shell) return;
  const pipeline = location.pathname.startsWith('/pipeline/');
  shell.innerHTML = `<div class="wb-shell-inner"><strong class="wb-wordmark"><span>o11y</span> workbench</strong><nav aria-label="Workbench"><a href="/" ${pipeline ? '' : 'aria-current="page"'}>Dashboard</a><a href="/pipeline/" ${pipeline ? 'aria-current="page"' : ''}>Pipeline Prototyper</a></nav><label><span>Theme</span><select aria-label="Theme" autocomplete="off"><option value="light">Light</option><option value="dark">Tokyo Night</option></select></label></div>`;
  const select = shell.querySelector('select');
  if (!select) return;
  const key = 'o11y-workbench-theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  /** @type {string | null} */
  let override = null;

  const syncTheme = () => {
    try { override = localStorage.getItem(key); } catch { /* Keep an in-page choice if storage is unavailable. */ }
    const theme = override === 'light' || override === 'dark' ? override : system.matches ? 'dark' : 'light';
    document.documentElement.dataset.wbTheme = select.value = theme;
  };

  syncTheme();
  window.addEventListener('pageshow', syncTheme);
  system.addEventListener('change', syncTheme);
  select.addEventListener('change', () => {
    document.documentElement.dataset.wbTheme = override = select.value;
    try { localStorage.setItem(key, override); } catch { /* Keep the in-page choice. */ }
  });
})();
