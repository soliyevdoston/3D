import type {
  GestureFrame,
  GestureMetrics,
  GestureType,
  HandGestureState,
  HandLandmarks,
  TrackingFrame,
} from '../types';
import { GestureType as Gesture } from '../types';
import { EmaFilter } from './filters';
import { clamp, computePalmCenter, distanceLm } from '../utils/math';

interface HandGestureMemory {
  stableGesture: GestureType;
  candidateGesture: GestureType;
  candidateSinceMs: number;
  lastSeenMs: number;
  fistEma: EmaFilter;
  openEma: EmaFilter;
  pinchEma: EmaFilter;
}

const TIP_INDICES = [4, 8, 12, 16, 20] as const;
const MCP_INDICES = [2, 5, 9, 13, 17] as const;
const PIP_INDICES = [3, 6, 10, 14, 18] as const;
const MIN_GESTURE_HOLD_MS = 150;
const STALE_MEMORY_MS = 800;

export class GestureRecognizer {
  private readonly memoryByHand = new Map<string, HandGestureMemory>();

  private twoHandActive = false;

  private twoHandCandidate = false;

  private twoHandCandidateSinceMs = 0;

  public update(frame: TrackingFrame, nowMs: number): GestureFrame {
    const seen = new Set<string>();
    const handStates: HandGestureState[] = [];

    for (let index = 0; index < frame.hands.length; index += 1) {
      const hand = frame.hands[index];
      const handId = hand.id;
      seen.add(handId);

      const memory = this.getMemory(handId, nowMs);
      memory.lastSeenMs = nowMs;

      const metrics = this.computeMetrics(hand.landmarks);
      const smoothedMetrics: GestureMetrics = {
        ...metrics,
        fistScore: memory.fistEma.next(metrics.fistScore),
        openScore: memory.openEma.next(metrics.openScore),
        pinchScore: memory.pinchEma.next(metrics.pinchScore),
      };

      const candidate = this.pickGesture(smoothedMetrics, memory.stableGesture);
      memory.stableGesture = this.updateStableGesture(memory, candidate, nowMs);

      handStates.push({
        handId,
        handedness: hand.handedness,
        score: hand.score,
        gesture: memory.stableGesture,
        palm: hand.palm,
        metrics: smoothedMetrics,
      });
    }

    this.pruneStaleMemory(seen, nowMs);

    handStates.sort((a, b) => b.score - a.score);
    const twoHandCandidate = handStates.length >= 2 && handStates[0].score > 0.55 && handStates[1].score > 0.55;
    const twoHandActive = this.updateTwoHandState(twoHandCandidate, nowMs);

    const primaryHand = handStates.length > 0 ? handStates[0] : null;
    const secondaryHand = handStates.length > 1 ? handStates[1] : null;

    return {
      timestamp: nowMs,
      hands: handStates,
      twoHandActive,
      primaryHand,
      secondaryHand,
    };
  }

  private getMemory(handId: string, nowMs: number): HandGestureMemory {
    const existing = this.memoryByHand.get(handId);
    if (existing) {
      return existing;
    }

    const memory: HandGestureMemory = {
      stableGesture: Gesture.UNKNOWN,
      candidateGesture: Gesture.UNKNOWN,
      candidateSinceMs: nowMs,
      lastSeenMs: nowMs,
      fistEma: new EmaFilter(0.35),
      openEma: new EmaFilter(0.35),
      pinchEma: new EmaFilter(0.32),
    };
    this.memoryByHand.set(handId, memory);
    return memory;
  }

  private updateStableGesture(
    memory: HandGestureMemory,
    candidate: GestureType,
    nowMs: number,
  ): GestureType {
    if (candidate === memory.stableGesture) {
      memory.candidateGesture = candidate;
      memory.candidateSinceMs = nowMs;
      return memory.stableGesture;
    }

    if (candidate !== memory.candidateGesture) {
      memory.candidateGesture = candidate;
      memory.candidateSinceMs = nowMs;
      return memory.stableGesture;
    }

    if (nowMs - memory.candidateSinceMs >= MIN_GESTURE_HOLD_MS) {
      memory.stableGesture = candidate;
    }
    return memory.stableGesture;
  }

