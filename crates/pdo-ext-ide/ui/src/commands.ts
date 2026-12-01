// The command of the Run toolbar's button « Ouvrir l'IDE lite »
// (crates/pdo-ext-ide/src/lib.rs, `contributions`): the IDE lite of the Run
// on the canvas, by its deep link. On an archived Run the core greys the
// button and never calls it.
import type { CommandContext, CommandHost } from "./contract";
import { ideLink } from "./model";

export function openIde(context: CommandContext, host: CommandHost): void {
  const run = context.run?.id;
  if (!run) {
    host.notify("Aucun Run à ouvrir dans l'IDE lite.", "error");
    return;
  }
  host.open(ideLink(run));
}
