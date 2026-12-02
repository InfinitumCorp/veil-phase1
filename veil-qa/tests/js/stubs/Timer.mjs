// Stand-in for resource://gre/modules/Timer.sys.mjs. Firefox's timers never
// keep the process alive, so these are unref'd: a sign-in expiry timer an
// hour away must not hold the Node test run open.
export const setTimeout = (fn, ms, ...args) => {
  const id = globalThis.setTimeout(fn, ms, ...args);
  id.unref?.();
  return id;
};
export const clearTimeout = id => globalThis.clearTimeout(id);
