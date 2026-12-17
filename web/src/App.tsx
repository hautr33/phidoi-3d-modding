import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { FolderOpen, Globe, Rocket, Shield, Skull } from 'lucide-react';
import { AssetStore, LoadedArchiveData, LocalDirHandle, StoreMode } from './engine/assetStore';
import { idbDelete, idbGet, idbSet } from './engine/idbCache';
import {
  ActiveEffectHandle,
  buildCustomEffectComposition,
  buildEffectsForBodyCondition,
  disposeObject3D,
  EffectMaterial,
  getBlending,
} from './engine/effectEngine';
import {
  applyColorFilterToUrl,
  canvasToThreeTexture,
  exportModdedObjArchive,
  fileToCanvas,
  renderUvWireframeBlob,
  triggerBlobDownload,
  urlToCanvas,
} from './engine/skinModder';
import { buildThreeFromX, decompressXFile, XMeshStats } from './engine/xParser';
import { SoundEngine } from './engine/soundEngine';
import {
  BodyConditionInfo,
  CatalogEntry,
  CustomEffectDraft,
  CustomEffectInfo,
  CustomEffectTemplate,
  ObjectEffectLink,
  TextureSlotInfo,
} from './types/assets';
import { CatalogSidebar } from './components/CatalogSidebar';
import { Viewport3D, Viewport3DHandle } from './components/Viewport3D';
import { InspectorPanel } from './components/InspectorPanel';

