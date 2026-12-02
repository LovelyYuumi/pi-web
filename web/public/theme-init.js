(function () {
  try {
    var stored = localStorage.getItem("pi-web-color-scheme");
    if (stored === "light" || stored === "dark") {
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", stored);
    }
  } catch (e) {
    // Ignore storage restriction
  }
})();
