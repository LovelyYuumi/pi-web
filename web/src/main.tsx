import { render } from "preact";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/ui.css";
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
import "./styles/shell.css";
import "./styles/conversation.css";
import "./styles/workbench.css";
import "./styles/overlays-v3.css";
import "./styles/obsidian-prism.css";
import "./styles/execution.css";
import { TooltipLayer } from "./components/TooltipLayer";
import { App } from "./App";

import { initDesktopBridge } from "./lib/desktop-bridge";
import { loadSavedLanguage } from "./lib/i18n";

initDesktopBridge();

void loadSavedLanguage().then(() => {
  render(<><App /><TooltipLayer /></>, document.getElementById("app")!);
});
