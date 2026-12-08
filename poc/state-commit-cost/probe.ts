import { system, world } from "@minecraft/server";
import { nbt, writeNbt, type NbtCompound } from "../../packages/core/src/nbt/nbt.ts";
import { RuntimeState } from "../../packages/core/src/runtime/command.ts";
import { serializeStorage } from "../../packages/core/src/command/ir-codec.ts";
import { commitState, restoreState, splitUtf8, type CommitProfile, type Properties } from "../../packages/runtime-host/src/persistence.ts";

// ASCII synthetic entity records, never distribution-map content. Target is uncompressed JE NBT bytes.
function storage(bytes: number): NbtCompound {
  const value = nbt.compound({counter: nbt.int(0)});
  const count = bytes > 100000 ? 1500 : 150;
  for (let i = 0; i < count; i++) value.value.set(`entity${i}`, nbt.compound({id: nbt.int(i), health: nbt.int(20), data: nbt.string("x".repeat(240))}));
  const size = () => writeNbt({name: "", tag: value}, "java").length;
  value.value.set("padding", nbt.string(""));
  const padding = bytes - size();
  if (padding < 0 || padding > 65535) throw Error(`invalid fixture padding: ${padding}`);
  value.value.set("padding", nbt.string("x".repeat(padding)));
  if (size() !== bytes) throw Error("fixture size mismatch");
  return value;
}

system.afterEvents.scriptEventReceive.subscribe(event => {
  if (event.id !== "je2be:commit-cost") return;
  const config = JSON.parse(event.message) as {id: string; objectives: number; holders: number; storageBytes: number; changing: boolean; schedule?: boolean; warmup: number; samples: number};
  try {
    world.clearDynamicProperties();
    const state = new RuntimeState();
    for (let o = 0; o < config.objectives; o++) {
      const id = `objective${o}`;
      state.scores.addObjective(id);
      for (let h = 0; h < config.holders; h++) state.scores.set(`#holder${h}`, id, h);
    }
    const value = config.storageBytes ? storage(config.storageBytes) : undefined;
    if (value) state.storage.values.set("bench:entities", value);
    // A callback far in the future keeps the schedule unit saved while its clock advances every tick (#573).
    if (config.schedule) state.schedule.schedule({id: "bench:later", tag: false}, 1000000, false);
    let reads = 0, writes = 0, deletes = 0;
    const slots = new Set<string>();
    const properties: Properties = {
      get(key) { reads++; return world.getDynamicProperty(key); },
      set(key, text) {
        if (text === undefined) deletes++; else writes++;
        // Unit chunks are je2be:state:<generation>:<slot>:<chunk>; count the distinct units written.
        const unit = /^je2be:state:(\d+:\d+):\d+$/.exec(key);
        if (unit && text !== undefined) slots.add(unit[1]!);
        world.setDynamicProperty(key, text);
      },
    };
    commitState(properties, state);
    const storageEncodedBytes = value ? serializeStorage(value).length : 0;
    const storageChunks = value ? splitUtf8(serializeStorage(value)).length : 0;
    console.warn(`COMMIT_META ${JSON.stringify({id: config.id, storageEncodedBytes, storageChunks, scoreCount: config.objectives * config.holders})}`);
    let iteration = 0, previousTick = system.currentTick, previousTime = Date.now();
    let batch: unknown[] = [];
    const handle = system.runInterval(() => {
      try {
        // Mutation and interval timing are outside the measured commitState call.
        // Through writable, as the runtime's storage commands do, so the change is marked.
        if (config.changing && value) state.storage.writable("bench:entities").value.set("counter", nbt.int(iteration % 2));
        if (config.schedule) for (const _ of state.schedule.advanceTick()) { /* nothing is due */ }
        const now = Date.now(), tick = system.currentTick;
        reads = 0; writes = 0; deletes = 0; slots.clear();
        const profile: CommitProfile = {readMs: 0, serializeMs: 0, splitMs: 0, writeMs: 0, deleteMs: 0, serialized: 0};
        const start = Date.now();
        commitState(properties, state, profile);
        const ms = Date.now() - start;
        if (iteration >= config.warmup) {
          batch.push({tick, gap: tick - previousTick, intervalMs: now - previousTime, ms, reads, writes, deletes, units: slots.size, ...profile});
          if (batch.length === 20 || iteration + 1 === config.warmup + config.samples) {
            console.warn(`COMMIT_SAMPLES ${JSON.stringify({id: config.id, samples: batch})}`); batch = [];
          }
        }
        previousTick = tick; previousTime = now; iteration++;
        if (iteration === config.warmup + config.samples) {
          system.clearRun(handle);
          const restored = restoreState(properties)!;
          const scoreSnapshot = (snapshot: RuntimeState) => JSON.stringify(
            [...snapshot.scores.objectives].sort(([a], [b]) => a.localeCompare(b))
              .map(([id, scores]) => [id, [...scores].sort(([a], [b]) => a.localeCompare(b))]),
          );
          const scoresEqual = scoreSnapshot(restored) === scoreSnapshot(state);
          const storageEqual = !value || serializeStorage(restored.storage.values.get("bench:entities")!) === serializeStorage(value);
          const scheduleEqual = JSON.stringify(restored.schedule.snapshot()) === JSON.stringify(state.schedule.snapshot());
          console.warn(`COMMIT_DONE ${JSON.stringify({id: config.id, scoresEqual, storageEqual, scheduleEqual})}`);
        }
      } catch (error) { system.clearRun(handle); console.error(`COMMIT_ERROR ${String(error)}`); }
    }, 1);
  } catch (error) { console.error(`COMMIT_ERROR ${String(error)}`); }
});
