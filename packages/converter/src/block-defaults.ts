// ブロックの既定の状態を、Java 版サーバーのデータ生成の blocks.json から読む（Node 専用）。
// 26.x では状態がすべて既定値のブロックが状態なしで保存されるため、抽出時に補う（docs/findings.md）。
import { readFileSync } from "node:fs";
import { currentId, type BlockDefaults } from "@je2be/core";

interface BlocksReport {
  [name: string]: { properties?: Record<string, string[]>; states: { default?: boolean; properties?: Record<string, string> }[] };
}

/** States that Java 1.20.2 added to blocks that 1.20 and 1.20.1 have, with the value an older world gets (#1667). */
function addedStates(name: string): Record<string, string> | undefined {
  if (name === "minecraft:barrier") return { waterlogged: "false" };
  return /^minecraft:(?:(?:creeper|dragon|piglin|player|zombie)_(?:wall_)?head|(?:wither_)?skeleton_(?:wall_)?skull)$/.test(name) ? { powered: "false" } : undefined;
}

/**
 * The defaults by block ID. A command of an earlier release is normalized to the current IDs before its defaults are
 * looked up, so a block that was renamed later is also found by its new ID (#1499).
 */
export function loadBlockDefaults(blocksJson: string): BlockDefaults {
  const report = JSON.parse(readFileSync(blocksJson, "utf8")) as BlocksReport;
  const table = new Map<string, Record<string, string>>();
  for (const [name, b] of Object.entries(report)) {
    const own = b.states.find((s) => s.default)?.properties, added = addedStates(name);
    const d = added ? { ...added, ...own } : own;
    if (!d) continue;
    table.set(name, d);
    table.set(currentId(name, "1.20"), d);
  }
  return (name) => table.get(name);
}
