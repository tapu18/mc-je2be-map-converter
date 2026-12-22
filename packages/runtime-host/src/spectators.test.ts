import { beforeEach, expect, it, vi } from "vitest";

type Vector = {x: number; y: number; z: number};
const fake = vi.hoisted(() => ({entities: new Map<string, any>(), cameras: [] as unknown[][]}));
vi.mock("@minecraft/server", () => ({
  GameMode: {Survival: "Survival", Creative: "Creative", Adventure: "Adventure", Spectator: "Spectator"},
  system: {currentTick: 0},
  world: {getEntity: (id: string) => fake.entities.get(id)},
}));
const {spectate, tickSpectators, watchSpectators} = await import("./spectators.ts");

function add(id: string, typeId: string, location: Vector, rotation = {x: 0, y: 0}) {
  const entity = {
    id, typeId, location, rotation, isValid: true, isSneaking: false, mode: "Spectator", health: 20, dimension: {id: "minecraft:overworld"},
    getRotation() { return this.rotation; }, getGameMode() { return this.mode; }, getDynamicProperty: () => undefined,
    getHeadLocation() { return {...this.location, y: this.location.y + 1.5}; },
    getComponent(name: string) { return name === "minecraft:health" ? {currentValue: this.health} : undefined; },
    tryTeleport(to: Vector, options: {dimension: {id: string}; rotation?: {x: number; y: number}}) {
      this.location = {...to};
      this.dimension = options.dimension;
      if (options.rotation) this.rotation = {...options.rotation};
      return true;
    },
    camera: {
      setCamera: (preset: string, options: {location: Vector; rotation: {x: number; y: number}}) => { fake.cameras.push([preset, options.location, options.rotation]); },
      clear: () => { fake.cameras.push(["clear"]); },
    },
  };
  fake.entities.set(id, entity);
  return entity;
}
const take = () => fake.cameras.splice(0);

let player: ReturnType<typeof add>, guide: ReturnType<typeof add>;
beforeEach(() => {
  spectate("p", undefined);
  player = add("p", "minecraft:player", {x: 0, y: 0, z: 0});
  guide = add("g", "minecraft:armor_stand", {x: 5, y: 10, z: 5}, {x: 20, y: 30});
  take();
});

it("puts the camera at Java's eyes of the target and follows from one call", () => {
  spectate("p", "g");
  expect(player.location).toEqual({x: 5, y: 10, z: 5});
  // Java turns the player in their next tick.
  expect(player.rotation).toEqual({x: 0, y: 0});
  expect(take()).toEqual([["minecraft:free", {x: 5, y: 11.7775, z: 5}, {x: 20, y: 30}]]);
  tickSpectators();
  expect(player.rotation).toEqual({x: 20, y: 30});
  expect(take()).toEqual([]);
  guide.location = {x: 6, y: 10, z: 5};
  tickSpectators();
  expect(player.location).toEqual(guide.location);
  expect(take()).toEqual([["minecraft:free", {x: 6, y: 11.7775, z: 5}, {x: 20, y: 30}]]);
});

it("does nothing when a map repeats the call every tick, and refreshes a still camera", () => {
  spectate("p", "g");
  take();
  for (let i = 0; i < 20; i++) { spectate("p", "g"); tickSpectators(); }
  expect(take()).toHaveLength(1);
});

it.each<[string, () => void]>([
  ["spectate without a target", () => spectate("p", undefined)],
  ["another game mode", () => { player.mode = "Adventure"; }],
  ["sneaking", () => { player.isSneaking = true; }],
  ["a target that is gone", () => { guide.isValid = false; }],
  ["a target that plays its death", () => { guide.health = 0; }],
  ["a dead player", () => { player.health = 0; }],
  ["a command that moves the player", () => { const settle = watchSpectators()!; player.location = {x: 9, y: 9, z: 9}; settle(); }],
  ["a command block of BE that moves the player far", () => { player.location = {x: 5, y: 10, z: 20}; }],
  ["a command block of BE that moves the player to another dimension", () => { player.dimension = {id: "minecraft:nether"}; }],
  ["a command that changes the game mode and back within a tick", () => {
    for (const mode of ["Adventure", "Spectator"]) { const settle = watchSpectators(); player.mode = mode; settle?.(); }
  }],
])("clears the camera once and lets go after %s", (_label, end) => {
  spectate("p", "g");
  take();
  end();
  tickSpectators();
  tickSpectators();
  expect(take()).toEqual([["clear"]]);
  expect(watchSpectators()).toBeUndefined();
});

it("keeps spectating through commands that leave the player alone", () => {
  spectate("p", "g");
  const settle = watchSpectators()!;
  guide.location = {x: 7, y: 10, z: 5};
  settle();
  tickSpectators();
  expect(player.location).toEqual(guide.location);
});

it("puts a player back who drifts by their own input, and follows a target that jumps", () => {
  spectate("p", "g");
  player.location = {x: 6, y: 10.5, z: 5};
  tickSpectators();
  expect(player.location).toEqual(guide.location);
  guide.location = {x: 500, y: 10, z: 5};
  tickSpectators();
  tickSpectators();
  expect(player.location).toEqual(guide.location);
  expect(take().filter(([name]) => name === "clear")).toEqual([]);
});

it("forgets a player who left, without touching the camera", () => {
  spectate("p", "g");
  take();
  fake.entities.delete("p");
  tickSpectators();
  expect(take()).toEqual([]);
  expect(watchSpectators()).toBeUndefined();
});

it("reports a camera BE refuses once, and tries again", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  spectate("p", "g");
  const {setCamera} = player.camera;
  player.camera.setCamera = () => { throw Error("refused"); };
  for (let i = 0; i < 2; i++) { guide.location = {x: 20 + i, y: 10, z: 5}; tickSpectators(); }
  expect(warn.mock.calls).toEqual([["[je2be] spectate failed: Error: refused"]]);
  player.camera.setCamera = setCamera;
  take();
  tickSpectators();
  expect(take()).toHaveLength(1);
  warn.mockRestore();
});
