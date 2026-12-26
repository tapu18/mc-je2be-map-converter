import AdmZip from "adm-zip";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { displayModel, nbt, parseSnbt, prepareDisplay, selectItemModel, serializeStorage, type NbtCompound } from "@je2be/core";
import { collectDisplayModels, writeDisplayPack } from "./display-pack.ts";
import { png } from "./png-fixture.ts";
import { checkPng } from "./png.ts";
import { readResourcePack, ResourcePackModels } from "./resource-pack.ts";

const dirs: string[] = [];
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), "je2be-resource-pack-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

const JE1204 = 3700, JE263 = 5023;
type Files = Record<string, unknown>;
const pack = (files: Files, dataVersion = JE1204, mcmeta: unknown = {pack: {pack_format: 22, description: ""}}) => new ResourcePackModels(
  new Map(Object.entries({"pack.mcmeta": mcmeta, ...files}).map(([path, value]) => [path, Buffer.isBuffer(value) ? value : Buffer.from(typeof value === "string" ? value : JSON.stringify(value))])), dataVersion);
const model = (name: string) => `assets/demo/models/${name}.json`;
const item = (name: string) => `assets/minecraft/models/item/${name}.json`;
const texture = (name: string) => `assets/demo/textures/${name}.png`;
const faces = (reference: string, ...names: string[]) => Object.fromEntries(names.map(name => [name, {uv: [0, 0, 16, 8], texture: reference}]));
const box = (reference = "#all") => ({textures: {all: "demo:red"}, elements: [{from: [0, 0, 0], to: [8, 4, 2], faces: faces(reference, "north", "up")}]});
const stack = (id: string, data?: string) => parseSnbt(`{item:{id:"minecraft:${id}",count:1${data ? `,components:{"minecraft:custom_model_data":${data}}` : ""}}}`) as NbtCompound;
const project = (resources: ResourcePackModels, id: string, data?: string) => displayModel("minecraft:item_display", prepareDisplay("minecraft:item_display", stack(id, data)), resources.items);
const at = (name: string, context = "none") => ({pack: name, context, offset: [0, 0, 0] as [number, number, number], scale: [1, 1, 1] as [number, number, number]});

