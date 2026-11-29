/**
 * Self-contained browser scripts executed in WebDriver BiDi's isolated sandbox realm
 * (`target: { context, sandbox: "__cobrowser_agent" }`) via `script.callFunction`.
 * Because each string is evaluated as a function declaration, it must remain
 * strictly self-contained with zero imports or external closures.
 */

export type SerializedMatcher =
  | { kind: "string"; value: string }
  | { kind: "regex"; source: string; flags: string };

export type SerializedLocatorCall = {
  method: string;
  args: unknown[];
};

export type SerializedTarget =
  | { kind: "ref"; ref: string }
  | { kind: "css"; selector: string }
  | { kind: "locator"; calls: SerializedLocatorCall[] };

export type AriaSnapshotNode = {
  role: string;
  name?: string;
  text?: string;
  ref?: string;
  cursor?: string;
  url?: string;
  checked?: boolean | "mixed";
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  pressed?: boolean | "mixed";
  level?: number;
  children?: AriaSnapshotNode[];
  /** Internal marker used when stitching child BiDi iframe contexts */
  __frameUrl?: string;
  __frameName?: string;
};

export type ResolvedElementInfo = {
  found: boolean;
  count: number;
  multiple?: boolean;
  tag?: string;
  id?: string;
  className?: string;
  text?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  visible?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  coveredBy?: string;
  error?: string;
};

/**
 * Walks DOM + open Shadow Roots, assigns `e1..eN` (with optional frame prefix e.g. `f1`),
 * caches WeakRefs in `globalThis.__cobrowserRefs`, and returns `AriaSnapshotNode[]`.
 */
