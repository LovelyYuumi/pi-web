import { render } from "preact";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/navigation.css";
import "./styles/palettes.css";
import "./styles/tooltip.css";
import "./styles/git.css";
import "./styles/composer-permission.css";
import "./styles/worktree.css";
import "./styles/composer-m3.css";
import "./styles/command-palette.css";
import "./styles/automations.css";
import { TooltipLayer } from "./components/TooltipLayer";
import { App } from "./App";

import { loadSavedLanguage } from "./lib/i18n";

void loadSavedLanguage().then(() => {
  render(<><App /><TooltipLayer /></>, document.getElementById("app")!);
});
