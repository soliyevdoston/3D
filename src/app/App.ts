import { CameraManager, getCameraErrorMessage } from '../camera/cameraManager';
import { VoiceController, getVoiceControllerErrorMessage, type VoiceSample } from '../audio/voiceController';
import { EnergySphere } from '../graphics/energySphere';
import { ParticleSystem } from '../graphics/particleSystem';
import { SceneManager } from '../graphics/sceneManager';
import { GestureRecognizer } from '../tracking/gestureRecognizer';
import { HandTracker, getHandTrackerErrorMessage } from '../tracking/handTracker';
import {
  GestureType,
  type EnergySphereState,
  type GestureFrame,
  type HandGestureState,
  type PalmPoint,
} from '../types';
import { clamp } from '../utils/math';
import { mapPalmToWorld, stabilizePalmWorldPoint } from '../utils/mapping';

const APP_TEMPLATE = `
  <div class="app-shell">
    <video class="camera-video" playsinline muted></video>
    <canvas class="scene-canvas"></canvas>
    <canvas class="debug-canvas hidden"></canvas>

    <div class="ui-layer">
      <section class="panel controls-panel">
        <p class="consent-note">Camera runs locally in your browser; frames are not uploaded.</p>
        <button class="ui-button camera-toggle" type="button">Start Camera</button>
        <button class="ui-button voice-toggle" type="button">Voice: Off (V)</button>
        <button class="ui-button debug-toggle" type="button">Debug: Off (D)</button>
        <button class="ui-button fps-toggle" type="button">FPS: Off (F)</button>
      </section>
      <section class="panel status-panel">
        <p class="status-line camera-status">Camera: stopped</p>
        <p class="status-line voice-status">Voice: off</p>
        <p class="status-line tracking-status">Hands: 0 | Gestures: none</p>
        <p class="status-line sphere-status">Sphere: IDLE | Radius: 0.58</p>
      </section>
    </div>

    <div class="error-banner hidden"></div>
    <div class="fps-pill hidden">0 FPS</div>
  </div>
`;

type AppLifecycleState = 'IDLE' | 'STARTING' | 'RUNNING' | 'STOPPED' | 'ERROR' | 'PAUSED';
type SphereControlState = 'INACTIVE' | 'FORMING' | 'ACTIVE' | 'RELEASING';

const FIST_HOLD_MS = 180;
const OPEN_RELEASE_HOLD_MS = 180;
const LOST_RELEASE_TIMEOUT_MS = 520;

export class App {
  private readonly videoElement: HTMLVideoElement;

  private readonly sceneCanvas: HTMLCanvasElement;

  private readonly debugCanvas: HTMLCanvasElement;

  private readonly cameraButton: HTMLButtonElement;

  private readonly voiceButton: HTMLButtonElement;

  private readonly debugButton: HTMLButtonElement;

  private readonly fpsButton: HTMLButtonElement;

  private readonly cameraStatus: HTMLParagraphElement;

  private readonly voiceStatus: HTMLParagraphElement;

  private readonly trackingStatus: HTMLParagraphElement;

  private readonly sphereStatus: HTMLParagraphElement;

  private readonly errorBanner: HTMLDivElement;

  private readonly fpsPill: HTMLDivElement;

  private readonly cameraManager: CameraManager;

  private readonly handTracker: HandTracker;

  private readonly voiceController: VoiceController;

  private readonly gestureRecognizer: GestureRecognizer;

  private readonly sceneManager: SceneManager;

  private readonly particleSystem: ParticleSystem;

  private readonly energySphere: EnergySphere;

  private readonly voiceSupported: boolean;

  private debugEnabled = false;

  private fpsVisible = false;

  private lastFrameMs = performance.now();

  private fpsFrameCounter = 0;

  private fpsLastSampleMs = performance.now();

  private fpsValue = 0;

  private lastPrimaryPalmWorld: PalmPoint | null = null;

  private lastSecondaryPalmWorld: PalmPoint | null = null;

  private lifecycleState: AppLifecycleState = 'IDLE';

  private renderRafId: number | null = null;

  private shouldResumeAfterVisibilityPause = false;

  private sphereControlState: SphereControlState = 'INACTIVE';

