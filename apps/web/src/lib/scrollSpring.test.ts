import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  cancelActiveScrollSpring,
  createScrollSpring,
  createScrollSpringController,
  DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S,
  stepCriticallyDampedSpring,
} from "./scrollSpring";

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

function createFakeScroller(initialTop: number, scrollHeight = 4000, clientHeight = 800) {
  const listeners = new Map<string, Set<EventListener>>();
  const scroller = {
    isConnected: true,
    scrollTop: initialTop,
    scrollHeight,
    clientHeight,
    ownerDocument: { defaultView: null },
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string) {
      for (const listener of listeners.get(type) ?? []) {
        listener(new Event(type));
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return scroller as unknown as HTMLElement & {
    dispatch: (type: string) => void;
    listenerCount: (type: string) => number;
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("stepCriticallyDampedSpring", () => {
  // 95% of the way by about 180 ms; the last pixels ease in under the eye.
  it("moves straight to the target and settles there without overshooting", () => {
    const { path, frames } = run(0, 300);
    expect(path.findIndex((position) => position > 285)).toBeLessThanOrEqual(10);
    expect(frames).toBeLessThan(30);
    expect(path.every((position, index) => index === 0 || position >= path[index - 1]!)).toBe(true);
    expect(path.at(-1)).toBe(300);
  });

  it("is exact and frame-rate independent across 60Hz, 120Hz, and 240Hz steps", () => {
    const stepAtHz = (hz: number, durationSeconds: number) => {
      const steps = Math.round(hz * durationSeconds);
      const dt = durationSeconds / steps;
      let pos = 0;
      let vel = 420;
      for (let i = 0; i < steps; i += 1) {
        const res = stepCriticallyDampedSpring(
          pos,
          900,
          vel,
          dt,
          DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S,
        );
        pos = res.position;
        vel = res.velocity;
      }
      return { pos, vel };
    };

    const at60 = stepAtHz(60, 0.1);
    const at120 = stepAtHz(120, 0.1);
    const at240 = stepAtHz(240, 0.1);

    expect(at120.pos).toBeCloseTo(at60.pos, 8);
    expect(at240.pos).toBeCloseTo(at60.pos, 8);
    expect(at120.vel).toBeCloseTo(at60.vel, 8);
    expect(at240.vel).toBeCloseTo(at60.vel, 8);
  });

  it("preserves C¹ velocity continuity across mid-flight retargets without stalling", () => {
    let pos = 2400;
    let vel = 0;
    for (let i = 0; i < 3; i += 1) {
      const next = stepCriticallyDampedSpring(pos, 1800, vel, 1 / 60);
      pos = next.position;
      vel = next.velocity;
    }
    expect(vel).toBeLessThan(-1000);

    const retargeted = stepCriticallyDampedSpring(pos, 1000, vel, 1 / 60);
    expect(retargeted.velocity).toBeLessThan(vel);
    expect(retargeted.position).toBeLessThan(pos);
  });
});

describe("createScrollSpringController & exclusive ownership", () => {
  it("preserves momentum on rapid retargets, cancels competing springs on the same scroller, and stops on wheel", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    let clock = 1000;
    const raf = (cb: FrameRequestCallback) => {
      const id = nextId++;
      frames.set(id, cb);
      return id;
    };
    const caf = (id: number) => {
      frames.delete(id);
    };
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", caf);
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
    });

    const flushFrame = (dtMs = 16) => {
      clock += dtMs;
      const pending = Array.from(frames.entries());
      frames.clear();
      for (const [, cb] of pending) cb(clock);
    };

    const scroller = createFakeScroller(2400);
    const vimController = createScrollSpringController();
    const previewSpring = createScrollSpring(scroller);
    const arrived: number[] = [];
    const previewCancelled = vi.fn();

    // Competing spring (e.g. BotTriage preview glide) yields immediately when Vim claims the scroller.
    previewSpring.scrollTo(2800, { onCancel: previewCancelled });
    expect(previewSpring.isAnimating()).toBe(true);

    vimController.scrollTo(scroller, 1800, { onArrive: (top) => arrived.push(top) });
    expect(previewCancelled).toHaveBeenCalledTimes(1);
    expect(previewSpring.isAnimating()).toBe(false);
    expect(vimController.isAnimating(scroller)).toBe(true);

    flushFrame(16);
    flushFrame(16);
    const midVelocity = vimController.getVelocity();
    expect(midVelocity).toBeLessThan(-1000);

    // Mid-flight retarget preserves full momentum.
    vimController.scrollTo(scroller, 1100, { onArrive: (top) => arrived.push(top) });
    expect(vimController.getVelocity()).toBe(midVelocity);
    expect(vimController.getTargetTop(scroller)).toBe(1100);

    for (let i = 0; i < 60 && vimController.isAnimating(scroller); i += 1) {
      flushFrame(16);
    }
    expect(vimController.isAnimating(scroller)).toBe(false);
    expect(frames.size).toBe(0);
    expect(scroller.scrollTop).toBe(1100);
    expect(arrived).toEqual([1100]);
    expect(scroller.listenerCount("wheel")).toBe(0);

    // Wheel interrupt stops the active spring and detaches listeners.
    vimController.scrollTo(scroller, 200);
    flushFrame(16);
    scroller.dispatch("wheel");
    expect(vimController.isAnimating(scroller)).toBe(false);
    expect(frames.size).toBe(0);

    // Explicit cancelActiveScrollSpring stops any active spring on that scroller.
    previewSpring.scrollTo(500);
    expect(previewSpring.isAnimating()).toBe(true);
    cancelActiveScrollSpring(scroller);
    expect(previewSpring.isAnimating()).toBe(false);
  });

  it("snaps immediately with zero rAF loop under prefers-reduced-motion", () => {
    const rafSpy = vi.fn(() => 1);
    vi.stubGlobal("requestAnimationFrame", rafSpy);
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
      requestAnimationFrame: rafSpy,
      cancelAnimationFrame: vi.fn(),
    });

    const scroller = createFakeScroller(1500);
    const controller = createScrollSpringController();
    const onArrive = vi.fn();
    controller.scrollTo(scroller, 400, { onArrive });

    expect(rafSpy).not.toHaveBeenCalled();
    expect(scroller.scrollTop).toBe(400);
    expect(controller.isAnimating(scroller)).toBe(false);
    expect(onArrive).toHaveBeenCalledWith(400);
  });
});
