/** Seconds; a step settles in about 150–180 ms. */
export const DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S = 0.072;
const MAX_DT_S = 0.05;
const POSITION_EPSILON = 0.5;
const VELOCITY_EPSILON = 5;

export interface SpringStepResult {
  readonly position: number;
  readonly velocity: number;
  readonly settled: boolean;
}

/**
 * One exact step of a critically damped spring (ζ = 1.0, no overshoot) toward `target`.
 * Velocity carries over between calls, so moving the target mid-flight bends the motion
 * instead of restarting it. Exact and unconditionally stable across 60Hz–240Hz frame rates.
 */
export function stepCriticallyDampedSpring(
  current: number,
  target: number,
  velocity: number,
  dtSeconds: number,
  smoothTimeSeconds = DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S,
): SpringStepResult {
  const displacement = current - target;
  if (Math.abs(displacement) < POSITION_EPSILON && Math.abs(velocity) < VELOCITY_EPSILON) {
    return { position: target, velocity: 0, settled: true };
  }

  const dt = Math.max(0, dtSeconds);
  if (dt === 0) {
    return { position: current, velocity, settled: false };
  }

  const omega = 2 / Math.max(0.001, smoothTimeSeconds);
  const exp = Math.exp(-omega * dt);
  const c2 = velocity + omega * displacement;
  const nextDisplacement = (displacement + c2 * dt) * exp;
  const nextVelocity = (velocity - omega * c2 * dt) * exp;
  if (Math.abs(nextDisplacement) < POSITION_EPSILON && Math.abs(nextVelocity) < VELOCITY_EPSILON) {
    return { position: target, velocity: 0, settled: true };
  }
  return { position: target + nextDisplacement, velocity: nextVelocity, settled: false };
}

