import * as THREE from 'three';
import {
  BOOST_PAD_XZ,
  HIGHROAD_SPEC,
  MAIN_CONTROL_POINTS,
  SHORTCUT_SPEC,
  WIDTH_ANCHORS,
  type Vec3Tuple,
} from './circuitData';

export const MAIN_SAMPLES = 1600;
export const BASE_HALF_WIDTH = 12;

export interface TrackFrame {
  p: THREE.Vector3;
  t: THREE.Vector3; // forward unit tangent
  r: THREE.Vector3; // right unit vector (banked)
  u: THREE.Vector3; // up unit vector (banked)
}

export interface BranchSpec {
  id: 'shortcut' | 'highroad';
  entryXZ: [number, number];
  exitXZ: [number, number];
  interiorWaypoints: Vec3Tuple[];
  halfWidth: number;
  accentColor: number;
  samples: number;
}

export interface BranchData {
  id: 'shortcut' | 'highroad';
  entryIndex: number;
  exitIndex: number;
  side: 1 | -1;
  halfWidth: number;
  accentColor: number;
  length: number;
  frames: TrackFrame[];
  // Per-sample flags indicating if left (-1) or right (+1) rail is still inside main road merge zone
  skipLeftRail: boolean[];
  skipRightRail: boolean[];
}

export interface CircuitGeometryData {
  N: number;
  length: number;
  ds: number;
  minY: number;
  maxY: number;
  climbMeters: number;
  points: THREE.Vector3[];
  tangents: THREE.Vector3[];
  curvatures: number[];
  banking: number[];
  frames: TrackFrame[];
  halfWidths: number[];
  shortcut: BranchData;
  highroad: BranchData;
  // Main-loop barrier/kerb/neon skip masks when a branch merges smoothly on that side
  skipLeftBarrier: boolean[];
  skipRightBarrier: boolean[];
  boostPadIndices: number[];
}

function smoothCyclic(values: number[], window: number, passes: number): number[] {
  const n = values.length;
  let arr = values.slice();
  for (let pass = 0; pass < passes; pass++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let j = -window; j <= window; j++) {
        sum += arr[(i + j + n) % n];
      }
      next[i] = sum / (2 * window + 1);
    }
    arr = next;
  }
  return arr;
}

export function findNearestIndex(points: THREE.Vector3[], x: number, z: number): number {
  let best = 0;
  let bestDistSq = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const dx = points[i].x - x;
    const dz = points[i].z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = i;
    }
  }
  return best;
}

