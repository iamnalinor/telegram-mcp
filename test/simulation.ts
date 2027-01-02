/**
 * A clock of its own for the code under test, so that what overlaps in production overlaps here:
 * statements and requests take time, `setTimeout` and `Date.now` go by the same clock, and minutes
 * pass at once. Everything random comes from the seed, so a failure can be run again.
 */

import type { Harness } from "./harness";

const FAR_MS = 120_000;
const HASHING = ["digest", "importKey", "sign", "verify", "encrypt", "decrypt"] as const;

export class Simulation {
  now: number;
  private seed: number;
  private order = 0;
  private timers: { at: number; order: number; run: () => void }[] = [];
  /** Hashing under way: another thread does it, and the clock must not go on without it. */
  private hashing = 0;
  private real = { now: Date.now, setTimeout: globalThis.setTimeout };

  constructor(seed: number, start: number) {
    this.seed = seed * 2_654_435_761;
    this.now = start;
    Date.now = () => this.now;
    globalThis.setTimeout = ((run: () => void, ms = 0) => {
      this.after(ms, run);
      return 0;
    }) as unknown as typeof setTimeout;
    for (const name of HASHING) {
      const real = (crypto.subtle[name] as (...args: unknown[]) => Promise<unknown>).bind(
        crypto.subtle,
      );
      Object.defineProperty(crypto.subtle, name, {
        configurable: true,
        value: (...args: unknown[]) => {
          this.hashing++;
          return real(...args).finally(() => this.hashing--);
        },
      });
    }
  }

  restore(): void {
    Date.now = this.real.now;
    globalThis.setTimeout = this.real.setTimeout;
    for (const name of HASHING) Reflect.deleteProperty(crypto.subtle, name);
  }

  /** From 0 up to 1 (mulberry32). */
  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  between(from: number, to: number): number {
    return Math.floor(from + this.random() * (to - from));
  }

  pick<T>(from: readonly T[]): T {
    return from[this.between(0, from.length)];
  }

  after(ms: number, run: () => void): void {
    this.timers.push({ at: this.now + Math.max(0, ms), order: this.order++, run });
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.after(ms, resolve));
  }

  /** Let the clock run until the work is done. */
  async run<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const settled = work.finally(() => (done = true));
    settled.catch(() => undefined);
    for (;;) {
      // What needs no time (microtasks, hashing, reading a body) happens first.
      for (let turn = 0; turn < 4 && !done; turn++) {
        await new Promise((resolve) => setImmediate(resolve));
        if (this.hashing) turn = -1;
      }
      if (done) return settled;
      this.timers.sort((a, b) => a.at - b.at || a.order - b.order);
      const next = this.timers.shift();
      if (!next) continue;
      if (next.at - this.now > FAR_MS) throw new Error("The simulation waits for nothing near.");
      this.now = Math.max(this.now, next.at);
      next.run();
    }
  }

  /** From now on statements take 1–15 ms to reach the database. */
  slowDatabase(h: Harness): void {
    h.db.delay = () => this.sleep(this.between(1, 15));
  }
}

/**
 * The seeds to try: the first `usual` and those that once found something rare, or as FUZZ_SEEDS
 * says ("500", or "17-17" for one).
 */
export function seeds(usual: number, rare: number[] = []): number[] {
  if (!Bun.env.FUZZ_SEEDS) return [...seedsTo(1, usual), ...rare];
  const [from, to] = Bun.env.FUZZ_SEEDS.split("-").map(Number);
  return to === undefined ? seedsTo(1, from) : seedsTo(from, to);
}

function seedsTo(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}
