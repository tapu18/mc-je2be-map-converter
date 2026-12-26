// 実機テスト（*.servers.test.ts）を CI の並列ジョブに割り当てる。
// 使い方: node tools/server-test-groups.ts <グループ名>   → そのグループのテストファイルを空白区切りで出す
//         node tools/server-test-groups.ts --list        → グループ名と割り当てを表示する
//
// どのグループにも当てはまらないテストは "misc" に入る。新しいテストが割り当て漏れで実行されないことはない。
// CI の動的な matrix は tools/server-test-plan.ts で作る。
import { readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Java 版・BDS そのものの挙動や負荷を測るだけで、製品のコード（core・converter・runtime-host）を動かさない PoC（#1215）。
 * 製品の変更では結果が変わらないので、選ぶ条件を server-test-plan.ts で分ける。
 * 載せてよいかは server-test-plan.test.ts が確かめる。載せていない PoC は通常の全件に入る。
 * パックの依存に書く SCRIPT_API_VERSION（@je2be/converter の固定版の定数）だけは読んでよい。版の変更は計測の前提として扱う（#1278）。
 */
export const MEASUREMENT_TESTS = [
  "poc/advancement-triggers/bedrock.servers.test.ts",
  "poc/advancement-triggers/java.servers.test.ts",
  "poc/advancement-triggers/projectile-stress.servers.test.ts",
  "poc/advancement-triggers/use-cooldown.servers.test.ts",
  "poc/attribute-command/bedrock.servers.test.ts",
  "poc/attribute-command/java.servers.test.ts",
  "poc/block-nbt-keys/java.servers.test.ts",
  "poc/block-values/block-values.servers.test.ts",
  "poc/chiseled-bookshelf/java.servers.test.ts",
  "poc/command-forms/command-forms.servers.test.ts",
  "poc/container-lock/java.servers.test.ts",
  "poc/container-loot-table/java.servers.test.ts",
  "poc/coordinates/coordinates.servers.test.ts",
  "poc/copper-golem/bedrock.servers.test.ts",
  "poc/copper-golem/equipment.servers.test.ts",
  "poc/copper-golem/java.servers.test.ts",
  "poc/damage/damage.servers.test.ts",
  "poc/damage/java.servers.test.ts",
  "poc/dynamic-properties/dynamic-properties.servers.test.ts",
  "poc/entity-age/entity-age.servers.test.ts",
  "poc/entity-data-fields/entity-data-fields.servers.test.ts",
  "poc/execute-conditions/execute-conditions.servers.test.ts",
  "poc/interaction/java.servers.test.ts",
  "poc/mannequin/mannequin.servers.test.ts",
  "poc/repeat-density/density.servers.test.ts",
  "poc/repeat-performance/performance.servers.test.ts",
  "poc/structure-block/java.servers.test.ts",
  "poc/summon-nbt/summon-nbt.servers.test.ts",
  "poc/tellraw-click/bedrock.servers.test.ts",
  "poc/terrain-states/terrain-states.servers.test.ts",
  "poc/watchdog-hang/watchdog-hang.servers.test.ts",
];

/** グループ名 → 対象のパス（先頭一致、上が優先）。ジョブへの割り当ては server-test-plan.ts が所要時間で決め、grammar だけ別のジョブに分ける */
export const GROUPS: Record<string, string[]> = {
  // 正解データのシナリオ。CI ではこのファイルだけシナリオ ID で分割する。
  scenarios: ["packages/bridge/src/scenario/scenarios.servers.test.ts"],
  // 変換シナリオのボタン操作。scenarios と同じく CI ではシナリオ ID で分割する（#655）。
  playtest: ["packages/bridge/src/playtest.servers.test.ts"],
  grammar: ["packages/bridge/src/versioned-grammar"],
  bridge: ["packages/"],
  measurement: MEASUREMENT_TESTS,
  // 上のどれにも当てはまらないもの（poc/ など）
  misc: [],
};

function findTests(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return findTests(p);
    return name.endsWith(".servers.test.ts") ? [relative(root, p)] : [];
  });
}

export function assign(): Record<string, string[]> {
  const tests = [...findTests(join(root, "packages")), ...findTests(join(root, "poc"))].sort();
  const out: Record<string, string[]> = Object.fromEntries(Object.keys(GROUPS).map((g) => [g, []]));
  for (const t of tests) {
    const group = Object.entries(GROUPS).find(([, prefixes]) => prefixes.some((p) => t.startsWith(p)))?.[0] ?? "misc";
    out[group]!.push(t);
  }
  return out;
}

if (import.meta.main) {
  const arg = process.argv[2];
  if (arg === "--list") {
    for (const [group, files] of Object.entries(assign())) console.log(`${group}:\n${files.map((file) => `  ${file}`).join("\n")}`);
  } else if (arg && Object.hasOwn(GROUPS, arg)) {
    console.log(assign()[arg]!.join(" "));
  } else {
    console.error(`usage: node tools/server-test-groups.ts <${Object.keys(GROUPS).join("|")}|--list>`);
    process.exit(2);
  }
}
