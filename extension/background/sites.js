export const SITES_KEY = "sitePolicy";
export const MAX_SITES = 500;
export const SITES_PAGE = "options/options.html";
export const REFUSED_TITLE = "(a site Claude may not use)";

const MODES = new Set(["block", "allow"]);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const MAX_INPUT = 300;
const BARE_IPV6 = /^[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*$/i;

// What the user typed, as the host name it stands for: "https://Example.com/path", "*.example.com" and "example.com." all
// become "example.com". A site covers its subdomains, except an IP address, which is matched exactly. Throws with a
// message for the settings page when the entry isn't a site.
export function normalizeSite(input) {
  let text = String(input ?? "").trim();
  if (!text) throw new Error("Enter a site, such as example.com.");
  if (text.length > MAX_INPUT) throw new Error("That is too long to be a site.");
  if (/\s/.test(text)) throw new Error("A site can't contain spaces.");
  text = text.replace(/^\*\./, "");
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (scheme && !/^https?$/i.test(scheme[1])) throw new Error("Only web sites (http and https) can be listed.");
  let host;
  try {
    host = new URL(scheme ? text : `http://${text}`).hostname;
  } catch {
    // An IPv6 address typed without its brackets, such as ::1.
    try {
      if (scheme || !BARE_IPV6.test(text)) throw new Error();
      host = new URL(`http://[${text}]`).hostname;
    } catch {
      throw new Error("That isn't a site name or web address.");
    }
  }
  host = host.replace(/\.$/, "");
  if (!host) throw new Error("That isn't a site name or web address.");
  return host;
}

const isAddress = (host) => IPV4.test(host) || host.startsWith("[");

export function siteCovers(site, host) {
  if (host === site) return true;
  return !isAddress(site) && host.endsWith(`.${site}`);
}

// The host name of a web address, or null for anything that isn't http or https.
export function webHost(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.hostname.replace(/\.$/, "");
}

export function cleanPolicy(value) {
  const mode = MODES.has(value?.mode) ? value.mode : "block";
  const sites = [];
  for (const entry of Array.isArray(value?.sites) ? value.sites : []) {
    let site;
    try {
      site = normalizeSite(entry);
    } catch {
      continue;
    }
    if (!sites.includes(site)) sites.push(site);
    if (sites.length >= MAX_SITES) break;
  }
  return { mode, sites };
}

// The settings page's messages. Only that page, in its top frame, may read or change the list; the page itself takes only
// the user's own clicks and key presses.
export function createSiteSettings({ api, policy }) {
  const pageUrl = api.runtime.getURL(SITES_PAGE);
  const fromPage = (sender) => sender?.id === api.runtime.id && (sender.frameId ?? 0) === 0 && String(sender.url ?? "").split(/[?#]/)[0] === pageUrl;

  return {
    pageUrl,
    // Resolves to { policy } or { policy, error }, or null for any other sender or message.
    async handle(msg, sender) {
      if (!fromPage(sender)) return null;
      await policy.ready;
      const current = policy.get();
      if (!current) return { policy: null, error: "Your site list could not be read, so Claude can't open any site." };
      if (msg.type === "sites.get") return { policy: current };
      if (msg.type === "sites.mode") return { policy: await policy.set({ ...current, mode: msg.mode === "allow" ? "allow" : "block" }) };
      if (msg.type === "sites.remove") return { policy: await policy.set({ ...current, sites: current.sites.filter((s) => s !== msg.site) }) };
      if (msg.type !== "sites.add") return null;
      let site;
      try {
        site = normalizeSite(msg.site);
      } catch (err) {
        return { policy: current, error: err.message };
      }
      if (current.sites.includes(site)) return { policy: current, error: `${site} is already listed.` };
      if (current.sites.length >= MAX_SITES) return { policy: current, error: `The list holds at most ${MAX_SITES} sites.` };
      return { policy: await policy.set({ ...current, sites: [...current.sites, site] }), added: site };
    },
  };
}

// The user's site list, kept in the add-on's storage and changed only through the settings page.
// Until the stored list has loaded, and if it can't be read, every web address counts as refused.
export function createSitePolicy(storage) {
  let policy = null;
  let writing = Promise.resolve();
  const ready = Promise.resolve()
    .then(() => storage.get(SITES_KEY))
    .then((value) => { policy = cleanPolicy(value?.[SITES_KEY]); })
    .catch(() => { policy = null; });

  // Resolves to a short reason when Claude may not use the address, or null when it may. Only http and https addresses are
  // judged; other kinds are refused elsewhere, and about:blank is always allowed.
  function refusal(url) {
    const host = webHost(url);
    if (host == null) return null;
    if (!policy) return "your site list could not be read";
    const site = policy.sites.find((s) => siteCovers(s, host));
    if (policy.mode === "block") return site ? `${site} is on your list of sites Claude may not use` : null;
    return site ? null : `${host.length > 80 ? `${host.slice(0, 80)}…` : host} is not on your list of sites Claude may use`;
  }

  return {
    ready,
    refusal,
    // True when no address can be refused, so the request filter can let everything through without looking further.
    get open() {
      return policy != null && policy.mode === "block" && policy.sites.length === 0;
    },
    get() {
      return policy ? { mode: policy.mode, sites: [...policy.sites] } : null;
    },
    // Takes effect at once; the promise settles once it is written.
    async set(value) {
      await ready;
      policy = cleanPolicy(value);
      const saved = { mode: policy.mode, sites: [...policy.sites] };
      writing = writing.then(() => storage.set({ [SITES_KEY]: saved })).catch(() => {});
      await writing;
      return saved;
    },
  };
}
