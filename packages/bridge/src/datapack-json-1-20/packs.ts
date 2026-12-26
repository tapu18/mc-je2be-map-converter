/** `pack.mcmeta` forms, each with a base function and the same function in overlays (#1669). */
const pack = (more: object) => ({ pack: { description: "probe", pack_format: 15, ...more } });
const overlay = (formats: unknown) => ({ overlays: { entries: [{ formats, directory: "over" }] } });

export const overlayPacks: Record<string, object> = {
  plain: pack({}),
  range_array: { ...pack({ supported_formats: [15, 26] }), ...overlay([16, 26]) },
  range_object: { ...pack({ supported_formats: { min_inclusive: 15, max_inclusive: 26 } }), ...overlay({ min_inclusive: 16, max_inclusive: 26 }) },
  range_number: { ...pack({ supported_formats: 15 }), ...overlay(26) },
  no_supported: { ...pack({}), ...overlay([15, 26]) },
  later_only: { ...pack({ supported_formats: [15, 48] }), ...overlay([41, 48]) },
  // A pack that also names the current formats: Java before 1.20.2 has no overlays at all.
  since_1_20: { ...pack({ supported_formats: [15, 48] }), ...overlay([15, 48]) },
  supported_invalid: { ...pack({ supported_formats: "15" }), ...overlay([15, 26]) },
  supported_reversed: { ...pack({ supported_formats: [26, 15] }), ...overlay([15, 26]) },
  // `pack_format` outside `supported_formats`.
  format_outside: { ...pack({ supported_formats: [18, 26] }), ...overlay([15, 26]) },
  directory_invalid: { ...pack({}), overlays: { entries: [{ formats: [15, 26], directory: "Over Lay" }] } },
  entry_formats_missing: { ...pack({}), overlays: { entries: [{ directory: "over" }] } },
  overlays_array: { ...pack({}), overlays: [{ formats: [15, 26], directory: "over" }] },
  two_overlays: { ...pack({}), overlays: { entries: [{ formats: [15, 26], directory: "over" }, { formats: [15, 26], directory: "second" }] } },
  modern_range: { pack: { description: "probe", pack_format: 15, min_format: 15, max_format: 26 }, overlays: { entries: [{ min_format: 15, max_format: 26, directory: "over" }] } },
};
