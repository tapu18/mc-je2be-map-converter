import { CommandPermissionLevel, CustomCommandStatus, system, world, type Dimension } from "@minecraft/server";
import { functionName, kinds, lines, sizes, sourceY, targets, type Kind } from "./lines.ts";

/** Lines like those of a large work: `clone` and `fill … replace` that turn the cross-section of a room (#1511). Built by the test. */
declare const BURST: { setup: string[]; lines: string[] };
const dimension = () => world.getDimension("overworld");
const reply = (body: object) => console.warn("BUNDLE " + JSON.stringify(body));
let marked: number | undefined;

system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => customCommandRegistry.registerCommand(
  { name: "bundle:mark", description: "#1631", permissionLevel: CommandPermissionLevel.GameDirectors, cheatsRequired: false },
  () => { marked = score("#v"); return { status: CustomCommandStatus.Success }; }));

const objective = () => world.scoreboard.getObjective("p") ?? world.scoreboard.addObjective("p");
const score = (name: string) => objective().getScore(name);

/** The context that the runtime gives to a delegated line that is not a plain block write (native.ts). */
const prefix = "execute in overworld positioned 0.0 0.0 0.0 rotated 0.0 0.0 anchored feet run ";
type Way = (overworld: Dimension, commands: readonly string[], name: string) => number | undefined;
const ways: Record<string, Way> = {
  each: (d, commands) => { for (const command of commands) d.runCommand(command); return undefined; },
  eachCount: (d, commands) => { let done = 0; for (const command of commands) if (d.runCommand(command).successCount > 0) done++; return done; },
  eachPrefix: (d, commands) => { for (const command of commands) d.runCommand(prefix + command); return undefined; },
  function: (d, _, name) => { d.runCommand("function " + name); return undefined; },
  functionCount: (d, _, name) => d.runCommand("function " + name).successCount,
  functionPrefix: (d, _, name) => { d.runCommand(`${prefix}function ${name}`); return undefined; },
};
/** Calls in one sample, so that a sample is long enough for a clock of 1 ms. Even, so that both variants run as often. */
const calls: Record<number, number> = { 10: 100, 100: 20, 1000: 4 };

async function setup(): Promise<void> {
  const d = dimension();
  for (const entity of d.getEntities()) entity.remove();
  for (const rule of ["domobspawning", "commandblockoutput", "sendcommandfeedback"]) d.runCommand(`gamerule ${rule} false`);
  for (const [variant, y] of sourceY.entries()) d.runCommand(`fill 0 ${y} 0 63 ${y} 63 ${variant ? "dirt" : "stone"}`);
  for (let i = 0; i < targets; i++) d.spawnEntity("minecraft:armor_stand", { x: i * 2 + .5, y: -30, z: .5 }).addTag("p" + i);
  await system.waitTicks(5);
}

/** What the lines of a variant leave behind, to compare the two ways. */
function state(kind: Kind, count: number): string {
  const d = dimension();
  if (kind === "tp" || kind === "tag") return JSON.stringify(Array.from({ length: targets }, (_, i) => {
    const [entity] = d.getEntities({ tags: ["p" + i] });
    return kind === "tag" ? entity!.hasTag("on") : Object.values(entity!.location).map(n => n.toFixed(2));
  }));
  const seen: Record<string, number> = {};
  for (const line of lines(kind, count, 0)) {
    const at = line.split(" "), [x, y, z] = (kind === "clone" ? at.slice(7) : at.slice(1)).map(Number) as [number, number, number];
    const id = d.getBlock({ x, y, z })!.typeId;
    seen[id] = (seen[id] ?? 0) + 1;
  }
  return JSON.stringify(seen);
}

type Case = { kind: Kind; size: number; label: string };
/** Other entities in the world, about as many as in a permitted work, which each selector has to pass. */
const crowd = 470;
async function measure(rounds: number): Promise<void> {
  await setup();
  await compare(kinds.flatMap(kind => sizes.map(size => ({ kind, size, label: `${kind} ${size}` }))), rounds);
  burst(rounds);
  await system.waitTicks(1);
  for (let i = 0; i < crowd; i++) dimension().spawnEntity("minecraft:armor_stand", { x: i % 60 + .5, y: -29, z: 40.5 + Math.floor(i / 60) }).addTag("crowd");
  await system.waitTicks(5);
  await compare((["tp", "tag"] as const).map(kind => ({ kind, size: 100, label: `${kind} 100 crowd` })), rounds);
  reply({ done: "measure" });
}

