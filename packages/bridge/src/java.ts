// Java版サーバーの起動・操作。毎回新しいワールドで起動する。
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { entityUuid, nbt, parseSnbt } from "@je2be/core";
import { paths } from "./paths.ts";
import { ServerProcess } from "./process.ts";
import { Rcon } from "./rcon.ts";
import { DirLock, freeTcpPort } from "./resources.ts";
import { dumpJavaWorld, type JavaDump, type JavaDumpRequest, type Vec3 } from "./java-dump.ts";

export interface JavaStartOptions {
  /** 版別の検証サーバーを使う場合。省略時は tools/servers.json の固定版。 */
  runtime?: { java: string; serverDirectory: string };
  /** ワールドの datapacks/ にコピーするデータパックのディレクトリ */
  datapacks?: string[];
  /** 新規ワールドで有効にするパック ID の順序（例: vanilla, file/my-pack）。 */
  initialEnabledPacks?: string[];
  /** 既存ワールドを使う場合のディレクトリ（コピーして使う） */
  world?: string;
  /** シナリオでコマンドブロックを有効にする。 */
  enableCommandBlock?: boolean;
  memory?: string;
  /** 省略時は空きポートを使う */
  rconPort?: number;
  /** 起動完了（RCON の待ち受け）を待つ上限。既定は 180 秒 */
  startTimeoutMs?: number;
  /** 常時読み込む範囲（x, z の最小・最大）。既定は 0..63 */
  forceload?: [number, number, number, number];
}

/** 起動に失敗した Java サーバー。ログは後続の起動で上書きされない専用のファイルに残る（#860）。 */
export class JavaStartError extends Error {
  readonly reason: string;
  readonly logFile: string;
  readonly lines: readonly string[];

  constructor(cause: unknown, logFile: string, lines: readonly string[]) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`${reason}（起動ログ: ${logFile}）`, { cause });
    this.name = "JavaStartError";
    this.reason = reason;
    this.logFile = logFile;
    this.lines = lines;
  }
}

/** 失敗した起動のプロセスを止め、最後までのログを servers/ 直下に保存する。CI の成果物は servers/*.log を集める。 */
async function stopFailedStart(proc: ServerProcess, cause: unknown): Promise<JavaStartError> {
  // まだ動いていれば、どこで止まっているかをスレッドダンプで残す。終了済みならすぐ戻る
  proc.requestThreadDump();
  await proc.waitFor((l) => l.startsWith("JNI global refs"), 5_000, "thread dump").catch(() => {});
  proc.kill();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([proc.exited, new Promise((resolve) => { timer = setTimeout(resolve, 10_000); })]);
  clearTimeout(timer);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logFile = join(paths.servers, `java-start-failure-${stamp}-${process.pid}.log`);
  const error = new JavaStartError(cause, logFile, [...proc.lines]);
  try {
    mkdirSync(paths.servers, { recursive: true });
    writeFileSync(logFile, [`# ${error.reason}`, ...error.lines, ""].join("\n"));
  } catch (e) {
    console.warn(`Java の起動ログを保存できませんでした: ${logFile}: ${String(e)}`);
  }
  return error;
}

const PASSWORD = "je2be-local";
const LEVEL = "je2be-test";
type LaunchOptions = JavaStartOptions & { carpet?: true };

function playerName(name: string): string {
  if (!/^[a-z0-9_]{1,16}$/i.test(name)) throw new Error(`Invalid player name: ${name}`);
  return name;
}

