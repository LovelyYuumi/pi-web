import { render } from "preact";
import { GuidePage } from "./GuidePage";
import { APPEARANCE_STORAGE_KEYS, applyAppearanceToDocument, readStoredAppearance } from "../lib/appearance";
import { loadSavedLanguage } from "../lib/i18n";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/palettes.css";
import "../styles/guide.css";

window.addEventListener("storage", ({ key }) => {
  if (key === null || APPEARANCE_STORAGE_KEYS.some((appearanceKey) => appearanceKey === key)) {
    applyAppearanceToDocument(readStoredAppearance());
  }
});

void loadSavedLanguage().then(() => {
  render(<GuidePage />, document.getElementById("guide")!);
});