  private activeSphereHandId: string | null = null;

  private fistHoldSinceMs: number | null = null;

  private openHoldSinceMs: number | null = null;

  private lostSinceMs: number | null = null;

  private voiceNumberTarget: number | null = null;

  private voiceNumberExpiresAtMs: number | null = null;

  public constructor(private readonly root: HTMLElement) {
    this.root.innerHTML = APP_TEMPLATE;

    this.videoElement = this.queryElement<HTMLVideoElement>('.camera-video');
    this.sceneCanvas = this.queryElement<HTMLCanvasElement>('.scene-canvas');
    this.debugCanvas = this.queryElement<HTMLCanvasElement>('.debug-canvas');
    this.cameraButton = this.queryElement<HTMLButtonElement>('.camera-toggle');
    this.voiceButton = this.queryElement<HTMLButtonElement>('.voice-toggle');
    this.debugButton = this.queryElement<HTMLButtonElement>('.debug-toggle');
    this.fpsButton = this.queryElement<HTMLButtonElement>('.fps-toggle');
    this.cameraStatus = this.queryElement<HTMLParagraphElement>('.camera-status');
    this.voiceStatus = this.queryElement<HTMLParagraphElement>('.voice-status');
    this.trackingStatus = this.queryElement<HTMLParagraphElement>('.tracking-status');
    this.sphereStatus = this.queryElement<HTMLParagraphElement>('.sphere-status');
    this.errorBanner = this.queryElement<HTMLDivElement>('.error-banner');
    this.fpsPill = this.queryElement<HTMLDivElement>('.fps-pill');

    const isMobile = window.matchMedia('(max-width: 900px)').matches;

    this.cameraManager = new CameraManager(this.videoElement);
    this.handTracker = new HandTracker(this.videoElement, this.debugCanvas, {
      detectionFps: isMobile ? 20 : 28,
    });
    this.voiceController = new VoiceController();
    this.voiceSupported = this.voiceController.isSupported();
    this.gestureRecognizer = new GestureRecognizer();
    this.sceneManager = new SceneManager(this.sceneCanvas);
    this.particleSystem = new ParticleSystem(this.sceneManager.scene, {
      particleCount: isMobile ? 5000 : 9000,
    });
    this.particleSystem.setPixelRatio(this.sceneManager.getPixelRatio());
    this.energySphere = new EnergySphere(this.sceneManager.scene);

    this.bindEvents();
    this.handleResize();
    this.startRenderLoop();
    this.configureVoiceUi();
  }

