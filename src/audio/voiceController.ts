import { clamp, lerpExp } from '../utils/math';

type VoiceErrorCode =
  | 'UNSUPPORTED_API'
  | 'PERMISSION_DENIED'
  | 'NO_DEVICE'
  | 'DEVICE_BUSY'
  | 'UNKNOWN';

type AudioContextConstructor = new (contextOptions?: AudioContextOptions) => AudioContext;
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

const LEVEL_NOISE_FLOOR = 0.014;
const LEVEL_RANGE = 0.11;
const ACTIVE_THRESHOLD = 0.2;
const ACTIVE_HOLD_MS = 280;
const SAMPLE_DT = 1 / 60;
const SPEECH_LANG_CANDIDATES = ['uz-UZ', 'ru-RU', 'en-US'] as const;

const TOKEN_TO_NUMBER: Record<string, number> = {
  '1': 1,
  bir: 1,
  biri: 1,
  one: 1,
  first: 1,
  birinchi: 1,
  один: 1,
  '2': 2,
  ikki: 2,
  two: 2,
  second: 2,
  ikkinchi: 2,
  два: 2,
  '3': 3,
  uch: 3,
  three: 3,
  third: 3,
  uchinchi: 3,
  три: 3,
  '4': 4,
  tort: 4,
  turt: 4,
  "to'rt": 4,
  "to'rtinchi": 4,
  four: 4,
  четире: 4,
  четыре: 4,
  '5': 5,
  besh: 5,
  five: 5,
  пять: 5,
  '6': 6,
  olti: 6,
  six: 6,
  шесть: 6,
  '7': 7,
  yetti: 7,
  seven: 7,
  семь: 7,
  '8': 8,
  sakkiz: 8,
  eight: 8,
  восемь: 8,
  '9': 9,
  toqqiz: 9,
  "to'qqiz": 9,
  toqiz: 9,
  nine: 9,
  девять: 9,
  '10': 10,
  on: 10,
  "o'n": 10,
  un: 10,
  ten: 10,
  десять: 10,
};

export interface VoiceSample {
  level: number;
  active: boolean;
}

export class VoiceControllerError extends Error {
  public constructor(
    public readonly code: VoiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'VoiceControllerError';
  }
}

export class VoiceController {
  private stream: MediaStream | null = null;

  private audioContext: AudioContext | null = null;

  private sourceNode: MediaStreamAudioSourceNode | null = null;

  private analyser: AnalyserNode | null = null;

  private timeDomainBuffer: Float32Array | null = null;

  private recognition: SpeechRecognitionLike | null = null;

  private running = false;

  private speechRunning = false;

  private speechRetryAllowed = false;

  private speechLangIndex = 0;

  private smoothedLevel = 0;

  private activeUntilMs = 0;

  private pendingNumberCommand: number | null = null;

  private lastTranscript = '-';

  public isSupported(): boolean {
    return getAudioContextConstructor() !== null || getSpeechRecognitionConstructor() !== null;
  }

