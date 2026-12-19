import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { child, nbt, readBedrockLevelDat, writeNbt } from "@je2be/core";
import { analyzeWorldConversion, collectWarnings, convertWorld, DEFAULT_CHUNKER_FORMAT, javaGrammarSources, readGzipNbt, renderMarkdownReport, setupJavaGrammar } from "@je2be/converter";
import { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths } from "./paths.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const difficultyLockCode = "WORLD_DIFFICULTY_LOCK_UNSUPPORTED";
const bedrockLevel = (dir: string) => readBedrockLevelDat(readFileSync(join(dir, "level.dat"))).root.tag.value;

function runChunker(input: string, output: string): void {
  execFileSync(paths.java, ["-jar", chunkerJar, "-i", input, "-f", DEFAULT_CHUNKER_FORMAT, "-o", output], {
    stdio: "pipe", timeout: 600_000,
  });
}

async function query(bds: BedrockServer, command: string, response: RegExp): Promise<string> {
  const start = bds.log.length;
  bds.console(command);
  return bds.waitForLog(line => bds.log.indexOf(line, start) >= start && response.test(line), 5000, command);
}

it.each([
  { version: "26.3", weather: "rain", time: 13000, duration: 6000, locked: true },
  { version: "26.3", weather: "thunder", time: 66000, duration: 7000, locked: false },
  { version: "26.3", weather: "clear", time: 0, duration: 8500, locked: false },
  { version: "1.21.11", weather: "rain", time: 13000, duration: 6000, locked: true },
])("preserves the initial world settings of Java $version ($weather)", async ({ version, weather, time, duration, locked }) => {
  const work = mkdtempSync(join(tmpdir(), "je2be-world-settings-"));
  const modern = version === "26.3";
  const raining = Number(weather !== "clear");
  const thundering = Number(weather === "thunder");
  try {
    const runtime = modern ? undefined : await setupJavaGrammar(javaGrammarSources().find(entry => entry.version === version)!);
    const java = await JavaServer.start({ ...(runtime && { runtime }), forceload: [0, 0, 0, 0] });
    try {
      expect(await java.exec("defaultgamemode adventure")).toContain("Adventure Mode");
      expect(await java.exec("difficulty peaceful")).toContain("Peaceful");
      // 保存と起動にかかる tick 数で時刻・天候が変わらないようにする。
      expect(await java.exec("gamerule minecraft:advance_time false")).toContain("false");
      expect(await java.exec("gamerule minecraft:advance_weather false")).toContain("false");
      expect(await java.exec(`time set ${time}`)).toContain(String(time));
      expect(await java.exec(`weather ${weather} ${duration}`)).toContain(weather);
      await java.exec("forceload remove all");
    } finally {
      await java.stop();
    }

    const input = java.worldDirectory;
    const levelFile = join(input, "level.dat");
    const level = readGzipNbt(levelFile);
    const data = child(level, "Data");
    if (data?.type !== "compound") throw new Error("Missing Java level.dat Data");
    const difficulty = child(data, "difficulty_settings");
    expect(child(data, "GameType")).toEqual(nbt.int(2));
    if (modern) {
      expect(child(difficulty, "difficulty")).toEqual(nbt.string("peaceful"));
      expect(child(difficulty, "hardcore")).toEqual(nbt.byte(0));
    } else {
      expect(child(data, "Difficulty")).toEqual(nbt.byte(0));
    }

    const lockPath = modern ? "difficulty_settings.locked" : "DifficultyLocked";
    if (locked) {
      // 専用 Java サーバーの /difficulty にはロック操作がない。保存後にフラグだけ立てる。
      if (difficulty?.type === "compound") difficulty.value.set("locked", nbt.byte(1));
      else data.value.set("DifficultyLocked", nbt.byte(1));
      writeFileSync(levelFile, gzipSync(writeNbt({ name: "", tag: level }, "java")));
    }

    const clocks = modern ? child(readGzipNbt(join(input, "data/minecraft/world_clocks.dat")), "data") : undefined;
    const dayTime = modern ? child(child(clocks, "minecraft:overworld"), "total_ticks") : child(data, "DayTime");
    expect(dayTime).toEqual(nbt.long(BigInt(time)));
    const savedWeather = modern ? child(readGzipNbt(join(input, "data/minecraft/weather.dat")), "data") : data;
    expect(child(savedWeather, "raining")).toEqual(nbt.byte(raining));
    expect(child(savedWeather, "thundering")).toEqual(nbt.byte(thundering));
    expect(child(savedWeather, modern ? "rain_time" : "rainTime")).toEqual(nbt.int(raining ? duration : 0));
    expect(child(savedWeather, modern ? "thunder_time" : "thunderTime")).toEqual(nbt.int(raining ? duration : 0));
    expect(child(savedWeather, modern ? "clear_weather_time" : "clearWeatherTime")).toEqual(nbt.int(raining ? 0 : duration));

    const chunker = join(work, "chunker");
    runChunker(input, chunker);
    const raw = bedrockLevel(chunker);
    expect(raw.get("GameType")).toEqual(nbt.int(2));
    expect(raw.get("Difficulty")).toEqual(nbt.int(0));
    expect(raw.get("IsHardcore")).toEqual(nbt.byte(0));
    expect(raw.has("DifficultyLocked")).toBe(false);
    expect(raw.get("Time")).toEqual(child(data, "Time"));
    expect(raw.get("Time")).not.toEqual(dayTime);
    expect(raw.get("rainLevel")).toEqual(nbt.float(0));
    expect(raw.get("rainTime")).toEqual(nbt.int(raining ? duration : 0));
    expect(raw.get("lightningLevel")).toEqual(nbt.float(0));
    expect(raw.get("lightningTime")).toEqual(nbt.int(96000));

    if (modern && locked) {
      const bds = await BedrockServer.start({ world: chunker, worldSettings: "preserve", tickingArea: false });
      try {
        expect(bds.log).toEqual(expect.arrayContaining([
          expect.stringMatching(/Game mode: 0 Survival$/),
          expect.stringMatching(/Difficulty: 1 EASY$/),
        ]));
        expect(await query(bds, "weather query", /Weather state is:/)).toContain("Weather state is: clear");
        const rawTime = Number(raw.get("Time")?.value) % 24000;
        expect(await query(bds, "time query daytime", /Daytime is/)).toMatch(new RegExp(`Daytime is ${rawTime}$`));
      } finally {
        await bds.stop();
      }
      // BDS の既定 server.properties が難易度を上書きする。ワールドの既定モードは保存される。
      const saved = bedrockLevel(join(paths.bedrockServer, "worlds", "je2be-test"));
      expect(saved.get("Difficulty")).toEqual(nbt.int(1));
      expect(saved.get("GameType")).toEqual(nbt.int(2));
    }

    const output = join(work, "converted");
    const report = convertWorld(input, output, { java: paths.java, chunkerJar });
    const converted = bedrockLevel(output);
    expect(converted.get("GameType")).toEqual(nbt.int(2));
    expect(converted.get("Difficulty")).toEqual(nbt.int(0));
    expect(converted.get("IsHardcore")).toEqual(nbt.byte(0));
    expect(converted.get("Time")).toEqual(nbt.long(BigInt(time)));
    expect(converted.get("rainLevel")).toEqual(nbt.float(raining));
    expect(converted.get("lightningLevel")).toEqual(nbt.float(thundering));
    expect(converted.get("rainTime")).toEqual(nbt.int(duration));
    expect(converted.get("lightningTime")).toEqual(nbt.int(duration));
    const warnings = collectWarnings(report);
    expect(warnings.filter(warning => warning.code === difficultyLockCode)).toEqual(locked ? [
      expect.objectContaining({ area: "world_setting", where: `level.dat Data.${lockPath}` }),
    ] : []);
    const markdown = renderMarkdownReport(report, warnings, {
      converterVersion: "test", chunkerVersion: config.chunker.version, mappingJavaVersion: "26.3",
    });
    expect(markdown.includes(difficultyLockCode)).toBe(locked);

    const bds = await BedrockServer.start({ world: output, worldSettings: "preserve", tickingArea: false });
    try {
      expect(await query(bds, "time query daytime", /Daytime is/)).toMatch(new RegExp(`Daytime is ${time % 24000}$`));
      expect(await query(bds, "weather query", /Weather state is:/)).toContain(`Weather state is: ${weather}`);
    } finally {
      await bds.stop();
    }
    const saved = bedrockLevel(join(paths.bedrockServer, "worlds", "je2be-test"));
    expect(saved.get("GameType")).toEqual(nbt.int(2));
    expect(saved.get("Time")).toEqual(nbt.long(BigInt(time)));

    if (modern && weather === "thunder" && difficulty?.type === "compound") {
      // 新規ワールドで偽のままの Hardcore が、真でも転記されることを確かめる。
      difficulty.value.set("difficulty", nbt.string("hard"));
      difficulty.value.set("hardcore", nbt.byte(1));
      writeFileSync(levelFile, gzipSync(writeNbt({ name: "", tag: level }, "java")));
      const hardcore = join(work, "hardcore");
      runChunker(input, hardcore);
      const hardcoreOutput = join(work, "converted-hardcore");
      convertWorld(input, hardcoreOutput, { java: paths.java, chunkerJar });
      for (const dir of [hardcore, hardcoreOutput]) {
        const saved = bedrockLevel(dir);
        expect(saved.get("Difficulty")).toEqual(nbt.int(3));
        expect(saved.get("IsHardcore")).toEqual(nbt.byte(1));
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// 26.x・1.21.9 以降・1.21.8 以前で保存場所が違う（#867）
it.each(["26.3", "1.21.11", "1.21.8"])("reports a changed world border of Java %s, but not the default one", async version => {
  const runtime = version === "26.3" ? undefined : await setupJavaGrammar(javaGrammarSources().find(entry => entry.version === version)!);
  const borderWarnings = async (commands: string[]) => {
    const java = await JavaServer.start({ ...(runtime && { runtime }), forceload: [0, 0, 0, 0] });
    try {
      for (const command of commands) expect(await java.exec(command)).toMatch(/^Set the /);
    } finally {
      await java.stop();
    }
    const report = analyzeWorldConversion(java.worldDirectory, { java: paths.java, chunkerJar });
    return collectWarnings(report).filter(warning => warning.code === "WORLD_BORDER_UNSUPPORTED").map(({ where, what }) => ({ where, what }));
  };
  expect(await borderWarnings([])).toEqual([]);
  const perDimension = version !== "1.21.8";
  const file = (modern: string, legacy: string) => version === "26.3" ? `dimensions/minecraft/${modern}/data/minecraft/world_border.dat` : legacy;
  expect(await borderWarnings([
    "worldborder center 12 -34", "worldborder set 10000",
    ...(perDimension ? ["execute in minecraft:the_nether run worldborder set 130"] : []),
  ])).toEqual([
    { where: perDimension ? file("overworld", "data/world_border.dat") : "level.dat Data.BorderSize",
      what: `${perDimension ? "minecraft:overworld" : "全ディメンション"} のワールドボーダー（直径 10000、中心 (12.5, -33.5)）` },
    ...(perDimension ? [{ where: file("the_nether", "DIM-1/data/world_border.dat"), what: "minecraft:the_nether のワールドボーダー（直径 130、中心 (0, 0)）" }] : []),
  ]);
});
