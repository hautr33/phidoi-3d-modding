import * as THREE from 'three';
import { LoadedArchiveData } from './assetStore';
import { GameDataEntry, packGameData } from './atumArchive';
import { decodeTga, encodeTga32, isTgaData } from './tgaCodec';

export function renderUvWireframeBlob(
  uvTriangles: Float32Array,
  size = 1024
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#0a0f1a';
  ctx.fillRect(0, 0, size, size);

  // Reference grid
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 8; i++) {
    const p = (i / 8) * size;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  // UV triangles (DirectX top-left V: y = v * size)
  ctx.strokeStyle = 'rgba(56, 224, 255, 0.85)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i + 5 < uvTriangles.length; i += 6) {
    const x0 = uvTriangles[i] * size;
    const y0 = uvTriangles[i + 1] * size;
    const x1 = uvTriangles[i + 2] * size;
    const y1 = uvTriangles[i + 3] * size;
    const x2 = uvTriangles[i + 4] * size;
    const y2 = uvTriangles[i + 5] * size;
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x0, y0);
  }
  ctx.stroke();

  return new Promise((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
}

export async function urlToCanvas(url: string): Promise<HTMLCanvasElement> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = (e) => reject(e);
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  return canvas;
}

export async function fileToCanvas(file: File): Promise<HTMLCanvasElement> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const canvas = document.createElement('canvas');
  if (isTgaData(buf) || file.name.toLowerCase().endsWith('.tga')) {
    const imgData = decodeTga(buf);
    canvas.width = imgData.width;
    canvas.height = imgData.height;
    canvas.getContext('2d')!.putImageData(imgData, 0, 0);
    return canvas;
  }
  const url = URL.createObjectURL(file);
  try {
    return await urlToCanvas(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function applyColorFilterToUrl(
  originalUrl: string,
  hueDeg: number,
  satPct: number,
  brightPct: number
): Promise<HTMLCanvasElement> {
  const src = await urlToCanvas(originalUrl);
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d')!;
  ctx.filter = `hue-rotate(${hueDeg}deg) saturate(${satPct}%) brightness(${brightPct}%)`;
  ctx.drawImage(src, 0, 0);
  return out;
}

export function canvasToThreeTexture(canvas: HTMLCanvasElement): {
  threeTex: THREE.CanvasTexture;
  previewUrl: string;
} {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  const previewUrl = canvas.toDataURL('image/png');
  return { threeTex: tex, previewUrl };
}

export async function exportModdedObjArchive(
  archive: LoadedArchiveData,
  moddedCanvases: Map<string, HTMLCanvasElement>
): Promise<Uint8Array> {
  const entries: GameDataEntry[] = [];
  const stem = archive.modelKey.replace(/^(obj|eff):/, '');

  if (archive.meshBytes) {
    entries.push({
      type: archive.modelKey.startsWith('eff:') ? 10 : 8,
      name: stem.slice(0, 11),
      data: archive.meshBytes,
    });
  }

  for (const tex of archive.textures) {
    const slotKey = `${archive.modelKey}:${tex.name}`;
    const modded = moddedCanvases.get(slotKey);
    const canvas = modded ?? (await urlToCanvas(tex.url));
    const ctx = canvas.getContext('2d')!;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const tgaBytes = encodeTga32(imgData);
    entries.push({
      type: tex.type || 12,
      name: tex.name,
      data: tgaBytes,
    });
  }

  return packGameData(entries);
}

export function triggerBlobDownload(data: Blob | Uint8Array, filename: string) {
  const blob =
    data instanceof Blob
      ? data
      : new Blob([new Uint8Array(data)], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
