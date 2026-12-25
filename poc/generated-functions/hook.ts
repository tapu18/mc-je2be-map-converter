import type { NbtCompound } from "../../packages/core/src/nbt/nbt.ts";
import type { ExecutionContext } from "../../packages/core/src/runtime/context.ts";
import type { Outcome, RuntimeState } from "../../packages/core/src/runtime/command.ts";

/** 使い捨てのバンドルで、`bundle.ts` が製品の関数呼び出しに差し込む入口。製品のソースからは参照されない。 */
export const generatedHook: {
  /** 生成した関数を実行する。undefined なら今までどおり解釈する。 */
  run?: (state: RuntimeState, id: string, context: ExecutionContext, args: NbtCompound | undefined, depth: number) => Outcome | undefined;
  /** RuntimeSession は状態から引けないので、コンストラクターが自分を渡す。 */
  session?: (state: RuntimeState, session: unknown) => void;
} = {};
