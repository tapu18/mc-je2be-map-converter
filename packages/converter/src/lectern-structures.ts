import { createHash } from "node:crypto";
import { buildLecternStructure, type LecternBook } from "@je2be/core";

export class LecternStructures {
  readonly assets = new Map<string, Uint8Array>();
  readonly ids = new Map<string, string>();

  private readonly reservesAssetId: ((id: string) => boolean) | undefined;

  constructor(reservesAssetId?: (id: string) => boolean) {
    this.reservesAssetId = reservesAssetId;
  }

  add(book: LecternBook): void {
    const key = JSON.stringify(book);
    if (this.ids.has(key)) return;
    let name = "lectern_" + createHash("sha256").update(key).digest("hex");
    while (this.reservesAssetId?.(`je2be:${name}`)) name += "_";
    this.ids.set(key, `je2be:${name}`);
    this.assets.set(name, buildLecternStructure(book));
  }
}