describe("choosing a model", () => {
  it("uses the last override that the model data reaches before 1.21.4", () => {
    const resources = pack({
      [item("shield")]: {textures: {}, overrides: [
        {predicate: {custom_model_data: 1}, model: "demo:one"}, {predicate: {custom_model_data: 5}, model: "demo:five"},
        {predicate: {custom_model_data: 7}, model: "demo:none"}, {predicate: {custom_model_data: 9, blocking: 1}, model: "demo:one"},
      ]},
      [model("one")]: box(), [model("five")]: box(), [model("none")]: {textures: {}}, [texture("red")]: png(2, 2),
    });
    const chosen = (data?: string) => project(resources, "shield", data).packed?.pack;
    expect([undefined, "{floats:[1f]}", "{floats:[4f]}", "{floats:[6f]}", "{floats:[7f]}", "{strings:[\"a\"]}"].map(chosen)).toEqual([undefined, "demo:one", "demo:one", "demo:five", undefined, undefined]);
    // Java 1.20.4 stores tools with a `Damage` that keeps the old form of the stack.
    const old = parseSnbt('{item:{id:"minecraft:shield",Count:1b,tag:{Damage:0,CustomModelData:5}}}') as NbtCompound;
    expect(displayModel("minecraft:item_display", prepareDisplay("minecraft:item_display", old), resources.items).packed?.pack).toBe("demo:five");
    // An empty model shows nothing, on purpose.
    expect(project(resources, "shield", "{floats:[7f]}").warnings).toEqual([]);
    expect(resources.usedIssues(["minecraft:shield"], [])).toEqual([expect.stringContaining("blocking")]);
  });

  it("reads item definitions from 1.21.4 on", () => {
    const definition = {model: {
      type: "minecraft:range_dispatch", property: "minecraft:custom_model_data", index: 1, scale: 2,
      entries: [{threshold: 8, model: {type: "model", model: "demo:five"}}, {threshold: 2, model: {type: "model", model: "demo:one"}}],
      fallback: {type: "select", property: "custom_model_data", cases: [{when: ["a", "b"], model: {type: "model", model: "demo:one"}}],
        fallback: {type: "condition", property: "custom_model_data", on_true: {type: "model", model: "demo:five"},
          on_false: {type: "select", property: "display_context", cases: [{when: "none", model: {type: "empty"}}], fallback: {type: "model", model: "demo:one"}}}},
    }};
    const files = {"assets/minecraft/items/shield.json": definition, [item("shield")]: {overrides: [{predicate: {}, model: "demo:five"}]}, [model("one")]: box(), [model("five")]: box(), [texture("red")]: png(2, 2)};
    const resources = pack(files, JE263);
    const chosen = (data?: string) => project(resources, "shield", data).packed?.pack;
    expect(["{floats:[0f,1f]}", "{floats:[0f,4f]}", "{strings:[\"b\"]}", "{flags:[1b]}", undefined].map(chosen)).toEqual(["demo:one", "demo:five", "demo:one", "demo:five", undefined]);
    // Java 1.20.4 reads only the overrides of the same pack.
    expect(project(pack(files), "shield").packed?.pack).toBe("demo:five");
  });

  it("keeps the vanilla model where the pack has none, and reports what it cannot show", () => {
    const resources = pack({"assets/minecraft/items/shield.json": {model: {type: "special"}}, "assets/minecraft/items/stick.json": {model: {type: "model", model: "item/apple"}}}, JE263);
    expect(project(resources, "stick").model?.texture).toBe("textures/items/apple");
    expect(project(resources, "diamond").model?.texture).toBe("textures/items/diamond");
    expect(project(resources, "shield").warnings).toEqual([expect.stringContaining("special")]);
    expect(selectItemModel(resources.items["minecraft:shield"]!, undefined, "none")).toEqual({error: expect.stringContaining("special")});
  });

  it("lays the overlays of the world's version over the pack", () => {
    const files = {[item("shield")]: {overrides: [{predicate: {}, model: "demo:base"}]}, [model("base")]: box(), [model("new")]: box(), [texture("red")]: png(2, 2),
      [`later/${item("shield")}`]: {overrides: [{predicate: {}, model: "demo:new"}]}};
    const mcmeta = (formats: unknown) => ({pack: {pack_format: 34, description: ""}, overlays: {entries: [{directory: "later", formats}]}});
    expect(project(pack(files, JE1204, mcmeta(22)), "shield").packed?.pack).toBe("demo:new");
    expect(project(pack(files, JE1204, mcmeta([32, 34])), "shield").packed?.pack).toBe("demo:base");
    expect(project(pack(files, 3955, mcmeta([32, 34])), "shield").packed?.pack).toBe("demo:new");
  });
});

