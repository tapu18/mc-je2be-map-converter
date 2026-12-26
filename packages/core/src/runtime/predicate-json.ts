import { isEarlierJavaRelease } from "../command/java-release.ts";

// Field readers shared by the predicate compilers. Anything outside the measured forms throws, and the caller reports it.
export type Bounds = number | {min?: number; max?: number};
export const object = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("expected object");
  return v as Record<string, unknown>;
};
export const keys = (v: Record<string, unknown>, allowed: string[], what = "field") => {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw Error(`unsupported ${what} ${k}`);
};
export const resourceId = (v: unknown): string => {
  if (typeof v !== "string" || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(v)) throw Error("unsupported resource ID or tag");
  return v.includes(":") ? v : `minecraft:${v}`;
};
export const resourceIds = (v: unknown) => (Array.isArray(v) ? v : [v]).map(resourceId);
export const number = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isFinite(v)) throw Error("expected finite number");
  return v;
};
/** Java before 1.20.2 converts some values of another type, and later versions reject or ignore them (measured on 1.20 to 1.20.3, #1682). */
export const convertsJsonValues = (sourceVersion: string) => isEarlierJavaRelease(sourceVersion, "1.20.2");
/** A boolean as those versions read it: a string can say true, and a number is always false. */
export const convertedBoolean = (v: unknown): unknown => typeof v === "string" ? v.toLowerCase() === "true" : typeof v === "number" ? false : v;
export function bounds(v: unknown): Bounds {
  if (typeof v === "number") return number(v);
  const o = object(v); keys(o, ["min", "max"]);
  return {...(o.min === undefined ? {} : {min: number(o.min)}), ...(o.max === undefined ? {} : {max: number(o.max)})};
}
export const inBounds = (v: number, b: Bounds) => typeof b === "number" ? v === b : (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max);
