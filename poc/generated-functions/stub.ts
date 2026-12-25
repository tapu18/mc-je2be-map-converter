import { nbt } from "../../packages/core/src/nbt/nbt.ts";
import { executeCommand, functionCall, RuntimeState } from "../../packages/core/src/runtime/command.ts";
import type { EntityHint, ExecutionHost, RuntimeEntity } from "../../packages/core/src/runtime/context.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import type { CommandResult } from "../../packages/core/src/runtime/index.ts";

// Script API を呼ばないホスト。ここで測った時間は、解釈（または生成コード）とごく軽い JS だけになる。

export interface StubOptions { /** `bench` タグの防具立ての数。 */ entities: number; /** ホスト操作を記録する。計時では使わない。 */ log?: string[]; /** コマンドブロックのチェーンから呼ばれたことにする。 */ chain?: boolean }

const stable = (value: unknown): string => JSON.stringify(value, (_key, part: unknown) => part && typeof part === "object" && !Array.isArray(part) ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : 1)) : part);

/** 直前の `call` が使った量。 */
const used = {instructions: 0, branches: 0};

/** 計測に使うスコアと storage の初期値。BE の計測と同じ。 */
export function initialize(state: RuntimeState): void {
  state.scores.addObjective("bench");
  for (const [holder, value] of [["#value", 0], ["#one", 1], ["#three", 3], ["#gate", 0], ["#b", 0], ["#depth", 0]] as const) state.scores.set(holder, "bench", value);
  state.storage.values.set("bench:state", nbt.compound({value: nbt.int(0), phase: nbt.int(1)}));
}

/** `few` は 3 体、`one` は 1 体。BE の計測でも同じ付け方をする。 */
export const entityTags = (index: number): string[] => ["bench", "many", ...(index < 3 ? ["few"] : []), ...(index === 0 ? ["one"] : [])];

export function stubState(datapacks: Datapacks, {entities: count, log, chain}: StubOptions): RuntimeState {
  const entities: RuntimeEntity[] = Array.from({length: count}, (_, i) => ({
    id: `e${i}`, type: "minecraft:armor_stand", tags: entityTags(i), position: [i % 14 + .5, -59, Math.floor(i / 14) + .5], rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 1.7,
  }));
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  const listings = new Map<EntityHint | undefined, RuntimeEntity[]>();
  /** チェーンが BE の条件を用意しているもの。もう一方の形は、ブロックを読む。 */
  const delegated = (source: string) => /^execute (?:if|unless) block ~ ~-1 ~ minecraft:stone$/.test(source);
  const success = {success: true, result: 1} as const, visible = {value: nbt.byte(0)};
  const host: ExecutionHost = {
    entities(hint) {
      // 本物のホストは、同じ問い合わせを tick の中で使い回す。手がかりごとに一覧を持ち、毎回写しを返す。
      const key = hint && `${hint.playersOnly} ${hint.type} ${hint.tags.join(" ")}`;
      let found = listings.get(key as never);
      if (!found) listings.set(key as never, found = entities.filter(entity => !hint || !hint.playersOnly && (!hint.type || entity.type === hint.type) && hint.tags.every(tag => entity.tags.includes(tag))));
      return found.slice();
    },
    entityById: id => byId.get(id),
    matchBlock: (_dimension, [, y]) => y < -59,
    readBlockCandidates: () => [],
    readEntityField: () => visible,
    // チェーンの条件は、X が偶数の位置だけ成り立つことにする。
    runNative: (_command, context, source) => delegated(source) && Math.floor(context.position[0]) % 2 ? {success: false, error: "condition failed"} : success,
    ...(chain && {hasNativeBlockCondition: delegated}),
    takeRewards: () => [],
  } as Partial<ExecutionHost> as ExecutionHost;
  if (log) {
    for (const [name, operation] of Object.entries(host)) (host as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => {
      if (name !== "takeRewards") log.push(`${name} ${stable(name === "runNative" ? args.slice(1) : args)}`);
      return (operation as (...args: unknown[]) => unknown)(...args);
    };
    host.functionFailure = (...args) => { log.push(`failure ${JSON.stringify(args)}`); };
    host.unsupportedLine = (...args) => { log.push(`unsupported ${JSON.stringify(args)}`); };
    host.functionStarted = id => { log.push(`start ${id}`); };
  }
  if (chain) host.nativeBlockConditions = true;
  host.executionCharged = (instructions, branches) => { used.instructions += instructions; used.branches += branches; };
  const state = new RuntimeState(host);
  initialize(state);
  loadDatapacks(state, datapacks);
  return state;
}

/** 関数を 1 回呼び、使った命令と分岐を返す。 */
export function call(state: RuntimeState, id: string): {result: CommandResult; instructions: number; branches: number} {
  used.instructions = used.branches = 0;
  return {result: executeCommand(state, functionCall(id)), ...used};
}
