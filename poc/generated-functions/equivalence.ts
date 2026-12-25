// Script API のないホストで、今の解釈と生成コードの結果・報告・ホスト操作・予算を比べる。Node で動く。
import { nbtToPlain } from "../../packages/core/src/java/world.ts";
import type { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import type { Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { generated, installGenerated, type GeneratedModule } from "./runtime.ts";
import { call, stubState } from "./stub.ts";

export function observe(datapacks: Datapacks, id: string, enabled: boolean, times = 2, chain = false) {
  const log: string[] = [];
  generated.enabled = enabled;
  const state = stubState(datapacks, {entities: 6, log, chain});
  delete generated.stopped;
  const calls = Array.from({length: times}, () => call(state, id));
  return {
    calls,
    /** 生成コードの停止は、製品では session の overrun が伝える。ここでは直に見る。 */
    stopped: enabled ? generated.stopped : calls.map(({result}) => result).find(result => "budget" in result),
    scores: [...state.scores.objectives].map(([name, scores]) => [name, [...scores].sort()]),
    storage: plain(state),
    // 条件は分岐ごとにまとめて評価するので、読み取りの順は変わる。変更の順は変わらない。
    changes: log.filter(line => /^(?:runNative|start|failure|unsupported) /.test(line)),
    reads: log.filter(line => !/^(?:runNative|start|failure|unsupported) /.test(line)).sort(),
  };
}
const plain = (state: RuntimeState) => [...state.storage.values].map(([id, value]) => [id, nbtToPlain(value)]);
export function install(module: GeneratedModule): void { installGenerated(module); }
