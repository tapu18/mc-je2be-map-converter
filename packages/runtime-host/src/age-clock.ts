/**
 * Ticks the runtime has finished. Java ages entities after the functions of each tick, so the runtime counts Java ages
 * on this clock instead of `system.currentTick`, whose callbacks have no fixed order within a tick.
 */
export const ageClock = {tick: 0};
