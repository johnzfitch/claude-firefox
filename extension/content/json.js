(() => {
  if (globalThis.__cf?.json) return;
  const cf = (globalThis.__cf ??= {});
  // A page counts as a JSON document when it is plain text or a JSON type and its whole text parses. In Claude's tabs a
  // JSON response arrives as text/plain (background/jsontext.js). An HTML page never counts.
  const JSON_DOCUMENT = /^(text\/plain|application\/json|text\/json|application\/[\w.+-]+\+json)$/i;
  const MAX_PARSE = 5_000_000;
  // Up to this length a document comes back whole; a longer one as an outline.
  const WHOLE = 2_000;
  const SAMPLE = 500;
  const SAMPLE_STRING = 40;
  const LEVELS = 3;
  const KEYS_PER_LEVEL = 30;
  const OUTLINE_LINES = 80;

  const count = (n) => n.toLocaleString("en-US");
  const plural = (n, word) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

  // A number that JavaScript can't hold as written, such as an id above 2^53, is kept as its source text, so that it
  // comes back digit for digit. So is one written another way than JavaScript would (1.50), which costs nothing.
  const exact = typeof JSON.rawJSON === "function" && typeof JSON.isRawJSON === "function";
  const isRaw = (value) => exact && JSON.isRawJSON(value);
  function parse(text) {
    if (!exact) return JSON.parse(text);
    return JSON.parse(text, (key, value, context) => (typeof value === "number" && context?.source != null && JSON.stringify(value) !== context.source ? JSON.rawJSON(context.source) : value));
  }

  const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && !isRaw(value);
  const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : isRaw(value) ? "number" : typeof value);

  const SYNTAX = "Write keys joined by dots, with [] after an array's key for every item or [3] for one, such as products[].variants[].price.";
  // "a.b[].c[3]" as steps: { key }, { all: true } or { index }. Keys are taken literally, so one containing . [ or ]
  // can't be named.
  function parsePath(path) {
    const fail = () => {
      throw new Error(`json_paths: ${JSON.stringify(path)} is not a path. ${SYNTAX}`);
    };
    if (typeof path !== "string" || !path) fail();
    const steps = [];
    for (const token of path.match(/\[[^\]]*\]|\.?[^.[\]]+|[\s\S]/g)) {
      if (token.startsWith("[")) {
        const inner = token.slice(1, -1);
        if (!token.endsWith("]") || !/^\d*$/.test(inner)) fail();
        steps.push(inner === "" ? { all: true } : { index: Number(inner) });
      } else if (token.startsWith(".")) {
        if (token.length === 1 || !steps.length) fail();
        steps.push({ key: token.slice(1) });
      } else {
        // A key with no dot before it can only start the path; "]" or a second key lands here.
        if (steps.length || token === "]") fail();
        steps.push({ key: token });
      }
    }
    return steps;
  }

  // The paths as one tree, so that each part of the document is visited once.
  const branch = () => ({ whole: [], keys: new Map(), all: null, items: new Map() });
  function planOf(paths) {
    const root = branch();
    paths.forEach((path, i) => {
      let at = root;
      for (const step of parsePath(path)) {
        if (step.key !== undefined) {
          if (!at.keys.has(step.key)) at.keys.set(step.key, branch());
          at = at.keys.get(step.key);
        } else if (step.all) at = at.all ??= branch();
        else {
          if (!at.items.has(step.index)) at.items.set(step.index, branch());
          at = at.items.get(step.index);
        }
      }
      at.whole.push(i);
    });
    return root;
  }
  function merged(a, b) {
    const out = branch();
    out.whole = [...a.whole, ...b.whole];
    for (const side of [a, b]) {
      for (const [key, sub] of side.keys) out.keys.set(key, out.keys.has(key) ? merged(out.keys.get(key), sub) : sub);
      for (const [index, sub] of side.items) out.items.set(index, out.items.has(index) ? merged(out.items.get(index), sub) : sub);
      if (side.all) out.all = out.all ? merged(out.all, side.all) : side.all;
    }
    return out;
  }

  const NONE = Symbol("none");
  // What stands for an item of an array read with [] that has none of the chosen keys, so that the items after it keep
  // their places.
  const placeholder = (value) => (isObject(value) ? Object.create(null) : Array.isArray(value) ? [] : null);

  // The document's nesting with only the chosen parts. Only a plain object's own keys and an array's items are matched.
  // Results are objects without a prototype, so that a key named __proto__ is kept like any other.
  function pick(value, at, hit) {
    if (at.whole.length) {
      for (const i of at.whole) hit.add(i);
      // Narrower paths under a part taken whole are in the result too; this pass only notes which of them match.
      if (at.keys.size || at.all || at.items.size) pick(value, { ...at, whole: [] }, hit);
      return value;
    }
    if (Array.isArray(value)) {
      if (!at.all && !at.items.size) return NONE;
      const out = [];
      let any = false;
      for (let i = 0; i < value.length; i++) {
        const one = at.items.get(i);
        const sub = at.all && one ? merged(at.all, one) : at.all ?? one;
        if (!sub) continue;
        const got = pick(value[i], sub, hit);
        if (got !== NONE) any = true;
        // With [n] alone only the chosen items are listed.
        if (got !== NONE || at.all) out.push(got === NONE ? placeholder(value[i]) : got);
      }
      return any ? out : NONE;
    }
    if (isObject(value) && at.keys.size) {
      const out = Object.create(null);
      let any = false;
      for (const key of Object.keys(value)) {
        const sub = at.keys.get(key);
        const got = sub ? pick(value[key], sub, hit) : NONE;
        if (got === NONE) continue;
        out[key] = got;
        any = true;
      }
      return any ? out : NONE;
    }
    return NONE;
  }

  // Compact JSON, with the first array on each branch written one item to a line.
  function toLines(value, split = true) {
    if (split && Array.isArray(value)) return value.length ? `[\n${value.map((item) => JSON.stringify(item)).join(",\n")}\n]` : "[]";
    if (split && isObject(value)) return `{${Object.keys(value).map((key) => `${JSON.stringify(key)}:${toLines(value[key])}`).join(",")}}`;
    return JSON.stringify(value);
  }

  function select(value, paths) {
    const hit = new Set();
    const got = pick(value, planOf(paths), hit);
    return { text: got === NONE ? "" : toLines(got), unmatched: paths.filter((path, i) => !hit.has(i)) };
  }

  const nameable = (key) => key !== "" && !/[.[\]]/.test(key);
  function describe(value) {
    if (Array.isArray(value)) {
      const kinds = new Set(value.slice(0, 50).map(typeOf));
      const kind = kinds.size === 1 ? `${[...kinds][0]}s` : "values of mixed types";
      return value.length ? `array of ${count(value.length)} ${value.length === 1 ? kind.replace(/s$/, "") : kind}` : "empty array";
    }
    if (isObject(value)) return `object with ${plural(Object.keys(value).length, "key")}`;
    if (typeof value === "string" && value.length > 200) return `string of ${count(value.length)} characters`;
    return typeOf(value);
  }

  // One item made short enough to show: long strings cut, arrays down to their first item.
  function shortened(value) {
    if (typeof value === "string") return value.length > SAMPLE_STRING ? `${value.slice(0, SAMPLE_STRING)}…` : value;
    if (Array.isArray(value)) return value.length > 1 ? [shortened(value[0]), `… ${count(value.length - 1)} more`] : value.map(shortened);
    if (!isObject(value)) return value;
    const out = Object.create(null);
    for (const key of Object.keys(value)) out[key] = shortened(value[key]);
    return out;
  }

  // What a document too long to return whole comes back as: its keys and types to three levels, each line written as
  // the path that would select it, one shortened sample item, and how to ask for parts.
  function outline(value, size) {
    const rows = [];
    const leaves = [];
    const unnameable = [];
    let sample = null;
    let cut = false;
    function list(holder, prefix, level) {
      const keys = Object.keys(holder);
      for (const key of keys.slice(0, KEYS_PER_LEVEL)) {
        if (rows.length >= OUTLINE_LINES) {
          cut = true;
          return;
        }
        const child = holder[key];
        if (!nameable(key)) {
          unnameable.push(key);
          rows.push(`${prefix ? `${prefix}.` : ""}${JSON.stringify(key)}: ${describe(child)}`);
          continue;
        }
        const path = prefix ? `${prefix}.${key}` : key;
        rows.push(`${path}: ${describe(child)}`);
        under(child, path, level);
      }
      if (keys.length > KEYS_PER_LEVEL) rows.push(`${prefix ? `${prefix}.` : ""}… and ${plural(keys.length - KEYS_PER_LEVEL, "more key")}`);
    }
    function under(child, path, level) {
      if (Array.isArray(child)) {
        if (child.length && sample === null) sample = { path: `${path}[]`, item: child[0] };
        if (isObject(child[0]) && level < LEVELS) list(child[0], `${path}[]`, level + 1);
        // A list of plain values: as the document itself, "[]" would return all of it, so the example takes one item.
        else if (child.length && !isObject(child[0]) && !Array.isArray(child[0])) leaves.push(path ? `${path}[]` : "[0]");
      } else if (isObject(child)) {
        if (level < LEVELS) list(child, path, level + 1);
      } else if (path) leaves.push(path);
    }
    if (isObject(value)) list(value, "", 1);
    else {
      rows.push(`(the whole document): ${describe(value)}`);
      under(value, "", 1);
    }
    const out = [`This JSON document has ${count(size)} characters, so it is shown as an outline: its keys to ${LEVELS} levels with their types, each written as the path that selects it. An array's keys are those of its first item.`, "", ...rows];
    if (cut) out.push(`… (outline cut at ${OUTLINE_LINES} lines)`);
    if (sample) {
      const text = JSON.stringify(shortened(sample.item));
      out.push("", `First item of ${sample.path.slice(0, -2) || "the document"}, shortened: ${text.length > SAMPLE ? `${text.slice(0, SAMPLE)}…` : text}`);
    }
    if (unnameable.length) out.push("", `Keys that contain a dot or a bracket, or are empty, can't be named in json_paths: ${unnameable.slice(0, 5).map((key) => JSON.stringify(key)).join(", ")}. Select the key above them, or pass max_chars for the raw text.`);
    const inArrays = leaves.filter((path) => path.includes("[]"));
    const example = (inArrays.length ? inArrays : leaves).slice(0, 2);
    out.push("", `To read parts of it, pass json_paths${example.length ? `, for example ${JSON.stringify(example)}` : ""}: keys joined by dots, [] after an array's key for every item, [3] for one. Passing max_chars instead returns the raw text.`);
    return out.join("\n");
  }

  // The document's own text, or null when the page isn't plain text or JSON. Firefox shows such a document as one <pre>.
  function documentText(doc) {
    if (!JSON_DOCUMENT.test(doc.contentType ?? "") || !doc.body) return null;
    const only = doc.body.children.length === 1 && doc.body.firstElementChild.tagName.toUpperCase() === "PRE" ? doc.body.firstElementChild : doc.body;
    return only.textContent;
  }

  // How the page reads as a JSON document, or null when it isn't one. paths selects parts; raw asks for the text as it
  // is; otherwise a short document comes back whole and a long one as an outline.
  function read({ paths = null, raw = false, maxChars = 50_000 } = {}, doc = document) {
    const text = documentText(doc);
    if (text == null) return null;
    // A path that isn't one is an error whatever the document holds.
    if (paths) planOf(paths);
    if (text.length > MAX_PARSE) {
      // Checked the cheap way: a document this long isn't parsed just to find out whether it is JSON.
      if (!/^\s*[[{]/.test(text.slice(0, 1000))) return null;
      return { mode: "large", size: text.length, limit: MAX_PARSE, text: text.slice(0, maxChars) };
    }
    let value;
    try {
      value = parse(text);
    } catch {
      return null;
    }
    // Without exact numbers (a Firefox before 135), one of more than 15 digits is rounded when the document is parsed;
    // the result then says so. The raw text is never affected.
    const rounded = !exact && /\d{16}/.test(text);
    if (paths) return { mode: "selection", size: text.length, rounded, ...select(value, paths) };
    const whole = { mode: "whole", size: text.length, text: text.trim() };
    if (raw || text.length <= WHOLE) return whole;
    // A document with many keys and little in them can have an outline as long as itself; then it comes back whole.
    const outlined = outline(value, text.length);
    return outlined.length < whole.text.length ? { mode: "outline", size: text.length, rounded, text: outlined } : whole;
  }

  cf.json = { read, parse, parsePath, select, outline };
})();
