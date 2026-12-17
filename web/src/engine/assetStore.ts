import * as THREE from 'three';
import {
  BodyConditionInfo,
  CatalogCategory,
  CatalogEntry,
  EffectInfoEntry,
  LinkedItemMeta,
  ModelMeta,
  ObjectEffectLink,
  ObjectInfoEntry,
  PacksIndex,
} from '../types/assets';
import { GameDataEntry, isXFilePayload, parseGameData } from './atumArchive';
import { idbGet, idbSet } from './idbCache';
import { decodeTga, isTgaData } from './tgaCodec';

export type StoreMode = 'online' | 'local';

export interface LocalDirEntryHandle {
  kind: 'file' | 'directory';
  name: string;
}

export interface LocalFileHandle extends LocalDirEntryHandle {
  kind: 'file';
  getFile: () => Promise<File>;
}

export interface LocalDirHandle extends LocalDirEntryHandle {
  kind: 'directory';
  entries: () => AsyncIterable<[string, LocalFileHandle | LocalDirHandle]>;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'denied' | 'prompt'>;
}

interface LocalSpecialFiles {
  objInfFile: (() => Promise<File>) | null;
  effInfFile: (() => Promise<File>) | null;
  omiFile: (() => Promise<File>) | null;
  spreffFile: (() => Promise<File>) | null;
  steffFile: (() => Promise<File>) | null;
  soundDatFile: (() => Promise<File>) | null;
  bigItemFile: (() => Promise<File>) | null;
  itemTexFile: (() => Promise<File>) | null;
}

export interface LoadedArchiveData {
  modelKey: string;
  meshBytes: Uint8Array | null;
  textures: {
    name: string;
    type: number;
    width: number;
    height: number;
    url: string;
    threeTex: THREE.Texture;
  }[];
}

function decodeAscii(bytes: Uint8Array, start: number, len: number): string {
  let end = 0;
  while (end < len && bytes[start + end] !== 0) end++;
  let s = '';
  for (let i = 0; i < end; i++) s += String.fromCharCode(bytes[start + i]);
  return s.trim();
}

function decodeCp1258(bytes: Uint8Array, start: number, len: number): string {
  let end = 0;
  while (end < len && bytes[start + end] !== 0) end++;
  try {
    const dec = new TextDecoder('windows-1258', { fatal: false });
    return dec.decode(bytes.subarray(start, start + end)).replace(/\\[cytrgbmewCYTRGBMEW]/g, '').trim();
  } catch {
    return decodeAscii(bytes, start, end);
  }
}

// Robust path check: `webkitRelativePath` (file-input fallback) has no leading
// slash, while the directory-handle walk builds `/dir/...` paths. Compare path
// segments instead of relying on a leading `/`.
function hasPathSegment(rel: string, segment: string): boolean {
  return rel.split('/').includes(segment);
}

export class AssetStore {
  public mode: StoreMode = 'online';
  public catalog: CatalogEntry[] = [];
  public objectInfo: Record<string, ObjectInfoEntry> = {};
  public effectInfo: Record<string, EffectInfoEntry> = {};
  public itemsById: Record<string, LinkedItemMeta[]> = {};

  // Online mode indices
  private packsIndex: PacksIndex | null = null;
  private soundsIndex: PacksIndex | null = null;
  private iconsIndex: PacksIndex | null = null;
  private modelsMeta: Record<string, ModelMeta> = {};
  private spreffIndex: Record<string, string> = {};

  // Local mode files
  private localObjFiles = new Map<string, () => Promise<File>>(); // "obj:id" | "eff:id" -> lazy File getter
  private localSpreffMap = new Map<string, Uint8Array>();
  private localSoundMap = new Map<string, Uint8Array>();
  private localBigItemMap = new Map<string, Uint8Array>();
  private localItemMap = new Map<string, Uint8Array>();

  // Caches & in-flight deduplication
  private blobCache = new Map<string, Uint8Array>();
  private inFlightSlices = new Map<string, Promise<Uint8Array | null>>();
  private texUrlCache = new Map<string, string>();
  private threeTexCache = new Map<string, THREE.Texture>();
  private iconUrlCache = new Map<string, string | null>();
  private inFlightIcons = new Map<string, Promise<string | null>>();
  private archiveCache = new Map<string, LoadedArchiveData>();
  private inFlightArchives = new Map<string, Promise<LoadedArchiveData | null>>();
  private fullPackFallback = new Map<string, Uint8Array>();

