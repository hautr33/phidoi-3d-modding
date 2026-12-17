export type CatalogCategory = 'weapon' | 'gear' | 'monster' | 'effect' | 'map' | 'other';

export interface CatalogEntry {
  id: string;
  /** Display title */
  t: string;
  /** Category */
  c: CatalogCategory;
  /** Has 3D mesh (main or effect mesh) */
  hm: number;
  /** Has direct Res-obj file */
  ro: number;
  /** Total attached effect count across all BodyConditions */
  ec: number;
  /** BodyCondition names that have effects */
  bc: string[];
  /** Additional linked item names */
  an: string[];
}

export interface ModelTexMeta {
  /** Archive entry name (up to 12 chars) */
  n: string;
  /** Original CGameData entry type */
  t: number;
  /** SHA-256 12-char hash for WebP lookup */
  h: string;
  /** Width */
  w: number;
  /** Height */
  ht: number;
}

export interface ModelMeta {
  /** Mesh pack key e.g. obj:12000100 or eff:06305200 */
  m: string | null;
  /** Textures inside the .obj archive */
  tx: ModelTexMeta[];
}

export interface ObjectEffectLink {
  /** Effect type: 0=ObjectAni, 1=SpriteAni, 2=ParticleSystem, 3=TraceAni */
  t: number;
  /** Effect filename e.g. 06305200.eff */
  n: string;
  /** Relative offset position [x,y,z] (defaults to [0,0,0]) */
  p?: [number, number, number];
  /** Target direction [x,y,z] (defaults to [0,0,1]) */
  tg?: [number, number, number];
  /** Up vector [x,y,z] (defaults to [0,1,0]) */
  up?: [number, number, number];
  /** Wait time (defaults to 0) */
  w?: number;
  /** Use billboard (defaults to 0) */
  bb?: number;
}

export interface BodyConditionInfo {
  /** BodyCondition name (fire, bullet, hit, Booster1, Landing, ...) */
  n: string;
  /** Bitmask hex */
  m: string;
  /** Start animation frame (float, 160 ticks/frame; defaults to 0) */
  sf?: number;
  /** End animation frame (float, 160 ticks/frame; defaults to 0) */
  ef?: number;
  /** Playback FPS (defaults to 30) */
  fps?: number;
  /** Sound wav filename */
  s?: string;
  e: ObjectEffectLink[];
}

export interface ObjectInfoEntry {
  f?: string;
  bc: BodyConditionInfo[];
}

export interface ObjectAniEffect {
  t: 0;
  name?: string;
  obj: string;
  sc: number;
  ov: number;
  tv: number;
  ct: number;
  ab: number;
  c: [number, number, number, number];
  cs: [number, number, number, number];
  zb: number;
  lp: number;
  sb: number;
  db: number;
}

export interface SpriteAniEffect {
  t: 1;
  name?: string;
  sz: number;
  tk: number;
  ct: number;
  ab: number;
  c: [number, number, number, number];
  cs: [number, number, number, number];
  tc: number;
  tx: string;
  sb: number;
  db: number;
}

export interface ParticleSystemEffect {
  t: 2;
  name?: string;
  cnt: number;
  sb: number;
  db: number;
  tk: number;
  et: number;
  el: number;
  pl: number;
  c: [number, number, number, number];
  cs: [number, number, number, number];
  sz: number;
  vl: number;
  ar: number;
  gr: number;
  ct: number;
  tx: string[];
}

export interface TraceAniEffect {
  t: 3;
  name?: string;
  /** Number of history samples retained in the trail */
  nt: number;
  /** Trail sample creation interval in seconds */
  ct: number;
  /** Half width of the trail ribbon */
  hs: number;
  /** Number of texture frames */
  tn: number;
  /** Texture frame animation interval in seconds */
  ta: number;
  /** Number of crossed ribbon planes */
  nc: number;
  ab: number;
  sb: number;
  db: number;
  zb: number;
  tx: string[];
}

export type CustomEffectInfo = ObjectAniEffect | ParticleSystemEffect | TraceAniEffect;
export type CustomEffectKind = 0 | 2 | 3;

export interface CustomEffectTemplate {
  id: string;
  info: CustomEffectInfo;
}

export interface CustomEffectDraft {
  id: string;
  templateId: string;
  info: CustomEffectInfo;
  position: [number, number, number];
  target: [number, number, number];
  scale: number;
}

export type EffectInfoEntry =
  | ObjectAniEffect
  | SpriteAniEffect
  | ParticleSystemEffect
  | TraceAniEffect;

export interface PacksIndex {
  packs: string[];
  entries: Record<string, [number, number, number]>;
}

export interface LinkedItemMeta {
  id: number;
  k: number;
  n: string;
}

export interface TextureSlotInfo {
  slotKey: string;
  sourceModelKey: string;
  entryName: string;
  entryType: number;
  materialName: string;
  width: number;
  height: number;
  isEffectMesh: boolean;
  isModded: boolean;
  previewUrl: string;
  originalUrl: string;
  uvTriangles: Float32Array | null;
}