export interface ScrollSpringOptions {
  readonly smoothTime?: number | undefined;
  readonly immediate?: boolean | undefined;
  readonly onFrame?: ((scrollTop: number) => void) | undefined;
  readonly onArrive?: ((scrollTop: number) => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
}

export interface ScrollSpring {
  readonly scrollTo: (top: number, arriveOrOptions?: (() => void) | ScrollSpringOptions) => void;
  readonly cancel: () => void;
  readonly isAnimating: () => boolean;
  /** Where the scroller is headed, or where it is when nothing is moving it. */
  readonly targetTop: () => number;
  readonly velocity: () => number;
}

export interface ScrollSpringController {
  readonly scrollTo: (
    scroller: HTMLElement,
    targetTop: number,
    options?: ScrollSpringOptions,
  ) => void;
  readonly cancel: () => void;
  readonly isAnimating: (scroller?: HTMLElement | null) => boolean;
  readonly getTargetTop: (scroller?: HTMLElement | null) => number | null;
  readonly getVelocity: () => number;
}

// Tracks the single active spring owning each scroller so concurrent features (e.g. Vim scroll
// and Bot Triage preview glide) never fight over the same scrollTop.
const activeSpringCancelByScroller = new WeakMap<HTMLElement, () => void>();

function claimScrollSpring(scroller: HTMLElement, cancelOwn: () => void): void {
  const previous = activeSpringCancelByScroller.get(scroller);
  if (previous && previous !== cancelOwn) {
    previous();
  }
  activeSpringCancelByScroller.set(scroller, cancelOwn);
}

function releaseScrollSpring(scroller: HTMLElement, cancelOwn: () => void): void {
  if (activeSpringCancelByScroller.get(scroller) === cancelOwn) {
    activeSpringCancelByScroller.delete(scroller);
  }
}

/** Cancels whichever scroll spring is currently animating `scroller`, if any. */
export function cancelActiveScrollSpring(scroller: HTMLElement | null | undefined): void {
  if (!scroller) return;
  activeSpringCancelByScroller.get(scroller)?.();
}

function clampScrollTop(scroller: HTMLElement, top: number): number {
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  return Math.max(0, Math.min(maxTop, top));
}

function normalizeOptions(
  arriveOrOptions?: (() => void) | ScrollSpringOptions,
): ScrollSpringOptions {
  if (typeof arriveOrOptions === "function") {
    return { onArrive: arriveOrOptions };
  }
  return arriveOrOptions ?? {};
}

function prefersReducedMotion(view: Window | null | undefined): boolean {
  const targetView = view ?? (typeof window !== "undefined" ? window : null);
  return (
    targetView !== null &&
    typeof targetView.matchMedia === "function" &&
    targetView.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Glides one scroller's `scrollTop` on a critically damped spring. A wheel, touch or press on
 * the scroller stops it, claiming another spring on the same scroller stops the previous one,
 * and with reduced motion it jumps immediately without starting a rAF loop.
 */
export function createScrollSpring(scroller: HTMLElement): ScrollSpring {
  let frame: number | null = null;
  let position = 0;
  let lastAppliedTop = 0;
  let velocity = 0;
  let target = 0;
  let lastTime = 0;
  let smoothTime = DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S;
  let onFrame: ((scrollTop: number) => void) | undefined;
  let onArrive: ((scrollTop: number) => void) | undefined;
  let onCancel: (() => void) | undefined;
  const view =
    scroller.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const interrupts = ["wheel", "touchstart", "pointerdown"] as const;

  const stop = (notifyCancel: boolean) => {
    const cancelCb = notifyCancel ? onCancel : undefined;
    if (frame !== null) {
      if (view && typeof view.cancelAnimationFrame === "function") {
        view.cancelAnimationFrame(frame);
      } else {
        cancelAnimationFrame(frame);
      }
      frame = null;
    }
    velocity = 0;
    lastTime = 0;
    onFrame = undefined;
    onArrive = undefined;
    onCancel = undefined;
    for (const type of interrupts) scroller.removeEventListener(type, cancel);
    releaseScrollSpring(scroller, cancel);
    cancelCb?.();
  };

  function cancel() {
    stop(true);
  }

  const scheduleFrame = (cb: FrameRequestCallback): number | null => {
    if (view && typeof view.requestAnimationFrame === "function") {
      return view.requestAnimationFrame(cb);
    }
    return typeof requestAnimationFrame === "function" ? requestAnimationFrame(cb) : null;
  };

  const tick = (now: number) => {
    frame = null;
    if (!scroller.isConnected) {
      stop(true);
      return;
    }

    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    target = Math.max(0, Math.min(maxTop, target));

    // Sync if external code (e.g. LegendList anchor correction) jumped scrollTop abruptly.
    const observedTop = scroller.scrollTop;
    if (Math.abs(observedTop - lastAppliedTop) > 4) {
      position = observedTop;
    }

    const dt = lastTime > 0 ? Math.min(MAX_DT_S, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
    lastTime = now;

    const step = stepCriticallyDampedSpring(position, target, velocity, dt, smoothTime);
    const nextPosition = Math.max(0, Math.min(maxTop, step.position));
    const hitBound =
      (nextPosition <= 0 && step.velocity < 0) || (nextPosition >= maxTop && step.velocity > 0);

    position = nextPosition;
    velocity = hitBound ? 0 : step.velocity;
    scroller.scrollTop = nextPosition;
    lastAppliedTop = scroller.scrollTop;

    const frameCb = onFrame;
    const arriveCb = onArrive;
    frameCb?.(lastAppliedTop);

    const settled =
      step.settled ||
      (hitBound && Math.abs(nextPosition - target) < 1) ||
      (Math.abs(nextPosition - target) < POSITION_EPSILON && Math.abs(velocity) < VELOCITY_EPSILON);

    if (settled) {
      scroller.scrollTop = target;
      lastAppliedTop = scroller.scrollTop;
      frameCb?.(lastAppliedTop);
      stop(false);
      arriveCb?.(lastAppliedTop);
      return;
    }

    frame = scheduleFrame(tick);
  };

  const scrollTo = (top: number, arriveOrOptions?: (() => void) | ScrollSpringOptions) => {
    const options = normalizeOptions(arriveOrOptions);
    const clampedTarget = clampScrollTop(scroller, top);
    const immediate = options.immediate === true || prefersReducedMotion(view);
    const wasAnimating = frame !== null;

    if (
      immediate ||
      (!wasAnimating && Math.abs(clampedTarget - scroller.scrollTop) < POSITION_EPSILON)
    ) {
      claimScrollSpring(scroller, cancel);
      stop(false);
      scroller.scrollTop = clampedTarget;
      lastAppliedTop = scroller.scrollTop;
      options.onFrame?.(lastAppliedTop);
      options.onArrive?.(lastAppliedTop);
      return;
    }

    claimScrollSpring(scroller, cancel);
    target = clampedTarget;
    smoothTime = options.smoothTime ?? DEFAULT_SCROLL_SPRING_SMOOTH_TIME_S;
    onFrame = options.onFrame;
    onArrive = options.onArrive;
    onCancel = options.onCancel;

    if (!wasAnimating) {
      position = scroller.scrollTop;
      lastAppliedTop = scroller.scrollTop;
      velocity = 0;
      lastTime = 0;
      for (const type of interrupts) scroller.addEventListener(type, cancel, { passive: true });
      frame = scheduleFrame(tick);
    }
  };

  return {
    scrollTo,
    cancel,
    isAnimating: () => frame !== null,
    targetTop: () => (frame === null ? scroller.scrollTop : target),
    velocity: () => (frame === null ? 0 : velocity),
  };
}

/**
 * Multi-scroller controller backed by `createScrollSpring`, suitable for long-lived hooks
 * whose active timeline scroller element may swap across thread switches.
 */
export function createScrollSpringController(): ScrollSpringController {
  let activeScroller: HTMLElement | null = null;
  let activeSpring: ScrollSpring | null = null;

  const cancel = () => {
    activeSpring?.cancel();
    activeSpring = null;
    activeScroller = null;
  };

  const scrollTo = (scroller: HTMLElement, targetTop: number, options?: ScrollSpringOptions) => {
    if (activeScroller !== scroller || activeSpring === null) {
      activeSpring?.cancel();
      activeScroller = scroller;
      activeSpring = createScrollSpring(scroller);
    }
    activeSpring.scrollTo(targetTop, options);
  };

  return {
    scrollTo,
    cancel,
    isAnimating: (scroller) =>
      activeSpring !== null &&
      activeSpring.isAnimating() &&
      (scroller === undefined || activeScroller === scroller),
    getTargetTop: (scroller) => {
      if (activeSpring === null || !activeSpring.isAnimating()) return null;
      if (scroller !== undefined && activeScroller !== scroller) return null;
      return activeSpring.targetTop();
    },
    getVelocity: () => (activeSpring?.isAnimating() ? activeSpring.velocity() : 0),
  };
}
