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
    var palettes = ["jade", "blueprint", "prism", "forge", "aurora", "astral", "eclipse", "abyss", "sakura", "xuan", "fizz", "honey"];
    var normalizePalette = function (raw) {
      if (raw === "amber" || raw === "iris") return "jade";
      return palettes.includes(raw) ? raw : null;
    };
    var palette = (variant && normalizePalette(variant.palette)) || normalizePalette(localStorage.getItem("pi-web-palette")) || "jade";
    if (details && details.prism === true && palette === "jade") palette = "prism";
    var specialSchemes = { prism: "dark", forge: "dark", aurora: "dark", astral: "dark", eclipse: "dark", abyss: "dark", sakura: "light", xuan: "light", fizz: "light", honey: "light" };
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
      jade: ["#142221", "#060B0B", "#E6FFFA", "#4FD1C5", "#16867A", "#FFFFFF", "#5EEAD4", "#99F6E4", "0.46"],
      blueprint: ["#111C33", "#060A14", "#EFF6FF", "#7FB0FF", "#2563EB", "#FFFFFF", "#93C5FD", "#BFDBFE", "0.48"],
      prism: ["#18112E", "#070611", "#F5D0FE", "#A78BFA", "#6D28D9", "#FEF9C3", "#7DD3FC", "#C4B5FD", "0.56"],
      forge: ["#221407", "#0A0603", "#FEF3C7", "#F5B942", "#B45309", "#FFFBEB", "#FDBA74", "#FDE68A", "0.54"],
      aurora: ["#0A2126", "#040B0E", "#CCFBF1", "#34D399", "#0D9488", "#ECFEFF", "#38BDF8", "#6EE7B7", "0.52"],
      sakura: ["#2B1220", "#12060D", "#FFF5F9", "#F472B6", "#EC4899", "#FFFFFF", "#F9A8D4", "#FBCFE8", "0.56"],
      astral: ["#111A3D", "#050816", "#EEF2FF", "#8EA8FF", "#4B5FCC", "#FDF6E3", "#F0D9A8", "#C7D4FF", "0.54"],
      eclipse: ["#2B1019", "#0E0408", "#FFE4EA", "#F0567A", "#9F1D3C", "#FFF1F3", "#E8A6C0", "#FBCFE0", "0.54"],
      abyss: ["#0A2534", "#030C13", "#D6FBFF", "#5BD8F0", "#0E7490", "#E8FEFF", "#5EEAD4", "#A5F3FC", "0.54"],
      xuan: ["#2A1712", "#0C0807", "#FFF3E6", "#D0523A", "#8F2C1E", "#FFF8F0", "#F2B36B", "#F6D9B8", "0.5"],
      fizz: ["#0D2B1E", "#04130C", "#ECFDF5", "#4ADE80", "#15803D", "#FFFFFF", "#A3E635", "#BBF7D0", "0.5"],
      honey: ["#2E1B0B", "#100803", "#FFF7E8", "#F2B441", "#B45309", "#FFFDF7", "#FDBA74", "#FDE68A", "0.52"]
    };
    var ic = iconPalettes[palette] || iconPalettes.jade;
    var fav = document.querySelector('link[rel="icon"]');
    if (fav && palette !== "jade") {
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none">'
        + '<defs><linearGradient id="bg" x1="4" y1="0" x2="28" y2="32" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[0] + '"/><stop offset="100%" stop-color="' + ic[1] + '"/>'
        + '</linearGradient><radialGradient id="aura" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(23.5 9.5) rotate(135) scale(22)">'
        + '<stop offset="0%" stop-color="' + ic[6] + '" stop-opacity="0.34"/>'
        + '<stop offset="55%" stop-color="' + ic[4] + '" stop-opacity="0.14"/>'
        + '<stop offset="100%" stop-color="' + ic[1] + '" stop-opacity="0"/></radialGradient>'
        + '<linearGradient id="rim" x1="2" y1="1" x2="30" y2="31" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[7] + '" stop-opacity="' + ic[8] + '"/>'
        + '<stop offset="48%" stop-color="' + ic[3] + '" stop-opacity="0.12"/>'
        + '<stop offset="100%" stop-color="' + ic[6] + '" stop-opacity="0.28"/></linearGradient>'
        + '<linearGradient id="bar" x1="6.5" y1="9" x2="22" y2="24" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[5] + '"/><stop offset="55%" stop-color="' + ic[2] + '"/>'
        + '<stop offset="100%" stop-color="' + ic[3] + '"/></linearGradient>'
        + '<linearGradient id="dot" x1="21" y1="7" x2="26" y2="13" gradientUnits="userSpaceOnUse">'
        + '<stop offset="0%" stop-color="' + ic[5] + '"/><stop offset="45%" stop-color="' + ic[6] + '"/>'
        + '<stop offset="100%" stop-color="' + ic[3] + '"/></linearGradient></defs>'
        + '<rect x="1" y="1" width="30" height="30" rx="8.2" fill="url(#bg)"/>'
        + '<rect x="1" y="1" width="30" height="30" rx="8.2" fill="url(#aura)"/>'
        + '<rect x="1.5" y="1.5" width="29" height="29" rx="7.7" stroke="url(#rim)" stroke-width="1"/>'
        + '<path d="M7.4 10.2C7.4 9.1 8.3 8.2 9.4 8.2H18.4C19.5 8.2 20.4 9.1 20.4 10.2C20.4 11.3 19.5 12.2 18.4 12.2H13.5V22.4C13.5 23.5 12.6 24.4 11.5 24.4C10.4 24.4 9.5 23.5 9.5 22.4V12.2H9.4C8.3 12.2 7.4 11.3 7.4 10.2Z" fill="url(#bar)"/>'
        + '<path d="M16.9 14.5C16.9 13.4 17.8 12.5 18.9 12.5C20 12.5 20.9 13.4 20.9 14.5V19.6C20.9 20.26 21.44 20.8 22.1 20.8H22.8C23.9 20.8 24.8 21.7 24.8 22.8C24.8 23.9 23.9 24.8 22.8 24.8H21.4C18.91 24.8 16.9 22.79 16.9 20.3V14.5Z" fill="' + ic[3] + '"/>'
        + '<circle cx="23.4" cy="10.2" r="4.1" fill="' + ic[6] + '" fill-opacity="0.22"/>'
        + '<circle cx="23.4" cy="10.2" r="2.35" fill="url(#dot)"/></svg>';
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