export const ARIA_SNAPSHOT_FN = `(prefix = "") => {
  const INTERACTIVE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
  const IMPLICIT_ROLES = {
    A: (el) => (el.hasAttribute("href") ? "link" : null),
    ARTICLE: () => "article",
    ASIDE: () => "complementary",
    BUTTON: () => "button",
    DATALIST: () => "listbox",
    DETAILS: () => "group",
    DIALOG: () => "dialog",
    FIELDSET: () => "group",
    FOOTER: () => "contentinfo",
    FORM: (el) => (getAccName(el, true) ? "form" : null),
    H1: () => "heading",
    H2: () => "heading",
    H3: () => "heading",
    H4: () => "heading",
    H5: () => "heading",
    H6: () => "heading",
    HEADER: () => "banner",
    HR: () => "separator",
    IMG: (el) => (el.getAttribute("alt") === "" ? "presentation" : "img"),
    INPUT: (el) => {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "hidden") return null;
      if (t === "button" || t === "submit" || t === "reset" || t === "image") return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "search") return "searchbox";
      return "textbox";
    },
    LI: () => "listitem",
    MAIN: () => "main",
    MENU: () => "list",
    NAV: () => "navigation",
    OL: () => "list",
    OPTION: () => "option",
    P: () => "paragraph",
    PROGRESS: () => "progressbar",
    SECTION: (el) => (getAccName(el, true) ? "region" : null),
    SELECT: (el) => (el.hasAttribute("multiple") || Number(el.getAttribute("size") || 0) > 1 ? "listbox" : "combobox"),
    STRONG: () => "strong",
    EM: () => "emphasis",
    TABLE: () => "table",
    TBODY: () => "rowgroup",
    TD: () => "cell",
    TEXTAREA: () => "textbox",
    TH: () => "columnheader",
    THEAD: () => "rowgroup",
    TR: () => "row",
    UL: () => "list",
  };

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return true;
  }

  function textFromIdList(root, attr) {
    const ids = (attr || "").trim().split(/\\s+/).filter(Boolean);
    const parts = [];
    for (const id of ids) {
      const target = root.getElementById ? root.getElementById(id) : document.getElementById(id);
      if (target) parts.push((target.textContent || "").trim());
    }
    return parts.filter(Boolean).join(" ");
  }

  function getAccName(el, attrOnly = false) {
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const root = el.getRootNode();
      const text = textFromIdList(root, labelledBy);
      if (text) return text;
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") {
      if (el.id) {
        const root = el.getRootNode();
        const label = (root.querySelector ? root : document).querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (label) {
          const t = (label.textContent || "").trim();
          if (t) return t;
        }
      }
      const parentLabel = el.closest("label");
      if (parentLabel) {
        const clone = parentLabel.cloneNode(true);
        for (const ctrl of clone.querySelectorAll("input,select,textarea,button")) ctrl.remove();
        const t = (clone.textContent || "").trim();
        if (t) return t;
      }
      if (el.tagName === "INPUT") {
        const t = (el.getAttribute("type") || "").toLowerCase();
        if (t === "submit" || t === "button" || t === "reset") {
          return (el.getAttribute("value") || (t === "submit" ? "Submit" : t === "reset" ? "Reset" : "")).trim();
        }
      }
      const ph = el.getAttribute("placeholder");
      if (ph && ph.trim()) return ph.trim();
    }
    if (el.tagName === "IMG") {
      const alt = el.getAttribute("alt");
      if (alt && alt.trim()) return alt.trim();
    }
    const title = el.getAttribute("title");
    if (title && title.trim()) return title.trim();
    if (attrOnly) return "";
    if (INTERACTIVE_TAGS.has(el.tagName) || el.hasAttribute("role")) {
      return (el.textContent || "").replace(/\\s+/g, " ").trim();
    }
    return "";
  }

  function getRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) {
      const first = explicit.trim().split(/\\s+/)[0];
      if (first) return first;
    }
    const fn = IMPLICIT_ROLES[el.tagName];
    return fn ? fn(el) : null;
  }

  const refMap = new Map();
  let counter = 0;
  function assignRef(el) {
    const ref = prefix + "e" + (++counter);
    refMap.set(ref, new WeakRef(el));
    return ref;
  }

  if (!globalThis.__cobrowserRefs) {
    globalThis.__cobrowserRefs = new Map();
  }
  globalThis.__cobrowserRefs.set(prefix, refMap);

  function walkChildren(parent) {
    const out = [];
    const childNodes = parent.shadowRoot ? parent.shadowRoot.childNodes : parent.childNodes;
    for (const child of childNodes) {
      if (child.nodeType === 3) {
        const text = (child.textContent || "").replace(/\\s+/g, " ").trim();
        if (text) out.push({ role: "text", text });
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child;
      if (el.id === "__cobrowser_cursor" || el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT") {
        continue;
      }
      if (!isVisible(el)) continue;

      if (el.tagName === "IFRAME") {
        out.push({
          role: "iframe",
          ref: assignRef(el),
          __frameUrl: el.getAttribute("src") || "",
          __frameName: el.getAttribute("name") || el.getAttribute("title") || "",
        });
        continue;
      }

      const role = getRole(el);
      const children = walkChildren(el);
      if (el.shadowRoot && el.childNodes.length > 0) {
        for (const lightChild of el.childNodes) {
          if (lightChild.nodeType === 1 && isVisible(lightChild)) {
            const lcRole = getRole(lightChild);
            const lcChildren = walkChildren(lightChild);
            if (lcRole) {
              children.push({ role: lcRole, ref: assignRef(lightChild), ...(lcChildren.length ? { children: lcChildren } : {}) });
            } else {
              children.push(...lcChildren);
            }
          }
        }
      }

      if (!role) {
        out.push(...children);
        continue;
      }

      const node = { role };
      const name = getAccName(el);
      if (name) node.name = name;
      node.ref = assignRef(el);

      if (role === "link" && el.getAttribute("href")) {
        node.url = el.getAttribute("href");
      }
      if (role === "heading") {
        const ariaLevel = Number(el.getAttribute("aria-level"));
        const tagLevel = /^H([1-6])$/.test(el.tagName) ? Number(el.tagName[1]) : NaN;
        const level = Number.isFinite(ariaLevel) && ariaLevel > 0 ? ariaLevel : tagLevel;
        if (Number.isFinite(level)) node.level = level;
      }
      if (role === "checkbox" || role === "radio" || role === "switch") {
        const ariaChecked = el.getAttribute("aria-checked");
        if (ariaChecked === "mixed") node.checked = "mixed";
        else if (ariaChecked === "true" || ariaChecked === "false") node.checked = ariaChecked === "true";
        else if ("checked" in el) node.checked = Boolean(el.checked);
      }
      if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") {
        node.disabled = true;
      }
      const expanded = el.getAttribute("aria-expanded");
      if (expanded === "true" || expanded === "false") node.expanded = expanded === "true";
      const selected = el.getAttribute("aria-selected");
      if (selected === "true" || selected === "false") node.selected = selected === "true";
      const pressed = el.getAttribute("aria-pressed");
      if (pressed === "mixed") node.pressed = "mixed";
      else if (pressed === "true" || pressed === "false") node.pressed = pressed === "true";

      if (getComputedStyle(el).cursor === "pointer") {
        node.cursor = "pointer";
      }

      if ((role === "textbox" || role === "searchbox" || role === "combobox") && "value" in el && el.value) {
        node.text = String(el.value);
      } else if (children.length > 0 && !name) {
        node.children = children;
      } else if (children.length > 0 && !(INTERACTIVE_TAGS.has(el.tagName) && children.every((c) => c.role === "text"))) {
        node.children = children;
      }

      out.push(node);
    }
    return out;
  }

  return document.body ? walkChildren(document.body) : [];
}`;

