import { clamp } from './math';

export interface VideoCoverTransform {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly scale: number;
  readonly renderedWidth: number;
  readonly renderedHeight: number;
  readonly cropX: number;
  readonly cropY: number;
}

export interface ViewportPoint {
  x: number;
  y: number;
}

const DEFAULT_SOURCE_WIDTH = 1280;
const DEFAULT_SOURCE_HEIGHT = 720;

export const computeVideoCoverTransform = (
  video: HTMLVideoElement,
  viewportWidth: number,
  viewportHeight: number,
): VideoCoverTransform => {
  const safeViewportWidth = Math.max(1, viewportWidth);
  const safeViewportHeight = Math.max(1, viewportHeight);
  const sourceWidth = Math.max(1, video.videoWidth || DEFAULT_SOURCE_WIDTH);
  const sourceHeight = Math.max(1, video.videoHeight || DEFAULT_SOURCE_HEIGHT);
  const scale = Math.max(safeViewportWidth / sourceWidth, safeViewportHeight / sourceHeight);
  const renderedWidth = sourceWidth * scale;
  const renderedHeight = sourceHeight * scale;
  const cropX = (renderedWidth - safeViewportWidth) * 0.5;
  const cropY = (renderedHeight - safeViewportHeight) * 0.5;

  return {
    viewportWidth: safeViewportWidth,
    viewportHeight: safeViewportHeight,
    sourceWidth,
    sourceHeight,
    scale,
    renderedWidth,
    renderedHeight,
    cropX,
    cropY,
  };
};

export const mapNormalizedToViewport = (
  normalizedX: number,
  normalizedY: number,
  transform: VideoCoverTransform,
  mirrorX: boolean,
): ViewportPoint => {
  const safeX = clamp(normalizedX, 0, 1);
  const safeY = clamp(normalizedY, 0, 1);
  const sourceX = safeX * transform.renderedWidth - transform.cropX;
  const sourceY = safeY * transform.renderedHeight - transform.cropY;
  const mirroredX = mirrorX ? transform.viewportWidth - sourceX : sourceX;

  return {
    x: mirroredX,
    y: sourceY,
  };
};

export const mapViewportToNormalized = (
  x: number,
  y: number,
  transform: VideoCoverTransform,
  mirrorX: boolean,
): ViewportPoint => {
  const localX = clamp(x, 0, transform.viewportWidth);
  const localY = clamp(y, 0, transform.viewportHeight);
  const unmirroredX = mirrorX ? transform.viewportWidth - localX : localX;
  const normalizedX = clamp((unmirroredX + transform.cropX) / transform.renderedWidth, 0, 1);
  const normalizedY = clamp((localY + transform.cropY) / transform.renderedHeight, 0, 1);
  return { x: normalizedX, y: normalizedY };
};
