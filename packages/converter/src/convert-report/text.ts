// 警告の収集・範囲の記述・描画で共有する文と判定。

export const UNDECIDED = "対処は未定（変換器の対応を待つ）";

export const JAPANESE = /[぀-ヿ㐀-鿿]/;
export const isJapanese = (text: string): boolean => JAPANESE.test(text);

export const FUNCTION_DIRECTORY = /^(tags\/)?functions?$/;
const fmt = (n: number): string => Number.isInteger(n) ? String(n) : n.toFixed(2);
export const reportSite = (dimension: string, pos: readonly number[]): string => `${dimension} (${pos.map(fmt).join(", ")})`;
