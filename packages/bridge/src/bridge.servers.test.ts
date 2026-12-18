// ブリッジ自体の動作確認。両サーバーで同じ操作をし、結果を取り出せることを確かめる。
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BedrockServer, JavaServer, JavaStartError, paths } from "./index.ts";

describe("java bridge", () => {
  let java: JavaServer;
  beforeAll(async () => { java = await JavaServer.start(); });
  afterAll(async () => { await java?.stop(); });

  it("runs commands and reads scores", async () => {
    await java.exec("scoreboard objectives add t dummy");
    await java.exec("scoreboard players set #a t 41");
    await java.exec("scoreboard players add #a t 1");
    expect(await java.exec("scoreboard players get #a t")).toMatch(/#a has 42 \[t\]/);
  });

  it("reads block states and storage", async () => {
    await java.exec("setblock 0 -50 0 minecraft:oak_stairs[facing=east,half=top]");
    expect(await java.exec("execute if block 0 -50 0 minecraft:oak_stairs[facing=east]")).toMatch(/Test passed/);
    expect(await java.exec("execute if block 0 -50 0 minecraft:oak_stairs[facing=west]")).toMatch(/Test failed/);
    await java.exec('data modify storage je2be:t v set value {a:[1,2,3]}');
    expect(await java.exec("data get storage je2be:t v")).toMatch(/\{a: \[1, 2, 3\]\}/);
  });
});

describe("bedrock bridge", () => {
  let bds: BedrockServer;
  beforeAll(async () => { bds = await BedrockServer.start(); });
  afterAll(async () => { await bds?.stop(); });

  it("pings", async () => {
    const res = await bds.request<{ tick: number }>("ping");
    expect(res.ok).toBe(true);
    expect(typeof res.result?.tick).toBe("number");
  });

  it("runs commands and reads scores", async () => {
    expect((await bds.exec("scoreboard objectives add t dummy")).ok).toBe(true);
    await bds.exec("scoreboard players set a t 41");
    await bds.exec("scoreboard players add a t 1");
    const res = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
    expect(res.result?.find((o) => o.objective === "t")?.scores).toEqual([
      expect.objectContaining({ participant: "a", score: 42 }),
    ]);
  });

  // runCommand は構文エラーで例外、実行時の失敗では successCount 0 を返す（理由の文字列は取れない）
  it("distinguishes syntax errors from runtime failures", async () => {
    const syntax = await bds.exec("this_is_not_a_command");
    expect(syntax.ok).toBe(false);
    expect(syntax.error).toMatch(/Syntax error/);
    const runtime = await bds.exec("scoreboard players add nobody missing_objective 1");
    expect(runtime).toMatchObject({ ok: true, result: { successCount: 0 } });
  });

  // BE 1.26.63 の階段は weirdo_direction（0〜3）と minecraft:corner を持つ
  it("reads block states", async () => {
    const set = await bds.exec('setblock 1 10 1 oak_stairs ["weirdo_direction"=2,"upside_down_bit"=true]');
    expect(set.result?.successCount).toBe(1);
    const res = await bds.request<{ type: string; states: Record<string, unknown> }[]>("blocks", { from: [1, 10, 1] });
    expect(res.result?.[0]).toMatchObject({
      type: "minecraft:oak_stairs",
      states: { weirdo_direction: 2, upside_down_bit: true, "minecraft:corner": "none" },
    });
  });

  it("generates a flat world", async () => {
    const res = await bds.request<{ type: string }[]>("blocks", { from: [0, -64, 0], to: [0, -60, 0] });
    expect(res.result?.map((b) => b.type)).toEqual([
      "minecraft:bedrock", "minecraft:dirt", "minecraft:dirt", "minecraft:grass_block", "minecraft:air",
    ]);
  });

  it("handles large responses", async () => {
    const res = await bds.request<unknown[]>("blocks", { from: [0, 0, 0], to: [9, 9, 9] });
    expect(res.result).toHaveLength(1000);
  });
});

describe("restart keeps the world", () => {
  it("bedrock", async () => {
    let bds = await BedrockServer.start();
    try {
      await bds.exec("scoreboard objectives add r dummy");
      await bds.exec("scoreboard players set a r 7");
      await bds.exec("setblock 3 -50 3 gold_block");
      bds = await bds.restart();
      const scores = await bds.request<{ objective: string; scores: { participant: string; score: number }[] }[]>("scores");
      expect(scores.result?.find((o) => o.objective === "r")?.scores).toEqual([expect.objectContaining({ participant: "a", score: 7 })]);
      const blocks = await bds.request<{ type: string }[]>("blocks", { from: [3, -50, 3] });
      expect(blocks.result?.[0]?.type).toBe("minecraft:gold_block");
    } finally {
      await bds.stop();
    }
  });

  it("java", async () => {
    let java = await JavaServer.start();
    try {
      await java.exec("scoreboard objectives add r dummy");
      await java.exec("scoreboard players set #a r 7");
      await java.exec("setblock 3 -50 3 minecraft:gold_block");
      java = await java.restart();
      expect(await java.exec("scoreboard players get #a r")).toMatch(/#a has 7 \[r\]/);
      expect(await java.exec("execute if block 3 -50 3 minecraft:gold_block")).toMatch(/Test passed/);
    } finally {
      await java.stop();
    }
  });
});

describe("rcon long requests and responses", () => {
  it("rejects too long commands, joins long responses, and serializes concurrent calls", async () => {
    const java = await JavaServer.start();
    try {
      // コマンドは 1446 バイトまで。超えると送る前に失敗する（サーバーは接続を切るため）
      await expect(java.exec(`say ${"x".repeat(1500)}`)).rejects.toThrow(/too long/);
      // 約1,300文字の文字列を6個並べ、応答を 4096 文字より長くする
      await java.exec("data modify storage je2be:long v set value []");
      for (let i = 0; i < 6; i++) await java.exec(`data modify storage je2be:long v append value "${String(i).repeat(1300)}"`);
      const text = await java.exec("data get storage je2be:long v");
      expect(text.length).toBeGreaterThan(6 * 1300);
      expect(text).toContain(`${"5".repeat(1300)}"]`);
      // 続くコマンドの応答がずれないこと
      expect(await java.exec("data get storage je2be:long v[0]")).toContain(`"${"0".repeat(1300)}"`);
      // 同時に呼んでも、順に送られてそれぞれの応答が返る
      const many = await Promise.all([1, 2, 3, 4, 5].map((i) => java.exec(`data get storage je2be:long v[${i}]`)));
      expect(many.map((t) => /"(\d)\d*"/.exec(t)?.[1])).toEqual(["1", "2", "3", "4", "5"]);
    } finally {
      await java.stop();
    }
  });
});

describe("java start failure", () => {
  it("keeps the failed start's log after another server starts (#860)", async () => {
    const error = await JavaServer.start({ startTimeoutMs: 3_000 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JavaStartError);
    const { reason, logFile } = error as JavaStartError;
    expect(reason).toBe("timeout waiting for java server start");
    try {
      const before = readFileSync(logFile, "utf8");
      // 止まった場所を調べるためのスレッドダンプ
      expect(before).toContain("Full thread dump");

      const java = await JavaServer.start();
      await java.stop();
      expect(readFileSync(join(paths.servers, "java-last.log"), "utf8")).toContain("RCON running on");
      expect(readFileSync(logFile, "utf8")).toBe(before);
    } finally {
      // CI の成果物で本物の起動失敗と紛れないようにする
      rmSync(logFile, { force: true });
    }
  });
});
