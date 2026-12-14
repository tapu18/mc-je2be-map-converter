/** Launches and events kept while the runtime starts. Beyond this, a launch fails and an event is dropped (#857). */
export const STARTUP_QUEUE_LIMIT = 1024;

/**
 * Holds what reaches the runtime before its session exists: restoring many entities takes seconds, while command blocks
 * and players already act (#857). Java runs nothing in that time, so the jobs run once, in arrival order, where
 * Java's first tick runs command blocks: after `#minecraft:load` and the first `#minecraft:tick`.
 */
export class StartupQueue {
  private jobs: (() => void)[] | undefined = [];
  private readonly keys = new Set<string>();
  private dropped = 0;
  private reason = "runtime session is not ready";
  private readonly limit: number;
  private readonly warn: (message: string) => void;
  constructor(limit = STARTUP_QUEUE_LIMIT, warn: (message: string) => void = message => console.warn(message)) {
    this.limit = limit;
    this.warn = warn;
  }

  /**
   * Keep a job until `open`. A job with the `key` of a waiting one is already covered by it: a command block that
   * launched again before the world's time began owes only one launch. Returns why the job was refused, or undefined when it will run.
   */
  defer(run: () => void, key?: string): string | undefined {
    if (!this.jobs) return this.reason;
    if (key !== undefined && this.keys.has(key)) return;
    if (this.jobs.length >= this.limit) {
      if (!this.dropped++) this.warn(`[je2be] more than ${this.limit} launches and events arrived before the runtime started; the rest are dropped`);
      return "runtime startup queue is full";
    }
    if (key !== undefined) this.keys.add(key);
    this.jobs.push(run);
  }

  /** Run the waiting jobs; later calls do nothing. Call once the session accepts work. A failed job does not stop the others. */
  open(): void {
    if (!this.jobs) return;
    const jobs = this.close("runtime session is not ready");
    for (const run of jobs) {
      try { run(); } catch (error) { this.warn(`[je2be] work queued during startup failed: ${error}`); }
    }
    if (this.dropped) this.warn(`[je2be] ${this.dropped} launches and events were dropped during startup`);
  }

  /** The session will never start: discard the waiting jobs and refuse new ones. */
  fail(): void {
    const {length} = this.close("runtime session failed to start");
    if (length) this.warn(`[je2be] ${length} launches and events queued during startup were discarded`);
  }

  private close(reason: string): (() => void)[] {
    const jobs = this.jobs ?? [];
    this.jobs = undefined;
    this.keys.clear();
    this.reason = reason;
    return jobs;
  }
}
