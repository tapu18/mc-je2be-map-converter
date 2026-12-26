// 製品のランタイムに、クロージャの組み立て（#1594）をつないだもの。変換したパックの scripts/main.js と置き換える。ほかのファイルは変えない。
import { closureModule } from "./closures.ts";
import { generated, installGenerated } from "./runtime.ts";
installGenerated(closureModule);
generated.entered = () => { console.warn("[generated-functions] entered"); };
export { generated };
export * from "../../packages/runtime-host/src/main.ts";
