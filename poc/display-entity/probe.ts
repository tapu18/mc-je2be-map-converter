import { BlockPermutation, ItemStack, TextPrimitive, system, world } from "@minecraft/server";
import { parseSnbt, serializeStorage, deserializeStorage, type NbtCompound } from "@je2be/core";
import { mergeNbt } from "../../packages/core/src/runtime/nbt-mutation.ts";
import { common, kinds, matrix, rootUpdate, specific, transform, translations } from "./fixtures.ts";

const virtualKey = "probe:display_nbt";
const type = "probe:display";
const dimension = () => world.getDimension("overworld");

function compound(text: string): NbtCompound {
  const tag = parseSnbt(text);
  if (tag.type !== "compound") throw Error("fixture must be a compound");
  return tag;
}

function attempt(fn: () => unknown): boolean {
  try { fn(); return true; } catch { return false; }
}

function actor(tag: string) {
  const entity = dimension().getEntities({type, tags: [tag]})[0];
  if (!entity) throw Error(`missing display probe: ${tag}`);
  return entity;
}

function snapshot() {
  return kinds.map(kind => {
    const entity = actor(kind);
    const encoded = entity.getDynamicProperty(virtualKey);
    if (typeof encoded !== "string") throw Error("missing virtual NBT");
    const expected = compound(`{${common},${specific[kind]},transformation:${kind === "text_display" ? matrix : transform}}`);
    return {
      kind,
      name: entity.nameTag,
      currentScale: entity.getComponent("minecraft:scale")?.value,
      native: dimension().runCommand(`testfor @e[type=${type},tag=${kind}]`).successCount,
      preservesTypedNbt: serializeStorage(deserializeStorage(encoded)) === serializeStorage(expected),
    };
  });
}

async function setUp() {
  const overworld = dimension();
  const notes = [];
  for (const [index, kind] of kinds.entries()) {
    const location = {x: 2.5 + 3 * index, y: 90, z: 2.5};
    const nativeSummon = attempt(() => overworld.spawnEntity<string>(`minecraft:${kind}`, location));
    const entity = overworld.spawnEntity<typeof type>(type, location);
    entity.addTag(kind);
    if (kind === "text_display") entity.nameTag = "Probe!";
    const nbt = compound(`{${common},${specific[kind]},transformation:${kind === "text_display" ? matrix : transform}}`);
    entity.setDynamicProperty(virtualKey, serializeStorage(nbt));
    const scaleBefore = entity.getComponent("minecraft:scale")?.value;
    entity.triggerEvent("probe:scaled");
    notes.push({kind, nativeSummon, scaleBefore});
  }

  const stand = overworld.spawnEntity("minecraft:armor_stand", {x: 2.5, y: 90, z: 5.5});
  stand.nameTag = "Probe\nLine";
  stand.runCommand("replaceitem entity @s slot.weapon.mainhand 0 diamond_sword 1");
  const standItem = stand.runCommand("testfor @s[hasitem={item=diamond_sword,location=slot.weapon.mainhand}]").successCount;

  const sword = new ItemStack("minecraft:diamond_sword");
  const damage = sword.getComponent("minecraft:durability");
  if (!damage) throw Error("missing sword durability");
  damage.damage = 7;
  sword.setDynamicProperty("probe:item_nbt", serializeStorage(compound("{probe:7s}")));
  const item = overworld.spawnItem(sword, {x: 5.5, y: 94, z: 5.5});
  const itemY = item.location.y;
  const block = overworld.getBlock({x: 8, y: 90, z: 5});
  if (!block) throw Error("missing block probe");
  block.setPermutation(BlockPermutation.resolve("minecraft:oak_log", {pillar_axis: "x"}));
  await system.waitTicks(10);
  const custom = actor("block_display");
  const rayHits = (entity: typeof custom) => overworld.getEntitiesFromRay(
    {x: entity.location.x - 1, y: entity.location.y + 0.5, z: entity.location.z}, {x: 1, y: 0, z: 0},
    {maxDistance: 2},
  ).some(hit => hit.entity.id === entity.id);
  const hitTest = {custom: rayHits(custom), stand: rayHits(stand)};
  custom.teleport({x: 12.5, y: 90, z: 2.5});
  const immediateX = custom.location.x;
  await system.waitTicks(1);

  const stack = item.getComponent("minecraft:item")?.itemStack;
  return {
    notes: notes.map(note => {
      const entity = actor(note.kind);
      const timeline = entity.hasTag("probe_timeline");
      const definedAnimation = attempt(() => entity.playAnimation("animation.probe.display"));
      const missingAnimation = attempt(() => entity.playAnimation("animation.probe.missing"));
      return {...note, timeline, definedAnimation, missingAnimation};
    }),
    entities: snapshot(),
    stand: {name: stand.nameTag, mainhand: standItem, scale: stand.getComponent("minecraft:scale")?.value ?? null},
    item: {
      id: stack?.typeId,
      damage: stack?.getComponent("minecraft:durability")?.damage,
      typedCustomData: stack?.getDynamicProperty("probe:item_nbt") === serializeStorage(compound("{probe:7s}")),
      falls: item.location.y < itemY,
    },
    block: {id: block.typeId, axis: block.permutation.getState("pillar_axis")},
    hitTest,
    teleport: {immediateX, nextX: custom.location.x},
  };
}

