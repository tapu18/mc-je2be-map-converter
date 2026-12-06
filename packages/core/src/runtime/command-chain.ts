import type { JavaFacing } from "../java/command-blocks.ts";
import type { Position } from "./context.ts";

export interface RuntimeChainBlock {
  pos: Position;
  facing: JavaFacing;
  conditional: boolean;
  auto: boolean;
  command?: string;
  /** Full BE command when the runtime cannot evaluate the Java execute context. */
  native?: string;
}

export interface RuntimeChain {
  dimension: string;
  blocks: RuntimeChainBlock[];
  /** BE terminals and block predicates, keyed by the Java source or the standalone execute condition. */
  nativeCommands: [string, string][];
  /**
   * Run the whole chain after this tick's command blocks, where delegated commands report BE's
   * `successCount` to later conditional blocks (#93 decision 2). The launching block cannot observe the result.
   */
  deferred?: true;
  /**
   * Java's order among deferred chains launched by the same input component in one tick (#722).
   * BE launches command blocks in a varying order; the queue runs chains of one input by `rank`.
   */
  order?: ChainOrder;
}

/** Java's rank among the chains one input component launches in a tick (#722). */
export interface ChainOrder {
  /** `dimension x,y,z` of the input component */
  input: string;
  rank: number;
}

export const chainLaunchPrefix = "chain@";
