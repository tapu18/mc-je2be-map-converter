// BDSの起動・操作。検証パック（packages/bridge-pack）を経由して結果を受け取る。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { nbt, readBedrockLevelDat, writeBedrockLevelDat } from "@je2be/core";
import { installPackProbe } from "./pack-probe.ts";
import { paths } from "./paths.ts";
import { ServerProcess } from "./process.ts";
import { DirLock, freeUdpPort } from "./resources.ts";

export interface BedrockStartOptions {
  /** 追加で読み込むビヘイビアーパックのディレクトリ（manifest.json を含む） */
  behaviorPacks?: string[];
  /** 既存ワールドを使う場合のディレクトリ（コピーして使う） */
  world?: string;
  /** ベータAPIを有効にするか（preserve 時は既存値、その他は既定 true） */
  betaApis?: boolean;
  /** 製品の出力検証用。コマンド設定を補わない。実験設定は betaApis 指定時だけ変える（world が必須） */
  worldSettings?: "preserve";
  /** 検証パックの準備待ち。起動失敗の検証で短縮する */
  bridgeReadyTimeoutMs?: number;
  /** チャンクを読み込ませておく範囲（x, z の最小・最大）。既定は 0..63。start と restart は範囲の全チャンクが読めるまで待つ */
  tickingArea?: [number, number, number, number] | false;
  /**
   * 変換したワールド（world）のランタイムで、使い回した値を取り直した値と比べる（#1517）。
   * 不一致があれば stop と restart が失敗する。既定は環境変数によらず無効で、対象のスイートが verifyReuse() を渡す
   */
  verifyReuse?: boolean;
  /**
   * 変換したワールドのランタイムで、何も変えない関数の行を飛ばす（"skip"）か、飛ばすはずの行も動かして比べる（"check"）（#1593 の試作）。
   * "check" で違いがあれば stop と restart が失敗する
   */
  skipLines?: "skip" | "check" | undefined;
}

/** 使い回しの検証モードで流す指定か（定期の全件。docs/runtime-architecture.md「使い回しの検証モード」） */
export const verifyReuse = (): boolean => process.env.JE2BE_VERIFY_REUSE === "1";
/** #1593 の切り替えを入れて流す指定。JE2BE_SKIP_LINES=skip か check */
export const skipLines = (): "skip" | "check" | undefined => {
  const value = process.env.JE2BE_SKIP_LINES;
  if (value && value !== "skip" && value !== "check") throw new Error("JE2BE_SKIP_LINES は skip か check");
  return value ? value as "skip" | "check" : undefined;
};
/** 使い回しの検証か行を飛ばす切り替えのために、続けて行う操作を 1 つの tick の中で呼ぶか */
export const reusesInTick = (): boolean => verifyReuse() || skipLines() !== undefined;
const SKIPS = { mismatch: "JE2BE_SKIP_MISMATCH ", counts: "JE2BE_SKIP_COUNTS ", request: "je2be:skips" };
const REUSE = { mismatch: "JE2BE_REUSE_MISMATCH ", counts: "JE2BE_REUSE_COUNTS ", request: "je2be:reuse" };

export interface BedrockResponse<T = unknown> {
  id: number;
  ok: boolean;
  result?: T;
  error?: string;
}

const LEVEL = "je2be-test";
const TEMPLATE = "je2be-template";

interface Manifest {
  header: { uuid: string; version: number[] };
  modules?: { type: string; entry?: string }[];
  dependencies?: { module_name: string; version: string }[];
}

function readManifest(dir: string): Manifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
}

/** The API module version used by beta probes, including candidate BDS canary runs. */
export function bridgeScriptApiVersion(): string {
  const version = readManifest(paths.bridgePack).dependencies?.find(dep => dep.module_name === "@minecraft/server")?.version;
  if (!version) throw new Error("bridge pack has no @minecraft/server dependency");
  return version;
}

async function writeProperties(dir: string, level: string, allowCheats = true): Promise<void> {
  const file = join(dir, "server.properties");
  let text = readFileSync(file, "utf8");
  const set = (key: string, value: string): void => {
    const re = new RegExp(`^${key}=.*$`, "m");
    text = re.test(text) ? text.replace(re, `${key}=${value}`) : `${text}\n${key}=${value}`;
  };
  set("level-name", level);
  set("allow-cheats", String(allowCheats));
  set("online-mode", "false");
  set("allow-list", "false");
  set("enable-lan-visibility", "false");
  set("content-log-console-output-enabled", "true");
  set("content-log-level", "info");
  // 同じマシンで複数のBDSを動かせるよう、毎回空きポートを使う
  set("server-port", String(await freeUdpPort("udp4")));
  set("server-portv6", String(await freeUdpPort("udp6").catch(() => freeUdpPort("udp4"))));
  writeFileSync(file, text);
}

