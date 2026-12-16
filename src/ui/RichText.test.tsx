// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

const { writeClipboard } = vi.hoisted(() => ({
  writeClipboard: vi.fn(async (_text: string, _html?: string) => {}),
}));

vi.mock("../lib/api", () => ({ api: { writeClipboard } }));
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { RichText } from "./RichText";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const render = (text: string, html?: boolean) =>
  renderToStaticMarkup(<RichText text={text} html={html} />);

describe("RichText file citations", () => {
  const text =
    'I checked your PDF: :codex-file-citation{path="/Users/me/Downloads/source.pdf" purpose="source"}';

  it("renders an outside citation as the existing clickable file chip", () => {
    const out = renderToStaticMarkup(
      <RichText text={text} projectRoot="/project" onOpenFile={() => {}} />,
    );
    expect(out).toContain('class="chat-file-link"');
    expect(out).toContain('title="/Users/me/Downloads/source.pdf"');
    expect(out).toContain("source.pdf</span>");
    expect(out).not.toContain("codex-file-citation");
  });

  it.each([
    "C:\\Users\\jan\\Desktop\\sklad.png",
    "C:/Users/jan/Desktop/sklad.png",
    "file:///C:/Users/jan/Desktop/sklad.png",
  ])("links a Windows file outside the project: %s", (href) => {
    const out = renderToStaticMarkup(
      <RichText
        text={`[Stáhnout fotku](${href})`}
        projectRoot="C:\\Projects\\shop"
        onOpenFile={() => {}}
      />,
    );
    expect(out).toContain('class="chat-file-link"');
    expect(out).toContain("sklad.png</span>");
  });

  it.each(["C:\\Users\\jan\\Temp\\clip.mp4", "C:/Users/jan/Temp/clip.mp4"])(
    "hands a Windows drive path to the answer's image: %s",
    (src) => {
      const image = vi.fn(() => null);
      renderToStaticMarkup(<RichText text={`![clip](${src})`} image={image} />);
      expect(image).toHaveBeenCalledWith(src.replaceAll("\\", "%5C"), "clip");
    },
  );

  it("keeps a file link without an opener as text, not an href", () => {
    expect(render("[photo](file:///C:/Users/jan/sklad.png)")).toBe(
      '<div class="markdown"><p><span>photo</span></p></div>',
    );
  });

  it("shows a project folder's full path on hover", () => {
    const out = renderToStaticMarkup(
      <RichText
        text="Saved in `HousePlanner/`."
        projectRoot="/Users/me/Projects/"
        onOpenFile={() => {}}
      />,
    );
    expect(out).toContain('title="/Users/me/Projects/HousePlanner"');
    expect(out).toContain("HousePlanner</span>");
  });

  it("shows a readable filename without a file opener", () => {
    expect(render(text)).toBe(
      '<div class="markdown"><p>I checked your PDF: <span>source.pdf</span></p></div>',
    );
  });

  it("keeps citations literal in user messages and file previews", () => {
    expect(renderToStaticMarkup(<RichText text={text} typed />)).toContain(
      "codex-file-citation",
    );
    expect(render(text, true)).toContain("codex-file-citation");
  });
});

describe("RichText html", () => {
  const readme = [
    '<h1 align="center">Relay</h1>',
    "",
    '<p align="center"><strong>One workspace</strong><br>for agents</p>',
    "",
    "<details><summary>More</summary>",
    "",
    "Hidden **markdown**.",
    "",
    "</details>",
  ].join("\n");

  it("drops HTML from answers", () => {
    expect(render(readme)).not.toContain("<h1");
  });

  it("renders a README's HTML around its Markdown", () => {
    const out = render(readme, true);
    expect(out).toContain('<h1 align="center">Relay</h1>');
    expect(out).toContain(
      '<p align="center"><strong>One workspace</strong><br/>',
    );
    expect(out).toMatch(
      /<details><summary>More<\/summary>[\s\S]*<strong>markdown<\/strong>[\s\S]*<\/details>/,
    );
  });

  it("strips what could restyle or script the app", () => {
    const out = render(
      [
        "<style>body{display:none}</style>",
        "<script>alert(1)</script>",
        '<img src="x.png" onerror="alert(1)">',
        '<iframe src="https://example.com"></iframe>',
        '<a href="javascript:alert(1)">link</a>',
        '<div style="position:fixed;inset:0">cover</div>',
      ].join("\n\n"),
      true,
    );
    expect(out).not.toMatch(
      /<style|<script|onerror|<iframe|javascript:|position:fixed/i,
    );
    expect(out).toContain("cover");
  });
});

