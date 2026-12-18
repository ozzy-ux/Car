import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  BASE_HALF_WIDTH,
  buildCircuitData,
  findNearestIndex,
  sampleBranchAt,
  sampleMainTrackAt,
  type BranchData,
  type CircuitGeometryData,
  type TrackFrame,
} from '../track/circuitMath';
import { PICKUP_ROW_XZ, TRACK_SECTIONS, type TrackSection } from '../track/circuitData';
import { buildRacerCar, type RacerCarRig } from './carBuilder';
import {
  createAsphaltTextures,
  createContactShadowTexture,
  createHeadlightBeamTexture,
  createStartLineTexture,
} from './textures';

export type CameraMode = 'orbit' | 'drive';
export type RouteMode = 'tour' | 'main' | 'shortcut' | 'highroad';
export type TimeOfDay = 'night' | 'dusk';

export interface TelemetrySnapshot {
  speedKmh: number;
  boosting: boolean;
  activeSegment: string;
}

export interface MidnightSceneOptions {
  container: HTMLElement;
  minimapCanvas: HTMLCanvasElement;
  onTelemetry: (snap: TelemetrySnapshot) => void;
  onContextLostChange?: (lost: boolean) => void;
}

const _vPos = new THREE.Vector3();
const _vTan = new THREE.Vector3();
const _vUp = new THREE.Vector3();
const _vRight = new THREE.Vector3();
const _vCamDesired = new THREE.Vector3();
const _vLookDesired = new THREE.Vector3();
const _vTmp = new THREE.Vector3();
const _mx = new THREE.Matrix4();

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export class MidnightScene {
  private readonly data: CircuitGeometryData;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly isSoftwareGl: boolean;
  private readonly carRig: RacerCarRig;
  private readonly minimapCtx: CanvasRenderingContext2D;
  private readonly minimapBase: HTMLCanvasElement;
  private readonly onTelemetry: (snap: TelemetrySnapshot) => void;
  private readonly onContextLostChange?: (lost: boolean) => void;
  private readonly resizeObserver: ResizeObserver;

  private readonly disposables: Array<{ dispose: () => void }> = [];
  private padMat!: THREE.MeshBasicMaterial;
  private pickupCores: THREE.Mesh[] = [];
  private pickupRings: THREE.Mesh[] = [];
  private hiPadRange: [number, number] = [0.46, 0.56];

  // Atmosphere & Time of Day references
  private hemiLight!: THREE.HemisphereLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private fog!: THREE.FogExp2;
  private skyMat!: THREE.ShaderMaterial;
  private sunGroup!: THREE.Group;
  private starMat!: THREE.PointsMaterial;
  private terrainGeo!: THREE.BufferGeometry;
  private terrainHeights!: Float32Array;

  // Camera & simulation state
  private mode: CameraMode = 'orbit';
  private routeMode: RouteMode = 'tour';
  private distAlong = 0; // meters along main loop
  private speed = 58; // m/s
  private boostTimer = 0;
  private lateralOffset = 0;
  private activeBranch: BranchData | null = null;
  private branchDist = 0;

  // Orbit camera state + smooth transition target
  private yaw = 0.38;
  private pitch = 0.96;
  private orbitDist = 920;
  private targetYaw = 0.38;
  private targetPitch = 0.96;
  private targetOrbitDist = 920;
  private focusPoint = new THREE.Vector3(0, 5, 300);
  private targetFocusPoint = new THREE.Vector3(0, 5, 300);
  private cameraLook = new THREE.Vector3(0, 5, 300);
  private transitioning = false;

  // Input state
  private pointers = new Map<number, [number, number]>();
  private pinchDist = 0;
  private dragging = false;
  private keys = new Set<string>();

  // Loop & throttling
  private frameId = 0;
  private disposed = false;
  private startPerfMs = performance.now();
  private lastPerfMs = performance.now();
  private lastTelemetryEmit = 0;
  private lastKmh = -1;
  private lastBoost = false;
  private lastSegment = '';
  private mmW = 148;
  private mmBx: [number, number] = [-350, 330];
  private mmBz: [number, number] = [-20, 650];

  constructor(opts: MidnightSceneOptions) {
    this.onTelemetry = opts.onTelemetry;
    this.onContextLostChange = opts.onContextLostChange;
    this.data = buildCircuitData();
    this.isSoftwareGl = detectSoftwareGl();

    // Renderer setup
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2),
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'circuit-canvas');
    opts.container.appendChild(this.renderer.domElement);

    // Scene & horizon-matched midnight fog
    this.scene = new THREE.Scene();
    const bgHex = 0x060a16;
    this.scene.background = new THREE.Color(bgHex);
    this.fog = new THREE.FogExp2(bgHex, 0.00072);
    this.scene.fog = this.fog;

    this.camera = new THREE.PerspectiveCamera(58, 1, 2, 4800);

    // Studio environment reflection calibrated for midnight dark surfaces
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = envTex;
    this.scene.environmentIntensity = 0.28;
    this.disposables.push(envTex);
    pmrem.dispose();

    // Lighting rig: cool night hemisphere + directional key + cyan rim
    this.hemiLight = new THREE.HemisphereLight(0x6c8cd5, 0x050812, 0.56);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(0xfff1dc, 0.52);
    this.keyLight.position.set(240, 420, 120);
    if (!this.isSoftwareGl) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.keyLight.shadow.camera.near = 50;
      this.keyLight.shadow.camera.far = 1200;
      this.keyLight.shadow.camera.left = -480;
      this.keyLight.shadow.camera.right = 480;
      this.keyLight.shadow.camera.top = 480;
      this.keyLight.shadow.camera.bottom = -480;
      this.keyLight.shadow.bias = -0.0005;
      this.keyLight.shadow.normalBias = 0.02;
    }
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight(0x38bdf8, 0.34);
    this.rimLight.position.set(-280, 180, 460);
    this.scene.add(this.rimLight);

    // Build textures, low-poly world, circuit, start gantry, and racer car
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const asphaltTex = createAsphaltTextures(maxAniso);
    const startTex = createStartLineTexture(maxAniso);
    const shadowTex = createContactShadowTexture();
    const headlightTex = createHeadlightBeamTexture();
    this.disposables.push(
      asphaltTex.albedoMap,
      asphaltTex.roughnessMap,
      startTex,
      shadowTex,
      headlightTex,
    );

    this.buildEnvironment();
    this.buildMainTrack(asphaltTex.albedoMap, asphaltTex.roughnessMap);
    this.buildBranchTrack(this.data.shortcut, asphaltTex.albedoMap, asphaltTex.roughnessMap, false);
    this.buildBranchTrack(this.data.highroad, asphaltTex.albedoMap, asphaltTex.roughnessMap, true);
    this.buildStartGantry(startTex);
    this.buildTracksidePylons();
    this.buildPickups();

    this.carRig = buildRacerCar(shadowTex, headlightTex);
    this.scene.add(this.carRig.group);
    this.disposables.push(this.carRig);

    // Minimap setup
    this.minimapCtx = opts.minimapCanvas.getContext('2d')!;
    opts.minimapCanvas.width = this.mmW;
    opts.minimapCanvas.height = this.mmW;
    this.minimapBase = this.renderMinimapBase();

    // Start on straight just before Start gantry so Drive & Overview look great immediately
    const startIdx = findNearestIndex(this.data.points, -140, 0);
    this.distAlong = startIdx * this.data.ds;
    this.resetOverview(false);

    // Sizing
    const updateSize = () => {
      if (this.disposed) return;
      const w = Math.max(1, opts.container.clientWidth);
      const h = Math.max(1, opts.container.clientHeight);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };
    this.resizeObserver = new ResizeObserver(updateSize);
    this.resizeObserver.observe(opts.container);
    updateSize();

    this.bindEvents();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.tick();
  }

  public getStats(): { lengthKm: string; climbMeters: number } {
    return {
      lengthKm: (this.data.length / 1000).toFixed(1),
      climbMeters: this.data.climbMeters,
    };
  }

  public setMode(nextMode: CameraMode): void {
    this.mode = nextMode;
    if (nextMode === 'drive') {
      this.cameraLook.copy(this.focusPoint);
    }
  }

  public setRouteMode(route: RouteMode): void {
    this.routeMode = route;
  }

  public setTimeOfDay(tod: TimeOfDay): void {
    const isDusk = tod === 'dusk';

    const bgHex = isDusk ? 0x261736 : 0x060a16;
    (this.scene.background as THREE.Color).setHex(bgHex);
    this.fog.color.setHex(bgHex);
    this.fog.density = isDusk ? 0.00056 : 0.00072;

    this.skyMat.uniforms.uZenith.value.setHex(isDusk ? 0x120f2b : 0x030610);
    this.skyMat.uniforms.uMid.value.setHex(isDusk ? 0x351c4d : 0x070e20);
    this.skyMat.uniforms.uHorizon.value.setHex(isDusk ? 0x9b3c4e : 0x081126);
    this.skyMat.uniforms.uBase.value.setHex(bgHex);

    this.sunGroup.visible = isDusk;
    this.starMat.opacity = isDusk ? 0.24 : 0.7;

    if (isDusk) {
      this.hemiLight.color.setHex(0xc07a9c);
      this.hemiLight.groundColor.setHex(0x160f26);
      this.hemiLight.intensity = 0.82;

      this.keyLight.color.setHex(0xff9b54);
      this.keyLight.intensity = 1.38;
      this.keyLight.position.set(-520, 180, -400);

      this.rimLight.color.setHex(0x38bdf8);
      this.rimLight.intensity = 0.56;
      this.rimLight.position.set(320, 220, 480);

      this.scene.environmentIntensity = 0.34;
      this.renderer.toneMappingExposure = 1.02;
    } else {
      this.hemiLight.color.setHex(0x6c8cd5);
      this.hemiLight.groundColor.setHex(0x050812);
      this.hemiLight.intensity = 0.56;

      this.keyLight.color.setHex(0xfff1dc);
      this.keyLight.intensity = 0.52;
      this.keyLight.position.set(240, 420, 120);

      this.rimLight.color.setHex(0x38bdf8);
      this.rimLight.intensity = 0.34;
      this.rimLight.position.set(-280, 180, 460);

      this.scene.environmentIntensity = 0.28;
      this.renderer.toneMappingExposure = 0.96;
    }

    this.applyTerrainPalette(tod);
  }

  private applyTerrainPalette(tod: TimeOfDay): void {
    if (!this.terrainGeo || !this.terrainHeights) return;
    const isDusk = tod === 'dusk';
    const cValley = new THREE.Color(isDusk ? 0x161026 : 0x060b19);
    const cSlope = new THREE.Color(isDusk ? 0x2b1d3f : 0x0f1a34);
    const cPeak = new THREE.Color(isDusk ? 0x522e4b : 0x1b2d56);
    const cTmp = new THREE.Color();

    const colorAttr = this.terrainGeo.attributes.color as THREE.BufferAttribute;
    const count = this.terrainHeights.length;
    for (let i = 0; i < count; i++) {
      const h = this.terrainHeights[i];
      const tElev = THREE.MathUtils.clamp((h + 3.4) / 145, 0, 1);
      if (tElev < 0.35) {
        cTmp.copy(cValley).lerp(cSlope, tElev / 0.35);
      } else {
        cTmp.copy(cSlope).lerp(cPeak, (tElev - 0.35) / 0.65);
      }
      colorAttr.setXYZ(i, cTmp.r, cTmp.g, cTmp.b);
    }
    colorAttr.needsUpdate = true;
  }

  public focusOverview(): void {
    this.mode = 'orbit';
    this.resetOverview(true);
  }

  public jumpToSection(section: TrackSection): void {
    if (section.id === 'shortcut' && this.mode === 'drive') {
      this.routeMode = 'shortcut';
      this.activeBranch = null;
      const idx = (this.data.shortcut.entryIndex - 18 + this.data.N) % this.data.N;
      this.distAlong = idx * this.data.ds;
      this.lateralOffset = 0;
      return;
    }
    if (section.id === 'highroad' && this.mode === 'drive') {
      this.routeMode = 'highroad';
      this.activeBranch = null;
      const idx = (this.data.highroad.entryIndex - 18 + this.data.N) % this.data.N;
      this.distAlong = idx * this.data.ds;
      this.lateralOffset = 0;
      return;
    }

    if (this.mode === 'drive') {
      this.activeBranch = null;
      const idx = findNearestIndex(this.data.points, section.x, section.z);
      this.distAlong = ((idx * this.data.ds - 42) % this.data.length + this.data.length) % this.data.length;
      this.lateralOffset = 0;
      return;
    }

    // Orbit inspection jump
    if (section.id === 'shortcut') {
      const mid = this.data.shortcut.frames[Math.floor(this.data.shortcut.frames.length * 0.5)];
      this.targetFocusPoint.copy(mid.p);
      this.targetOrbitDist = 175;
      this.targetPitch = 0.64;
      this.targetYaw = Math.atan2(-mid.t.x, -mid.t.z) + 0.55;
      this.transitioning = true;
      return;
    }
    if (section.id === 'highroad') {
      const mid = this.data.highroad.frames[Math.floor(this.data.highroad.frames.length * 0.5)];
      this.targetFocusPoint.copy(mid.p);
      this.targetOrbitDist = 200;
      this.targetPitch = 0.56;
      this.targetYaw = Math.atan2(-mid.t.x, -mid.t.z) - 0.62;
      this.transitioning = true;
      return;
    }

    const idx = findNearestIndex(this.data.points, section.x, section.z);
    const f = this.data.frames[idx];
    this.targetFocusPoint.copy(f.p);
    this.targetOrbitDist = 185;
    this.targetPitch = 0.6;
    this.targetYaw = Math.atan2(-f.t.x, -f.t.z) + 0.48;
    this.transitioning = true;
  }

  private resetOverview(smooth: boolean): void {
    const isPortrait = window.innerWidth < window.innerHeight;
    this.targetFocusPoint.set(0, 5, 300);
    this.targetOrbitDist = isPortrait ? 1480 : 940;
    this.targetPitch = 0.96;
    this.targetYaw = 0.36;
    if (smooth) {
      this.transitioning = true;
    } else {
      this.focusPoint.copy(this.targetFocusPoint);
      this.orbitDist = this.targetOrbitDist;
      this.pitch = this.targetPitch;
      this.yaw = this.targetYaw;
      this.transitioning = false;
    }
  }

  private minTrackDistXZ(x: number, z: number): number {
    let bestSq = Number.POSITIVE_INFINITY;
    const pts = this.data.points;
    for (let i = 0; i < pts.length; i += 4) {
      const dx = x - pts[i].x;
      const dz = z - pts[i].z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestSq) bestSq = d2;
    }
    for (const br of [this.data.shortcut, this.data.highroad]) {
      for (let i = 0; i < br.frames.length; i += 3) {
        const p = br.frames[i].p;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestSq) bestSq = d2;
      }
    }
    return Math.sqrt(bestSq);
  }

  private terrainHeightAt(x: number, z: number, dTrack: number): number {
    if (dTrack < 44) return -3.4;
    const clearBlend = THREE.MathUtils.smoothstep(dTrack, 44, 155);
    const wave =
      Math.sin(x * 0.0085) * Math.cos(z * 0.009) * 18 +
      Math.sin((x + z) * 0.017) * 9 +
      Math.cos((x - z) * 0.029) * 4.5;
    const distCenter = Math.hypot(x, z - 300);
    const rimClimb = THREE.MathUtils.smoothstep(distCenter, 460, 1280) * 135;
    const ridgeNoise = (0.5 + 0.5 * Math.sin(x * 0.011 - z * 0.009)) * rimClimb * 0.65;
    return -3.4 + clearBlend * (Math.max(0, wave + 8) * 0.55 + rimClimb + ridgeNoise);
  }

  private buildEnvironment(): void {
    // 0. Low-Poly Sky Gradient Dome + Setting Twilight Sun
    const skyGeo = new THREE.SphereGeometry(3200, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color(0x030610) },
        uMid: { value: new THREE.Color(0x070e20) },
        uHorizon: { value: new THREE.Color(0x081126) },
        uBase: { value: new THREE.Color(0x060a16) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uBase;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos - vec3(0.0, 0.0, 300.0)).y;
          vec3 col = mix(uBase, uHorizon, smoothstep(-0.06, 0.04, h));
          col = mix(col, uMid, smoothstep(0.04, 0.24, h));
          col = mix(col, uZenith, smoothstep(0.24, 0.72, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyDome = new THREE.Mesh(skyGeo, this.skyMat);
    skyDome.position.set(0, 0, 300);
    this.scene.add(skyDome);
    this.disposables.push(skyGeo, this.skyMat);

    this.sunGroup = new THREE.Group();
    this.sunGroup.position.set(-1250, 220, -820);
    this.sunGroup.lookAt(0, 10, 300);
    const sunCoreGeo = new THREE.CircleGeometry(105, 10);
    const sunCoreMat = new THREE.MeshBasicMaterial({
      color: 0xffb86c,
      fog: false,
    });
    const sunHaloGeo = new THREE.CircleGeometry(185, 12);
    const sunHaloMat = new THREE.MeshBasicMaterial({
      color: 0xff6b4a,
      transparent: true,
      opacity: 0.24,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const sunCore = new THREE.Mesh(sunCoreGeo, sunCoreMat);
    const sunHalo = new THREE.Mesh(sunHaloGeo, sunHaloMat);
    sunHalo.position.z = -2;
    this.sunGroup.add(sunHalo, sunCore);
    this.sunGroup.visible = false;
    this.scene.add(this.sunGroup);
    this.disposables.push(sunCoreGeo, sunCoreMat, sunHaloGeo, sunHaloMat);

    // 1. Faceted Low-Poly Terrain & Perimeter Mountain Amphitheater
    const terrainGeo = new THREE.PlaneGeometry(4400, 4400, 84, 84);
    terrainGeo.rotateX(-Math.PI / 2);
    terrainGeo.translate(0, 0, 300);

    const posAttr = terrainGeo.attributes.position;
    this.terrainHeights = new Float32Array(posAttr.count);
    const colors = new Float32Array(posAttr.count * 3);

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      const dTrack = this.minTrackDistXZ(vx, vz);
      const h = this.terrainHeightAt(vx, vz, dTrack);
      posAttr.setY(i, h);
      this.terrainHeights[i] = h;
    }

    terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    terrainGeo.computeVertexNormals();
    this.terrainGeo = terrainGeo;
    this.applyTerrainPalette('night');

    const terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      flatShading: true,
      roughness: 0.92,
      metalness: 0.05,
      envMapIntensity: 0.12,
    });
    const terrain = new THREE.Mesh(terrainGeo, terrainMat);
    terrain.receiveShadow = true;
    this.scene.add(terrain);
    this.disposables.push(terrainGeo, terrainMat);

    // 2. Low-Poly Hexagonal Skyline Spires with Glowing Neon Crowns
    const spireCount = 54;
    const spireGeo = new THREE.CylinderGeometry(0.68, 1.0, 1, 6);
    const spireMat = new THREE.MeshStandardMaterial({
      color: 0x0b1326,
      flatShading: true,
      roughness: 0.78,
      metalness: 0.25,
      envMapIntensity: 0.2,
    });
    const crownGeo = new THREE.CylinderGeometry(0.7, 0.7, 0.04, 6);
    const crownMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    const spires = new THREE.InstancedMesh(spireGeo, spireMat, spireCount);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, spireCount);
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    let seed = 9001;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < spireCount; i++) {
      const angle = (i / spireCount) * Math.PI * 2 + (rand() - 0.5) * 0.06;
      const radius = 590 + rand() * 440;
      const wx = Math.cos(angle) * radius;
      const wz = 300 + Math.sin(angle) * radius;
      const baseY = this.terrainHeightAt(wx, wz, this.minTrackDistXZ(wx, wz));
      const rScale = 14 + rand() * 20;
      const h = 65 + rand() * 140;

      dummy.position.set(wx, baseY + h * 0.5 - 6, wz);
      dummy.rotation.set(0, rand() * Math.PI, 0);
      dummy.scale.set(rScale, h, rScale);
      dummy.updateMatrix();
      spires.setMatrixAt(i, dummy.matrix);

      dummy.position.set(wx, baseY + h - 8, wz);
      dummy.scale.set(rScale * 1.02, 48, rScale * 1.02);
      dummy.updateMatrix();
      crowns.setMatrixAt(i, dummy.matrix);
      crowns.setColorAt(i, col.setHex(i % 3 === 0 ? 0xf97316 : 0x22d3ee));
    }
    spires.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    spires.computeBoundingSphere();
    crowns.computeBoundingSphere();
    this.scene.add(spires, crowns);
    this.disposables.push(spireGeo, spireMat, crownGeo, crownMat);

    // 3. Low-Poly Faceted Pines & Rock Outcrops strictly outside track clearance
    const propCandidates: Array<{ x: number; y: number; z: number; s: number; isRock: boolean }> = [];
    for (let i = 0; i < 420; i++) {
      const angle = rand() * Math.PI * 2;
      const radius = 80 + rand() * 520;
      const px = Math.cos(angle) * radius;
      const pz = 300 + Math.sin(angle) * radius;
      const dTrack = this.minTrackDistXZ(px, pz);
      if (dTrack < 36 || dTrack > 260) continue;
      const py = this.terrainHeightAt(px, pz, dTrack);
      propCandidates.push({
        x: px,
        y: py,
        z: pz,
        s: 0.85 + rand() * 0.35,
        isRock: rand() < 0.32,
      });
    }

    const pineSpots = propCandidates.filter((p) => !p.isRock);
    const rockSpots = propCandidates.filter((p) => p.isRock);

    if (pineSpots.length > 0) {
      const trunkGeo = new THREE.CylinderGeometry(0.45, 0.7, 3.2, 5);
      trunkGeo.translate(0, 1.6, 0);
      const trunkMat = new THREE.MeshStandardMaterial({
        color: 0x1e1b2e,
        flatShading: true,
        roughness: 0.9,
      });
      const crownConeGeo = new THREE.ConeGeometry(3.2, 8.5, 5);
      crownConeGeo.translate(0, 6.8, 0);
      const crownConeMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        flatShading: true,
        roughness: 0.82,
        metalness: 0.08,
      });

      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, pineSpots.length);
      const pineCrowns = new THREE.InstancedMesh(crownConeGeo, crownConeMat, pineSpots.length);

      pineSpots.forEach((p, idx) => {
        dummy.position.set(p.x, p.y - 0.3, p.z);
        dummy.rotation.set(0, (idx * 1.7) % (Math.PI * 2), 0);
        dummy.scale.setScalar(p.s * 1.25);
        dummy.updateMatrix();
        trunks.setMatrixAt(idx, dummy.matrix);
        pineCrowns.setMatrixAt(idx, dummy.matrix);
        col.setHSL(0.56 + (idx % 5) * 0.02, 0.42, 0.14 + (idx % 3) * 0.03);
        pineCrowns.setColorAt(idx, col);
      });
      trunks.instanceMatrix.needsUpdate = true;
      pineCrowns.instanceMatrix.needsUpdate = true;
      if (pineCrowns.instanceColor) pineCrowns.instanceColor.needsUpdate = true;
      trunks.computeBoundingSphere();
      pineCrowns.computeBoundingSphere();
      this.scene.add(trunks, pineCrowns);
      this.disposables.push(trunkGeo, trunkMat, crownConeGeo, crownConeMat);
    }

    if (rockSpots.length > 0) {
      const rockGeo = new THREE.IcosahedronGeometry(3.4, 0);
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        flatShading: true,
        roughness: 0.9,
        metalness: 0.05,
      });
      const rocks = new THREE.InstancedMesh(rockGeo, rockMat, rockSpots.length);
      rockSpots.forEach((p, idx) => {
        dummy.position.set(p.x, p.y + 0.6, p.z);
        dummy.rotation.set((idx * 0.9) % 3, (idx * 1.3) % 3, 0);
        dummy.scale.set(p.s * 1.4, p.s * 0.75, p.s * 1.15);
        dummy.updateMatrix();
        rocks.setMatrixAt(idx, dummy.matrix);
        col.setHSL(0.61, 0.25, 0.14 + (idx % 4) * 0.025);
        rocks.setColorAt(idx, col);
      });
      rocks.instanceMatrix.needsUpdate = true;
      if (rocks.instanceColor) rocks.instanceColor.needsUpdate = true;
      rocks.computeBoundingSphere();
      this.scene.add(rocks);
      this.disposables.push(rockGeo, rockMat);
    }

    // 4. High night starfield
    const starCount = 420;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = rand() * Math.PI * 2;
      const r = 650 + rand() * 1500;
      starPos[i * 3] = Math.cos(theta) * r;
      starPos[i * 3 + 1] = 260 + rand() * 640;
      starPos[i * 3 + 2] = 300 + Math.sin(theta) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.starMat = new THREE.PointsMaterial({
      color: 0xcbe2ff,
      size: 2.3,
      transparent: true,
      opacity: 0.7,
      sizeAttenuation: true,
    });
    const stars = new THREE.Points(starGeo, this.starMat);
    this.scene.add(stars);
    this.disposables.push(starGeo, this.starMat);
  }

  private createRibbon(
    frames: TrackFrame[],
    widthScaleAt: (i: number) => number,
    closed: boolean,
    profile: Array<[number, number]>,
    material: THREE.Material,
    opts: {
      skip?: (i: number) => boolean;
      colorAt?: (i: number) => THREE.Color;
      uCoords?: number[];
      vRepeatPerMeter?: number;
      ds?: number;
      receiveShadow?: boolean;
      renderOrder?: number;
    } = {},
  ): THREE.Mesh {
    const count = closed ? frames.length : frames.length - 1;
    const m = profile.length;
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const vStep = (opts.vRepeatPerMeter ?? 0.04) * (opts.ds ?? this.data.ds);

    for (let i = 0; i <= count; i++) {
      const si = closed ? i % frames.length : i;
      const f = frames[si];
      const scale = widthScaleAt(si);
      const c = opts.colorAt ? opts.colorAt(si) : null;

      for (let j = 0; j < m; j++) {
        const [lat, up] = profile[j];
        const q = f.p.clone().addScaledVector(f.r, lat * scale).addScaledVector(f.u, up);
        pos.push(q.x, q.y, q.z);
        const uVal = opts.uCoords ? opts.uCoords[j] : j / Math.max(1, m - 1);
        uv.push(uVal, i * vStep);
        if (c) col.push(c.r, c.g, c.b);
      }
    }

    for (let i = 0; i < count; i++) {
      if (opts.skip && opts.skip(i)) continue;
      for (let j = 0; j < m - 1; j++) {
        const a = i * m + j;
        const b = a + 1;
        const c = a + m;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (opts.colorAt) {
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    }
    geo.setIndex(idx);
    geo.computeVertexNormals();
    this.disposables.push(geo);

    const mesh = new THREE.Mesh(geo, material);
    if (opts.receiveShadow) mesh.receiveShadow = true;
    if (opts.renderOrder !== undefined) mesh.renderOrder = opts.renderOrder;
    this.scene.add(mesh);
    return mesh;
  }

  private buildMainTrack(albedoMap: THREE.CanvasTexture, roughnessMap: THREE.CanvasTexture): void {
    const { N, frames, halfWidths, curvatures, skipLeftBarrier, skipRightBarrier } = this.data;
    const hw = BASE_HALF_WIDTH;
    const widthScale = (i: number) => halfWidths[i] / hw;

    // Textured dark midnight asphalt deck
    const asphaltMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: albedoMap,
      roughnessMap,
      roughness: 0.82,
      metalness: 0.12,
      envMapIntensity: 0.35,
      side: THREE.DoubleSide,
    });
    this.disposables.push(asphaltMat);
    this.createRibbon(frames, widthScale, true, [[-hw, 0], [hw, 0]], asphaltMat, {
      uCoords: [0, 1],
      vRepeatPerMeter: 0.045,
      receiveShadow: true,
    });

    // Under-deck structural shell
    const underMat = new THREE.MeshStandardMaterial({
      color: 0x0a0f1d,
      roughness: 0.85,
      metalness: 0.2,
      side: THREE.DoubleSide,
    });
    this.disposables.push(underMat);
    this.createRibbon(
      frames,
      widthScale,
      true,
      [[-hw - 3.0, -1.2], [hw + 3.0, -1.2]],
      underMat,
    );

    // Center dashed amber line
    const dashMat = new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.disposables.push(dashMat);
    this.createRibbon(frames, widthScale, true, [[-0.18, 0.05], [0.18, 0.05]], dashMat, {
      skip: (i) => i % 12 >= 6,
    });

    // Kerb, edge lines, shoulders, barriers, neon strips + additive glow halos
    const red = new THREE.Color(0xef4444);
    const wht = new THREE.Color(0xe2e8f0);
    const kerbMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.65,
      metalness: 0.1,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const edgeLineMat = new THREE.MeshBasicMaterial({
      color: 0xdbe7ff,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const shoulderMat = new THREE.MeshStandardMaterial({
      color: 0x0f1626,
      roughness: 0.88,
      metalness: 0.15,
      side: THREE.DoubleSide,
    });
    const barrierWallMat = new THREE.MeshStandardMaterial({
      color: 0x26324d,
      roughness: 0.55,
      metalness: 0.35,
      side: THREE.DoubleSide,
    });
    this.disposables.push(kerbMat, edgeLineMat, shoulderMat, barrierWallMat);

    for (const side of [-1, 1] as const) {
      const gapMask = side === -1 ? skipLeftBarrier : skipRightBarrier;
      const neonHex = side === -1 ? 0x22d3ee : 0xf97316;

      // Crisp inner edge line (gaps open at branch merges!)
      this.createRibbon(
        frames,
        widthScale,
        true,
        [[side * (hw - 0.85), 0.05], [side * (hw - 0.45), 0.05]],
        edgeLineMat,
        { skip: (i) => gapMask[i] },
      );

      // Inside-corner red/white kerbs
      this.createRibbon(
        frames,
        widthScale,
        true,
        [[side * hw, 0.04], [side * (hw + 1.2), 0.09]],
        kerbMat,
        {
          colorAt: (i) => ((Math.floor(i / 4) % 2) === 0 ? wht : red),
          skip: (i) => gapMask[i] || !(side * curvatures[i] > 0.004),
        },
      );

      // Shoulder apron
      this.createRibbon(
        frames,
        widthScale,
        true,
        [[side * (hw + 1.2), 0.08], [side * (hw + 2.55), 0.08]],
        shoulderMat,
        { skip: (i) => gapMask[i] },
      );

      // 3D Guardrail wall
      this.createRibbon(
        frames,
        widthScale,
        true,
        [
          [side * (hw + 2.55), 0.08],
          [side * (hw + 2.55), 1.22],
          [side * (hw + 3.05), 1.22],
          [side * (hw + 3.05), -1.2],
        ],
        barrierWallMat,
        { skip: (i) => gapMask[i] },
      );

      // Core neon rail strip (wraps inner face + top cap so it reads vividly in both Overview and Drive)
      const neonMat = new THREE.MeshBasicMaterial({
        color: neonHex,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
      this.disposables.push(neonMat);
      this.createRibbon(
        frames,
        widthScale,
        true,
        [
          [side * (hw + 2.48), 0.72],
          [side * (hw + 2.48), 1.25],
          [side * (hw + 2.98), 1.25],
        ],
        neonMat,
        { skip: (i) => gapMask[i] },
      );

      // Additive neon glow halo around rail
      const glowMat = new THREE.MeshBasicMaterial({
        color: neonHex,
        transparent: true,
        opacity: 0.34,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      this.disposables.push(glowMat);
      this.createRibbon(
        frames,
        widthScale,
        true,
        [
          [side * (hw + 2.25), 0.45],
          [side * (hw + 2.35), 1.42],
          [side * (hw + 3.15), 1.42],
        ],
        glowMat,
        { skip: (i) => gapMask[i], renderOrder: 2 },
      );
    }

    // Boost pads on main loop
    this.padMat = new THREE.MeshBasicMaterial({
      color: 0xa3ff3c,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    this.disposables.push(this.padMat);

    for (const i0 of this.data.boostPadIndices) {
      this.createRibbon(frames, widthScale, true, [[-5.2, 0.08], [5.2, 0.08]], this.padMat, {
        skip: (i) => {
          const rel = (i - i0 + N) % N;
          return rel >= 16 || rel % 4 >= 2;
        },
      });
    }

    // Hexagonal Low-Poly support pillars beneath elevated main-loop sections
    const pillarFrames = frames.filter((_, i) => i % 28 === 0 && frames[i].p.y > 3.6);
    if (pillarFrames.length > 0) {
      const pGeo = new THREE.CylinderGeometry(1.1, 1.45, 1, 6);
      const pMat = new THREE.MeshStandardMaterial({
        color: 0x1a2236,
        flatShading: true,
        roughness: 0.78,
        metalness: 0.25,
      });
      const pillars = new THREE.InstancedMesh(pGeo, pMat, pillarFrames.length);
      const dummy = new THREE.Object3D();
      pillarFrames.forEach((f, idx) => {
        const h = f.p.y + 2.2; // down to y = -3.2
        dummy.position.set(f.p.x, f.p.y - 1.15 - h * 0.5, f.p.z);
        dummy.scale.set(1, h, 1);
        dummy.updateMatrix();
        pillars.setMatrixAt(idx, dummy.matrix);
      });
      pillars.instanceMatrix.needsUpdate = true;
      pillars.computeBoundingSphere();
      this.scene.add(pillars);
      this.disposables.push(pGeo, pMat);
    }
  }

  private buildBranchTrack(
    branch: BranchData,
    albedoMap: THREE.CanvasTexture,
    roughnessMap: THREE.CanvasTexture,
    withHighRoadBoostAndPillars: boolean,
  ): void {
    const hw = branch.halfWidth;
    const m = branch.frames.length - 1;
    const ds = branch.length / m;
    const unitScale = () => 1;

    // 1. Textured asphalt deck
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: albedoMap,
      roughnessMap,
      roughness: 0.8,
      metalness: 0.12,
      envMapIntensity: 0.35,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    this.disposables.push(deckMat);
    this.createRibbon(branch.frames, unitScale, false, [[-hw, 0.02], [hw, 0.02]], deckMat, {
      uCoords: [0, 1],
      vRepeatPerMeter: 0.045,
      ds,
      receiveShadow: true,
    });

    // 2. Solid 3D underside box profile
    const underMat = new THREE.MeshStandardMaterial({
      color: 0x0b1120,
      roughness: 0.84,
      metalness: 0.25,
      side: THREE.DoubleSide,
    });
    this.disposables.push(underMat);
    this.createRibbon(
      branch.frames,
      unitScale,
      false,
      [[-hw - 0.5, 0], [-hw - 0.5, -0.85], [hw + 0.5, -0.85], [hw + 0.5, 0]],
      underMat,
      {
        ds,
        skip: (i) => branch.skipLeftRail[i] && branch.skipRightRail[i],
      },
    );

    // 3. Branch center dashed line
    const centerMat = new THREE.MeshBasicMaterial({
      color: branch.accentColor,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.disposables.push(centerMat);
    this.createRibbon(branch.frames, unitScale, false, [[-0.12, 0.05], [0.12, 0.05]], centerMat, {
      ds,
      skip: (i) => i % 6 >= 3 || i < 4 || i > m - 4,
    });

    // 4. Raised side curbs + top-capped glowing neon rails + additive glow halo
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x26324d,
      roughness: 0.55,
      metalness: 0.35,
      side: THREE.DoubleSide,
    });
    const neonMat = new THREE.MeshBasicMaterial({
      color: branch.accentColor,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    const glowMat = new THREE.MeshBasicMaterial({
      color: branch.accentColor,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.disposables.push(wallMat, neonMat, glowMat);

    for (const s of [-1, 1] as const) {
      const skipRail = (i: number) =>
        s === -1 ? branch.skipLeftRail[i] : branch.skipRightRail[i];

      this.createRibbon(
        branch.frames,
        unitScale,
        false,
        [
          [s * hw, 0.02],
          [s * hw, 0.85],
          [s * (hw + 0.52), 0.85],
          [s * (hw + 0.52), -0.85],
        ],
        wallMat,
        { ds, skip: skipRail },
      );

      this.createRibbon(
        branch.frames,
        unitScale,
        false,
        [
          [s * (hw - 0.04), 0.5],
          [s * (hw - 0.04), 0.88],
          [s * (hw + 0.48), 0.88],
        ],
        neonMat,
        { ds, skip: skipRail },
      );

      this.createRibbon(
        branch.frames,
        unitScale,
        false,
        [
          [s * (hw - 0.14), 0.3],
          [s * (hw - 0.1), 1.04],
          [s * (hw + 0.58), 1.04],
        ],
        glowMat,
        { ds, skip: skipRail, renderOrder: 2 },
      );
    }

    // 5. Hexagonal Low-Poly structural pillars under elevated branch segments
    const pillarSamples = branch.frames.filter(
      (f, i) => i > 6 && i < m - 6 && i % 6 === 0 && f.p.y > (withHighRoadBoostAndPillars ? 3.2 : 3.8),
    );
    if (pillarSamples.length > 0) {
      const pGeo = new THREE.CylinderGeometry(0.75, 1.0, 1, 6);
      const pMat = new THREE.MeshStandardMaterial({
        color: 0x1b2438,
        flatShading: true,
        roughness: 0.74,
        metalness: 0.3,
      });
      const collarGeo = new THREE.CylinderGeometry(1.05, 1.05, 0.38, 6);
      const collarMat = new THREE.MeshBasicMaterial({ color: branch.accentColor });

      const pillars = new THREE.InstancedMesh(pGeo, pMat, pillarSamples.length);
      const collars = new THREE.InstancedMesh(collarGeo, collarMat, pillarSamples.length);
      const dummy = new THREE.Object3D();

      pillarSamples.forEach((f, idx) => {
        const h = f.p.y + 2.35;
        dummy.position.set(f.p.x, f.p.y - 0.85 - h * 0.5, f.p.z);
        dummy.scale.set(1, h, 1);
        dummy.updateMatrix();
        pillars.setMatrixAt(idx, dummy.matrix);

        dummy.position.set(f.p.x, f.p.y - 1.1, f.p.z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        collars.setMatrixAt(idx, dummy.matrix);
      });
      pillars.instanceMatrix.needsUpdate = true;
      pillars.computeBoundingSphere();
      collars.instanceMatrix.needsUpdate = true;
      collars.computeBoundingSphere();

      this.scene.add(pillars, collars);
      this.disposables.push(pGeo, pMat, collarGeo, collarMat);
    }

    // 6. Apex boost pad on High Road skybridge
    if (withHighRoadBoostAndPillars) {
      const iStart = Math.floor(m * this.hiPadRange[0]);
      const iEnd = Math.floor(m * this.hiPadRange[1]);
      this.createRibbon(branch.frames, unitScale, false, [[-2.3, 0.07], [2.3, 0.07]], this.padMat, {
        ds,
        skip: (i) => i < iStart || i > iEnd || i % 3 >= 2,
      });
    }
  }

  private buildStartGantry(startTex: THREE.CanvasTexture): void {
    const startIdx = findNearestIndex(this.data.points, -100, 0);
    const f = this.data.frames[startIdx];
    const rw = this.data.halfWidths[startIdx];

    const gantry = new THREE.Group();
    gantry.position.copy(f.p);
    const basis = new THREE.Matrix4().makeBasis(f.r, f.u, f.t);
    gantry.quaternion.setFromRotationMatrix(basis);

    // Flush checkered start/finish line cleanly between white edge lines
    const lineGeo = new THREE.PlaneGeometry(rw * 1.88, 4.4);
    lineGeo.rotateX(-Math.PI / 2);
    const lineMat = new THREE.MeshBasicMaterial({
      map: startTex,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const lineMesh = new THREE.Mesh(lineGeo, lineMat);
    lineMesh.position.set(0, 0.05, 0);
    gantry.add(lineMesh);

    // Faceted Low-Poly steel gantry arch seated outside the shoulders
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      flatShading: true,
      roughness: 0.48,
      metalness: 0.62,
    });
    const cyanGlowMat = new THREE.MeshBasicMaterial({ color: 0x22d3ee });
    const orangeGlowMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });

    const span = rw * 2 + 5.6;
    const height = 9.8;
    const postGeo = new THREE.CylinderGeometry(0.68, 0.85, height, 6);
    const stripGeo = new THREE.BoxGeometry(0.2, height - 1.4, 0.25);

    for (const side of [-1, 1] as const) {
      const post = new THREE.Mesh(postGeo, steelMat);
      post.position.set(side * (rw + 2.78), height * 0.5 - 0.5, 0);
      gantry.add(post);

      const strip = new THREE.Mesh(stripGeo, side === -1 ? cyanGlowMat : orangeGlowMat);
      strip.position.set(side * (rw + 2.08), height * 0.5, 0.45);
      gantry.add(strip);
    }

    // Overhead angled low-poly bridge truss + dual neon light bar
    const beamGeo = new THREE.BoxGeometry(span + 1.4, 1.5, 1.6);
    const beam = new THREE.Mesh(beamGeo, steelMat);
    beam.position.set(0, height - 0.4, 0);
    gantry.add(beam);

    const signGeo = new THREE.BoxGeometry(span - 4.4, 0.48, 1.74);
    const sign = new THREE.Mesh(signGeo, cyanGlowMat);
    sign.position.set(0, height - 0.4, 0);
    gantry.add(sign);

    this.scene.add(gantry);
    this.disposables.push(
      lineGeo,
      lineMat,
      steelMat,
      cyanGlowMat,
      orangeGlowMat,
      postGeo,
      stripGeo,
      beamGeo,
      signGeo,
    );
  }

  private buildTracksidePylons(): void {
    const { N, frames, halfWidths, skipLeftBarrier, skipRightBarrier } = this.data;
    const startIdx = findNearestIndex(this.data.points, -100, 0);

    const placements: Array<{ pos: THREE.Vector3; quat: THREE.Quaternion; color: number }> = [];
    const tmpMat = new THREE.Matrix4();

    for (let i = 20; i < N; i += 44) {
      // Avoid overlapping the Start gantry
      if (Math.abs(((i - startIdx + N) % N)) < 18 || Math.abs(((startIdx - i + N) % N)) < 18) {
        continue;
      }
      const f = frames[i];
      const rw = halfWidths[i];
      for (const side of [-1, 1] as const) {
        if ((side === -1 && skipLeftBarrier[i]) || (side === 1 && skipRightBarrier[i])) {
          continue;
        }
        const pos = f.p.clone().addScaledVector(f.r, side * (rw + 2.8)).addScaledVector(f.u, 0.9);
        const inward = f.r.clone().multiplyScalar(-side);
        tmpMat.makeBasis(inward, f.u, f.t);
        const quat = new THREE.Quaternion().setFromRotationMatrix(tmpMat);
        placements.push({
          pos,
          quat,
          color: side === -1 ? 0x22d3ee : 0xf97316,
        });
      }
    }

    if (placements.length === 0) return;

    const mastGeo = new THREE.BoxGeometry(0.24, 5.4, 0.3);
    mastGeo.translate(0, 2.7, 0);
    const mastMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.5,
      metalness: 0.65,
    });
    const armGeo = new THREE.BoxGeometry(1.7, 0.2, 0.28);
    armGeo.translate(0.75, 5.35, 0);
    const lampGeo = new THREE.BoxGeometry(1.1, 0.14, 0.22);
    lampGeo.translate(0.95, 5.22, 0);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

    const masts = new THREE.InstancedMesh(mastGeo, mastMat, placements.length);
    const arms = new THREE.InstancedMesh(armGeo, mastMat, placements.length);
    const lamps = new THREE.InstancedMesh(lampGeo, lampMat, placements.length);

    const dummy = new THREE.Object3D();
    const col = new THREE.Color();

    placements.forEach((pl, idx) => {
      dummy.position.copy(pl.pos);
      dummy.quaternion.copy(pl.quat);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      masts.setMatrixAt(idx, dummy.matrix);
      arms.setMatrixAt(idx, dummy.matrix);
      lamps.setMatrixAt(idx, dummy.matrix);
      lamps.setColorAt(idx, col.setHex(pl.color));
    });

    masts.instanceMatrix.needsUpdate = true;
    arms.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
    masts.computeBoundingSphere();
    arms.computeBoundingSphere();
    lamps.computeBoundingSphere();

    this.scene.add(masts, arms, lamps);
    this.disposables.push(mastGeo, mastMat, armGeo, lampGeo, lampMat);
  }

  private buildPickups(): void {
    // Blur-style faceted Low-Poly power-up crystals + rotating diamond rings
    const pkGeo = new THREE.OctahedronGeometry(0.92, 0);
    const ringGeo = new THREE.TorusGeometry(1.38, 0.08, 4, 4);
    const palette = [0xff4fd8, 0x22d3ee, 0xf59e0b];

    const coreMats = palette.map(
      (hex) =>
        new THREE.MeshStandardMaterial({
          color: hex,
          emissive: hex,
          emissiveIntensity: 0.95,
          flatShading: true,
          roughness: 0.22,
          metalness: 0.3,
        }),
    );
    const ringMats = palette.map(
      (hex) =>
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.78,
        }),
    );
    this.disposables.push(pkGeo, ringGeo, ...coreMats, ...ringMats);

    PICKUP_ROW_XZ.forEach(([x, z], rowIdx) => {
      const idx = findNearestIndex(this.data.points, x, z);
      const f = this.data.frames[idx];
      const scale = this.data.halfWidths[idx] / BASE_HALF_WIDTH;
      const laneOffsets = [-5.5, 0, 5.5];
      laneOffsets.forEach((lat, laneIdx) => {
        const colorIdx = (rowIdx + laneIdx) % palette.length;
        const pos = f.p
          .clone()
          .addScaledVector(f.r, lat * scale)
          .addScaledVector(f.u, 1.85);

        const core = new THREE.Mesh(pkGeo, coreMats[colorIdx]);
        core.position.copy(pos);
        this.scene.add(core);
        this.pickupCores.push(core);

        const ring = new THREE.Mesh(ringGeo, ringMats[colorIdx]);
        ring.position.copy(pos);
        this.scene.add(ring);
        this.pickupRings.push(ring);
      });
    });
  }

  private renderMinimapBase(): HTMLCanvasElement {
    const W = this.mmW;
    const sx = (x: number) => 10 + ((x - this.mmBx[0]) / (this.mmBx[1] - this.mmBx[0])) * (W - 20);
    const sz = (z: number) => 10 + ((z - this.mmBz[0]) / (this.mmBz[1] - this.mmBz[0])) * (W - 20);

    const base = document.createElement('canvas');
    base.width = W;
    base.height = W;
    const bc = base.getContext('2d')!;

    // Main loop
    bc.lineCap = 'round';
    bc.lineJoin = 'round';
    bc.lineWidth = 4;
    bc.strokeStyle = '#22d3ee';
    bc.beginPath();
    this.data.points.forEach((p, i) => {
      if (i === 0) bc.moveTo(sx(p.x), sz(p.z));
      else bc.lineTo(sx(p.x), sz(p.z));
    });
    bc.closePath();
    bc.stroke();

    // Orange Shortcut
    bc.lineWidth = 2.6;
    bc.strokeStyle = '#f97316';
    bc.beginPath();
    this.data.shortcut.frames.forEach((f, i) => {
      if (i === 0) bc.moveTo(sx(f.p.x), sz(f.p.z));
      else bc.lineTo(sx(f.p.x), sz(f.p.z));
    });
    bc.stroke();

    // Cyan High Road
    bc.lineWidth = 2.6;
    bc.strokeStyle = '#7dd3fc';
    bc.beginPath();
    this.data.highroad.frames.forEach((f, i) => {
      if (i === 0) bc.moveTo(sx(f.p.x), sz(f.p.z));
      else bc.lineTo(sx(f.p.x), sz(f.p.z));
    });
    bc.stroke();

    // Boost pads
    bc.fillStyle = '#a3ff3c';
    this.data.boostPadIndices.forEach((i0) => {
      const p = this.data.points[(i0 + 8) % this.data.N];
      bc.fillRect(sx(p.x) - 2.5, sz(p.z) - 2.5, 5, 5);
    });

    // Start marker
    const startIdx = findNearestIndex(this.data.points, -100, 0);
    const sp = this.data.points[startIdx];
    bc.fillStyle = '#ffffff';
    bc.fillRect(sx(sp.x) - 2, sz(sp.z) - 4, 4, 8);

    return base;
  }

  private bindEvents(): void {
    const cv = this.renderer.domElement;

    const onPointerDown = (e: PointerEvent) => {
      cv.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, [e.clientX, e.clientY]);
      this.dragging = true;
      this.transitioning = false;
      this.pinchDist = 0;
    };

    const onPointerMove = (e: PointerEvent) => {
      const prev = this.pointers.get(e.pointerId);
      if (!prev) return;
      const curr: [number, number] = [e.clientX, e.clientY];
      if (this.pointers.size === 1 && this.mode === 'orbit') {
        this.yaw -= (curr[0] - prev[0]) * 0.0055;
        this.pitch = Math.max(0.08, Math.min(1.48, this.pitch + (curr[1] - prev[1]) * 0.0055));
        this.targetYaw = this.yaw;
        this.targetPitch = this.pitch;
      }
      this.pointers.set(e.pointerId, curr);
      if (this.pointers.size === 2 && this.mode === 'orbit') {
        const [a, b] = [...this.pointers.values()];
        const q = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (this.pinchDist > 0) {
          this.orbitDist = Math.max(60, Math.min(1800, (this.orbitDist * this.pinchDist) / q));
          this.targetOrbitDist = this.orbitDist;
        }
        this.pinchDist = q;
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) this.dragging = false;
      this.pinchDist = 0;
    };

    const onWheel = (e: WheelEvent) => {
      if (this.mode !== 'orbit') return;
      this.transitioning = false;
      this.orbitDist = Math.max(60, Math.min(1800, this.orbitDist * (1 + e.deltaY * 0.001)));
      this.targetOrbitDist = this.orbitDist;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      this.keys.add(e.code);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      this.keys.delete(e.code);
    };

    const onBlur = () => {
      this.keys.clear();
      this.pointers.clear();
      this.dragging = false;
    };

    const onContextLost = (e: Event) => {
      e.preventDefault();
      this.onContextLostChange?.(true);
    };

    const onContextRestored = () => {
      this.onContextLostChange?.(false);
    };

    cv.addEventListener('pointerdown', onPointerDown);
    cv.addEventListener('pointermove', onPointerMove);
    cv.addEventListener('pointerup', onPointerUp);
    cv.addEventListener('pointercancel', onPointerUp);
    cv.addEventListener('wheel', onWheel, { passive: true });
    cv.addEventListener('webglcontextlost', onContextLost);
    cv.addEventListener('webglcontextrestored', onContextRestored);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    this.disposables.push({
      dispose: () => {
        cv.removeEventListener('pointerdown', onPointerDown);
        cv.removeEventListener('pointermove', onPointerMove);
        cv.removeEventListener('pointerup', onPointerUp);
        cv.removeEventListener('pointercancel', onPointerUp);
        cv.removeEventListener('wheel', onWheel);
        cv.removeEventListener('webglcontextlost', onContextLost);
        cv.removeEventListener('webglcontextrestored', onContextRestored);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onBlur);
      },
    });
  }

  private resolveSectionName(pos: THREE.Vector3): string {
    if (this.activeBranch?.id === 'shortcut') return 'Shortcut';
    if (this.activeBranch?.id === 'highroad') return 'High Road';

    let bestLabel = 'Start';
    let bestDist = Number.POSITIVE_INFINITY;
    for (const sec of TRACK_SECTIONS) {
      if (sec.id === 'shortcut' || sec.id === 'highroad') continue;
      const d = (pos.x - sec.x) ** 2 + (pos.z - sec.z) ** 2;
      if (d < bestDist) {
        bestDist = d;
        bestLabel = sec.label;
      }
    }
    return bestLabel;
  }

  private tick = (): void => {
    if (this.disposed) return;

    const now = performance.now();
    const dt = Math.min(Math.max((now - this.lastPerfMs) * 0.001, 0.001), 0.05);
    this.lastPerfMs = now;
    const tm = (now - this.startPerfMs) * 0.001;
    const { N, ds, length, curvatures, halfWidths, shortcut, highroad } = this.data;

    // Update boost & speed
    this.boostTimer = Math.max(0, this.boostTimer - dt);
    const steerLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const steerRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const steerInput = (steerRight ? 1 : 0) - (steerLeft ? 1 : 0);

    if (this.activeBranch) {
      const targetSpeed = 68 * (this.boostTimer > 0 ? 1.55 : 1);
      this.speed += (targetSpeed - this.speed) * Math.min(1, dt * (this.boostTimer > 0 ? 4 : 1.6));
      const prevU = this.branchDist / this.activeBranch.length;
      this.branchDist += this.speed * dt;
      const currU = this.branchDist / this.activeBranch.length;

      // High Road apex boost pad
      if (
        this.activeBranch.id === 'highroad' &&
        currU >= this.hiPadRange[0] &&
        currU <= this.hiPadRange[1] &&
        !(prevU >= this.hiPadRange[0] && prevU <= this.hiPadRange[1])
      ) {
        this.boostTimer = 1.6;
      }

      const maxLat = this.activeBranch.halfWidth * 0.62;
      this.lateralOffset = THREE.MathUtils.clamp(
        this.lateralOffset + steerInput * 10 * dt,
        -maxLat,
        maxLat,
      );
      if (steerInput === 0) {
        this.lateralOffset = THREE.MathUtils.damp(this.lateralOffset, 0, 2.2, dt);
      }

      if (this.branchDist >= this.activeBranch.length) {
        this.distAlong = (this.activeBranch.exitIndex * ds) % length;
        this.activeBranch = null;
        this.lateralOffset = 0;
      } else {
        sampleBranchAt(this.activeBranch, currU, _vPos, _vTan, _vUp, _vRight);
      }
    }

    if (!this.activeBranch) {
      const prevSample = this.distAlong / ds;
      const idx = Math.floor(prevSample) % N;
      const targetSpeed =
        (78 - Math.min(40, Math.abs(curvatures[idx]) * 1350)) *
        (this.boostTimer > 0 ? 1.58 : 1);
      this.speed += (targetSpeed - this.speed) * Math.min(1, dt * (this.boostTimer > 0 ? 4 : 1.5));

      this.distAlong = (this.distAlong + this.speed * dt) % length;
      const nextSample = this.distAlong / ds;
      const nextIdx = Math.floor(nextSample) % N;

      // Boost pad check
      for (const p0 of this.data.boostPadIndices) {
        const prevRel = (prevSample - p0 + N) % N;
        const nextRel = (nextSample - p0 + N) % N;
        if (nextRel < 16 && prevRel >= 16) {
          this.boostTimer = 1.6;
        }
      }

      // Branch entry triggers based on selected route mode
      const prevIdx = Math.floor(prevSample) % N;
      const crossed = (targetIdx: number) => {
        const span = (nextIdx - prevIdx + N) % N;
        const off = (targetIdx - prevIdx + N) % N;
        return span > 0 && span < 20 && off <= span;
      };

      if (
        (this.routeMode === 'tour' || this.routeMode === 'shortcut') &&
        crossed(shortcut.entryIndex)
      ) {
        this.activeBranch = shortcut;
        this.branchDist = 0;
        sampleBranchAt(shortcut, 0, _vPos, _vTan, _vUp, _vRight);
      } else if (
        (this.routeMode === 'tour' || this.routeMode === 'highroad') &&
        crossed(highroad.entryIndex)
      ) {
        this.activeBranch = highroad;
        this.branchDist = 0;
        sampleBranchAt(highroad, 0, _vPos, _vTan, _vUp, _vRight);
      } else {
        const maxLat = halfWidths[nextIdx] * 0.68;
        this.lateralOffset = THREE.MathUtils.clamp(
          this.lateralOffset + steerInput * 13 * dt,
          -maxLat,
          maxLat,
        );
        if (steerInput === 0) {
          this.lateralOffset = THREE.MathUtils.damp(this.lateralOffset, 0, 1.8, dt);
        }
        sampleMainTrackAt(this.data, nextSample, _vPos, _vTan, _vUp, _vRight);
      }
    }

    // Position car with lateral offset & contact shadow flush on deck
    _vPos.addScaledVector(_vRight, this.lateralOffset);
    this.carRig.group.position.copy(_vPos).addScaledVector(_vUp, 0.04);
    _vTmp.copy(_vRight).negate();
    this.carRig.group.quaternion.setFromRotationMatrix(_mx.makeBasis(_vTmp, _vUp, _vTan));

    // Wheel rotation & boost flame feedback
    const wheelSpin = (this.speed * dt) / 0.36;
    for (const w of this.carRig.wheels) {
      w.rotation.x += wheelSpin;
    }
    const flameScale = this.boostTimer > 0 ? 1.85 + Math.sin(tm * 36) * 0.35 : 0.45 + Math.sin(tm * 24) * 0.08;
    for (const f of this.carRig.boostFlames) {
      f.scale.set(1, 1, flameScale);
    }

    // Update camera
    if (this.mode === 'drive') {
      const k = Math.min(1, 1 - Math.exp(-7.5 * dt));
      _vCamDesired
        .copy(_vPos)
        .addScaledVector(_vTan, -(11.5 + this.speed * 0.075))
        .addScaledVector(_vUp, 4.3 + (this.boostTimer > 0 ? 0.45 : 0));
      this.camera.position.lerp(_vCamDesired, k);
      this.camera.up.lerp(_vUp, k).normalize();

      _vLookDesired.copy(_vPos).addScaledVector(_vTan, 24).addScaledVector(_vUp, 1.3);
      this.cameraLook.lerp(_vLookDesired, Math.min(1, k * 1.45));
      this.camera.lookAt(this.cameraLook);

      const targetFov = 58 + (this.boostTimer > 0 ? 10 : Math.max(0, (this.speed - 55) * 0.12));
      if (Math.abs(this.camera.fov - targetFov) > 0.05) {
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 6, dt);
        this.camera.updateProjectionMatrix();
      }
    } else {
      if (this.transitioning) {
        const lambda = 5.5;
        this.focusPoint.lerp(this.targetFocusPoint, 1 - Math.exp(-lambda * dt));
        this.orbitDist = THREE.MathUtils.damp(this.orbitDist, this.targetOrbitDist, lambda, dt);
        this.pitch = THREE.MathUtils.damp(this.pitch, this.targetPitch, lambda, dt);
        this.yaw = THREE.MathUtils.damp(this.yaw, this.targetYaw, lambda, dt);
        if (
          this.focusPoint.distanceTo(this.targetFocusPoint) < 0.4 &&
          Math.abs(this.orbitDist - this.targetOrbitDist) < 0.8
        ) {
          this.transitioning = false;
        }
      } else if (!this.dragging && this.orbitDist > 520) {
        this.yaw += dt * 0.07;
      }

      const cp = Math.cos(this.pitch);
      this.camera.position.set(
        this.focusPoint.x + Math.sin(this.yaw) * cp * this.orbitDist,
        this.focusPoint.y + Math.sin(this.pitch) * this.orbitDist,
        this.focusPoint.z + Math.cos(this.yaw) * cp * this.orbitDist,
      );
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.focusPoint);

      if (Math.abs(this.camera.fov - 58) > 0.05) {
        this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 58, 6, dt);
        this.camera.updateProjectionMatrix();
      }
    }

    // Animate Blur-style low-poly pickups & boost pads
    for (let j = 0; j < this.pickupCores.length; j++) {
      const core = this.pickupCores[j];
      const ring = this.pickupRings[j];
      core.rotation.y = tm * 2.1 + j;
      core.rotation.x = tm * 1.1;
      ring.rotation.y = -tm * 1.8 + j;
      ring.rotation.z = tm * 1.4;
    }
    this.padMat.opacity = 0.55 + 0.45 * Math.abs(Math.sin(tm * 6.5));

    // Update minimap live car position
    const W = this.mmW;
    const sx = (x: number) => 10 + ((x - this.mmBx[0]) / (this.mmBx[1] - this.mmBx[0])) * (W - 20);
    const sz = (z: number) => 10 + ((z - this.mmBz[0]) / (this.mmBz[1] - this.mmBz[0])) * (W - 20);
    const cx = sx(_vPos.x);
    const cz = sz(_vPos.z);

    this.minimapCtx.clearRect(0, 0, W, W);
    this.minimapCtx.drawImage(this.minimapBase, 0, 0);
    this.minimapCtx.fillStyle = '#ffffff';
    this.minimapCtx.beginPath();
    this.minimapCtx.arc(cx, cz, 5.2, 0, Math.PI * 2);
    this.minimapCtx.fill();
    this.minimapCtx.fillStyle = '#f97316';
    this.minimapCtx.beginPath();
    this.minimapCtx.arc(cx, cz, 3.6, 0, Math.PI * 2);
    this.minimapCtx.fill();

    // Throttled telemetry updates to React HUD (<= 10Hz or discrete changes)
    const kmh = Math.round(this.speed * 3.6);
    const boosting = this.boostTimer > 0;
    const seg = this.resolveSectionName(_vPos);
    if (
      tm - this.lastTelemetryEmit >= 0.12 &&
      (kmh !== this.lastKmh || boosting !== this.lastBoost || seg !== this.lastSegment)
    ) {
      this.lastTelemetryEmit = tm;
      this.lastKmh = kmh;
      this.lastBoost = boosting;
      this.lastSegment = seg;
      this.onTelemetry({ speedKmh: kmh, boosting, activeSegment: seg });
    }

    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = requestAnimationFrame(this.tick);
    }
  };

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (!gl || typeof gl.fenceSync !== 'function') {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement) {
      this.renderer.domElement.parentElement.removeChild(this.renderer.domElement);
    }
  }
}
