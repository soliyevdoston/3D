import { Vector2, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

export interface PostprocessingPipeline {
  composer: EffectComposer;
  bloomPass: UnrealBloomPass;
  setSize: (width: number, height: number) => void;
}

export const createPostprocessing = (
  renderer: WebGLRenderer,
  scene: Scene,
  camera: PerspectiveCamera,
  width: number,
  height: number,
): PostprocessingPipeline => {
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(new Vector2(width, height), 0.55, 0.45, 0.24);

  bloomPass.threshold = 0.22;
  bloomPass.strength = 0.5;
  bloomPass.radius = 0.38;

  composer.addPass(renderPass);
  composer.addPass(bloomPass);

  return {
    composer,
    bloomPass,
    setSize: (nextWidth: number, nextHeight: number) => {
      composer.setSize(nextWidth, nextHeight);
      bloomPass.setSize(nextWidth, nextHeight);
    },
  };
};
