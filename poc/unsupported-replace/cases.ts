// #997: 支えの要るブロックを、状態の違う同じ種類（または近い種類）のブロックに置き換える組。[Java の前, 後, BE の前, 後]
export const blocks: Record<string, [string, string, string, string]> = {
  lever: ["lever[face=floor,powered=false]", "lever[face=floor,powered=true]", 'lever ["lever_direction"="up_north_south","open_bit"=false]', 'lever ["lever_direction"="up_north_south","open_bit"=true]'],
  button: ["stone_button[face=floor,powered=false]", "stone_button[face=floor,powered=true]", 'stone_button ["facing_direction"=1,"button_pressed_bit"=false]', 'stone_button ["facing_direction"=1,"button_pressed_bit"=true]'],
  pressurePlate: ["light_weighted_pressure_plate[power=0]", "light_weighted_pressure_plate[power=5]", 'light_weighted_pressure_plate ["redstone_signal"=0]', 'light_weighted_pressure_plate ["redstone_signal"=5]'],
  rail: ["rail[shape=north_south]", "rail[shape=east_west]", 'rail ["rail_direction"=0]', 'rail ["rail_direction"=1]'],
  repeater: ["repeater[delay=1]", "repeater[delay=3]", 'unpowered_repeater ["repeater_delay"=0]', 'unpowered_repeater ["repeater_delay"=2]'],
  torch: ["torch", "soul_torch", 'torch ["torch_facing_direction"="top"]', 'soul_torch ["torch_facing_direction"="top"]'],
  ladder: ["ladder[facing=north]", "ladder[facing=south]", 'ladder ["facing_direction"=2]', 'ladder ["facing_direction"=3]'],
  lantern: ["lantern[hanging=false]", "soul_lantern[hanging=false]", 'lantern ["hanging"=false]', 'soul_lantern ["hanging"=false]'],
  candle: ["candle[candles=1]", "candle[candles=3]", 'candle ["candles"=0]', 'candle ["candles"=2]'],
  carpet: ["white_carpet", "red_carpet", "white_carpet", "red_carpet"],
  sign: ["oak_sign[rotation=0]", "oak_sign[rotation=4]", 'standing_sign ["ground_sign_direction"=0]', 'standing_sign ["ground_sign_direction"=4]'],
  flower: ["poppy", "dandelion", "poppy", "dandelion"],
  snow: ["snow[layers=1]", "snow[layers=4]", 'snow_layer ["height"=0]', 'snow_layer ["height"=3]'],
};

/** #1235: 向きごとの支え。at は支えの位置（置く場所からの差）、supports はコーパスで支えになっているブロック（Java の名前, BE の名前）。none は支えなし。 */
export interface Placement { java: string; be: string; at: [number, number, number]; supports: Record<string, [string, string]> }
const stone: [string, string] = ["stone", "stone"], none: [string, string] = ["air", "air"];
const floor: [number, number, number] = [0, -1, 0];
export const placements: Record<string, Placement> = {
  ...Object.fromEntries([["stone", "stone"], ["polished_blackstone", "polished_blackstone"], ["oak", "wooden"], ["pale_oak", "pale_oak"]].flatMap(([java, be]) => [
    [`${java} button, floor`, {java: `${java}_button[face=floor,facing=north]`, be: `${be}_button ["facing_direction"=1]`, at: floor, supports: {
      none, stone, commandBlock: ["command_block", "command_block"], lamp: ["redstone_lamp", "redstone_lamp"], lodestone: ["lodestone", "lodestone"], log: ["cherry_log", "cherry_log"]}}],
    [`${java} button, wall`, {java: `${java}_button[face=wall,facing=north]`, be: `${be}_button ["facing_direction"=2]`, at: [0, 0, 1], supports: {
      none, stone, bottomSlab: ["warped_slab[type=bottom]", 'warped_slab ["minecraft:vertical_half"="bottom"]']}}],
    [`${java} button, ceiling`, {java: `${java}_button[face=ceiling,facing=north]`, be: `${be}_button ["facing_direction"=0]`, at: [0, 1, 0], supports: {none, stone}}],
  ] as [string, Placement][])),
  "torch": {java: "torch", be: 'torch ["torch_facing_direction"="top"]', at: floor, supports: {
    none, stone, fence: ["spruce_fence", "spruce_fence"], wall: ["polished_tuff_wall", "polished_tuff_wall"]}},
  "wall torch": {java: "wall_torch[facing=north]", be: 'torch ["torch_facing_direction"="south"]', at: [0, 0, 1], supports: {none, stone}},
  "redstone torch": {java: "redstone_torch", be: 'redstone_torch ["torch_facing_direction"="top"]', at: floor, supports: {none, stone, dirt: ["dirt", "dirt"]}},
  "snow": {java: "snow[layers=1]", be: 'snow_layer ["height"=0]', at: floor, supports: {
    none, stone, terracotta: ["red_glazed_terracotta", "red_glazed_terracotta"], grass: ["grass_block", "grass_block"], snowBlock: ["snow_block", "snow"]}},
  "rail": {java: "rail[shape=north_south]", be: 'rail ["rail_direction"=0]', at: floor, supports: {none, stone}},
};
/** One row per block, support and command. Each has its own place, so that all of them can be waited for at once. */
export const placementCases = Object.entries(placements).flatMap(([block, {java, be, at, supports}]) =>
  Object.entries(supports).flatMap(([support, ids]) => ["setblock", "fill"].map(method => ({block, java, be, at, support, ids, method}))))
  .map((row, i) => {
    const [x, y, z] = [2 + i % 15 * 4, 100, 2 + Math.floor(i / 15) * 4], [dx, dy, dz] = row.at;
    return {...row, x, y, z, place: `${x} ${y} ${z}`, supportPlace: `${x + dx} ${y + dy} ${z + dz}`};
  });
