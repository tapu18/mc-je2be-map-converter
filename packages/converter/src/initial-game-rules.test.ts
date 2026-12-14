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
  expect(result).toEqual({ stopSpawners: false, covered: [], issues: {
    "minecraft:allow_entering_nether_using_portals": "action", "minecraft:max_block_modifications": "action", "minecraft:spawn_monsters": "action",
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
