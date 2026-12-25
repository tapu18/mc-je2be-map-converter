// ブロックの既定の状態を、Java 版サーバーのデータ生成の blocks.json から読む（Node 専用）。
// 26.x では状態がすべて既定値のブロックが状態なしで保存されるため、抽出時に補う（docs/findings.md）。
import { readFileSync } from "node:fs";
import { renamed1_21_9Chain, type BlockDefaults } from "@je2be/core";

interface BlocksReport {
  [name: string]: { properties?: Record<string, string[]>; states: { default?: boolean; properties?: Record<string, string> }[] };
}

/**
 * The defaults by block ID. A command of an earlier release is normalized to the current IDs before its defaults are
 * looked up, so a block that was renamed later is also found by its new ID (#1499).
 */
export function loadBlockDefaults(blocksJson: string): BlockDefaults {
  const report = JSON.parse(readFileSync(blocksJson, "utf8")) as BlocksReport;
  const table = new Map<string, Record<string, string>>();
  for (const [name, b] of Object.entries(report)) {
    const d = b.states.find((s) => s.default)?.properties;
    if (!d) continue;
    table.set(name, d);
    table.set(renamed1_21_9Chain(name), d);
  }
  return (name) => table.get(name);
}
