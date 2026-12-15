// The API token of the browser editions (untisd -web and -dev).
//
// untisd never puts the token into a page it serves: any user of the
// machine can request that page. The user's own browser gets the token
// from the link untisd opens and prints, http://127.0.0.1:PORT/#token=….
// The part after # is not sent to the server.

const KEY = "untis.token";

/** The token in a link's hash, if it carries one. */
export function linkToken(hash: string): string | undefined {
  if (!hash.startsWith("#token=")) return undefined;
  return new URLSearchParams(hash.slice(1)).get("token") || undefined;
}

/**
 * The token of this page: from the link it was opened with, or remembered
 * from an earlier visit. It is kept in localStorage, which belongs to the
 * exact address and port. A cookie would also be sent to every other port
 * of 127.0.0.1, where another user may run a server.
 */
export function pageToken(): string | undefined {
  const token = linkToken(location.hash);
  if (!token) return read();
  // Out of the address bar, so it is not copied or bookmarked by accident.
  history.replaceState(null, "", location.pathname + location.search);
  try {
    localStorage.setItem(KEY, token);
  } catch {
    /* storage blocked (private mode): the token lasts until the page reloads */
  }
  return token;
}

function read(): string | undefined {
  try {
    return localStorage.getItem(KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