async function runFrames() {
  const runtime = actor("text_display");
  const compiled = actor("item_display");
  const state = compound(`{transformation:${matrix},start_interpolation:3,interpolation_duration:6}`);
  const samples = [];
  for (const x of translations) {
    // ルートマージ: NBT と投影を更新。専用経路: 変換時に得た軸の値だけを渡す。
    mergeNbt(state, compound(rootUpdate(x)));
    runtime.setDynamicProperty("probe:frames", serializeStorage(state));
    const transformation = state.value.get("transformation");
    if (transformation?.type !== "list") throw Error("matrix list expected");
    runtime.setProperty("probe:x", Number(transformation.value[3]?.value));
    compiled.setProperty("probe:x", x);
    await system.waitTicks(1);
    samples.push([runtime.getProperty("probe:x"), compiled.getProperty("probe:x")]);
  }
  return samples;
}

function textPrimitive() {
  const entity = actor("text_display");
  entity.nameplateRenderDistance = 128;
  const primitive = new TextPrimitive({x: 1, y: 2, z: 3}, "Probe");
  primitive.attachedTo = entity;
  primitive.setText("Probe!\nLine");
  primitive.backgroundColorOverride = {red: 0, green: 1, blue: 0, alpha: 0.25};
  primitive.color = {red: 1, green: 1, blue: 1, alpha: 0.375};
  primitive.useRotation = true;
  primitive.rotation = {x: 15, y: 30, z: 45};
  primitive.scale = 2;
  primitive.maximumRenderDistance = 128;
  primitive.depthTest = true;
  world.primitiveShapesManager.addText(primitive, dimension());
  return {
    nameplateRenderDistance: entity.nameplateRenderDistance,
    count: world.primitiveShapesManager.getShapes().length,
    limit: world.primitiveShapesManager.maxShapes,
    attached: primitive.attachedTo?.id === entity.id,
    text: primitive.text,
    background: primitive.backgroundColorOverride,
    color: primitive.color,
    useRotation: primitive.useRotation,
    rotation: primitive.rotation,
    scale: primitive.scale,
    range: primitive.maximumRenderDistance,
    depthTest: primitive.depthTest,
  };
}

system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:display") return;
  try {
    const operations = {
      setup: setUp, snapshot, frames: runFrames, text: textPrimitive,
      textCount: () => world.primitiveShapesManager.getShapes().length,
    };
    const result = await operations[message as keyof typeof operations]();
    console.warn("DISPLAY_PROBE " + JSON.stringify({op: message, result}));
  } catch (error) {
    console.warn("DISPLAY_PROBE " + JSON.stringify({op: message, error: String(error)}));
  }
});
