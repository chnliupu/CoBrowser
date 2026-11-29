/**
 * Maps Playwright/CoBrowser key names (including `+` chords and `ControlOrMeta`)
 * to W3C WebDriver Unicode key values for `input.performActions`.
 */

const SPECIAL_KEYS: Record<string, string> = {
  Cancel: "\uE001",
  Help: "\uE002",
  Backspace: "\uE003",
  Tab: "\uE004",
  Clear: "\uE005",
  Return: "\uE006",
  Enter: "\uE007",
  Shift: "\uE008",
  ShiftLeft: "\uE008",
  Control: "\uE009",
  ControlLeft: "\uE009",
  Ctrl: "\uE009",
  Alt: "\uE00A",
  AltLeft: "\uE00A",
  Pause: "\uE00B",
  Escape: "\uE00C",
  Esc: "\uE00C",
  Space: " ",
  " ": " ",
  PageUp: "\uE00E",
  PageDown: "\uE00F",
  End: "\uE010",
  Home: "\uE011",
  ArrowLeft: "\uE012",
  Left: "\uE012",
  ArrowUp: "\uE013",
  Up: "\uE013",
  ArrowRight: "\uE014",
  Right: "\uE014",
  ArrowDown: "\uE015",
  Down: "\uE015",
  Insert: "\uE016",
  Delete: "\uE017",
  Semicolon: ";",
  Equals: "=",
  F1: "\uE031",
  F2: "\uE032",
  F3: "\uE033",
  F4: "\uE034",
  F5: "\uE035",
  F6: "\uE036",
  F7: "\uE037",
  F8: "\uE038",
  F9: "\uE039",
  F10: "\uE03A",
  F11: "\uE03B",
  F12: "\uE03C",
  Meta: "\uE03D",
  MetaLeft: "\uE03D",
  Command: "\uE03D",
  ShiftRight: "\uE050",
  ControlRight: "\uE051",
  AltRight: "\uE052",
  MetaRight: "\uE053",
};

const MODIFIER_NAMES = new Set([
  "Shift",
  "ShiftLeft",
  "ShiftRight",
  "Control",
  "ControlLeft",
  "ControlRight",
  "Ctrl",
  "Alt",
  "AltLeft",
  "AltRight",
  "Meta",
  "MetaLeft",
  "MetaRight",
  "Command",
  "ControlOrMeta",
]);

export type KeyCombo = {
  modifiers: string[];
  key: string;
};

export function mapKeyName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (name === "ControlOrMeta") {
    return platform === "darwin" ? SPECIAL_KEYS.Meta! : SPECIAL_KEYS.Control!;
  }
  if (SPECIAL_KEYS[name] !== undefined) {
    return SPECIAL_KEYS[name]!;
  }
  // Case-insensitive lookup for common named keys
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(SPECIAL_KEYS)) {
    if (k.toLowerCase() === lower) {
      return v;
    }
  }
  if (name.startsWith("Key") && name.length === 4) {
    return name[3]!.toLowerCase();
  }
  if (name.startsWith("Digit") && name.length === 6) {
    return name[5]!;
  }
  if (name.length === 1) {
    return name;
  }
  throw new Error(`Unknown key name: ${name}`);
}

export function resolveKeyCombo(
  combo: string,
  platform: NodeJS.Platform = process.platform,
): KeyCombo {
  const parts = combo.split("+").filter(Boolean);
  if (parts.length === 0) {
    throw new Error("Empty key combo");
  }
  const keyPart = parts[parts.length - 1]!;
  const modifierParts = parts.slice(0, -1);

  const modifiers = modifierParts.map((mod) => {
    const normalized =
      mod === "ControlOrMeta"
        ? "ControlOrMeta"
        : [...MODIFIER_NAMES].find((m) => m.toLowerCase() === mod.toLowerCase());
    if (!normalized) {
      throw new Error(`Unknown modifier key: ${mod}`);
    }
    return mapKeyName(normalized, platform);
  });

  return {
    modifiers,
    key: mapKeyName(keyPart, platform),
  };
}
