export function isEarlierJavaRelease(version: string, boundary: string): boolean {
  const parts = version.split(".").map(Number);
  const target = boundary.split(".").map(Number);
  for (let index = 0; index < Math.max(parts.length, target.length); index++) {
    const part = parts[index] ?? 0;
    const other = target[index] ?? 0;
    if (part !== other) return part < other;
  }
  return false;
}