/** チャンクの実際の読み込みを待つ。forceload の成功応答は読み込み完了を示さない。 */
export async function waitForJavaChunk(java: Pick<Rcon, "exec">, dimension: string, pos: Vec3): Promise<void> {
  const command = `execute in ${dimension} if loaded ${pos.join(" ")}`;
  const deadline = Date.now() + 60_000;
  for (;;) {
    const response = (await java.exec(command)).trim();
    if (response === "Test passed") return;
    if (response !== "Test failed") throw new Error(`Java chunk load check failed: ${command}: ${response}`);
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for Java chunk: ${command}: ${response}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * forceload の範囲（ブロック座標）にかかるチャンクをすべて待つ。
 * 角のチャンクだけを待つと、遅い環境では残りのチャンクが未読み込みのまま次のコマンドに進む（#1083）。
 */
export async function waitForJavaChunks(java: Pick<Rcon, "exec">, dimension: string, [x0, z0, x1, z1]: readonly [number, number, number, number]): Promise<void> {
  const chunk = (v: number) => Math.floor(v / 16);
  for (let cz = chunk(Math.min(z0, z1)); cz <= chunk(Math.max(z0, z1)); cz++)
    for (let cx = chunk(Math.min(x0, x1)); cx <= chunk(Math.max(x0, x1)); cx++)
      await waitForJavaChunk(java, dimension, [cx * 16, 0, cz * 16]);
}

export class JavaServer {
  private readonly proc: ServerProcess;
  private readonly rcon: Rcon;
  private readonly lock: DirLock;
  private readonly opts: LaunchOptions;
  /** The port that clients join. */
  readonly port: number;

  private constructor(proc: ServerProcess, rcon: Rcon, lock: DirLock, opts: LaunchOptions, port: number) {
    this.port = port;
    this.proc = proc;
    this.rcon = rcon;
    this.lock = lock;
    this.opts = opts;
  }

  static start(opts: JavaStartOptions = {}): Promise<JavaServer> {
    return JavaServer.startWith(opts);
  }

  /** Fabric + Carpet の操作検証用サーバーを 1 GiB のヒープ上限で起動する。runtime は旧版の Carpet のサーバー（#1630）。 */
  static startCarpet(opts: Omit<JavaStartOptions, "memory"> = {}): Promise<JavaServer> {
    return JavaServer.startWith({ ...opts, memory: "1G", carpet: true });
  }

  private static async startWith(opts: LaunchOptions): Promise<JavaServer> {
    const lock = new DirLock(JavaServer.directory(opts));
    lock.acquire();
    try {
      JavaServer.prepareWorld(opts);
      const { proc, rcon, port } = await JavaServer.launch(opts, lock);
      return new JavaServer(proc, rcon, lock, opts, port);
    } catch (e) {
      lock.release();
      throw e;
    }
  }

  private static directory(opts: LaunchOptions): string {
    return opts.runtime?.serverDirectory ?? (opts.carpet ? paths.carpetServer : paths.javaServer);
  }

  get worldDirectory(): string { return join(JavaServer.directory(this.opts), LEVEL); }

  /** ワールドを作り直し、データパックを入れる。 */
  private static prepareWorld(opts: LaunchOptions): void {
    const worldDir = join(JavaServer.directory(opts), LEVEL);
    rmSync(worldDir, { recursive: true, force: true });
    if (opts.world) cpSync(opts.world, worldDir, { recursive: true });
    for (const dp of opts.datapacks ?? []) {
      mkdirSync(join(worldDir, "datapacks"), { recursive: true });
      cpSync(dp, join(worldDir, "datapacks", basename(dp)), { recursive: true });
    }
  }

  private static async launch(opts: LaunchOptions, lock: DirLock): Promise<{ proc: ServerProcess; rcon: Rcon; port: number }> {
    lock.assertHeld();
    const dir = JavaServer.directory(opts);
    const rconPort = opts.rconPort ?? (await freeTcpPort());
    const serverPort = await freeTcpPort();
    writeFileSync(
      join(dir, "server.properties"),
      [
        `level-name=${LEVEL}`,
        "level-type=minecraft\\:flat",
        "generate-structures=false",
        "online-mode=false",
        `server-port=${serverPort}`,
        "spawn-protection=0",
        ...(opts.enableCommandBlock ? ["enable-command-block=true"] : []),
        "view-distance=4",
        "simulation-distance=4",
        "spawn-monsters=false",
        "enable-rcon=true",
        `rcon.password=${PASSWORD}`,
        `rcon.port=${rconPort}`,
        "broadcast-rcon-to-ops=false",
        "function-permission-level=2",
        ...(opts.initialEnabledPacks ? [`initial-enabled-packs=${opts.initialEnabledPacks.join(",")}`] : []),
        "",
      ].join("\n"),
    );
    const logFile = opts.carpet ? join(paths.servers, "java-carpet-last.log")
      : join(opts.runtime ? dir : paths.servers, "java-last.log");
    const proc = new ServerProcess(opts.runtime?.java ?? paths.java, [`-Xmx${opts.memory ?? "1G"}`, "-jar", "server.jar", "nogui"], {
      cwd: dir,
      logFile,
    });
    lock.track(proc);
    try {
      await proc.waitFor((l) => l.includes("RCON running on"), opts.startTimeoutMs ?? 180_000, "java server start");
      const rcon = new Rcon();
      await rcon.connect("127.0.0.1", rconPort, PASSWORD);

      // プレイヤーがいないとチャンクが読み込まれないため、BDS側のticking areaと同じ範囲を常時読み込む
      const area = opts.forceload ?? [0, 0, 63, 63];
      await rcon.exec(`forceload add ${area.join(" ")}`);
      await waitForJavaChunks(rcon, "minecraft:overworld", area);
      return { proc, rcon, port: serverPort };
    } catch (e) {
      throw await stopFailedStart(proc, e);
    }
  }

  /**
   * ワールドを保存し（save-all flush）、保存データから状態を取り出す。
   * RCON の文字列出力では取れないブロックステート、エンティティ一覧、storage の型付きの値を得るため。
   */
  async dump(req: JavaDumpRequest): Promise<JavaDump> {
    const res = await this.rcon.exec("save-all flush");
    if (!/Saved the game/.test(res)) throw new Error(`save-all flush failed: ${res}`);
    return dumpJavaWorld(this.worldDirectory, req);
  }

  /** コマンドを実行し、フィードバック文字列を返す。先頭の `/` は不要。 */
  exec(command: string): Promise<string> {
    return this.rcon.exec(command);
  }

  /**
   * 止めていないサーバーで、ゲーム時間が n tick 進むまで待つ。実時間で待つと、負荷で進んだ tick 数が変わるため（#1039）。
   * `tick freeze` 中は進まないので、`tick step` を使う（`javaTicks`）。
   */
  async waitGameTicks(n: number): Promise<void> {
    const gametime = async (): Promise<number> => Number(/(\d+)/.exec(await this.exec("time query gametime"))?.[1]);
    const end = (await gametime()) + n, deadline = Date.now() + 30_000 + n * 100;
    while ((await gametime()) < end) {
      if (Date.now() > deadline) throw new Error(`java: ${n} game ticks did not pass`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Carpet の偽プレイヤーが参加するのを待ち、dump() に渡せる UUID を返す。 */
  async spawnFakePlayer(name: string, at: Vec3): Promise<string> {
    if (!this.opts.carpet) throw new Error("startCarpet() is required for fake players");
    const target = playerName(name);
    const response = await this.exec(`player ${target} spawn at ${at.join(" ")}`);
    const deadline = Date.now() + 10_000;
    do {
      const data = await this.exec(`data get entity ${target} UUID`);
      const uuidArray = /\[I;[^\]]+\]/.exec(data)?.[0];
      if (uuidArray) {
        const uuid = entityUuid(nbt.compound({ UUID: parseSnbt(uuidArray) }));
        if (uuid) return uuid;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error(`Fake player ${target} did not join: ${response}`);
  }

  /** 偽プレイヤーを指定座標へ移す。 */
  moveFakePlayer(name: string, to: Vec3): Promise<string> {
    if (!this.opts.carpet) throw new Error("startCarpet() is required for fake players");
    return this.exec(`teleport ${playerName(name)} ${to.join(" ")}`);
  }

  /** 偽プレイヤーの向きを変え、次の tick に右クリックを1回実行する。 */
  async rightClickFakePlayer(name: string, lookAt?: Vec3): Promise<string> {
    if (!this.opts.carpet) throw new Error("startCarpet() is required for fake players");
    const target = playerName(name);
    if (lookAt) await this.exec(`player ${target} look at ${lookAt.join(" ")}`);
    return this.exec(`player ${target} use once`);
  }

  get log(): readonly string[] {
    return this.proc.lines;
  }

  async stop(): Promise<void> {
    await this.shutdown();
    this.lock.release();
  }

  private async shutdown(): Promise<void> {
    try {
      await this.rcon.exec("stop");
    } catch {
      // 停止時に接続が切れることがある
    }
    this.rcon.close();
    const timer = setTimeout(() => this.proc.kill(), 30_000);
    await this.proc.exited;
    clearTimeout(timer);
  }

  /**
   * 同じワールドのまま再起動する（保存と復元の確認用）。戻り値の新しいインスタンスを使うこと。
   * このインスタンスはそれ以降使えない。
   */
  async restart(): Promise<JavaServer> {
    await this.shutdown();
    try {
      const { proc, rcon, port } = await JavaServer.launch(this.opts, this.lock);
      return new JavaServer(proc, rcon, this.lock, this.opts, port);
    } catch (e) {
      this.lock.release();
      throw e;
    }
  }
}