describe("baking a model", () => {
  const only = (definition: unknown, files: Files = {}) => pack({[item("shield")]: {parent: "demo:one"}, [model("one")]: definition, [texture("red")]: png(2, 2), [texture("blue")]: png(2, 2, 1), ...files});
  const id = "minecraft:item/shield";

  it("moves elements into the axes of a Bedrock geometry", () => {
    const [part] = only(box()).bake({...at(id), offset: [1, 2, 3], scale: [2, 1, 1]});
    // x runs the other way, and the display's own offset is turned half around.
    expect(part!.bone).toEqual({name: "root", pivot: [16, 32, -48], cubes: [{origin: [16, 24, -56], size: [16, 4, 2], uv: {
      north: {uv: [0, 0], uv_size: [16, 8]}, up: {uv: [16, 8], uv_size: [-16, -8]},
    }}]});
    expect(part!.formatVersion).toBe("1.12.0");
  });

  it("applies the display transform of the context", () => {
    const resources = only({...box(), display: {fixed: {rotation: [0, 90, 0], translation: [0, 1, 0], scale: [0.5, 0.5, 0.5]}}});
    expect(resources.bake(at(id, "fixed"))[0]!.bone).toMatchObject({pivot: [0, 1, 0], rotation: [0, -90, 0], cubes: [{origin: [0, -3, -4], size: [4, 2, 1]}]});
    expect(resources.bake(at(id))[0]!.bone).not.toHaveProperty("rotation");
    expect(resources.sheared({...at(id, "fixed"), scale: [1, 2, 1]})).toBe(true);
    expect(resources.sheared({...at(id), scale: [1, 2, 1]})).toBe(false);
  });

  it("splits a model by texture and keeps turned elements and faces", () => {
    const definition = {textures: {a: "demo:red", b: "#c", c: "demo:blue"}, elements: [{from: [0, 0, 0], to: [16, 16, 16], rotation: {axis: "y", angle: 45, origin: [8, 0, 8]},
      faces: {north: {texture: "#a", rotation: 90}, south: {texture: "#b", uv: [0, 0, 4, 4], rotation: 180}}}]};
    const parts = only(definition).bake(at(id));
    expect(parts.map(({formatVersion}) => formatVersion)).toEqual(["1.21.0", "1.12.0"]);
    expect(parts[0]!.bone.cubes).toMatchObject([{pivot: [0, -8, 0], rotation: [0, -45, 0], uv: {north: {uv: [0, 0], uv_size: [16, 16], uv_rotation: 90}}}]);
    expect(parts[1]!.bone.cubes).toMatchObject([{uv: {south: {uv: [4, 4], uv_size: [-4, -4]}}}]);
    expect(new Set(parts.map(({texture}) => texture.path)).size).toBe(2);
  });

  it("draws generated sprites and the vanilla cubes", () => {
    const sprite = only({parent: "item/generated", textures: {layer0: "demo:red", layer1: "demo:blue"}}).bake(at(id));
    expect(sprite.map(({bone}) => (bone.cubes as {size: number[]}[])[0]!.size)).toEqual([[16, 16, 0], [16, 16, 0.02]]);
    const cube = only({parent: "minecraft:block/cube_all", textures: {all: "block/stone"}}).bake(at(id));
    expect(cube).toMatchObject([{texture: {path: "textures/blocks/stone"}, bone: {cubes: [{origin: [-8, -8, -8], size: [16, 16, 16]}]}}]);
    expect(cube[0]!.texture.file).toBeUndefined();
  });

  it("holds an animated texture at its first frame", () => {
    const resources = only(box(), {[texture("red")]: png(2, 8), [`${texture("red")}.mcmeta`]: {animation: {}}});
    expect(resources.bake(at(id))[0]!.texture).toMatchObject({width: 16, height: 64});
    expect(resources.usedIssues([], [id])).toEqual([expect.stringContaining("アニメーション")]);
  });

  it.each([
    ["a broken texture", {[texture("red")]: png(2, 2).fill(0, 45, 50)}, "PNG の CRC"],
    ["a text file as a texture", {[texture("red")]: "not a png"}, "PNG ではない"],
    ["a huge texture", {[texture("red")]: png(5000, 1)}, "大きすぎる"],
    ["pixels that expand without end", {[texture("red")]: png(2, 2, 0, deflateSync(Buffer.alloc(10_000_000)))}, "展開できない"],
    ["missing pixels", {[texture("red")]: png(64, 64, 0, deflateSync(Buffer.alloc(10)))}, "画素が足りない"],
    ["a loop of parents", {[model("one")]: {parent: "demo:one"}}, "循環"],
    ["a model drawn by code", {[model("one")]: {parent: "builtin/entity"}}, "builtin/entity"],
    ["an unknown parent", {[model("one")]: {parent: "block/stairs"}}, "minecraft:block/stairs"],
    ["broken JSON", {[model("one")]: "{"}, "モデル minecraft:item/shield"],
  ])("skips a model with %s", (_, files, reason) => {
    const projection = project(only(box(), files), "shield");
    expect(projection.packed).toBeUndefined();
    expect(projection.warnings).toEqual([expect.stringContaining(reason)]);
  });

  it("draws the other faces when one texture is broken", () => {
    const definition = {textures: {a: "demo:red", b: "demo:gone"}, elements: [{from: [0, 0, 0], to: [16, 16, 16], faces: {...faces("#a", "north"), ...faces("#b", "south")}}]};
    const resources = only(definition);
    expect(resources.bake(at(id))).toHaveLength(1);
    expect(resources.usedIssues([], [id])).toEqual([expect.stringContaining("demo:gone")]);
  });
});

