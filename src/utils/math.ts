import type { HandLandmarks, PalmPoint } from '../types';

const PALM_INDICES = [0, 5, 9, 13, 17] as const;

export const clamp = (value: number, min: number, max: number): number => {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
};

export const lerp = (from: number, to: number, t: number): number => from + (to - from) * t;

export const lerpExp = (current: number, target: number, dt: number, lambda: number): number => {
  const t = 1 - Math.exp(-lambda * dt);
  return lerp(current, target, t);
};

export const distance3 = (a: PalmPoint, b: PalmPoint): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export const distanceLm = (
  landmarks: HandLandmarks,
  firstIndex: number,
  secondIndex: number,
): number => {
  const a = landmarks[firstIndex];
  const b = landmarks[secondIndex];
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
};

export const computePalmCenter = (landmarks: HandLandmarks): PalmPoint => {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < PALM_INDICES.length; index += 1) {
    const point = landmarks[PALM_INDICES[index]];
    x += point.x;
    y += point.y;
    z += point.z;
  }
  const inv = 1 / PALM_INDICES.length;
  return { x: x * inv, y: y * inv, z: z * inv };
};

export const fibonacciSpherePoints = (count: number): Float32Array => {
  const points = new Float32Array(count * 3);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < count; i += 1) {
    const t = i + 0.5;
    const y = 1 - (2 * t) / count;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * t;
    const x = Math.cos(theta) * radius;
    const z = Math.sin(theta) * radius;
    const base = i * 3;
    points[base] = x;
    points[base + 1] = y;
    points[base + 2] = z;
  }
  return points;
};