  public hasSpeechRecognition(): boolean {
    return getSpeechRecognitionConstructor() !== null;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public isSpeechRecognitionRunning(): boolean {
    return this.speechRunning;
  }

  public getLastTranscript(): string {
    return this.lastTranscript;
  }

  public async start(): Promise<void> {
    if (this.running) {
      return;
    }

    const getUserMedia = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    const AudioContextCtor = getAudioContextConstructor();
    const RecognitionCtor = getSpeechRecognitionConstructor();

    if (!RecognitionCtor && (!getUserMedia || !AudioContextCtor)) {
      throw new VoiceControllerError('UNSUPPORTED_API', 'Microphone API is not available in this browser.');
    }

    this.running = true;
    this.speechRunning = false;
    this.speechRetryAllowed = false;
    this.speechLangIndex = 0;
    this.smoothedLevel = 0;
    this.activeUntilMs = 0;
    this.pendingNumberCommand = null;
    this.lastTranscript = '-';

    const speechStarted = this.startSpeechRecognition(RecognitionCtor);
    const audioReady = await this.tryStartAudioInput(getUserMedia, AudioContextCtor, speechStarted);

    if (!speechStarted && !audioReady) {
      this.running = false;
      throw new VoiceControllerError('UNSUPPORTED_API', 'Voice input is not available in this browser.');
    }
  }

  public sample(nowMs: number): VoiceSample {
    if (!this.running || !this.analyser || !this.timeDomainBuffer) {
      return { level: 0, active: false };
    }

    this.analyser.getFloatTimeDomainData(this.timeDomainBuffer as Float32Array<ArrayBuffer>);

    let sumSquares = 0;
    for (let index = 0; index < this.timeDomainBuffer.length; index += 1) {
      const sample = this.timeDomainBuffer[index];
      sumSquares += sample * sample;
    }

    const rms = Math.sqrt(sumSquares / this.timeDomainBuffer.length);
    const normalizedLevel = clamp((rms - LEVEL_NOISE_FLOOR) / LEVEL_RANGE, 0, 1);
    this.smoothedLevel = lerpExp(this.smoothedLevel, normalizedLevel, SAMPLE_DT, 10);

    if (this.smoothedLevel >= ACTIVE_THRESHOLD) {
      this.activeUntilMs = nowMs + ACTIVE_HOLD_MS;
    }

    return {
      level: this.smoothedLevel,
      active: nowMs <= this.activeUntilMs,
    };
  }

  public consumeNumberCommand(): number | null {
    const command = this.pendingNumberCommand;
    this.pendingNumberCommand = null;
    return command;
  }

  public stop(): void {
    this.running = false;
    this.speechRunning = false;
    this.speechRetryAllowed = false;
    this.smoothedLevel = 0;
    this.activeUntilMs = 0;
    this.pendingNumberCommand = null;
    this.lastTranscript = '-';

    if (this.recognition) {
      this.recognition.onend = null;
      this.recognition.onerror = null;
      this.recognition.onresult = null;
      try {
        this.recognition.stop();
      } catch {
        // Ignore browsers that throw on duplicate stop.
      }
      this.recognition = null;
    }

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    this.timeDomainBuffer = null;

    if (this.audioContext) {
      void this.audioContext.close();
      this.audioContext = null;
    }

    if (this.stream) {
      this.stream.getTracks().forEach((track) => track.stop());
      this.stream = null;
    }
  }

  private startSpeechRecognition(RecognitionCtor: SpeechRecognitionConstructor | null): boolean {
    if (!RecognitionCtor) {
      return false;
    }

    const recognition = new RecognitionCtor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    this.applySpeechLanguage(recognition);

    recognition.onresult = (event) => this.handleSpeechResult(event);
    recognition.onerror = (event) => this.handleSpeechError(event);
    recognition.onend = () => {
      this.speechRunning = false;
      if (!this.running || !this.speechRetryAllowed || !this.recognition) {
        return;
      }
      this.restartSpeechRecognition();
    };

    this.recognition = recognition;
    this.speechRetryAllowed = true;

    return this.restartSpeechRecognition();
  }

  private restartSpeechRecognition(): boolean {
    if (!this.recognition) {
      return false;
    }

    try {
      this.recognition.start();
      this.speechRunning = true;
      return true;
    } catch {
      this.speechRunning = false;
      return false;
    }
  }

  private async tryStartAudioInput(
    getUserMedia: ((constraints?: MediaStreamConstraints) => Promise<MediaStream>) | undefined,
    AudioContextCtor: AudioContextConstructor | null,
    speechStarted: boolean,
  ): Promise<boolean> {
    if (!getUserMedia || !AudioContextCtor) {
      return false;
    }

    try {
      this.stream = await getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (error) {
      if (!speechStarted) {
        throw normalizeVoiceError(error);
      }
      return false;
    }

    this.audioContext = new AudioContextCtor();
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }

    this.sourceNode = this.audioContext.createMediaStreamSource(this.stream);
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.45;
    this.timeDomainBuffer = new Float32Array(this.analyser.fftSize);
    this.sourceNode.connect(this.analyser);
    return true;
  }

  private handleSpeechError(event: SpeechRecognitionErrorEventLike): void {
    this.speechRunning = false;
    const code = event.error ?? '';

    if (code === 'language-not-supported') {
      if (this.speechLangIndex < SPEECH_LANG_CANDIDATES.length - 1) {
        this.speechLangIndex += 1;
        if (this.recognition) {
          this.applySpeechLanguage(this.recognition);
        }
      }
      return;
    }

    if (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture') {
      this.speechRetryAllowed = false;
    }
  }

  private applySpeechLanguage(recognition: SpeechRecognitionLike): void {
    recognition.lang = SPEECH_LANG_CANDIDATES[this.speechLangIndex];
  }

  private handleSpeechResult(event: SpeechRecognitionEventLike): void {
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (!result.isFinal || result.length === 0) {
        continue;
      }
      const transcript = result[0].transcript.trim();
      if (!transcript) {
        continue;
      }

      this.lastTranscript = transcript;
      const recognizedNumber = parseNumberCommand(transcript);
      if (recognizedNumber !== null) {
        this.pendingNumberCommand = recognizedNumber;
      }
    }
  }
}

