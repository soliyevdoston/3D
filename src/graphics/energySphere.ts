import * as THREE from 'three';
import type { EnergySphereInput, EnergySphereMode, EnergySphereState, PalmPoint } from '../types';
import { clamp, distance3, lerpExp } from '../utils/math';

const INITIAL_CENTER: PalmPoint = { x: 0, y: 0, z: 0 };
const DEFAULT_RADIUS = 0.58;
const MIN_RADIUS = 0.34;
const MAX_RADIUS = 1.92;

export class EnergySphere {
  private mode: EnergySphereMode = 'idle';

  private center = new THREE.Vector3();

  private targetCenter = new THREE.Vector3();

  private radius = 0.58;

  private targetRadius = 0.58;

  private formedRatio = 0;

  private releaseRatio = 0;

  private justActivated = false;

  private readonly core: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;

  public constructor(scene: THREE.Scene) {
    const geometry = new THREE.SphereGeometry(1, 40, 40);
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#8de8ff'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.core = new THREE.Mesh(geometry, material);
    this.core.visible = false;
    scene.add(this.core);
  }

  public update(input: EnergySphereInput, deltaSeconds: number, elapsedSeconds: number): EnergySphereState {
    this.updateMode(input);
    this.updateCenter(input.primaryPalm, deltaSeconds);
    this.updateRadius(input, deltaSeconds);
    this.updateProgress(deltaSeconds);

    const pulse = 1 + Math.sin(elapsedSeconds * 4.6) * 0.08 + Math.sin(elapsedSeconds * 11.2) * 0.024;
    const turbulence = 0.18 + 0.07 * (0.5 + 0.5 * Math.sin(elapsedSeconds * 2.2));
    const orbitSpeed = 0.8 + 0.22 * (0.5 + 0.5 * Math.sin(elapsedSeconds * 0.82));
    const strength = this.resolveStrength();

    this.updateCoreVisual(strength, pulse);

    return {
      mode: this.mode,
      center: {
        x: this.center.x,
        y: this.center.y,
        z: this.center.z,
      },
      radius: this.radius,
      pulse,
      turbulence,
      orbitSpeed,
      strength,
      formedRatio: this.formedRatio,
    };
  }

  public dispose(): void {
    this.core.geometry.dispose();
    this.core.material.dispose();
  }

  private updateMode(input: EnergySphereInput): void {
    const hasPrimaryPalm = input.primaryPalm !== null;
    const wantsActive = input.fistActive && hasPrimaryPalm;

    if (wantsActive && this.mode === 'idle') {
      this.mode = 'forming';
      this.formedRatio = 0;
      this.releaseRatio = 0;
      this.justActivated = true;
      return;
    }

    if (wantsActive && this.mode === 'releasing') {
      this.mode = 'forming';
      this.formedRatio = Math.max(this.formedRatio, 0.4);
      this.releaseRatio = 0;
      this.justActivated = true;
      return;
    }

    if (!wantsActive && (this.mode === 'forming' || this.mode === 'active')) {
      this.mode = 'releasing';
      this.releaseRatio = 0;
    }
  }

  private updateCenter(primaryPalm: PalmPoint | null, deltaSeconds: number): void {
    if (primaryPalm) {
      this.targetCenter.set(primaryPalm.x, primaryPalm.y, primaryPalm.z);
      if (this.justActivated) {
        this.center.copy(this.targetCenter);
        this.justActivated = false;
        return;
      }
    }
    const blend = 1 - Math.exp(-14 * deltaSeconds);
    this.center.lerp(this.targetCenter, blend);
  }

  private updateRadius(input: EnergySphereInput, deltaSeconds: number): void {
    let targetRadius = DEFAULT_RADIUS;

    if (input.secondaryPinchDistance !== null) {
      const normalizedSpread = clamp((input.secondaryPinchDistance - 0.18) / 1.18, 0, 1);
      targetRadius = MIN_RADIUS + normalizedSpread * (MAX_RADIUS - MIN_RADIUS);
    } else if (input.twoHandActive && input.primaryPalm && input.secondaryPalm) {
      const handDistance = distance3(input.primaryPalm, input.secondaryPalm);
      targetRadius = clamp(handDistance * 0.42, MIN_RADIUS, MAX_RADIUS);
    }
    this.targetRadius = targetRadius;
    this.radius = lerpExp(this.radius, this.targetRadius, deltaSeconds, 8.5);
  }

  private updateProgress(deltaSeconds: number): void {
    if (this.mode === 'forming') {
      this.formedRatio = clamp(this.formedRatio + deltaSeconds * 2.1, 0, 1);
      if (this.formedRatio >= 1) {
        this.mode = 'active';
      }
      return;
    }

    if (this.mode === 'releasing') {
      this.releaseRatio = clamp(this.releaseRatio + deltaSeconds * 2.3, 0, 1);
      this.formedRatio = clamp(this.formedRatio - deltaSeconds * 1.4, 0, 1);
      if (this.releaseRatio >= 1) {
        this.mode = 'idle';
        this.releaseRatio = 0;
        this.formedRatio = 0;
      }
    }
  }

  private resolveStrength(): number {
    if (this.mode === 'idle') {
      return 0;
    }
    if (this.mode === 'forming') {
      return this.formedRatio;
    }
    if (this.mode === 'active') {
      return 1;
    }
    return 1 - this.releaseRatio;
  }

  private updateCoreVisual(strength: number, pulse: number): void {
    void strength;
    void pulse;
    this.core.visible = false;
    this.core.material.opacity = 0;
    this.core.position.set(INITIAL_CENTER.x, INITIAL_CENTER.y, INITIAL_CENTER.z);
  }
}
