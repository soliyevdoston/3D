import * as THREE from 'three';
import type { EnergySphereState } from '../types';
import { clamp, fibonacciSpherePoints, lerpExp } from '../utils/math';

interface ParticleSystemOptions {
  particleCount?: number;
}

type ParticleUniforms = {
  uTime: { value: number };
  uPixelRatio: { value: number };
  uBaseSize: { value: number };
  uSphereStrength: { value: number };
};

const PARTICLE_MIN = 5000;
const PARTICLE_MAX = 20000;
const FLAG_IDLE = 0;
const FLAG_RECRUITED = 1;
const NUMBER_MIN = 1;
const NUMBER_MAX = 10;
const NUMBER_DEPTH = 0.68;

const VERTEX_SHADER = `
attribute float seed;
attribute float energy;
attribute vec3 velocity;
attribute float stateFlag;

uniform float uTime;
uniform float uPixelRatio;
uniform float uBaseSize;
uniform float uSphereStrength;

varying float vEnergy;
varying float vTwinkle;
varying float vSpeed;

void main() {
  vec3 animatedPosition = position;
  if (stateFlag < 0.5) {
    float driftTime = uTime * 0.42 + seed * 50.0;
    animatedPosition.x += sin(driftTime) * 0.04;
    animatedPosition.y += cos(driftTime * 1.1) * 0.04;
    animatedPosition.z += sin(driftTime * 0.83) * 0.04;
  }
  vec4 mvPosition = modelViewMatrix * vec4(animatedPosition, 1.0);
  float speed = length(velocity);
  float twinkle = 0.5 + 0.5 * sin(uTime * 4.0 + seed * 60.0);
  float sphereBoost = mix(1.0, 1.28, uSphereStrength);
  float size = uBaseSize * sphereBoost * (1.0 + energy * 0.95 + speed * 1.2 + twinkle * 0.18);
  gl_PointSize = size * uPixelRatio * (2.4 / max(0.35, -mvPosition.z));
  gl_Position = projectionMatrix * mvPosition;
  vEnergy = energy;
  vTwinkle = twinkle;
  vSpeed = speed;
}
`;

const FRAGMENT_SHADER = `
varying float vEnergy;
varying float vTwinkle;
varying float vSpeed;

void main() {
  vec2 centered = gl_PointCoord * 2.0 - 1.0;
  float distSquared = dot(centered, centered);
  if (distSquared > 1.0) {
    discard;
  }

  float glow = smoothstep(1.0, 0.1, distSquared);
  float core = smoothstep(0.4, 0.0, distSquared);
  float intensity = clamp(vEnergy * 0.6 + vTwinkle * 0.4 + vSpeed * 0.7, 0.0, 1.0);
  vec3 cold = vec3(0.12, 0.34, 0.98);
  vec3 hot = vec3(0.52, 0.84, 1.0);
  vec3 color = mix(cold, hot, intensity);
  float alpha = (core * 0.56 + glow * 0.16) * (0.18 + vEnergy * 0.34);

  if (alpha < 0.01) {
    discard;
  }
  gl_FragColor = vec4(color, alpha);
}
`;

export class ParticleSystem {
  public readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;

  private readonly count: number;

  private readonly geometry: THREE.BufferGeometry;

  private readonly material: THREE.ShaderMaterial;

  private readonly uniforms: ParticleUniforms;

  private readonly positions: Float32Array;

  private readonly velocities: Float32Array;

  private readonly seeds: Float32Array;

  private readonly energies: Float32Array;

  private readonly flags: Uint8Array;

  private readonly stateFlags: Float32Array;

  private readonly sphereUnitOffsets: Float32Array;

  private readonly distanceBuffer: Float32Array;

  private readonly sortIndices: number[];

  private readonly recruitedIndices: Int32Array;

  private readonly positionAttribute: THREE.BufferAttribute;

  private readonly velocityAttribute: THREE.BufferAttribute;