type WindowWithDirPicker = Window & {
  showDirectoryPicker?: (opts?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<LocalDirHandle>;
};

export function App() {
  const storeRef = useRef(new AssetStore());
  const viewportRef = useRef<Viewport3DHandle>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [storeMode, setStoreMode] = useState<StoreMode>('online');
  const [initStatus, setInitStatus] = useState<string | null>('Đang khởi tạo kho asset...');
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [selected, setSelected] = useState<CatalogEntry | null>(null);

  // Scene state
  const [modelGroup, setModelGroup] = useState<THREE.Group | null>(null);
  const [effectGroup, setEffectGroup] = useState<THREE.Group | null>(null);
  const [mixer, setMixer] = useState<THREE.AnimationMixer | null>(null);
  const [mainAction, setMainAction] = useState<THREE.AnimationAction | null>(null);
  const [mainClipDuration, setMainClipDuration] = useState<number>(0);
  const [meshStats, setMeshStats] = useState<XMeshStats | null>(null);
  const [loadingMsg, setLoadingMsg] = useState<string | null>(null);
  const [itemsVersion, setItemsVersion] = useState(0);
  const [iconsVersion, setIconsVersion] = useState(0);
  const [savedDirHandle, setSavedDirHandle] = useState<LocalDirHandle | null>(null);

  // BodyCondition & Effects
  const [bodyConditions, setBodyConditions] = useState<BodyConditionInfo[]>([]);
  const [activeBcIndex, setActiveBcIndex] = useState<number>(0);
  const [effectHandles, setEffectHandles] = useState<ActiveEffectHandle[]>([]);
  const [customEffectComponents, setCustomEffectComponents] = useState<CustomEffectDraft[]>([]);
  const [customEffectGroup, setCustomEffectGroup] = useState<THREE.Group | null>(null);
  const [customEffectHandles, setCustomEffectHandles] = useState<ActiveEffectHandle[]>([]);
  const [customEffectLoading, setCustomEffectLoading] = useState(false);
  const [customEffectDirty, setCustomEffectDirty] = useState(false);
  const [customEffectError, setCustomEffectError] = useState<string | null>(null);
  const customEffectHandlesRef = useRef<ActiveEffectHandle[]>([]);
  const customEffectBuildSeqRef = useRef(0);
  const customEffectSeqRef = useRef(0);

  // Sound
  const soundEngineRef = useRef(new SoundEngine());
  const [soundMuted, setSoundMuted] = useState(false);

  // Mounted Weapon on Gear (Weapon_Position)
  const [mountedWeaponId, setMountedWeaponId] = useState<string | null>(null);
  const [hardpointMode, setHardpointMode] = useState<'all' | 'missiles' | 'guns'>('all');
  const [mountedWeaponGroup, setMountedWeaponGroup] = useState<THREE.Group | null>(null);
  const [mountedWeaponHandles, setMountedWeaponHandles] = useState<ActiveEffectHandle[]>([]);
  const mountedHandlesRef = useRef<ActiveEffectHandle[]>([]);
  const [mountedFirePhase, setMountedFirePhase] = useState<'idle' | 'fire' | 'bullet' | 'hit'>('idle');
  const [mountedFireProgress, setMountedFireProgress] = useState(0);
  const mountedFireRafRef = useRef<number | null>(null);

  // Fire simulator
  const [firePhase, setFirePhase] = useState<'idle' | 'fire' | 'bullet' | 'hit'>('idle');
  const [fireProgress, setFireProgress] = useState(0);
  const fireRafRef = useRef<number | null>(null);

  // Skin Modding
  const [textureSlots, setTextureSlots] = useState<TextureSlotInfo[]>([]);
  const mainArchiveRef = useRef<LoadedArchiveData | null>(null);
  const allArchivesRef = useRef<Map<string, LoadedArchiveData>>(new Map());
  const matsBySlotRef = useRef<Map<string, EffectMaterial[]>>(new Map());
  const moddedCanvasesRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
  const mainTexSlotsRef = useRef<TextureSlotInfo[]>([]);
  const mainMatsBySlotRef = useRef<Map<string, EffectMaterial[]>>(new Map());
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const loadSeqRef = useRef(0);
  const effectHandlesRef = useRef<ActiveEffectHandle[]>([]);

  const customEffectTemplates = useMemo<CustomEffectTemplate[]>(() => {
    const store = storeRef.current;
    return Object.entries(store.effectInfo)
      .filter(([, info]) => {
        if (info.t === 0) {
          const stem = info.obj.replace(/\.obj$/i, '').trim().toLowerCase();
          return (
            stem.length > 0 &&
            (store.hasArchive(`eff:${stem}`) || store.hasArchive(`obj:${stem}`))
          );
        }
        return (info.t === 2 || info.t === 3) && info.tx.some(Boolean);
      })
      .map(([id, info]) => ({ id, info: info as CustomEffectInfo }))
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  }, [catalog, storeMode]);

  const disposeCurrentModel = () => {
    if (modelGroupRef.current) {
      disposeObject3D(modelGroupRef.current);
      modelGroupRef.current = null;
    }
  };

  const disposeCurrentEffects = () => {
    for (const h of effectHandlesRef.current) {
      h.dispose();
    }
    effectHandlesRef.current = [];
  };

  const disposeMountedWeapon = useCallback(() => {
    if (mountedFireRafRef.current) {
      cancelAnimationFrame(mountedFireRafRef.current);
      mountedFireRafRef.current = null;
    }
    for (const h of mountedHandlesRef.current) {
      h.dispose();
    }
    mountedHandlesRef.current = [];
    setMountedWeaponHandles([]);
    setMountedWeaponGroup(null);
    setMountedFirePhase('idle');
    setMountedFireProgress(0);
  }, []);

  const playSoundName = useCallback(async (wavName?: string) => {
    if (!wavName || soundEngineRef.current.muted) return;
    const bytes = await storeRef.current.loadSoundBytes(wavName);
    if (bytes) {
      void soundEngineRef.current.playWavBytes(wavName.toLowerCase(), bytes);
    }
  }, []);

  const toggleSoundMute = () => {
    const next = !soundMuted;
    soundEngineRef.current.muted = next;
    setSoundMuted(next);
  };

  const applySavedModsToMaterials = useCallback(
    (
      slots: TextureSlotInfo[],
      matsBySlot: Map<string, EffectMaterial[]>
    ): TextureSlotInfo[] => {
      return slots.map((slot) => {
        const moddedCanvas = moddedCanvasesRef.current.get(slot.slotKey);
        if (!moddedCanvas) return slot;
        const { threeTex, previewUrl } = canvasToThreeTexture(moddedCanvas);
        const mats = matsBySlot.get(slot.slotKey) || [];
        for (const m of mats) {
          m.map = threeTex;
          m.needsUpdate = true;
        }
        return { ...slot, isModded: true, previewUrl };
      });
    },
    []
  );

  const loadBodyConditionEffects = useCallback(
    async (bcs: BodyConditionInfo[], bcIdx: number, standaloneEffId?: string) => {
      const store = storeRef.current;
      disposeCurrentEffects();

      const effRoot = new THREE.Group();
      effRoot.name = 'EffectsRoot';

      const targetBc = bcs[bcIdx];
      let handles: ActiveEffectHandle[] = [];
      let effSlots: TextureSlotInfo[] = [];
      let effMats = new Map<string, EffectMaterial[]>();

      if (targetBc) {
        const bundle = await buildEffectsForBodyCondition(store, targetBc, effRoot);
        handles = bundle.handles;
        effSlots = bundle.effectTexSlots;
        effMats = bundle.effectMaterialsBySlot;
        for (const [k, v] of bundle.effectArchives) {
          allArchivesRef.current.set(k, v);
        }
      } else if (standaloneEffId && store.effectInfo[standaloneEffId]) {
        // Standalone effect preview
        const syntheticBc: BodyConditionInfo = {
          n: 'preview',
          m: '0x0',
          sf: 0,
          ef: 60,
          fps: 30,
          s: '',
          e: [
            {
              t: store.effectInfo[standaloneEffId].t,
              n: `${standaloneEffId}.eff`,
              p: [0, 0, 0],
              tg: [0, 0, 1],
              up: [0, 1, 0],
              w: 0,
              bb: 0,
            },
          ],
        };
        const bundle = await buildEffectsForBodyCondition(store, syntheticBc, effRoot);
        handles = bundle.handles;
        effSlots = bundle.effectTexSlots;
        effMats = bundle.effectMaterialsBySlot;
        for (const [k, v] of bundle.effectArchives) {
          allArchivesRef.current.set(k, v);
        }
      }

      effectHandlesRef.current = handles;
      setEffectHandles(handles);
      setEffectGroup(effRoot);

      // Merge main model + effect mesh texture slots
      const mergedMats = new Map<string, EffectMaterial[]>(mainMatsBySlotRef.current);
      for (const [k, list] of effMats) {
        mergedMats.set(k, [...(mergedMats.get(k) || []), ...list]);
      }
      matsBySlotRef.current = mergedMats;

      const combinedSlots = [...mainTexSlotsRef.current];
      for (const es of effSlots) {
        if (!combinedSlots.some((s) => s.slotKey === es.slotKey)) {
          combinedSlots.push(es);
        }
      }
      setTextureSlots(applySavedModsToMaterials(combinedSlots, mergedMats));
    },
    [applySavedModsToMaterials]
  );

  const selectCatalogEntry = useCallback(
    async (entry: CatalogEntry) => {
      const seq = ++loadSeqRef.current;
      if (fireRafRef.current) {
        cancelAnimationFrame(fireRafRef.current);
        fireRafRef.current = null;
      }
      disposeMountedWeapon();
      setMountedWeaponId(null);
      setFirePhase('idle');
      setFireProgress(0);
      setSelected(entry);
      setLoadingMsg(`Đang tải ${entry.t}...`);

      const store = storeRef.current;
      moddedCanvasesRef.current.clear();
      allArchivesRef.current.clear();
      mainArchiveRef.current = null;
      mainTexSlotsRef.current = [];
      mainMatsBySlotRef.current = new Map();

      const isEffStandalone = entry.id.startsWith('eff:');
      const cleanId = isEffStandalone ? entry.id.slice(4) : entry.id;
      const modelKey = isEffStandalone
        ? `eff:${cleanId}`
        : store.hasArchive(`obj:${cleanId}`)
        ? `obj:${cleanId}`
        : null;

      let nextGroup: THREE.Group | null = null;
      let nextMixer: THREE.AnimationMixer | null = null;
      let nextAction: THREE.AnimationAction | null = null;
      let nextDuration = 0;
      let nextStats: XMeshStats | null = null;

      if (modelKey) {
        const archive = await store.loadArchive(modelKey);
        if (seq !== loadSeqRef.current) return;
        if (archive) {
          mainArchiveRef.current = archive;
          allArchivesRef.current.set(modelKey, archive);
          if (archive.meshBytes) {
            const texMap = new Map(archive.textures.map((t) => [t.name, t.threeTex]));
            const parsed = buildThreeFromX(
              archive.meshBytes,
              archive.textures.map((t) => t.name),
              (n) => texMap.get(n) ?? null
            );
            const replacedMap = new Map<THREE.Material, EffectMaterial>();
            if (isEffStandalone || entry.c === 'effect') {
              const einfo = store.effectInfo[cleanId];
              const blendCfg =
                einfo && einfo.t === 0
                  ? getBlending(einfo.db, einfo.ab, einfo.sb)
                  : { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false };
              if (
                blendCfg.blending === THREE.AdditiveBlending ||
                blendCfg.blending === THREE.MultiplyBlending
              ) {
                const useInfoColor =
                  einfo && einfo.t === 0 && einfo.c[0] + einfo.c[1] + einfo.c[2] > 0.05;
                const col = useInfoColor
                  ? new THREE.Color(
                      Math.min(1, Math.max(0, einfo.c[0])),
                      Math.min(1, Math.max(0, einfo.c[1])),
                      Math.min(1, Math.max(0, einfo.c[2]))
                    )
                  : new THREE.Color(1, 1, 1);
                const alpha =
                  einfo && einfo.t === 0 && einfo.c[3] > 0.05 ? Math.min(1, einfo.c[3]) : 1;

                parsed.group.traverse((obj) => {
                  if (!(obj instanceof THREE.Mesh)) return;
                  const origArr = Array.isArray(obj.material) ? obj.material : [obj.material];
                  const nextArr: EffectMaterial[] = [];
                  for (const m of origArr) {
                    if (!(m instanceof THREE.MeshStandardMaterial)) continue;
                    const basic = new THREE.MeshBasicMaterial({
                      name: m.name,
                      map: m.map,
                      color: col,
                      transparent: true,
                      opacity: alpha,
                      blending: blendCfg.blending,
                      depthWrite: false,
                      side: THREE.DoubleSide,
                    });
                    basic.userData = { ...m.userData };
                    replacedMap.set(m, basic);
                    nextArr.push(basic);
                    m.dispose();
                  }
                  if (nextArr.length > 0) {
                    obj.material = Array.isArray(obj.material) ? nextArr : nextArr[0];
                  }
                });
              }
            }

            nextGroup = parsed.group;
            nextStats = parsed.stats;
            if (parsed.clips.length > 0) {
              nextMixer = new THREE.AnimationMixer(parsed.group);
              nextAction = nextMixer.clipAction(parsed.clips[0]);
              nextAction.play();
              nextDuration = parsed.clips[0].duration;
            }
            for (const t of archive.textures) {
              const slotKey = `${modelKey}:${t.name}`;
              const origMats = parsed.textureMaterials.get(t.name) || [];
              const mats = origMats.map((m) => replacedMap.get(m) ?? m);
              mainMatsBySlotRef.current.set(slotKey, mats);
              mainTexSlotsRef.current.push({
                slotKey,
                sourceModelKey: modelKey,
                entryName: t.name,
                entryType: t.type,
                materialName: cleanId,
                width: t.width,
                height: t.height,
                isEffectMesh: false,
                isModded: false,
                previewUrl: t.url,
                originalUrl: t.url,
                uvTriangles: parsed.uvByTexture.get(t.name) ?? null,
              });
            }
          }
        }
      }

      if (seq !== loadSeqRef.current) {
        if (nextGroup) disposeObject3D(nextGroup);
        return;
      }
      disposeCurrentModel();
      modelGroupRef.current = nextGroup;
      setModelGroup(nextGroup);
      setMixer(nextMixer);
      setMainAction(nextAction);
      setMainClipDuration(nextDuration);
      setMeshStats(nextStats);

      const oi = !isEffStandalone ? store.objectInfo[cleanId] : undefined;
      const bcs = oi?.bc ?? [];
      setBodyConditions(bcs);

      // Pick best default BodyCondition: bullet -> Booster1 -> Landing -> first with effects -> 0
      let defaultIdx = 0;
      if (bcs.length > 0) {
        const priority = ['bullet', 'booster1', 'landing', 'fire', 'stop', 'run'];
        const found = priority
          .map((p) => bcs.findIndex((b) => b.n.toLowerCase() === p && b.e.length > 0))
          .find((i) => i >= 0);
        if (found !== undefined) {
          defaultIdx = found;
        } else {
          const anyWithEff = bcs.findIndex((b) => b.e.length > 0);
          if (anyWithEff >= 0) defaultIdx = anyWithEff;
        }
      }
      setActiveBcIndex(defaultIdx);

      await loadBodyConditionEffects(bcs, defaultIdx, isEffStandalone ? cleanId : undefined);
      if (seq !== loadSeqRef.current) return;
      setLoadingMsg(null);

      // Prefetch remaining BodyConditions (fire, hit, Booster2..4, etc.) in background
      if (bcs.length > 1) {
        const priorityNames = new Set(['fire', 'bullet', 'hit', 'booster1', 'booster2', 'booster3', 'booster4']);
        const ordered = [
          ...bcs.map((b, i) => ({ b, i })).filter(({ b, i }) => i !== defaultIdx && priorityNames.has(b.n.toLowerCase())),
          ...bcs.map((b, i) => ({ b, i })).filter(({ b, i }) => i !== defaultIdx && !priorityNames.has(b.n.toLowerCase())),
        ];
        for (const { b } of ordered) {
          for (const link of b.e) {
            const effKey = link.n.replace(/\.eff$/i, '').trim();
            const einfo = store.effectInfo[effKey];
            if (!einfo) continue;
            if (einfo.t === 0) {
              const stem = einfo.obj.replace(/\.obj$/i, '').trim();
              if (store.hasArchive(`eff:${stem}`)) store.prefetchArchive(`eff:${stem}`);
              else if (store.hasArchive(`obj:${stem}`)) store.prefetchArchive(`obj:${stem}`);
            } else if (einfo.t === 1 && einfo.tx) {
              store.prefetchSprite(einfo.tx);
            } else if ((einfo.t === 2 || einfo.t === 3) && einfo.tx[0]) {
              store.prefetchSprite(einfo.tx[0]);
            }
          }
        }
      }
    },
    [loadBodyConditionEffects]
  );

  // Pick initial showcase item
  const pickInitialItem = useCallback(
    (cat: CatalogEntry[]) => {
      const preferred =
        cat.find((c) => c.id === '07002370') || // Trok missile
        cat.find((c) => c.c === 'weapon' && c.ec >= 3) ||
        cat.find((c) => c.c === 'gear' && c.ec > 0 && c.hm === 1) ||
        cat[0];
      if (preferred) {
        void selectCatalogEntry(preferred);
      }
    },
    [selectCatalogEntry]
  );

  const openLocalDirectoryHandle = useCallback(
    async (handle: LocalDirHandle) => {
      setInitStatus(`Đang đọc thư mục ${handle.name}...`);
      await storeRef.current.initLocalFromDirectoryHandle(handle, (msg) => setInitStatus(msg));
      setStoreMode('local');
      setCatalog(storeRef.current.catalog);
      setIconsVersion((v) => v + 1);
      setSavedDirHandle(null);
      setInitStatus(null);
      pickInitialItem(storeRef.current.catalog);
    },
    [pickInitialItem]
  );

  // Boot: restore saved local folder if permitted, else boot Online CDN
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await idbGet<LocalDirHandle>('saved-local-dir');
        if (saved && typeof saved.entries === 'function') {
          let perm: 'granted' | 'denied' | 'prompt' = 'prompt';
          try {
            perm = (await saved.queryPermission?.({ mode: 'read' })) ?? 'prompt';
          } catch {
            perm = 'prompt';
          }
          if (perm === 'granted') {
            try {
              await openLocalDirectoryHandle(saved);
              return;
            } catch {
              // Fall back to online store if saved folder is unreadable
            }
          } else if (perm === 'prompt' && !cancelled) {
            setSavedDirHandle(saved);
          }
        }

        await storeRef.current.initOnline(
          (msg) => setInitStatus(msg),
          () => setItemsVersion((v) => v + 1),
          () => setIconsVersion((v) => v + 1)
        );
        if (cancelled) return;
        setStoreMode('online');
        setCatalog(storeRef.current.catalog);
        setInitStatus(null);
        pickInitialItem(storeRef.current.catalog);
      } catch (err) {
        if (cancelled) return;
        setInitStatus(`Lỗi tải asset: ${(err as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
      disposeCurrentModel();
      disposeCurrentEffects();
      customEffectBuildSeqRef.current += 1;
      for (const handle of customEffectHandlesRef.current) handle.dispose();
      customEffectHandlesRef.current = [];
      disposeMountedWeapon();
    };
  }, [pickInitialItem, openLocalDirectoryHandle, disposeMountedWeapon]);

  const handleOpenLocalFolder = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      setInitStatus('Đang đọc thư mục PhiDoiLegend...');
      await storeRef.current.initLocalFromFiles(files, (msg) => setInitStatus(msg));
      setStoreMode('local');
      setCatalog(storeRef.current.catalog);
      setIconsVersion((v) => v + 1);
      setInitStatus(null);
      pickInitialItem(storeRef.current.catalog);
    } catch (err) {
      setInitStatus(`Lỗi mở folder: ${(err as Error).message}`);
    }
  };

  const handlePickLocalFolder = async () => {
    const picker = (window as WindowWithDirPicker).showDirectoryPicker;
    if (picker) {
      try {
        const handle = await picker({ id: 'phidoi-folder', mode: 'read' });
        await idbSet('saved-local-dir', handle);
        await openLocalDirectoryHandle(handle);
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
        setInitStatus(`Lỗi mở folder: ${(err as Error).message}`);
      }
      return;
    }
    folderInputRef.current?.click();
  };

  const handleRestoreSavedFolder = async () => {
    if (!savedDirHandle) return;
    try {
      const perm = (await savedDirHandle.requestPermission?.({ mode: 'read' })) ?? 'granted';
      if (perm !== 'granted') return;
      await openLocalDirectoryHandle(savedDirHandle);
    } catch (err) {
      setInitStatus(`Lỗi mở lại folder: ${(err as Error).message}`);
    }
  };

  const handleSwitchOnline = async () => {
    try {
      void idbDelete('saved-local-dir');
      setSavedDirHandle(null);
      setInitStatus('Đang chuyển về Online CDN...');
      await storeRef.current.initOnline(
        (msg) => setInitStatus(msg),
        () => setItemsVersion((v) => v + 1),
        () => setIconsVersion((v) => v + 1)
      );
      setStoreMode('online');
      setCatalog(storeRef.current.catalog);
      setInitStatus(null);
      pickInitialItem(storeRef.current.catalog);
    } catch (err) {
      setInitStatus(`Lỗi: ${(err as Error).message}`);
    }
  };

  const handleSelectBc = async (idx: number) => {
    setActiveBcIndex(idx);
    setLoadingMsg('Đang tải hiệu ứng...');
    await loadBodyConditionEffects(bodyConditions, idx);
    setLoadingMsg(null);
    const snd = bodyConditions[idx]?.s;
    if (snd) void playSoundName(snd);
  };

  const hasWeaponSequence = useMemo(() => {
    const names = new Set(bodyConditions.map((b) => b.n.toLowerCase()));
    return names.has('bullet') && (names.has('fire') || names.has('hit'));
  }, [bodyConditions]);

  const handleTriggerFireSequence = () => {
    if (!hasWeaponSequence) return;
    if (fireRafRef.current) cancelAnimationFrame(fireRafRef.current);

    const fireIdx = bodyConditions.findIndex((b) => b.n.toLowerCase() === 'fire');
    const bulletIdx = bodyConditions.findIndex((b) => b.n.toLowerCase() === 'bullet');
    const hitIdx = bodyConditions.findIndex((b) => b.n.toLowerCase() === 'hit');

    const start = performance.now();
    let lastPhase: 'idle' | 'fire' | 'bullet' | 'hit' = 'idle';

    const step = (now: number) => {
      const t = (now - start) / 1000;
      if (t < 0.45 && fireIdx >= 0) {
        if (lastPhase !== 'fire') {
          lastPhase = 'fire';
          setFirePhase('fire');
          setActiveBcIndex(fireIdx);
          void loadBodyConditionEffects(bodyConditions, fireIdx);
          if (bodyConditions[fireIdx]?.s) void playSoundName(bodyConditions[fireIdx].s);
        }
        setFireProgress(t / 0.45);
      } else if (t < 1.9 && bulletIdx >= 0) {
        if (lastPhase !== 'bullet') {
          lastPhase = 'bullet';
          setFirePhase('bullet');
          setActiveBcIndex(bulletIdx);
          void loadBodyConditionEffects(bodyConditions, bulletIdx);
          if (bodyConditions[bulletIdx]?.s) void playSoundName(bodyConditions[bulletIdx].s);
        }
        setFireProgress((t - 0.45) / 1.45);
      } else if (t < 3.05 && hitIdx >= 0) {
        if (lastPhase !== 'hit') {
          lastPhase = 'hit';
          setFirePhase('hit');
          setActiveBcIndex(hitIdx);
          void loadBodyConditionEffects(bodyConditions, hitIdx);
          if (bodyConditions[hitIdx]?.s) void playSoundName(bodyConditions[hitIdx].s);
        }
        setFireProgress((t - 1.9) / 1.15);
      } else {
        setFirePhase('idle');
        setFireProgress(0);
        const restoreIdx = bulletIdx >= 0 ? bulletIdx : 0;
        setActiveBcIndex(restoreIdx);
        void loadBodyConditionEffects(bodyConditions, restoreIdx);
        fireRafRef.current = null;
        return;
      }
      fireRafRef.current = requestAnimationFrame(step);
    };
    fireRafRef.current = requestAnimationFrame(step);
  };

  const handleToggleEffect = (uid: string) => {
    setEffectHandles((prev) =>
      prev.map((h) => {
        if (h.uid === uid) {
          h.visible = !h.visible;
          h.group.visible = h.visible;
        }
        return h;
      })
    );
  };

  const handleChangeEffectScale = (uid: string, scale: number) => {
    setEffectHandles((prev) =>
      prev.map((h) => {
        if (h.uid === uid) h.setScale?.(scale);
        return h;
      })
    );
  };

  const handleAddCustomEffect = (templateId: string) => {
    const template = customEffectTemplates.find((item) => item.id === templateId);
    if (!template) return;
    customEffectSeqRef.current += 1;
    const component: CustomEffectDraft = {
      id: `custom-${Date.now()}-${customEffectSeqRef.current}`,
      templateId: template.id,
      info: JSON.parse(JSON.stringify(template.info)) as CustomEffectInfo,
      position: [0, 0, 0],
      target: [0, 0, 1],
      scale: 1,
    };
    setCustomEffectComponents((prev) => [...prev, component]);
    setCustomEffectDirty(true);
    setCustomEffectError(null);
  };

  const handleUpdateCustomEffect = (component: CustomEffectDraft) => {
    setCustomEffectComponents((prev) =>
      prev.map((item) => (item.id === component.id ? component : item))
    );
    setCustomEffectDirty(true);
  };

  const handleChangeCustomEffectTemplate = (componentId: string, templateId: string) => {
    const template = customEffectTemplates.find((item) => item.id === templateId);
    if (!template) return;
    setCustomEffectComponents((prev) =>
      prev.map((component) =>
        component.id === componentId
          ? {
              ...component,
              templateId,
              info: JSON.parse(JSON.stringify(template.info)) as CustomEffectInfo,
            }
          : component
      )
    );
    setCustomEffectDirty(true);
  };

  const handleRemoveCustomEffect = (componentId: string) => {
    setCustomEffectComponents((prev) => prev.filter((component) => component.id !== componentId));
    setCustomEffectDirty(true);
  };

  const handlePreviewCustomEffect = async () => {
    const buildSeq = ++customEffectBuildSeqRef.current;
    for (const handle of customEffectHandlesRef.current) handle.dispose();
    customEffectHandlesRef.current = [];
    setCustomEffectHandles([]);
    setCustomEffectGroup(null);
    setCustomEffectError(null);

    if (customEffectComponents.length === 0) {
      setCustomEffectDirty(false);
      return;
    }

    setCustomEffectLoading(true);
    const root = new THREE.Group();
    root.name = 'CustomEffectComposition';
    try {
      const bundle = await buildCustomEffectComposition(
        storeRef.current,
        customEffectComponents,
        root
      );
      if (buildSeq !== customEffectBuildSeqRef.current) {
        for (const handle of bundle.handles) handle.dispose();
        return;
      }
      customEffectHandlesRef.current = bundle.handles;
      setCustomEffectHandles(bundle.handles);
      setCustomEffectGroup(root);
      setCustomEffectDirty(false);
      for (const [key, archive] of bundle.effectArchives) {
        allArchivesRef.current.set(key, archive);
      }
    } catch (err) {
      setCustomEffectError(`Không thể tạo preview: ${(err as Error).message}`);
    } finally {
      if (buildSeq === customEffectBuildSeqRef.current) setCustomEffectLoading(false);
    }
  };

  const handleClearCustomEffect = () => {
    customEffectBuildSeqRef.current += 1;
    for (const handle of customEffectHandlesRef.current) handle.dispose();
    customEffectHandlesRef.current = [];
    setCustomEffectHandles([]);
    setCustomEffectGroup(null);
    setCustomEffectComponents([]);
    setCustomEffectDirty(false);
    setCustomEffectError(null);
    setCustomEffectLoading(false);
  };

  const handleChangeEffectColor = (uid: string, hex: string) => {
    setEffectHandles((prev) =>
      prev.map((h) => {
        if (h.uid === uid) h.setColor(hex);
        return h;
      })
    );
  };

  const handleChangeEffectAlpha = (uid: string, alpha: number) => {
    setEffectHandles((prev) =>
      prev.map((h) => {
        if (h.uid === uid) h.setAlpha?.(alpha);
        return h;
      })
    );
  };

  const handleResetEffectColor = (uid: string) => {
    setEffectHandles((prev) =>
      prev.map((h) => {
        if (h.uid === uid) h.resetColor();
        return h;
      })
    );
  };

  const weaponHardpoints = useMemo<ObjectEffectLink[]>(() => {
    return bodyConditions.find((b) => b.n.toLowerCase() === 'weapon_position')?.e ?? [];
  }, [bodyConditions]);

  const weaponCatalog = useMemo(
    () => catalog.filter((c) => c.c === 'weapon' && c.ec > 0),
    [catalog]
  );

  const loadMountedWeaponPhase = useCallback(
    async (weaponId: string, phaseName: 'fire' | 'bullet' | 'hit', mode: 'all' | 'missiles' | 'guns') => {
      const store = storeRef.current;
      const wObj = store.objectInfo[weaponId];
      if (!wObj) return;
      const targetBc =
        wObj.bc.find((b) => b.n.toLowerCase() === phaseName && b.e.length > 0) ||
        wObj.bc.find((b) => b.n.toLowerCase() === 'bullet' && b.e.length > 0) ||
        wObj.bc.find((b) => b.e.length > 0);
      if (!targetBc) return;

      let pts = weaponHardpoints;
      if (mode === 'missiles' && pts.length >= 3) pts = pts.slice(2, 4);
      else if (mode === 'guns' && pts.length >= 2) pts = pts.slice(0, 2);
      if (pts.length === 0) return;

      for (const h of mountedHandlesRef.current) h.dispose();
      mountedHandlesRef.current = [];

      const mountRoot = new THREE.Group();
      mountRoot.name = `MountedWeapon_${weaponId}`;
      const allHandles: ActiveEffectHandle[] = [];

      await Promise.all(
        pts.map(async (hp, hpIdx) => {
          const hpGroup = new THREE.Group();
          const p = hp.p ?? [0, 0, 0];
          hpGroup.position.set(p[0], p[1], -p[2]);
          hpGroup.name = `Hardpoint_${hpIdx}`;
          mountRoot.add(hpGroup);
          const bundle = await buildEffectsForBodyCondition(store, targetBc, hpGroup);
          for (const h of bundle.handles) allHandles.push(h);
        })
      );

      mountedHandlesRef.current = allHandles;
      setMountedWeaponHandles(allHandles);
      setMountedWeaponGroup(mountRoot);
    },
    [weaponHardpoints]
  );

  const handleMountWeapon = async (weaponId: string | null) => {
    disposeMountedWeapon();
    setMountedWeaponId(weaponId);
    if (!weaponId) return;
    await loadMountedWeaponPhase(weaponId, 'bullet', hardpointMode);
  };

  const handleChangeHardpointMode = async (mode: 'all' | 'missiles' | 'guns') => {
    setHardpointMode(mode);
    if (mountedWeaponId) {
      await loadMountedWeaponPhase(mountedWeaponId, 'bullet', mode);
    }
  };

  const handleFireMountedWeapon = () => {
    if (!mountedWeaponId) return;
    const wObj = storeRef.current.objectInfo[mountedWeaponId];
    if (!wObj) return;
    if (mountedFireRafRef.current) cancelAnimationFrame(mountedFireRafRef.current);

    const fireBc = wObj.bc.find((b) => b.n.toLowerCase() === 'fire');
    const bulletBc = wObj.bc.find((b) => b.n.toLowerCase() === 'bullet');
    const hitBc = wObj.bc.find((b) => b.n.toLowerCase() === 'hit');

    const start = performance.now();
    let lastPhase: 'idle' | 'fire' | 'bullet' | 'hit' = 'idle';

    const step = (now: number) => {
      const t = (now - start) / 1000;
      if (t < 0.4 && fireBc) {
        if (lastPhase !== 'fire') {
          lastPhase = 'fire';
          setMountedFirePhase('fire');
          void loadMountedWeaponPhase(mountedWeaponId, 'fire', hardpointMode);
          if (fireBc.s) void playSoundName(fireBc.s);
        }
        setMountedFireProgress(t / 0.4);
      } else if (t < 1.85 && bulletBc) {
        if (lastPhase !== 'bullet') {
          lastPhase = 'bullet';
          setMountedFirePhase('bullet');
          void loadMountedWeaponPhase(mountedWeaponId, 'bullet', hardpointMode);
          if (bulletBc.s) void playSoundName(bulletBc.s);
        }
        setMountedFireProgress((t - 0.4) / 1.45);
      } else if (t < 2.9 && hitBc) {
        if (lastPhase !== 'hit') {
          lastPhase = 'hit';
          setMountedFirePhase('hit');
          void loadMountedWeaponPhase(mountedWeaponId, 'hit', hardpointMode);
          if (hitBc.s) void playSoundName(hitBc.s);
        }
        setMountedFireProgress((t - 1.85) / 1.05);
      } else {
        setMountedFirePhase('idle');
        setMountedFireProgress(0);
        void loadMountedWeaponPhase(mountedWeaponId, 'bullet', hardpointMode);
        mountedFireRafRef.current = null;
        return;
      }
      mountedFireRafRef.current = requestAnimationFrame(step);
    };
    mountedFireRafRef.current = requestAnimationFrame(step);
  };

  const handleDropObjFile = async (file: File) => {
    const seq = ++loadSeqRef.current;
    try {
      setLoadingMsg(`Đang đọc file ${file.name}...`);
      const { stem, archive } = await storeRef.current.loadSingleObjFile(file);
      if (seq !== loadSeqRef.current) return;

      disposeMountedWeapon();
      setMountedWeaponId(null);
      moddedCanvasesRef.current.clear();
      allArchivesRef.current.clear();
      mainTexSlotsRef.current = [];
      mainMatsBySlotRef.current = new Map();
      mainArchiveRef.current = archive;
      allArchivesRef.current.set(archive.modelKey, archive);

      let nextGroup: THREE.Group | null = null;
      let nextMixer: THREE.AnimationMixer | null = null;
      let nextAction: THREE.AnimationAction | null = null;
      let nextDuration = 0;
      let nextStats: XMeshStats | null = null;

      if (archive.meshBytes) {
        const texMap = new Map(archive.textures.map((t) => [t.name, t.threeTex]));
        const parsed = buildThreeFromX(
          archive.meshBytes,
          archive.textures.map((t) => t.name),
          (n) => texMap.get(n) ?? null
        );
        nextGroup = parsed.group;
        nextStats = parsed.stats;
        if (parsed.clips.length > 0) {
          nextMixer = new THREE.AnimationMixer(parsed.group);
          nextAction = nextMixer.clipAction(parsed.clips[0]);
          nextAction.play();
          nextDuration = parsed.clips[0].duration;
        }
        for (const t of archive.textures) {
          const slotKey = `${archive.modelKey}:${t.name}`;
          const mats = parsed.textureMaterials.get(t.name) || [];
          mainMatsBySlotRef.current.set(slotKey, mats);
          mainTexSlotsRef.current.push({
            slotKey,
            sourceModelKey: archive.modelKey,
            entryName: t.name,
            entryType: t.type,
            materialName: stem,
            width: t.width,
            height: t.height,
            isEffectMesh: false,
            isModded: false,
            previewUrl: t.url,
            originalUrl: t.url,
            uvTriangles: parsed.uvByTexture.get(t.name) ?? null,
          });
        }
      }

      disposeCurrentModel();
      modelGroupRef.current = nextGroup;
      setModelGroup(nextGroup);
      setMixer(nextMixer);
      setMainAction(nextAction);
      setMainClipDuration(nextDuration);
      setMeshStats(nextStats);

      const oi = storeRef.current.objectInfo[stem];
      const bcs = oi?.bc ?? [];
      setBodyConditions(bcs);
      const defaultIdx = Math.max(0, bcs.findIndex((b) => b.e.length > 0));
      setActiveBcIndex(defaultIdx);

      setSelected({
        id: stem,
        t: `${file.name} (Local Drop)`,
        c: 'other',
        hm: 1,
        ro: 1,
        ec: bcs.reduce((a, b) => a + b.e.length, 0),
        bc: bcs.filter((b) => b.e.length > 0).map((b) => b.n),
        an: [],
      });

      await loadBodyConditionEffects(bcs, defaultIdx);
      setLoadingMsg(null);
    } catch (err) {
      setLoadingMsg(null);
      alert(`Lỗi đọc file .obj: ${(err as Error).message}`);
    }
  };

  // Skin Modding handlers
  const applyCanvasToSlot = (slotKey: string, canvas: HTMLCanvasElement) => {
    moddedCanvasesRef.current.set(slotKey, canvas);
    const { threeTex, previewUrl } = canvasToThreeTexture(canvas);
    const mats = matsBySlotRef.current.get(slotKey) || [];
    for (const m of mats) {
      m.map = threeTex;
      m.userData.isSkinModded = true;
      m.needsUpdate = true;
    }
    setTextureSlots((prev) =>
      prev.map((s) =>
        s.slotKey === slotKey
          ? { ...s, isModded: true, previewUrl, width: canvas.width, height: canvas.height }
          : s
      )
    );
  };

  const handleUploadSkinFile = async (slotKey: string, file: File) => {
    try {
      const canvas = await fileToCanvas(file);
      applyCanvasToSlot(slotKey, canvas);
    } catch (err) {
      alert(`Không đọc được ảnh skin: ${(err as Error).message}`);
    }
  };

  const handleApplyHsvSkin = async (
    slotKey: string,
    hue: number,
    sat: number,
    bright: number
  ) => {
    const slot = textureSlots.find((s) => s.slotKey === slotKey);
    if (!slot) return;
    const canvas = await applyColorFilterToUrl(slot.originalUrl, hue, sat, bright);
    applyCanvasToSlot(slotKey, canvas);
  };

  const handleResetSkin = (slotKey: string) => {
    moddedCanvasesRef.current.delete(slotKey);
    const slot = textureSlots.find((s) => s.slotKey === slotKey);
    if (!slot) return;
    const arch = allArchivesRef.current.get(slot.sourceModelKey);
    const orig = arch?.textures.find((t) => t.name === slot.entryName);
    if (orig) {
      const mats = matsBySlotRef.current.get(slotKey) || [];
      for (const m of mats) {
        m.map = orig.threeTex;
        m.userData.isSkinModded = false;
        m.needsUpdate = true;
      }
      setTextureSlots((prev) =>
        prev.map((s) =>
          s.slotKey === slotKey
            ? { ...s, isModded: false, previewUrl: orig.url, width: orig.width, height: orig.height }
            : s
        )
      );
    }
  };

  const handleDownloadSlotPng = async (slot: TextureSlotInfo) => {
    const canvas = moddedCanvasesRef.current.get(slot.slotKey) ?? (await urlToCanvas(slot.previewUrl));
    const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/png'));
    triggerBlobDownload(blob, `${slot.entryName}.png`);
  };

  const handleDownloadSlotUv = async (slot: TextureSlotInfo) => {
    if (!slot.uvTriangles) return;
    const blob = await renderUvWireframeBlob(slot.uvTriangles, 1024);
    triggerBlobDownload(blob, `${slot.entryName}_UV.png`);
  };

  const handleExportArchive = async (modelKey: string) => {
    const arch = allArchivesRef.current.get(modelKey);
    if (!arch) return;
    const bytes = await exportModdedObjArchive(arch, moddedCanvasesRef.current);
    const stem = modelKey.replace(/^(obj|eff):/, '');
    triggerBlobDownload(bytes, `${stem}.obj`);
  };

  const handleDownloadRawX = () => {
    const raw = mainArchiveRef.current?.meshBytes;
    if (!raw || !selected) return;
    const { mode, body } = decompressXFile(raw);
    const prefix = new TextEncoder().encode(
      mode === 'bin' ? 'xof 0303bin 0032' : 'xof 0303txt 0032'
    );
    const out = new Uint8Array(prefix.length + body.length);
    out.set(prefix, 0);
    out.set(body, prefix.length);
    triggerBlobDownload(out, `${selected.id.replace('eff:', '')}.x`);
  };

  const jumpToPrefix = (cat: CatalogEntry['c'], preferId?: string) => {
    const hit =
      (preferId && catalog.find((c) => c.id === preferId)) ||
      catalog.find((c) => c.c === cat && c.ec > 0 && c.hm === 1) ||
      catalog.find((c) => c.c === cat && c.hm === 1);
    if (hit) void selectCatalogEntry(hit);
  };

  const animRange = useMemo(() => {
    if (mainClipDuration <= 0 || bodyConditions.length === 0) return null;
    const isValid = (b?: BodyConditionInfo) =>
      Boolean(b && (b.ef ?? 0) > (b.sf ?? 0) + 0.01);
    const idleFallbackNames = new Set([
      'booster1',
      'booster2',
      'booster3',
      'booster4',
      'stop',
      'run',
      'walk',
      'landing',
      'nightfly',
    ]);
    const current = bodyConditions[activeBcIndex];
    const chosen = isValid(current)
      ? current
      : bodyConditions.find((b) => isValid(b) && idleFallbackNames.has(b.n.toLowerCase()));
    if (!chosen) return null;
    const start = Math.min((chosen.sf ?? 0) / 30, mainClipDuration);
    const end = Math.min((chosen.ef ?? 0) / 30, mainClipDuration);
    const fps = chosen.fps ?? 30;
    const rate = (fps > 0 ? fps : 30) / 30;
    return { start, end, rate };
  }, [bodyConditions, activeBcIndex, mainClipDuration]);

  const cleanSelectedId = selected?.id.replace('eff:', '') ?? '';
  const linkedItems = useMemo(
    () => (cleanSelectedId ? storeRef.current.itemsById[cleanSelectedId] || [] : []),
    [cleanSelectedId, itemsVersion, storeMode]
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <Rocket size={18} color="#38bdf8" />
          <span>PhiDoiLegend 3D Studio</span>
          <span className="brand-badge">
            {storeMode === 'online' ? 'Online Assets (100%)' : 'Local PhiDoiLegend'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            className="btn btn-sm"
            onClick={() => jumpToPrefix('weapon', '07002370')}
            title="Xem mẫu Tên lửa Trok + Hiệu ứng bắn/nổ"
          >
            <Rocket size={12} color="#fcd34d" /> Tên lửa Trok
          </button>
          <button
            className="btn btn-sm"
            onClick={() => jumpToPrefix('gear', '12110600')}
            title="Xem mẫu Giáp B-Gear + Booster"
          >
            <Shield size={12} color="#7dd3fc" /> Giáp & Booster
          </button>
          <button
            className="btn btn-sm"
            onClick={() => jumpToPrefix('monster', '02000000')}
            title="Xem mẫu Quái / Boss"
          >
            <Skull size={12} color="#f43f5e" /> Quái / Boss
          </button>

          <input
            ref={folderInputRef}
            type="file"
            style={{ display: 'none' }}
            // @ts-expect-error webkitdirectory is supported in Chromium/Safari/Firefox
            webkitdirectory=""
            multiple
            onChange={(e) => void handleOpenLocalFolder(e.target.files)}
          />

          {storeMode === 'online' && savedDirHandle && (
            <button
              className="btn btn-sm btn-amber"
              onClick={() => void handleRestoreSavedFolder()}
              title={`Cấp quyền đọc để mở lại thư mục "${savedDirHandle.name}" đã lưu`}
            >
              <FolderOpen size={13} /> Mở lại {savedDirHandle.name}
            </button>
          )}

          <button
            className="btn btn-sm btn-primary"
            onClick={() => void handlePickLocalFolder()}
            title="Mở thư mục game PhiDoiLegend trên máy và ghi nhớ cho lần sau"
          >
            <FolderOpen size={13} /> Mở folder PhiDoiLegend
          </button>

          {storeMode === 'local' && (
            <button className="btn btn-sm" onClick={handleSwitchOnline}>
              <Globe size={13} /> Quay lại Online
            </button>
          )}
        </div>
      </header>

      {initStatus ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <div className="card" style={{ padding: '18px 26px', borderColor: 'var(--accent)' }}>
            {initStatus}
          </div>
        </div>
      ) : (
        <main className="workspace">
          <CatalogSidebar
            catalog={catalog}
            selectedId={selected?.id ?? null}
            onSelect={(e) => void selectCatalogEntry(e)}
            store={storeRef.current}
            iconsVersion={iconsVersion}
          />

          <Viewport3D
            ref={viewportRef}
            modelGroup={modelGroup}
            effectGroup={effectGroup}
            customEffectGroup={customEffectGroup}
            mixer={mixer}
            mainAction={mainAction}
            animRange={animRange}
            effectHandles={effectHandles}
            customEffectHandles={customEffectHandles}
            title={selected?.t ?? 'PhiDoiLegend'}
            modelId={selected?.id ?? ''}
            activeBodyConditionName={bodyConditions[activeBcIndex]?.n ?? null}
            meshStats={meshStats}
            loadingMsg={loadingMsg}
            hasWeaponSequence={hasWeaponSequence}
            onTriggerFireSequence={handleTriggerFireSequence}
            firePhase={firePhase}
            fireProgress={fireProgress}
            mountedWeaponGroup={mountedWeaponGroup}
            mountedWeaponHandles={mountedWeaponHandles}
            mountedFirePhase={mountedFirePhase}
            mountedFireProgress={mountedFireProgress}
            soundMuted={soundMuted}
            onToggleSoundMute={toggleSoundMute}
            onDropObjFile={(f) => void handleDropObjFile(f)}
          />

          <InspectorPanel
            selected={selected}
            bodyConditions={bodyConditions}
            activeBcIndex={activeBcIndex}
            onSelectBc={(i) => void handleSelectBc(i)}
            effectHandles={effectHandles}
            onToggleEffect={handleToggleEffect}
            onChangeEffectScale={handleChangeEffectScale}
            onChangeEffectColor={handleChangeEffectColor}
            onChangeEffectAlpha={handleChangeEffectAlpha}
            onResetEffectColor={handleResetEffectColor}
            customEffectTemplates={customEffectTemplates}
            customEffectComponents={customEffectComponents}
            customEffectLoading={customEffectLoading}
            customEffectDirty={customEffectDirty}
            customEffectError={customEffectError}
            onAddCustomEffect={handleAddCustomEffect}
            onUpdateCustomEffect={handleUpdateCustomEffect}
            onRemoveCustomEffect={handleRemoveCustomEffect}
            onPreviewCustomEffect={() => void handlePreviewCustomEffect()}
            onClearCustomEffect={handleClearCustomEffect}
            onPlaySound={(wav) => void playSoundName(wav)}
            weaponHardpoints={weaponHardpoints}
            weaponCatalog={weaponCatalog}
            mountedWeaponId={mountedWeaponId}
            hardpointMode={hardpointMode}
            onChangeHardpointMode={(m) => void handleChangeHardpointMode(m)}
            onMountWeapon={(id) => void handleMountWeapon(id)}
            onFireMountedWeapon={handleFireMountedWeapon}
            mountedFirePhase={mountedFirePhase}
            hasWeaponSequence={hasWeaponSequence}
            onTriggerFireSequence={handleTriggerFireSequence}
            textureSlots={textureSlots}
            onUploadSkinFile={(k, f) => void handleUploadSkinFile(k, f)}
            onApplyHsvSkin={(k, h, s, b) => void handleApplyHsvSkin(k, h, s, b)}
            onResetSkin={handleResetSkin}
            onDownloadSlotPng={(s) => void handleDownloadSlotPng(s)}
            onDownloadSlotUv={(s) => void handleDownloadSlotUv(s)}
            onExportArchive={(mk) => void handleExportArchive(mk)}
            linkedItems={linkedItems}
            meshStats={meshStats}
            onDownloadRawX={handleDownloadRawX}
            hasRawX={Boolean(mainArchiveRef.current?.meshBytes)}
          />
        </main>
      )}
    </div>
  );
}

export default App;
