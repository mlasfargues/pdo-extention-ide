// The entry of the bundle: the core imports this module and renders the page
// and calls the command by the names the crate declares (src/ui.rs):
// `IdePage`, `openIde`.
import css from "../index.css?inline";

const STYLE_ID = "pdo-ext-ide-styles";

if (typeof document !== "undefined" && !document.getElementById(STYLE_ID)) {
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = css;
  document.head.appendChild(style);
}

export { default as IdePage } from "./IdePage";
export { openIde } from "./commands";
