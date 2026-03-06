export type HandednessLabel = 'Left' | 'Right';

export interface Landmark3D {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export type HandLandmarks = Landmark3D[];

export interface PalmPoint {
  x: number;
  y: number;
  z: number;
}

export enum GestureType {
  UNKNOWN = 'UNKNOWN',
  OPEN = 'OPEN',
  FIST = 'FIST',
  PINCH = 'PINCH',
}

export interface TrackedHand {
  id: string;
  index: number;
  handedness: HandednessLabel;
  score: number;
  landmarks: HandLandmarks;
  worldLandmarks: HandLandmarks;
  palm: PalmPoint;
}

export interface TrackingFrame {
  timestamp: number;
  hands: TrackedHand[];
}

export interface GestureMetrics {
  fistScore: number;
  openScore: number;
  pinchScore: number;
  avgTipToPalm: number;
  pinchDistance: number;
  extendedCount: number;
  curledCount: number;
}

export interface HandGestureState {
  handId: string;
  handedness: HandednessLabel;
  score: number;
  gesture: GestureType;
  palm: PalmPoint;
  metrics: GestureMetrics;
}

export interface GestureFrame {
  timestamp: number;
  hands: HandGestureState[];
  twoHandActive: boolean;
  primaryHand: HandGestureState | null;
  secondaryHand: HandGestureState | null;
}

export type EnergySphereMode = 'idle' | 'forming' | 'active' | 'releasing';

export interface EnergySphereInput {
  fistActive: boolean;
  primaryPalm: PalmPoint | null;
  secondaryPalm: PalmPoint | null;
  twoHandActive: boolean;
  secondaryPinchDistance: number | null;
}

export interface EnergySphereState {
  mode: EnergySphereMode;
  center: PalmPoint;
  radius: number;
  pulse: number;
  turbulence: number;
  orbitSpeed: number;
  strength: number;
  formedRatio: number;
}
