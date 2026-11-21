import { describe, expect, it } from "vite-plus/test";

import { contextChipPresentation } from "./composerChipPresentation";

describe("app reference chip", () => {
  it("has its own colour and a link glyph instead of the file fallback", () => {
    expect(contextChipPresentation("app-reference", { kind: "app-reference" })).toEqual({
      accent: "#699630",
      icon: "link-2",
    });
  });
});