  async initOnline(
    onProgress?: (msg: string) => void,
    onItemsLoaded?: () => void,
    onIconsLoaded?: () => void
  ): Promise<void> {
    this.mode = 'online';
    this.clearRuntimeCaches();

    onProgress?.('Đang tải danh mục model & hiệu ứng...');
    const [packsIdx, modelsMeta, spreffIdx, objInfo, effInfo, catalog] =
      await Promise.all([
        this.fetchJsonCached<PacksIndex>('packs-index', 'assets/packs-index.json'),
        this.fetchJsonCached<Record<string, ModelMeta>>('models-meta', 'assets/models-meta.json'),
        this.fetchJsonCached<Record<string, string>>('spreff-index', 'assets/spreff-index.json'),
        this.fetchJsonCached<Record<string, ObjectInfoEntry>>('objectinfo', 'assets/objectinfo.json'),
        this.fetchJsonCached<Record<string, EffectInfoEntry>>('effectinfo', 'assets/effectinfo.json'),
        this.fetchJsonCached<CatalogEntry[]>('catalog', 'assets/catalog.json'),
      ]);

    this.packsIndex = packsIdx;
    this.modelsMeta = modelsMeta;
    this.spreffIndex = spreffIdx;
    this.objectInfo = objInfo;
    this.effectInfo = effInfo;
    this.catalog = catalog;

    // Lazy-load items-by-id.json and sounds-index.json in background (non-blocking)
    void this.fetchJsonCached<Record<string, LinkedItemMeta[]>>(
      'items-by-id',
      'assets/items-by-id.json'
    )
      .then((itemsById) => {
        if (this.mode === 'online') {
          this.itemsById = itemsById;
          onItemsLoaded?.();
        }
      })
      .catch(() => {});

    void this.fetchJsonCached<PacksIndex>('sounds-index', 'assets/sounds-index.json')
      .then((sndIdx) => {
        if (this.mode === 'online') {
          this.soundsIndex = sndIdx;
        }
      })
      .catch(() => {});

    void this.fetchJsonCached<PacksIndex>('icons-index', 'assets/icons-index.json')
      .then((icoIdx) => {
        if (this.mode === 'online') {
          this.iconsIndex = icoIdx;
          onIconsLoaded?.();
        }
      })
      .catch(() => {});
  }

  async initLocalFromFiles(
    fileList: FileList | File[],
    onProgress?: (msg: string) => void
  ): Promise<void> {
    const objFiles = new Map<string, () => Promise<File>>();
    const special: LocalSpecialFiles = {
      objInfFile: null,
      effInfFile: null,
      omiFile: null,
      spreffFile: null,
      steffFile: null,
      soundDatFile: null,
      bigItemFile: null,
      itemTexFile: null,
    };

    for (const f of Array.from(fileList)) {
      const rel = (f.webkitRelativePath || f.name).replace(/\\/g, '/').toLowerCase();
      const base = f.name.toLowerCase();
      const stem = base.replace(/\.[^.]+$/, '');
      const getter = () => Promise.resolve(f);
      if (hasPathSegment(rel, 'res-obj') && base.endsWith('.obj')) {
        objFiles.set(`obj:${stem}`, getter);
      } else if (hasPathSegment(rel, 'res-eff') && base.endsWith('.obj')) {
        objFiles.set(`eff:${stem}`, getter);
      } else if (base === 'objectinfo.inf') {
        special.objInfFile = getter;
      } else if (base === 'effectinfo.inf') {
        special.effInfFile = getter;
      } else if (base === 'omi.tex') {
        special.omiFile = getter;
      } else if (base === 'spreff.tex') {
        special.spreffFile = getter;
      } else if (base === 'steff.tex') {
        special.steffFile = getter;
      } else if (base === 'sound.dat') {
        special.soundDatFile = getter;
      } else if (base === 'bigitem.tex') {
        special.bigItemFile = getter;
      } else if (base === 'item.tex') {
        special.itemTexFile = getter;
      }
    }

    await this.initLocalCore(objFiles, special, onProgress);
  }

  async initLocalFromDirectoryHandle(
    dirHandle: LocalDirHandle,
    onProgress?: (msg: string) => void
  ): Promise<void> {
    onProgress?.(`Đang quét thư mục ${dirHandle.name}...`);
    const objFiles = new Map<string, () => Promise<File>>();
    const special: LocalSpecialFiles = {
      objInfFile: null,
      effInfFile: null,
      omiFile: null,
      spreffFile: null,
      steffFile: null,
      soundDatFile: null,
      bigItemFile: null,
      itemTexFile: null,
    };

    const walk = async (dir: LocalDirHandle, relPrefix: string, depth: number) => {
      for await (const [name, entry] of dir.entries()) {
        const lower = name.toLowerCase();
        if (entry.kind === 'directory') {
          if (depth < 3 && !lower.startsWith('.') && lower !== 'extracted' && lower !== 'web') {
            await walk(entry as LocalDirHandle, `${relPrefix}/${lower}`, depth + 1);
          }
          continue;
        }
        const fh = entry as LocalFileHandle;
        const getter = () => fh.getFile();
        const rel = `${relPrefix}/${lower}`;
        const stem = lower.replace(/\.[^.]+$/, '');
        if (hasPathSegment(rel, 'res-obj') && lower.endsWith('.obj')) {
          objFiles.set(`obj:${stem}`, getter);
        } else if (hasPathSegment(rel, 'res-eff') && lower.endsWith('.obj')) {
          objFiles.set(`eff:${stem}`, getter);
        } else if (lower === 'objectinfo.inf') {
          special.objInfFile = getter;
        } else if (lower === 'effectinfo.inf') {
          special.effInfFile = getter;
        } else if (lower === 'omi.tex') {
          special.omiFile = getter;
        } else if (lower === 'spreff.tex') {
          special.spreffFile = getter;
        } else if (lower === 'steff.tex') {
          special.steffFile = getter;
        } else if (lower === 'sound.dat') {
          special.soundDatFile = getter;
        } else if (lower === 'bigitem.tex') {
          special.bigItemFile = getter;
        } else if (lower === 'item.tex') {
          special.itemTexFile = getter;
        }
      }
    };

    await walk(dirHandle, `/${dirHandle.name.toLowerCase()}`, 0);
    await this.initLocalCore(objFiles, special, onProgress);
  }