export class BedrockServer {
  private nextId = 1;
  private pending = new Map<number, (res: BedrockResponse) => void>();
  private parts = new Map<number, string[]>();
  private readonly proc: ServerProcess;
  private readonly lock: DirLock;
  private readonly opts: BedrockStartOptions;

  private constructor(proc: ServerProcess, lock: DirLock, opts: BedrockStartOptions) {
    this.proc = proc;
    this.lock = lock;
    this.opts = opts;
    proc.onLine((line) => this.onLine(line));
  }

  /** 平坦ワールドの雛形を一度だけ作る（BDSは起動時にしかワールドを生成しないため）。 */
  private static async ensureTemplate(lock: DirLock): Promise<string> {
    const dir = paths.bedrockServer;
    const template = join(dir, "worlds", TEMPLATE);
    if (existsSync(join(template, "level.dat"))) return template;
    lock.assertHeld();
    await writeProperties(dir, TEMPLATE);
    const proc = new ServerProcess("./bedrock_server", [], {
      cwd: dir,
      env: { LD_LIBRARY_PATH: "." },
      logFile: join(paths.servers, "bedrock-template.log"),
    });
    lock.track(proc);
    await proc.waitFor((l) => l.includes("Server started"), 120_000, "bedrock template start");
    proc.write("stop");
    await proc.exited;
    // 生成済みチャンクを捨て、平坦ワールドとして作り直させる
    rmSync(join(template, "db"), { recursive: true, force: true });
    const datPath = join(template, "level.dat");
    const dat = readBedrockLevelDat(new Uint8Array(readFileSync(datPath)));
    dat.root.tag.value.set("Generator", nbt.int(2));
    writeFileSync(datPath, writeBedrockLevelDat(dat));
    return template;
  }

  static async start(opts: BedrockStartOptions = {}): Promise<BedrockServer> {
    if (opts.worldSettings === "preserve" && !opts.world) throw new Error("preserve requires an input world");
    const lock = new DirLock(paths.bedrockServer);
    lock.acquire();
    try {
      opts = { ...opts };
      BedrockServer.prepareWorld(await BedrockServer.baseWorld(opts, lock), opts);
      return await BedrockServer.spawn(opts, lock);
    } catch (e) {
      lock.release();
      throw e;
    }
  }

  private static async baseWorld(opts: BedrockStartOptions, lock: DirLock): Promise<string> {
    return opts.world ?? (await BedrockServer.ensureTemplate(lock));
  }

  /** ワールドを雛形から作り直し、パックを入れ、ベータAPIを有効にする。 */
  private static prepareWorld(base: string, opts: BedrockStartOptions): void {
    const dir = paths.bedrockServer;
    const worldDir = join(dir, "worlds", LEVEL);
    rmSync(worldDir, { recursive: true, force: true });
    cpSync(base, worldDir, { recursive: true });

    const datPath = join(worldDir, "level.dat");
    const dat = readBedrockLevelDat(new Uint8Array(readFileSync(datPath)));
    const root = dat.root.tag.value;
    const preserve = opts.worldSettings === "preserve";
    const previous = root.get("experiments");
    const experiments = previous?.type === "compound" ? previous.value : new Map();
    const beta = opts.betaApis ?? (preserve ? experiments.get("gametest")?.value === 1 : true);
    if (!preserve || opts.betaApis !== undefined) {
      experiments.set("gametest", nbt.byte(beta ? 1 : 0));
      experiments.set("experiments_ever_used", nbt.byte(beta ? 1 : 0));
      experiments.set("saved_with_toggled_experiments", nbt.byte(beta ? 1 : 0));
      root.set("experiments", nbt.compound(experiments));
    }
    if (!preserve) for (const key of ["cheatsEnabled", "commandsEnabled", "commandblocksenabled"]) root.set(key, nbt.byte(1));
    if (!preserve || opts.betaApis !== undefined) writeFileSync(datPath, writeBedrockLevelDat(dat));

    // ベータ実験が無効なワールドでは、観測用ブリッジも安定版で起動する。
    const packs = [paths.bridgePack, ...(opts.behaviorPacks ?? [])];
    const packsDir = join(worldDir, "behavior_packs");
    mkdirSync(packsDir, { recursive: true });
    const refs = packs.map((p) => {
      const m = readManifest(p);
      const entry = m.modules?.find(mod => mod.type === "script")?.entry;
      if (entry && !existsSync(join(p, entry))) {
        throw new Error(`${join(p, entry)} がありません。先に npm run build:pack を実行してください`);
      }
      const dest = join(packsDir, m.header.uuid);
      cpSync(p, dest, { recursive: true });
      if (p === paths.bridgePack && !beta) {
        const server = m.dependencies?.find(dep => dep.module_name === "@minecraft/server");
        if (!server) throw new Error("bridge pack has no @minecraft/server dependency");
        server.version = SCRIPT_API_VERSION;
        writeFileSync(join(dest, "manifest.json"), JSON.stringify(m, null, 2));
      }
      return { pack_id: m.header.uuid, version: m.header.version };
    });
    // 元のワールドが持つパック（変換器の初期化パックなど）は残す
    const refsPath = join(worldDir, "world_behavior_packs.json");
    const existing = existsSync(refsPath) ? (JSON.parse(readFileSync(refsPath, "utf8")) as { pack_id: string; version: number[] }[]) : [];
    const merged = [...existing.filter((e) => !refs.some((r) => r.pack_id === e.pack_id)), ...refs];
    writeFileSync(refsPath, JSON.stringify(merged, null, 2));

    const initPack = join(packsDir, "je2be_init");
    if (opts.verifyReuse && existsSync(join(initPack, "scripts", "main.js"))) installPackProbe(initPack, "reuse-check", REUSE);
    else opts.verifyReuse = false;
    if (opts.skipLines && existsSync(join(initPack, "scripts", "main.js"))) installPackProbe(initPack, "skip-lines", { mode: opts.skipLines, ...SKIPS });
    else opts.skipLines = undefined;
  }

