import { render } from "preact";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/navigation.css";
import "./styles/palettes.css";
import "./styles/tooltip.css";
import "./styles/config.css";
import { TooltipLayer } from "./components/TooltipLayer";
import { App } from "./App";

import { loadSavedLanguage } from "./lib/i18n";

void loadSavedLanguage().then(() => {
  render(<><App /><TooltipLayer /></>, document.getElementById("app")!);
});
