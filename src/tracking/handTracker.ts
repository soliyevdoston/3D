import type { HandednessLabel, Landmark3D, TrackingFrame, TrackedHand } from '../types';
import { computePalmCenter } from '../utils/math';
import { computeVideoCoverTransform, mapNormalizedToViewport } from '../utils/videoMapping';
import { LandmarkSmoother } from './filters';

type MediapipeResults = import('@mediapipe/hands').Results;
type MediapipeHands = import('@mediapipe/hands').Hands;
type LandmarkConnectionArray = import('@mediapipe/hands').LandmarkConnectionArray;

interface HandTrackerOptions {
  detectionFps?: number;
  minDetectionConfidence?: number;
  minTrackingConfidence?: number;
}

type HandTrackerErrorCode = 'ASSET_LOAD_FAILED' | 'INIT_FAILED';

export class HandTrackerInitError extends Error {
  public constructor(
    message: string,
    public readonly code: HandTrackerErrorCode,
  ) {
    super(message);
    this.name = 'HandTrackerInitError';
  }
}

const DEFAULT_OPTIONS: Required<HandTrackerOptions> = {
  detectionFps: 28,
  minDetectionConfidence: 0.7,
  minTrackingConfidence: 0.55,
};

interface HandDetection {
  index: number;
  handedness: HandednessLabel;
  score: number;
  rawLandmarks: Landmark3D[];
  worldLandmarks: Landmark3D[];
  palm: Landmark3D;
}

interface HandTrackState {
  id: string;
  handedness: HandednessLabel;
  palm: Landmark3D;
  lastSeenMs: number;
}

const TRACK_TIMEOUT_MS = 900;
const MAX_MATCH_DISTANCE = 0.38;

export class HandTracker {
  private readonly options: Required<HandTrackerOptions>;

  private hands: MediapipeHands | null = null;

  private handConnections: LandmarkConnectionArray = [];

  private readonly smootherByKey = new Map<string, LandmarkSmoother>();

  private latestFrame: TrackingFrame = { timestamp: 0, hands: [] };

  private running = false;

  private lastDetectionMs = 0;

  private inFlight = false;

  private rafId: number | null = null;

  private initialized = false;

  private debugEnabled = false;

  private sessionToken = 0;

  private inFlightToken = 0;

  private readonly trackById = new Map<string, HandTrackState>();

  private detectionFrames = 0;

  private detectionSampleStartMs = performance.now();

  private detectionFps = 0;

  private lastInferenceMs = 0;

  public constructor(
    private readonly video: HTMLVideoElement,
    private readonly debugCanvas: HTMLCanvasElement,
    options: HandTrackerOptions = {},
  ) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  public async start(): Promise<void> {
    if (this.running) {
      return;
    }

    this.sessionToken += 1;
    this.lastDetectionMs = 0;
    this.detectionFrames = 0;
    this.detectionSampleStartMs = performance.now();
    await this.ensureHandsCreated();
    if (!this.initialized) {
      try {
        await this.hands?.initialize();
        this.initialized = true;
      } catch (error) {
        throw this.normalizeInitError(error);
      }
    }

    this.running = true;
    this.loop();
  }

  public stop(): void {
    this.running = false;
    this.sessionToken += 1;
    this.inFlightToken = this.sessionToken;
    this.trackById.clear();
    this.detectionFrames = 0;
    this.detectionFps = 0;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.latestFrame = { timestamp: performance.now(), hands: [] };
    this.clearDebug();
  }

  public getLatestFrame(): TrackingFrame {
    return this.latestFrame;
  }

  public setDebugEnabled(enabled: boolean): void {
    this.debugEnabled = enabled;
    if (!enabled) {
      this.clearDebug();
    }
  }

  public async dispose(): Promise<void> {
    this.stop();
    if (this.hands) {
      await this.hands.close();
      this.hands = null;
    }
  }

  public getTelemetry(): { detectionFps: number; lastInferenceMs: number } {
    return {
      detectionFps: this.detectionFps,
      lastInferenceMs: this.lastInferenceMs,
    };
  }

  private loop = (): void => {
    if (!this.running) {
      return;
    }

    const now = performance.now();
    const interval = 1000 / this.options.detectionFps;
    const canSendFrame =
      now - this.lastDetectionMs >= interval &&
      !this.inFlight &&
      this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;

    if (canSendFrame) {
      this.lastDetectionMs = now;
      this.inFlight = true;
      const sendToken = this.sessionToken;
      this.inFlightToken = sendToken;
      const sendStartedMs = performance.now();
      const hands = this.hands;
      if (!hands) {
        this.inFlight = false;
        return;
      }
      hands
        .send({ image: this.video })
        .catch(() => {
          this.latestFrame = { timestamp: performance.now(), hands: [] };
        })
        .finally(() => {
          this.lastInferenceMs = performance.now() - sendStartedMs;
          this.inFlight = false;
        });
    }

    this.rafId = window.requestAnimationFrame(this.loop);
  };

