// 計測用に複製したランタイムへ、関数の行の境界と選択の境界を差し込む（#1518）。
// 製品のバンドルには入れない。境界が見つからなければ失敗する。

const LINE = /const (\w+) = yield \{ kind: "command", ir: line, depth: depth \+ 1, context, origin: \{ function: (\w+), line: (\w+) \}, stores: \w+ \};/g;
const SELECT = /^function (selectEntities\w*)\(/gm;

/** Edit the bundled text of the runtime. The hooks do nothing until a probe sets `globalThis.je2beLines`. */
export function addLineHooks(bundle: string): string {
  const only = (pattern: RegExp): RegExpExecArray => {
    const found = [...bundle.matchAll(pattern)];
    if (found.length !== 1) throw Error(`expected one place for ${pattern}, found ${found.length}`);
    return found[0]!;
  };
  const [line, result, name, number] = only(LINE);
  const [select, selectEntities] = only(SELECT);
  const [, selectRuntimeEntities] = only(/^function (selectRuntimeEntities\w*)\(/gm);
  const [, getNbtPath] = only(/^function (getNbtPath\w*)\(/gm);
  return bundle
    .replace(line, () => `globalThis.je2beLines?.enter(${name}, ${number}, line, context);\n${line}\nglobalThis.je2beLines?.leave(${result});`)
    .replace(select, () => `function ${selectEntities}(...args) { const hooks = globalThis.je2beLines; return hooks ? hooks.select(() => unhooked_${selectEntities}(...args)) : unhooked_${selectEntities}(...args); }\nfunction unhooked_${selectEntities}(`)
    + `\nglobalThis.je2beCore = { selectRuntimeEntities: ${selectRuntimeEntities}, getNbtPath: ${getNbtPath} };\n`;
}
