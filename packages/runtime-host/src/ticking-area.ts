import { system, world, type TickingAreaOptions } from "@minecraft/server";

const AREA_TIMEOUT_TICKS = 200;

export async function loadTickingArea(id: string, options: TickingAreaOptions): Promise<void> {
  let timer: number | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = system.runTimeout(() => reject(Error(`ticking area did not load in ${AREA_TIMEOUT_TICKS} ticks`)), AREA_TIMEOUT_TICKS);
    });
    await Promise.race([timeout, world.tickingAreaManager.createTickingArea(id, options)]);
  } finally {
    if (timer !== undefined) system.clearRun(timer);
  }
}
