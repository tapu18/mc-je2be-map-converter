// 試験プレイヤーを使える旧版（legacy-carpet.json）の一覧。シナリオの読み込み（CI の計画も使う）から、ほかのパッケージに依存せずに読む。
import { readFileSync } from "node:fs";

interface Source { url: string; sha256: string }

const { $comment: _, ...sources } = JSON.parse(readFileSync(new URL("./legacy-carpet.json", import.meta.url), "utf8")) as Record<string, unknown>;
export const legacyCarpetSources = sources as Record<string, { launcher: Source; mod: Source }>;
export const legacyCarpetVersions: readonly string[] = Object.keys(legacyCarpetSources);
