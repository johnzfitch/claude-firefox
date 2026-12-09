// The only addresses Claude may open: web pages, and a blank page. Firefox already refuses file:, data:,
// javascript: and privileged about: pages when an add-on asks, but it lets an add-on open its own moz-extension:
// pages and view-source:. This check does not depend on Firefox's list: anything that is not http(s) is refused.
const WEB = new Set(["http:", "https:"]);
export const BLANK = "about:blank";

export function webAddressError(url) {
  if (url === BLANK) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return `"${url}" is not a valid address`;
  }
  return WEB.has(parsed.protocol) ? null : `only http and https addresses can be opened, not ${parsed.protocol}`;
}

export function assertWebAddress(url, action) {
  const error = webAddressError(url);
  if (error) throw new Error(`${action}: ${error}`);
}