  private async initLocalCore(
    objFiles: Map<string, () => Promise<File>>,
    special: LocalSpecialFiles,
    onProgress?: (msg: string) => void
  ): Promise<void> {
    this.mode = 'local';
    this.clearRuntimeCaches();
    this.localObjFiles = objFiles;
    this.localSpreffMap.clear();
    this.localSoundMap.clear();
    this.localBigItemMap.clear();
    this.localItemMap.clear();

    if (this.localObjFiles.size === 0) {
      throw new Error('Không tìm thấy file .obj nào trong Res-obj/ hoặc Res-eff/');
    }

    onProgress?.('Đang đọc objectinfo.inf & effectinfo.inf...');
    const [objInfFile, effInfFile, omiFile, spreffFile, steffFile, soundDatFile, bigItemFile, itemTexFile] =
      await Promise.all([
        special.objInfFile ? special.objInfFile() : Promise.resolve(null),
        special.effInfFile ? special.effInfFile() : Promise.resolve(null),
        special.omiFile ? special.omiFile() : Promise.resolve(null),
        special.spreffFile ? special.spreffFile() : Promise.resolve(null),
        special.steffFile ? special.steffFile() : Promise.resolve(null),
        special.soundDatFile ? special.soundDatFile() : Promise.resolve(null),
        special.bigItemFile ? special.bigItemFile() : Promise.resolve(null),
        special.itemTexFile ? special.itemTexFile() : Promise.resolve(null),
      ]);

    this.objectInfo = objInfFile
      ? this.parseLocalObjectInfo(await objInfFile.arrayBuffer())
      : {};
    this.effectInfo = effInfFile
      ? this.parseLocalEffectInfo(await effInfFile.arrayBuffer())
      : {};

    onProgress?.('Đang đọc spreff.tex & sound.dat...');
    for (const sf of [spreffFile, steffFile]) {
      if (!sf) continue;
      for (const e of parseGameData(await sf.arrayBuffer())) {
        this.localSpreffMap.set(e.name.toLowerCase(), e.data);
      }
    }
    if (soundDatFile) {
      for (const e of parseGameData(await soundDatFile.arrayBuffer())) {
        this.localSoundMap.set(e.name.toLowerCase(), e.data);
      }
    }
    if (bigItemFile) {
      for (const e of parseGameData(await bigItemFile.arrayBuffer())) {
        this.localBigItemMap.set(e.name.trim(), e.data);
      }
    }
    if (itemTexFile) {
      for (const e of parseGameData(await itemTexFile.arrayBuffer())) {
        this.localItemMap.set(e.name.trim(), e.data);
      }
    }

    onProgress?.('Đang lập chỉ mục omi.tex & catalog...');
    const { items, monsters } = omiFile
      ? this.parseLocalOmi(await omiFile.arrayBuffer())
      : { items: [], monsters: [] };

    const monMap = new Map<string, string>();
    for (const [mid, mname] of monsters) {
      if (mname) monMap.set(String(mid).padStart(8, '0'), mname);
    }

    const resObjIds = new Set<string>();
    for (const k of this.localObjFiles.keys()) {
      if (k.startsWith('obj:')) resObjIds.add(k.slice(4));
    }

    const linked: Record<string, LinkedItemMeta[]> = {};
    for (const [itemNum, kind, name, srcIdx] of items) {
      if (!name) continue;
      const sid = String(srcIdx).padStart(8, '0');
      const candidates =
        kind === 16
          ? [`12${sid.slice(2)}`, sid]
          : kind <= 15
          ? [`07${sid.slice(2)}`, sid]
          : [sid, `12${sid.slice(2)}`, `01${sid.slice(2)}`];
      const target = candidates.find((c) => c in this.objectInfo || resObjIds.has(c));
      if (target) {
        (linked[target] ||= []).push({ id: itemNum, k: kind, n: name });
      }
    }
    this.itemsById = linked;

    const allIds = Array.from(new Set([...resObjIds, ...Object.keys(this.objectInfo)])).sort();
    const cat: CatalogEntry[] = [];

    for (const cid of allIds) {
      const hasResObj = this.localObjFiles.has(`obj:${cid}`);
      const oi = this.objectInfo[cid];
      const effCount = oi ? oi.bc.reduce((acc, b) => acc + b.e.length, 0) : 0;
      const bcNames = oi ? oi.bc.filter((b) => b.e.length > 0).map((b) => b.n) : [];
      let hasEffMesh = false;
      if (oi) {
        for (const bc of oi.bc) {
          for (const ef of bc.e) {
            const einfo = this.effectInfo[ef.n.replace(/\.eff$/i, '')];
            if (einfo && einfo.t === 0) {
              const stem = einfo.obj.replace(/\.obj$/i, '').toLowerCase();
              if (this.localObjFiles.has(`eff:${stem}`) || this.localObjFiles.has(`obj:${stem}`)) {
                hasEffMesh = true;
                break;
              }
            }
          }
          if (hasEffMesh) break;
        }
      }
      if (!hasResObj && effCount === 0 && !hasEffMesh) continue;

      const itList = linked[cid] || [];
      const kinds = new Set(itList.map((i) => i.k));
      let c: CatalogCategory = 'other';
      if (cid.startsWith('07') || Array.from(kinds).some((k) => k <= 15)) c = 'weapon';
      else if (cid.startsWith('12') || cid.startsWith('01') || kinds.has(16)) c = 'gear';
      else if (cid.startsWith('02') || monMap.has(cid)) c = 'monster';
      else if (cid.startsWith('03')) c = 'map';
      else if (cid.startsWith('06')) c = 'effect';

      const monTitle = monMap.get(cid);
      let title = cid;
      if (monTitle) title = monTitle;
      else if (itList.length > 0) {
        const clean = itList.find((x) => !x.n.includes('???'));
        title = (clean || itList[0]).n;
      } else if (oi?.f && oi.f !== `${cid}.obj` && oi.f !== cid) {
        title = oi.f;
      }

      const an: string[] = [];
      const seen = new Set([title]);
      for (const it of itList) {
        if (!seen.has(it.n) && an.length < 8) {
          seen.add(it.n);
          an.push(it.n);
        }
      }

      cat.push({
        id: cid,
        t: title,
        c,
        hm: hasResObj || hasEffMesh ? 1 : 0,
        ro: hasResObj ? 1 : 0,
        ec: effCount,
        bc: bcNames,
        an,
      });
    }

    for (const k of Array.from(this.localObjFiles.keys()).sort()) {
      if (k.startsWith('eff:')) {
        const eid = k.slice(4);
        if (!(eid in this.objectInfo) && !resObjIds.has(eid)) {
          cat.push({
            id: `eff:${eid}`,
            t: `Effect Mesh ${eid}`,
            c: 'effect',
            hm: 1,
            ro: 0,
            ec: eid in this.effectInfo ? 1 : 0,
            bc: [],
            an: [],
          });
        }
      }
    }

    this.catalog = cat;
  }

