// The only addresses Claude may open: web pages, and a blank page. Firefox already refuses file:, data:,
// javascript: and privileged about: pages when an add-on asks, but it lets an add-on open its own moz-extension:
// pages and view-source:. This check does not depend on Firefox's list: anything that is not http(s) is refused.
const WEB = new Set(["http:", "https:"]);
export const BLANK = "about:blank";

// An address can come from a page, so the message never repeats it: a scheme is at most 32 characters, and an
// address that doesn't parse is not quoted at all.
const MAX_SCHEME_SHOWN = 32;

// The address's scheme as it may be shown, null for a web address or about:blank, and "" for one that doesn't parse.
function otherScheme(url) {
  if (url === BLANK) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  if (WEB.has(parsed.protocol)) return null;
  return parsed.protocol.length > MAX_SCHEME_SHOWN ? `${parsed.protocol.slice(0, MAX_SCHEME_SHOWN)}…` : parsed.protocol;
}

export function webAddressError(url) {
  const scheme = otherScheme(url);
  if (scheme == null) return null;
  return scheme ? `only http and https addresses can be opened, not ${scheme}` : "that is not a valid address";
}

// A page's address as Claude is shown it. A page Claude can't use shows only its scheme, since a data: address is the page
// itself, and a file: address names a file of the user's; about: addresses hold nothing and are shown.
export const HIDDEN_TITLE = "(a page Claude can't use)";
export function shownAddress(url) {
  const scheme = otherScheme(url);
  if (scheme == null || scheme === "about:") return url;
  return scheme ? `${scheme}…` : "(an address that could not be read)";
}
export const hidesPage = (url) => shownAddress(url) !== url;

// Why Claude can't use a tab showing this address, or null. A tab can reach other pages than navigate opens: through back
// and forward in a tab the user moved into Claude's window, or by being moved in while showing one.
export function webPageError(url) {
  const scheme = otherScheme(url);
  if (scheme == null) return null;
  return scheme ? `its address is ${scheme}…, and Claude can use only http and https pages` : "its address could not be read";
}

export function assertWebAddress(url, action) {
  const error = webAddressError(url);
  if (error) throw new Error(`${action}: ${error}`);
}
