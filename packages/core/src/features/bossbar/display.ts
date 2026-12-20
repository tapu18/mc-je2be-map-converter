import { toRawText, type RawTextPart } from "../text/rawtext.ts";
import type { Bossbar } from "./state.ts";

const colorCodes: Record<Bossbar["color"], string> = {pink: "d", blue: "9", red: "c", green: "a", yellow: "e", purple: "5", white: "f"};
const CELLS = 20;

/** The filled part of the bar, as Java draws it: at most full, and empty for a negative value. */
export function bossbarProgress({value, max}: Pick<Bossbar, "value" | "max">): number {
  const progress = value / max;
  return progress > 0 ? Math.min(progress, 1) : 0;
}

/** The bars one player sees, as the parts of one action bar text: for each bar its name, then a line of coloured cells. */
export function bossbarText(bars: Iterable<Readonly<Bossbar>>, player: string): RawTextPart[] {
  const parts: RawTextPart[] = [];
  for (const bar of bars) {
    if (!bar.visible || !bar.players.has(player)) continue;
    // Scores, selectors and NBT were resolved when the name was set. What BE cannot show is left out.
    const {rawtext} = toRawText(bar.name, {selector: () => ({ok: false, message: "unresolved selector"})});
    const cells = bar.style === "progress" ? CELLS : Number(bar.style.slice("notched_".length));
    const filled = Math.round(bossbarProgress(bar) * cells);
    parts.push(...(parts.length ? [{text: "\n"}] : []), ...rawtext.rawtext,
      {text: `§r\n§${colorCodes[bar.color]}${"█".repeat(filled)}§8${"█".repeat(cells - filled)}§r`});
  }
  return parts;
}
