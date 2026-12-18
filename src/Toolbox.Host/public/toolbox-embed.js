'use strict';
/* ==========================================================================
 * Power Platform Toolbox — Plugin Embed & Theme Sync Bootstrap
 * Runs synchronously in <head> to avoid theme/layout flicker inside iframes.
 * ========================================================================== */
(function () {
  var root = document.documentElement;
  try {
    if (window.parent && window.parent !== window) {
      root.classList.add('in-toolbox');
    }
  } catch (e) { /* ignore cross-origin */ }

  function resolveTheme(explicit) {
    if (explicit === 'dark' || explicit === 'light') return explicit;
    try {
      var saved = localStorage.getItem('toolbox.theme');
      if (saved === 'dark' || saved === 'light') return saved;
    } catch (e) { /* ignore */ }
    return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }

  function applyTheme(theme) {
    root.setAttribute('data-theme', resolveTheme(theme));
  }

  applyTheme();

  window.addEventListener('message', function (ev) {
    if (ev.origin !== window.location.origin) return;
    if (ev.data && ev.data.type === 'toolbox:theme-changed') {
      applyTheme(ev.data.theme);
    }
  });

  window.addEventListener('storage', function (ev) {
    if (ev.key === 'toolbox.theme') {
      applyTheme(ev.newValue);
    }
  });

  if (window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        try {
          if (!localStorage.getItem('toolbox.theme')) applyTheme();
        } catch (e) {
          applyTheme();
        }
      });
    } catch (e) { /* ignore older browsers */ }
  }
})();
