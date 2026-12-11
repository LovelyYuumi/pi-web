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
    var palettes = ["jade", "blueprint", "prism", "forge", "aurora", "sakura"];
    var normalizePalette = function (raw) {
      if (raw === "amber" || raw === "iris") return "jade";
      return palettes.includes(raw) ? raw : null;
    };
    var palette = (variant && normalizePalette(variant.palette)) || normalizePalette(localStorage.getItem("pi-web-palette")) || "jade";
    if (details && details.prism === true && palette === "jade") palette = "prism";
    var specialSchemes = { prism: "dark", forge: "dark", aurora: "dark", sakura: "light" };
    var forcedScheme = specialSchemes[palette];
    var isSpecial = Boolean(forcedScheme);
    if (isSpecial) {
      root.dataset.theme = forcedScheme;
      root.dataset.palette = palette;
      root.dataset.visualMode = palette;
      var specialMeta = document.querySelector('meta[name="color-scheme"]');
      if (specialMeta) specialMeta.setAttribute("content", forcedScheme);
    } else if (palette !== "jade") {
      root.dataset.palette = palette;
    }

    var iconPalettes = {
      jade: ["#158074", "#0A4640", "#CCFBF1", "#4CC3B4", "#0D5B52", "#FFFFFF", "#6EE7D8", "#FFFFFF", "0.3"],
      blueprint: ["#2B5FB8", "#122B5B", "#DBEAFE", "#7FB0FF", "#1D4488", "#FFFFFF", "#93C5FD", "#FFFFFF", "0.3"],
      prism: ["#1E1442", "#090A18", "#F0ABFC", "#8B5CF6", "#38BDF8", "#FEF9C3", "#7DD3FC", "#C4B5FD", "0.62"],
      forge: ["#3A2208", "#110A04", "#FEF3C7", "#F5B942", "#EA580C", "#FFFBEB", "#FDBA74", "#FDE68A", "0.6"],
      aurora: ["#0B3538", "#050E14", "#CCFBF1", "#34D399", "#0284C7", "#ECFEFF", "#67E8F9", "#6EE7B7", "0.58"],
      sakura: ["#F9D6E5", "#D94682", "#FFF5F9", "#F472B6", "#BE185D", "#FFFFFF", "#FBCFE8", "#FFFFFF", "0.68"]
    };
    var ic = iconPalettes[palette] || iconPalettes.jade;
    var fav = document.querySelector('link[rel="icon"]');
    if (fav && palette !== "jade") {
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none">'
        + '<defs><linearGradient id="bg" x1="3" y1="2" x2="29" y2="30" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[0] + '"/><stop offset="100%" stop-color="' + ic[1] + '"/>'
        + '</linearGradient><linearGradient id="rim" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[7] + '" stop-opacity="' + ic[8] + '"/>'
        + '<stop offset="100%" stop-color="' + ic[7] + '" stop-opacity="0.06"/></linearGradient></defs>'
        + '<rect x="1" y="1" width="30" height="30" rx="8.5" fill="url(#bg)"/>'
        + '<rect x="1.5" y="1.5" width="29" height="29" rx="8" stroke="url(#rim)" stroke-width="1"/>'
        + '<polygon points="16,5 6.2,16 16,16" fill="' + ic[2] + '" fill-opacity="0.96"/>'
        + '<polygon points="16,5 25.8,16 16,16" fill="' + ic[3] + '" fill-opacity="0.92"/>'
        + '<polygon points="6.2,16 16,27 16,16" fill="' + ic[3] + '" fill-opacity="0.72"/>'
        + '<polygon points="25.8,16 16,27 16,16" fill="' + ic[4] + '" fill-opacity="0.92"/>'
        + '<path d="M16 5V27M6.2 16H25.8" stroke="#FFFFFF" stroke-opacity="0.26" stroke-width="0.75"/>'
        + '<path d="M16 10.4C16.38 13.78 18.22 15.62 21.6 16C18.22 16.38 16.38 18.22 16 21.6C15.62 18.22 13.78 16.38 10.4 16C13.78 15.62 15.62 13.78 16 10.4Z" fill="' + ic[5] + '"/>'
        + '<circle cx="24.2" cy="7.8" r="1.75" fill="' + ic[6] + '"/></svg>';
      fav.setAttribute("href", "data:image/svg+xml," + encodeURIComponent(svg));
    }

    var colors = isSpecial ? null : (variant ? variant.colors : details && details.colors);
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
