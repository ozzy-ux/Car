import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildCircuitData, sampleBranchAt, sampleMainTrackAt } from './circuitMath';

const data = buildCircuitData();

test('circuit loop length, climb, and width bounds match design', () => {
  assert.ok(data.length > 2600 && data.length < 3100, `Expected ~2.8km track, got ${data.length}`);
  assert.ok(data.climbMeters >= 18 && data.climbMeters <= 22, `Expected ~19m climb, got ${data.climbMeters}`);

  const minW = Math.min(...data.halfWidths);
  const maxW = Math.max(...data.halfWidths);
  assert.ok(minW >= 5 && minW <= 6.2, `Expected narrowest section ~5.4m, got ${minW}`);
  assert.ok(maxW >= 11 && maxW <= 12.2, `Expected widest bowl ~12m, got ${maxW}`);
});

test('banking remains within safe arcade limits and orthonormal frames', () => {
  for (let i = 0; i < data.N; i++) {
    assert.ok(Math.abs(data.banking[i]) <= 0.33, 'Banking exceeded +-0.32 rad');
    const f = data.frames[i];
    assert.ok(Math.abs(f.t.length() - 1) < 1e-4);
    assert.ok(Math.abs(f.r.length() - 1) < 1e-4);
    assert.ok(Math.abs(f.u.length() - 1) < 1e-4);
    assert.ok(Math.abs(f.t.dot(f.u)) < 1e-3, 't and u must be orthogonal');
  }
});

test('shortcut and highroad attach flush to main loop and open barrier gaps cleanly', () => {
  for (const branch of [data.shortcut, data.highroad]) {
    const startMain = data.frames[branch.entryIndex].p;
    const endMain = data.frames[branch.exitIndex].p;
    const startBr = branch.frames[0].p;
    const endBr = branch.frames[branch.frames.length - 1].p;

    assert.ok(startMain.distanceTo(startBr) < 0.05, `${branch.id} start must align with main track`);
    assert.ok(endMain.distanceTo(endBr) < 0.05, `${branch.id} end must align with main track`);

    // Verify branch entry/exit opens a gap on the branch's side barrier where the lane crosses the rail
    const gapMask = branch.side === 1 ? data.skipRightBarrier : data.skipLeftBarrier;
    let entryGapCount = 0;
    let exitGapCount = 0;
    for (let k = 0; k <= 35; k++) {
      if (gapMask[(branch.entryIndex + k) % data.N]) entryGapCount++;
      if (gapMask[(branch.exitIndex - k + data.N) % data.N]) exitGapCount++;
    }
    assert.ok(entryGapCount >= 4, `${branch.id} entry should open main barrier gap (found ${entryGapCount})`);
    assert.ok(exitGapCount >= 4, `${branch.id} exit should open main barrier gap (found ${exitGapCount})`);
  }
});

test('boost pads never overlap branch entry/exit junctions', () => {
  for (const padStart of data.boostPadIndices) {
    const padCenter = (padStart + 8) % data.N;
    for (let offset = -10; offset <= 10; offset++) {
      const idx = (padCenter + offset + data.N) % data.N;
      assert.equal(
        data.skipRightBarrier[idx],
        false,
        `Boost pad near sample ${padCenter} overlaps right branch junction at ${idx}`,
      );
      assert.equal(
        data.skipLeftBarrier[idx],
        false,
        `Boost pad near sample ${padCenter} overlaps left branch junction at ${idx}`,
      );
    }
  }
});

test('sampling helpers interpolate smoothly without NaNs', () => {
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const u = new THREE.Vector3();
  const r = new THREE.Vector3();

  sampleMainTrackAt(data, 123.45, p, t, u, r);
  assert.ok(Number.isFinite(p.x) && Number.isFinite(t.length()) && Math.abs(u.length() - 1) < 1e-4);

  sampleBranchAt(data.highroad, 0.5, p, t, u, r);
  assert.ok(p.y > 14, `High road apex should be elevated >14m, got ${p.y}`);
});