/**
 * Resolves a serialized target inside the current context/frame, checks actionability,
 * and returns coordinates + element metadata + hit-testing diagnostics.
 */
export const RESOLVE_TARGET_FN = `(target, options = {}) => {
  const requireSingle = options.requireSingle !== false;
  const checkActionable = Boolean(options.checkActionable);
  const scrollIntoView = Boolean(options.scrollIntoView);

  function matchMatcher(text, matcher, exact = false) {
    const value = (text || "").replace(/\\s+/g, " ").trim();
    if (matcher && typeof matcher === "object" && matcher.kind === "regex") {
      return new RegExp(matcher.source, matcher.flags).test(value);
    }
    const needle = String(matcher ?? "");
    if (exact) return value === needle;
    return value.toLowerCase().includes(needle.toLowerCase());
  }

  function allElements(root) {
    const result = [];
    const walk = (node) => {
      const children = node.shadowRoot ? [...node.shadowRoot.children, ...node.children] : [...node.children];
      for (const el of children) {
        if (el.id === "__cobrowser_cursor") continue;
        result.push(el);
        walk(el);
      }
    };
    if (root) walk(root);
    return result;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function getRole(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.trim().split(/\\s+/)[0];
    const tag = el.tagName;
    if (tag === "A" && el.hasAttribute("href")) return "link";
    if (tag === "BUTTON") return "button";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "SELECT") return el.hasAttribute("multiple") ? "listbox" : "combobox";
    if (tag === "IMG") return "img";
    if (/^H[1-6]$/.test(tag)) return "heading";
    if (tag === "LI") return "listitem";
    if (tag === "TR") return "row";
    if (tag === "TD") return "cell";
    if (tag === "TH") return "columnheader";
    if (tag === "INPUT") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "button" || t === "submit" || t === "reset" || t === "image") return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "search") return "searchbox";
      if (t !== "hidden") return "textbox";
    }
    return null;
  }

  function getAccName(el) {
    const aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy.trim().split(/\\s+/).map((id) => document.getElementById(id)?.textContent?.trim() || "");
      const joined = parts.filter(Boolean).join(" ");
      if (joined) return joined;
    }
    if (el.id) {
      const label = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (label) return (label.textContent || "").trim();
    }
    const parentLabel = el.closest("label");
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      for (const ctrl of clone.querySelectorAll("input,select,textarea,button")) ctrl.remove();
      const t = (clone.textContent || "").trim();
      if (t) return t;
    }
    if (el.tagName === "INPUT" && ["submit", "button", "reset"].includes((el.getAttribute("type") || "").toLowerCase())) {
      return (el.getAttribute("value") || "").trim();
    }
    return (el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder") || el.textContent || "").replace(/\\s+/g, " ").trim();
  }

  function queryCss(roots, selector) {
    const out = [];
    for (const root of roots) {
      const scope = root.shadowRoot ? root.shadowRoot : root;
      for (const el of scope.querySelectorAll(selector)) {
        if (!out.includes(el)) out.push(el);
      }
      for (const sub of allElements(root)) {
        if (sub.shadowRoot) {
          for (const el of sub.shadowRoot.querySelectorAll(selector)) {
            if (!out.includes(el)) out.push(el);
          }
        }
      }
    }
    return out;
  }

  let matched = [];

  if (target.kind === "ref") {
    const prefixMatch = /^(f\\d+)?(e\\d+)$/.exec(target.ref);
    const prefix = prefixMatch?.[1] || "";
    const refMap = globalThis.__cobrowserRefs?.get(prefix);
    const el = refMap?.get(target.ref)?.deref();
    if (el && el.isConnected) matched = [el];
  } else if (target.kind === "css") {
    matched = queryCss([document], target.selector);
  } else if (target.kind === "locator") {
    let current = [document.documentElement];
    for (const call of target.calls) {
      const pool = current.flatMap((root) => allElements(root));
      switch (call.method) {
        case "locator": {
          const [sel, opts] = call.args;
          let list = queryCss(current, String(sel));
          if (opts && opts.hasText !== undefined) {
            list = list.filter((el) => matchMatcher(el.textContent, opts.hasText, false));
          }
          if (opts && opts.hasNotText !== undefined) {
            list = list.filter((el) => !matchMatcher(el.textContent, opts.hasNotText, false));
          }
          current = list;
          break;
        }
        case "getByRole": {
          const [role, opts] = call.args;
          const exact = Boolean(opts?.exact);
          const includeHidden = Boolean(opts?.includeHidden);
          current = pool.filter((el) => {
            if (getRole(el) !== role) return false;
            if (!includeHidden && !isVisible(el)) return false;
            if (opts?.name !== undefined && !matchMatcher(getAccName(el), opts.name, exact)) return false;
            if (opts?.disabled !== undefined && Boolean(el.disabled || el.getAttribute("aria-disabled") === "true") !== Boolean(opts.disabled)) return false;
            if (opts?.checked !== undefined && Boolean(el.checked || el.getAttribute("aria-checked") === "true") !== Boolean(opts.checked)) return false;
            if (opts?.expanded !== undefined && (el.getAttribute("aria-expanded") === "true") !== Boolean(opts.expanded)) return false;
            if (opts?.selected !== undefined && (el.getAttribute("aria-selected") === "true") !== Boolean(opts.selected)) return false;
            if (opts?.pressed !== undefined && (el.getAttribute("aria-pressed") === "true") !== Boolean(opts.pressed)) return false;
            if (opts?.level !== undefined && Number(/^H([1-6])$/.exec(el.tagName)?.[1] || el.getAttribute("aria-level")) !== Number(opts.level)) return false;
            return true;
          });
          break;
        }
        case "getByText": {
          const [text, opts] = call.args;
          const exact = Boolean(opts?.exact);
          current = pool.filter((el) => isVisible(el) && matchMatcher(el.textContent, text, exact) && ![...el.children].some((c) => isVisible(c) && matchMatcher(c.textContent, text, exact)));
          break;
        }
        case "getByLabel": {
          const [text, opts] = call.args;
          const exact = Boolean(opts?.exact);
          current = pool.filter((el) => ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName) && matchMatcher(getAccName(el), text, exact));
          break;
        }
        case "getByPlaceholder": {
          const [text, opts] = call.args;
          const exact = Boolean(opts?.exact);
          current = pool.filter((el) => el.hasAttribute("placeholder") && matchMatcher(el.getAttribute("placeholder"), text, exact));
          break;
        }
        case "getByAltText": {
          const [text, opts] = call.args;
          const exact = Boolean(opts?.exact);
          current = pool.filter((el) => el.hasAttribute("alt") && matchMatcher(el.getAttribute("alt"), text, exact));
          break;
        }
        case "getByTitle": {
          const [text, opts] = call.args;
          const exact = Boolean(opts?.exact);
          current = pool.filter((el) => el.hasAttribute("title") && matchMatcher(el.getAttribute("title"), text, exact));
          break;
        }
        case "getByTestId": {
          const [id] = call.args;
          current = pool.filter((el) => matchMatcher(el.getAttribute("data-testid"), id, true));
          break;
        }
        case "filter": {
          const [opts] = call.args;
          current = current.filter((el) => {
            if (opts?.hasText !== undefined && !matchMatcher(el.textContent, opts.hasText, false)) return false;
            if (opts?.hasNotText !== undefined && matchMatcher(el.textContent, opts.hasNotText, false)) return false;
            if (opts?.visible !== undefined && isVisible(el) !== Boolean(opts.visible)) return false;
            return true;
          });
          break;
        }
        case "first":
          current = current.slice(0, 1);
          break;
        case "last":
          current = current.slice(-1);
          break;
        case "nth": {
          const idx = Number(call.args[0]);
          const targetIdx = idx < 0 ? current.length + idx : idx;
          current = targetIdx >= 0 && targetIdx < current.length ? [current[targetIdx]] : [];
          break;
        }
        default:
          return { found: false, count: 0, error: "Unsupported locator method: " + call.method };
      }
    }
    matched = current;
  }

  if (matched.length === 0) {
    return { found: false, count: 0 };
  }
  if (requireSingle && matched.length > 1) {
    return { found: true, count: matched.length, multiple: true };
  }

  let el = matched[0];
  let hitEl = el;
  // Label retargeting for hidden checkbox/radio/file inputs
  if (el.tagName === "INPUT" && ["checkbox", "radio", "file"].includes((el.getAttribute("type") || "").toLowerCase()) && !isVisible(el)) {
    const label = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : el.closest("label");
    if (label && isVisible(label)) hitEl = label;
  }

  if (scrollIntoView) {
    hitEl.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }

  const rect = hitEl.getBoundingClientRect();
  const visible = isVisible(hitEl);
  const disabled = Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;

  let coveredBy;
  if (checkActionable && visible && rect.width > 0 && rect.height > 0) {
    let top = document.elementFromPoint(x, y);
    while (top && top.shadowRoot) {
      const inner = top.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === top) break;
      top = inner;
    }
    if (top && top !== hitEl && !hitEl.contains(top) && !top.contains(hitEl)) {
      const id = top.id ? "#" + top.id : "";
      const cls = typeof top.className === "string" && top.className.trim()
        ? "." + top.className.trim().split(/\\s+/).slice(0, 2).join(".")
        : "";
      coveredBy = top.tagName.toLowerCase() + id + cls;
    }
  }

  globalThis.__cobrowser_lastEl = el;

  return {
    found: true,
    count: matched.length,
    tag: el.tagName.toLowerCase(),
    id: el.id || undefined,
    className: typeof el.className === "string" ? el.className : undefined,
    text: (el.innerText ?? el.textContent ?? "").trim(),
    value: "value" in el ? String(el.value ?? "") : undefined,
    checked: "checked" in el ? Boolean(el.checked) : el.getAttribute("aria-checked") === "true",
    disabled,
    visible,
    x,
    y,
    width: rect.width,
    height: rect.height,
    coveredBy,
  };
}`;

