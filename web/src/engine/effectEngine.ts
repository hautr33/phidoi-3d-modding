import * as THREE from 'three';
import {
  BodyConditionInfo,
  CustomEffectDraft,
  EffectInfoEntry,
  ObjectEffectLink,
  TextureSlotInfo,
} from '../types/assets';
import { AssetStore, LoadedArchiveData } from './assetStore';
import { buildThreeFromX } from './xParser';

export type EffectMaterial = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial;

export interface ActiveEffectHandle {
  uid: string;
  link: ObjectEffectLink;
  info: EffectInfoEntry | null;
  typeLabel: 'ObjectAni' | 'SpriteAni' | 'Particle' | 'Trace' | 'Unknown';
  group: THREE.Group;
  visible: boolean;
  defaultColorHex: string;
  currentColorHex: string;
  defaultAlpha?: number;
  currentAlpha?: number;
  currentScale?: number;
  setScale?: (scale: number) => void;
  setColor: (hex: string) => void;
  setAlpha?: (alpha: number) => void;
  resetColor: () => void;
  update: (dt: number, totalTime: number, windDriftSpeed: number) => void;
  dispose: () => void;
}

export function extractSequentialFrames(
  textures: { name: string; threeTex: THREE.Texture }[]
): THREE.Texture[] {
  const candidates = textures.filter((t) => {
    const stem = t.name.replace(/\.[^.]+$/, '').trim();
    return !(stem.length >= 4 && (stem.endsWith('98') || stem.endsWith('99')));
  });
  if (candidates.length < 2) return [];

  const byPrefix = new Map<string, { num: number; tex: THREE.Texture }[]>();
  for (const c of candidates) {
    const stem = c.name.replace(/\.[^.]+$/, '').trim();
    const m = stem.match(/^(.*?)(\d+)$/);
    if (!m) continue;
    const prefix = m[1].toLowerCase();
    const num = Number(m[2]);
    if (!Number.isFinite(num)) continue;
    const list = byPrefix.get(prefix) || [];
    list.push({ num, tex: c.threeTex });
    byPrefix.set(prefix, list);
  }

  let best: THREE.Texture[] = [];
  for (const list of byPrefix.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.num - b.num);
    // Find longest consecutive run (n, n+1, n+2, ...)
    let runStart = 0;
    for (let i = 1; i <= list.length; i++) {
      const isConsec = i < list.length && list[i].num - list[i - 1].num === 1;
      if (!isConsec) {
        const runLen = i - runStart;
        if (runLen >= 2 && runLen > best.length) {
          best = list.slice(runStart, i).map((x) => x.tex);
        }
        runStart = i;
      }
    }
  }
  return best;
}

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (
      obj instanceof THREE.Mesh ||
      obj instanceof THREE.Points ||
      obj instanceof THREE.Sprite
    ) {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        // Intentionally do NOT dispose m.map because textures are shared & cached by AssetStore
        m?.dispose();
      }
    }
  });
}

let cachedGlowTex: THREE.Texture | null = null;
function getFallbackGlowTexture(): THREE.Texture {
  if (cachedGlowTex) return cachedGlowTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.3, 'rgba(255,220,160,0.8)');
  g.addColorStop(0.7, 'rgba(120,180,255,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  cachedGlowTex = tex;
  return tex;
}

function makeSymmetricTraceTexture(source: THREE.Texture): THREE.Texture {
  const image = source.image as {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
  } & CanvasImageSource;
  const width = image.width || image.naturalWidth || 0;
  const height = image.height || image.naturalHeight || 0;
  if (!width || !height) return source.clone();

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height * 2;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source.clone();

  // First half: original texture. Second half: a vertical flip of the same
  // texture. The shared edge makes the bright centerline symmetric.
  ctx.drawImage(image, 0, 0, width, height);
  ctx.save();
  ctx.translate(0, height * 2);
  ctx.scale(1, -1);
  ctx.drawImage(image, 0, 0, width, height);
  ctx.restore();

  const combined = new THREE.CanvasTexture(canvas);
  combined.colorSpace = source.colorSpace;
  combined.flipY = source.flipY;
  combined.wrapS = source.wrapS;
  combined.wrapT = THREE.ClampToEdgeWrapping;
  combined.magFilter = source.magFilter;
  combined.minFilter = source.minFilter;
  combined.generateMipmaps = source.generateMipmaps;
  combined.needsUpdate = true;
  return combined;
}

