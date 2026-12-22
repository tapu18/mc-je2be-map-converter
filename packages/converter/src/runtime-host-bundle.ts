// 変換で同梱するランタイム（runtime-host の main.js）が、今のソースから作られたものかを確かめる（#1024）。
// tools/build-runtime-host.ts がバンドルの入力ごとのハッシュを記録し、convertOutput が変換の前に照合する。
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const REBUILD = "リポジトリのルートで npm run build:runtime-host を実行してください";
const REBUILD_AFTER_UPDATE = "更新（git pull など）の後は、リポジトリのルートで再び npm run build:runtime-host を実行してください";

/** バンドルの入力の記録。パスはリポジトリのルートからの相対で、区切りは "/"（esbuild の metafile と同じ） */
export interface RuntimeHostStamp {
  schemaVersion: 1;
  /** main.js の SHA-256 */
  bundle: string;
  /** 入力ファイルごとの SHA-256 */
  inputs: Record<string, string>;
}

const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export interface RuntimeHostPaths {
  /** リポジトリのルート */
  root: string;
  bundle: string;
  stamp: string;
}

export const runtimeHostPaths = (root: string = fileURLToPath(new URL("../../../", import.meta.url))): RuntimeHostPaths => ({
  root,
  bundle: join(root, "packages", "runtime-host", "pack", "scripts", "main.js"),
  stamp: join(root, "packages", "runtime-host", "pack", "scripts", "main.inputs.json"),
});

/** ビルドの直後に呼び、main.js と入力のハッシュを記録する。 */
export function writeRuntimeHostStamp(paths: RuntimeHostPaths, bundle: Uint8Array, inputs: readonly string[]): void {
  const stamp: RuntimeHostStamp = { schemaVersion: 1, bundle: sha256(bundle), inputs: {} };
  for (const input of [...inputs].sort()) stamp.inputs[input] = sha256(readFileSync(join(paths.root, input)));
  writeFileSync(paths.stamp, JSON.stringify(stamp, null, 2) + "\n");
}

/** 同梱してよければ undefined、そうでなければ利用者向けの理由と再ビルドの案内を返す。 */
export function runtimeHostBundleProblem(paths: RuntimeHostPaths = runtimeHostPaths()): string | undefined {
  if (!existsSync(paths.bundle)) return `ランタイムが未ビルドです（packages/runtime-host/pack/scripts/main.js）。${REBUILD}`;
  let stamp: RuntimeHostStamp | undefined;
  try {
    const parsed = JSON.parse(readFileSync(paths.stamp, "utf8")) as RuntimeHostStamp;
    if (parsed?.schemaVersion === 1 && typeof parsed.bundle === "string" && parsed.inputs && typeof parsed.inputs === "object") stamp = parsed;
  } catch { /* 記録がない・読めないものは、記録を書く前の版で作った main.js として扱う */ }
  const stale = `ランタイム（packages/runtime-host/pack/scripts/main.js）が今のソースから作られていません`;
  if (!stamp) return `${stale}（ビルドの記録 main.inputs.json がない、または読めない）。${REBUILD_AFTER_UPDATE}`;
  if (sha256(readFileSync(paths.bundle)) !== stamp.bundle) return `${stale}（main.js がビルドの記録と一致しない）。${REBUILD}`;
  const changed: string[] = [];
  for (const [input, hash] of Object.entries(stamp.inputs)) {
    const file = join(paths.root, input);
    if (!existsSync(file) || sha256(readFileSync(file)) !== hash) changed.push(input);
  }
  if (changed.length === 0) return undefined;
  const shown = changed.slice(0, 5).join("、") + (changed.length > 5 ? ` ほか ${changed.length - 5} 件` : "");
  return `${stale}（ビルド後に変わったソース: ${shown}）。${REBUILD_AFTER_UPDATE}`;
}
