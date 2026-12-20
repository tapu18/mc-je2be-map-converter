import { beforeEach, expect, it, vi } from "vitest";

const players = vi.hoisted(() => [] as {name: string; onScreenDisplay: {setActionBar(text: unknown): void}}[]);
vi.mock("@minecraft/server", () => ({world: {getAllPlayers: () => players}}));
import { RuntimeState } from "@je2be/core/host";
import { BossbarDisplay, yieldActionBar } from "./bossbars.ts";

const text = (value: string) => ({type: "string" as const, value});
let sent: [string, string][];
beforeEach(() => {
  sent = [];
  players.splice(0, players.length, ...["Alice", "Bob"].map(name => ({name, onScreenDisplay: {
    setActionBar: (message: unknown) => {
      const {rawtext} = message as {rawtext: {text: string}[]};
      // BDS throws for an empty list.
      if (!rawtext.length) throw Error("Failed to resolve raw message");
      sent.push([name, rawtext.map(part => part.text).join("")]);
    },
  }})));
});
const take = () => sent.splice(0);

it("shows visible bars to their players, refreshes them and clears them once", () => {
  const {bossbars} = new RuntimeState(), display = new BossbarDisplay(), state = {bossbars} as RuntimeState;
  const tick = (count = 1) => { for (let i = 0; i < count; i++) display.tick(state); };
  tick();
  expect(take()).toEqual([]);
  bossbars.add("a:b", text("Boss"));
  bossbars.update("a:b", bossbars.get("a:b")!, {value: 5, max: 10, color: "red", style: "notched_6", players: new Set(["Alice"])});
  tick();
  expect(take()).toEqual([["Alice", "Boss§r\n§c███§8███§r"]]);
  tick(19);
  expect(take()).toEqual([]);
  tick();
  expect(take()).toHaveLength(1);

  bossbars.add("a:c", text("Second"));
  bossbars.update("a:c", bossbars.get("a:c")!, {value: 500, players: new Set(["Alice", "Bob"])});
  tick();
  const full = `Second§r\n§f${"█".repeat(20)}§8§r`;
  expect(take()).toEqual([["Alice", `Boss§r\n§c███§8███§r\n${full}`], ["Bob", full]]);

  bossbars.update("a:b", bossbars.get("a:b")!, {visible: false});
  bossbars.remove("a:c");
  tick(30);
  expect(take()).toEqual([["Alice", ""], ["Bob", ""]]);
});

it("leaves a converted command's action bar alone for a while", () => {
  const state = new RuntimeState(), display = new BossbarDisplay();
  state.bossbars.add("a:b", text("Boss"));
  state.bossbars.update("a:b", state.bossbars.get("a:b")!, {max: 0, players: new Set(["Bob"])});
  yieldActionBar('title @a title {"rawtext":[]}');
  display.tick(state);
  // A store can write a maximum of 0.
  expect(take()).toEqual([["Bob", `Boss§r\n§f§8${"█".repeat(20)}§r`]]);
  yieldActionBar('titleraw @a actionbar {"rawtext":[{"text":"map"}]}');
  for (let i = 0; i < 60; i++) display.tick(state);
  expect(take()).toEqual([]);
  display.tick(state);
  expect(take()).toHaveLength(1);
});

it("keeps running when BE refuses a text, with one warning", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const state = new RuntimeState(), display = new BossbarDisplay();
  state.bossbars.add("a:b", text("Boss"));
  state.bossbars.update("a:b", state.bossbars.get("a:b")!, {players: new Set(["Alice", "Bob"])});
  players[0]!.onScreenDisplay.setActionBar = () => { throw Error("refused"); };
  for (let i = 0; i < 21; i++) display.tick(state);
  expect(take().map(([name]) => name)).toEqual(["Bob", "Bob"]);
  expect(warn.mock.calls).toEqual([["[je2be] bossbar display failed: Error: refused"]]);
  warn.mockRestore();
});
