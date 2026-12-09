// The only addresses Claude may open: web pages, and a blank page. Firefox already refuses file:, data:,
// javascript: and privileged about: pages when an add-on asks, but it lets an add-on open its own moz-extension:
// pages and view-source:. This check does not depend on Firefox's list: anything that is not http(s) is refused.
const WEB = new Set(["http:", "https:"]);
export const BLANK = "about:blank";

// An address can come from a page, so the message never repeats it: a scheme is at most 32 characters, and an
// address that doesn't parse is not quoted at all.
const MAX_SCHEME_SHOWN = 32;

export function webAddressError(url) {
  if (url === BLANK) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return "that is not a valid address";
  }
  if (WEB.has(parsed.protocol)) return null;
  const scheme = parsed.protocol.length > MAX_SCHEME_SHOWN ? `${parsed.protocol.slice(0, MAX_SCHEME_SHOWN)}…` : parsed.protocol;
  return `only http and https addresses can be opened, not ${scheme}`;
}

export function assertWebAddress(url, action) {
  const error = webAddressError(url);
  if (error) throw new Error(`${action}: ${error}`);
}
