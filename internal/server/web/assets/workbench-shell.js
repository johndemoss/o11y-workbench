(() => {
  const shell = document.querySelector('.wb-shell');
  if (!shell) return;
  const pipeline = location.pathname.startsWith('/pipeline/');
  shell.innerHTML = `<div class="wb-shell-inner"><strong class="wb-wordmark"><span>o11y</span> workbench</strong><nav aria-label="Workbench"><a href="/" ${pipeline ? '' : 'aria-current="page"'}>Dashboard</a><a href="/pipeline/" ${pipeline ? 'aria-current="page" data-od-id="pipeline-title"' : ''}>Pipeline Prototyper</a></nav><label>Theme <select aria-label="Theme"><option value="light">Light</option><option value="dark">Tokyo Night</option></select></label></div>`;
  const select = shell.querySelector('select');
  if (!select) return;
  const key = 'o11y-workbench-theme';
  try { if (localStorage.getItem(key) === 'dark') select.value = 'dark'; } catch { /* Storage may be disabled. */ }
  document.documentElement.dataset.wbTheme = select.value;
  select.addEventListener('change', () => {
    document.documentElement.dataset.wbTheme = select.value;
    try { localStorage.setItem(key, select.value); } catch { /* Keep the session selection. */ }
  });
})();