export function getBlending(destBlend: number, alphaBlend = 1, srcBlend = 0): {
  blending: THREE.Blending;
  transparent: boolean;
  depthWrite: boolean;
} {
  if (destBlend === 3 && (srcBlend === 1 || srcBlend === 8 || srcBlend === 9)) {
    // Multiplicative aura/shadow blend (white corners become transparent, dark center tints)
    return { blending: THREE.MultiplyBlending, transparent: true, depthWrite: false };
  }
  if (
    destBlend === 2 ||
    destBlend === 3 ||
    destBlend === 4 ||
    srcBlend === 2 ||
    srcBlend === 3
  ) {
    // Black-background additive / linear-dodge glow
    return { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false };
  }
  if (destBlend === 6 || alphaBlend > 0) {
    return { blending: THREE.NormalBlending, transparent: true, depthWrite: false };
  }
  return { blending: THREE.NormalBlending, transparent: false, depthWrite: true };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 1));
}

function attachScaleControl(handle: ActiveEffectHandle): void {
  handle.currentScale = 1;
  handle.setScale = (scale: number) => {
    const next = Math.max(0.1, Math.min(5, Number.isFinite(scale) ? scale : 1));
    handle.currentScale = next;
    handle.group.scale.setScalar(next);
  };
}

function computeEffectOrientation(link: ObjectEffectLink): THREE.Quaternion {
  const p = link.p ?? [0, 0, 0];
  const tg = link.tg ?? [0, 0, 1];
  const dx = tg[0] - p[0];
  const dy = tg[1] - p[1];
  const dz = -(tg[2] - p[2]);
  const dir = new THREE.Vector3(dx, dy, dz);
  if (dir.lengthSq() < 1e-6) return new THREE.Quaternion();
  dir.normalize();
  const q = new THREE.Quaternion();
  q.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir);
  return q;
}

export interface LoadedEffectsBundle {
  handles: ActiveEffectHandle[];
  effectTexSlots: TextureSlotInfo[];
  effectMaterialsBySlot: Map<string, EffectMaterial[]>;
  effectArchives: Map<string, LoadedArchiveData>;
}

interface SingleEffectResult {
  handle: ActiveEffectHandle;
  texSlots: TextureSlotInfo[];
  materialsBySlot: Map<string, EffectMaterial[]>;
  archive?: { key: string; data: LoadedArchiveData };
}

