/* A document served from a browser or edge cache still points at the chunks of the deploy it came
   from, so a visitor who returns after a release keeps seeing the old UI until they hard-reload.
   Compare this document's build stamp with the live one and reload once when they differ. Kept as a
   file rather than an inline script so the CSP can stay script-src 'self'. */
(function () {
  var build = document.documentElement.getAttribute("data-build");
  // Unstamped documents (an older deploy, or a dev server without the plugin) have nothing to compare.
  if (!build || build.charAt(0) === "_") return;
  var key = "gr-build";
  fetch("/index.html", { cache: "no-store" })
    .then(function (response) {
      return response.ok ? response.text() : "";
    })
    .then(function (html) {
      var match = /data-build="([^"]+)"/.exec(html);
      if (!match || match[1] === build) return;
      try {
        // One reload per release: a stale document that survives it must not loop.
        if (sessionStorage.getItem(key) === match[1]) return;
        sessionStorage.setItem(key, match[1]);
      } catch {
        return;
      }
      location.reload();
    })
    .catch(function () {});
})();
