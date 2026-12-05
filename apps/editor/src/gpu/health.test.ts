import { describe, expect, it } from "vitest";
import { GIVE_UP_MS, GpuHealth, LIMIT, NOTICE_MS, WINDOW_MS } from "./health";

function clock() {
  let t = 1_000;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("GpuHealth", () => {
  it("is fine until a loss, and fine again once the context is back", () => {
    const c = clock();
    const health = new GpuHealth(c.now);
    expect(health.state).toBe("ok");
    expect(health.lost()).toBe("lost");
    c.advance(300);
    expect(health.restored()).toBe("ok");
    expect(health.lowerQuality).toBe(false);
  });

  it("gives up on a context that does not come back", () => {
    const c = clock();
    const health = new GpuHealth(c.now);
    health.lost();
    c.advance(GIVE_UP_MS - 1);
    expect(health.state).toBe("lost");
    c.advance(1);
    expect(health.state).toBe("gone");
    // A late restore is still welcome.
    expect(health.restored()).toBe("ok");
  });

  it("lowers quality after repeated losses within the window, and keeps it lowered", () => {
    const c = clock();
    const health = new GpuHealth(c.now);
    for (let i = 0; i < LIMIT - 1; i++) {
      health.lost();
      c.advance(100);
      expect(health.restored()).toBe("ok");
      c.advance(10_000);
    }
    health.lost();
    c.advance(100);
    expect(health.restored()).toBe("unstable");
    expect(health.lowerQuality).toBe(true);
    c.advance(NOTICE_MS - 101);
    expect(health.state).toBe("unstable");
    // The notice goes after a while; the lower quality stays.
    c.advance(WINDOW_MS * 2);
    expect(health.recent).toBe(0);
    expect(health.state).toBe("ok");
    expect(health.lowerQuality).toBe(true);
  });

  it("does not count losses spread wider than the window as repeated", () => {
    const c = clock();
    const health = new GpuHealth(c.now);
    for (let i = 0; i < LIMIT * 2; i++) {
      health.lost();
      health.restored();
      c.advance(WINDOW_MS / (LIMIT - 1) + 1);
    }
    expect(health.state).toBe("ok");
    expect(health.total).toBe(LIMIT * 2);
  });

  it("says gone over unstable while the context is away", () => {
    const c = clock();
    const health = new GpuHealth(c.now);
    for (let i = 0; i < LIMIT; i++) health.lost();
    expect(health.state).toBe("unstable");
    c.advance(GIVE_UP_MS);
    expect(health.state).toBe("gone");
  });
});