  private readonly energyAttribute: THREE.BufferAttribute;

  private readonly stateAttribute: THREE.BufferAttribute;

  private readonly baseSphereOffsets: Float32Array;

  private readonly numberTargetCount: number;

  private readonly numberLayouts: Map<number, Float32Array>;

  private readonly numberTargetPositions: Float32Array;

  private readonly numberIndices: Int32Array;

  private previousMode: EnergySphereState['mode'] = 'idle';

  private recruitedCount = 0;

  private numberActiveCount = 0;

  private numberShapeActive = false;

  private voiceNumberTarget: number | null = null;

  private previousVoiceNumberTarget: number | null = null;

  private readonly recruitTargetCount: number;

  private readonly boundsX = 5.6;

  private readonly boundsY = 3.4;

  private readonly boundsZ = 4.6;

  private readonly driftX: Float32Array;

  private readonly driftY: Float32Array;

  private readonly driftZ: Float32Array;

  private updateTick = 0;

  public constructor(scene: THREE.Scene, options: ParticleSystemOptions = {}) {
    this.count = clamp(Math.floor(options.particleCount ?? PARTICLE_MIN), PARTICLE_MIN, PARTICLE_MAX);
    this.recruitTargetCount = this.count;
    this.baseSphereOffsets = fibonacciSpherePoints(this.recruitTargetCount);
    this.numberTargetCount = this.count;

    this.positions = new Float32Array(this.count * 3);
    this.velocities = new Float32Array(this.count * 3);
    this.seeds = new Float32Array(this.count);
    this.energies = new Float32Array(this.count);
    this.flags = new Uint8Array(this.count);
    this.stateFlags = new Float32Array(this.count);
    this.sphereUnitOffsets = new Float32Array(this.count * 3);
    this.distanceBuffer = new Float32Array(this.count);
    this.sortIndices = new Array<number>(this.count);
    this.recruitedIndices = new Int32Array(this.count);
    this.numberTargetPositions = new Float32Array(this.count * 3);
    this.numberIndices = new Int32Array(this.count);
    this.driftX = new Float32Array(this.count);
    this.driftY = new Float32Array(this.count);
    this.driftZ = new Float32Array(this.count);
    this.numberLayouts = this.buildNumberLayouts();

    this.seedParticles();

    this.geometry = new THREE.BufferGeometry();
    this.positionAttribute = new THREE.BufferAttribute(this.positions, 3);
    this.positionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.velocityAttribute = new THREE.BufferAttribute(this.velocities, 3);
    this.velocityAttribute.setUsage(THREE.DynamicDrawUsage);
    const seedAttribute = new THREE.BufferAttribute(this.seeds, 1);
    this.energyAttribute = new THREE.BufferAttribute(this.energies, 1);
    this.energyAttribute.setUsage(THREE.DynamicDrawUsage);
    this.stateAttribute = new THREE.BufferAttribute(this.stateFlags, 1);
    this.stateAttribute.setUsage(THREE.DynamicDrawUsage);

    this.geometry.setAttribute('position', this.positionAttribute);
    this.geometry.setAttribute('velocity', this.velocityAttribute);
    this.geometry.setAttribute('seed', seedAttribute);
    this.geometry.setAttribute('energy', this.energyAttribute);
    this.geometry.setAttribute('stateFlag', this.stateAttribute);

    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      uBaseSize: { value: 1.9 },
      uSphereStrength: { value: 0 },
    };

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    scene.add(this.points);
  }

  public setPixelRatio(pixelRatio: number): void {
    this.uniforms.uPixelRatio.value = pixelRatio;
  }

  public setVoiceNumberTarget(number: number | null): void {
    if (number === null) {
      this.voiceNumberTarget = null;
      return;
    }

    const normalized = clamp(Math.round(number), NUMBER_MIN, NUMBER_MAX);
    this.voiceNumberTarget = normalized;
  }

  public update(state: EnergySphereState, deltaSeconds: number, elapsedSeconds: number): void {
    this.uniforms.uTime.value = elapsedSeconds;
    this.updateTick += 1;

    if (this.voiceNumberTarget !== null) {
      this.setBlendingMode(THREE.NormalBlending);
      this.uniforms.uSphereStrength.value = 0;
      this.updateNumberMode(deltaSeconds, elapsedSeconds);
      this.positionAttribute.needsUpdate = true;
      this.velocityAttribute.needsUpdate = true;
      this.energyAttribute.needsUpdate = true;
      return;
    }

    this.setBlendingMode(THREE.AdditiveBlending);

    if (this.numberShapeActive) {
      this.clearNumberRecruitment(true);
    }

    this.handleTransitions(state);
    this.uniforms.uSphereStrength.value = state.strength;

    const isSphereMode = state.mode === 'forming' || state.mode === 'active';
    const isReleaseMode = state.mode === 'releasing';
    const idleStride = this.count > 14000 ? 3 : 2;
    const windX = Math.sin(elapsedSeconds * 0.35) * 0.14;
    const windY = Math.cos(elapsedSeconds * 0.3) * 0.09;
    const windZ = Math.sin(elapsedSeconds * 0.28) * 0.11;

    for (let index = 0; index < this.count; index += 1) {
      const isRecruited = this.flags[index] === FLAG_RECRUITED;

      if (isRecruited && isSphereMode) {
        this.updateSphereParticle(index, state, deltaSeconds, elapsedSeconds);
        continue;
      }
      if (isRecruited && isReleaseMode) {
        this.updateReleaseParticle(index, deltaSeconds, windX, windY, windZ);
        continue;
      }
      const intenseIdleUpdate = (index + this.updateTick) % idleStride === 0;
      this.updateIdleParticle(index, deltaSeconds, windX, windY, windZ, intenseIdleUpdate);
    }

    this.positionAttribute.needsUpdate = true;
    this.velocityAttribute.needsUpdate = true;
    this.energyAttribute.needsUpdate = true;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }

  private setBlendingMode(blending: THREE.Blending): void {
    if (this.material.blending === blending) {
      return;
    }
    this.material.blending = blending;
    this.material.needsUpdate = true;
  }

  private updateNumberMode(deltaSeconds: number, elapsedSeconds: number): void {
    if (
      !this.numberShapeActive ||
      this.voiceNumberTarget === null ||
      this.voiceNumberTarget !== this.previousVoiceNumberTarget
    ) {
      this.activateNumberShape(this.voiceNumberTarget ?? NUMBER_MIN);
      this.previousVoiceNumberTarget = this.voiceNumberTarget;
    }

    const idleStride = this.count > 14000 ? 3 : 2;
    const windX = Math.sin(elapsedSeconds * 0.35) * 0.14;
    const windY = Math.cos(elapsedSeconds * 0.3) * 0.09;
    const windZ = Math.sin(elapsedSeconds * 0.28) * 0.11;

    for (let index = 0; index < this.count; index += 1) {
      if (this.flags[index] === FLAG_RECRUITED) {
        this.updateNumberParticle(index, deltaSeconds, elapsedSeconds);
        continue;
      }

      const intenseIdleUpdate = (index + this.updateTick) % idleStride === 0;
      this.updateIdleParticle(index, deltaSeconds, windX, windY, windZ, intenseIdleUpdate);
    }
  }

  private activateNumberShape(number: number): void {
    this.clearRecruitment();
    this.clearNumberRecruitment(false);

    const layout = this.numberLayouts.get(number) ?? this.numberLayouts.get(NUMBER_MIN);
    if (!layout) {
      return;
    }

    const desiredCount = Math.min(layout.length / 3, this.count);
    if (desiredCount <= 0) {
      return;
    }

    for (let index = 0; index < this.count; index += 1) {
      const base = index * 3;
      const x = this.positions[base];
      const y = this.positions[base + 1];
      const z = this.positions[base + 2];
      this.distanceBuffer[index] = x * x + y * y + z * z;
      this.sortIndices[index] = index;
      this.flags[index] = FLAG_IDLE;
      this.stateFlags[index] = 0;
    }

    const selectedIndices = this.selectNearestIndices(desiredCount);
    this.numberActiveCount = desiredCount;

    for (let shapeIndex = 0; shapeIndex < desiredCount; shapeIndex += 1) {
      const particleIndex = selectedIndices[shapeIndex];
      const particleBase = particleIndex * 3;
      const targetBase = shapeIndex * 3;

      this.flags[particleIndex] = FLAG_RECRUITED;
      this.stateFlags[particleIndex] = 1;
      this.numberIndices[shapeIndex] = particleIndex;
      this.numberTargetPositions[particleBase] = layout[targetBase];
      this.numberTargetPositions[particleBase + 1] = layout[targetBase + 1];
      this.numberTargetPositions[particleBase + 2] = layout[targetBase + 2];
      this.energies[particleIndex] = 0.46;
    }

    this.numberShapeActive = true;
    this.stateAttribute.needsUpdate = true;
  }

  private clearNumberRecruitment(withImpulse: boolean): void {
    if (!this.numberShapeActive) {
      this.previousVoiceNumberTarget = null;
      return;
    }

    for (let index = 0; index < this.numberActiveCount; index += 1) {
      const particleIndex = this.numberIndices[index];
      const base = particleIndex * 3;
      this.flags[particleIndex] = FLAG_IDLE;
      this.stateFlags[particleIndex] = 0;
      if (withImpulse) {
        this.velocities[base] += (Math.random() - 0.5) * 0.6;
        this.velocities[base + 1] += (Math.random() - 0.5) * 0.6;
        this.velocities[base + 2] += (Math.random() - 0.5) * 0.6;
      }
      this.energies[particleIndex] = Math.min(this.energies[particleIndex], 0.58);
    }

    this.numberActiveCount = 0;
    this.numberShapeActive = false;
    this.previousVoiceNumberTarget = null;
    this.stateAttribute.needsUpdate = true;
  }

  private handleTransitions(state: EnergySphereState): void {
    if (state.mode === this.previousMode) {
      return;
    }

    const wasSphere = this.previousMode === 'forming' || this.previousMode === 'active';
    const nowSphere = state.mode === 'forming' || state.mode === 'active';

    if (nowSphere && !wasSphere) {
      this.recruitParticles(state);
    }

    if (state.mode === 'releasing' && wasSphere) {
      this.triggerReleaseImpulse(state);
    }

    if (state.mode === 'idle' && this.previousMode === 'releasing') {
      this.clearRecruitment();
    }

    this.previousMode = state.mode;
  }

  private recruitParticles(state: EnergySphereState): void {
    for (let i = 0; i < this.count; i += 1) {
      const i3 = i * 3;
      const dx = this.positions[i3] - state.center.x;
      const dy = this.positions[i3 + 1] - state.center.y;
      const dz = this.positions[i3 + 2] - state.center.z;
      this.distanceBuffer[i] = dx * dx + dy * dy + dz * dz;
      this.sortIndices[i] = i;
      this.flags[i] = FLAG_IDLE;
      this.stateFlags[i] = 0;
    }

    this.recruitedCount = Math.min(this.recruitTargetCount, this.count);
    const selectedIndices = this.selectNearestIndices(this.recruitedCount);

    for (let recruitIndex = 0; recruitIndex < this.recruitedCount; recruitIndex += 1) {
      const particleIndex = selectedIndices[recruitIndex];
      const particleBase = particleIndex * 3;
      const targetBase = recruitIndex * 3;
      const unitX = this.baseSphereOffsets[targetBase];
      const unitY = this.baseSphereOffsets[targetBase + 1];
      const unitZ = this.baseSphereOffsets[targetBase + 2];
      const radius = state.radius * (0.97 + this.seeds[particleIndex] * 0.06);

      this.flags[particleIndex] = FLAG_RECRUITED;
      this.stateFlags[particleIndex] = 1;
      this.recruitedIndices[recruitIndex] = particleIndex;
      this.sphereUnitOffsets[particleBase] = unitX;
      this.sphereUnitOffsets[particleBase + 1] = unitY;
      this.sphereUnitOffsets[particleBase + 2] = unitZ;
      this.positions[particleBase] = state.center.x + unitX * radius;
      this.positions[particleBase + 1] = state.center.y + unitY * radius;
      this.positions[particleBase + 2] = state.center.z + unitZ * radius;
      this.velocities[particleBase] = 0;
      this.velocities[particleBase + 1] = 0;
      this.velocities[particleBase + 2] = 0;
      this.energies[particleIndex] = 0.86;
    }
    this.positionAttribute.needsUpdate = true;
    this.velocityAttribute.needsUpdate = true;
    this.stateAttribute.needsUpdate = true;
  }

  private triggerReleaseImpulse(state: EnergySphereState): void {
    for (let index = 0; index < this.recruitedCount; index += 1) {
      const particleIndex = this.recruitedIndices[index];
      const base = particleIndex * 3;
      const dx = this.positions[base] - state.center.x;
      const dy = this.positions[base + 1] - state.center.y;
      const dz = this.positions[base + 2] - state.center.z;
      const length = Math.max(Math.hypot(dx, dy, dz), 0.0001);
      const inv = 1 / length;
      const impulse = 1.4 + this.seeds[particleIndex] * 0.85;

      this.velocities[base] += dx * inv * impulse + (Math.random() - 0.5) * 0.35;
      this.velocities[base + 1] += dy * inv * impulse + (Math.random() - 0.5) * 0.35;
      this.velocities[base + 2] += dz * inv * impulse + (Math.random() - 0.5) * 0.35;
      this.energies[particleIndex] = 1.45;
    }
  }

  private clearRecruitment(): void {
    for (let i = 0; i < this.recruitedCount; i += 1) {
      const particleIndex = this.recruitedIndices[i];
      this.flags[particleIndex] = FLAG_IDLE;
      this.stateFlags[particleIndex] = 0;
    }
    this.recruitedCount = 0;
    this.stateAttribute.needsUpdate = true;
  }

  private updateIdleParticle(
    index: number,
    deltaSeconds: number,
    windX: number,
    windY: number,
    windZ: number,
    intense: boolean,
  ): void {
    const base = index * 3;
    let x = this.positions[base];
    let y = this.positions[base + 1];
    let z = this.positions[base + 2];
    let vx = this.velocities[base];
    let vy = this.velocities[base + 1];
    let vz = this.velocities[base + 2];

    const driftScale = intense ? 0.22 : 0.09;
    vx += (this.driftX[index] + windX) * deltaSeconds * driftScale;
    vy += (this.driftY[index] + windY) * deltaSeconds * driftScale;
    vz += (this.driftZ[index] + windZ) * deltaSeconds * driftScale;

    vx *= 0.986;
    vy *= 0.986;
    vz *= 0.986;

    x += vx * deltaSeconds * 2.9;
    y += vy * deltaSeconds * 2.7;
    z += vz * deltaSeconds * 2.8;

    if (x > this.boundsX) x = -this.boundsX;
    if (x < -this.boundsX) x = this.boundsX;
    if (y > this.boundsY) y = -this.boundsY;
    if (y < -this.boundsY) y = this.boundsY;
    if (z > this.boundsZ) z = -this.boundsZ;
    if (z < -this.boundsZ) z = this.boundsZ;

    this.positions[base] = x;
    this.positions[base + 1] = y;
    this.positions[base + 2] = z;
    this.velocities[base] = vx;
    this.velocities[base + 1] = vy;
    this.velocities[base + 2] = vz;

    const speedSq = vx * vx + vy * vy + vz * vz;
    this.energies[index] = lerpExp(this.energies[index], 0.16 + Math.min(1.2, speedSq * 14), deltaSeconds, 4.8);
  }

  private updateSphereParticle(
    index: number,
    state: EnergySphereState,
    deltaSeconds: number,
    elapsedSeconds: number,
  ): void {
    const base = index * 3;
    let x = this.positions[base];
    let y = this.positions[base + 1];
    let z = this.positions[base + 2];
    let vx = this.velocities[base];
    let vy = this.velocities[base + 1];
    let vz = this.velocities[base + 2];

    const seed = this.seeds[index];
    const unitX = this.sphereUnitOffsets[base];
    const unitY = this.sphereUnitOffsets[base + 1];
    const unitZ = this.sphereUnitOffsets[base + 2];

    const phase = elapsedSeconds * state.orbitSpeed + seed * Math.PI * 2;
    const cosP = Math.cos(phase);
    const sinP = Math.sin(phase);

    const radius = state.radius * (0.97 + seed * 0.06);
    const orbitX = (unitX * cosP - unitZ * sinP) * radius;
    const orbitZ = (unitX * sinP + unitZ * cosP) * radius;
    const orbitY = unitY * radius;

    const turbulence = state.turbulence * 0.09;
    const targetX = state.center.x + orbitX + Math.sin(elapsedSeconds * 5.8 + seed * 49) * turbulence;
    const targetY = state.center.y + orbitY + Math.cos(elapsedSeconds * 6.2 + seed * 57) * turbulence;
    const targetZ = state.center.z + orbitZ + Math.sin(elapsedSeconds * 5.1 + seed * 63) * turbulence;

    const dx = targetX - x;
    const dy = targetY - y;
    const dz = targetZ - z;

    const swirl = state.mode === 'forming' ? (1 - state.formedRatio) * 11 : 1.25;
    const attract = state.mode === 'forming' ? 18.2 : 12.4;

    vx += (dx * attract + -dz * swirl) * deltaSeconds;
    vy += (dy * attract + Math.sin(elapsedSeconds * 4.1 + seed * 31) * 0.42) * deltaSeconds;
    vz += (dz * attract + dx * swirl) * deltaSeconds;

    const damping = state.mode === 'forming' ? 0.9 : 0.85;
    vx *= damping;
    vy *= damping;
    vz *= damping;

    x += vx * deltaSeconds * 1.78;
    y += vy * deltaSeconds * 1.78;
    z += vz * deltaSeconds * 1.78;

    this.positions[base] = x;
    this.positions[base + 1] = y;
    this.positions[base + 2] = z;
    this.velocities[base] = vx;
    this.velocities[base + 1] = vy;
    this.velocities[base + 2] = vz;
    this.energies[index] = lerpExp(this.energies[index], 0.9 + state.pulse * 0.25, deltaSeconds, 13);
  }

  private updateReleaseParticle(
    index: number,
    deltaSeconds: number,
    windX: number,
    windY: number,
    windZ: number,
  ): void {
    const base = index * 3;
    let x = this.positions[base];
    let y = this.positions[base + 1];
    let z = this.positions[base + 2];
    let vx = this.velocities[base];
    let vy = this.velocities[base + 1];
    let vz = this.velocities[base + 2];

    vx += (this.driftX[index] + windX) * deltaSeconds * 0.22;
    vy += (this.driftY[index] + windY) * deltaSeconds * 0.22;
    vz += (this.driftZ[index] + windZ) * deltaSeconds * 0.22;

    vx *= 0.943;
    vy *= 0.943;
    vz *= 0.943;

    x += vx * deltaSeconds * 2.3;
    y += vy * deltaSeconds * 2.3;
    z += vz * deltaSeconds * 2.3;

    this.positions[base] = x;
    this.positions[base + 1] = y;
    this.positions[base + 2] = z;
    this.velocities[base] = vx;
    this.velocities[base + 1] = vy;
    this.velocities[base + 2] = vz;
    this.energies[index] = lerpExp(this.energies[index], 0.42, deltaSeconds, 5.2);
  }

  private updateNumberParticle(index: number, deltaSeconds: number, elapsedSeconds: number): void {
    const base = index * 3;
    let x = this.positions[base];
    let y = this.positions[base + 1];
    let z = this.positions[base + 2];
    let vx = this.velocities[base];
    let vy = this.velocities[base + 1];
    let vz = this.velocities[base + 2];

    const seed = this.seeds[index];
    const wobble = 0.012 + seed * 0.014;
    const targetX = this.numberTargetPositions[base] + Math.sin(elapsedSeconds * 2.8 + seed * 55) * wobble;
    const targetY = this.numberTargetPositions[base + 1] + Math.cos(elapsedSeconds * 2.4 + seed * 61) * wobble;
    const targetZ = this.numberTargetPositions[base + 2] + Math.sin(elapsedSeconds * 3.1 + seed * 73) * wobble;

    const dx = targetX - x;
    const dy = targetY - y;
    const dz = targetZ - z;

    vx += dx * deltaSeconds * 15.6;
    vy += dy * deltaSeconds * 15.6;
    vz += dz * deltaSeconds * 13.8;

    vx *= 0.86;
    vy *= 0.86;
    vz *= 0.86;

    x += vx * deltaSeconds * 1.92;
    y += vy * deltaSeconds * 1.92;
    z += vz * deltaSeconds * 1.92;

    this.positions[base] = x;
    this.positions[base + 1] = y;
    this.positions[base + 2] = z;
    this.velocities[base] = vx;
    this.velocities[base + 1] = vy;
    this.velocities[base + 2] = vz;
    this.energies[index] = lerpExp(this.energies[index], 0.5, deltaSeconds, 10.5);
  }

  private seedParticles(): void {
    for (let index = 0; index < this.count; index += 1) {
      const base = index * 3;

      this.positions[base] = (Math.random() * 2 - 1) * this.boundsX;
      this.positions[base + 1] = (Math.random() * 2 - 1) * this.boundsY;
      this.positions[base + 2] = (Math.random() * 2 - 1) * this.boundsZ;

      this.velocities[base] = (Math.random() * 2 - 1) * 0.06;
      this.velocities[base + 1] = (Math.random() * 2 - 1) * 0.06;
      this.velocities[base + 2] = (Math.random() * 2 - 1) * 0.06;

      this.seeds[index] = Math.random();
      this.energies[index] = 0.2 + Math.random() * 0.4;
      this.flags[index] = FLAG_IDLE;
      this.stateFlags[index] = 0;
      this.sortIndices[index] = index;
      this.distanceBuffer[index] = Number.MAX_VALUE;
      this.driftX[index] = (Math.random() * 2 - 1) * 0.8;
      this.driftY[index] = (Math.random() * 2 - 1) * 0.7;
      this.driftZ[index] = (Math.random() * 2 - 1) * 0.75;
    }
  }

  private buildNumberLayouts(): Map<number, Float32Array> {
    const layouts = new Map<number, Float32Array>();
    const canvas = document.createElement('canvas');
    canvas.width = 340;
    canvas.height = 240;
    const context = canvas.getContext('2d', { willReadFrequently: true });

    if (!context) {
      for (let number = NUMBER_MIN; number <= NUMBER_MAX; number += 1) {
        layouts.set(number, fibonacciSpherePoints(this.numberTargetCount));
      }
      return layouts;
    }

    for (let number = NUMBER_MIN; number <= NUMBER_MAX; number += 1) {
      const label = String(number);
      const fontSize = number === 10 ? 180 : 204;
      const widthScale = number === 10 ? 2.12 : 1.44;
      const heightScale = 1.94;

      context.clearRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#fff';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.font = `700 ${fontSize}px "Segoe UI", Arial, sans-serif`;
      context.fillText(label, canvas.width / 2, canvas.height / 2 + 8);

      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const points: number[] = [];
      const step = 2;

      for (let y = 0; y < canvas.height; y += step) {
        for (let x = 0; x < canvas.width; x += step) {
          const pixelBase = (y * canvas.width + x) * 4;
          const red = image.data[pixelBase];
          const green = image.data[pixelBase + 1];
          const blue = image.data[pixelBase + 2];
          const alpha = image.data[pixelBase + 3];
          const brightness = (red + green + blue) / 3;
          if (alpha < 30 || brightness < 120) {
            continue;
          }

          const nx = (x / (canvas.width - 1)) * 2 - 1;
          const ny = 1 - (y / (canvas.height - 1)) * 2;
          points.push(
            nx * widthScale + (Math.random() - 0.5) * 0.028,
            ny * heightScale + (Math.random() - 0.5) * 0.028,
            (Math.random() - 0.5) * NUMBER_DEPTH,
          );
        }
      }

      layouts.set(number, this.packSampledPoints(points, this.numberTargetCount));
    }

    return layouts;
  }

  private packSampledPoints(points: number[], maxCount: number): Float32Array {
    const sourceCount = Math.floor(points.length / 3);
    if (sourceCount <= 0) {
      return fibonacciSpherePoints(maxCount);
    }

    const targetCount = maxCount;
    const packed = new Float32Array(targetCount * 3);
    const stride = sourceCount / Math.max(1, targetCount);
    const jitter = 0.06;
    let cursor = Math.random() * Math.max(1, stride);

    for (let index = 0; index < targetCount; index += 1) {
      const sourceIndex = Math.floor(cursor) % sourceCount;
      const sourceBase = sourceIndex * 3;
      const targetBase = index * 3;
      packed[targetBase] = points[sourceBase] + (Math.random() - 0.5) * jitter;
      packed[targetBase + 1] = points[sourceBase + 1] + (Math.random() - 0.5) * jitter;
      packed[targetBase + 2] = points[sourceBase + 2] + (Math.random() - 0.5) * jitter;
      cursor += stride;
    }

    return packed;
  }

  private selectNearestIndices(count: number): number[] {
    const targetIndex = count - 1;
    let left = 0;
    let right = this.sortIndices.length - 1;

    while (left < right) {
      const pivotIndex = this.partitionByDistance(left, right, (left + right) >> 1);
      if (pivotIndex === targetIndex) {
        break;
      }
      if (pivotIndex > targetIndex) {
        right = pivotIndex - 1;
      } else {
        left = pivotIndex + 1;
      }
    }

    const selected = this.sortIndices.slice(0, count);
    selected.sort((a, b) => this.distanceBuffer[a] - this.distanceBuffer[b]);
    return selected;
  }

  private partitionByDistance(left: number, right: number, pivotIndex: number): number {
    const pivotParticleIndex = this.sortIndices[pivotIndex];
    const pivotDistance = this.distanceBuffer[pivotParticleIndex];
    this.swapSortIndexEntries(pivotIndex, right);

    let storeIndex = left;
    for (let index = left; index < right; index += 1) {
      const particleIndex = this.sortIndices[index];
      if (this.distanceBuffer[particleIndex] < pivotDistance) {
        this.swapSortIndexEntries(storeIndex, index);
        storeIndex += 1;
      }
    }

    this.swapSortIndexEntries(storeIndex, right);
    return storeIndex;
  }

  private swapSortIndexEntries(first: number, second: number): void {
    const temp = this.sortIndices[first];
    this.sortIndices[first] = this.sortIndices[second];
    this.sortIndices[second] = temp;
  }
}
