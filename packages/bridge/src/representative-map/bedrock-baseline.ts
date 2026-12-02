import { readFileSync } from "node:fs";

export interface BedrockBaseline {
  matched: string[];
  /** null は受け持ちなし。番号は原因を調べる Issue で、一致を保証するものではない。 */
  unmatched: Record<string, number[] | null>;
}

interface ComparedSection {
  id: string;
  checkpoints: { id: string; comparison: { passed: boolean } }[];
}

export function readBedrockBaseline(): Record<string, BedrockBaseline> {
  return JSON.parse(readFileSync(new URL("./bedrock-baseline.json", import.meta.url), "utf8"));
}

/** ID の欠落・追加も退行扱いにし、観測の削除による基準のすり抜けを防ぐ。 */
export function checkBedrockBaseline(section: ComparedSection, baseline: BedrockBaseline): string[] {
  const expected = [...baseline.matched, ...Object.keys(baseline.unmatched)];
  const actual = section.checkpoints.map(({ id }) => id);
  const errors: string[] = [];
  if (new Set(expected).size !== expected.length) errors.push("基準 ID の重複");
  if (new Set(actual).size !== actual.length) errors.push("観測 ID の重複");
  for (const id of expected) if (!actual.includes(id)) errors.push(`観測が欠落: ${id}`);
  for (const id of actual) if (!expected.includes(id)) errors.push(`基準に未登録: ${id}`);
  for (const [id, issues] of Object.entries(baseline.unmatched)) {
    if (issues !== null && (!Array.isArray(issues) || !issues.length || issues.some(n => !Number.isSafeInteger(n) || n <= 0))) {
      errors.push(`受け持ちは Issue 番号の配列か null を指定: ${id}`);
    }
  }
  for (const point of section.checkpoints) {
    if (baseline.matched.includes(point.id) && !point.comparison.passed) {
      errors.push(`一致点が退行: ${point.id}\n${JSON.stringify(point.comparison, null, 2)}`);
    }
  }
  if (errors.length) throw new Error(`BDS 基準 ${section.id}:\n${errors.join("\n")}`);
  return section.checkpoints.filter(p => p.comparison.passed && !baseline.matched.includes(p.id)).map(p => p.id);
}

export function assertBedrockBaseline(section: ComparedSection): void {
  const baseline = readBedrockBaseline()[section.id];
  if (!baseline) throw new Error(`BDS 基準がありません: ${section.id}`);
  const gained = checkBedrockBaseline(section, baseline);
  const matched = section.checkpoints.filter(p => p.comparison.passed).map(p => p.id);
  console.log(`BDS baseline ${section.id}: ${matched.length}/${section.checkpoints.length} matched; IDs=${JSON.stringify(matched)}`);
  if (gained.length) console.log(`BDS baseline ${section.id}: 新しく一致 ${JSON.stringify(gained)}。同じ PR で bedrock-baseline.json を更新してください（docs/representative-map.md）。`);
}
