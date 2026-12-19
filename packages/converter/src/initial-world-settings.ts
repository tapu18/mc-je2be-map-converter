import { existsSync } from "node:fs";
import { join } from "node:path";
import { child, nbt, type NbtTag } from "@je2be/core";
import { DEFAULT_WORLD_BORDER_SIZE, JavaWorld, readGzipNbt, type SavedWorldBorder } from "./java-world.ts";

const CLOCKS_FILE = "data/minecraft/world_clocks.dat";
const WEATHER_FILE = "data/minecraft/weather.dat";

export interface DifficultyLockWarning {
  source: string;
}

/** 狭められている、中心が動いている、大きさが変わる途中のどれか。新規ワールドの直径（59999968、一部の 26.x は 60000000）は含めない。 */
function customBorder({ size, centerX, centerZ, lerpTarget, lerpTime }: SavedWorldBorder): boolean {
  return size < DEFAULT_WORLD_BORDER_SIZE || centerX !== 0 || centerZ !== 0 || (lerpTime > 0 && lerpTarget !== size);
}

/** Chunker が落とす初期時刻・天候を補完し、BE が保持できない難易度ロックとワールドボーダーを報告する。 */
export function collectInitialWorldSettings(worldDir: string): {
  settings: ReadonlyMap<string, NbtTag>;
  difficultyLock: DifficultyLockWarning | undefined;
  worldBorders: SavedWorldBorder[];
} {
  const level = child(readGzipNbt(join(worldDir, "level.dat")), "Data");
  const savedData = (file: string) => child(readGzipNbt(join(worldDir, file)), "data");
  const settings = new Map<string, NbtTag>();

  const time = existsSync(join(worldDir, CLOCKS_FILE))
    ? child(child(savedData(CLOCKS_FILE), "minecraft:overworld"), "total_ticks")
    : child(level, "DayTime");
  // Java の Time は経過 tick。BE の Time は昼夜の進みを含む時計の値。
  if (time?.type === "long") settings.set("Time", time);

  const modernWeather = existsSync(join(worldDir, WEATHER_FILE));
  const weather = modernWeather ? savedData(WEATHER_FILE) : level;
  const rain = child(weather, "raining");
  const thunder = child(weather, "thundering");
  if (rain?.type === "byte") settings.set("rainLevel", nbt.float(rain.value === 1 ? 1 : 0));
  if (thunder?.type === "byte") {
    settings.set("lightningLevel", nbt.float(thunder.value === 1 && rain?.value === 1 ? 1 : 0));
  }
  const clearTime = child(weather, modernWeather ? "clear_weather_time" : "clearWeatherTime");
  const rainTime = child(weather, modernWeather ? "rain_time" : "rainTime");
  const thunderTime = child(weather, modernWeather ? "thunder_time" : "thunderTime");
  // BDS の /weather clear は晴れの持続時間を両方のタイマーに入れる。
  if (rain?.value === 0 && clearTime?.type === "int" && clearTime.value > 0) {
    settings.set("rainTime", clearTime);
    settings.set("lightningTime", clearTime);
  } else {
    if (rainTime?.type === "int") settings.set("rainTime", rainTime);
    if (thunderTime?.type === "int") settings.set("lightningTime", thunderTime);
  }

  const difficulty = child(level, "difficulty_settings");
  const locked = difficulty ? child(difficulty, "locked") : child(level, "DifficultyLocked");
  const difficultyLock = locked?.type === "byte" && locked.value === 1
    ? { source: difficulty ? "level.dat Data.difficulty_settings.locked" : "level.dat Data.DifficultyLocked" }
    : undefined;
  return { settings, difficultyLock, worldBorders: new JavaWorld(worldDir).worldBorders().filter(customBorder) };
}
