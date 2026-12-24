import type { FailureCode } from "../diagnostics.ts";

// 失敗の理由を固定の分類に対応づける表（#1283）。smoke:corpus のプローブだけが使い、製品のバンドルには入らない。
// 理由の文字列は ID・座標・関数名を含みうるので、外に出してよいのは分類名だけ。

/**
 * Where a failure comes from. `java`: Java fails the same way. `conversion`: Bedrock or the converter causes it.
 * `observation`: no player or an unloaded chunk, as in a run without players. `undetermined`: the reason does not tell.
 */
export type ReasonOrigin = "java" | "conversion" | "observation" | "undetermined";

const origins = {
  unloaded_position: "observation",
  no_player: "observation",
  no_entity: "java",
  too_many_targets: "java",
  wrong_target: "java",
  unknown_objective: "java",
  unknown_function: "java",
  unknown_resource: "java",
  no_score: "java",
  path_not_found: "java",
  nothing_changed: "java",
  invalid_value: "java",
  trigger_not_enabled: "java",
  out_of_world: "java",
  area_too_large: "java",
  macro_arguments: "java",
  unsupported: "conversion",
  no_be_command: "conversion",
  native_syntax: "conversion",
  no_block_mapping: "conversion",
  ambiguous_block_state: "conversion",
  no_item_mapping: "conversion",
  host_cannot_read: "conversion",
  bedrock_rejected: "conversion",
  macro_shape: "conversion",
  undecodable_line: "conversion",
  rewrite_failed: "conversion",
  native_failed: "undetermined",
  entity_unavailable: "undetermined",
  unloaded_or_other: "undetermined",
  budget_exceeded: "undetermined",
  other: "undetermined",
} as const satisfies Record<string, ReasonOrigin>;

export type FailureReason = keyof typeof origins;
export const reasonOrigins: Readonly<Record<FailureReason, ReasonOrigin>> = origins;
export const isFailureReason = (value: string | undefined): value is FailureReason => value !== undefined && Object.hasOwn(origins, value);

/** Codes that already name one reason. The others are told apart by the text. */
const byCode: Partial<Record<FailureCode, FailureReason>> = {
  UNSUPPORTED: "unsupported", NO_BE_COMMAND: "no_be_command", NATIVE_SYNTAX: "native_syntax", NATIVE_FAILED: "native_failed",
  UNKNOWN_FUNCTION: "unknown_function", BUDGET_EXCEEDED: "budget_exceeded", BEDROCK_FAILED: "rewrite_failed",
};