function computeBranchData(
  spec: BranchSpec,
  mainFrames: TrackFrame[],
  mainHalfWidths: number[],
  mainPoints: THREE.Vector3[],
): BranchData {
  const entryIndex = findNearestIndex(mainPoints, spec.entryXZ[0], spec.entryXZ[1]);
  const exitIndex = findNearestIndex(mainPoints, spec.exitXZ[0], spec.exitXZ[1]);

  const entryF = mainFrames[entryIndex];
  const exitF = mainFrames[exitIndex];

  // Determine which side (+1 right/orange or -1 left/cyan) the interior curve lies on
  const midWp = spec.interiorWaypoints[Math.floor(spec.interiorWaypoints.length / 2)];
  const toMid = new THREE.Vector3(midWp[0] - entryF.p.x, 0, midWp[2] - entryF.p.z);
  const side: 1 | -1 = toMid.dot(entryF.r) >= 0 ? 1 : -1;

  // Tangent-aligned lead-out and lead-in points so the branch leaves & rejoins flush with main road
  const entryLead = entryF.p
    .clone()
    .addScaledVector(entryF.t, 16)
    .addScaledVector(entryF.r, side * (mainHalfWidths[entryIndex] * 0.52));

  const exitLead = exitF.p
    .clone()
    .addScaledVector(exitF.t, -20)
    .addScaledVector(exitF.r, side * (mainHalfWidths[exitIndex] * 0.48));

  const controlPts: THREE.Vector3[] = [
    entryF.p.clone(),
    entryLead,
    ...spec.interiorWaypoints.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    exitLead,
    exitF.p.clone(),
  ];

  const curve = new THREE.CatmullRomCurve3(controlPts, false, 'centripetal');
  const m = spec.samples;
  const pts = curve.getSpacedPoints(m);
  const len = curve.getLength();

  const frames: TrackFrame[] = [];
  const skipLeftRail: boolean[] = [];
  const skipRightRail: boolean[] = [];

  for (let i = 0; i <= m; i++) {
    const uParam = i / m;
    const p = pts[i];
    const pPrev = pts[Math.max(0, i - 1)];
    const pNext = pts[Math.min(m, i + 1)];
    const t = pNext.clone().sub(pPrev).normalize();
    const flatR = new THREE.Vector3(-t.z, 0, t.x).normalize();
    const flatU = new THREE.Vector3().crossVectors(flatR, t).normalize();

    // Smoothly blend banking from entryF.u -> flatU -> exitF.u so branch ends sit 100% flush on banked main deck
    const entryBlend = Math.max(0, 1 - uParam / 0.18);
    const exitBlend = Math.max(0, (uParam - 0.82) / 0.18);
    const smoothEntry = entryBlend * entryBlend * (3 - 2 * entryBlend);
    const smoothExit = exitBlend * exitBlend * (3 - 2 * exitBlend);

    const up = flatU
      .clone()
      .lerp(entryF.u, smoothEntry)
      .lerp(exitF.u, smoothExit)
      .normalize();
    const right = new THREE.Vector3().crossVectors(t, up).normalize();
    const orthoUp = new THREE.Vector3().crossVectors(right, t).normalize();

    frames.push({ p, t, r: right, u: orthoUp });

    // Check whether each rail edge of the branch still lies inside the main road deck at merge zones
    const leftEdge = p.clone().addScaledVector(right, -spec.halfWidth);
    const rightEdge = p.clone().addScaledVector(right, spec.halfWidth);

    const nearLeftMain = findNearestIndex(mainPoints, leftEdge.x, leftEdge.z);
    const nearRightMain = findNearestIndex(mainPoints, rightEdge.x, rightEdge.z);

    const leftDistXZ = Math.hypot(
      leftEdge.x - mainPoints[nearLeftMain].x,
      leftEdge.z - mainPoints[nearLeftMain].z,
    );
    const leftDY = Math.abs(leftEdge.y - mainPoints[nearLeftMain].y);

    const rightDistXZ = Math.hypot(
      rightEdge.x - mainPoints[nearRightMain].x,
      rightEdge.z - mainPoints[nearRightMain].z,
    );
    const rightDY = Math.abs(rightEdge.y - mainPoints[nearRightMain].y);

    // Keep branch rails clear of main road asphalt & edge lines inside merge zones
    skipLeftRail.push(
      (leftDistXZ < mainHalfWidths[nearLeftMain] + 1.35 && leftDY < 2.4) || i < 3 || i > m - 3,
    );
    skipRightRail.push(
      (rightDistXZ < mainHalfWidths[nearRightMain] + 1.35 && rightDY < 2.4) || i < 3 || i > m - 3,
    );
  }

  return {
    id: spec.id,
    entryIndex,
    exitIndex,
    side,
    halfWidth: spec.halfWidth,
    accentColor: spec.accentColor,
    length: len,
    frames,
    skipLeftRail,
    skipRightRail,
  };
}