export const getVoiceControllerErrorMessage = (error: unknown): string => {
  if (error instanceof VoiceControllerError) {
    switch (error.code) {
      case 'UNSUPPORTED_API':
        return 'Voice API is not available in this browser.';
      case 'PERMISSION_DENIED':
        return 'Microphone permission was denied. Allow microphone access and retry.';
      case 'NO_DEVICE':
        return 'No microphone device was detected on this system.';
      case 'DEVICE_BUSY':
        return 'The microphone is currently in use by another application.';
      default:
        return error.message;
    }
  }

  if (!(error instanceof Error)) {
    return 'Unable to access microphone. Please check browser permissions.';
  }

  if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
    return 'Microphone permission was denied. Allow microphone access and retry.';
  }
  if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
    return 'No microphone device was detected on this system.';
  }
  if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
    return 'The microphone is currently in use by another application.';
  }
  return `Microphone error: ${error.message}`;
};

const normalizeVoiceError = (error: unknown): VoiceControllerError => {
  if (!(error instanceof Error)) {
    return new VoiceControllerError('UNKNOWN', 'Unknown microphone error.');
  }

  if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError') {
    return new VoiceControllerError('PERMISSION_DENIED', error.message);
  }
  if (error.name === 'NotFoundError' || error.name === 'DevicesNotFoundError') {
    return new VoiceControllerError('NO_DEVICE', error.message);
  }
  if (error.name === 'NotReadableError' || error.name === 'TrackStartError') {
    return new VoiceControllerError('DEVICE_BUSY', error.message);
  }
  return new VoiceControllerError('UNKNOWN', error.message);
};

const parseNumberCommand = (transcript: string): number | null => {
  const normalized = transcript.toLowerCase().replace(/[ʻʼ’‘`´]/g, "'");
  const tokens = normalized.split(/[^\p{L}\d']+/u).filter((token) => token.length > 0);

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const number = TOKEN_TO_NUMBER[token];
    if (number !== undefined) {
      return number;
    }

    if (/^\d+$/.test(token)) {
      const parsed = Number.parseInt(token, 10);
      if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 10) {
        return parsed;
      }
      for (let digitIndex = 0; digitIndex < token.length; digitIndex += 1) {
        const digit = token[digitIndex];
        if (digit >= '1' && digit <= '9') {
          return Number.parseInt(digit, 10);
        }
      }
    }

    if (token === "o'" && index + 1 < tokens.length && tokens[index + 1] === 'n') {
      return 10;
    }
  }

  return null;
};

const getAudioContextConstructor = (): AudioContextConstructor | null => {
  const browserWindow = window as Window & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return window.AudioContext ?? browserWindow.webkitAudioContext ?? null;
};

const getSpeechRecognitionConstructor = (): SpeechRecognitionConstructor | null => {
  const browserWindow = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition ?? null;
};