  private clearRuntimeCaches() {
    for (const u of this.texUrlCache.values()) {
      URL.revokeObjectURL(u);
    }
    this.texUrlCache.clear();
    for (const u of this.iconUrlCache.values()) {
      if (u && u.startsWith('blob:')) URL.revokeObjectURL(u);
    }
    this.iconUrlCache.clear();
    this.inFlightIcons.clear();
    for (const t of this.threeTexCache.values()) {
      t.dispose();
    }
    this.threeTexCache.clear();
    this.archiveCache.clear();
    this.inFlightArchives.clear();
    this.blobCache.clear();
    this.inFlightSlices.clear();
    this.fullPackFallback.clear();
    this.iconsIndex = null;
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to load ${url}: HTTP ${res.status}`);
    return res.json() as Promise<T>;
  }

  private async fetchJsonCached<T>(idbKey: string, url: string): Promise<T> {
    const cacheKey = `v3:${idbKey}`;
    const cached = await idbGet<T>(cacheKey);
    if (cached !== undefined) return cached;
    const data = await this.fetchJson<T>(url);
    void idbSet(cacheKey, data);
    return data;
  }

  private fetchPackSlice(key: string): Promise<Uint8Array | null> {
    if (!this.packsIndex) return Promise.resolve(null);
    return this.fetchIndexedSlice(this.packsIndex, key, `blob:${key}`);
  }

  private fetchIndexedSlice(
    index: PacksIndex,
    key: string,
    cacheKey: string
  ): Promise<Uint8Array | null> {
    const cached = this.blobCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);

    const pending = this.inFlightSlices.get(cacheKey);
    if (pending) return pending;

    const task = (async (): Promise<Uint8Array | null> => {
      const loc = index.entries[key];
      if (!loc) return null;
      const [packIdx, offset, length] = loc;
      const packName = index.packs[packIdx];
      if (!packName) return null;

      const idbSlice = await idbGet<Uint8Array>(cacheKey);
      if (idbSlice && idbSlice.byteLength === length) {
        this.blobCache.set(cacheKey, idbSlice);
        return idbSlice;
      }

      const fullCached = this.fullPackFallback.get(packName);
      if (fullCached) {
        const slice = fullCached.slice(offset, offset + length);
        this.blobCache.set(cacheKey, slice);
        return slice;
      }

      const url = `assets/packs/${packName}`;
      const res = await fetch(url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      });
      if (!res.ok) throw new Error(`Failed to fetch ${key} from ${url}: ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      let slice: Uint8Array;
      if (res.status === 206 && buf.byteLength === length) {
        slice = buf;
      } else if (buf.byteLength > length && res.status === 200) {
        this.fullPackFallback.set(packName, buf);
        slice = buf.slice(offset, offset + length);
      } else {
        slice = buf.slice(0, length);
      }
      this.blobCache.set(cacheKey, slice);
      void idbSet(cacheKey, slice);
      return slice;
    })().finally(() => {
      this.inFlightSlices.delete(cacheKey);
    });

    this.inFlightSlices.set(cacheKey, task);
    return task;
  }

  async loadSoundBytes(wavName: string): Promise<Uint8Array | null> {
    const stem = wavName
      .replace(/\.[^.]+$/, '')
      .trim()
      .toLowerCase();
    if (!stem) return null;
    if (this.mode === 'online') {
      if (!this.soundsIndex) return null;
      return this.fetchIndexedSlice(this.soundsIndex, stem, `snd:${stem}`);
    }
    return this.localSoundMap.get(stem) ?? null;
  }

  private getLocalIconBytes(catalogId: string): Uint8Array | null {
    const cands = [catalogId];
    if (catalogId.startsWith('12') || catalogId.startsWith('01')) {
      cands.push('08' + catalogId.slice(2));
    }
    const linked = this.itemsById[catalogId];
    if (linked) {
      for (const it of linked) {
        cands.push(String(it.id).padStart(8, '0'));
      }
    }
    for (const k of cands) {
      const hit = this.localBigItemMap.get(k);
      if (hit) return hit;
    }
    for (const k of cands) {
      const hit = this.localItemMap.get(k);
      if (hit) return hit;
    }
    return null;
  }

  hasIcon(catalogId: string): boolean {
    if (this.mode === 'online') {
      return Boolean(this.iconsIndex?.entries[catalogId]);
    }
    return this.getLocalIconBytes(catalogId) !== null;
  }

  loadIconUrl(catalogId: string): Promise<string | null> {
    if (this.iconUrlCache.has(catalogId)) {
      return Promise.resolve(this.iconUrlCache.get(catalogId) ?? null);
    }
    const pending = this.inFlightIcons.get(catalogId);
    if (pending) return pending;

    const task = (async (): Promise<string | null> => {
      try {
        if (this.mode === 'online') {
          if (!this.iconsIndex) return null;
          const bytes = await this.fetchIndexedSlice(
            this.iconsIndex,
            catalogId,
            `ico:${catalogId}`
          );
          if (!bytes) {
            this.iconUrlCache.set(catalogId, null);
            return null;
          }
          const url = URL.createObjectURL(
            new Blob([new Uint8Array(bytes)], { type: 'image/webp' })
          );
          this.iconUrlCache.set(catalogId, url);
          return url;
        }

        const raw = this.getLocalIconBytes(catalogId);
        if (!raw) {
          this.iconUrlCache.set(catalogId, null);
          return null;
        }
        let url: string;
        if (isTgaData(raw)) {
          const imgData = decodeTga(raw);
          const canvas = document.createElement('canvas');
          canvas.width = imgData.width;
          canvas.height = imgData.height;
          canvas.getContext('2d')!.putImageData(imgData, 0, 0);
          const blob = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/png')
          );
          url = blob ? URL.createObjectURL(blob) : canvas.toDataURL('image/png');
        } else {
          url = URL.createObjectURL(new Blob([new Uint8Array(raw)]));
        }
        this.iconUrlCache.set(catalogId, url);
        return url;
      } catch {
        return null;
      }
    })().finally(() => {
      this.inFlightIcons.delete(catalogId);
    });

    this.inFlightIcons.set(catalogId, task);
    return task;
  }

  async loadSingleObjFile(file: File): Promise<{ stem: string; archive: LoadedArchiveData }> {
    const stem = file.name.replace(/\.[^.]+$/, '').trim();
    const modelKey = `drop:${stem}`;
    const entries: GameDataEntry[] = parseGameData(await file.arrayBuffer());
    let meshBytes: Uint8Array | null = null;
    const textures: LoadedArchiveData['textures'] = [];
    const nonce = Date.now();

    for (const e of entries) {
      if (isXFilePayload(e.data)) {
        meshBytes = e.data;
      } else {
        const decoded = await this.decodeImageBytesToTexture(
          `drop:${stem}:${nonce}:${e.name}`,
          e.data
        );
        if (decoded) {
          textures.push({
            name: e.name,
            type: e.type,
            width: decoded.width,
            height: decoded.height,
            url: decoded.url,
            threeTex: decoded.tex,
          });
        }
      }
    }

    const archive: LoadedArchiveData = { modelKey, meshBytes, textures };
    return { stem, archive };
  }

  private async decodeImageBytesToTexture(
    cacheKey: string,
    rawBytes: Uint8Array
  ): Promise<{ url: string; tex: THREE.Texture; width: number; height: number } | null> {
    const existingTex = this.threeTexCache.get(cacheKey);
    const existingUrl = this.texUrlCache.get(cacheKey);
    if (existingTex && existingUrl) {
      const img = existingTex.image as { width: number; height: number };
      return { url: existingUrl, tex: existingTex, width: img.width, height: img.height };
    }

    try {
      let url: string;
      let width = 0;
      let height = 0;
      let threeTex: THREE.Texture;

      if (isTgaData(rawBytes)) {
        const imgData = decodeTga(rawBytes);
        width = imgData.width;
        height = imgData.height;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d')!;
        ctx.putImageData(imgData, 0, 0);
        const blob = await new Promise<Blob>((resolve) =>
          canvas.toBlob((b) => resolve(b!), 'image/png')
        );
        url = URL.createObjectURL(blob);
        threeTex = new THREE.CanvasTexture(canvas);
        threeTex.flipY = true;
      } else {
        const blob = new Blob([new Uint8Array(rawBytes)]);
        url = URL.createObjectURL(blob);
        const bmp = await createImageBitmap(blob, { imageOrientation: 'flipY' });
        width = bmp.width;
        height = bmp.height;
        threeTex = new THREE.Texture(bmp);
        // WebGL ignores flipY on ImageBitmap sources; flipY was applied during decode above
        threeTex.flipY = false;
      }

      threeTex.colorSpace = THREE.SRGBColorSpace;
      threeTex.wrapS = THREE.RepeatWrapping;
      threeTex.wrapT = THREE.RepeatWrapping;
      threeTex.needsUpdate = true;

      this.texUrlCache.set(cacheKey, url);
      this.threeTexCache.set(cacheKey, threeTex);
      return { url, tex: threeTex, width, height };
    } catch {
      return null;
    }
  }

  hasArchive(modelKey: string): boolean {
    if (this.mode === 'online') {
      return modelKey in this.modelsMeta;
    }
    return this.localObjFiles.has(modelKey);
  }

  loadArchive(modelKey: string): Promise<LoadedArchiveData | null> {
    const cached = this.archiveCache.get(modelKey);
    if (cached) return Promise.resolve(cached);

    const pending = this.inFlightArchives.get(modelKey);
    if (pending) return pending;

    const task = this._loadArchiveUncached(modelKey).finally(() => {
      this.inFlightArchives.delete(modelKey);
    });
    this.inFlightArchives.set(modelKey, task);
    return task;
  }

  prefetchArchive(modelKey: string): void {
    if (this.archiveCache.has(modelKey) || this.inFlightArchives.has(modelKey)) return;
    if (!this.hasArchive(modelKey)) return;
    void this.loadArchive(modelKey).catch(() => {});
  }

  prefetchSprite(texName: string): void {
    void this.loadSpriteTexture(texName).catch(() => {});
  }

  private async _loadArchiveUncached(modelKey: string): Promise<LoadedArchiveData | null> {
    if (this.mode === 'online') {
      const meta = this.modelsMeta[modelKey];
      if (!meta) return null;

      const textures: LoadedArchiveData['textures'] = [];
      const [meshBytes] = await Promise.all([
        meta.m ? this.fetchPackSlice(meta.m) : Promise.resolve(null),
        ...meta.tx.map(async (tm) => {
          const webpBytes = await this.fetchPackSlice(`tex:${tm.h}`);
          if (!webpBytes) return;
          const decoded = await this.decodeImageBytesToTexture(`tex:${tm.h}`, webpBytes);
          if (!decoded) return;
          textures.push({
            name: tm.n,
            type: tm.t,
            width: decoded.width || tm.w,
            height: decoded.height || tm.ht,
            url: decoded.url,
            threeTex: decoded.tex,
          });
        }),
      ]);

      // Preserve original order
      const orderMap = new Map(meta.tx.map((t, i) => [t.n, i]));
      textures.sort((a, b) => (orderMap.get(a.name) ?? 0) - (orderMap.get(b.name) ?? 0));

      const result: LoadedArchiveData = { modelKey, meshBytes, textures };
      this.archiveCache.set(modelKey, result);
      return result;
    }

    // Local Folder Mode
    const fileGetter = this.localObjFiles.get(modelKey);
    if (!fileGetter) return null;
    const file = await fileGetter();
    const entries: GameDataEntry[] = parseGameData(await file.arrayBuffer());
    let meshBytes: Uint8Array | null = null;
    const textures: LoadedArchiveData['textures'] = [];

    for (const e of entries) {
      if (isXFilePayload(e.data)) {
        meshBytes = e.data;
      } else {
        const decoded = await this.decodeImageBytesToTexture(
          `local:${modelKey}:${e.name}`,
          e.data
        );
        if (decoded) {
          textures.push({
            name: e.name,
            type: e.type,
            width: decoded.width,
            height: decoded.height,
            url: decoded.url,
            threeTex: decoded.tex,
          });
        }
      }
    }

    const result: LoadedArchiveData = { modelKey, meshBytes, textures };
    this.archiveCache.set(modelKey, result);
    return result;
  }

  async loadSpriteTexture(texName: string): Promise<THREE.Texture | null> {
    const stem = texName
      .replace(/\.[^.]+$/, '')
      .trim()
      .toLowerCase();
    if (!stem) return null;

    if (this.mode === 'online') {
      const hash = this.spreffIndex[stem] || this.spreffIndex[texName.toLowerCase()];
      if (!hash) return null;
      const bytes = await this.fetchPackSlice(`tex:${hash}`);
      if (!bytes) return null;
      const decoded = await this.decodeImageBytesToTexture(`tex:${hash}`, bytes);
      return decoded?.tex ?? null;
    }

    const localBytes = this.localSpreffMap.get(stem) || this.localSpreffMap.get(texName.toLowerCase());
    if (!localBytes) return null;
    const decoded = await this.decodeImageBytesToTexture(`spreff:${stem}`, localBytes);
    return decoded?.tex ?? null;
  }

  // ---- Pure TS Local Binary Parsers (mirroring scripts/extract_assets.py) ----

  private parseLocalObjectInfo(buf: ArrayBuffer): Record<string, ObjectInfoEntry> {
    const out: Record<string, ObjectInfoEntry> = {};
    for (const entry of parseGameData(buf)) {
      const p = entry.data;
      if (p.byteLength < 24) continue;
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
      const objFile = decodeAscii(p, 0, 20);
      const bcCount = dv.getUint32(20, true);
      let pos = 24;
      const bcs: BodyConditionInfo[] = [];
      for (let i = 0; i < bcCount; i++) {
        if (pos + 88 > p.byteLength) break;
        const lo = dv.getUint32(pos, true);
        const hi = dv.getUint32(pos + 4, true);
        const maskHex = '0x' + ((BigInt(hi) << 32n) | BigInt(lo)).toString(16);
        const bcName = decodeAscii(p, pos + 8, 24);
        const effCount = dv.getUint32(pos + 44, true);
        const sfRaw = dv.getFloat32(pos + 48, true);
        const efRaw = dv.getFloat32(pos + 52, true);
        const sf = Number.isFinite(sfRaw) && sfRaw >= 0 && sfRaw <= 100000 ? sfRaw : 0;
        const ef = Number.isFinite(efRaw) && efRaw >= 0 && efRaw <= 100000 ? efRaw : 0;
        const fpsRaw = dv.getFloat32(pos + 64, true);
        const sound = decodeAscii(p, pos + 68, 20);
        pos += 88;
        const effs: ObjectEffectLink[] = [];
        for (let j = 0; j < effCount; j++) {
          if (pos + 96 > p.byteLength) break;
          const et = dv.getUint32(pos, true);
          const ename = decodeAscii(p, pos + 4, 20);
          const px = dv.getFloat32(pos + 24, true);
          const py = dv.getFloat32(pos + 28, true);
          const pz = dv.getFloat32(pos + 32, true);
          const tx = dv.getFloat32(pos + 36, true);
          const ty = dv.getFloat32(pos + 40, true);
          const tz = dv.getFloat32(pos + 44, true);
          const ux = dv.getFloat32(pos + 48, true);
          const uy = dv.getFloat32(pos + 52, true);
          const uz = dv.getFloat32(pos + 56, true);
          const waitT = dv.getFloat32(pos + 72, true);
          const bb = dv.getUint32(pos + 80, true);
          effs.push({
            t: et,
            n: ename,
            p: [px, py, pz],
            tg: [tx, ty, tz],
            up: [ux, uy, uz],
            w: waitT,
            bb,
          });
          pos += 96;
        }
        bcs.push({
          n: bcName,
          m: maskHex,
          sf,
          ef,
          fps: fpsRaw > 0 && fpsRaw < 1000 ? fpsRaw : 30,
          s: sound,
          e: effs,
        });
      }
      out[entry.name] = { f: objFile, bc: bcs };
    }
    return out;
  }

  private parseLocalEffectInfo(buf: ArrayBuffer): Record<string, EffectInfoEntry> {
    const out: Record<string, EffectInfoEntry> = {};
    for (const entry of parseGameData(buf)) {
      const p = entry.data;
      if (p.byteLength < 12) continue;
      const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
      const t = dv.getUint32(8, true);
      if (t === 0 && p.byteLength >= 124) {
        const scale = dv.getFloat32(52, true);
        out[entry.name] = {
          t: 0,
          name: decodeAscii(p, 12, 20),
          obj: decodeAscii(p, 32, 20),
          sc: Math.abs(scale) > 1e-4 && Math.abs(scale) < 1e4 ? scale : 1,
          ov: dv.getFloat32(60, true),
          tv: dv.getFloat32(64, true),
          ct: dv.getFloat32(68, true),
          ab: dv.getInt32(72, true),
          c: [dv.getFloat32(76, true), dv.getFloat32(80, true), dv.getFloat32(84, true), dv.getFloat32(88, true)],
          cs: [dv.getFloat32(92, true), dv.getFloat32(96, true), dv.getFloat32(100, true), dv.getFloat32(104, true)],
          zb: dv.getUint32(108, true),
          lp: dv.getUint32(112, true),
          sb: dv.getUint32(116, true),
          db: dv.getUint32(120, true),
        };
      } else if (t === 1 && p.byteLength >= 120) {
        out[entry.name] = {
          t: 1,
          name: decodeAscii(p, 12, 20),
          sz: dv.getFloat32(36, true),
          tk: dv.getFloat32(40, true),
          ct: dv.getFloat32(44, true),
          ab: dv.getInt32(48, true),
          c: [dv.getFloat32(52, true), dv.getFloat32(56, true), dv.getFloat32(60, true), dv.getFloat32(64, true)],
          cs: [dv.getFloat32(68, true), dv.getFloat32(72, true), dv.getFloat32(76, true), dv.getFloat32(80, true)],
          tc: dv.getUint32(88, true),
          tx: decodeAscii(p, 92, 20),
          sb: dv.getUint32(112, true),
          db: dv.getUint32(116, true),
        };
      } else if (t === 2 && p.byteLength >= 640) {
        const cnt = dv.getUint32(44, true);
        const tx: string[] = [];
        for (let k = 0; k < 20; k++) {
          const tn = decodeAscii(p, 232 + k * 20, 20);
          if (tn) tx.push(tn);
        }
        out[entry.name] = {
          t: 2,
          name: decodeAscii(p, 12, 20),
          cnt: cnt > 0 && cnt <= 2000 ? cnt : 10,
          sb: dv.getUint32(48, true),
          db: dv.getUint32(52, true),
          tk: dv.getFloat32(56, true),
          et: dv.getFloat32(68, true),
          el: dv.getFloat32(72, true),
          pl: dv.getFloat32(76, true),
          c: [dv.getFloat32(80, true), dv.getFloat32(84, true), dv.getFloat32(88, true), dv.getFloat32(92, true)],
          cs: [dv.getFloat32(96, true), dv.getFloat32(100, true), dv.getFloat32(104, true), dv.getFloat32(108, true)],
          sz: dv.getFloat32(136, true),
          vl: dv.getFloat32(140, true),
          ar: dv.getFloat32(144, true),
          gr: dv.getFloat32(148, true),
          ct: dv.getFloat32(152, true),
          tx,
        };
      } else if (t === 3 && p.byteLength >= 480) {
        const texNum = dv.getUint32(52, true);
        const nCross = dv.getUint32(460, true);
        const tx: string[] = [];
        for (let k = 0; k < Math.min(Math.max(texNum, 1), 20); k++) {
          const tn = decodeAscii(p, 60 + k * 20, 20);
          if (tn) tx.push(tn);
        }
        out[entry.name] = {
          t: 3,
          name: decodeAscii(p, 20, 20),
          nt: dv.getUint32(40, true),
          ct: dv.getFloat32(44, true),
          hs: dv.getFloat32(48, true),
          tn: texNum > 0 && texNum <= 20 ? texNum : 1,
          ta: dv.getFloat32(56, true),
          nc: nCross > 0 && nCross <= 8 ? nCross : 1,
          ab: dv.getUint32(464, true),
          sb: dv.getUint32(468, true),
          db: dv.getUint32(472, true),
          zb: dv.getUint32(476, true),
          tx,
        };
      }
    }
    return out;
  }

  private parseLocalOmi(buf: ArrayBuffer) {
    const bytes = new Uint8Array(buf);
    const dv = new DataView(buf);
    const itemCount = dv.getUint32(4, true);
    const items: [number, number, string, number][] = [];
    let pos = 8;
    for (let i = 0; i < itemCount && pos + 576 <= bytes.byteLength; i++) {
      const id = dv.getUint32(pos, true);
      const kind = bytes[pos + 4];
      const name = decodeCp1258(bytes, pos + 5, 40);
      const srcIdx = dv.getUint32(pos + 240, true);
      items.push([id, kind, name, srcIdx]);
      pos += 576;
    }
    const monsters: [number, string][] = [];
    if (pos + 8 <= bytes.byteLength) {
      const mCount = dv.getUint32(pos + 4, true);
      pos += 8;
      for (let i = 0; i < mCount && pos + 136 <= bytes.byteLength; i++) {
        const mid = dv.getUint32(pos, true);
        const mname = decodeCp1258(bytes, pos + 4, 40);
        monsters.push([mid, mname]);
        pos += 136;
      }
    }
    return { items, monsters };
  }
}
