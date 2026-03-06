import * as THREE from 'three';
import type { PostprocessingPipeline } from './postprocessing';
import { createPostprocessing } from './postprocessing';

export class SceneManager {
  public readonly scene: THREE.Scene;

  public readonly camera: THREE.PerspectiveCamera;

  public readonly renderer: THREE.WebGLRenderer;

  private readonly postprocessing: PostprocessingPipeline;

  private pixelRatio = 1;

  public constructor(private readonly canvas: HTMLCanvasElement) {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(54, 1, 0.1, 100);
    this.camera.position.set(0, 0, 6.2);
    this.camera.lookAt(0, 0, 0);

    const context = this.canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      context: context ?? undefined,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
      premultipliedAlpha: false,
    });

    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;

    this.postprocessing = createPostprocessing(
      this.renderer,
      this.scene,
      this.camera,
      window.innerWidth,
      window.innerHeight,
    );
    this.setSize(window.innerWidth, window.innerHeight);
  }

  public setSize(width: number, height: number): void {
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(width, height, false);
    this.postprocessing.setSize(width, height);
  }

  public getPixelRatio(): number {
    return this.pixelRatio;
  }

  public render(deltaSeconds: number): void {
    this.postprocessing.composer.render(deltaSeconds);
  }

  public dispose(): void {
    this.postprocessing.composer.dispose();
    this.renderer.dispose();
  }
}
