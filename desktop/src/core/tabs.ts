/** The last events that a tab of this browser has taken, newest last. */
const CLAIMED = "untis.claimedEvents";

/**
 * Whether this tab is the first of the browser to ask for the event. Each tab
 * gets every event, but a desktop notification must come only once.
 *
 * Web Locks keep two tabs from asking at the same time. Without them, or when
 * the browser blocks the data of the page, one notification too many is better than none.
 */
export async function claimEvent(id: string | undefined): Promise<boolean> {
  if (!id) return true;
  const claim = (): boolean => {
    try {
      const claimed = (localStorage.getItem(CLAIMED) ?? "").split(",");
      if (claimed.includes(id)) return false;
      localStorage.setItem(CLAIMED, [...claimed, id].slice(-20).join(","));
    } catch {
      /* storage is blocked */
    }
    return true;
  };
  const { locks } = navigator as { locks?: LockManager }; // only there on trusted pages
  return locks ? locks.request(CLAIMED, claim).catch(claim) : claim();
}
