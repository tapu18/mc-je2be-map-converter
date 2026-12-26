import { isEarlierJavaRelease } from "./java-release.ts";

// Java before 1.20.3 turns any JSON scalar of a text into the type that its field needs, and leaves out a color, click or
// hover event that it does not know. Later releases reject such a text (measured on 1.20.2 and 1.20.4, #1667).

/** Whether Java of this release reads JSON texts leniently. An unknown release is read as a current one. */
export const readsLenientText = (version: string | undefined): boolean => version !== undefined && isEarlierJavaRelease(version, "1.20.3");

type Fields = Record<string, unknown>;
export interface LenientText<T> {
  value: T;
  /** Whether later releases would read the original differently, or not at all. */
  changed: boolean;
}

const colors = new Set(["black", "dark_blue", "dark_green", "dark_aqua", "dark_red", "dark_purple", "gold", "gray", "dark_gray", "blue", "green", "aqua", "red", "light_purple", "yellow", "white"]);
const flags = ["bold", "italic", "underlined", "strikethrough", "obfuscated"];
const clicks = new Set(["open_url", "run_command", "suggest_command", "change_page", "copy_to_clipboard"]);
const resourceLocation = /^(?:[a-z0-9_.-]*:)?[a-z0-9_./-]+$/;

class Unreadable extends Error {}

class Reader {
  changed = false;

  private object(value: unknown): Fields {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Unreadable();
    return value as Fields;
  }
  private string(value: unknown): string {
    if (typeof value === "string") return value;
    if (typeof value !== "number" && typeof value !== "boolean") throw new Unreadable();
    this.changed = true;
    return String(value);
  }
  /** Only the word `true` is true, also as a string or alone in a list. The number 1 is not. */
  private flag(value: unknown): boolean {
    if (typeof value === "boolean") return value;
    this.changed = true;
    return Array.isArray(value) && value.length === 1 ? this.flag(value[0]) : this.string(value).toLowerCase() === "true";
  }
  private location(value: unknown): string {
    const id = this.string(value);
    if (!resourceLocation.test(id)) throw new Unreadable();
    return id.includes(":") ? id : `minecraft:${id}`;
  }

  private color(value: unknown): string | undefined {
    const name = this.string(value);
    if (colors.has(name)) return name;
    const hex = /^#([+-]?[\da-f]+)$/i.exec(name)?.[1], rgb = hex === undefined ? NaN : parseInt(hex, 16);
    if (rgb >= -0x80000000 && rgb <= 0x7fffffff) {
      if (rgb < 0 || rgb > 0xffffff) this.changed = true;
      return "#" + (rgb & 0xffffff).toString(16).toUpperCase().padStart(6, "0");
    }
    this.changed = true;
    return undefined;
  }
  private click(raw: unknown): Fields | undefined {
    const event = this.object(raw);
    const action = "action" in event ? this.string(event.action) : undefined, value = "value" in event ? this.string(event.value) : undefined;
    if (action !== undefined && value !== undefined && clicks.has(action)) return { action, value };
    this.changed = true;
    return undefined;
  }
  private hover(raw: unknown): Fields | undefined {
    const event = this.object(raw), action = "action" in event ? this.string(event.action) : undefined;
    const field = ["contents", "value"].find(key => key in event);
    if (field && action === "show_text") return { action, contents: this.component(event[field]) };
    // Bedrock has no hover. The parts that are not texts stay as they are.
    if (field && (action === "show_item" || action === "show_entity")) {
      if (field === "value") return { action, value: this.component(event.value) };
      if (action === "show_item" && typeof event.contents === "string") return { action, contents: event.contents };
      const contents = this.object(event.contents);
      return { action, contents: action === "show_entity" && "name" in contents ? { ...contents, name: this.component(contents.name) } : contents };
    }
    this.changed = true;
    return undefined;
  }

  private content(o: Fields): Fields {
    if ("text" in o) return { text: this.string(o.text) };
    if ("translate" in o) {
      const { with: args } = o;
      if ("with" in o && !Array.isArray(args)) throw new Unreadable();
      return {
        translate: this.string(o.translate), ...("fallback" in o && { fallback: this.string(o.fallback) }),
        // A scalar argument is text. Later releases keep a number, which reads the same, and a boolean, which does not.
        ...(Array.isArray(args) && args.length && { with: args.map(arg => typeof arg === "boolean" ? this.string(arg) : typeof arg === "number" ? String(arg) : typeof arg === "string" ? arg : this.component(arg)) }),
      };
    }
    if ("score" in o) {
      const { name, objective } = this.object(o.score);
      return { score: { name: this.string(name), objective: this.string(objective) } };
    }
    const separator = () => "separator" in o && { separator: this.component(o.separator) };
    if ("selector" in o) return { selector: this.string(o.selector), ...separator() };
    if ("keybind" in o) return { keybind: this.string(o.keybind) };
    const nbt = this.string(o.nbt), interpret = "interpret" in o && this.flag(o.interpret);
    const source = ["block", "entity", "storage"].find(key => key in o);
    if (!source) throw new Unreadable();
    return { nbt, interpret, ...separator(), [source]: source === "storage" ? this.location(o.storage) : this.string(o[source]) };
  }

  component(raw: unknown): Fields {
    if (Array.isArray(raw)) {
      const [head, ...rest] = raw.map(part => this.component(part));
      if (!head) throw new Unreadable();
      return rest.length ? { ...head, extra: [...(head.extra as unknown[] | undefined ?? []), ...rest] } : head;
    }
    if (raw === null || typeof raw !== "object") return { text: this.string(raw) };
    const o = raw as Fields, result = this.content(o);
    // Later releases let `type` choose the content.
    if ("type" in o) this.changed = true;
    if ("extra" in o) {
      if (!Array.isArray(o.extra) || !o.extra.length) throw new Unreadable();
      result.extra = o.extra.map(part => this.component(part));
    }
    for (const flag of flags) if (flag in o) result[flag] = this.flag(o[flag]);
    if ("insertion" in o) result.insertion = this.string(o.insertion);
    if ("font" in o) result.font = this.location(o.font);
    for (const [key, value] of [
      ["color", "color" in o ? this.color(o.color) : undefined],
      ["clickEvent", "clickEvent" in o ? this.click(o.clickEvent) : undefined],
      ["hoverEvent", "hoverEvent" in o ? this.hover(o.hoverEvent) : undefined],
    ] as const) if (value !== undefined) result[key] = value;
    return result;
  }
}

/** The text that Java before 1.20.3 reads from parsed JSON, in the form it writes. Undefined when it reads none. */
export function lenientText(raw: unknown): LenientText<Fields> | undefined {
  const reader = new Reader();
  try {
    const value = reader.component(raw);
    return { value, changed: reader.changed };
  } catch (error) {
    if (error instanceof Unreadable) return undefined;
    throw error;
  }
}

/** `lenientText` for the JSON itself, whose numbers Java shows as they are written: `1.50`, `1e3`. */
export function lenientJsonText(json: string): LenientText<Fields> | undefined {
  let raw: unknown, rewritten = false;
  try {
    JSON.parse(json);
    raw = JSON.parse(json.replace(/"(?:\\.|[^"\\])*"|-?\d[\d.eE+-]*/g, token => {
      if (token.startsWith('"') || String(Number(token)) === token) return token;
      rewritten = true;
      return JSON.stringify(token);
    }));
  } catch { return undefined; }
  const text = lenientText(raw);
  return text && { ...text, changed: text.changed || rewritten };
}
