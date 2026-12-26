/**
 * Values of another type in predicates, loot tables and advancements, which Java read before 1.20.2 (#1682).
 * The test entity is a zombie that is not on fire, with the score 3, on farmland of moisture 7 and next to a closed fence gate.
 */
const entity = (predicate: unknown) => ({condition: "minecraft:entity_properties", entity: "this", predicate});
const below = (state: unknown) => ({condition: "minecraft:location_check", offsetY: -1, predicate: {block: {blocks: ["minecraft:farmland"], state}}});
const beside = (state: unknown) => ({condition: "minecraft:location_check", offsetX: 1, predicate: {block: {blocks: ["minecraft:oak_fence_gate"], state}}});
const scores = (range: unknown) => ({condition: "minecraft:entity_scores", entity: "this", scores: {probe: range}});
const check = (range: unknown) => ({condition: "minecraft:value_check", value: 3, range});
const flag = (value: unknown) => entity({flags: {is_on_fire: value}});

/** The forms that every version reads alike come first in each group. */
export const predicates: Record<string, unknown> = {
  state_string: below({moisture: "7"}), state_string_other: below({moisture: "6"}),
  state_number: below({moisture: 7}), state_number_other: below({moisture: 6}),
  state_boolean: beside({open: false}), state_boolean_other: beside({open: true}),
  range_string: below({moisture: {min: "5", max: "7"}}), range_string_other: below({moisture: {min: "5", max: "6"}}),
  range_number: below({moisture: {min: 5, max: 7}}), range_number_other: below({moisture: {min: 5, max: 6}}),
  range_min: below({moisture: {min: 7}}), range_max: below({moisture: {max: 6}}),
  // A limit that the property cannot have.
  range_beyond: below({moisture: {min: 5, max: 9}}),
  range_empty: below({moisture: {}}),

  flag_true: flag(true), flag_false: flag(false),
  flag_string_true: flag("true"), flag_string_false: flag("false"), flag_string_upper: flag("TRUE"), flag_string_other: flag("yes"),
  flag_one: flag(1), flag_zero: flag(0),

  score: scores(3), score_other: scores(4),
  score_string: scores("3"), score_string_other: scores("4"), score_string_fraction: scores("3.7"), score_string_word: scores("x"),
  score_min_string: scores({min: "3"}), score_min_string_other: scores({min: "4"}),
  check_string: check("3"), check_string_other: check("4"),
  time_string: {condition: "minecraft:time_check", value: "-1"},

  type_player: entity({type_specific: {type: "player"}}),
  type_empty: entity({type_specific: {}}), type_missing: entity({type_specific: {gamemode: "creative"}}),
  type_null: entity({type_specific: null}),
  type_empty_vehicle: entity({vehicle: {type_specific: {}}}),
};

const count = (add: unknown) => [{function: "minecraft:set_count", count: 5, add}];
const enchant = (add: unknown) => [{function: "minecraft:set_enchantments", enchantments: {"minecraft:sharpness": 2}}, {function: "minecraft:set_enchantments", enchantments: {"minecraft:sharpness": 1}, add}];
const damage = (add: unknown) => [{function: "minecraft:set_damage", damage: 0.5}, {function: "minecraft:set_damage", damage: 0.25, add}];
const lore = (replace: unknown) => [{function: "minecraft:set_lore", lore: [{text: "a"}]}, {function: "minecraft:set_lore", lore: [{text: "b"}], replace}];
/** Functions on an iron sword (stone for the count), by the value of their boolean field. */
export const booleans = {count, enchant, damage, lore};
export const values: Record<string, unknown> = {true: true, false: false, string_true: "true", string_upper: "TRUE", string_false: "false", string_other: "yes", one: 1, zero: 0};
export const lootTables: Record<string, unknown> = Object.fromEntries(Object.entries(booleans).flatMap(([name, functions]) =>
  Object.entries(values).map(([key, value]) => [`${name}_${key}`,
    {pools: [{rolls: 1, entries: [{type: "minecraft:item", name: name === "count" ? "minecraft:stone" : "minecraft:iron_sword", functions: functions(value)}]}]}])));

const impossible = {trigger: "minecraft:impossible"};
export const advancements: Record<string, unknown> = {
  missing: {criteria: {a: impossible, b: impossible}},
  any: {criteria: {a: impossible, b: impossible}, requirements: [["a", "b"]]},
  empty: {criteria: {a: impossible, b: impossible}, requirements: []},
};