/**
 * Sets an input, textarea, or contenteditable value safely for React/Vue/Angular apps.
 */
export const FILL_ELEMENT_FN = `(text) => {
  const el = globalThis.__cobrowser_lastEl;
  if (!el) throw new Error("No target element resolved");
  el.focus();
  if (el.isContentEditable) {
    el.textContent = text;
    el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, text);
  } else {
    el.value = text;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;

export const SELECT_OPTION_FN = `(values) => {
  const el = globalThis.__cobrowser_lastEl;
  if (!el || el.tagName !== "SELECT") {
    throw new Error("Target is not a <select> element");
  }
  const wanted = new Set(values);
  let matched = 0;
  for (const option of el.options) {
    const hit = wanted.has(option.value) || wanted.has(option.textContent.trim());
    if (hit) matched++;
    option.selected = el.multiple ? hit : hit && matched === 1;
  }
  if (matched === 0) {
    throw new Error("No option matching " + JSON.stringify(values));
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
}`;

export const SCROLL_FN = `(opts) => {
  const container = opts.inContainer ? globalThis.__cobrowser_lastEl : null;
  if (opts.kind === "target" && globalThis.__cobrowser_lastEl) {
    globalThis.__cobrowser_lastEl.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    return true;
  }
  const target = container || document.scrollingElement || document.documentElement;
  if (opts.kind === "top") {
    target.scrollTo({ top: 0, behavior: "instant" });
  } else if (opts.kind === "bottom") {
    target.scrollTo({ top: target.scrollHeight, behavior: "instant" });
  } else if (opts.kind === "down") {
    target.scrollBy({ top: opts.px ?? Math.round((container ? container.clientHeight : window.innerHeight) * 0.8), behavior: "instant" });
  } else if (opts.kind === "up") {
    target.scrollBy({ top: -(opts.px ?? Math.round((container ? container.clientHeight : window.innerHeight) * 0.8)), behavior: "instant" });
  }
  return true;
}`;

export const CURSOR_MOVE_FN = `(x, y) => {
  const id = "__cobrowser_cursor";
  let host = document.getElementById(id);
  if (!host) {
    host = document.createElement("cobrowser-cursor");
    host.id = id;
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;transition:transform 300ms ease-out;";
    host.style.transform = "translate(" + x + "px, " + y + "px)";
    host.attachShadow({ mode: "closed" }).innerHTML =
      '<style>.arrow{position:absolute;left:-3px;top:-3px;filter:drop-shadow(0 2px 3px rgba(0,0,0,.45)) drop-shadow(0 0 6px rgba(37,99,235,.9));}.label{position:absolute;left:22px;top:26px;padding:3px 9px;border-radius:999px;background:#2563eb;color:#fff;font:600 12px/16px system-ui,-apple-system,sans-serif;white-space:nowrap;border:1.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,.35);}</style>' +
      '<svg class="arrow" width="30" height="36" viewBox="0 0 20 24"><path d="M1 1 L1 19 L6 14.5 L9.5 22 L12.5 20.7 L9 13.3 L15.5 13 Z" fill="#2563eb" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>' +
      '<div class="label">CoBrowser</div>';
    document.documentElement.appendChild(host);
  }
  host.style.transform = "translate(" + x + "px, " + y + "px)";
}`;

export const CURSOR_HIDE_FN = `(hidden) => {
  const host = document.getElementById("__cobrowser_cursor");
  if (host) host.style.visibility = hidden ? "hidden" : "visible";
}`;

export const DOWNLOAD_IN_PAGE_FN = `async (url, maxBytes, useLastEl) => {
  let targetUrl = url;
  if (useLastEl) {
    const el = globalThis.__cobrowser_lastEl;
    if (!el) return { ok: false, reason: "fetch", message: "No target element resolved", url: "" };
    targetUrl = el.href || el.src || el.getAttribute("href") || el.getAttribute("src") || "";
    if (!targetUrl) return { ok: false, reason: "fetch", message: "Target element has no href or src", url: "" };
  }
  try {
    const response = await fetch(targetUrl, { credentials: "include" });
    if (!response.ok) {
      return { ok: false, reason: "status", status: response.status, text: response.statusText, url: response.url || targetUrl };
    }
    const buf = await response.arrayBuffer();
    if (buf.byteLength > maxBytes) {
      return { ok: false, reason: "size", size: buf.byteLength, url: response.url || targetUrl };
    }
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return {
      ok: true,
      base64: btoa(binary),
      size: buf.byteLength,
      type: response.headers.get("content-type") || "application/octet-stream",
      disposition: response.headers.get("content-disposition"),
      url: response.url || targetUrl,
    };
  } catch (err) {
    return { ok: false, reason: "fetch", message: err instanceof Error ? err.message : String(err), url: targetUrl };
  }
}`;
