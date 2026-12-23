import { beforeEach, expect, it, vi } from "vitest";

type FakeEntity = { typeId: string; tags: Set<string>; killed?: "kill" | "remove";
  removeTag(tag: string): boolean; remove(): void; runCommand(command: string): {successCount: number} };
const fake = vi.hoisted(() => ({entities: [] as FakeEntity[]}));
vi.mock("@minecraft/server", () => ({
  world: {getDimension: (id: string) => ({getEntities: ({tags}: {tags: string[]}) =>
    id === "overworld" ? fake.entities.filter(e => tags.every(t => e.tags.has(t))) : []})},
}));
import { droplessKillTarget, killTargets } from "./kill.ts";

const entity = (typeId: string): FakeEntity => {
  const e: FakeEntity = {typeId, tags: new Set(),
    removeTag: tag => e.tags.delete(tag),
    remove: () => { e.killed = "remove"; },
    runCommand: command => { expect(command).toBe("kill @s"); e.killed = "kill"; return {successCount: 1}; }};
  return e;
};
beforeEach(() => { fake.entities.length = 0; });

it("防具立てを選びうる kill だけを、落下物のない kill に回す", () => {
  expect(droplessKillTarget("kill @e[type=armor_stand,tag=a]")).toBe("@e[type=armor_stand,tag=a]");
  expect(droplessKillTarget("kill @e[tag=a]")).toBe("@e[tag=a]");
  expect(droplessKillTarget("kill @e[type=!item]")).toBe("@e[type=!item]");
  expect(droplessKillTarget("kill")).toBe("@s");
  expect(droplessKillTarget("kill @s")).toBe("@s");
  expect(droplessKillTarget("kill @r[type=minecraft:armor_stand]")).toBe("@r[type=minecraft:armor_stand]");
  for (const command of ["kill @e[type=item]", "kill @e[tag=a,type=minecraft:zombie]", "kill @e[type=!armor_stand]",
    "kill @a", "kill @p[r=3]", "kill Steve", "say kill @e", "killx @e"]) {
    expect(droplessKillTarget(command), command).toBeUndefined();
  }
});

it("額縁があるときは、額縁を選びうる kill も回す（#1222）", () => {
  for (const command of ["kill @e[type=je2be:item_frame]", "kill @e[tag=a,type=je2be:glow_item_frame]", "kill @e[type=!armor_stand]"]) {
    expect(droplessKillTarget(command), command).toBeUndefined();
    expect(droplessKillTarget(command, true), command).toBe(command.slice("kill ".length));
  }
  for (const command of ["kill @e[type=item]", "kill @a"]) expect(droplessKillTarget(command, true), command).toBeUndefined();
});

it("BE の選択で印を付けた対象を、防具立ては削除、ほかは kill @s で消す", () => {
  const stand = entity("minecraft:armor_stand"), zombie = entity("minecraft:zombie"), other = entity("minecraft:armor_stand");
  fake.entities.push(stand, zombie, other);
  const commands: string[] = [];
  const killed = killTargets({runCommand: command => {
    commands.push(command);
    stand.tags.add("je2be_kill"); zombie.tags.add("je2be_kill");
  }}, "execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet", "@e[tag=a]");
  expect(commands).toEqual(["execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet as @e[tag=a] run tag @s add je2be_kill"]);
  expect(killed).toBe(2);
  expect([stand.killed, zombie.killed, other.killed]).toEqual(["remove", "kill", undefined]);
  expect([...stand.tags, ...zombie.tags]).toEqual([]);
});

it("選択に失敗したら付いた印を外し、何も消さない", () => {
  const stand = entity("minecraft:armor_stand");
  fake.entities.push(stand);
  expect(() => killTargets({runCommand: () => { stand.tags.add("je2be_kill"); throw Error("syntax error"); }}, "execute", "@e[")).toThrow("syntax error");
  expect(stand.killed).toBeUndefined();
  expect(stand.tags.size).toBe(0);
});
