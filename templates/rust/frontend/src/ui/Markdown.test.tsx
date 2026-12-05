import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { InlineMarkdown, Markdown } from "./Markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

it("renders the marks a model's answer uses", () => {
  expect(html("We've spent **$0.00008** so far. The time is *14:10 UTC*, see `usage_summary`.")).toBe(
    '<div class="markdown space-y-2.5"><p>We&#x27;ve spent <strong class="font-semibold">$0.00008</strong> so far. ' +
      'The time is <em>14:10 UTC</em>, see <code class="markdown-code">usage_summary</code>.</p></div>',
  );
});

it("splits paragraphs, lists, headings and code", () => {
  expect(html("## Spend\nFirst line\nsecond line\n\n- one\n- **two**\n\n1. a\n2. b\n```\nlet x = **1**;\n```")).toBe(
    '<div class="markdown space-y-2.5">' +
      '<p class="font-semibold">Spend</p>' +
      "<p>First line<br/>second line</p>" +
      '<ul class="space-y-1 pl-5 list-disc"><li>one</li><li><strong class="font-semibold">two</strong></li></ul>' +
      '<ol class="space-y-1 pl-5 list-decimal"><li>a</li><li>b</li></ol>' +
      '<pre class="code">let x = **1**;</pre>' +
      "</div>",
  );
});

it("never turns the text into HTML, and links only to http(s)", () => {
  expect(html("<img src=x onerror=alert(1)> **<b>**")).toBe(
    '<div class="markdown space-y-2.5"><p>&lt;img src=x onerror=alert(1)&gt; <strong class="font-semibold">&lt;b&gt;</strong></p></div>',
  );
  expect(html("[docs](https://example.com/a) and [x](javascript:alert(1))")).toBe(
    '<div class="markdown space-y-2.5"><p><a href="https://example.com/a" target="_blank" rel="noopener noreferrer">docs</a>' +
      " and [x](javascript:alert(1))</p></div>",
  );
});

it("leaves lone stars and snake_case alone", () => {
  expect(html("2 * 3 * 4 and some_value_here")).toBe('<div class="markdown space-y-2.5"><p>2 * 3 * 4 and some_value_here</p></div>');
});

it("puts a step's summary on one line", () => {
  expect(renderToStaticMarkup(<InlineMarkdown text={"Spent **$0.00008**\n\n- at 14:10\n2. by `agent`"} />)).toBe(
    'Spent <strong class="font-semibold">$0.00008</strong> at 14:10 by <code class="markdown-code">agent</code>',
  );
});
