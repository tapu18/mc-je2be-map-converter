import { normalize1_20_2Effects } from "./normalize-1-20-2.ts";
import { normalize1_20_3Names } from "./normalize-1-20-3.ts";
import { normalize1_20_5ItemsAndText } from "./normalize-1-20-5.ts";
import { normalizeLooseLists } from "./normalize-loose-lists.ts";
import { normalize1_21Attribute } from "./normalize-1-21.ts";
import { normalize1_21_2Arguments } from "./normalize-1-21-2.ts";
import { normalize1_21_4CustomModelData } from "./normalize-1-21-4.ts";
import { normalize1_21_5BannerTooltip } from "./normalize-1-21-5-banner.ts";
import { normalize1215Equipment } from "./normalize-1-21-5-equipment.ts";
import { normalize1_21_9Chain, normalize1_21_9NbtChain, normalize1_21_9SpawnRotation } from "./normalize-1-21-9.ts";
import { normalize1_21_11Worldborder } from "./normalize-1-21-11.ts";
import { normalize26_1NbtText, normalize26_1Time } from "./normalize-26-1.ts";
import { normalize26_2TeamColor } from "./normalize-26-2.ts";
import { normalize26_3DataArgumentNames } from "./normalize-26-3.ts";
import { normalize26_3DisplayBlockState } from "./normalize-26-3-display.ts";
import { normalize26_3Schedule } from "./normalize-schedule-26-3.ts";
import { isEarlierJavaRelease } from "./java-release.ts";
import type { CommandIR } from "./parser.ts";
import type { BlockDefaults } from "../java/world.ts";

export type CommandNormalization = { ok: true; ir: CommandIR } | { ok: false; reason: string; start: number; end: number };

/** 各境界の直前のリリースと、その境界を越えたリリース。差分がある境界だけを並べる。 */
const boundaries: readonly {
  from: string;
  to: string;
  apply: (ir: CommandIR, blockDefaults?: BlockDefaults) => CommandIR | CommandNormalization;
}[] = [
  { from: "1.20.1", to: "1.20.2", apply: normalize1_20_2Effects },
  { from: "1.20.2", to: "1.20.3", apply: normalize1_20_3Names },
  { from: "1.20.4", to: "1.20.5", apply: ir => {
    const items = normalize1_20_5ItemsAndText(ir);
    return items.ok ? normalizeLooseLists(items.ir) : items;
  } },
  { from: "1.20.6", to: "1.21", apply: normalize1_21Attribute },
  { from: "1.21.1", to: "1.21.2", apply: normalize1_21_2Arguments },
  { from: "1.21.3", to: "1.21.4", apply: normalize1_21_4CustomModelData },
  { from: "1.21.4", to: "1.21.5", apply: ir => normalize1215Equipment(normalize1_21_5BannerTooltip(ir)) },
  { from: "1.21.8", to: "1.21.9", apply: ir => normalize1_21_9NbtChain(normalize1_21_9Chain(normalize1_21_9SpawnRotation(ir))) },
  { from: "1.21.10", to: "1.21.11", apply: normalize1_21_11Worldborder },
  { from: "1.21.11", to: "26.1", apply: ir => normalize26_1NbtText(normalize26_1Time(ir)) },
  { from: "26.1", to: "26.2", apply: normalize26_2TeamColor },
  { from: "26.2", to: "26.3", apply: (ir, blockDefaults) => {
    const display = normalize26_3DisplayBlockState(ir, blockDefaults);
    return display.ok ? normalize26_3Schedule(normalize26_3DataArgumentNames(display.ir)) : display;
  } },
];

/** 元の版でパースした IR に、26.3 までの境界を順に適用する。位置と source は元の入力を指す。`blockDefaults` は表示エンティティのブロックの省いた状態を補う（#1419）。 */
export function normalizeCommandIR(ir: CommandIR, sourceVersion: string, blockDefaults?: BlockDefaults): CommandNormalization {
  for (const { from, to, apply } of boundaries) {
    if (!isEarlierJavaRelease(sourceVersion, to)) continue;
    const result = apply(ir, blockDefaults);
    if ("ok" in result) {
      if (!result.ok) return { ...result, reason: `${from} → ${to}: ${result.reason}` };
      ir = result.ir;
    } else {
      ir = result;
    }
  }
  return { ok: true, ir };
}