async function buildSingleEffect(
  store: AssetStore,
  bcName: string,
  link: ObjectEffectLink,
  idx: number,
  depth = 0,
  infoOverride?: EffectInfoEntry
): Promise<SingleEffectResult> {
  const effKey = link.n.replace(/\.eff$/i, '').trim();
  const info = infoOverride ?? store.effectInfo[effKey] ?? null;
  const uid = `${bcName}:${idx}:${effKey}`;
  const effGroup = new THREE.Group();
  effGroup.name = `eff_${uid}`;
  const pos = link.p ?? [0, 0, 0];
  effGroup.position.set(pos[0], pos[1], -pos[2]);
  effGroup.quaternion.copy(computeEffectOrientation(link));

  const texSlots: TextureSlotInfo[] = [];
  const materialsBySlot = new Map<string, EffectMaterial[]>();

  if (!info) {
    const unknownHandle: ActiveEffectHandle = {
      uid,
      link,
      info: null,
      typeLabel: 'Unknown',
      group: effGroup,
      visible: true,
      defaultColorHex: '#38bdf8',
      currentColorHex: '#38bdf8',
      setColor: () => {},
      resetColor: () => {},
      update: () => {},
      dispose: () => {},
    };
    attachScaleControl(unknownHandle);
    return {
      handle: unknownHandle,
      texSlots,
      materialsBySlot,
    };
  }

  if (info.t === 0) {
    // ObjectAni: 3D effect mesh (missile body, aura shell, explosion sphere, laser beam)
    const stem = info.obj.replace(/\.obj$/i, '').trim();
    const mkey = store.hasArchive(`eff:${stem}`)
      ? `eff:${stem}`
      : store.hasArchive(`obj:${stem}`)
      ? `obj:${stem}`
      : null;

    let mixer: THREE.AnimationMixer | null = null;
    let archiveOut: SingleEffectResult['archive'];
    const matsToAnimate: EffectMaterial[] = [];
    let seqFrames: THREE.Texture[] = [];
    let lastFrameIdx = -1;
    const blendCfg = getBlending(info.db, info.ab, info.sb);
    const baseColor = new THREE.Color(
      clamp01(info.c[0]),
      clamp01(info.c[1]),
      clamp01(info.c[2])
    );
    const baseAlpha = clamp01(info.c[3]);
    const useUnlitBlend =
      blendCfg.blending === THREE.AdditiveBlending ||
      blendCfg.blending === THREE.MultiplyBlending;

    if (mkey) {
      const archive = await store.loadArchive(mkey);
      if (archive?.meshBytes) {
        archiveOut = { key: mkey, data: archive };
        seqFrames = extractSequentialFrames(archive.textures);
        const texMap = new Map(archive.textures.map((t) => [t.name, t.threeTex]));
        const parsed = buildThreeFromX(
          archive.meshBytes,
          archive.textures.map((t) => t.name),
          (n) => texMap.get(n) ?? null
        );

        const sc = Math.abs(info.sc) > 0.001 && Math.abs(info.sc) < 200 ? info.sc : 1;
        parsed.group.scale.setScalar(sc);

        const replacedMap = new Map<THREE.Material, EffectMaterial>();

        parsed.group.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          const origArr = Array.isArray(obj.material) ? obj.material : [obj.material];
          const nextArr: EffectMaterial[] = [];

          for (const m of origArr) {
            if (!(m instanceof THREE.MeshStandardMaterial)) continue;

            if (useUnlitBlend) {
              // Additive or Multiplicative blend: use unlit MeshBasicMaterial so lighting/emissive
              // doesn't turn transparent corners into opaque glowing/white rectangles.
              const basic = new THREE.MeshBasicMaterial({
                name: m.name,
                map: m.map,
                color: baseColor,
                transparent: true,
                opacity: baseAlpha > 0.05 ? baseAlpha : 1,
                blending: blendCfg.blending,
                depthWrite: false,
                side: THREE.DoubleSide,
              });
              basic.userData = { ...m.userData };
              replacedMap.set(m, basic);
              nextArr.push(basic);
              matsToAnimate.push(basic);
              m.dispose();
            } else {
              m.blending = blendCfg.blending;
              m.transparent = blendCfg.transparent || baseAlpha < 0.99;
              m.depthWrite = blendCfg.depthWrite;
              m.opacity = baseAlpha > 0.05 ? baseAlpha : 1;
              m.color.copy(baseColor);
              m.emissive.setRGB(0, 0, 0);
              m.emissiveIntensity = 0;
              m.needsUpdate = true;
              replacedMap.set(m, m);
              nextArr.push(m);
              matsToAnimate.push(m);
            }
          }

          if (nextArr.length > 0) {
            obj.material = Array.isArray(obj.material) ? nextArr : nextArr[0];
          }
        });

        // Expose texture slots for Skin Modding
        for (const t of archive.textures) {
          const slotKey = `${mkey}:${t.name}`;
          const origMats = parsed.textureMaterials.get(t.name) || [];
          const mappedMats = origMats
            .map((om) => replacedMap.get(om) ?? om)
            .filter((x): x is EffectMaterial => Boolean(x));
          if (mappedMats.length > 0) {
            materialsBySlot.set(slotKey, [
              ...(materialsBySlot.get(slotKey) || []),
              ...mappedMats,
            ]);
          }
          texSlots.push({
            slotKey,
            sourceModelKey: mkey,
            entryName: t.name,
            entryType: t.type,
            materialName: `${stem} (Effect)`,
            width: t.width,
            height: t.height,
            isEffectMesh: true,
            isModded: false,
            previewUrl: t.url,
            originalUrl: t.url,
            uvTriangles: parsed.uvByTexture.get(t.name) ?? null,
          });
        }

        effGroup.add(parsed.group);
        if (parsed.clips.length > 0) {
          mixer = new THREE.AnimationMixer(parsed.group);
          mixer.clipAction(parsed.clips[0]).play();
        }
      }
    }

    const animSpeed = Math.abs(info.ov) > 0.01 && Math.abs(info.ov) < 100 ? info.ov : 1;
    const defaultHex = `#${baseColor.getHexString()}`;
    const objHandle: ActiveEffectHandle = {
      uid,
      link,
      info,
      typeLabel: 'ObjectAni',
      group: effGroup,
      visible: true,
      defaultColorHex: defaultHex,
      currentColorHex: defaultHex,
      setColor: (hex: string) => {
        baseColor.set(hex);
        for (const m of matsToAnimate) {
          m.color.copy(baseColor);
          m.needsUpdate = true;
        }
        objHandle.currentColorHex = hex;
      },
      resetColor: () => {
        objHandle.setColor(defaultHex);
      },
      update: (dt, totalTime) => {
        if (mixer) mixer.update(dt * animSpeed);
        if (seqFrames.length >= 2) {
          const fps = info.tv >= 2 ? Math.min(60, info.tv) : 12;
          const frameIdx = Math.floor(totalTime * fps) % seqFrames.length;
          if (frameIdx !== lastFrameIdx) {
            lastFrameIdx = frameIdx;
            const nextTex = seqFrames[frameIdx];
            for (const m of matsToAnimate) {
              if (!m.userData.isSkinModded && m.map !== nextTex) {
                m.map = nextTex;
                m.needsUpdate = true;
              }
            }
          }
        }
        if (info.ct > 0 && (info.cs[0] !== 0 || info.cs[3] !== 0)) {
          const cycle = (totalTime % Math.max(info.ct * 10, 1.2)) / Math.max(info.ct * 10, 1.2);
          const pulse = 0.75 + 0.25 * Math.sin(cycle * Math.PI * 2);
          for (const m of matsToAnimate) {
            m.opacity = Math.max(0.15, Math.min(1, baseAlpha * pulse));
          }
        }
      },
      dispose: () => {
        mixer?.stopAllAction();
        disposeObject3D(effGroup);
      },
    };
    attachScaleControl(objHandle);
    return {
      handle: objHandle,
      texSlots,
      materialsBySlot,
      archive: archiveOut,
    };
  }

  if (info.t === 1) {
    // SpriteAni
    const tex = (await store.loadSpriteTexture(info.tx)) ?? getFallbackGlowTexture();
    const blendCfg = getBlending(info.db, info.ab, info.sb);
    const col = new THREE.Color(clamp01(info.c[0]), clamp01(info.c[1]), clamp01(info.c[2]));
    const mat = new THREE.SpriteMaterial({
      map: tex,
      color: col,
      transparent: true,
      opacity: clamp01(info.c[3]) || 0.9,
      blending: blendCfg.blending,
      depthWrite: false,
    });
    const sprite = new THREE.Sprite(mat);
    const sz = Math.max(0.5, Math.min(40, info.sz > 0 ? info.sz : 3));
    sprite.scale.set(sz, sz, 1);
    effGroup.add(sprite);

    const defaultHex = `#${col.getHexString()}`;
    const sprHandle: ActiveEffectHandle = {
      uid,
      link,
      info,
      typeLabel: 'SpriteAni',
      group: effGroup,
      visible: true,
      defaultColorHex: defaultHex,
      currentColorHex: defaultHex,
      setColor: (hex: string) => {
        mat.color.set(hex);
        mat.needsUpdate = true;
        sprHandle.currentColorHex = hex;
      },
      resetColor: () => {
        sprHandle.setColor(defaultHex);
      },
      update: (_dt, totalTime) => {
        const period = Math.max(0.4, info.tk * Math.max(info.tc, 4));
        const phase = (totalTime % period) / period;
        const pulse = 0.85 + 0.25 * Math.sin(phase * Math.PI * 2);
        sprite.scale.set(sz * pulse, sz * pulse, 1);
      },
      dispose: () => {
        mat.dispose();
      },
    };
    attachScaleControl(sprHandle);
    return {
      handle: sprHandle,
      texSlots,
      materialsBySlot,
    };
  }

  if (info.t === 2) {
    // ParticleSystem (supports nested ObjectAni .eff references like 06512220.eff)
    const nestedEffNames =
      depth < 2
        ? info.tx
            .filter((tn) => Boolean(tn) && tn.toLowerCase().endsWith('.eff'))
            .filter((tn) => {
              const k = tn.replace(/\.eff$/i, '').trim();
              return store.effectInfo[k]?.t === 0;
            })
        : [];

    if (nestedEffNames.length > 0) {
      const childResults = await Promise.all(
        nestedEffNames.map((n, cIdx) =>
          buildSingleEffect(
            store,
            `${bcName}:${idx}:nested`,
            { t: 0, n, p: [0, 0, 0], tg: [0, 0, 1] },
            cIdx,
            depth + 1
          )
        )
      );
      for (const cr of childResults) {
        effGroup.add(cr.handle.group);
        texSlots.push(...cr.texSlots);
        for (const [k, mats] of cr.materialsBySlot) {
          materialsBySlot.set(k, [...(materialsBySlot.get(k) || []), ...mats]);
        }
      }
      const firstChild = childResults[0]?.handle;
      const defaultHex = firstChild?.defaultColorHex ?? '#ffffff';
      const nestedHandle: ActiveEffectHandle = {
        uid,
        link,
        info,
        typeLabel: 'Particle',
        group: effGroup,
        visible: true,
        defaultColorHex: defaultHex,
        currentColorHex: defaultHex,
        setColor: (hex: string) => {
          for (const cr of childResults) cr.handle.setColor(hex);
          nestedHandle.currentColorHex = hex;
        },
        resetColor: () => {
          for (const cr of childResults) cr.handle.resetColor();
          nestedHandle.currentColorHex = defaultHex;
        },
        update: (dt, totalTime, windDriftSpeed) => {
          for (const cr of childResults) cr.handle.update(dt, totalTime, windDriftSpeed);
        },
        dispose: () => {
          for (const cr of childResults) cr.handle.dispose();
        },
      };
      attachScaleControl(nestedHandle);
      return {
        handle: nestedHandle,
        texSlots,
        materialsBySlot,
        archive: childResults.find((c) => c.archive)?.archive,
      };
    }

    const loadedPartTexs = (
      await Promise.all(info.tx.map((tn) => (tn ? store.loadSpriteTexture(tn) : Promise.resolve(null))))
    ).filter((t): t is THREE.Texture => Boolean(t));
    const tex = loadedPartTexs[0] ?? getFallbackGlowTexture();
    let lastPartFrame = 0;
    const isStandardAlpha = info.sb === 5 && info.db === 6;
    const maxParticles = Math.max(12, Math.min(180, info.cnt * 4));
    const positions = new Float32Array(maxParticles * 3);
    const colors = new Float32Array(maxParticles * 4);

    interface PState {
      x: number; y: number; z: number;
      vx: number; vy: number; vz: number;
      age: number; life: number;
    }
    const pStates: PState[] = [];
    const baseLife = Math.max(0.35, Math.min(3.0, info.pl > 0 ? info.pl : 0.9));
    const speed = Math.max(0.5, Math.min(35, Math.abs(info.vl) > 0.05 ? info.vl : 6));
    const spread = Math.max(0.1, Math.min(10, Math.abs(info.ar) > 0.01 ? info.ar : 1.5));

    const respawn = (p: PState, initialPhase = false) => {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      const r = Math.random() * spread * 0.4;
      p.x = r * Math.sin(phi) * Math.cos(theta);
      p.y = r * Math.sin(phi) * Math.sin(theta);
      p.z = r * Math.cos(phi);
      p.vx = Math.sin(phi) * Math.cos(theta) * speed * (0.4 + Math.random() * 0.7);
      p.vy = Math.sin(phi) * Math.sin(theta) * speed * (0.4 + Math.random() * 0.7);
      p.vz = Math.cos(phi) * speed * (0.4 + Math.random() * 0.7);
      p.life = baseLife * (0.6 + Math.random() * 0.7);
      p.age = initialPhase ? Math.random() * p.life : 0;
    };

    for (let i = 0; i < maxParticles; i++) {
      const ps: PState = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1 };
      respawn(ps, true);
      pStates.push(ps);
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 4));

    const pSize = Math.max(0.6, Math.min(24, info.sz > 0.05 ? info.sz * 1.4 : 2.2));
    const defaultAlpha = clamp01(info.c[3]) > 0.01 ? clamp01(info.c[3]) : 0.92;
    let baseAlpha = defaultAlpha;
    const mat = new THREE.PointsMaterial({
      size: pSize,
      map: tex,
      vertexColors: true,
      transparent: true,
      opacity: 1,
      alphaTest: 0.005,
      blending: isStandardAlpha ? THREE.NormalBlending : THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });

    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    effGroup.add(points);

    let r0 = clamp01(info.c[0]);
    let g0 = clamp01(info.c[1]);
    let b0 = clamp01(info.c[2]);
    const pColor = new THREE.Color(r0, g0, b0);
    const defaultHex = `#${pColor.getHexString()}`;
    const grav = Math.max(-20, Math.min(20, info.gr));

    const partHandle: ActiveEffectHandle = {
      uid,
      link,
      info,
      typeLabel: 'Particle',
      group: effGroup,
      visible: true,
      defaultColorHex: defaultHex,
      currentColorHex: defaultHex,
      defaultAlpha,
      currentAlpha: defaultAlpha,
      setColor: (hex: string) => {
        pColor.set(hex);
        r0 = pColor.r;
        g0 = pColor.g;
        b0 = pColor.b;
        partHandle.currentColorHex = hex;
      },
      setAlpha: (alpha: number) => {
        baseAlpha = clamp01(alpha);
        partHandle.currentAlpha = baseAlpha;
      },
      resetColor: () => {
        partHandle.setColor(defaultHex);
      },
      update: (dt, totalTime, windDriftSpeed) => {
        if (loadedPartTexs.length >= 2) {
          const fps = info.tk > 0.01 ? Math.min(30, 1 / info.tk) : 12;
          const fIdx = Math.floor(totalTime * fps) % loadedPartTexs.length;
          if (fIdx !== lastPartFrame) {
            lastPartFrame = fIdx;
            mat.map = loadedPartTexs[fIdx];
            mat.needsUpdate = true;
          }
        }
        const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
        const colAttr = geom.getAttribute('color') as THREE.BufferAttribute;
        for (let i = 0; i < maxParticles; i++) {
          const p = pStates[i];
          p.age += dt;
          if (p.age >= p.life) {
            respawn(p, false);
          }
          p.vy -= grav * dt * 0.25;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.z += (p.vz - windDriftSpeed * 0.45) * dt;

          const tNorm = p.age / p.life;
          const fadeIn = Math.min(1, tNorm * 8);
          const fadeOut = Math.max(0, 1 - tNorm);
          const alpha = Math.max(0, Math.min(1, baseAlpha * fadeIn * fadeOut));
          posAttr.setXYZ(i, p.x, p.y, p.z);
          colAttr.setXYZW(i, r0, g0, b0, alpha);
        }
        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
      },
      dispose: () => {
        geom.dispose();
        mat.dispose();
      },
    };
    attachScaleControl(partHandle);
    return {
      handle: partHandle,
      texSlots,
      materialsBySlot,
    };
  }

  // info.t === 3: TraceAni uses a textured strip; U runs along the trail.
  // Build the doubled texture explicitly: original in one half, vertically
  // flipped copy in the other, joined along the ribbon centerline.
  // `nt` is history length, `tn` is texture-frame count, `nc` is cross planes.
  const loadedTraceTexs = (
    await Promise.all(info.tx.map((tn) => (tn ? store.loadSpriteTexture(tn) : Promise.resolve(null))))
  ).filter((t): t is THREE.Texture => Boolean(t));
  const traceTexs = (loadedTraceTexs.length ? loadedTraceTexs : [getFallbackGlowTexture()]).map(
    makeSymmetricTraceTexture
  );
  const tex = traceTexs[0];
  let lastTraceFrame = 0;
  const blendCfg = getBlending(info.db, info.ab, info.sb);
  const segs = Math.max(2, Math.min(256, Math.round(info.nt) || 12));
  const halfSize = Math.max(0.01, Math.min(100, info.hs > 0 ? info.hs : 0.6));
  const nCross = Math.max(1, Math.min(8, Math.round(info.nc) || 1));
  const segStep = Math.max(halfSize * 0.9, 1.5);
  const sampleInterval = Math.max(1 / 120, Math.min(10, info.ct > 0 ? info.ct : 0.045));
  let sampleAcc = 0;

  const history: THREE.Vector3[] = [];
  for (let i = 0; i < segs; i++) {
    history.push(new THREE.Vector3(0, 0, -i * segStep));
  }

  const vertsPerRibbon = segs * 2;
  const totalVerts = vertsPerRibbon * nCross;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices: number[] = [];

  for (let c = 0; c < nCross; c++) {
    const vBase = c * vertsPerRibbon;
    for (let s = 0; s < segs; s++) {
      const u = 0.01 + (s / (segs - 1)) * 0.98;
      const vertex = vBase + s * 2;
      uvs[vertex * 2] = u;
      uvs[vertex * 2 + 1] = 0.01;
      uvs[(vertex + 1) * 2] = u;
      uvs[(vertex + 1) * 2 + 1] = 0.99;
      if (s < segs - 1) {
        const left0 = vertex;
        const right0 = vertex + 1;
        const left1 = vertex + 2;
        const right1 = vertex + 3;
        indices.push(left0, right0, left1, right0, right1, left1);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    color: new THREE.Color(1, 1, 1),
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    blending: blendCfg.blending,
    depthWrite: false,
  });

  const ribbon = new THREE.Mesh(geom, mat);
  ribbon.frustumCulled = false;
  effGroup.add(ribbon);

  const worldPosNow = new THREE.Vector3();
  const prevWorldPos = new THREE.Vector3();
  let hasPrev = false;

  const traceHandle: ActiveEffectHandle = {
    uid,
    link,
    info,
    typeLabel: 'Trace',
    group: effGroup,
    visible: true,
    defaultColorHex: '#ffffff',
    currentColorHex: '#ffffff',
    setColor: (hex: string) => {
      mat.color.set(hex);
      mat.needsUpdate = true;
      traceHandle.currentColorHex = hex;
    },
    resetColor: () => {
      traceHandle.setColor('#ffffff');
    },
    update: (dt, totalTime, windDriftSpeed) => {
      const traceFrameCount = Math.min(info.tn || traceTexs.length, traceTexs.length);
      if (traceFrameCount >= 2 && info.ta > 0) {
        const fIdx = Math.floor(totalTime / info.ta) % traceFrameCount;
        if (fIdx !== lastTraceFrame) {
          lastTraceFrame = fIdx;
          mat.map = traceTexs[fIdx];
          mat.needsUpdate = true;
        }
      }
      effGroup.getWorldPosition(worldPosNow);
      if (!hasPrev) {
        prevWorldPos.copy(worldPosNow);
        hasPrev = true;
      }
      const moveDelta = new THREE.Vector3().subVectors(worldPosNow, prevWorldPos);
      const invQ = effGroup.getWorldQuaternion(new THREE.Quaternion()).invert();
      moveDelta.applyQuaternion(invQ);
      prevWorldPos.copy(worldPosNow);

      if (moveDelta.length() > 30) {
        for (let i = 0; i < segs; i++) {
          history[i].set(0, 0, -i * segStep);
        }
        sampleAcc = 0;
      } else {
        const drift = windDriftSpeed > 0 ? Math.max(halfSize * 3.5, windDriftSpeed) * dt : 0;
        for (let i = 1; i < segs; i++) {
          history[i].sub(moveDelta);
          history[i].z -= drift;
        }
        sampleAcc += dt;
        while (sampleAcc >= sampleInterval) {
          sampleAcc -= sampleInterval;
          for (let i = segs - 1; i >= 1; i--) {
            history[i].copy(history[i - 1]);
          }
          history[0].set(0, 0, 0);
        }
        history[0].set(0, 0, 0);
      }

      const posAttr = geom.getAttribute('position') as THREE.BufferAttribute;
      for (let c = 0; c < nCross; c++) {
        const angle = (c * Math.PI) / nCross;
        const ox = Math.cos(angle) * halfSize;
        const oy = Math.sin(angle) * halfSize;
        const vBase = c * vertsPerRibbon;
        for (let s = 0; s < segs; s++) {
          const pt = history[s];
          const vertex = vBase + s * 2;
          posAttr.setXYZ(vertex, pt.x - ox, pt.y - oy, pt.z);
          posAttr.setXYZ(vertex + 1, pt.x + ox, pt.y + oy, pt.z);
        }
      }
      posAttr.needsUpdate = true;
    },
    dispose: () => {
      geom.dispose();
      mat.dispose();
      for (const texture of traceTexs) texture.dispose();
    },
  };
  attachScaleControl(traceHandle);
  return {
    handle: traceHandle,
    texSlots,
    materialsBySlot,
  };
}