function burst(rounds: number): void {
  const d = dimension(), ms: Record<string, number[]> = {}, states: string[] = [];
  const look = () => { const seen: string[] = []; for (let y = -50; y < -34; y++) for (let z = 20; z < 36; z++) { const { typeId, permutation } = d.getBlock({ x: 20, y, z })!; seen.push(typeId + JSON.stringify(permutation.getAllStates())); } return seen.join(); };
  const prepare = () => { for (const command of BURST.setup) d.runCommand(command); return look(); };
  const before = prepare();
  for (let round = 0; round <= rounds; round++) for (const name of round % 2 ? ["function", "each"] : ["each", "function"]) {
    // Both ways turn the same room.
    prepare();
    const start = Date.now();
    for (let call = 0; call < 4; call++) {
      ways[name]!(d, BURST.lines, "bundle/burst");
      if (round === 0 && call === 0) states.push(look());
    }
    if (round) (ms[name] ??= []).push((Date.now() - start) / 4);
  }
  reply({ case: `burst ${BURST.lines.length}`, ms, same: states[0] === states[1], turned: states[0] !== before });
}

async function compare(cases: Case[], rounds: number): Promise<void> {
  const d = dimension();
  for (const { kind, size, label } of cases) {
    const variants = ([0, 1] as const).map(variant => ({ commands: lines(kind, size, variant), name: functionName(kind, size, variant) }));
    const names = Object.keys(ways), ms: Record<string, number[]> = {}, counts: Record<string, number> = {}, states: Record<string, string> = {};
    // The first round warms up, and leaves the blocks of the second variant for each way.
    for (let round = 0; round <= rounds; round++) for (let at = 0; at < names.length; at++) {
      const name = names[(at + round) % names.length]!, way = ways[name]!;
      await system.waitTicks(1);
      if (round === 0) {
        for (const { commands } of variants) ways.each!(d, commands, "");
        const count = way(d, variants[0]!.commands, variants[0]!.name);
        states[name] = state(kind, size);
        if (count !== undefined) counts[name] = count;
        way(d, variants[1]!.commands, variants[1]!.name);
        continue;
      }
      const start = Date.now();
      for (let call = 0; call < calls[size]!; call++) { const { commands, name: fn } = variants[call % 2]!; way(d, commands, fn); }
      (ms[name] ??= []).push((Date.now() - start) / calls[size]!);
    }
    reply({ case: label, ms, counts, same: new Set(Object.values(states)).size === 1, state: states.each });
  }
}

function semantics(): void {
  const d = dimension(), out: Record<string, unknown> = {};
  objective().setScore("#ten", 10);
  /** Read right after the call, in the same synchronous code. */
  const run = (name: string, holder = "#v", command = `function ${name}`) => {
    objective().setScore(holder, 0);
    let result: number | string;
    try { result = d.runCommand(command).successCount; } catch (error) { result = String(error).split("\n")[0]!; }
    return { successCount: result, score: score(holder) };
  };
  const air = () => { d.runCommand("fill 0 -21 0 5 -20 5 air"); };
  for (const name of ["order", "failing", "fail_all", "fail_last", "fail_first", "ok_two", "ok_sixteen"]) { air(); out[name] = run(name); }
  air();
  marked = undefined;
  out.callback = { ...run("callback"), seenByCallback: marked };
  const stand = d.spawnEntity("minecraft:armor_stand", { x: 40.5, y: -28, z: 40.5 });
  stand.addTag("ctx");
  d.runCommand("execute as @e[tag=ctx] at @s rotated 0 0 run function context");
  out.context = { tag: stand.hasTag("ran"), relative: d.getBlock({ x: 40, y: -28, z: 41 })!.typeId, local: d.getBlock({ x: 40, y: -28, z: 43 })!.typeId, y: stand.location.y };
  stand.remove();
  for (const name of ["long", "deep_0", "broken", "missing"]) out[name] = run(name, "#n");
  out.limits = { functionCommandLimit: world.gameRules.functionCommandLimit, maxCommandChainLength: world.gameRules.maxCommandChainLength };
  world.gameRules.functionCommandLimit = 5;
  out.limitedLong = run("long", "#n");
  world.gameRules.functionCommandLimit = 10_000;
  reply({ semantics: out });
}

system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id === "bundle:measure") measure(Number(message)).catch((error: unknown) => reply({ error: String(error) }));
  if (id === "bundle:semantics") try { semantics(); } catch (error) { reply({ error: String(error) }); }
});
