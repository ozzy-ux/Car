import * as THREE from 'three';

export interface RacerCarRig {
  group: THREE.Group;
  wheels: THREE.Mesh[];
  boostFlames: THREE.Mesh[];
  headlightBeam: THREE.Mesh;
  dispose: () => void;
}

export function buildRacerCar(
  shadowTex: THREE.CanvasTexture,
  headlightTex: THREE.CanvasTexture,
): RacerCarRig {
  const group = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // Faceted Low-Poly arcade racer materials
  const bodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe2ecff,
      metalness: 0.48,
      roughness: 0.3,
      flatShading: true,
    }),
  );
  const accentBodyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      metalness: 0.35,
      roughness: 0.35,
      flatShading: true,
    }),
  );
  const trimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x101829,
      metalness: 0.2,
      roughness: 0.82,
      flatShading: true,
    }),
  );
  const canopyMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0a2138,
      emissive: 0x083354,
      emissiveIntensity: 0.5,
      metalness: 0.4,
      roughness: 0.14,
      flatShading: true,
    }),
  );
  const cyanNeonMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x22d3ee }));
  const tailMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xff2e4c }));
  const tireMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x0d121c,
      metalness: 0.1,
      roughness: 0.9,
      flatShading: true,
    }),
  );
  const rimMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      metalness: 0.85,
      roughness: 0.22,
      flatShading: true,
    }),
  );
  const flameMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );

  // 1. Primary silhouette: Sharp faceted low-poly wedge hull
  const sideProfile = new THREE.Shape();
  sideProfile.moveTo(-2.28, 0.22);
  sideProfile.lineTo(2.22, 0.22);
  sideProfile.lineTo(2.38, 0.4);
  sideProfile.lineTo(1.22, 0.65);
  sideProfile.lineTo(-0.98, 0.74);
  sideProfile.lineTo(-2.26, 0.68);
  sideProfile.closePath();

  const bodyGeo = trackGeo(
    new THREE.ExtrudeGeometry(sideProfile, {
      depth: 1.72,
      bevelEnabled: true,
      bevelThickness: 0.12,
      bevelSize: 0.08,
      bevelSegments: 1, // crisp single-chamfer low-poly bevel
    }),
  );
  bodyGeo.rotateY(-Math.PI / 2);
  bodyGeo.translate(0.86, 0, 0);
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.castShadow = true;
  group.add(bodyMesh);

  // Hood racing stripe (Blur-style cyan chevron)
  const stripeGeo = trackGeo(new THREE.BoxGeometry(0.56, 0.06, 1.55));
  const stripeMesh = new THREE.Mesh(stripeGeo, accentBodyMat);
  stripeMesh.position.set(0, 0.54, 1.28);
  stripeMesh.rotation.x = 0.19;
  group.add(stripeMesh);

  // 2. Angular front splitter, side skirts & rear diffuser
  const skirtGeo = trackGeo(new THREE.BoxGeometry(2.12, 0.16, 4.76));
  const skirtMesh = new THREE.Mesh(skirtGeo, trimMat);
  skirtMesh.position.set(0, 0.18, 0.03);
  group.add(skirtMesh);

  // 3. Faceted low-poly cockpit canopy
  const canopyProfile = new THREE.Shape();
  canopyProfile.moveTo(-1.05, 0);
  canopyProfile.lineTo(0.95, 0);
  canopyProfile.lineTo(0.32, 0.42);
  canopyProfile.lineTo(-0.68, 0.42);
  canopyProfile.closePath();

  const canopyGeo = trackGeo(
    new THREE.ExtrudeGeometry(canopyProfile, {
      depth: 1.08,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.06,
      bevelSegments: 1,
    }),
  );
  canopyGeo.rotateY(-Math.PI / 2);
  canopyGeo.translate(0.54, 0.64, -0.16);
  const canopyMesh = new THREE.Mesh(canopyGeo, canopyMat);
  group.add(canopyMesh);

  // 4. Faceted GT Spoiler wing + angled twin pylons
  const wingGeo = trackGeo(new THREE.BoxGeometry(2.22, 0.09, 0.46));
  const wingMesh = new THREE.Mesh(wingGeo, trimMat);
  wingMesh.position.set(0, 1.08, -2.06);
  group.add(wingMesh);

  const wingEdgeGeo = trackGeo(new THREE.BoxGeometry(2.24, 0.05, 0.08));
  const wingEdge = new THREE.Mesh(wingEdgeGeo, cyanNeonMat);
  wingEdge.position.set(0, 1.1, -2.3);
  group.add(wingEdge);

  const pylonGeo = trackGeo(new THREE.BoxGeometry(0.1, 0.38, 0.24));
  for (const sx of [-0.64, 0.64]) {
    const pylon = new THREE.Mesh(pylonGeo, trimMat);
    pylon.position.set(sx, 0.88, -2.0);
    pylon.rotation.x = -0.18;
    group.add(pylon);
  }

  // 5. Headlight bar & tail light bar
  const headGeo = trackGeo(new THREE.BoxGeometry(1.7, 0.1, 0.08));
  const headMesh = new THREE.Mesh(headGeo, cyanNeonMat);
  headMesh.position.set(0, 0.4, 2.4);
  group.add(headMesh);

  const tailGeo = trackGeo(new THREE.BoxGeometry(1.78, 0.13, 0.09));
  const tailMesh = new THREE.Mesh(tailGeo, tailMat);
  tailMesh.position.set(0, 0.5, -2.3);
  group.add(tailMesh);

  // 6. Four 8-sided low-poly wheel assemblies
  const tireGeo = trackGeo(new THREE.CylinderGeometry(0.37, 0.37, 0.34, 8));
  tireGeo.rotateZ(Math.PI / 2);
  const rimGeo = trackGeo(new THREE.CylinderGeometry(0.21, 0.21, 0.36, 6));
  rimGeo.rotateZ(Math.PI / 2);

  const wheels: THREE.Mesh[] = [];
  const wheelCoords: [number, number, number][] = [
    [-1.0, 0.37, 1.44],
    [1.0, 0.37, 1.44],
    [-1.04, 0.37, -1.44],
    [1.04, 0.37, -1.44],
  ];
  for (const [wx, wy, wz] of wheelCoords) {
    const wheel = new THREE.Mesh(tireGeo, tireMat);
    wheel.position.set(wx, wy, wz);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    wheel.add(rim);
    group.add(wheel);
    wheels.push(wheel);
  }

  // 7. Twin faceted exhaust thruster cones
  const flameGeo = trackGeo(new THREE.ConeGeometry(0.18, 1.05, 6));
  flameGeo.rotateX(-Math.PI / 2);
  flameGeo.translate(0, 0, -0.52);
  const boostFlames: THREE.Mesh[] = [];
  for (const sx of [-0.44, 0.44]) {
    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(sx, 0.31, -2.32);
    group.add(flame);
    boostFlames.push(flame);
  }

  // 8. Soft additive twin-cone headlight projection
  const beamGeo = trackGeo(new THREE.PlaneGeometry(5.6, 15));
  beamGeo.rotateX(-Math.PI / 2);
  beamGeo.rotateY(Math.PI);
  const beamMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: headlightTex,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  const headlightBeam = new THREE.Mesh(beamGeo, beamMat);
  headlightBeam.position.set(0, 0.08, 9.7);
  group.add(headlightBeam);

  // 9. Grounded contact shadow disc
  const shadowGeo = trackGeo(new THREE.PlaneGeometry(3.5, 5.9));
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
    }),
  );
  const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
  shadowDisc.position.set(0, 0.03, 0);
  group.add(shadowDisc);

  return {
    group,
    wheels,
    boostFlames,
    headlightBeam,
    dispose: () => {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
