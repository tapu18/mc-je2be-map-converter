import { deserializeCommandIR, type CommandIR } from "@je2be/core";

/**
 * Visit every command in runtime data (chains, data packs), including `run` targets and IR nested in click events.
 * Decoding is the expensive part on large packs (#784): `mayMatch` sees each serialized string first, and a string
 * it rejects is skipped with everything inside. Test plain words only; nested IR is escaped once per level.
 * `macro` is set for macro lines, whose slot arguments hold placeholder values.
 */
export function visitSerializedCommands(value: unknown, mayMatch: (serialized: string) => boolean, visitCommand: (command: NonNullable<CommandIR["command"]>, macro: CommandIR["macro"], ir: CommandIR) => void): void {
  function visit(value: any, macro?: CommandIR["macro"]): void {
    if (typeof value === "string") {
      if (!value.startsWith("{") && !value.startsWith("[") || !mayMatch(value)) return;
      const decoded = deserializeCommandIR(value);
      if (decoded.ok) { visit(decoded.document.ir); return; }
      try { visit(JSON.parse(value)); } catch { /* Ordinary source text. */ }
    } else if (Array.isArray(value)) { for (const item of value) visit(item, macro); }
    else if (value && typeof value === "object" && !(value instanceof Map)) {
      // Only the outermost IR of a macro line lists its slots; `run` targets share the source offsets.
      const slots = value.macro ?? macro;
      if (typeof value.command?.name === "string") visitCommand(value.command, slots, value);
      for (const item of Object.values(value)) visit(item, slots);
    }
  }
  visit(value);
}
