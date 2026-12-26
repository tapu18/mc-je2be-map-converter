import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { bundle } from "./bundle.ts";
import type * as Equivalence from "./equivalence.ts";
import { generateFunctions } from "./generate.ts";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
// 使い方: node poc/generated-functions/compare-world.ts <変換済みワールド>。全関数を 1 本ずつ、Script API のないホストで 3 つの方式で動かして比べる。
// ワールドは読むだけ。作品の関数名は出さず、件数と、違った項目の種類だけを出す。
const root = mkdtempSync(join(tmpdir(), "je2be-compare-"));
try {
  const text = readFileSync(join(process.argv[2]!, "behavior_packs/je2be_init/scripts/datapacks.js"), "utf8");
  const {datapacks} = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as {datapacks: Datapacks};
  const generated = generateFunctions(datapacks.packs);
  writeFileSync(join(root, "generated.mjs"), generated.code);
  writeFileSync(join(root, "equivalence.mjs"), await bundle("equivalence.ts", []));
  const module = await import(pathToFileURL(join(root, "equivalence.mjs")).href) as typeof Equivalence;
  module.install(await import(pathToFileURL(join(root, "generated.mjs")).href));
  const {kinds, refused} = module.assembleAll(datapacks);
  const ids = [...new Set(datapacks.packs.flatMap(pack => Object.keys(pack.functions)))];
  const differences: Record<string, Record<string, number>> = {generated: {}, closure: {}}, same: Record<string, number> = {generated: 0, closure: 0};
  for (const id of ids) {
    const all = [false, true].map(chain => module.observe(datapacks, id, "interpreted", 1, chain));
    for (const mode of ["generated", "closure"] as const) {
      const parts = new Set([false, true].flatMap((chain, i) => {
        const seen = module.observe(datapacks, id, mode, 1, chain) as Record<string, unknown>;
        // 読み取りの回数は、同じエンティティを引き直さない分だけ変わる。
        return Object.keys(seen).filter(part => part !== "reads" && !isDeepStrictEqual(seen[part], (all[i] as Record<string, unknown>)[part]));
      }));
      if (parts.size) for (const part of parts) differences[mode]![part] = (differences[mode]![part] ?? 0) + 1;
      else same[mode]!++;
    }
  }
  console.log(JSON.stringify({functions: ids.length, same, differences, generated: {kinds: generated.kinds, refused: generated.refused.length}, closure: {kinds, refused: refused.length}}, null, 1));
} finally { rmSync(root, {recursive: true, force: true}); }
