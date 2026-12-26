// Java と BDS で同じ操作をするための、設置とつる類の柱の一覧（#1569）。どちらのサーバーからも読むので、サーバーの API を使わない。
export type Face = "up" | "down" | "north" | "south" | "west" | "east";
export type Pos = [x: number, y: number, z: number];
/** A player at `player` looking along `yaw` and `pitch` uses `item` on `face` of `support`, which fills `cell`. */
export interface Placement { name: string; item: string; support: Pos; supportBlock: string; face: Face; cell: Pos; player: Pos; yaw: number; pitch: number }

const yaws = { south: 0, west: 90, north: 180, east: -90 };
const placements: Placement[] = [];
/**
 * `target` is the point looked at, `distance` away from the player on the ground. The feet stand on the floor at y=-60, or on a
 * stone at `feet`: Bedrock places a crafter upward only when the eyes are more than 2 blocks above it.
 */
function add(name: string, item: string, support: Pos, supportBlock: string, face: Face, cell: Pos, target: Pos, yaw: number, distance: number, feet = -60): void {
  const n = placements.length, dx = 3 + (n % 9) * 6, dz = 3 + Math.floor(n / 9) * 6, r = yaw * Math.PI / 180;
  const at = ([x, y, z]: Pos): Pos => [x + dx, y, z + dz];
  placements.push({name, item, support: at(support), supportBlock, face, cell: at(cell), yaw,
    player: at([target[0] + Math.sin(r) * distance, feet, target[2] - Math.cos(r) * distance]),
    pitch: Math.atan2(feet + 1.62 - target[1], distance) * 180 / Math.PI});
}
for (const [name, yaw] of Object.entries(yaws)) {
  add(`crafter, looking down and ${name}`, "crafter", [0, -61, 0], "stone", "up", [0, -60, 0], [0.5, -60, 0.5], yaw, 1.2, -59);
  add(`crafter, looking up and ${name}`, "crafter", [0, -57, 0], "stone", "down", [0, -58, 0], [0.5, -57, 0.5], yaw, 1);
  add(`small_dripleaf, looking ${name}`, "small_dripleaf", [0, -61, 0], "clay", "up", [0, -60, 0], [0.5, -60, 0.5], yaw, 1.2);
}
for (const support of ["stone", "oak_fence"]) for (let i = 0; i < 16; i++) {
  add(`hanging sign under ${support}, yaw ${i * 22.5}`, "oak_hanging_sign", [0, -57, 0], support, "down", [0, -58, 0], [0.5, -57, 0.5], i * 22.5, 1);
}
const sides: [Face, dx: number, dz: number, yaw: number][] = [["north", 0, -1, 0], ["east", 1, 0, 90], ["south", 0, 1, 180], ["west", -1, 0, -90]];
for (const [face, dx, dz, yaw] of sides) for (const turn of [-20, 20]) {
  add(`hanging sign on the ${face} side, yaw ${yaw + turn}`, "oak_hanging_sign", [0, -59, 0], "stone", face, [dx, -59, dz], [0.5 + dx / 2, -58.5, 0.5 + dz / 2], yaw + turn, 1.5);
}
export { placements };

/** Vines from their root to the tip. `dy` is the direction in which they grow. */
export const vines = [
  {name: "kelp", java: ["kelp_plant", "kelp"], bedrock: "kelp", age: "kelp_age", dy: 1, root: "stone"},
  {name: "twisting_vines", java: ["twisting_vines_plant", "twisting_vines"], bedrock: "twisting_vines", age: "twisting_vines_age", dy: 1, root: "stone"},
  {name: "weeping_vines", java: ["weeping_vines_plant", "weeping_vines"], bedrock: "weeping_vines", age: "weeping_vines_age", dy: -1, root: "stone"},
  {name: "cave_vines", java: ["cave_vines_plant", "cave_vines"], bedrock: "cave_vines", age: "growing_plant_age", dy: -1, root: "stone"},
] as const;
/** Body blocks under or over a tip that is taken away, and how far a vine can grow. */
export const body = 3, room = 9;
/** Column `n` of vine `kind`: the cell next to its root. */
export const column = (kind: number, n: number): Pos => [2 + n * 4, vines[kind]!.dy > 0 ? -60 : -50, 46 + kind * 4];
export const columns = 4;