export function buildCircuitData(): CircuitGeometryData {
  const N = MAIN_SAMPLES;
  const curve = new THREE.CatmullRomCurve3(
    MAIN_CONTROL_POINTS.map((p) => new THREE.Vector3(...p)),
    true,
    'centripetal',
  );
  const points = curve.getSpacedPoints(N).slice(0, N);
  const length = curve.getLength();
  const ds = length / N;

  const tangents = points.map((_, i) =>
    points[(i + 1) % N].clone().sub(points[(i - 1 + N) % N]).normalize(),
  );

  const rawCurvature = tangents.map((t, i) => {
    const next = tangents[(i + 1) % N];
    return -(t.z * next.x - t.x * next.z) / ds;
  });
  const curvatures = smoothCyclic(rawCurvature, 4, 6);
  const banking = smoothCyclic(
    curvatures.map((k) => Math.max(-0.32, Math.min(0.32, k * 32))),
    10,
    10,
  );

  const frames: TrackFrame[] = points.map((p, i) => {
    const t = tangents[i];
    const flatR = new THREE.Vector3(-t.z, 0, t.x).normalize();
    const flatU = new THREE.Vector3().crossVectors(flatR, t).normalize();
    const b = banking[i];
    const c = Math.cos(b);
    const s = Math.sin(b);
    return {
      p,
      t,
      r: flatR.clone().multiplyScalar(c).addScaledVector(flatU, -s),
      u: flatU.clone().multiplyScalar(c).addScaledVector(flatR, s),
    };
  });

  const sortedAnchors = WIDTH_ANCHORS.map(
    ([x, z, w]) => [findNearestIndex(points, x, z), w] as [number, number],
  ).sort((a, b) => a[0] - b[0]);

  const rawWidths: number[] = [];
  for (let i = 0; i < N; i++) {
    let a = sortedAnchors[sortedAnchors.length - 1];
    let b = sortedAnchors[0];
    for (let j = 0; j < sortedAnchors.length; j++) {
      if (sortedAnchors[j][0] <= i) {
        a = sortedAnchors[j];
        b = sortedAnchors[(j + 1) % sortedAnchors.length];
      }
    }
    const sa = a[0];
    const sb = b[0] + (b[0] <= sa ? N : 0);
    const alpha = Math.min(1, ((i - sa + N) % N) / (sb - sa));
    rawWidths.push(a[1] + (b[1] - a[1]) * alpha);
  }
  const halfWidths = smoothCyclic(rawWidths, 12, 8);

  const shortcut = computeBranchData(SHORTCUT_SPEC, frames, halfWidths, points);
  const highroad = computeBranchData(HIGHROAD_SPEC, frames, halfWidths, points);

  // Open main-track barrier/kerb/neon cleanly at branch merges
  const skipLeftBarrier = new Array<boolean>(N).fill(false);
  const skipRightBarrier = new Array<boolean>(N).fill(false);

  const branches = [shortcut, highroad];
  for (let i = 0; i < N; i++) {
    const f = frames[i];
    const rw = halfWidths[i];
    for (const side of [-1, 1] as const) {
      const edgePt = f.p.clone().addScaledVector(f.r, side * (rw + 1.1));
      let opens = false;
      for (const br of branches) {
        for (let k = 0; k < br.frames.length; k++) {
          const bf = br.frames[k];
          const dx = edgePt.x - bf.p.x;
          const dz = edgePt.z - bf.p.z;
          const dy = Math.abs(edgePt.y - bf.p.y);
          if (dx * dx + dz * dz < (br.halfWidth + 1.05) ** 2 && dy < 2.2) {
            opens = true;
            break;
          }
        }
        if (opens) break;
      }
      if (opens) {
        if (side === -1) skipLeftBarrier[i] = true;
        else skipRightBarrier[i] = true;
      }
    }
  }

  const boostPadIndices = BOOST_PAD_XZ.map(
    ([x, z]) => ((findNearestIndex(points, x, z) - 7) % N + N) % N,
  );

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of points) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  for (const bf of highroad.frames) {
    if (bf.p.y > maxY) maxY = bf.p.y;
  }

  return {
    N,
    length,
    ds,
    minY,
    maxY,
    climbMeters: Math.round(maxY - minY),
    points,
    tangents,
    curvatures,
    banking,
    frames,
    halfWidths,
    shortcut,
    highroad,
    skipLeftBarrier,
    skipRightBarrier,
    boostPadIndices,
  };
}

export function sampleMainTrackAt(
  data: CircuitGeometryData,
  samplePos: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
  outUp: THREE.Vector3,
  outRight: THREE.Vector3,
): void {
  const { N, frames } = data;
  const wrapped = ((samplePos % N) + N) % N;
  const i = Math.floor(wrapped);
  const alpha = wrapped - i;
  const a = frames[i];
  const b = frames[(i + 1) % N];

  outPos.copy(a.p).lerp(b.p, alpha);
  outTan.copy(a.t).lerp(b.t, alpha).normalize();
  outUp.copy(a.u).lerp(b.u, alpha).normalize();
  outRight.crossVectors(outTan, outUp).normalize();
}

export function sampleBranchAt(
  branch: BranchData,
  uParam: number,
  outPos: THREE.Vector3,
  outTan: THREE.Vector3,
  outUp: THREE.Vector3,
  outRight: THREE.Vector3,
): void {
  const m = branch.frames.length - 1;
  const clamped = Math.max(0, Math.min(1, uParam));
  const scaled = clamped * m;
  const i = Math.min(m - 1, Math.floor(scaled));
  const alpha = scaled - i;
  const a = branch.frames[i];
  const b = branch.frames[i + 1];

  outPos.copy(a.p).lerp(b.p, alpha);
  outTan.copy(a.t).lerp(b.t, alpha).normalize();
  outUp.copy(a.u).lerp(b.u, alpha).normalize();
  outRight.crossVectors(outTan, outUp).normalize();
}
