import { AgentLaunchError } from './agent.ts';

/** Workers running beside the poll loop, at most one per issue. Never rejects: see `error`. */
export class WorkerPool {
  /** The first CLI startup error. The runner must stop: every later launch would fail the same way. */
  error: AgentLaunchError | undefined;
  private readonly running = new Map<number, Promise<void>>();
  private readonly size_: number;
  private readonly log: (message: string) => void;
  private readonly onFatal: () => void;

  constructor(size: number, log: (message: string) => void, onFatal: () => void) {
    this.size_ = size;
    this.log = log;
    this.onFatal = onFatal;
  }

  get busy(): number { return this.running.size; }
  get free(): number { return this.size_ - this.running.size; }
  has(issue: number): boolean { return this.running.has(issue); }

  add(issue: number, finished: Promise<void>): void {
    if (this.has(issue)) throw new Error(`#${issue} already has a running worker`);
    this.running.set(issue, finished.catch((error: unknown) => {
      if (!(error instanceof AgentLaunchError)) { this.log(`#${issue} worker の後処理に失敗（状態を維持）: ${String(error)}`); return; }
      this.error ??= error;
      this.onFatal();
    }).finally(() => { this.running.delete(issue); }));
  }

  /** Waits until no worker runs. Abort the shared signal first to stop them instead. */
  async drain(): Promise<void> {
    while (this.running.size) await Promise.all(this.running.values());
  }
}
