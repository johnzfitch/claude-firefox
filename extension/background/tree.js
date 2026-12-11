const REF_PATTERN = /^(?:f(\d+)_)?ref_\d+$/;
const STOPWORDS = new Set(["the", "a", "an", "to", "of", "for", "in", "on", "with", "and", "or"]);
const ROLE_WORDS = {
  button: ["button", "btn"],
  link: ["link", "anchor"],
  textbox: ["textbox", "input", "field", "box", "bar", "text"],
  searchbox: ["searchbox", "search", "input", "field", "box", "bar"],
  combobox: ["combobox", "dropdown", "select", "menu"],
  checkbox: ["checkbox", "check", "tick"],
  radio: ["radio", "option"],
  heading: ["heading", "title", "header"],
  image: ["image", "img", "picture", "icon"],
  menuitem: ["menu", "item"],
};

export function parseRef(ref) {
  const match = REF_PATTERN.exec(String(ref ?? ""));
  if (!match) throw new Error(`Invalid ref "${ref}" — use a ref from read_page or find, e.g. "ref_12".`);
  return { frameId: match[1] ? Number(match[1]) : 0, ref: match[0] };
}

const quote = (value) => String(value).replace(/"/g, '\\"');

export const LINK_CHARS = 100;

// A link longer than LINK_CHARS is cut to its origin and path, and marked with "…" so it isn't taken for the whole
// link. The query and fragment are kept only when the whole link fits, since some sites name the page there.
export function shortLink(href) {
  const text = String(href);
  if (text.length <= LINK_CHARS) return text;
  let base = text;
  try {
    const url = new URL(text);
    base = url.origin === "null" ? text : `${url.origin}${url.pathname}`;
  } catch {}
  return `${base.length > LINK_CHARS ? base.slice(0, LINK_CHARS) : base}…`;
}

// fullLinks keeps links as the page has them, up to the 2000 characters the page reports.
export function renderNode(node, { fullLinks = true } = {}) {
  let line = `${" ".repeat(node.level)}${node.role}`;
  if (node.name) line += ` "${quote(node.name)}"`;
  if (node.ref) line += ` [${node.ref}]`;
  if (node.checked) line += " (checked)";
  if (node.selected) line += " (selected)";
  if (node.expanded === true) line += " (expanded)";
  if (node.expanded === false) line += " (collapsed)";
  if (node.pressed) line += " (pressed)";
  if (node.disabled) line += " (disabled)";
  if (node.hidden) line += " (hidden)";
  for (const key of ["href", "type", "placeholder", "value"]) {
    if (node[key] == null) continue;
    const value = key === "href" && !fullLinks ? shortLink(node[key]) : node[key];
    line += ` ${key}="${quote(value)}"`;
  }
  if (node.frame) line += ` [frame ${node.frame}]`;
  return line;
}

export function truncateAtLine(text, maxChars, hint) {
  if (text.length <= maxChars) return text;
  let cut = text.lastIndexOf("\n", maxChars);
  if (cut <= 0) cut = maxChars;
  return `${text.slice(0, cut)}\n[output truncated at ${cut} of ${text.length} characters. ${hint}]`;
}

export function renderTree(nodes, { maxChars = 50_000, truncatedNodes = false, focused = false, fullLinks = true } = {}) {
  if (!nodes.length) return "(no elements matched)";
  const text = truncateAtLine(nodes.map((node) => renderNode(node, { fullLinks })).join("\n"), maxChars, "Pass a larger max_chars, or use ref_id or a smaller depth to focus.");
  if (!truncatedNodes) return text;
  return `${text}\n[truncated at 10000 elements — use ${focused ? "a smaller depth or a more specific ref_id" : "ref_id or a smaller depth"} to focus]`;
}

const words = (text) => String(text ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tokenize = (text) => words(text).filter((t) => !STOPWORDS.has(t));

// Groups, best first. A hit is placed in the best group it meets; SOME is dropped when a shown element is in a better one.
const EXACT = 0; // the query is the element's whole name
const PHRASE = 1; // the name holds the query's words in order
const ALL = 2; // the name has every word of the query
const ALL_WITH_ATTRS = 3; // every word is in the name or the placeholder, link, type or value
const SOME = 4; // some of the words are
const ROLE = 5; // the query only names the element's role, as "button" or "search box" for an unnamed search box
const MAX_HITS = 20;

// A query word matches a word of the name when it is that word, or, from three letters on, its start ("comment" in
// "Comments"); a start counts half.
function wordMatch(word, words) {
  if (words.includes(word)) return 1;
  return word.length >= 3 && words.some((w) => w.startsWith(word)) ? 0.5 : 0;
}

const containsRun = (words, run) => run.length > 0 && words.some((_, i) => run.every((w, j) => words[i + j] === w));

function rank(node, query, tokens) {
  const nameText = String(node.name ?? "").toLowerCase().trim();
  const nameWords = tokenize(node.name);
  const extraWords = tokenize([node.placeholder, node.href, node.type, node.value].filter(Boolean).join(" "));
  const roleWords = ROLE_WORDS[node.role] ?? [node.role];
  // A query made only of short words such as "On", or of no words such as "+", is compared whole: word for word,
  // or as text when it has no words.
  if (!tokens.length) {
    const phrase = query.toLowerCase().trim();
    const queryWords = words(query);
    if (!phrase) return null;
    if (queryWords.length) {
      const all = words(node.name);
      if (all.join(" ") === queryWords.join(" ")) return { group: EXACT, matched: 1, role: 0, share: 1 };
      return containsRun(all, queryWords) ? { group: PHRASE, matched: 1, role: 0, share: 0 } : null;
    }
    if (nameText === phrase) return { group: EXACT, matched: 1, role: 0, share: 1 };
    return nameText.includes(phrase) ? { group: PHRASE, matched: 1, role: 0, share: 0 } : null;
  }
  // A word that names the element's role and isn't a word of its name is set aside: it only breaks ties.
  const aside = tokens.filter((w) => roleWords.includes(w) && !nameWords.includes(w));
  const rest = tokens.filter((w) => !aside.includes(w));
  const role = aside.length ? 1 : 0;
  if (!rest.length) return { group: ROLE, matched: 0, role, share: 0 };
  const inName = rest.map((w) => wordMatch(w, nameWords));
  const whole = inName.every((m) => m === 1);
  const share = nameWords.length ? nameWords.filter((w) => rest.includes(w)).length / nameWords.length : 0;
  const matched = inName.reduce((sum, m) => sum + m, 0);
  if (whole && rest.length === nameWords.length && containsRun(nameWords, rest)) return { group: EXACT, matched, role, share };
  if (whole && containsRun(nameWords, rest)) return { group: PHRASE, matched, role, share };
  if (inName.every((m) => m > 0)) return { group: ALL, matched, role, share };
  const anywhere = rest.map((w, i) => Math.max(inName[i], wordMatch(w, extraWords)));
  if (anywhere.every((m) => m > 0)) return { group: ALL_WITH_ATTRS, matched, role, share };
  const some = anywhere.reduce((sum, m) => sum + m, 0);
  return some > 0 ? { group: SOME, matched: some, role, share } : null;
}

// Within a group: shown before hidden, then more of the query's words, then a matching role, then a larger share of
// the name's words in the query, then controls before other elements, then page order.
function compare(a, b) {
  return (a.node.hidden ? 1 : 0) - (b.node.hidden ? 1 : 0)
    || a.group - b.group
    || b.matched - a.matched
    || b.role - a.role
    || b.share - a.share
    || (b.node.interactive ? 1 : 0) - (a.node.interactive ? 1 : 0)
    || a.index - b.index;
}

// Returns the hits, best first, with partial set when no element had every word of the query.
export function scoreNodes(nodes, query) {
  const tokens = tokenize(query);
  let hits = [];
  nodes.forEach((node, index) => {
    if (!node.ref) return;
    const ranked = rank(node, String(query ?? ""), tokens);
    if (ranked) hits.push({ node, index, ...ranked });
  });
  const better = hits.some((hit) => hit.group < SOME && !hit.node.hidden);
  if (better) hits = hits.filter((hit) => hit.group !== SOME);
  const partial = !better && hits.some((hit) => hit.group === SOME);
  hits.sort(compare);
  return Object.assign(hits.slice(0, MAX_HITS), { partial });
}

export function formatFind(hits, query) {
  if (!hits.length) return `No elements matched "${query}". Try other words that appear on the page, or use read_page.`;
  const lines = hits.map(({ node }) => `- ${node.ref}: ${renderNode({ ...node, level: 0, ref: undefined }, { fullLinks: false })}`);
  const notes = [];
  if (hits.partial) notes.push("No element had all the words of the query; these have some of them.");
  if (hits.some(({ node }) => node.hidden)) notes.push("Elements marked (hidden) aren't shown on the page now, for example inside a closed menu or dialog.");
  if (hits.some(({ node }) => node.href && shortLink(node.href) !== node.href)) notes.push("Links ending in … are shortened; read_page with the element's ref as ref_id shows them whole.");
  const tail = notes.length ? `\n\n${notes.join("\n")}` : "";
  return `Found ${hits.length} element(s) matching "${query}", best first:\n\n${lines.join("\n")}${tail}`;
}
