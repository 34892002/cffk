/**
 * Tracks whether the "always" notice popup has been shown during the current
 * browser page load. Module state survives client-side route changes (for
 * example going to a product page and pressing Back) but resets on refresh or
 * in a new tab, which is exactly the "first entry or refresh only" behavior.
 */
let shownThisLoad = false;

export function hasShownNoticePopupThisLoad() {
  return shownThisLoad;
}

export function markNoticePopupShownThisLoad() {
  shownThisLoad = true;
}