import type { Position } from "unist";

/**
 * The quote's Markdown without its `>` markers, or undefined when that
 * wouldn't paste as what the quote shows: see `quoteSource` and
 * `usesOutsideDefinition`. `authored` is the text as it was written, before
 * Relay rewrote its math and file citations to render them.
 */
export function quoteMarkdown(
  source: string,
  position: Position | undefined,
  authored: string,
): string | undefined {
  const quote = quoteSource(source, position);
  if (quote === undefined) return undefined;
  // Relay's rewrite isn't what anyone wrote, and other renderers read it differently.
  if (!authored.includes(quote)) return undefined;
  if (usesOutsideDefinition(quote, source.replace(quote, ""))) return undefined;
  // Not trim(): the first line's indent can make it code.
  return unquoted(quote)
    .replace(/^\s*\n/, "")
    .trimEnd();
}

/**
 * The quote's lines, from the start of its first. Undefined unless only an
 * indent comes before its `>`: a nested quote's later lines carry their
 * container's markers, and a raw HTML <blockquote> has none to take off.
 */
function quoteSource(source: string, position: Position | undefined) {
  const start = position?.start.offset,
    end = position?.end.offset;
  if (start === undefined || end === undefined) return undefined;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  const indentOnly = /^ {0,3}$/.test(source.slice(lineStart, start));
  if (!indentOnly || source[start] !== ">") return undefined;
  return source.slice(lineStart, end);
}

const DEFINITION =
  /^(?:[ \t>]|(?:[*+-]|\d{1,9}[.)])[ \t])*\[(\^?[^\]\n]+)\]:/gm;

/**
 * Whether the quote uses a link or footnote defined elsewhere in the
 * message, which a copy of the quote alone would leave dangling.
 */
function usesOutsideDefinition(quote: string, rest: string) {
  const used = quote.toLowerCase();
  return [...rest.matchAll(DEFINITION)].some(([, label]) =>
    used.includes(`[${label!.toLowerCase()}]`),
  );
}

const MARKER = /^ {0,3}>/;
/** A lazy line that, unquoted, would underline the line above into a heading. */
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;

function unquoted(quote: string) {
  let fence: RegExp | undefined;
  return quote
    .split("\n")
    .map((line) => {
      const marker = MARKER.exec(line)?.[0];
      if (marker === undefined)
        return SETEXT_UNDERLINE.test(line) ? `\\${line.trimStart()}` : line;
      const rest = line.slice(marker.length);
      const content = withoutMarkerSpace(rest, marker.length, !!fence);
      if (fence) {
        if (fence.test(content)) fence = undefined;
      } else {
        const open = /^ {0,3}(`{3,}|~{3,})/.exec(content)?.[1];
        if (open)
          fence = new RegExp(`^ {0,3}${open[0]}{${open.length},}[ \\t]*$`);
      }
      return content;
    })
    .join("\n");
}

/**
 * `rest`, which starts at `column`, without the one column of whitespace the
 * marker takes. A tab there reaches to the next tab stop, so the columns it
 * has left stay as spaces; and since the line now starts further left, tabs
 * in its indent are spelled out as spaces too, or they'd reach further. In
 * fenced code the indent is the code's own, so only the first one is.
 */
function withoutMarkerSpace(rest: string, column: number, inFence: boolean) {
  const indent = /^[ \t]*/.exec(rest)![0];
  if (!indent) return rest;
  const taken = inFence ? indent[0]! : indent;
  let end = column;
  for (const char of taken) end = char === "\t" ? end + 4 - (end % 4) : end + 1;
  return " ".repeat(end - column - 1) + rest.slice(taken.length);
}
