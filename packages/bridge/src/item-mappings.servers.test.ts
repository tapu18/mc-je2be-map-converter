import { fixedJavaVersion } from "@je2be/converter";
import { expect, it } from "vitest";
import { runBedrockRuntimeActions } from "./scenario/load-tick.ts";
import { runJava } from "./scenario/run.ts";
import type { Scenario } from "./scenario/types.ts";

it("matches Java item IDs across writes, equipment, NBT reads and inventory advancements", async () => {
  const player = "ItemProbe";
  const objective = "item_probe";
  const storage = "probe:items";
  const items = ["stick", "arrow", "book", "birch_planks", "red_concrete"];
  const stand = (tag: string, index: number, item: string, z: number) =>
    `summon armor_stand ${8 + index * 2}.5 -60 ${z}.5 {Tags:["${tag}"],equipment:{mainhand:{id:"minecraft:${item}",count:1}}}`;
  const equipment = (tag: string, id: string) =>
    `data get entity @e[tag=${tag},limit=1] equipment.mainhand{id:"${id}"}.count`;
  const scenario: Scenario = {
    description: "Reversible item mappings (#701)",
    players: [player],
    setup: [
      "gamerule spawn_mobs false",
      `scoreboard objectives add ${objective} dummy`,
      ...items.map((item, index) => stand(`saved_${item}`, index, item, 12)),
    ],
    datapack: {
      advancements: Object.fromEntries(items.map(item => [`probe:${item}`, {
        criteria: {given: {trigger: "minecraft:inventory_changed", conditions: {
          items: [{items: `minecraft:${item}`, count: 2}],
        }}},
        rewards: {function: `probe:reward_${item}`},
      }])),
      functions: Object.fromEntries(items.map(item => [`probe:reward_${item}`, [
        `scoreboard players add grant_${item} ${objective} 1`,
      ]])),
    },
    actions: [
      ...items.flatMap((item, index) => {
        const id = `minecraft:${item}`;
        return [
          {run: `give ${player} ${id}`},
          {run: `data modify storage ${storage} native.${item} set from entity ${player} Inventory[{id:"${id}"}].id`},
          {run: `clear ${player} ${id}`},
          {run: `execute store success score uncleared_${item} ${objective} if data entity ${player} Inventory[{id:"${id}"}]`},
          {run: `item replace entity ${player} hotbar.${index} with ${id}`},
          {run: `data modify storage ${storage} replaced.${item} set from entity ${player} Inventory[{Slot:${index}b}].id`},
          {run: stand(`summoned_${item}`, index, item, 16)},
          {run: `execute store result score saved_${item} ${objective} run ${equipment(`saved_${item}`, id)}`},
          {run: `execute store result score summoned_${item} ${objective} run ${equipment(`summoned_${item}`, id)}`},
        ];
      }),
      {ticks: 4},
      ...items.map(item => ({run: `execute store success score early_${item} ${objective} if entity @a[advancements={probe:${item}=true}]`})),
      ...items.flatMap(item => {
        const id = `minecraft:${item}`;
        return [
          {run: `give ${player} ${id}[minecraft:custom_name={text:"Probe ${item}"}] 2`},
          {run: `data modify storage ${storage} given.${item} set from entity ${player} Inventory[{id:"${id}",count:2}].id`},
        ];
      }),
      {ticks: 4},
    ],
    observe: {scores: [objective], storage: [storage], players: [player]},
  };
  const java = await runJava(scenario);
  const ids = Object.fromEntries(items.map(item => [item, `minecraft:${item}`]));
  expect(java.state.storage?.[storage], java.log.join("\n")).toEqual({native: ids, given: ids, replaced: ids});
  expect(java.state.scores?.[objective]).toEqual(Object.fromEntries(items.flatMap(item => [
    [`saved_${item}`, 1], [`summoned_${item}`, 1], [`grant_${item}`, 1], [`early_${item}`, 0], [`uncleared_${item}`, 0],
  ])));
  const bedrock = await runBedrockRuntimeActions(scenario, fixedJavaVersion);
  const log = bedrock.log.join("\n");
  expect(bedrock.state.storage?.[storage], log).toEqual(java.state.storage?.[storage]);
  expect(bedrock.state.scores?.[objective], log).toEqual(java.state.scores?.[objective]);
  expect(bedrock.state.players?.[player]?.inventory, log).toEqual(java.state.players?.[player]?.inventory);
});