  /** 準備済みのワールドでサーバーを起動し、検証パックと読み込み範囲が使えるまで待つ。 */
  private static async spawn(opts: BedrockStartOptions, lock: DirLock): Promise<BedrockServer> {
    lock.assertHeld();
    const dir = paths.bedrockServer;
    const allowCheats = opts.worldSettings === "preserve"
      ? readBedrockLevelDat(new Uint8Array(readFileSync(join(dir, "worlds", LEVEL, "level.dat")))).root.tag.value.get("cheatsEnabled")?.value === 1
      : true;
    await writeProperties(dir, LEVEL, allowCheats);
    const proc = new ServerProcess("./bedrock_server", [], {
      cwd: dir,
      env: { LD_LIBRARY_PATH: "." },
      logFile: join(paths.servers, "bedrock-last.log"),
    });
    lock.track(proc);
    const server = new BedrockServer(proc, lock, opts);
    try {
      await proc.waitFor((l) => l.includes("Server started"), 120_000, "bedrock server start");
      await proc.waitFor((l) => l.includes("JE2BE_READY"), opts.bridgeReadyTimeoutMs ?? 60_000, "bridge pack ready");

      if (opts.tickingArea === false) return server;

      const area = opts.tickingArea ?? [0, 0, 63, 63];
      const [x0, z0, x1, z1] = area;
      proc.write(`tickingarea add ${x0} 0 ${z0} ${x1} 0 ${z1} je2be`);
      // 1チャンクでも読めていないと、範囲にまたがる fill は例外を投げずに何も置かない（#1336、#1514）
      const deadline = Date.now() + 60_000;
      for (;;) {
        const res = await server.request<number[][]>("unloadedChunks", { area });
        if (!res.ok) throw new Error(`unloadedChunks: ${res.error}`);
        if (res.result!.length === 0) break;
        if (Date.now() > deadline) throw new Error(`ticking area did not load: ${JSON.stringify(res.result)}`);
        await new Promise((r) => setTimeout(r, 250));
      }
      return server;
    } catch (e) {
      proc.kill();
      await proc.exited;
      throw e;
    }
  }

