import { describe, expect, it } from "vitest";

import { mapKeyName, resolveKeyCombo } from "./key-map";

describe("key-map", () => {
  it("maps standard special keys to W3C WebDriver Unicode values", () => {
    expect(mapKeyName("Enter")).toBe("\uE007");
    expect(mapKeyName("Tab")).toBe("\uE004");
    expect(mapKeyName("Escape")).toBe("\uE00C");
    expect(mapKeyName("Backspace")).toBe("\uE003");
    expect(mapKeyName("ArrowDown")).toBe("\uE015");
    expect(mapKeyName("F5")).toBe("\uE035");
  });

  it("maps ControlOrMeta according to platform", () => {
    expect(mapKeyName("ControlOrMeta", "linux")).toBe("\uE009");
    expect(mapKeyName("ControlOrMeta", "win32")).toBe("\uE009");
    expect(mapKeyName("ControlOrMeta", "darwin")).toBe("\uE03D");
  });

  it("parses modifier chords", () => {
    expect(resolveKeyCombo("Control+a", "linux")).toEqual({
      modifiers: ["\uE009"],
      key: "a",
    });
    expect(resolveKeyCombo("ControlOrMeta+Shift+Enter", "darwin")).toEqual({
      modifiers: ["\uE03D", "\uE008"],
      key: "\uE007",
    });
  });

  it("rejects unknown key names and modifiers", () => {
    expect(() => mapKeyName("NotARealKey")).toThrow(/Unknown key/);
    expect(() => resolveKeyCombo("BogusMod+a")).toThrow(/Unknown modifier/);
  });
});
