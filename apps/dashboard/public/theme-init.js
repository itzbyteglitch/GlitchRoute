/* Runs before first paint so a pinned ?ui= theme, a saved choice and the OS setting agree
   with what is drawn. Kept as a file rather than an inline script so the CSP can stay
   script-src 'self' without a hash to maintain. */
(function () {
  var theme = null;
  try {
    var param = new URLSearchParams(location.search).get("ui");
    if (param) param = param.toLowerCase();
    if (param === "dark" || param === "light") theme = param;
  } catch {}
  if (!theme) {
    try {
      var stored = localStorage.getItem("gr-theme");
      if (stored === "dark" || stored === "light") theme = stored;
    } catch {}
  }
  if (!theme) theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  var metas = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < metas.length; i++) metas[i].remove();
  var meta = document.createElement("meta");
  meta.name = "theme-color";
  meta.content = theme === "dark" ? "#0b0b09" : "#f5f2e9";
  document.head.appendChild(meta);
})();
