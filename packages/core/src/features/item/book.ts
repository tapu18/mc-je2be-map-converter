import { cutName, utf8Length } from "./name.ts";

// Bedrock counts the limits of a signed book in UTF-8 bytes, not characters (#1012, measured on BDS 1.26.70.3).

export const TITLE_BYTES = 16, PAGE_BYTES = 256, BOOK_PAGES = 50;
export const cutTitle = (title: string): string => cutName(title, TITLE_BYTES);

/** Format codes still in effect at the end of the text. */
function activeCodes(text: string): string {
  const codes = new Set<string>();
  for (const [code] of text.slice(text.lastIndexOf("§r") + 1).matchAll(/§[0-9a-fklomnghijpqtus]/g)) {
    codes.delete(code);
    codes.add(code);
  }
  return [...codes].join("");
}

/** A Java page as as many Bedrock pages as its bytes need, divided after a line or a sentence where possible. */
export function splitPage(text: string): string[] {
  const pages: string[] = [];
  let rest = text;
  while (utf8Length(rest) > PAGE_BYTES) {
    let part = cutName(rest, PAGE_BYTES);
    if (part.endsWith("§")) part = part.slice(0, -1);
    const line = part.lastIndexOf("\n") + 1, sentence = /^[\s\S]*[。！？」』）.!?\s]/.exec(part)?.[0].length ?? 0;
    // A break near the start would leave the page almost empty.
    const end = [line, sentence].find(at => at > part.length / 3) ?? part.length;
    part = rest.slice(0, end);
    pages.push(part.trimEnd());
    rest = activeCodes(part) + rest.slice(end).replace(/^\n+/, "");
  }
  return [...pages, rest];
}
