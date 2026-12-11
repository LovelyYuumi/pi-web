import { render } from "preact";
import { GuidePage } from "./GuidePage";
import { loadSavedLanguage } from "../lib/i18n";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/palettes.css";
import "../styles/obsidian-prism.css";
import "../styles/guide.css";

void loadSavedLanguage().then(() => {
  render(<GuidePage />, document.getElementById("guide")!);
});