  /** 検証パックに要求を送る。 */
  request<T = unknown>(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<BedrockResponse<T>> {
    const id = this.nextId++;
    const line = `scriptevent je2be:req ${JSON.stringify({ id, op, ...args })}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`timeout: ${op}`)); }, timeoutMs);
      this.pending.set(id, (res) => { clearTimeout(timer); resolve(res as BedrockResponse<T>); });
      this.proc.write(line);
    });
  }

  /** パック経由でコマンドを実行し、成功数を返す。失敗時は error に理由が入る。 */
  exec(command: string, dimension = "overworld"): Promise<BedrockResponse<{ successCount: number }>> {
    return this.request("cmd", { cmd: command, dimension });
  }

  /** ゲームの tick が n 進むまで待つ。実時間で待つと、負荷で進んだ tick 数が変わるため（#1039）。 */
  async waitTicks(n: number): Promise<void> {
    const tick = async () => (await this.request<{ tick: number }>("ping")).result!.tick;
    const end = (await tick()) + n, deadline = Date.now() + 30_000 + n * 100;
    while ((await tick()) < end) {
      if (Date.now() > deadline) throw new Error(`bedrock: ${n} ticks did not pass`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** サーバーコンソールに直接コマンドを送る（応答は log から読む）。 */
  console(command: string): void {
    this.proc.write(command);
  }

  /** 条件に合うログの行が出るまで待つ（既に出ている行も対象にする） */
  waitForLog(pred: (line: string) => boolean, timeoutMs: number, what: string): Promise<string> {
    return this.proc.waitFor(pred, timeoutMs, what);
  }

  /**
   * `save hold` を送り、保存の準備が終わるまで `save query` を繰り返し送って待つ。
   * `save query` は準備中なら未完了を返すだけで、準備が終わっても自分からは知らせない（#1160）。
   * 待てなかったときは `save resume` を送ってから投げる。準備ができたら呼び出し側が `save resume` を送る。
   */
  async saveHold(timeoutMs = 30_000, intervalMs = 250): Promise<void> {
    let ready = false, exited = false;
    const off = this.proc.onLine((line) => { if (line.includes("Files are now ready to be copied")) ready = true; });
    void this.proc.exited.then(() => { exited = true; });
    try {
      this.proc.write("save hold");
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
        if (ready) return;
        if (exited) throw new Error("bedrock: process exited while waiting for save query");
        if (Date.now() > deadline) throw new Error("bedrock: timeout waiting for save query");
        this.proc.write("save query");
      }
    } catch (e) {
      if (!exited) this.proc.write("save resume");
      throw e;
    } finally {
      off();
    }
  }

  get log(): readonly string[] {
    return this.proc.lines;
  }

  /** ローカルの性能計測用のBDSプロセスID。再起動後は新しいインスタンスから取得する。 */
  get pid(): number {
    return this.proc.pid;
  }

  async stop(): Promise<void> {
    const problem = await this.reuseProblem();
    await this.shutdown();
    this.lock.release();
    if (problem) throw new Error(problem);
  }

  /**
   * 同じワールドのまま再起動する（保存と復元の確認用）。戻り値の新しいインスタンスを使うこと。
   * このインスタンスはそれ以降使えない。
   */
  async restart(opts: { kill?: boolean } = {}): Promise<BedrockServer> {
    // kill: SIGKILL でワールドを保存させずに止める（強制終了からの復元の確認用）
    if (opts.kill) {
      this.proc.kill();
      await this.proc.exited;
    } else {
      const problem = await this.reuseProblem();
      await this.shutdown();
      if (problem) {
        this.lock.release();
        throw new Error(problem);
      }
    }
    try {
      return await BedrockServer.spawn(this.opts, this.lock);
    } catch (e) {
      this.lock.release();
      throw e;
    }
  }

  /** 検証モード（#1517・#1593）の結果を読む。比べた回数を記録し、不一致か、回数を読めなかった理由を返す。 */
  private async reuseProblem(): Promise<string | undefined> {
    return await this.probeProblem(this.opts.verifyReuse, REUSE, "使い回した値が取り直した値と違う（#1517）")
      ?? await this.probeProblem(this.opts.skipLines !== undefined, SKIPS, "飛ばすはずの行が、覚えた結果と違った（#1593）");
  }
  private async probeProblem(on: boolean | undefined, marks: typeof REUSE, message: string): Promise<string | undefined> {
    if (!on) return undefined;
    this.proc.write(`scriptevent ${marks.request} counts`);
    try {
      const line = await this.proc.waitFor((l) => l.includes(marks.counts), 30_000, "probe counts");
      console.log(line.slice(line.indexOf(marks.counts)));
    } catch (error) {
      return `検証の結果を読めない: ${error}`;
    }
    const found = this.proc.lines.filter((l) => l.includes(marks.mismatch)).map((l) => l.slice(l.indexOf(marks.mismatch) + marks.mismatch.length));
    return found.length ? `${message}\n${found.join("\n")}` : undefined;
  }

  private async shutdown(): Promise<void> {
    this.proc.write("stop");
    const timer = setTimeout(() => this.proc.kill(), 30_000);
    await this.proc.exited;
    clearTimeout(timer);
  }

  private onLine(line: string): void {
    const res = line.indexOf("JE2BE_RES ");
    if (res >= 0) {
      this.resolve(JSON.parse(line.slice(res + "JE2BE_RES ".length)) as BedrockResponse);
      return;
    }
    const part = line.indexOf("JE2BE_PART ");
    if (part >= 0) {
      const m = /^JE2BE_PART (\d+) (\d+) (\d+) (.*)$/.exec(line.slice(part));
      if (!m) return;
      const [, id, i, total, text] = m;
      const arr = this.parts.get(Number(id)) ?? [];
      arr[Number(i)] = text!;
      this.parts.set(Number(id), arr);
      if (arr.filter((s) => s !== undefined).length === Number(total)) {
        this.parts.delete(Number(id));
        this.resolve(JSON.parse(arr.join("")) as BedrockResponse);
      }
    }
  }

  private resolve(res: BedrockResponse): void {
    const w = this.pending.get(res.id);
    if (w) {
      this.pending.delete(res.id);
      w(res);
    }
  }
}
