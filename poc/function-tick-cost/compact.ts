import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 記録ファイル results(-entity)-<ラベル>.json の保存形式（#685）。
// 同じキーを持つ raw sample の配列は {fields, rows} の列形式にし、各回を1行の JSON にする。
// 情報は落とさない（expandRecord で元の形に戻る）。整形済みの全展開だと1ファイル数百KB〜1.4MBになっていた。

type Json = null | boolean | number | string | Json[] | {[key: string]: Json};
type Table = {fields: string[]; rows: Json[][]};

const isObject = (value: Json): value is {[key: string]: Json} => typeof value === "object" && value !== null && !Array.isArray(value);
const isTable = (value: Json): value is Table & {[key: string]: Json} =>
  isObject(value) && Object.keys(value).join() === "fields,rows" && Array.isArray(value.fields) && Array.isArray(value.rows);

function toTable(items: Json[]): Table | undefined {
  if (items.length === 0 || !items.every(isObject)) return undefined;
  const fields = Object.keys(items[0] as object);
  const same = (items as {[key: string]: Json}[]).every(item => {
    const keys = Object.keys(item);
    return keys.length === fields.length && keys.every((key, i) => key === fields[i] && !isObject(item[key]!) && !Array.isArray(item[key]));
  });
  return same ? {fields, rows: (items as {[key: string]: Json}[]).map(item => fields.map(key => item[key]!))} : undefined;
}

/** `samples` キーの配列を列形式にする。ほかの値はそのまま。 */
export function compactRecord(value: Json): Json {
  if (Array.isArray(value)) return value.map(compactRecord);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const table = key === "samples" && Array.isArray(item) ? toTable(item) : undefined;
    return [key, table ?? compactRecord(item)];
  }));
}

/** compactRecord の逆。 */
export function expandRecord(value: Json): Json {
  if (Array.isArray(value)) return value.map(expandRecord);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === "samples" && isTable(item)
    ? item.rows.map(row => Object.fromEntries(item.fields.map((field, i) => [field, row[i]!])))
    : expandRecord(item)]));
}

/** {label, runs, ...} を、各回を1行にした JSON 文字列にする。runs 以外の最上位の値はそのまま先頭に置く。 */
export function formatRecord(record: {runs: unknown[]; [key: string]: unknown}): string {
  const {runs, ...rest} = record;
  const head = Object.entries(rest).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)},`).join("");
  return `{${head}"runs":[\n${runs.map(run => JSON.stringify(compactRecord(run as Json))).join(",\n")}\n]}\n`;
}

// 既存の記録を変換する：node poc/function-tick-cost/compact.ts <results-*.json>...
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const file of process.argv.slice(2)) {
    const record = JSON.parse(readFileSync(file, "utf8")) as {runs: Json[]; [key: string]: Json};
    writeFileSync(file, formatRecord({...record, runs: record.runs.map(expandRecord)}));
  }
}