  private handleResults(results: MediapipeResults): void {
    if (!this.running || this.inFlightToken !== this.sessionToken) {
      return;
    }

    const timestamp = performance.now();
    const normalizedHands = results.multiHandLandmarks ?? [];
    const worldHands = results.multiHandWorldLandmarks ?? [];
    const handednessList = results.multiHandedness ?? [];
    const detections: HandDetection[] = new Array(normalizedHands.length);

    for (let index = 0; index < normalizedHands.length; index += 1) {
      const handednessInfo = handednessList[index];
      const handedness: HandednessLabel = handednessInfo?.label === 'Left' ? 'Left' : 'Right';
      const score = handednessInfo?.score ?? 0;
      const rawLandmarks = normalizedHands[index] as Landmark3D[];
      const worldLandmarks = (worldHands[index] as Landmark3D[] | undefined) ?? rawLandmarks;

      detections[index] = {
        index,
        handedness,
        score,
        rawLandmarks,
        worldLandmarks,
        palm: computePalmCenter(rawLandmarks),
      };
    }

    const stableIds = this.assignStableTrackIds(detections, timestamp);
    const hands: TrackedHand[] = new Array(detections.length);
    for (let detectionIndex = 0; detectionIndex < detections.length; detectionIndex += 1) {
      const detection = detections[detectionIndex];
      const handId = stableIds[detectionIndex];
      const smoother = this.getSmoother(handId);
      const landmarks = smoother.filter(detection.rawLandmarks, timestamp);
      const palm = computePalmCenter(landmarks);

      hands[detectionIndex] = {
        id: handId,
        index: detection.index,
        handedness: detection.handedness,
        score: detection.score,
        landmarks,
        worldLandmarks: detection.worldLandmarks,
        palm,
      };
    }

    hands.sort((a, b) => b.score - a.score);
    this.latestFrame = { timestamp, hands };
    this.updateDetectionTelemetry(timestamp);

    if (this.debugEnabled) {
      this.drawDebug(results, hands);
    } else {
      this.clearDebug();
    }
  }

  private getSmoother(key: string): LandmarkSmoother {
    const existing = this.smootherByKey.get(key);
    if (existing) {
      return existing;
    }
    const smoother = new LandmarkSmoother();
    this.smootherByKey.set(key, smoother);
    return smoother;
  }

  private assignStableTrackIds(detections: HandDetection[], timestamp: number): string[] {
    this.pruneStaleTracks(timestamp);

    const stableIds = new Array<string>(detections.length);
    const detectionIndices = new Set<number>(detections.map((detection) => detection.index));
    const activeTrackIds = new Set<string>(this.trackById.keys());

    while (detectionIndices.size > 0 && activeTrackIds.size > 0) {
      let bestDetectionIndex = -1;
      let bestTrackId = '';
      let bestDistance = Number.MAX_VALUE;

      for (const detectionIndex of detectionIndices) {
        const detection = detections[detectionIndex];
        for (const trackId of activeTrackIds) {
          const track = this.trackById.get(trackId);
          if (!track) {
            continue;
          }
          let distance = Math.hypot(
            detection.palm.x - track.palm.x,
            detection.palm.y - track.palm.y,
            (detection.palm.z - track.palm.z) * 0.6,
          );
          if (track.handedness !== detection.handedness) {
            distance += 0.05;
          }
          if (distance < bestDistance) {
            bestDistance = distance;
            bestDetectionIndex = detectionIndex;
            bestTrackId = trackId;
          }
        }
      }

      if (bestDetectionIndex < 0 || bestDistance > MAX_MATCH_DISTANCE) {
        break;
      }

      stableIds[bestDetectionIndex] = bestTrackId;
      detectionIndices.delete(bestDetectionIndex);
      activeTrackIds.delete(bestTrackId);
    }

    for (const remainingDetectionIndex of detectionIndices) {
      stableIds[remainingDetectionIndex] = this.allocateTrackId();
    }

    for (let index = 0; index < detections.length; index += 1) {
      const detection = detections[index];
      const id = stableIds[index];
      this.trackById.set(id, {
        id,
        handedness: detection.handedness,
        palm: detection.palm,
        lastSeenMs: timestamp,
      });
    }

    return stableIds;
  }

  private allocateTrackId(): string {
    if (!this.trackById.has('H0')) {
      return 'H0';
    }
    if (!this.trackById.has('H1')) {
      return 'H1';
    }
    return `H${this.trackById.size}`;
  }

  private pruneStaleTracks(timestamp: number): void {
    for (const [id, track] of this.trackById.entries()) {
      if (timestamp - track.lastSeenMs > TRACK_TIMEOUT_MS) {
        this.trackById.delete(id);
      }
    }
  }

