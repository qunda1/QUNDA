// Keep the feed visible during startup; show a retry screen only if boot fails.
(() => {
  const splash = document.getElementById('mwSplash');
  const fallback = document.getElementById('qundaStartupFallback');
  if (!fallback) return;
  let finished = false;
  const ready = () => {
    if (finished) return;
    finished = true;
    splash?.remove();
    fallback.hidden = true;
    window.dispatchEvent(new Event('mw-splash-hidden'));
  };
  const fail = () => {
    if (finished) return;
    finished = true;
    splash?.remove();
    fallback.hidden = false;
    window.dispatchEvent(new Event('mw-splash-failed'));
  };
  window.addEventListener('mw-app-ready', ready, { once: true });
  document.addEventListener('error', event => {
    if (event.target instanceof HTMLScriptElement && event.target.type === 'module') fail();
  }, true);
  document.getElementById('qundaStartupRetry')?.addEventListener('click', () => location.reload());
  window.setTimeout(fail, 8000);
})();
