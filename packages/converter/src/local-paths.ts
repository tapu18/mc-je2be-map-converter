// 作者が公開の Issue に添えるレポートから、変換した PC のディレクトリ（OS のユーザー名を含む）を除く（#1310）。

/**
 * 値の中のすべての文字列から、dirs を指す絶対パスを除く関数を作る。dirs の下のパスは相対パスになり、dirs そのものは「.」になる。
 * 区切りは `/` と `\` のどちらでも一致する。ルート（`/`、`C:\`）は、コマンドや ID を壊すので対象にしない。
 */
export function localPathRemover(dirs: readonly string[]): <T>(value: T) => T {
  const patterns = [...new Set(dirs)]
    .map(dir => ({ parts: dir.split(/[\\/]+/).filter(Boolean), absolute: /^[\\/]/.test(dir) }))
    .filter(({ parts, absolute }) => parts.length > (absolute ? 0 : 1))
    // 入れ子のディレクトリは、深い方を先に除く。
    .sort((a, b) => b.parts.length - a.parts.length)
    .map(({ parts, absolute }) => (absolute ? "[\\\\/]+" : "") + parts.map(part => part.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("[\\\\/]+"));
  if (!patterns.length) return value => value;
  // 前後が名前の続きのもの（a/tmp/b の /tmp、/home/user2 の /home/user）は別のパス。日本語の文はパスに空白なしで続くため、ASCII の文字だけを見る。
  const pattern = new RegExp(`(?<![A-Za-z0-9_.-])(?:${patterns.join("|")})(?:([\\\\/]+)|(?![A-Za-z0-9_-]))`, "giu");
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return value.replace(pattern, (_, separator?: string) => separator ? "" : ".");
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child)]));
    return value;
  };
  return <T>(value: T) => visit(value) as T;
}
