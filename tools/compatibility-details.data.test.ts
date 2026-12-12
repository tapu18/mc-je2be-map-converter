import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import { paths } from "../packages/bridge/src/paths.ts";
import { currentBlocks, readPages, renderPages } from "./compatibility-details.ts";

// docs/compatibility is checked in, so a change of coverage, warning codes or versions must come with its regeneration (#744).
const required = process.env.JE2BE_REQUIRE_TEST_DATA === "1";
it.skipIf(!required && !existsSync(paths.mappings))("keeps the generated parts of docs/compatibility current", () => {
  const pages = readPages();
  const rendered = renderPages(pages, currentBlocks());
  const stale = [...rendered].filter(([name, text]) => pages.get(name) !== text).map(([name]) => name);
  expect(stale, "Run npm run docs:compatibility and commit the result").toEqual([]);
}, 60_000);
