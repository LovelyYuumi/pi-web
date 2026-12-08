import { render } from "preact";
import { GuidePage } from "./GuidePage";
import { loadSavedLanguage } from "../lib/i18n";
import "../styles/fonts.css";
import "../styles/tokens.css";
import "../styles/palettes.css";
import "../styles/guide.css";
import "../styles/guide-chapters.css";

void loadSavedLanguage().then(() => {
  render(<GuidePage />, document.getElementById("guide")!);
});