it("checks the ZIP like a data pack", () => {
  const file = join(tmp(), "resources.zip"), zip = new AdmZip();
  zip.addFile("pack.mcmeta", Buffer.from("{}"));
  zip.addFile("assets/a.txt", Buffer.alloc(5000));
  zip.writeZip(file);
  expect(readResourcePack(file, JE1204).items).toEqual({});
  expect(() => readResourcePack(file, JE1204, {files: 1, bytes: 10_000})).toThrow("file count");
  expect(() => readResourcePack(file, JE1204, {files: 10, bytes: 2000})).toThrow("expanded size");
  writeFileSync(file, "PK?");
  expect(() => readResourcePack(file, JE1204)).toThrow();
});

it("accepts the size of a valid PNG", () => { expect(checkPng(png(3, 5))).toEqual({width: 3, height: 5}); });

it("generates the models that commands can switch a display to, at the place of the display", () => {
  const resources = pack({
    [item("shield")]: {overrides: [1, 2, 3].map(n => ({predicate: {custom_model_data: n}, model: ["demo:one", "demo:two", "demo:none"][n - 1]}))},
    [model("one")]: box(), [model("two")]: {...box(), textures: {all: "demo:blue"}}, [model("none")]: {}, [texture("red")]: png(2, 2), [texture("blue")]: png(2, 2, 1),
  });
  const input = stack("shield", "{floats:[3f]}");
  input.value.set("transformation", nbt.compound({translation: nbt.list("float", [0, 1, 0].map(nbt.float)), scale: nbt.list("float", [1, 1, 1].map(nbt.float))}));
  const entities = [{type: "je2be:item_display", displayNbt: serializeStorage(prepareDisplay("minecraft:item_display", input))}];
  expect(collectDisplayModels(entities, {}, undefined, resources).catalog[0]!.models).toEqual([]);

  // Only whether a line can write an item matters here, not what it writes.
  const line = '{"name":"data","path":["item"]}';
  const {catalog, itemModels, resourceIssues} = collectDisplayModels(entities, {}, {schemaVersion: 1, packs: [{functions: {"demo:a": [line]}, tags: {}}]}, resources);
  expect(catalog[0]!.models.map(([, found]) => "pack" in found && [found.pack, found.offset[1]])).toEqual([["demo:one", 0], ["demo:one", 1], ["demo:two", 0], ["demo:two", 1]]);
  expect(Object.keys(itemModels!)).toEqual(["minecraft:shield"]);
  expect(resourceIssues).toEqual([]);

  const world = tmp(), {modelIds} = writeDisplayPack(world, catalog, resources), out = join(world, "resource_packs/je2be_display");
  expect(modelIds).toHaveLength(4);
  const {textures, geometry} = JSON.parse(readFileSync(join(out, "entity/item_display.entity.json"), "utf8"))["minecraft:client_entity"].description;
  expect(textures.model_1).toBe(textures.model_2);
  expect(textures.model_3).not.toBe(textures.model_1);
  expect(readFileSync(join(out, `${textures.model_3}.png`))).toEqual(png(2, 2, 1));
  const geometries = JSON.parse(readFileSync(join(out, "models/entity/item_display.geo.json"), "utf8"))["minecraft:geometry"] as {description: {identifier: string}}[];
  expect(geometries.map(({description}) => description.identifier)).toEqual(Object.values(geometry));
});

