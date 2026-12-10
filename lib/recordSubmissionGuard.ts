// Each guarded HMRC write uses two database connections. Share the cap
// across quarterly and BSAS writes in this process.
let active = 0;
const limit = 3;

export function tryAcquireSubmissionSlot(): (() => void) | undefined {
  if (active >= limit) return undefined;
  active += 1;
  let released = false;
  return () => {
    if (!released) { released = true; active -= 1; }
  };
}
