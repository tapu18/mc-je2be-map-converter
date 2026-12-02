import { createHash } from "node:crypto";
import { buildLecternStructure, type LecternBook } from "@je2be/core";

export class LecternStructures {
  readonly assets = new Map<string, Uint8Array>();
  readonly ids = new Map<string, string>();

  add(book: LecternBook): void {
    const key = JSON.stringify(book);
    if (this.ids.has(key)) return;
    const name = "lectern_" + createHash("sha256").update(key).digest("hex");
    this.ids.set(key, `je2be:${name}`);
    this.assets.set(name, buildLecternStructure(book));
  }
}
