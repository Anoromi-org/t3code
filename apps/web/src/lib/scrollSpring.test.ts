import { describe, expect, it } from "vite-plus/test";

import { stepCriticallyDampedSpring } from "./scrollSpring";

function run(from: number, to: number, velocity = 0) {
  let position = from;
  let speed = velocity;
  const path: Array<number> = [];
  for (let frame = 0; frame < 120; frame += 1) {
    const step = stepCriticallyDampedSpring(position, to, speed, 1 / 60);
    position = step.position;
    speed = step.velocity;
    path.push(position);
    if (step.settled) return { path, frames: frame + 1 };
  }
  return { path, frames: Infinity };
}

describe("stepCriticallyDampedSpring", () => {
  // 95% of the way by about 180 ms; the last pixels ease in under the eye.
  it("moves straight to the target and settles there without overshooting", () => {
    const { path, frames } = run(0, 300);
    expect(path.findIndex((position) => position > 285)).toBeLessThanOrEqual(10);
    expect(frames).toBeLessThan(30);
    expect(path.every((position, index) => index === 0 || position >= path[index - 1]!)).toBe(true);
    expect(path.at(-1)).toBe(300);
  });
});