  private updateDetectionTelemetry(timestamp: number): void {
    this.detectionFrames += 1;
    const elapsed = timestamp - this.detectionSampleStartMs;
    if (elapsed < 500) {
      return;
    }

    this.detectionFps = (this.detectionFrames * 1000) / elapsed;
    this.detectionFrames = 0;
    this.detectionSampleStartMs = timestamp;
  }

  private drawDebug(results: MediapipeResults, hands: TrackedHand[]): void {
    const context = this.debugCanvas.getContext('2d');
    if (!context) {
      return;
    }

    const width = this.debugCanvas.clientWidth || window.innerWidth;
    const height = this.debugCanvas.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetWidth = Math.floor(width * dpr);
    const targetHeight = Math.floor(height * dpr);
    const transform = computeVideoCoverTransform(this.video, width, height);

    if (this.debugCanvas.width !== targetWidth || this.debugCanvas.height !== targetHeight) {
      this.debugCanvas.width = targetWidth;
      this.debugCanvas.height = targetHeight;
    }

    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const landmarks = results.multiHandLandmarks ?? [];
    for (let handIndex = 0; handIndex < landmarks.length; handIndex += 1) {
      const points = landmarks[handIndex];

      context.strokeStyle = 'rgba(78, 241, 255, 0.75)';
      context.lineWidth = 1.5;
      for (let connectionIndex = 0; connectionIndex < this.handConnections.length; connectionIndex += 1) {
        const [startIndex, endIndex] = this.handConnections[connectionIndex];
        const start = points[startIndex];
        const end = points[endIndex];
        const startViewport = mapNormalizedToViewport(start.x, start.y, transform, true);
        const endViewport = mapNormalizedToViewport(end.x, end.y, transform, true);
        context.beginPath();
        context.moveTo(startViewport.x, startViewport.y);
        context.lineTo(endViewport.x, endViewport.y);
        context.stroke();
      }

      context.fillStyle = 'rgba(255, 217, 110, 0.95)';
      for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
        const point = points[pointIndex];
        const viewportPoint = mapNormalizedToViewport(point.x, point.y, transform, true);
        context.beginPath();
        context.arc(viewportPoint.x, viewportPoint.y, 2.2, 0, Math.PI * 2);
        context.fill();
      }
    }

    for (let handIndex = 0; handIndex < hands.length; handIndex += 1) {
      const palm = hands[handIndex].palm;
      const viewportPalm = mapNormalizedToViewport(palm.x, palm.y, transform, true);
      context.fillStyle = 'rgba(255, 113, 88, 0.95)';
      context.beginPath();
      context.arc(viewportPalm.x, viewportPalm.y, 6, 0, Math.PI * 2);
      context.fill();
    }
  }

  private clearDebug(): void {
    const context = this.debugCanvas.getContext('2d');
    if (!context) {
      return;
    }
    context.clearRect(0, 0, this.debugCanvas.width, this.debugCanvas.height);
  }

  private normalizeInitError(error: unknown): HandTrackerInitError {
    const rawMessage = error instanceof Error ? error.message : 'Unknown tracker initialization error.';
    const lowerMessage = rawMessage.toLowerCase();
    const assetFailure =
      lowerMessage.includes('failed to fetch') ||
      lowerMessage.includes('404') ||
      lowerMessage.includes('wasm') ||
      lowerMessage.includes('binarypb') ||
      lowerMessage.includes('model');

    if (assetFailure) {
      return new HandTrackerInitError(
        'Failed to load MediaPipe assets. Verify files under public/mediapipe/hands and reload.',
        'ASSET_LOAD_FAILED',
      );
    }
    return new HandTrackerInitError(`Hand tracker initialization failed: ${rawMessage}`, 'INIT_FAILED');
  }

  private async ensureHandsCreated(): Promise<void> {
    if (this.hands) {
      return;
    }

    const mediapipeHands = await import('@mediapipe/hands');
    const localHandsBasePath = `${import.meta.env.BASE_URL}mediapipe/hands/`;
    this.hands = new mediapipeHands.Hands({
      locateFile: (file) => `${localHandsBasePath}${file}`,
    });
    this.hands.setOptions({
      selfieMode: false,
      maxNumHands: 2,
      modelComplexity: 1,
      minDetectionConfidence: this.options.minDetectionConfidence,
      minTrackingConfidence: this.options.minTrackingConfidence,
    });
    this.hands.onResults((results) => this.handleResults(results));
    this.handConnections = mediapipeHands.HAND_CONNECTIONS;
  }
}

export const getHandTrackerErrorMessage = (error: unknown): string => {
  if (error instanceof HandTrackerInitError) {
    return error.message;
  }
  if (error instanceof Error) {
    return `Hand tracker error: ${error.message}`;
  }
  return 'Hand tracker failed to start.';
};
