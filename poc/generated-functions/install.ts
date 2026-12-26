import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundle } from "./bundle.ts";
import { generateFunctions, type Generated } from "./generate.ts";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";

/**
 * 変換済みワールドの初期化パックを、生成コードを使うものに書き換える。渡すワールドは使い捨ての写しにする。
 * 解釈に残した関数と、コマンドブロックの中からの呼び出しのために、元の IR（datapacks.js）は残す。
 */
export async function installInWorld(world: string, form: "generated" | "closure" = "generated"): Promise<Omit<Generated, "code"> & {code?: string}> {
  const scripts = join(world, "behavior_packs/je2be_init/scripts"), text = readFileSync(join(scripts, "datapacks.js"), "utf8");
  if (form === "closure") {
    // パックに足すものはない。ランタイム（main.js）だけを替える。
    writeFileSync(join(scripts, "main.js"), await bundle("closure-entry.ts", ["./data.js", "./datapacks.js", "./storage.js"]));
    return {kinds: {full: 0, native: 0, family: 0, term: 0, line: 0}, reasons: {}, refused: [], functions: 0};
  }
  const {datapacks} = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as {datapacks: Datapacks};
  const generated = generateFunctions(datapacks.packs);
  writeFileSync(join(scripts, "generated.js"), generated.code);
  writeFileSync(join(scripts, "main.js"), await bundle("main-entry.ts", ["./generated.js", "./data.js", "./datapacks.js", "./storage.js"]));
  return generated;
}

// node poc/generated-functions/install.ts <変換済みワールドの写し> [closure]
if (import.meta.main) {
  const {code, kinds, reasons, refused, functions} = await installInWorld(process.argv[2]!, process.argv[3] === "closure" ? "closure" : "generated");
  // 作品の関数名は出さない。
  console.log(JSON.stringify({functions, refused: refused.length, bytes: code?.length, kinds, reasons}, null, 2));
}
