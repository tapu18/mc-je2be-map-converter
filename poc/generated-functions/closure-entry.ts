// 製品のランタイムに、クロージャの組み立て（#1594）をつないだもの。変換したパックの scripts/main.js と置き換える。ほかのファイルは変えない。
import { session } from "../../packages/runtime-host/src/main.ts";
import { assembled, closureModule } from "./closures.ts";
import { generated, installGenerated } from "./runtime.ts";
installGenerated(closureModule);
generated.entered = () => { console.warn("[generated-functions] entered"); };
export { generated };
/** 全関数の行の復元、または復元した行の組み立てを、1 関数ずつ進める。読み込みの計測（load.servers.test.ts）だけが使う。 */
export function* prepareAll(what: "decode" | "assemble"): IterableIterator<void> {
  const {state} = session!, host = assembled.get(state)!;
  for (const id of state.functions.keys()) { if (what === "decode") state.functions.read(id); else host.function(id); yield; }
}
export const assembledKinds = () => assembled.get(session!.state)!.kinds;
export * from "../../packages/runtime-host/src/main.ts";
