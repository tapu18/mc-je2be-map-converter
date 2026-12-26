// 照合で出る差のうち、既に知っているもの（#1597、docs/command-fuzz.md）。
// Issue を直したら、ここから除外を外す。直した所が後で戻ると、照合が失敗して気づける。
import type { TextFormat } from "../packages/core/src/index.ts";
import type { Difference } from "./command-fuzz-compare.ts";

/** fix：直す予定。直したら除外を外す。not-reproduced：Java が拒むか例外で止まる入力の差で、個別には直さない（扱いは #1711）。 */
type Plan = "fix" | "not-reproduced";
const PLAN_LABELS: Readonly<Record<Plan, string>> = { fix: "直す予定", "not-reproduced": "再現しない差" };

interface KnownDifference {
  issue: number;
  /** 同じ Issue の除外は同じ区分にする。 */
  plan: Plan;
  /** 1.21.5 より前の Java（SNBT の旧い読み方）でだけ除く。 */
  legacy?: true;
  matches(difference: Difference): boolean;
}

/** 違うのが配列の要素だけで、どれも下限を下回る値の丸め（2147483647 と -2147483648、byte は下位 8 ビットの -1 と 0）か。 */
function onlyUnderflowInArrays([java, core]: readonly [string, string]): boolean {
  const arrays = /(byteArray|intArray)\[([^\]]*)\]/g;
  if (java.replace(arrays, "$1") !== core.replace(arrays, "$1")) return false;
  const actual = [...core.matchAll(arrays)];
  return [...java.matchAll(arrays)].every(([, type, text], i) => {
    const expected = text!.split(","), found = actual[i]![2]!.split(",");
    const [high, low] = type === "byteArray" ? ["-1", "0"] : ["2147483647", "-2147483648"];
    return expected.length === found.length && expected.every((value, j) => value === found[j] || value === high && found[j] === low);
  });
}

export const KNOWN_DIFFERENCES: readonly KnownDifference[] = [
  // 小数の `string` の表記。中核は未対応と知らせる
  { issue: 553, plan: "fix", matches: d => d.kind === "unsupported" && d.detail.startsWith("unsupported floating-point string source") },
  // int の下限を下回る `data get` が 2147483647 になる
  { issue: 1645, plan: "fix", legacy: true, matches: d => d.kind === "silent" && d.fields.result?.[0] === "2147483647" && d.fields.result[1] === "-2147483648" },
  // 同じ丸めの値を byte・int の配列の要素に書く
  { issue: 1645, plan: "fix", legacy: true, matches: d => d.kind === "silent" && Object.keys(d.fields).join() === "storage" && onlyUnderflowInArrays(d.fields.storage!) },
  // 混ざったリストと bool() を読む
  { issue: 1646, plan: "not-reproduced", legacy: true, matches: d => d.kind === "accepts-invalid" && (d.response.includes("Can't insert TAG_") || d.command.includes("bool(")) },
  // 型の違うリストに要素を作る命令で、Java が例外を出して止まる
  { issue: 1647, plan: "not-reproduced", legacy: true, matches: d => d.kind === "silent" && d.response.includes("An unexpected error occurred trying to execute that command") },
  // 範囲外の insert に失敗した空のリストが要素の型を覚え、Java だけが後の値を拒む
  { issue: 1648, plan: "not-reproduced", legacy: true, matches: d => d.kind === "silent" && d.afterFailedInsert === true && d.fields.storage?.[0] === d.before },
  // 途中のフィルタが、対象を作ったことで一致しなくなり、中核だけが値を足せない
  { issue: 1649, plan: "fix", matches: d => d.kind === "silent" && d.detail === "nothing changed" && d.fields.success?.[0] === "1" && /^data modify storage \S+ .*\{.* (append|prepend|insert) /.test(d.command) },
];

/** 除外に当たる Issue の番号。当たらなければ undefined で、新しい差として扱う。 */
export function knownIssue(difference: Difference, format: TextFormat): number | undefined {
  return KNOWN_DIFFERENCES.find(known => (!known.legacy || format === "json") && known.matches(difference))?.issue;
}

/** 表示用の区分の名前。 */
export function planLabel(issue: number): string {
  return PLAN_LABELS[KNOWN_DIFFERENCES.find(known => known.issue === issue)!.plan];
}

export interface Classified {
  /** Issue の番号ごとの件数 */
  known: Map<number, number>;
  fresh: Difference[];
  /** 新しい差があれば 1 */
  exitCode: 0 | 1;
}
export function classify(differences: readonly Difference[], format: TextFormat): Classified {
  const known = new Map<number, number>(), fresh: Difference[] = [];
  for (const difference of differences) {
    const issue = knownIssue(difference, format);
    if (issue === undefined) fresh.push(difference); else known.set(issue, (known.get(issue) ?? 0) + 1);
  }
  return { known, fresh, exitCode: fresh.length ? 1 : 0 };
}
