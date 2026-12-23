// What the stable Player experience API does on BDS, for the parts of Java's `experience` that the runtime must match (#550).
import { GameMode, system, world, type Player } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const overworld = () => world.getDimension("overworld");
const ticks = (count: number) => new Promise<void>(resolve => system.runTimeout(resolve, count));
const emit = (name: string, value: unknown) => console.log("XP " + JSON.stringify({name, value}));
const state = (player: Player) => ({level: player.level, points: player.xpEarnedAtCurrentLevel, needed: player.totalXpNeededForNextLevel, total: player.getTotalXp()});
const attempt = (run: () => unknown) => { try { return run(); } catch (error) { return `error ${String(error)}`; } };

let next = 0;
function player(): Player {
  const index = next++;
  return spawnSimulatedPlayer({x: 2.5 + index % 14 * 3, y: -60, z: 2.5 + Math.floor(index / 14) * 3, dimension: overworld()}, `Xp${index}`, GameMode.Survival) as unknown as Player;
}
/** Level and points from nothing, as the host writes them. */
function write(target: Player, level: number, points: number) {
  target.resetLevel();
  if (level) target.addLevels(level);
  if (points) target.addExperience(points);
}

async function run() {
  const cases: [string, (target: Player) => unknown][] = [
    ["fresh", () => undefined],
    ["addExperience 12", p => p.addExperience(12)],
    ["addExperience 7", p => p.addExperience(7)],
    ["addExperience 6", p => p.addExperience(6)],
    ["addLevels 5", p => p.addLevels(5)],
    ["addLevels 5 then addExperience 6 then addLevels -3", p => { p.addLevels(5); p.addExperience(6); return p.addLevels(-3); }],
    ["addLevels 5 then addExperience 6 then addLevels 10", p => { p.addLevels(5); p.addExperience(6); return p.addLevels(10); }],
    ["addLevels 2 then addLevels -3", p => { p.addLevels(2); return p.addLevels(-3); }],
    ["addLevels 1 addExperience 2 then addExperience -3", p => { p.addLevels(1); p.addExperience(2); return p.addExperience(-3); }],
    ["addLevels 2 addExperience 2 then addExperience -30", p => { p.addLevels(2); p.addExperience(2); return p.addExperience(-30); }],
    ["addExperience 3 then addExperience -5", p => { p.addExperience(3); return p.addExperience(-5); }],
    ["addLevels 5 addExperience 6 then resetLevel", p => { p.addLevels(5); p.addExperience(6); return p.resetLevel(); }],
    ["write 5 16", p => write(p, 5, 16)],
    ["write 30 111", p => write(p, 30, 111)],
    ["write 31 0", p => write(p, 31, 0)],
    ["write 100 500", p => write(p, 100, 500)],
    ["write 24791 0", p => write(p, 24791, 0)],
    ["write 1000000 3", p => write(p, 1_000_000, 3)],
    ["write 16777216 0", p => write(p, 16_777_216, 0)],
    ["addLevels 16777217", p => p.addLevels(16_777_217)],
    ["addLevels 16777216 twice", p => { p.addLevels(16_777_216); return p.addLevels(16_777_216); }],
    ["addExperience 16777217", p => p.addExperience(16_777_217)],
    ["command xp -3L keeps points", p => { p.addLevels(5); p.addExperience(6); return p.runCommand("xp -3L @s").successCount; }],
    ["command xp -3L clamps", p => { p.addLevels(2); p.addExperience(3); return p.runCommand("xp -3L @s").successCount; }],
    ["command xp 5L keeps points", p => { p.addLevels(5); p.addExperience(6); return p.runCommand("xp 5L @s").successCount; }],
  ];
  const players = cases.map(() => player());
  await ticks(40);
  for (const [index, [name, action]] of cases.entries()) {
    const target = players[index]!;
    const returned = attempt(() => action(target));
    emit(name, {returned: returned ?? null, ...state(target)});
  }
  await ticks(2);
  for (const [index, [name]] of cases.entries()) emit(`${name} after 2 ticks`, state(players[index]!));
  emit("done", true);
}

system.afterEvents.scriptEventReceive.subscribe(({id}) => { if (id === "je2be:xp_probe") void run(); });
