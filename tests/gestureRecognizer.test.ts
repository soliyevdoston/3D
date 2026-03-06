import { describe, expect, it } from 'vitest';
import { GestureType, type HandLandmarks, type TrackingFrame } from '../src/types';
import { GestureRecognizer } from '../src/tracking/gestureRecognizer';
import { computePalmCenter } from '../src/utils/math';

const createBaseHand = (): HandLandmarks => {
  const landmarks: HandLandmarks = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.6, z: 0 }));
  landmarks[0] = { x: 0.5, y: 0.8, z: 0 };
  landmarks[1] = { x: 0.4, y: 0.72, z: 0 };
  landmarks[2] = { x: 0.36, y: 0.66, z: 0 };
  landmarks[3] = { x: 0.31, y: 0.6, z: 0 };
  landmarks[5] = { x: 0.42, y: 0.58, z: 0 };
  landmarks[6] = { x: 0.43, y: 0.45, z: 0 };
  landmarks[7] = { x: 0.43, y: 0.37, z: 0 };
  landmarks[9] = { x: 0.5, y: 0.55, z: 0 };
  landmarks[10] = { x: 0.5, y: 0.42, z: 0 };
  landmarks[11] = { x: 0.5, y: 0.35, z: 0 };
  landmarks[13] = { x: 0.58, y: 0.58, z: 0 };
  landmarks[14] = { x: 0.57, y: 0.45, z: 0 };
  landmarks[15] = { x: 0.57, y: 0.37, z: 0 };
  landmarks[17] = { x: 0.66, y: 0.63, z: 0 };
  landmarks[18] = { x: 0.63, y: 0.52, z: 0 };
  landmarks[19] = { x: 0.63, y: 0.44, z: 0 };
  return landmarks;
};

const createOpenHand = (): HandLandmarks => {
  const landmarks = createBaseHand();
  landmarks[4] = { x: 0.26, y: 0.53, z: 0 };
  landmarks[8] = { x: 0.42, y: 0.3, z: 0 };
  landmarks[12] = { x: 0.5, y: 0.27, z: 0 };
  landmarks[16] = { x: 0.58, y: 0.3, z: 0 };
  landmarks[20] = { x: 0.66, y: 0.37, z: 0 };
  return landmarks;
};

const createFistHand = (): HandLandmarks => {
  const landmarks = createBaseHand();
  landmarks[4] = { x: 0.34, y: 0.7, z: 0 };
  landmarks[8] = { x: 0.48, y: 0.65, z: 0 };
  landmarks[12] = { x: 0.5, y: 0.66, z: 0 };
  landmarks[16] = { x: 0.53, y: 0.66, z: 0 };
  landmarks[20] = { x: 0.56, y: 0.67, z: 0 };
  return landmarks;
};

const createPinchHand = (): HandLandmarks => {
  const landmarks = createOpenHand();
  landmarks[4] = { x: 0.45, y: 0.43, z: 0 };
  landmarks[8] = { x: 0.46, y: 0.43, z: 0 };
  return landmarks;
};

const createTightFistHand = (): HandLandmarks => {
  const landmarks = createFistHand();
  landmarks[4] = { x: 0.46, y: 0.63, z: 0 };
  landmarks[8] = { x: 0.47, y: 0.64, z: 0 };
  return landmarks;
};

const frameFromHand = (landmarks: HandLandmarks, timestamp: number): TrackingFrame => ({
  timestamp,
  hands: [
    {
      id: 'H0',
      index: 0,
      handedness: 'Right',
      score: 0.99,
      landmarks,
      worldLandmarks: landmarks,
      palm: computePalmCenter(landmarks),
    },
  ],
});

const runGestureFrames = (
  recognizer: GestureRecognizer,
  landmarks: HandLandmarks,
  startTimestamp: number,
): GestureType => {
  let gesture = GestureType.UNKNOWN;
  for (let frame = 0; frame < 12; frame += 1) {
    const now = startTimestamp + frame * 20;
    const result = recognizer.update(frameFromHand(landmarks, now), now);
    gesture = result.hands[0]?.gesture ?? GestureType.UNKNOWN;
  }
  return gesture;
};

describe('GestureRecognizer thresholds', () => {
  it('detects stable fist', () => {
    const recognizer = new GestureRecognizer();
    const gesture = runGestureFrames(recognizer, createFistHand(), 1000);
    expect(gesture).toBe(GestureType.FIST);
  });

  it('detects stable open hand', () => {
    const recognizer = new GestureRecognizer();
    const gesture = runGestureFrames(recognizer, createOpenHand(), 2000);
    expect(gesture).toBe(GestureType.OPEN);
  });

  it('detects pinch', () => {
    const recognizer = new GestureRecognizer();
    const gesture = runGestureFrames(recognizer, createPinchHand(), 3000);
    expect(gesture).toBe(GestureType.PINCH);
  });

  it('keeps tight fist from flipping to pinch', () => {
    const recognizer = new GestureRecognizer();
    const gesture = runGestureFrames(recognizer, createTightFistHand(), 4000);
    expect(gesture).toBe(GestureType.FIST);
  });
});
