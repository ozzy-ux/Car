import * as THREE from 'three';

export interface AsphaltTextureSet {
  albedoMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

export function createAsphaltTextures(maxAnisotropy: number): AsphaltTextureSet {
  const size = 256;

  // Deep midnight asphalt albedo
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  cCtx.fillStyle = '#12192b';
  cCtx.fillRect(0, 0, size, size);

  // Subtle darker racing groove
  const grooveGrad = cCtx.createLinearGradient(0, 0, size, 0);
  grooveGrad.addColorStop(0, 'rgba(6, 10, 20, 0.28)');
  grooveGrad.addColorStop(0.28, 'rgba(22, 32, 54, 0.06)');
  grooveGrad.addColorStop(0.5, 'rgba(6, 10, 20, 0.34)');
  grooveGrad.addColorStop(0.72, 'rgba(22, 32, 54, 0.06)');
  grooveGrad.addColorStop(1, 'rgba(6, 10, 20, 0.28)');
  cCtx.fillStyle = grooveGrad;
  cCtx.fillRect(0, 0, size, size);

  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const v = rand();
    cCtx.fillStyle = v > 0.5 ? 'rgba(130, 160, 215, 0.045)' : 'rgba(4, 7, 15, 0.22)';
    cCtx.fillRect(x, y, 1.5, 1.5);
  }

  const albedoMap = new THREE.CanvasTexture(colorCanvas);
  albedoMap.colorSpace = THREE.SRGBColorSpace;
  albedoMap.wrapS = THREE.RepeatWrapping;
  albedoMap.wrapT = THREE.RepeatWrapping;
  albedoMap.anisotropy = maxAnisotropy;

  // Calibrated roughness map (subtle satin tire-track sheen without turning silver)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  rCtx.fillStyle = '#c8c8c8';
  rCtx.fillRect(0, 0, size, size);

  const wetGrad = rCtx.createLinearGradient(0, 0, size, 0);
  wetGrad.addColorStop(0, '#d8d8d8');
  wetGrad.addColorStop(0.28, '#969696');
  wetGrad.addColorStop(0.5, '#b6b6b6');
  wetGrad.addColorStop(0.72, '#969696');
  wetGrad.addColorStop(1, '#d8d8d8');
  rCtx.fillStyle = wetGrad;
  rCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    rCtx.fillStyle = rand() > 0.5 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
    rCtx.fillRect(x, y, 2, 3);
  }

  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = maxAnisotropy;

  return { albedoMap, roughnessMap };
}

export function createStartLineTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const cols = 16;
  const rows = 4;
  const cw = w / cols;
  const ch = h / rows;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#e8f1ff' : '#0b1222';
      ctx.fillRect(c * cw, r * ch, cw, ch);
    }
  }

  ctx.fillStyle = '#22d3ee';
  ctx.fillRect(0, 0, w, 6);
  ctx.fillRect(0, h - 6, w, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(2, 4, 12, 0.88)');
  grad.addColorStop(0.55, 'rgba(2, 4, 12, 0.45)');
  grad.addColorStop(1, 'rgba(2, 4, 12, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createHeadlightBeamTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, w, h);

  // Twin soft conical headlight beams projecting from bottom (bumper) upward (forward)
  for (const cx of [w * 0.34, w * 0.66]) {
    const grad = ctx.createRadialGradient(cx, h - 6, 4, cx, h * 0.35, h * 0.72);
    grad.addColorStop(0, 'rgba(186, 230, 253, 0.62)');
    grad.addColorStop(0.32, 'rgba(56, 189, 248, 0.28)');
    grad.addColorStop(0.7, 'rgba(34, 211, 238, 0.08)');
    grad.addColorStop(1, 'rgba(34, 211, 238, 0)');

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx - 8, h);
    ctx.lineTo(cx - 38, 6);
    ctx.lineTo(cx + 38, 6);
    ctx.lineTo(cx + 8, h);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createGroundGridTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#040712';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(26, 42, 80, 0.26)';
  ctx.lineWidth = 1;
  const step = size / 4;
  for (let i = 1; i < 4; i++) {
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i * step);
    ctx.lineTo(size, i * step);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(34, 211, 238, 0.1)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(140, 140);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

export function createCityWindowTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 128;
  const h = 384;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#050814';
  ctx.fillRect(0, 0, w, h);

  let seed = 4099;
  const rand = () => {
    seed = (seed * 48271) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  for (let y = 10; y < h - 10; y += 10) {
    for (let x = 6; x < w - 6; x += 9) {
      const r = rand();
      if (r < 0.14) {
        ctx.fillStyle = r < 0.09 ? 'rgba(34, 211, 238, 0.48)' : 'rgba(249, 115, 22, 0.4)';
        ctx.fillRect(x, y, 4, 3);
      } else if (r < 0.25) {
        ctx.fillStyle = 'rgba(147, 167, 204, 0.1)';
        ctx.fillRect(x, y, 4, 3);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  return tex;
}