export async function buildEffectsForBodyCondition(
  store: AssetStore,
  bc: BodyConditionInfo,
  parentGroup: THREE.Group
): Promise<LoadedEffectsBundle> {
  const results = await Promise.all(
    bc.e.map((link, idx) => buildSingleEffect(store, bc.n, link, idx))
  );

  const handles: ActiveEffectHandle[] = [];
  const effectTexSlots: TextureSlotInfo[] = [];
  const effectMaterialsBySlot = new Map<string, EffectMaterial[]>();
  const effectArchives = new Map<string, LoadedArchiveData>();

  for (const r of results) {
    parentGroup.add(r.handle.group);
    handles.push(r.handle);
    if (r.archive) {
      effectArchives.set(r.archive.key, r.archive.data);
    }
    for (const [slotKey, mats] of r.materialsBySlot) {
      effectMaterialsBySlot.set(slotKey, [
        ...(effectMaterialsBySlot.get(slotKey) || []),
        ...mats,
      ]);
    }
    for (const slot of r.texSlots) {
      if (!effectTexSlots.some((s) => s.slotKey === slot.slotKey)) {
        effectTexSlots.push(slot);
      }
    }
  }

  return { handles, effectTexSlots, effectMaterialsBySlot, effectArchives };
}

export async function buildCustomEffectComposition(
  store: AssetStore,
  components: CustomEffectDraft[],
  parentGroup: THREE.Group
): Promise<LoadedEffectsBundle> {
  const results = await Promise.all(
    components.map((component, idx) =>
      buildSingleEffect(
        store,
        `custom:${component.id}`,
        {
          t: component.info.t,
          n: `${component.templateId}.eff`,
          p: component.position,
          tg: component.target,
          up: [0, 1, 0],
        },
        idx,
        0,
        component.info
      )
    )
  );

  const handles: ActiveEffectHandle[] = [];
  const effectTexSlots: TextureSlotInfo[] = [];
  const effectMaterialsBySlot = new Map<string, EffectMaterial[]>();
  const effectArchives = new Map<string, LoadedArchiveData>();

  results.forEach((result, idx) => {
    parentGroup.add(result.handle.group);
    result.handle.setScale?.(components[idx].scale);
    handles.push(result.handle);
    if (result.archive) effectArchives.set(result.archive.key, result.archive.data);
    for (const [slotKey, materials] of result.materialsBySlot) {
      effectMaterialsBySlot.set(slotKey, [
        ...(effectMaterialsBySlot.get(slotKey) ?? []),
        ...materials,
      ]);
    }
    for (const slot of result.texSlots) {
      if (!effectTexSlots.some((existing) => existing.slotKey === slot.slotKey)) {
        effectTexSlots.push(slot);
      }
    }
  });

  return { handles, effectTexSlots, effectMaterialsBySlot, effectArchives };
}
