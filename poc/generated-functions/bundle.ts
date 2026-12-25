import { build, type Plugin } from "esbuild";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("./", import.meta.url));

/** 差し込む箇所。製品のソースが変わって見つからなければ、ビルドを失敗させる。 */
const patches: Record<string, readonly (readonly [from: string, to: string])[]> = {
  "packages/core/src/runtime/command.ts": [
    ["          state.host?.functionStarted?.(name);\n", `          const generated = generatedHook.run?.(state, name, context, input.value, depth);
          if (generated) {
            single = generated;
            if (!isNoResult(single)) { results++; if (single.success) total += single.result; }
            continue;
          }
          state.host?.functionStarted?.(name);\n`],
    // 解釈に戻した行にも、関数の行番号と深さを渡す。
    ["timeExpired?: () => boolean): CommandResult {", "timeExpired?: () => boolean, initial?: {origin?: FunctionLine; depth: number}): CommandResult {"],
    [`let request: Request = {kind: "command", ir, depth: 0,`, `let request: Request = {kind: "command", ...(initial?.origin && {origin: initial.origin}), ir, depth: initial?.depth ?? 0,`],
  ],
  "packages/runtime-host/src/session.ts": [
    ["    this.state = state;\n", "    this.state = state;\n    generatedHook.session?.(state, this);\n"],
  ],
};

const hookPlugin: Plugin = {name: "generated-functions-hook", setup(builder) {
  builder.onLoad({filter: /packages\/(core\/src\/runtime\/command|runtime-host\/src\/session)\.ts$/}, ({path}) => {
    let contents = readFileSync(path, "utf8");
    const [, edits] = Object.entries(patches).find(([file]) => path.endsWith(file))!;
    for (const [from, to] of edits) {
      if (contents.split(from).length !== 2) throw Error(`hook position not found once in ${path}: ${from}`);
      contents = contents.replace(from, () => to);
    }
    return {contents: `import { generatedHook } from ${JSON.stringify(resolve(here, "hook.ts"))};\n${contents}`, loader: "ts"};
  });
}};

/** 使い捨てのパックに入れる 1 本のバンドル。製品のソースと配布物は変えない。 */
export async function bundle(entry: string, external: readonly string[]): Promise<string> {
  const result = await build({entryPoints: [resolve(here, entry)], bundle: true, format: "esm", platform: "neutral", target: "es2022", write: false,
    external: ["@minecraft/server", "@minecraft/server-ui", ...external], plugins: [hookPlugin]});
  return result.outputFiles[0]!.text;
}
