import type { HandLandmarks } from '../types';

class LowPassFilter {
  private initialized = false;

  private previous = 0;

  public filter(value: number, alpha: number): number {
    if (!this.initialized) {
      this.initialized = true;
      this.previous = value;
      return value;
    }
    this.previous = alpha * value + (1 - alpha) * this.previous;
    return this.previous;
  }
}

export class OneEuroFilter {
  private readonly xFilter = new LowPassFilter();

  private readonly dxFilter = new LowPassFilter();

  private previousTimestampSeconds = 0;

  private previousValue = 0;

  private initialized = false;

  public constructor(
    private frequency = 60,
    private minCutoff = 1.5,
    private beta = 0.04,
    private dCutoff = 1,
  ) {}

  public filter(value: number, timestampMs: number): number {
    const timestampSeconds = timestampMs / 1000;
    const hadPrevious = this.initialized;

    if (hadPrevious) {
      const deltaSeconds = Math.max(timestampSeconds - this.previousTimestampSeconds, 1 / 240);
      this.frequency = 1 / deltaSeconds;
    } else {
      this.initialized = true;
    }

    const dValue = hadPrevious ? (value - this.previousValue) * this.frequency : 0;
    const edValue = this.dxFilter.filter(dValue, this.alpha(this.dCutoff));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    const filteredValue = this.xFilter.filter(value, this.alpha(cutoff));

    this.previousValue = filteredValue;
    this.previousTimestampSeconds = timestampSeconds;
    return filteredValue;
  }

  private alpha(cutoff: number): number {
    const tau = 1 / (2 * Math.PI * cutoff);
    const te = 1 / this.frequency;
    return 1 / (1 + tau / te);
  }
}

export class LandmarkSmoother {
  private readonly xFilters: OneEuroFilter[] = [];

  private readonly yFilters: OneEuroFilter[] = [];

  private readonly zFilters: OneEuroFilter[] = [];

  public filter(landmarks: HandLandmarks, timestampMs: number): HandLandmarks {
    this.ensureFilterCount(landmarks.length);
    const smoothed: HandLandmarks = new Array(landmarks.length);
    for (let i = 0; i < landmarks.length; i += 1) {
      const point = landmarks[i];
      smoothed[i] = {
        x: this.xFilters[i].filter(point.x, timestampMs),
        y: this.yFilters[i].filter(point.y, timestampMs),
        z: this.zFilters[i].filter(point.z, timestampMs),
      };
    }
    return smoothed;
  }

  private ensureFilterCount(count: number): void {
    while (this.xFilters.length < count) {
      this.xFilters.push(new OneEuroFilter(60, 1.4, 0.03));
      this.yFilters.push(new OneEuroFilter(60, 1.4, 0.03));
      this.zFilters.push(new OneEuroFilter(60, 1.8, 0.02));
    }
  }
}

export class EmaFilter {
  private initialized = false;

  private value = 0;

  public constructor(private readonly alpha: number) {}

  public next(sample: number): number {
    if (!this.initialized) {
      this.initialized = true;
      this.value = sample;
      return sample;
    }
    this.value = this.alpha * sample + (1 - this.alpha) * this.value;
    return this.value;
  }
}