  private bindEvents(): void {
    this.cameraButton.addEventListener('click', () => {
      void this.toggleCamera();
    });

    this.voiceButton.addEventListener('click', () => {
      void this.toggleVoice();
    });

    this.debugButton.addEventListener('click', () => {
      this.setDebugEnabled(!this.debugEnabled);
    });

    this.fpsButton.addEventListener('click', () => {
      this.setFpsVisible(!this.fpsVisible);
    });

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private animate = (nowMs: number): void => {
    if (this.lifecycleState === 'PAUSED') {
      this.renderRafId = null;
      return;
    }

    const deltaSeconds = clamp((nowMs - this.lastFrameMs) / 1000, 1 / 240, 0.05);
    this.lastFrameMs = nowMs;

    const gestures = this.gestureRecognizer.update(this.handTracker.getLatestFrame(), nowMs);
    const voiceSample = this.voiceController.sample(nowMs);
    const voiceNumberCommand = this.voiceController.consumeNumberCommand();
    if (voiceNumberCommand !== null) {
      this.voiceNumberTarget = voiceNumberCommand;
      this.voiceNumberExpiresAtMs = nowMs + 5000;
    }
    if (this.voiceNumberExpiresAtMs !== null && nowMs >= this.voiceNumberExpiresAtMs) {
      this.voiceNumberTarget = null;
      this.voiceNumberExpiresAtMs = null;
    }
    if (!this.voiceController.isRunning()) {
      this.voiceNumberTarget = null;
      this.voiceNumberExpiresAtMs = null;
    }
    this.particleSystem.setVoiceNumberTarget(this.voiceNumberTarget);

    const viewportWidth = this.sceneCanvas.clientWidth || window.innerWidth;
    const viewportHeight = this.sceneCanvas.clientHeight || window.innerHeight;
    const sphereInput =
      this.voiceNumberTarget !== null
        ? {
            fistActive: false,
            primaryPalm: null,
            secondaryPalm: null,
            twoHandActive: false,
            secondaryPinchDistance: null,
          }
        : this.resolveSphereInput(gestures, nowMs, viewportWidth, viewportHeight);

    const energyState = this.energySphere.update(
      {
        fistActive: sphereInput.fistActive,
        primaryPalm: sphereInput.primaryPalm,
        secondaryPalm: sphereInput.secondaryPalm,
        twoHandActive: sphereInput.twoHandActive,
        secondaryPinchDistance: sphereInput.secondaryPinchDistance,
      },
      deltaSeconds,
      nowMs / 1000,
    );
    this.syncSphereControlState(energyState.mode);

    this.particleSystem.update(energyState, deltaSeconds, nowMs / 1000);
    this.sceneManager.render(deltaSeconds);
    this.updateStatus(gestures, energyState, voiceSample);
    const trackerTelemetry = this.handTracker.getTelemetry();
    this.updateFps(nowMs, trackerTelemetry.detectionFps, trackerTelemetry.lastInferenceMs);

    this.renderRafId = requestAnimationFrame(this.animate);
  };

  private updateStatus(
    gestures: GestureFrame,
    energyState: EnergySphereState,
    voiceSample: VoiceSample,
  ): void {
    const gestureText =
      gestures.hands.length === 0
        ? 'none'
        : gestures.hands
            .map((hand) => `${hand.handedness}:${hand.gesture}`)
            .slice(0, 2)
            .join(' | ');

    if (this.voiceSupported) {
      const transcript = this.voiceController.getLastTranscript();
      const transcriptPreview =
        transcript.length > 18 ? `${transcript.slice(0, 18)}...` : transcript;
      const numberModeText =
        this.voiceNumberTarget !== null && this.voiceNumberExpiresAtMs !== null
          ? ` | NumberMode: ${this.voiceNumberTarget} (${Math.max(
              0,
              (this.voiceNumberExpiresAtMs - performance.now()) / 1000,
            ).toFixed(1)}s)`
          : '';
      const voiceState = this.voiceController.isRunning()
        ? `Voice: listening | Level: ${voiceSample.level.toFixed(2)} | Speech: ${
            this.voiceController.isSpeechRecognitionRunning()
              ? 'on'
              : this.voiceController.hasSpeechRecognition()
                ? 'off'
                : 'n/a'
          } | Number: ${this.voiceNumberTarget ?? '-'} | Last: ${transcriptPreview}${numberModeText}`
        : 'Voice: off';
      this.voiceStatus.textContent = voiceState;
    }
    this.trackingStatus.textContent = `Hands: ${gestures.hands.length} | Gestures: ${gestureText}`;
    if (this.voiceNumberTarget !== null) {
      this.sphereStatus.textContent = `Sphere: NUMBER MODE | Target: ${this.voiceNumberTarget}`;
      return;
    }
    const sphereTriggerHand = gestures.hands.find((hand) => this.isSphereTriggerHand(hand)) ?? null;
    const triggerText = sphereTriggerHand
      ? `${sphereTriggerHand.handedness}:${sphereTriggerHand.gesture} f=${sphereTriggerHand.metrics.fistScore.toFixed(
          2,
        )}`
      : 'OFF';
    const radiusControlHand =
      gestures.hands.find((hand) => hand.handId !== this.activeSphereHandId) ?? null;
    const radiusControlText = radiusControlHand
      ? `${radiusControlHand.handedness} pinch=${radiusControlHand.metrics.pinchDistance.toFixed(2)}`
      : 'OFF';

    this.sphereStatus.textContent =
      `Sphere: ${energyState.mode.toUpperCase()} | Radius: ${energyState.radius.toFixed(2)} | ` +
      `Trigger: ${triggerText} | RadiusCtrl: ${radiusControlText} | FSM: ${this.sphereControlState}`;
  }

  private updateFps(nowMs: number, detectionFps: number, inferenceMs: number): void {
    this.fpsFrameCounter += 1;
    const elapsed = nowMs - this.fpsLastSampleMs;
    if (elapsed < 450) {
      return;
    }

    this.fpsValue = (this.fpsFrameCounter * 1000) / elapsed;
    this.fpsFrameCounter = 0;
    this.fpsLastSampleMs = nowMs;
    this.fpsPill.textContent = `${this.fpsValue.toFixed(0)} R | ${detectionFps.toFixed(
      0,
    )} T | ${inferenceMs.toFixed(1)}ms`;
  }

  private setDebugEnabled(enabled: boolean): void {
    this.debugEnabled = enabled;
    this.handTracker.setDebugEnabled(enabled);
    this.debugCanvas.classList.toggle('hidden', !enabled);
    this.debugButton.textContent = enabled ? 'Debug: On (D)' : 'Debug: Off (D)';
  }

  private setFpsVisible(enabled: boolean): void {
    this.fpsVisible = enabled;
    this.fpsPill.classList.toggle('hidden', !enabled);
    this.fpsButton.textContent = enabled ? 'FPS: On (F)' : 'FPS: Off (F)';
  }

  private configureVoiceUi(): void {
    if (this.voiceSupported) {
      return;
    }
    this.voiceButton.disabled = true;
    this.voiceButton.textContent = 'Voice: N/A';
    this.voiceStatus.textContent = 'Voice: unsupported';
  }

  private async toggleVoice(): Promise<void> {
    if (!this.voiceSupported) {
      return;
    }
    if (this.voiceController.isRunning()) {
      this.stopVoice();
      return;
    }
    await this.startVoice();
  }

  private async startVoice(): Promise<void> {
    this.voiceButton.disabled = true;
    this.voiceStatus.textContent = 'Voice: starting...';

    try {
      await this.voiceController.start();
      this.voiceButton.textContent = 'Voice: On (V)';
      this.voiceStatus.textContent = 'Voice: listening';
      this.setError('');
    } catch (error) {
      this.voiceButton.textContent = 'Voice: Off (V)';
      this.voiceStatus.textContent = 'Voice: off';
      this.setError(getVoiceControllerErrorMessage(error));
    } finally {
      this.voiceButton.disabled = false;
    }
  }

  private stopVoice(): void {
    this.voiceController.stop();
    this.voiceNumberTarget = null;
    this.voiceNumberExpiresAtMs = null;
    this.particleSystem.setVoiceNumberTarget(null);
    this.voiceButton.textContent = 'Voice: Off (V)';
    this.voiceStatus.textContent = 'Voice: off';
  }

  private handleResize = (): void => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.sceneManager.setSize(width, height);
    this.particleSystem.setPixelRatio(this.sceneManager.getPixelRatio());
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat) {
      return;
    }

