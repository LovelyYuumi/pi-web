(function () {
  try {
    var root = document.documentElement;
    root.lang = localStorage.getItem("pi-web-language") === "en" ? "en" : "zh-CN";
    var theme = localStorage.getItem("pi-web-color-scheme");
    if (theme === "light" || theme === "dark") {
      root.dataset.theme = theme;
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) meta.setAttribute("content", theme);
    }
    var scheme = theme === "light" || theme === "dark" ? theme
      : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    var details;
    try { details = JSON.parse(localStorage.getItem("pi-studio-appearance-details:v1") || "null"); } catch (e) {}
    var variant = details && details.separate === true && details.variants && details.variants[scheme];
    var palettes = ["jade", "blueprint", "amber", "iris"];
    var palette = variant && palettes.includes(variant.palette) ? variant.palette : localStorage.getItem("pi-web-palette");
    if (!palettes.includes(palette)) palette = "jade";
    if (palette !== "jade") root.dataset.palette = palette;

    var colors = variant ? variant.colors : details && details.colors;
    var isHex = function (value) { return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value); };
    var canvas = colors && isHex(colors.background) ? colors.background.toLowerCase() : null;
    if (details && details.contrast === "high") {
      var cached;
      try { cached = JSON.parse(localStorage.getItem("pi-studio-appearance-canvas:" + scheme) || "null"); } catch (e) {}
      canvas = Array.isArray(cached) && cached[0] === palette && cached[1] === canvas && isHex(cached[2]) ? cached[2] : null;
    }
    if (canvas && !window.matchMedia("(forced-colors: active)").matches) {
      root.style.setProperty("--initial-canvas", canvas);
    }

    var uiFont = variant && variant.uiFont || localStorage.getItem("pi-web-ui-font");
    if (
      uiFont === "inter" ||
      uiFont === "humanist" ||
      uiFont === "rounded" ||
      uiFont === "editorial-serif" ||
      uiFont === "classic-serif" ||
      uiFont === "monospace-ui"
    ) {
      root.dataset.uiFont = uiFont;
    }

    var monoFont = variant && variant.monoFont || localStorage.getItem("pi-web-mono-font");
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
    }
    var density = details && details.density || fontSize;
    if (density === "compact" || density === "comfortable") root.dataset.density = density;
  } catch (e) {
    // Ignore storage restriction
  }
})();
