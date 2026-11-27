// Angles are unwrapped across a transition so its caller can choose the arc.
export interface CameraPose {
  cx: number;
  cy: number;
  z: number;
  angle: number;
}

export function interpolateCamera(from: CameraPose, to: CameraPose, progress: number): CameraPose {
  if (progress <= 0) return from;
  if (progress >= 1) return to;
  const t = progress ** 3 * (10 + progress * (-15 + 6 * progress));
  const logRatio = Math.log(to.z / from.z);
  // Integrate inverse zoom to distribute the pan by distance on screen.
  const pan = Math.abs(logRatio) < 1e-9 ? t : Math.expm1(-logRatio * t) / Math.expm1(-logRatio);
  return {
    cx: from.cx + (to.cx - from.cx) * pan,
    cy: from.cy + (to.cy - from.cy) * pan,
    z: from.z * Math.exp(logRatio * t),
    angle: from.angle + (to.angle - from.angle) * t,
  };
}
