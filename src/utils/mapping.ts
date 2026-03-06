import { PerspectiveCamera, Vector3 } from 'three';
import type { PalmPoint } from '../types';
import { clamp, distance3 } from './math';
import { computeVideoCoverTransform, mapNormalizedToViewport } from './videoMapping';

const projected = new Vector3();
const direction = new Vector3();
const world = new Vector3();

export const mapPalmToWorld = (
  palm: PalmPoint,
  camera: PerspectiveCamera,
  video: HTMLVideoElement,
  viewportWidth: number,
  viewportHeight: number,
  planeZ = 0,
  mirrorX = true,
): PalmPoint => {
  const transform = computeVideoCoverTransform(video, viewportWidth, viewportHeight);
  const viewportPoint = mapNormalizedToViewport(palm.x, palm.y, transform, mirrorX);
  const ndcX = (viewportPoint.x / transform.viewportWidth) * 2 - 1;
  const ndcY = -((viewportPoint.y / transform.viewportHeight) * 2 - 1);

  projected.set(ndcX, ndcY, 0.5).unproject(camera);
  direction.copy(projected).sub(camera.position).normalize();

  const denominator = direction.z === 0 ? Number.EPSILON : direction.z;
  const distance = (planeZ - camera.position.z) / denominator;

  world.copy(camera.position).addScaledVector(direction, distance);
  const depthOffset = clamp(-palm.z * 2, -1.25, 1.25);

  return {
    x: world.x,
    y: world.y,
    z: planeZ + depthOffset,
  };
};

export const stabilizePalmWorldPoint = (
  next: PalmPoint,
  previous: PalmPoint | null,
  maxJump = 1.35,
): PalmPoint => {
  if (!previous) {
    return next;
  }

  const jump = distance3(next, previous);
  if (jump <= maxJump) {
    return next;
  }
  if (jump > maxJump * 3) {
    return previous;
  }

  const blend = clamp(maxJump / jump, 0.1, 0.45);
  return {
    x: previous.x + (next.x - previous.x) * blend,
    y: previous.y + (next.y - previous.y) * blend,
    z: previous.z + (next.z - previous.z) * blend,
  };
};
