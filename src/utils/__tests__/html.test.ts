import { abstractify } from "../html";

describe("abstractify", () => {
  describe("placeholders", () => {
    it("returns an attachment placeholder for missing input", () => {
      expect(abstractify()).toBe("📎 Attachment");
      expect(abstractify(undefined)).toBe("📎 Attachment");
    });

    it("returns an attachment placeholder for an empty string", () => {
      expect(abstractify("")).toBe("📎 Attachment");
    });

    it("returns an image placeholder when the content is only markup", () => {
      expect(abstractify("<img src='x.png' />")).toBe("🖼 Image");
    });

    it("returns an image placeholder for whitespace-only content", () => {
      expect(abstractify("   \n\t  ")).toBe("🖼 Image");
    });

    it("returns an image placeholder when content decodes to only whitespace", () => {
      expect(abstractify("&nbsp;&nbsp;")).toBe("🖼 Image");
    });
  });

  describe("tag stripping", () => {
    it("strips tags and keeps the text", () => {
      expect(abstractify("<p>Hello <strong>world</strong></p>")).toBe("Hello world");
    });

    it("strips script tags but keeps their text content (rendered as plain text)", () => {
      expect(abstractify("<script>alert(1)</script>")).toBe("alert(1)");
    });

    it("handles malformed/unclosed tags", () => {
      expect(abstractify("<p>hello")).toBe("hello");
    });

    it("turns <br> variants into spaces", () => {
      expect(abstractify("a<br>b<br/>c<br />d")).toBe("a b c d");
    });
  });

  describe("entity decoding", () => {
    it("decodes known named entities", () => {
      expect(abstractify("Tom &amp; Jerry &lt;3 &quot;hi&quot;")).toBe('Tom & Jerry <3 "hi"');
    });

    it("decodes numeric and hex entities in the map", () => {
      expect(abstractify("it&#39;s a &#x2F; slash")).toBe("it's a / slash");
    });

    it("leaves unknown entities untouched", () => {
      expect(abstractify("a &unknownentity; b")).toBe("a &unknownentity; b");
    });

    it("leaves entity-like text without a semicolon untouched", () => {
      expect(abstractify("Fish &amp Chips")).toBe("Fish &amp Chips");
    });
  });

  describe("truncation boundary", () => {
    it("does not truncate text of exactly 100 characters", () => {
      const text = "a".repeat(100);
      expect(abstractify(text)).toBe(text);
    });

    it("truncates text longer than 100 characters to 100 chars + ellipsis", () => {
      const result = abstractify("a".repeat(101));
      expect(result).toHaveLength(103);
      expect(result.endsWith("...")).toBe(true);
    });
  });

  describe("long and malformed input", () => {
    it.each(["<", "&lt;", "&", "</a", "<br ", "<a'", '<a"', "<a ''", '<"<" '])(
      "handles a very long run of %p quickly",
      (chunk) => {
        const startedAt = Date.now();
        abstractify(chunk.repeat(100_000));
        expect(Date.now() - startedAt).toBeLessThan(500);
      },
    );

    it("still finds the text after a long opening tag", () => {
      expect(abstractify(`<p style="${"a".repeat(2000)}">Hello</p>`)).toBe("Hello");
    });

    it("does not show markup when the cut falls inside a tag", () => {
      const image = `<img src="data:image/png;base64,${"a".repeat(10_000)}">`;
      expect(abstractify(image)).toBe("🖼 Image");
      expect(abstractify(`<p>Look</p>${image}`)).toBe("Look");
    });

    it("keeps a long text that contains a bare <", () => {
      expect(abstractify(`a < b ${"word ".repeat(1200)}`)).toMatch(/^a < b word word/);
    });

    it.each(['<a title="1<2">link</a>', '<a title="1&lt;2">link</a>', "<a title='1>2'>link</a>"])(
      "removes the whole tag of %p",
      (html) => {
        expect(abstractify(html)).toBe("link");
      },
    );

    it("does not show markup when the cut falls inside a quoted attribute that contains <", () => {
      expect(abstractify(`<p>Look</p><a title="1 < 2 ${"a".repeat(6000)}">link</a>`)).toBe("Look");
    });

    it("decodes an entity that follows a bare ampersand", () => {
      expect(abstractify("a & b &lt; c")).toBe("a & b < c");
    });
  });

  it("preserves unicode and emoji content", () => {
    expect(abstractify("<p>café 🚀 日本語</p>")).toBe("café 🚀 日本語");
  });
});
