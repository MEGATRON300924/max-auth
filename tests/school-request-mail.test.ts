import { escapeEmailHtml } from "../src/services/mail.service";

describe("school request email content escaping", () => {
  it("escapes HTML metacharacters from user-provided school information", () => {
    expect(escapeEmailHtml('<School & "Friends">')).toBe("&lt;School &amp; &quot;Friends&quot;&gt;");
  });

  it("escapes apostrophes", () => {
    expect(escapeEmailHtml("St John's")).toBe("St John&#39;s");
  });
});
