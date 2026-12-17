/** Seconds; a step settles in about 150–180 ms. */
const SMOOTH_TIME_S = 0.072;
const MAX_DT_S = 0.05;
const POSITION_EPSILON = 0.5;
const VELOCITY_EPSILON = 5;

/**
 * One exact step of a critically damped spring (no overshoot) toward `target`. Velocity carries
 * over between calls, so moving the target mid-flight bends the motion instead of restarting it.
 */
export function stepCriticallyDampedSpring(
  current: number,
  target: number,
  velocity: number,
  dtSeconds: number,
): { readonly position: number; readonly velocity: number; readonly settled: boolean } {
  const omega = 2 / SMOOTH_TIME_S;
  const displacement = current - target;
  const exp = Math.exp(-omega * dtSeconds);
  const c2 = velocity + omega * displacement;
  const nextDisplacement = (displacement + c2 * dtSeconds) * exp;
  const nextVelocity = (velocity - omega * c2 * dtSeconds) * exp;
  if (Math.abs(nextDisplacement) < POSITION_EPSILON && Math.abs(nextVelocity) < VELOCITY_EPSILON) {
    return { position: target, velocity: 0, settled: true };
  }
  return { position: target + nextDisplacement, velocity: nextVelocity, settled: false };
}

/**
 * Glides one scroller's `scrollTop` on a spring. A wheel, touch or press on the scroller stops it,
 * and with reduced motion it jumps.
 */
export function createScrollSpring(scroller: HTMLElement) {
  let frame: number | null = null;
  let position = 0;
  let velocity = 0;
  let target = 0;
  let lastTime = 0;
  let onArrive: (() => void) | undefined;
  const view = scroller.ownerDocument.defaultView;
  const interrupts = ["wheel", "touchstart", "pointerdown"] as const;

  const cancel = () => {
    if (frame !== null) view?.cancelAnimationFrame(frame);
    frame = null;
    velocity = 0;
    onArrive = undefined;
    for (const type of interrupts) scroller.removeEventListener(type, cancel);
  };

  const tick = (now: number) => {
    frame = null;
    const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const dt = lastTime > 0 ? Math.min(MAX_DT_S, Math.max(0.001, (now - lastTime) / 1000)) : 1 / 60;
    lastTime = now;
    const step = stepCriticallyDampedSpring(position, Math.min(target, maxTop), velocity, dt);
    position = Math.max(0, Math.min(maxTop, step.position));
    velocity = step.velocity;
    scroller.scrollTop = position;
    if (step.settled) {
      const arrived = onArrive;
      cancel();
      arrived?.();
      return;
    }
    frame = view?.requestAnimationFrame(tick) ?? null;
  };

  const scrollTo = (top: number, arrive?: () => void) => {
    onArrive = arrive;
    target = Math.max(0, top);
    if (view === null || view.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const arrived = onArrive;
      cancel();
      scroller.scrollTop = target;
      arrived?.();
      return;
    }
    if (frame === null) {
      position = scroller.scrollTop;
      velocity = 0;
      lastTime = 0;
      for (const type of interrupts) scroller.addEventListener(type, cancel, { passive: true });
      frame = view.requestAnimationFrame(tick);
    }
  };

  return {
    scrollTo,
    cancel,
    /** Where the scroller is headed, or where it is when nothing is moving it. */
    targetTop: () => (frame === null ? scroller.scrollTop : target),
  };
}