  private updateTwoHandState(candidate: boolean, nowMs: number): boolean {
    if (candidate !== this.twoHandCandidate) {
      this.twoHandCandidate = candidate;
      this.twoHandCandidateSinceMs = nowMs;
      return this.twoHandActive;
    }

    const hold = candidate ? 150 : 220;
    if (nowMs - this.twoHandCandidateSinceMs >= hold) {
      this.twoHandActive = candidate;
    }
    return this.twoHandActive;
  }

  private pruneStaleMemory(seen: Set<string>, nowMs: number): void {
    for (const [key, memory] of this.memoryByHand.entries()) {
      if (seen.has(key)) {
        continue;
      }
      if (nowMs - memory.lastSeenMs > STALE_MEMORY_MS) {
        this.memoryByHand.delete(key);
      }
    }
  }

  private pickGesture(metrics: GestureMetrics, currentGesture: GestureType): GestureType {
    const pinchThreshold = currentGesture === Gesture.PINCH ? 0.56 : 0.72;
    const fistThreshold = currentGesture === Gesture.FIST ? 0.52 : 0.72;
    const openThreshold = currentGesture === Gesture.OPEN ? 0.55 : 0.74;
    const pinchDetected = metrics.pinchScore >= pinchThreshold;
    const fistDetected = metrics.fistScore >= fistThreshold;
    const pinchLooksLikeFist =
      metrics.curledCount >= 4 &&
      metrics.fistScore >= Math.max(0.62, fistThreshold - 0.08) &&
      metrics.openScore < 0.45;

    if (fistDetected && pinchDetected && pinchLooksLikeFist) {
      return Gesture.FIST;
    }
    if (pinchDetected) {
      return Gesture.PINCH;
    }
    if (fistDetected) {
      return Gesture.FIST;
    }
    if (metrics.openScore >= openThreshold) {
      return Gesture.OPEN;
    }
    return Gesture.UNKNOWN;
  }

  private computeMetrics(landmarks: HandLandmarks): GestureMetrics {
    const palm = computePalmCenter(landmarks);
    const palmScale = Math.max(
      0.03,
      (distanceLm(landmarks, 0, 9) + distanceLm(landmarks, 5, 17) + distanceLm(landmarks, 0, 5)) / 3,
    );

    let tipDistanceSum = 0;
    let curledCount = 0;
    let extendedCount = 0;

    for (let index = 0; index < TIP_INDICES.length; index += 1) {
      const tip = landmarks[TIP_INDICES[index]];
      const mcp = landmarks[MCP_INDICES[index]];
      const pip = landmarks[PIP_INDICES[index]];

      const tipToPalm = Math.hypot(tip.x - palm.x, tip.y - palm.y, tip.z - palm.z) / palmScale;
      const tipToMcp = Math.hypot(tip.x - mcp.x, tip.y - mcp.y, tip.z - mcp.z) / palmScale;
      const pipToMcp = Math.hypot(pip.x - mcp.x, pip.y - mcp.y, pip.z - mcp.z) / palmScale;

      tipDistanceSum += tipToPalm;
      if (tipToPalm < 0.66 && tipToMcp < 1.12) {
        curledCount += 1;
      }
      if (tipToMcp > pipToMcp * 1.22 && tipToPalm > 0.85) {
        extendedCount += 1;
      }
    }

    const avgTipToPalm = tipDistanceSum / TIP_INDICES.length;
    const pinchDistance = distanceLm(landmarks, 4, 8) / palmScale;

    const fistScore = clamp(
      (curledCount / TIP_INDICES.length) * 0.7 + clamp((0.95 - avgTipToPalm) / 0.55, 0, 1) * 0.3,
      0,
      1,
    );
    const openScore = clamp(
      (extendedCount / TIP_INDICES.length) * 0.75 + clamp((avgTipToPalm - 0.85) / 0.75, 0, 1) * 0.25,
      0,
      1,
    );
    const pinchScore = clamp((0.46 - pinchDistance) / 0.34, 0, 1);

    return {
      fistScore,
      openScore,
      pinchScore,
      avgTipToPalm,
      pinchDistance,
      extendedCount,
      curledCount,
    };
  }
}