describe("RichText math", () => {
  it("sets formulas apart from prose, in every notation agents use", () => {
    const out = render(
      [
        "Inline \\(a+b\\), $x_1$ and $$y$$.",
        "",
        "\\[",
        "E = mc^2",
        "\\]",
        "",
        "$$ \\int_0^1 f $$",
      ].join("\n"),
    );
    expect(out.match(/<code>(?:a\+b|x_1|y)<\/code>/g)).toHaveLength(3);
    expect(out).toContain('<pre class="math-block-source">E = mc^2</pre>');
    expect(out).toContain('<pre class="math-block-source">\\int_0^1 f</pre>');
  });

  it("does not take prices or shell variables for formulas", () => {
    const out = render("It costs $5 and $10; set $HOME/$USER.");
    expect(out).toContain("It costs $5 and $10; set $HOME/$USER.");
    expect(out).not.toContain("<code");
  });

  it("leaves code alone", () => {
    const out = render("`$x$`\n\n```\n\\[ a \\]\n$$\n```");
    expect(out).not.toContain("math-");
  });

  it("shows an unfinished formula as source", () => {
    expect(render("$$\n\\frac{a}{")).toContain("math-block-source");
  });

  it("keeps math working in a file's sanitized HTML", () => {
    const out = render(
      '<p align="center">hi</p>\n\n$$\nx^2\n$$\n\nand $y$',
      true,
    );
    expect(out).toContain('<pre class="math-block-source">x^2</pre>');
    expect(out).toContain("<code>y</code>");
  });
});

describe("RichText typed", () => {
  const typed = (text: string) =>
    renderToStaticMarkup(<RichText text={text} typed />);

  it("shows a person's lines, indentation and symbols as typed", () => {
    const out = typed(
      [
        "Fix the test",
        "# not a heading",
        "- not a list",
        "    at Object.<anonymous> (src/cache.ts:12:3)",
        "call f(*args, **kwargs) in ~/src and ~/dist, pay $x$ <b>",
      ].join("\n"),
    );
    expect(out).not.toMatch(/<h1|<ul|<li|<em|<strong|<del|<b>|katex/);
    expect(out).toContain("Fix the test\n# not a heading\n- not a list\n");
    expect(out).toContain(" ".repeat(4) + "at Object.");
    expect(out).toContain("~/src and ~/dist, pay $x$ &lt;b&gt;");
  });

  it("keeps fences, quotes, code spans and links", () => {
    const out = typed(
      [
        "> quoted from the answer",
        "",
        "see `cache.ts` at https://example.com",
        "```ts",
        "  const x = 1;",
        "```",
      ].join("\n"),
    );
    expect(out).toContain("<blockquote");
    expect(out).toContain("<code>cache.ts</code>");
    expect(out).toContain('href="https://example.com"');
    expect(out).toContain("  const x = 1;");
  });
});

