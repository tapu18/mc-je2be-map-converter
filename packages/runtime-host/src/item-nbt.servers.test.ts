import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockServer, JavaServer, paths } from "@je2be/bridge";
import { javaGrammarSources, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { buildMcstructure, CommandParser, nbt, normalizeCommandIR, parseSnbt, readPredicate, serializeStorage, type NbtCompound, toCommandIR } from "@je2be/core";
import { expect, it } from "vitest";
import { legacyInventoryPredicates, legacyItemPredicates, legacyItemResults, legacyStacks } from "../../bridge/src/scenario/predicates-legacy-nbt.ts";
import { jsonLines, waitForLog, writeStructure } from "../../bridge/src/poc-kit.ts";

const target = "@e[tag=dropped,limit=1]";
// Java's results for a stand wearing the same three stacks (#582). Bedrock item commands cannot create these components yet.
const componentScenario = new URL("../../../scenarios/datapack/predicate-item-components", import.meta.url);
const componentDefinitions = Object.entries((JSON.parse(readFileSync(new URL(componentScenario + ".json"), "utf8")) as {datapack: {predicates: Record<string, unknown>}}).datapack.predicates);
const componentScores = (JSON.parse(readFileSync(new URL(componentScenario + ".java.json"), "utf8")) as {state: {scores: {r: Record<string, number>}}}).state.scores.r;
const itemCommands = [
  `data get entity ${target} Item.count`,
  `data modify entity ${target} Item.count set value 2`,
  `data get entity ${target} PickupDelay`,
  `data remove entity ${target} Item`,
  `data get entity ${target} Item.count`,
];
const mobs = ["armor_stand", "zombie", "skeleton", "piglin", "villager_v2", "minecart", "chest_minecart", "hopper_minecart"];
const stand = "@e[type=armor_stand,tag=legacy_gear,limit=1]";
const legacyCommands = [
  `data get entity ${stand} HandItems[{id:"minecraft:feather"}].count`,
  `data get entity ${stand} ArmorItems[{id:"minecraft:diamond_helmet"}].count`,
  `data modify entity ${stand} HandItems set value [{},{}]`,
  `data modify entity ${stand} HandItems set value [{},{}]`,
  `data get entity ${stand} HandItems`,
  `data modify entity ${stand} ArmorItems[-1] set value {id:"minecraft:iron_helmet",count:1}`,
  `data get entity ${stand} ArmorItems[{id:"minecraft:iron_helmet"}].count`,
];

/** Counts as Java 1.20.4 writes them (#1524). No test player joins a server of that version, so only BDS runs these. */
const legacyCounts: [string, number | undefined][] = [
  ["data get entity GearProbe SelectedItem.Count", 4],
  ["data get entity GearProbe SelectedItem{Count:4b}.Count", 4],
  ["data get entity GearProbe SelectedItem{Count:3b}.Count", undefined],
  ["data get entity GearProbe Inventory[{Slot:2b}].Count", 4],
  ['data get entity GearProbe Inventory[{id:"minecraft:apple",Count:4b}].Count 10', 40],
  ["data get entity GearProbe Inventory[0].Count", 4],
  ["data get entity GearProbe Inventory[{Slot:103b}].Count", 1],
  ["data get entity GearProbe EnderItems[0].Count", 6],
  ["data get entity GearProbe EnderItems[{Slot:5b}].Count", 6],
];

it("compares dropped Item removal and probes BDS equipment, frame and respawn limits", async () => {
  const java = await JavaServer.start();
  try {
    await java.exec("tick freeze");
    await java.exec('summon item 1 90 1 {Tags:["dropped"],PickupDelay:32767s,Item:{id:"minecraft:apple",count:3}}');
    expect(await java.exec(itemCommands[0]!)).toContain("entity data: 3");
    expect(await java.exec(itemCommands[1]!)).toContain("Modified entity data");
    expect(await java.exec(itemCommands[0]!)).toContain("entity data: 2");
    expect(await java.exec(itemCommands[2]!)).toContain("entity data: 32767s");
    const before = await java.exec(`data get entity ${target} UUID`);
    expect(await java.exec(itemCommands[1]!.replace("value 2", "value 1"))).toContain("Modified entity data");
    expect(await java.exec(`data get entity ${target} UUID`)).toBe(before);
    expect(await java.exec(itemCommands[3]!)).toContain("Modified entity data");
    expect(await java.exec(itemCommands[4]!)).toContain("No entity was found");

    await java.exec("setblock 7 90 1 stone");
    await java.exec('summon item_frame 7 90 2 {Tags:["frame"],facing:"south",Item:{id:"minecraft:apple"}}');
    expect(await java.exec("data remove entity @e[tag=frame,limit=1] Item")).toContain("Modified entity data");
    expect(await java.exec("data get entity @e[tag=frame,limit=1] Tags")).toContain('["frame"]');
  } finally { await java.stop(); }

  const version = javaGrammarSources().find(source => source.version === "1.21.4");
  if (!version) throw Error("Java 1.21.4 grammar is missing");
  const grammar = await setupJavaGrammar(version);
  const legacyJava = await JavaServer.start({runtime: {java: grammar.java, serverDirectory: grammar.serverDirectory}});
  try {
    await legacyJava.exec("tick freeze");
    await legacyJava.exec('summon armor_stand 3 90 3 {Tags:["legacy_gear"],HandItems:[{id:"minecraft:feather",count:3},{}],ArmorItems:[{},{},{},{id:"minecraft:diamond_helmet",count:1}]}');
    const expected = ["entity data: 3", "entity data: 1", "Modified entity data", "Nothing changed",
      "entity data: [{}, {}]", "Modified entity data", "entity data: 1"];
    for (const [index, line] of legacyCommands.entries()) expect(await legacyJava.exec(line), line).toContain(expected[index]);
  } finally { await legacyJava.stop(); }

  const root = mkdtempSync(join(tmpdir(), "je2be-item-nbt-"));
  try {
    writeInitPack(root);
    const pack = join(root, "behavior_packs", "je2be_init");
    const main = join(pack, "scripts", "main.js");
    renameSync(main, join(pack, "scripts", "runtime.js"));
    const parser = new CommandParser(JSON.parse(readFileSync(paths.commandsReport, "utf8")), {textFormat: "snbt"});
    const commands = [
      ...itemCommands,
      `data get entity ${target} Item.components."minecraft:custom_data".probe`,
      "data get entity GearProbe Inventory[0].Slot",
      "data get entity GearProbe EnderItems[0].count",
      "data get entity GearProbe SelectedItem.count",
      "data modify entity GearProbe Inventory[0].count set value 2",
      "data remove entity @e[type=item_frame,limit=1] Item",
      "data get entity GearProbe equipment.mainhand.count",
      "data get entity GearProbe equipment.head.count",
      "data get entity GearProbe Inventory",
    ].map(line => {
      const parsed = parser.parse(line);
      if (!parsed.ok) throw parsed.error;
      return toCommandIR(line, parsed.nodes);
    });
    const compile = (lines: string[], from: typeof grammar) => {
      const oldParser = new CommandParser(JSON.parse(readFileSync(from.commandsPath, "utf8")), {textFormat: from.textFormat});
      const irs = lines.map(line => {
        const parsed = oldParser.parse(line);
        if (!parsed.ok) throw parsed.error;
        const normalized = normalizeCommandIR(toCommandIR(line, parsed.nodes), from.version);
        if (!normalized.ok) throw Error(normalized.reason);
        return normalized.ir;
      });
      return JSON.stringify(irs, (_key, value) => value instanceof Map ? {entries: [...value]} : value);
    };
    const wire = compile([...legacyCommands, "data get entity GearProbe Inventory[{Slot:103b}].count",
      "data get entity GearProbe Inventory[{Slot:-106b}].count"], grammar);
    const countWire = compile(legacyCounts.map(([line]) => line), await setupJavaGrammar(javaGrammarSources().find(source => source.version === "1.20.4")!));
    writeStructure(pack, "empty", buildMcstructure({size: [1, 2, 1], blocks: []}));
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const components = serializeStorage(nbt.compound({"minecraft:custom_data": nbt.compound({probe: nbt.short(7)})}));
    const rodComponents = serializeStorage(parseSnbt('{"minecraft:custom_model_data":{strings:["4"],floats:[2f]}}') as NbtCompound);
    writeFileSync(main, `
import { ItemStack, system, world } from "@minecraft/server";
import { register } from "@minecraft/server-gametest";
import { RuntimeSession } from "./runtime.js";
const commands = ${JSON.stringify(commands)};
const revive = (_key, value) => value?.entries && Array.isArray(value.entries) ? new Map(value.entries) : value;
const legacy = JSON.parse(${JSON.stringify(wire)}, revive), counts = JSON.parse(${JSON.stringify(countWire)}, revive);
const attempt = fn => { try { return fn(); } catch (error) { return String(error); } };
register("je2be", "item_player", test => {
  test.spawnSimulatedPlayer({x:0,y:0,z:0}, "GearProbe");
  console.warn("ITEM_PLAYER_READY");
}).structureName("je2be:empty").maxTicks(5000);
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "je2be:item_probe") return;
  const dimension = world.getDimension("overworld");
  const location = {x:1.5, y:90, z:1.5};
  const runtime = new RuntimeSession(undefined, undefined, {itemIds: [
    ["minecraft:apple", "minecraft:apple"], ["minecraft:diamond_sword", "minecraft:diamond_sword"],
    ["minecraft:feather", "minecraft:feather"], ["minecraft:diamond_helmet", "minecraft:diamond_helmet"],
    ["minecraft:iron_helmet", "minecraft:iron_helmet"], ["minecraft:shield", "minecraft:shield"],
    ["minecraft:warped_fungus_on_a_stick", "minecraft:warped_fungus_on_a_stick"], ["minecraft:carrot_on_a_stick", "minecraft:carrot_on_a_stick"],
    ["minecraft:stick", "minecraft:stick"]
  ]});
  const stand = dimension.spawnEntity("minecraft:armor_stand", {x:3,y:90,z:3});
  stand.addTag("legacy_gear");
  stand.runCommand("replaceitem entity @s slot.weapon.mainhand 0 feather 3");
  stand.runCommand("replaceitem entity @s slot.armor.head 0 diamond_helmet 1");
  const legacyResults = legacy.slice(0, ${legacyCommands.length}).map(command => runtime.execute(command).core);
  const run = index => runtime.execute(commands[index]).core;
  const apple = new ItemStack("apple", 3);
  const dropped = dimension.spawnItem(apple, location);
  dropped.addTag("dropped");
  const component = dropped.getComponent("minecraft:item");
  const copy = component.itemStack;
  copy.amount = 2;
  const replacement = dimension.spawnItem(copy, location);
  const respawn = {
    differentId: replacement.id !== dropped.id, count: component.itemStack.amount,
    delay: typeof component.pickupDelay, tagsBeforeCopy: replacement.getTags(),
    copiedTag: replacement.addTag("dropped")
  };
  replacement.remove();
  const read = run(0), write = run(1), delay = run(2);
  const remove = run(3), missing = run(4);
  const sword = new ItemStack("diamond_sword");
  sword.setDynamicProperty("je2be:item_components", ${JSON.stringify(components)});
  const custom = dimension.spawnItem(sword, location);
  custom.addTag("dropped");
  const customRead = run(5);
  const appleCustom = attempt(() => apple.setDynamicProperty("je2be:item_components", "probe"));
  const equipment = Object.fromEntries(${JSON.stringify(mobs)}.map(type => {
    const entity = dimension.spawnEntity("minecraft:" + type, location);
    const replace = entity.runCommand("replaceitem entity @s slot.weapon.mainhand 0 stick 2").successCount;
    const has = entity.runCommand("testfor @s[hasitem={item=stick,location=slot.weapon.mainhand,quantity=2}]").successCount;
    const headReplace = entity.runCommand("replaceitem entity @s slot.armor.head 0 diamond_helmet").successCount;
    const headHas = entity.runCommand("testfor @s[hasitem={item=diamond_helmet,location=slot.armor.head}]").successCount;
    return [type, {
      equippable: !!entity.getComponent("minecraft:equippable"), replace, has, headReplace, headHas,
      inventory: entity.getComponent("minecraft:inventory")?.container?.size ?? null
    }];
  }));
  const frameEntity = attempt(() => dimension.spawnEntity("minecraft:item_frame", location));
  dimension.runCommand("fill 3 89 0 5 91 2 stone");
  dimension.runCommand("setblock 4 90 1 frame");
  const frameBlock = dimension.getBlock({x:4,y:90,z:1});
  const player = world.getPlayers({name:"GearProbe"})[0];
  const inventory = player.getComponent("minecraft:inventory").container;
  const ender = player.getComponent("minecraft:ender_inventory").container;
  inventory.setItem(2, new ItemStack("apple", 4));
  ender.setItem(5, new ItemStack("apple", 6));
  player.selectedSlotIndex = 2;
  const gear = player.getComponent("minecraft:equippable");
  gear.setEquipment("Head", new ItemStack("diamond_helmet"));
  gear.setEquipment("Offhand", new ItemStack("shield"));
  const playerNbt = {equippable:!!gear, inventory:run(6), ender:run(7), selected:run(8), write:run(9),
    mainhand:run(11), head:run(12), inventoryCount:run(13),
    legacySlots:legacy.slice(${legacyCommands.length}).map(command => runtime.execute(command).core),
    legacyCounts:counts.map(command => runtime.execute(command).core).map(({success, result, error}) => success ? result : error)};
  const rod = new ItemStack("warped_fungus_on_a_stick");
  rod.getComponent("minecraft:durability").damage = 10;
  rod.setDynamicProperty("je2be:item_components", ${JSON.stringify(rodComponents)});
  gear.setEquipment("Mainhand", rod);
  gear.setEquipment("Offhand", new ItemStack("arrow"));
  const componentPredicates = {};
  for (const [id, definition] of ${JSON.stringify(componentDefinitions.map(([id, raw]) => [id, readPredicate(raw)]))}) {
    runtime.state.predicates.definitions.set(id, definition);
    componentPredicates[id] = runtime.state.predicates.evaluate(id,
      {executor: player.id, position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"}, runtime.state.host);
  }
  // The tags of Java 1.20.4 on a dropped item and in the inventory (#914). Predicates-legacy compares the same results with Java.
  const legacyItems = {}, legacyInventory = {}, evaluation = {position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};
  const saved = Array.from({length: inventory.size}, (_, slot) => inventory.getItem(slot));
  gear.setEquipment("Offhand", undefined);
  gear.setEquipment("Head", undefined);
  inventory.clearAll();
  for (const {stack: name, id, count, components, nameTag} of ${JSON.stringify(Object.entries(legacyStacks).map(([stack, value]) => ({...value, stack,
    components: "components" in value ? serializeStorage(parseSnbt(value.components) as NbtCompound) : undefined})))}) {
    const stack = new ItemStack(id, count ?? 1);
    if (components) stack.setDynamicProperty("je2be:item_components", components);
    stack.nameTag = nameTag;
    const item = dimension.spawnItem(stack, location);
    inventory.setItem(5, stack);
    for (const [definitions, results, executor] of [[${JSON.stringify(legacyItemPredicates)}, legacyItems, item.id], [${JSON.stringify(legacyInventoryPredicates)}, legacyInventory, player.id]]) {
      for (const [test, definition] of definitions) {
        runtime.state.predicates.definitions.set("legacy:test", definition);
        results[name + "_" + test] = runtime.state.predicates.evaluate("legacy:test", {...evaluation, executor}, runtime.state.host);
      }
    }
    item.remove();
  }
  saved.forEach((stack, slot) => inventory.setItem(slot, stack));
  gear.setEquipment("Head", new ItemStack("diamond_helmet"));
  inventory.setItem(2, new ItemStack("apple", 4));
  gear.setEquipment("Offhand", new ItemStack("shield"));
  const frameRemove = run(10);
  const pickup = dimension.spawnItem(new ItemStack("apple"), player.location);
  for (let tick = 0; tick < 100 && pickup.isValid; tick++) await system.waitTicks(1);
  const pickedUp = !pickup.isValid && (inventory.getItem(2)?.amount === 5 || inventory.getItem(0)?.typeId === "minecraft:apple");
  console.warn("ITEM_NBT_PROBE " + JSON.stringify({
    respawn, read, write, delay, remove, missing, customRead, appleCustom, equipment, frameEntity, frameRemove, playerNbt, pickedUp, legacyResults, componentPredicates, legacyItems, legacyInventory,
    frame: {type: frameBlock.typeId, components: frameBlock.getComponents().map(comp => comp.typeId)}
  }));
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack]});
    try {
      await bds.exec("tickingarea add 0 89 0 15 100 15 item_probe");
      await bds.exec("gametest run je2be:item_player");
      await waitForLog(bds.log, line => line.includes("ITEM_PLAYER_READY"));
      await bds.exec("setblock 8 89 8 stone");
      await bds.exec("tp GearProbe 8.5 90 8.5");
      bds.console("scriptevent je2be:item_probe");
      await waitForLog(bds.log, line => line.includes("ITEM_NBT_PROBE ")).catch(() => { throw Error(bds.log.join("\n")); });
      const [result] = jsonLines<{ equipment: Record<string, unknown> }>(bds.log, "ITEM_NBT_PROBE");
      expect(result).toMatchObject({
        respawn: {differentId: true, count: 3, delay: "undefined", tagsBeforeCopy: [], copiedTag: true},
        read: {success: true, result: 3},
        // The runtime replaces the entity, and the rest of the session finds the new one (#1353).
        write: {success: true, result: 1},
        delay: {success: false, error: expect.stringContaining("pickup delay")},
        remove: {success: true, result: 1},
        missing: {success: false, error: "no entity was found"},
        customRead: {success: true, result: 7},
        appleCustom: expect.stringContaining("Cannot set dynamic properties on stackable items"),
        frameEntity: expect.stringContaining("not a valid entity type"),
        // `type=item_frame` selects only the frames that `summon` created (#1222).
        frameRemove: {success: false, error: "no entity was found"},
        playerNbt: {equippable: true, inventory: {success: true, result: 2}, ender: {success: true, result: 6},
          selected: {success: true, result: 4}, write: {success: false, error: "player NBT cannot be modified"},
          mainhand: {success: false, error: "no elements match the path"}, head: {success: true, result: 1},
          inventoryCount: {success: true, result: 1}, legacySlots: [{success: true, result: 1}, {success: true, result: 1}],
          legacyCounts: legacyCounts.map(([, count]) => count ?? "no elements match the path")},
        pickedUp: true,
        componentPredicates: Object.fromEntries(componentDefinitions.map(([id]) => [id, componentScores["if_" + id.slice("probe:".length)] === 1])),
        legacyItems: legacyItemResults(),
        legacyInventory: legacyItemResults(),
        legacyResults: [3, 1, 1, undefined, 2, 1, 1].map(value => value === undefined
          ? {success: false, error: "nothing changed"} : {success: true, result: value}),
        frame: {type: "minecraft:frame", components: expect.not.arrayContaining(["minecraft:inventory"])},
      });
      for (const type of mobs) {
        const cart = type.endsWith("minecart");
        expect(result?.equipment[type], type).toMatchObject({equippable: false, replace: 1, has: cart ? 0 : 1});
      }
      expect(result?.equipment.armor_stand).toMatchObject({headReplace: 1, headHas: 1});
      expect(result?.equipment.zombie).toMatchObject({headReplace: 1, headHas: 1});
      expect(result?.equipment.piglin).toMatchObject({inventory: 8});
      expect(result?.equipment.villager_v2).toMatchObject({inventory: 8});
    } finally { await bds.stop(); }
  } finally { rmSync(root, {recursive: true, force: true}); }
});
