import type { NbtCompound, NbtTag } from "@je2be/core/host";
import type { Dimension, Entity, Vector2, Vector3 } from "@minecraft/server";

// Tier3 の BE 側の実装（#1152、design.md 5.12）が使う型。書き直しの TypeScript は `import type { Rewrite } from "silkport"` で読む。
// 変換器は取り込みのたびに、この型と固定版の Script API の型で書き直しを検査する。

export type { NbtCompound, NbtTag };

/** A player or other entity, or the name of a fake player. */
export type ScoreHolder = Entity | string;

/**
 * Scores and storage belong to the runtime, which projects scores onto the BE scoreboard. Use these instead of
 * `world.scoreboard` and scoreboard commands: the runtime would not see those changes until a later command.
 */
export interface RewriteState {
  readonly scores: {
    get(holder: ScoreHolder, objective: string): number | undefined;
    /** Throws when the objective does not exist or the value is not a 32-bit integer. */
    set(holder: ScoreHolder, objective: string, value: number): void;
    /** Add to the score, 0 when unset, and return the new value. Wraps like Java. */
    add(holder: ScoreHolder, objective: string, amount: number): number;
    reset(holder: ScoreHolder, objective: string): void;
  };
  readonly storage: {
    /** A copy of the whole storage; empty when it does not exist. Write changes back with `set`. */
    get(id: string): NbtCompound;
    set(id: string, value: NbtCompound): void;
  };
}

/** Where and as whom commands run, like Java's execution context. */
export interface RewriteSource {
  /** Absent when nothing executes the function, or when the entity is gone. */
  readonly entity?: Entity | undefined;
  readonly dimension: Dimension;
  readonly location: Vector3;
  /** `x` is the pitch and `y` the yaw, as in the Script API. */
  readonly rotation: Vector2;
}

/** Run things at a source. Not available in `world.beforeEvents`, where BE refuses changes to the world. */
export interface RewriteActions {
  /** Run one BE command and return how many times it succeeded. Throws when BE cannot parse it. */
  runCommand(command: string): number;
  /** Run a converted function and return its `return` value, or undefined when it returned nothing or failed. */
  runFunction(id: string): number | undefined;
}

/** One call of a function. Use it only until the handler returns. */
export interface RewriteCall extends RewriteState, RewriteSource, RewriteActions {
  /** The macro arguments of `function … with|{…}`. */
  readonly args: NbtCompound | undefined;
}

/** What code outside a call uses, such as an event handler. It stays valid while the world runs. */
export interface RewriteRuntime extends RewriteState {
  at(source: RewriteSource): RewriteActions;
}

/**
 * Runs synchronously in the place of the Java function, where the world can be changed. The returned integer is the
 * function's `return` value; without one the caller sees no result, as in Java. Throw to fail the call.
 */
export type RewriteFunction = (call: RewriteCall) => number | void;

/** The default export of a rewrite. */
export interface Rewrite {
  /** Implementations by function ID. */
  functions?: Record<string, RewriteFunction>;
  /** Runs once at each world start, after `#minecraft:load`. Subscribe to events and start intervals here. */
  start?(runtime: RewriteRuntime): void;
}
