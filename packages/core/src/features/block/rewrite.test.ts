import { expect, it } from "vitest";
import type { ParsedNode } from "../../command/parser.ts";
import { rewriteClone } from "./rewrite.ts";
import type { RewriteContext } from "../../command/rewrite.ts";

// No filter here: clone's bounds check needs neither a mapping table nor a grammar.
function assess(points: [string, number][][]): { rejected: string[]; warnings: string[] } {
  const rejected: string[] = [], warnings: string[] = [];
  const nodes: ParsedNode[] = points.map((coordinates, i) => ({ kind: "argument", name: ["begin", "end", "destination"][i]!,
    start: 0, end: 0, value: { kind: "coordinates", coordinates: coordinates.map(([kind, value]) => ({ kind: kind as "absolute" | "relative" | "local", value })) } }));
  nodes.push({ kind: "literal", name: "move", start: 0, end: 0 });
  rewriteClone(nodes, {} as RewriteContext, { replace: () => {}, unsupported: message => rejected.push(message), warn: message => warnings.push(message) });
  return { rejected, warnings };
}
const at = (kind: string, x: number, y = 0) => [[kind, x], [kind, y], [kind, 0]] as [string, number][];

it("rejects overlapping move bounds in either direction, including their shared edge", () => {
  for (const kind of ["absolute", "relative"]) {
    for (const x of [-2, -1, 0, 1, 2]) expect(assess([at(kind, 2), at(kind, 0), at(kind, x)]).rejected).toHaveLength(1);
    for (const x of [-3, 3]) expect(assess([at(kind, 2), at(kind, 0), at(kind, x)])).toEqual({ rejected: [], warnings: [] });
  }
});
it("warns when rotated, mixed or fractional origins prevent a static bounds check", () => {
  for (const points of [
    [at("local", 0), at("local", 2), at("local", 1)],
    [at("relative", 0), at("relative", 2), at("absolute", 1)],
    // At origin X=0.5 these single-block source and destination positions both floor to 1.
    [at("relative", 0.6), at("relative", 0.6), at("relative", 1.4)],
  ]) expect(assess(points)).toMatchObject({ rejected: [], warnings: [expect.stringContaining("重なる")] });
  const destination = at("absolute", 1); destination[1] = ["relative", 3];
  expect(assess([at("relative", 0), at("relative", 2), destination])).toEqual({ rejected: [], warnings: [] });
});