    const key = event.key.toLowerCase();
    if (key === 'd') {
      this.setDebugEnabled(!this.debugEnabled);
      return;
    }
    if (key === 'f') {
      this.setFpsVisible(!this.fpsVisible);
      return;
    }
    if (key === 'v') {
      void this.toggleVoice();
    }
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden) {
      if (this.lifecycleState === 'RUNNING') {
        this.shouldResumeAfterVisibilityPause = true;
        this.lifecycleState = 'PAUSED';
        this.handTracker.stop();
        this.stopRenderLoop();
        this.cameraStatus.textContent = 'Camera: paused (tab hidden)';
      }
      return;
    }

    if (
      this.lifecycleState === 'PAUSED' &&
      this.shouldResumeAfterVisibilityPause &&
      this.cameraManager.isRunning()
    ) {
      void this.resumeAfterPause();
    }
  };

  private async toggleCamera(): Promise<void> {
    if (this.lifecycleState === 'RUNNING' || this.lifecycleState === 'PAUSED') {
      this.stopCamera();
      return;
    }
    await this.startCamera();
  }

  private async startCamera(): Promise<void> {
    if (this.lifecycleState === 'STARTING') {
      return;
    }
    this.lifecycleState = 'STARTING';
    this.cameraButton.disabled = true;
    this.setError('');
    this.cameraStatus.textContent = 'Camera: starting...';

    try {
      await this.cameraManager.start();
      try {
        await this.handTracker.start();
      } catch (error) {
        this.cameraManager.stop();
        this.lifecycleState = 'ERROR';
        this.cameraStatus.textContent = 'Camera: stopped';
        this.cameraButton.textContent = 'Start Camera';
        this.setError(getHandTrackerErrorMessage(error));
        return;
      }
      this.lifecycleState = 'RUNNING';
      this.shouldResumeAfterVisibilityPause = false;
      this.cameraButton.textContent = 'Stop Camera';
      this.cameraStatus.textContent = 'Camera: running';
    } catch (error) {
      this.lifecycleState = 'ERROR';
      this.cameraStatus.textContent = 'Camera: stopped';
      this.setError(getCameraErrorMessage(error));
      this.stopCamera('ERROR');
    } finally {
      this.cameraButton.disabled = false;
    }
  }

  private stopCamera(nextState: AppLifecycleState = 'STOPPED'): void {
    this.shouldResumeAfterVisibilityPause = false;
    this.handTracker.stop();
    this.cameraManager.stop();
    this.lifecycleState = nextState;
    this.cameraButton.textContent = 'Start Camera';
    this.cameraStatus.textContent = 'Camera: stopped';
  }

  private setError(message: string): void {
    const hasMessage = message.trim().length > 0;
    this.errorBanner.textContent = message;
    this.errorBanner.classList.toggle('hidden', !hasMessage);
  }

  private queryElement<T extends Element>(selector: string): T {
    const element = this.root.querySelector(selector);
    if (!element) {
      throw new Error(`Missing element: ${selector}`);
    }
    return element as T;
  }

  private startRenderLoop(): void {
    if (this.renderRafId !== null) {
      return;
    }
    this.lastFrameMs = performance.now();
    this.renderRafId = requestAnimationFrame(this.animate);
  }

  private stopRenderLoop(): void {
    if (this.renderRafId === null) {
      return;
    }
    cancelAnimationFrame(this.renderRafId);
    this.renderRafId = null;
  }

  private async resumeAfterPause(): Promise<void> {
    try {
      await this.handTracker.start();
      this.lifecycleState = 'RUNNING';
      this.shouldResumeAfterVisibilityPause = false;
      this.cameraStatus.textContent = 'Camera: running';
      this.startRenderLoop();
    } catch (error) {
      this.lifecycleState = 'ERROR';
      this.setError(getHandTrackerErrorMessage(error));
      this.stopCamera('ERROR');
    }
  }

  private resolveSphereInput(
    gestures: GestureFrame,
    nowMs: number,
    viewportWidth: number,
    viewportHeight: number,
  ): {
    fistActive: boolean;
    primaryPalm: PalmPoint | null;
    secondaryPalm: PalmPoint | null;
    twoHandActive: boolean;
    secondaryPinchDistance: number | null;
  } {
    const sphereCandidate = gestures.hands.find((hand) => this.isSphereTriggerHand(hand)) ?? null;

    if (this.sphereControlState === 'INACTIVE') {
      if (sphereCandidate) {
        if (this.fistHoldSinceMs === null) {
          this.fistHoldSinceMs = nowMs;
        }
        if (nowMs - this.fistHoldSinceMs >= FIST_HOLD_MS) {
          this.sphereControlState = 'FORMING';
          this.activeSphereHandId = sphereCandidate.handId;
          this.openHoldSinceMs = null;
          this.lostSinceMs = null;
        }
      } else {
        this.fistHoldSinceMs = null;
      }
    }

    let activeHand = this.activeSphereHandId
      ? gestures.hands.find((hand) => hand.handId === this.activeSphereHandId) ?? null
      : null;

    if (!activeHand && sphereCandidate && this.sphereControlState !== 'INACTIVE') {
      activeHand = sphereCandidate;
      this.activeSphereHandId = sphereCandidate.handId;
    }

    let primaryPalm: PalmPoint | null = null;
    if (activeHand) {
      primaryPalm = this.mapAndStabilizePalm(activeHand, viewportWidth, viewportHeight, true);
      this.lastPrimaryPalmWorld = primaryPalm;
      this.lostSinceMs = null;
    } else if (this.sphereControlState !== 'INACTIVE') {
      primaryPalm = this.lastPrimaryPalmWorld;
      if (this.lostSinceMs === null) {
        this.lostSinceMs = nowMs;
      }
    } else {
      this.lastPrimaryPalmWorld = null;
    }

    if (this.sphereControlState === 'FORMING' || this.sphereControlState === 'ACTIVE') {
      if (activeHand && this.isSphereReleaseHand(activeHand)) {
        if (this.openHoldSinceMs === null) {
          this.openHoldSinceMs = nowMs;
        }
      } else {
        this.openHoldSinceMs = null;
      }

      const openStable =
        this.openHoldSinceMs !== null && nowMs - this.openHoldSinceMs >= OPEN_RELEASE_HOLD_MS;
      const lostStable = this.lostSinceMs !== null && nowMs - this.lostSinceMs >= LOST_RELEASE_TIMEOUT_MS;

      if (openStable || lostStable) {
        this.sphereControlState = 'RELEASING';
      }
    }

    let secondaryPalm: PalmPoint | null = null;
    let secondaryPinchDistance: number | null = null;
    if ((this.sphereControlState === 'FORMING' || this.sphereControlState === 'ACTIVE') && activeHand) {
      const secondHand = gestures.hands.find((hand) => hand.handId !== activeHand.handId) ?? null;
      if (secondHand) {
        secondaryPalm = this.mapAndStabilizePalm(secondHand, viewportWidth, viewportHeight, false);
        this.lastSecondaryPalmWorld = secondaryPalm;
        secondaryPinchDistance = secondHand.metrics.pinchDistance;
      } else {
        this.lastSecondaryPalmWorld = null;
      }
    } else {
      this.lastSecondaryPalmWorld = null;
    }

    const fistActive =
      this.sphereControlState === 'FORMING' || this.sphereControlState === 'ACTIVE';

    return {
      fistActive,
      primaryPalm,
      secondaryPalm,
      twoHandActive: fistActive && secondaryPalm !== null,
      secondaryPinchDistance,
    };
  }

  private mapAndStabilizePalm(
    hand: HandGestureState,
    viewportWidth: number,
    viewportHeight: number,
    isPrimary: boolean,
  ): PalmPoint {
    const mappedPalm = mapPalmToWorld(
      hand.palm,
      this.sceneManager.camera,
      this.videoElement,
      viewportWidth,
      viewportHeight,
      0,
      true,
    );
    if (isPrimary) {
      return stabilizePalmWorldPoint(mappedPalm, this.lastPrimaryPalmWorld, 1.25);
    }
    return stabilizePalmWorldPoint(mappedPalm, this.lastSecondaryPalmWorld, 1.45);
  }

  private isSphereTriggerHand(hand: HandGestureState): boolean {
    if (hand.gesture === GestureType.FIST || hand.gesture === GestureType.PINCH) {
      return true;
    }

    if (hand.gesture === GestureType.OPEN && hand.metrics.fistScore < 0.38) {
      return false;
    }

    const curledEnough = hand.metrics.curledCount >= 3;
    const compactEnough = hand.metrics.avgTipToPalm <= 1.02;
    const fistLikeScore = hand.metrics.fistScore >= 0.38;
    const notClearlyOpen = hand.metrics.openScore <= 0.82;

    return (curledEnough && compactEnough && notClearlyOpen) || (fistLikeScore && notClearlyOpen);
  }

  private isSphereReleaseHand(hand: HandGestureState): boolean {
    return hand.gesture === GestureType.OPEN && hand.metrics.openScore >= 0.78 && hand.metrics.fistScore < 0.32;
  }

  private syncSphereControlState(mode: EnergySphereState['mode']): void {
    if (mode === 'forming') {
      this.sphereControlState = 'FORMING';
      return;
    }
    if (mode === 'active') {
      this.sphereControlState = 'ACTIVE';
      return;
    }
    if (mode === 'releasing') {
      this.sphereControlState = 'RELEASING';
      return;
    }
    if (mode === 'idle') {
      this.sphereControlState = 'INACTIVE';
      this.activeSphereHandId = null;
      this.openHoldSinceMs = null;
      this.lostSinceMs = null;
      this.lastPrimaryPalmWorld = null;
      this.lastSecondaryPalmWorld = null;
    }
  }
}
