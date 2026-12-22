import { expect, it } from "vitest";
import { nbt, type NbtTag } from "@je2be/core";
import type { JavaWorld } from "./java-world.ts";
import { collectInitialGameRules } from "./initial-game-rules.ts";

function collect(saved: Record<string, NbtTag>) {
  const world = { gameRules: () => ({ source: "test", entries: new Map(Object.entries(saved)) }) } as unknown as JavaWorld;
  const { report, stopSpawners } = collectInitialGameRules(world);
  return { stopSpawners, covered: report!.covered.map(rule => rule.name), issues: Object.fromEntries(report!.issues.map(issue => [issue.name, issue.severity])) };
}
const off = nbt.byte(0);

it("separates rules that stop progress from minor differences, with a reason for each", () => {
  const result = collect({
    "minecraft:allow_entering_nether_using_portals": off, "minecraft:max_block_modifications": nbt.int(100000), "minecraft:spawn_monsters": off,
    "minecraft:log_admin_commands": off, "minecraft:spawn_patrols": off, "minecraft:spread_vines": off, "axiom:do_block_drops": off,
  });
  expect(result).toEqual({ stopSpawners: false, covered: ["minecraft:max_block_modifications"], issues: {
    "minecraft:allow_entering_nether_using_portals": "action", "minecraft:spawn_monsters": "action",
    "minecraft:log_admin_commands": "caution", "minecraft:spawn_patrols": "caution", "minecraft:spread_vines": "caution", "axiom:do_block_drops": "action",
  } });
});

it("does not warn where BE behaves the same, alone or through another saved rule", () => {
  expect(collect({
    "minecraft:spawn_mobs": off, "minecraft:random_tick_speed": nbt.int(0), "minecraft:spawn_monsters": off, "minecraft:spread_vines": off,
    "minecraft:spawner_blocks_work": off, "minecraft:show_advancement_messages": off, "minecraft:reduced_debug_info": nbt.byte(1),
  })).toEqual({ stopSpawners: true, issues: {}, covered: [
    "minecraft:spawn_monsters", "minecraft:spread_vines", "minecraft:spawner_blocks_work", "minecraft:show_advancement_messages", "minecraft:reduced_debug_info",
  ] });
  // Trial spawners are not stopped, and spawn where BE's doMobSpawning is on.
  expect(collect({ "minecraft:spawner_blocks_work": off })).toEqual({ stopSpawners: true, covered: [], issues: { "minecraft:spawner_blocks_work": "action" } });
});

// Java 1.20.4 to 1.21.1 default to 1, later versions to 0; an updated world keeps 1 under the new name.
it.each(["playersNetherPortalCreativeDelay", "minecraft:players_nether_portal_creative_delay"])("accepts both defaults of %s", name => {
  const tag = (value: number) => name.includes(":") ? nbt.int(value) : nbt.string(String(value));
  for (const value of [0, 1]) expect(collect({ [name]: tag(value) }).issues).toEqual({});
  expect(collect({ [name]: tag(20) }).issues).toEqual({ [name]: "caution" });
});

const convert = (saved: Record<string, NbtTag>) => collectInitialGameRules({ gameRules: () => ({ source: "test", entries: new Map(Object.entries(saved)) }) } as unknown as JavaWorld);

it("gives the runtime a changed block limit (#1016)", () => {
  for (const [name, tag] of [["minecraft:max_block_modifications", nbt.int(1200000)], ["commandModificationBlockLimit", nbt.string("1200000")]] as const) {
    expect(convert({ [name]: tag })).toMatchObject({ maxBlockModifications: 1200000, report: { issues: [], covered: [{ name }] } });
  }
  expect(convert({ "minecraft:max_block_modifications": nbt.int(32768) })).not.toHaveProperty("maxBlockModifications");
  // Command blocks that stay in Bedrock ignore a lower limit.
  expect(convert({ "minecraft:max_block_modifications": nbt.int(100) })).toMatchObject({ maxBlockModifications: 100, report: { issues: [{ severity: "caution" }] } });
});

it("turns the fire spread radius into doFireTick only where BE has the same switch", () => {
  const name = "minecraft:fire_spread_radius_around_player";
  for (const [radius, fire] of [[0, 0], [128, 1]] as const) {
    const { settings, report } = convert({ [name]: nbt.int(radius) });
    expect(settings).toEqual(new Map([["dofiretick", nbt.byte(fire)]]));
    expect(report).toMatchObject({ applied: 1, issues: [], covered: [] });
  }
  for (const radius of [-1, 1, 127, 129]) {
    const { settings, report } = convert({ [name]: nbt.int(radius) });
    expect(settings.size).toBe(0);
    expect(report!.issues).toMatchObject([{ name, value: radius, code: "GAME_RULE_UNSUPPORTED", severity: "action" }]);
  }
});

it("knows spawnChunkRadius of Java 1.20.5 to 1.21.8 and reports only a changed value", () => {
  expect(convert({ spawnChunkRadius: nbt.string("2") }).report).toMatchObject({ applied: 0, issues: [], covered: [] });
  for (const value of [0, 32]) expect(convert({ spawnChunkRadius: nbt.string(String(value)) }).report!.issues)
    .toMatchObject([{ name: "spawnChunkRadius", value, code: "GAME_RULE_UNSUPPORTED", severity: "caution" }]);
});