describe("RichText lists", () => {
  it("renders tight, loose and nested lists without key warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    render("- one\n- two\n  - nested\n\n1. first\n\n2. second\n");
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("RichText quote copy", () => {
  // A quote's button comes after those of the quotes inside it: -1 is the outermost.
  async function copiedQuote(text: string, { index = -1, html = false } = {}) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(<RichText text={text} html={html} />));
      writeClipboard.mockClear();
      const buttons = [
        ...host.querySelectorAll<HTMLButtonElement>(".markdown-quote-copy"),
      ];
      await act(async () => buttons.at(index)!.click());
    } finally {
      act(() => root.unmount());
      host.remove();
    }
    const [plain, rich] = writeClipboard.mock.calls[0]!;
    return { plain, rich };
  }

  it("copies a quote as its Markdown, without the markers, and as clean HTML", async () => {
    const { plain, rich } = await copiedQuote(
      [
        "Here is the message:",
        "",
        "> Thanks for testing.",
        "> **Option 1:** run `setup.ps1` as admin.",
        "lazily continued",
        ">",
        "> 1. Open regedit",
        "> 2. Paste `HKEY_LOCAL_MACHINE`",
        ">",
        "> > quoted inside",
        "",
        "After the quote.",
      ].join("\n"),
    );
    expect(plain).toBe(
      [
        "Thanks for testing.",
        "**Option 1:** run `setup.ps1` as admin.",
        "lazily continued",
        "",
        "1. Open regedit",
        "2. Paste `HKEY_LOCAL_MACHINE`",
        "",
        "> quoted inside",
      ].join("\n"),
    );
    expect(rich).toContain(
      "<strong>Option 1:</strong> run <code>setup.ps1</code>",
    );
    expect(rich).not.toMatch(/Here is the message|After the quote/);
  });

  it.each([
    [
      "indented code first",
      ">     code\n>     more\n>\n> text",
      "    code\n    more\n\ntext",
    ],
    // The marker takes one column of a tab; the two it leaves stay as spaces.
    ["a tab after the marker", ">\tintro\n>\n>\tsecond", "  intro\n\n  second"],
    ["code indented by tabs", ">\t\tfoo", "      foo"],
    ["code indented by a tab and spaces", ">\t  code", "    code"],
    ["a space and a tab after the marker", "> \tfoo", "  foo"],
    [
      "a tab-indented fence",
      "> ```go\n> func f() {\n> \treturn\n> }\n> ```",
      "```go\nfunc f() {\n\treturn\n}\n```",
    ],
    ["a lazy line of =", "> Result\n===", "Result\n\\==="],
    ["a lazy --", "> Result\n--", "Result\n\\--"],
    ["an indent before the marker", " > **bold**\n > more", "**bold**\nmore"],
    [
      "a quote in a list item",
      "- item\n\n  > inner **bold**\n  > more",
      "inner **bold**\nmore",
    ],
  ])("keeps the Markdown's meaning with %s", async (_, text, expected) => {
    expect((await copiedQuote(text)).plain).toBe(expected);
  });

  it.each([
    ["a quote inside another", "> outer\n>\n> > inner **bold**\n> > more", 0],
    ["a quote opening a list item", "- > inner **bold**\n  > more", 0],
  ])(
    "copies %s as its text, not half-stripped markers",
    async (_, text, index) => {
      const { plain } = await copiedQuote(text, { index });
      expect(plain).toMatch(/^inner bold\s*more$/);
    },
  );

  it.each([
    ["math", "> the bound is $O(n)$ and \\(k > 0\\)", "$$"],
    [
      "a file citation",
      '> see :codex-file-citation{path="/Users/me/app/a.ts" line_range_start=3}',
      "/Users/me",
    ],
    [
      "a reference link",
      "> see [the docs][1]\n\n[1]: https://example.com",
      "[",
    ],
    ["a footnote", "> see this[^n]\n\n[^n]: A note.", "["],
  ])(
    "copies a quote with %s as its text, not Markdown other apps can't read",
    async (_, text, absent) => {
      const { plain } = await copiedQuote(text);
      expect(plain).toMatch(/^see|^the bound is/);
      expect(plain).not.toContain(absent);
    },
  );

  it("copies a reference defined inside the quote as Markdown", async () => {
    const text = "> see [the docs][1]\n>\n> [1]: https://example.com";
    expect((await copiedQuote(text)).plain).toBe(
      "see [the docs][1]\n\n[1]: https://example.com",
    );
  });

  it("copies no HTML for a quote of a picture that can't leave this computer", async () => {
    const { plain, rich } = await copiedQuote("> ![shot](/tmp/shot.png)");
    expect(plain).toBe("![shot](/tmp/shot.png)");
    expect(rich).toBeFalsy();
  });

  it("copies a quote written as HTML as its text", async () => {
    const { plain } = await copiedQuote(
      "<blockquote>\n\nquoted **bold**\n\n</blockquote>",
      { html: true },
    );
    expect(plain).toBe("quoted bold");
  });
});
