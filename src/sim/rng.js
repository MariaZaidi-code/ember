// Seeded pseudo-random number generator (mulberry32) so every run is reproducible.
export function mulberry32(seed) {
  let a = (seed >>> 0) || 1;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class RNG {
  constructor(seed) {
    this.seed = seed;
    this.next = mulberry32(seed);
  }
  float() {
    return this.next();
  }
  range(min, max) {
    return min + (max - min) * this.next();
  }
  int(min, max) {
    return Math.floor(this.range(min, max + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  weighted(items) {
    // items: [[value, weight], ...]
    const total = items.reduce((s, it) => s + it[1], 0);
    let r = this.next() * total;
    for (const [value, weight] of items) {
      r -= weight;
      if (r <= 0) return value;
    }
    return items[items.length - 1][0];
  }
}
