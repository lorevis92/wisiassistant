/**
 * Data already asked for in this tab, kept for a short while: going back to a page (Home → Clienti → Panoramica →
 * Home) shows it at once instead of asking the database again. A request still running is shared, a failed one is
 * forgotten. memoForget(prefix) after a change that makes the data old.
 */
const store = new Map() // key → { at, promise }

export function memo(key, ttlMs, fn) {
  const hit = store.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.promise
  const promise = Promise.resolve().then(fn)
  store.set(key, { at: Date.now(), promise })
  promise.then((v) => { if (v == null) store.delete(key) }, () => store.delete(key))
  return promise
}
export function memoForget(prefix = '') {
  for (const k of [...store.keys()]) if (k.startsWith(prefix)) store.delete(k)
}
