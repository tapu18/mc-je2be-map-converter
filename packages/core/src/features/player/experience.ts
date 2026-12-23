import type { CommandIR } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";

/** The most levels a Bedrock player keeps; `addLevels` stops there (poc/experience/results.json). */
export const bedrockMaxLevel = 24791;

/** A player's experience as Java holds it: the level and the float progress towards the next one. */
export interface JavaExperience { level: number; progress: number }
/** What Bedrock shows: the level and the whole points within it. */
export interface BedrockExperience { level: number; points: number }

type Line =
  | {action: "add" | "set"; target: NonNullable<ReturnType<typeof entityTarget>>; amount: number; levels: boolean}
  | {action: "query"; target: NonNullable<ReturnType<typeof entityTarget>>; levels: boolean};

const f = Math.fround;

/** Java's `Player.getXpNeededForNextLevel`. */
export function pointsToNextLevel(level: number): number {
  return level >= 30 ? 112 + (level - 30) * 9 : level >= 15 ? 37 + (level - 15) * 5 : 7 + level * 2;
}

/** `experience query <player> points`: Java floors the float product. */
export function javaPoints({level, progress}: JavaExperience): number {
  return Math.floor(f(progress * pointsToNextLevel(level)));
}

const floatBits = new DataView(new ArrayBuffer(4));
/** The next float32 above a non-negative float32. */
function nextFloat(value: number): number {
  floatBits.setFloat32(0, value);
  floatBits.setUint32(0, floatBits.getUint32(0) + 1);
  return floatBits.getFloat32(0);
}

/** A progress that Java reports as Bedrock's points, for a player whose Java progress the runtime does not know. */
export function progressOf({level, points}: BedrockExperience): number {
  let progress = f(points / pointsToNextLevel(level));
  while (javaPoints({level, progress}) < points) progress = nextFloat(progress);
  return progress;
}

/** Java's `Player.giveExperienceLevels`: below level 0 the player loses everything. */
function giveLevels(state: JavaExperience, levels: number): void {
  state.level = (state.level + levels) | 0;
  if (state.level < 0) { state.level = 0; state.progress = 0; }
}

/** Java's `Player.giveExperiencePoints`, in float as Java computes it. Negative points take levels away. */
export function givePoints(state: JavaExperience, amount: number): void {
  state.progress = f(state.progress + f(amount / pointsToNextLevel(state.level)));
  while (state.progress < 0) {
    const points = f(state.progress * pointsToNextLevel(state.level));
    if (state.level > 0) {
      giveLevels(state, -1);
      state.progress = f(1 + f(points / pointsToNextLevel(state.level)));
    } else {
      giveLevels(state, -1);
      state.progress = 0;
    }
  }
  while (state.progress >= 1) {
    state.progress = f(f(state.progress - 1) * pointsToNextLevel(state.level));
    giveLevels(state, 1);
    state.progress = f(state.progress / pointsToNextLevel(state.level));
  }
}

/** Java's `Player.setExperiencePoints`, or false when Java refuses the amount for the player's level. */
function setPoints(state: JavaExperience, amount: number): boolean {
  const needed = f(pointsToNextLevel(state.level));
  if (amount >= needed) return false;
  state.progress = Math.min(Math.max(f(amount / needed), 0), f(f(needed - 1) / needed));
  return true;
}

function readLine({command}: CommandIR): Line | string {
  if (command?.name !== "experience" && command?.name !== "xp") return "not an experience command";
  const [action, targetNode, amountNode, unit] = command.nodes;
  const target = entityTarget(targetNode?.value);
  if (!target) return "unsupported selector";
  if (action?.name === "query") {
    if (amountNode?.name !== "levels" && amountNode?.name !== "points") return "experience query needs levels or points";
    return {action: "query", target, levels: amountNode.name === "levels"};
  }
  if (action?.name !== "add" && action?.name !== "set") return `unknown experience action ${action?.name ?? ""}`;
  if (amountNode?.value?.kind !== "number") return "experience needs an amount";
  return {action: action.name, target, amount: amountNode.value.value, levels: unit?.name === "levels"};
}

/** The Java progress the runtime computed last for each player, while Bedrock still shows what it wrote. Not saved. */
const remembered = new WeakMap<RuntimeState, Map<string, JavaExperience & BedrockExperience>>();

function javaExperience(state: RuntimeState, id: string, shown: BedrockExperience): JavaExperience {
  const known = remembered.get(state)?.get(id);
  return known && known.level === shown.level && known.points === shown.points ? {level: known.level, progress: known.progress} : {level: shown.level, progress: progressOf(shown)};
}

const fail = (error: string): ExecutionResult => ({success: false, error});

/**
 * `experience` / `xp` (#550). BE's `xp` only adds, keeps the level's fraction by rounding, and never takes levels away
 * with negative points, so the runtime computes Java's level and float progress and the host writes the result.
 * Measured on Java 26.3 and BDS: docs/findings/05-コマンドの意味の違い/550-experience.md.
 */
export const experienceRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const line = readLine(input.ir);
    if (typeof line === "string") return {status: "unsupported", reason: line, warnings: [], requiredContext: []};
    return {status: "runtime", reason: "experience", warnings: [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const line = readLine(ir);
    if (typeof line === "string") return fail(line);
    const {readExperience: read, writeExperience: write} = state.host ?? {};
    if (!read || !write) return fail("unsupported experience: host cannot change experience");
    const players = selectRuntimeEntities(state, context, line.target, true);
    if (!Array.isArray(players)) return players;
    const targets = players.filter(player => player.type === "minecraft:player");
    if (!targets.length) return fail("no player was found");
    if (line.action === "query") {
      if (targets.length > 1) return fail("only one player is allowed");
      const shown = read(targets[0]!.id);
      if (!shown) return fail("player is unavailable");
      const java = javaExperience(state, targets[0]!.id, shown);
      return {success: true, result: line.levels ? java.level : javaPoints(java)};
    }
    let changed = 0;
    for (const player of targets) {
      const shown = read(player.id);
      if (!shown) return fail("player is unavailable");
      const java = javaExperience(state, player.id, shown);
      if (line.action === "add") {
        if (line.levels) giveLevels(java, line.amount); else givePoints(java, line.amount);
      } else if (line.levels) java.level = line.amount;
      else if (!setPoints(java, line.amount)) continue;
      if (java.level > bedrockMaxLevel) return fail(`unsupported experience: BE keeps at most ${bedrockMaxLevel} levels`);
      const points = javaPoints(java);
      const written = write(player.id, java.level, points);
      if (!written.success) return written;
      let players = remembered.get(state);
      if (!players) remembered.set(state, players = new Map());
      players.set(player.id, {...java, points});
      changed++;
    }
    // Java's `set points` fails when it is above the maximum for every target's level.
    return changed ? {success: true, result: line.action === "set" ? changed : targets.length} : fail("the points are above the maximum for the player's level");
  },
};
