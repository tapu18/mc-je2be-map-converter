import { bossbarText, type RuntimeState } from "@je2be/core/host";
import { world, type RawMessage } from "@minecraft/server";
import { attempt } from "./host-result.ts";

// Custom boss bars, which BE cannot show, as action bar text (#949).

/** BE fades an action bar out after a few seconds, so a standing text is sent again this often. */
const REFRESH_TICKS = 20;
/** How long a converted command's own action bar text stays before the boss bars cover it again. */
const YIELD_TICKS = 60;

let yielded = 0;
/** Call for each delegated command: `title … actionbar` shows its text in the place of the boss bars. */
export function yieldActionBar(command: string): void {
  if (/\b(?:title|titleraw) .* actionbar /.test(command)) yielded = YIELD_TICKS;
}

/** Shows the boss bars of one runtime. `tick` runs in the writable phase of each tick. */
export class BossbarDisplay {
  private revision = -1;
  private age = 0;
  /** Names of the players whose action bar holds boss bars. */
  private shown = new Set<string>();
  private failed = false;

  tick({bossbars}: RuntimeState): void {
    if (yielded > 0) {
      // The other text replaced the bars, so there is nothing left to clear.
      yielded--;
      this.revision = -1;
      this.shown.clear();
      return;
    }
    if (!bossbars.bars.size && !this.shown.size) return;
    if (bossbars.revision === this.revision && ++this.age < REFRESH_TICKS) return;
    this.revision = bossbars.revision;
    this.age = 0;
    const before = this.shown;
    this.shown = new Set();
    for (const player of world.getAllPlayers()) {
      const rawtext = bossbarText(bossbars.bars.values(), player.name);
      if (rawtext.length) this.shown.add(player.name);
      else if (!before.has(player.name)) continue;
      // BDS rejects an empty rawtext, so an empty text clears the bars.
      const text = {rawtext: (rawtext.length ? rawtext : [{text: ""}]) as RawMessage[]};
      const sent = attempt(() => player.onScreenDisplay.setActionBar(text));
      // The bars are only shown approximately: failing to show them must not stop the commands.
      if (sent.ok || this.failed) continue;
      this.failed = true;
      console.warn(`[je2be] bossbar display failed: ${sent.error.message}`);
    }
  }
}
