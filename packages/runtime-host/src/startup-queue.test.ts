import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (origin: unknown, ...args: unknown[]) => {status: string; message?: string} | undefined;
const fake = vi.hoisted(() => ({commands: new Map<string, (...args: never[]) => unknown>(), tick: 0}));
vi.mock("@minecraft/server", () => ({
  CommandPermissionLevel: {}, CustomCommandParamType: {}, CustomCommandStatus: {Success: "Success", Failure: "Failure"},
  system: {get currentTick() { return fake.tick; }, beforeEvents: {startup: {subscribe: (run: (event: unknown) => void) => run({customCommandRegistry: {
    registerEnum: () => {},
    registerCommand: ({name}: {name: string}, handler: (...args: never[]) => unknown) => fake.commands.set(name, handler),
  }})}}},
  world: {},
}));
vi.mock("./command-chains.ts", () => ({executeChain: vi.fn(), loadChains: vi.fn()}));
import type { RuntimeSession } from "./host.ts";
import { registerLauncher } from "./launcher.ts";
import { StartupQueue } from "./startup-queue.ts";

describe("StartupQueue", () => {
  it("runs waiting jobs once in arrival order and keeps one job per key", () => {
    const queue = new StartupQueue();
    const ran: string[] = [];
    queue.defer(() => ran.push("a"), "a");
    queue.defer(() => ran.push("event"));
    expect(queue.defer(() => ran.push("a again"), "a")).toBeUndefined();
    queue.defer(() => ran.push("event"));
    expect(ran).toEqual([]);
    queue.open();
    queue.open();
    expect(ran).toEqual(["a", "event", "event"]);
  });

  it("continues after a failed job", () => {
    const warnings: string[] = [], ran: string[] = [];
    const queue = new StartupQueue(10, message => warnings.push(message));
    queue.defer(() => { throw Error("broken"); });
    queue.defer(() => ran.push("next"));
    queue.open();
    expect(ran).toEqual(["next"]);
    expect(warnings).toEqual([expect.stringContaining("broken")]);
  });

  it("refuses jobs over the limit, warning once and then with the count", () => {
    const warnings: string[] = [], ran: number[] = [];
    const queue = new StartupQueue(2, message => warnings.push(message));
    const results = [0, 1, 2, 3].map(index => queue.defer(() => ran.push(index), String(index)));
    expect(results).toEqual([undefined, undefined, "runtime startup queue is full", "runtime startup queue is full"]);
    expect(queue.defer(() => {}, "0")).toBeUndefined();
    expect(warnings).toHaveLength(1);
    queue.open();
    expect(ran).toEqual([0, 1]);
    expect(warnings[1]).toContain("2 launches and events were dropped");
  });

  it("discards waiting jobs and refuses new ones when startup failed", () => {
    const warnings: string[] = [], run = vi.fn();
    const queue = new StartupQueue(10, message => warnings.push(message));
    queue.defer(run);
    queue.fail();
    expect(queue.defer(run)).toBe("runtime session failed to start");
    queue.open();
    expect(run).not.toHaveBeenCalled();
    expect(warnings).toEqual([expect.stringContaining("1 launches and events")]);
  });
});

describe("commands during startup", () => {
  let session: RuntimeSession | undefined, queue: StartupQueue;
  const executeRestricted = vi.fn();
  const block = (x: number, typeId = "minecraft:command_block") => ({sourceBlock: {typeId, dimension: {id: "minecraft:overworld"}, location: {x, y: 0, z: 0}}});
  const run = (origin: unknown, name = "test:run", executors?: unknown[]) =>
    (fake.commands.get("je2be:run") as unknown as Handler)(origin, name, {x: 0, y: 0, z: 0}, {x: 0, y: 0, z: 1}, "overworld", executors);
  const start = () => { session = {executeRestricted, state: {bedrockFunctions: new Set()}} as unknown as RuntimeSession; queue.open(); };
  const sources = () => executeRestricted.mock.calls.map(([ir]) => ir.source);
  beforeEach(() => {
    session = undefined;
    fake.tick = 0;
    queue = new StartupQueue();
    executeRestricted.mockReset().mockReturnValue({success: true, result: 1});
    registerLauncher(() => session, () => new Map(), queue);
  });

  it("queues je2be:run, once per command block, and launches directly afterwards", () => {
    for (let tick = 0; tick < 3; tick++) {
      expect(run(block(1))).toEqual({status: "Failure", message: "test:run runs when the runtime has started"});
    }
    run(block(2));
    run({}, "test:console");
    run({}, "test:console");
    expect(executeRestricted).not.toHaveBeenCalled();
    start();
    expect(sources()).toEqual(["function test:run", "function test:run", "function test:console", "function test:console"]);
    expect(run(block(1))).toEqual({status: "Success"});
    expect(executeRestricted).toHaveBeenCalledTimes(5);
  });

  it("leaves a block that still repeats to its own next launch and runs one that stopped", () => {
    const stopped = block(1, "minecraft:repeating_command_block"), repeating = block(2, "minecraft:repeating_command_block");
    for (fake.tick = 0; fake.tick < 10; fake.tick++) {
      if (fake.tick < 5) run(stopped, "test:stopped");
      run(repeating, "test:repeating");
    }
    start();
    expect(sources()).toEqual(["function test:stopped"]);
  });

  it("keeps separate launches of one block for different executors and drops one whose executor is gone", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const gone = {id: "gone", isValid: true};
    run(block(1), "test:run", [{id: "here", isValid: true}]);
    run(block(1), "test:run", [gone]);
    gone.isValid = false;
    start();
    expect(executeRestricted.mock.calls.map(([, context]) => context.executor)).toEqual(["here"]);
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("the executor is gone"));
    warn.mockRestore();
  });

  it("rejects invalid arguments at once", () => {
    expect(run({}, "test:run", [])).toEqual({status: "Failure", message: "executor must select exactly one entity"});
    start();
    expect(executeRestricted).not.toHaveBeenCalled();
  });

  it("reports that the runtime failed to start", () => {
    queue.fail();
    expect(run({})).toEqual({status: "Failure", message: "runtime session failed to start"});
  });

  it("queues a player's trigger and tells the player its result", () => {
    const player = {id: "p", typeId: "minecraft:player", isValid: true, location: {x: 0, y: 0, z: 0}, getRotation: () => ({x: 0, y: 0}),
      dimension: {id: "minecraft:overworld"}, sendMessage: vi.fn()};
    const trigger = fake.commands.get("je2be:trigger") as unknown as Handler;
    expect(trigger({sourceEntity: player}, "go")).toMatchObject({status: "Success", message: expect.stringContaining("still starting")});
    expect(executeRestricted).not.toHaveBeenCalled();
    start();
    expect(executeRestricted).toHaveBeenCalledTimes(1);
    expect(player.sendMessage).toHaveBeenCalledWith("Triggered [go] (added 1 to value)");
  });
});
