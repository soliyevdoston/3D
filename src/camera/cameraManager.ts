type CameraErrorCode =
  | 'UNSUPPORTED_API'
  | 'PERMISSION_DENIED'
  | 'NO_DEVICE'
  | 'DEVICE_BUSY'
  | 'CONSTRAINT_UNSUPPORTED'
  | 'VIDEO_PLAYBACK_FAILED'
  | 'UNKNOWN';

export class CameraAccessError extends Error {
  public constructor(
    public readonly code: CameraErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'CameraAccessError';
  }
}

export class CameraManager {
  private stream: MediaStream | null = null;

  private running = false;

  public constructor(private readonly videoElement: HTMLVideoElement) {}

  public async start(): Promise<void> {
    if (this.running) {
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new CameraAccessError('UNSUPPORTED_API', 'Camera API is not available in this browser.');
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 30, max: 60 },
        },
      });
    } catch (error) {
      throw normalizeCameraError(error);
    }

    this.videoElement.srcObject = this.stream;
    this.videoElement.muted = true;
    this.videoElement.playsInline = true;
    this.videoElement.autoplay = true;
    try {
      await this.videoElement.play();
    } catch {
      this.stop();
      throw new CameraAccessError('VIDEO_PLAYBACK_FAILED', 'Unable to start camera playback.');
    }
    this.running = true;
  }

  public stop(): void {
    if (!this.stream) {
      this.running = false;
      this.videoElement.srcObject = null;
      return;
    }

    this.stream.getTracks().forEach((track) => track.stop());
    this.videoElement.pause();
    this.stream = null;
    this.videoElement.srcObject = null;
    this.running = false;
  }

  public isRunning(): boolean {
    return this.running;
  }
}

export const getCameraErrorMessage = (error: unknown): string => {
  if (error instanceof CameraAccessError) {
    switch (error.code) {
      case 'UNSUPPORTED_API':
        return 'Camera API is not available in this browser.';
      case 'PERMISSION_DENIED':
        return 'Camera permission was denied. Allow camera access and retry.';
      case 'NO_DEVICE':
        return 'No camera device was detected on this system.';
      case 'DEVICE_BUSY':
        return 'The camera is already in use by another application.';
      case 'CONSTRAINT_UNSUPPORTED':
        return 'Camera constraints were not supported by your device.';
      case 'VIDEO_PLAYBACK_FAILED':
        return 'Camera stream opened but playback failed. Retry after reloading the page.';
      default:
        return error.message;
    }
  }

  if (!(error instanceof Error)) {
    return 'Unable to access the camera. Please check browser permissions.';
  }

  if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
    return 'Camera permission was denied. Allow camera access and retry.';
  }
  if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
    return 'No camera device was detected on this system.';
  }
  if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
    return 'The camera is already in use by another application.';
  }
  if (error.name === 'OverconstrainedError') {
    return 'Camera constraints were not supported by your device.';
  }

  return `Camera error: ${error.message}`;
};

const normalizeCameraError = (error: unknown): CameraAccessError => {
  if (!(error instanceof Error)) {
    return new CameraAccessError('UNKNOWN', 'Unknown camera error.');
  }

  if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
    return new CameraAccessError('PERMISSION_DENIED', error.message);
  }
  if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
    return new CameraAccessError('NO_DEVICE', error.message);
  }
  if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
    return new CameraAccessError('DEVICE_BUSY', error.message);
  }
  if (error.name === 'OverconstrainedError') {
    return new CameraAccessError('CONSTRAINT_UNSUPPORTED', error.message);
  }
  return new CameraAccessError('UNKNOWN', error.message);
};
