// Small seeded RNG (mulberry32). The whole game runs off this so a seed
// gives the same valley and the same night every time.
export function makeRng(seed) {
  let s = seed >>> 0;
  const r = {
    next() {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    int(lo, hi) { return lo + Math.floor(r.next() * (hi - lo + 1)); },
    pick(arr) { return arr[Math.floor(r.next() * arr.length)]; },
    get state() { return s; },
    set state(v) { s = v >>> 0; },
  };
  return r;
}
