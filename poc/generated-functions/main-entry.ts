// 製品のランタイムに、生成したモジュールをつないだもの。変換したパックの scripts/main.js と置き換える。
import * as module from "./generated.js";
import { generated, installGenerated, type GeneratedModule } from "./runtime.ts";
installGenerated(module as GeneratedModule);
generated.entered = () => { console.warn("[generated-functions] entered"); };
export { generated };
export * from "../../packages/runtime-host/src/main.ts";
