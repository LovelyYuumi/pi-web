(function () {
  try {
    var root = document.documentElement;
    root.lang = localStorage.getItem("pi-web-language") === "en" ? "en" : "zh-CN";
    var palette = localStorage.getItem("pi-web-palette");
    if (palette === "blueprint" || palette === "amber" || palette === "iris") {
      root.dataset.palette = palette;
    }
    var theme = localStorage.getItem("pi-web-color-scheme");
    if (theme === "light" || theme === "dark") {
      root.dataset.theme = theme;
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", theme);
    }

    var uiFont = localStorage.getItem("pi-web-ui-font");
    if (
      uiFont === "humanist" ||
      uiFont === "rounded" ||
      uiFont === "editorial-serif" ||
      uiFont === "classic-serif" ||
      uiFont === "monospace-ui"
    ) {
      root.dataset.uiFont = uiFont;
    }

    var monoFont = localStorage.getItem("pi-web-mono-font");
    if (
      monoFont === "jetbrains" ||
      monoFont === "fira" ||
      monoFont === "menlo" ||
      monoFont === "pt-mono" ||
      monoFont === "monaco"
    ) {
      root.dataset.monoFont = monoFont;
    }

    var fontSize = localStorage.getItem("pi-web-font-size");
    if (fontSize === "compact" || fontSize === "comfortable") {
      root.dataset.fontSize = fontSize;
      root.dataset.density = fontSize;
    }
  } catch (e) {
    // Ignore storage restriction
  }
})();