const texts: Partial<Record<FailureReason, readonly string[]>> = {
  unloaded_position: ["block position not loaded", "block is not loaded", "block NBT store target is not loaded", "lectern destination is not loaded"],
  no_player: ["no player was found", "player is unavailable"],
  no_entity: ["no entity was found", "no execution targets"],
  too_many_targets: ["only one entity is allowed", "only one player is allowed", "expected one score holder"],
  wrong_target: ["a player is required", "not a living entity", "cannot spectate yourself", "markers cannot be spectated",
    "the player is not in spectator mode", "player NBT cannot be modified", "target is invulnerable to the given damage",
    "block NBT store target is not a sign", "target position is not a container", "the entity has no such attribute",
    "item has no durability"],
  unknown_objective: ["unknown objective", "missing objective", "unknown objective or display slot"],
  unknown_function: ["unknown function"],
  unknown_resource: ["unknown bossbar", "unknown advancement", "unknown advancement criterion", "the attribute has no such modifier", "no scheduled function"],
  no_score: ["score missing", "missing score"],
  path_not_found: ["no elements match the path", "source path missing", "missing index", "missing path", "missing target path", "missing storage target"],
  nothing_changed: ["nothing changed", "could not set the block", "no advancement changed", "the effect changed no entity",
    "the game rule already has this value", "display slot unchanged", "objective exists", "bossbar exists",
    "the modifier is already present", "lectern already has the same book and state", "lectern destination is occupied",
    "no destination slots were replaced", "no matching items"],
  invalid_value: ["expected one value", "scaled data must be numeric", "merge values must be compounds", "invalid merge value",
    "substring bounds", "string source must be a string or number", "add and set need a value", "invalid trigger value",
    "score must be a signed 32-bit integer", "the range of the random value is too large", "the range of the random value is too small",
    "the points are above the maximum for the player's level", "invalid schedule delay"],
  trigger_not_enabled: ["trigger not enabled", "no triggers enabled"],
  area_too_large: ["block region exceeds 32768 blocks"],
  macro_arguments: ["macro requires function arguments", "function argument path must select one compound", "function entity arguments unavailable"],
  ambiguous_block_state: ["ambiguous Java block state for this condition"],
  host_cannot_read: ["host cannot read entity equipment", "host cannot read entity slots", "entity collision bounds unavailable"],
  bedrock_rejected: ["sign placement failed", "the summoned entity is unavailable", "summon did not create exactly one identifiable entity"],
  entity_unavailable: ["entity is unavailable"],
  // One message covers an unloaded chunk and another cause.
  unloaded_or_other: ["the fill area is not loaded or is outside the world", "biome position or Java biome mapping unavailable",
    "the target block is not loaded or exposes no container to the Script API",
    "the target block is not loaded or exposes no single container to the Script API"],
};
const exact = new Map(Object.entries(texts).flatMap(([reason, list]) => list.map(text => [text, reason as FailureReason] as const)));

/** Script API error classes, by the name that `String(error)` starts with. */
const errorNames: readonly (readonly [RegExp, FailureReason])[] = [
  [/^(?:LocationInUnloadedChunk|UnloadedChunks)Error\b/, "unloaded_position"],
  [/^LocationOutOfWorldBoundariesError\b/, "out_of_world"],
  [/^InvalidEntityError\b/, "entity_unavailable"],
];

/** Reasons with a variable part. Anchored, so that text from the map cannot choose the reason. */
const patterns: readonly (readonly [RegExp, FailureReason])[] = [
  [/^the block of the item frame at \S+ \S+ \S+ is not loaded$/, "unloaded_position"],
  [/^(?:entity|executor) \S+ is unavailable$/, "entity_unavailable"],
  [/^unknown objective: /, "unknown_objective"],
  [/^the target does not have slot /, "wrong_target"],
  [/^too many blocks in the specified area /, "area_too_large"],
  [/^ambiguous Java block state: /, "ambiguous_block_state"],
  [/^(?:invalid integer: |invalid entity NBT)/, "invalid_value"],
  [/^(?:missing macro argument |invalid macro argument |function \S+ arguments unavailable$)/, "macro_arguments"],
  [/^macro value (?:matches a literal|can be read as another argument|changes argument boundaries)/, "macro_shape"],
  [/^invalid function \S+ line \d+: /, "undecodable_line"],
  [/^no Java block mapping for /, "no_block_mapping"],
  [/^summon falling_block: BE に対応するブロック状態がない/, "no_block_mapping"],
  [/^(?:no unambiguous Bedrock item mapping for |mannequin mainhand has no unambiguous Bedrock item mapping$)/, "no_item_mapping"],
  [/^[a-z ]+ host is unavailable$/, "host_cannot_read"],
  [/^(?:\w+: )?Bedrock (?:rejected|cannot|did not|dropped|has no) /, "bedrock_rejected"],
];

/** The fixed reason of a failure; `other` when the table does not know it. Never returns any part of `error`. */
export function failureReason(code: FailureCode, error: string): FailureReason {
  const known = byCode[code];
  if (known) return known;
  const text = error.replace(/^skipped: /, "");
  for (const [name, reason] of errorNames) if (name.test(text)) return reason;
  const message = text.replace(/^Error: /, "");
  return exact.get(message) ?? patterns.find(([pattern]) => pattern.test(message))?.[1] ?? "other";
}
