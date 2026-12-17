import * as THREE from 'three';
import pako from 'pako';

export interface XMeshStats {
  frames: number;
  meshes: number;
  vertices: number;
  triangles: number;
  animations: number;
}

export interface ParsedXMaterial {
  name: string;
  faceColor: [number, number, number, number];
  power: number;
  specular: [number, number, number];
  emissive: [number, number, number];
  textureFilename: string | null;
}

export interface ParsedXResult {
  group: THREE.Group;
  clips: THREE.AnimationClip[];
  stats: XMeshStats;
  /** Map of resolved archive texture entry name -> list of Three.js materials using it */
  textureMaterials: Map<string, THREE.MeshStandardMaterial[]>;
  /** Map of resolved archive texture entry name -> UV triangles [u0,v0,u1,v1,u2,v2...] (DirectX top-left V) */
  uvByTexture: Map<string, Float32Array>;
}

interface XNode {
  type: string;
  name: string;
  ints: number[];
  floats: number[];
  strings: string[];
  children: XNode[];
}

// Binary .x token constants
const TOKEN_NAME = 1;
const TOKEN_STRING = 2;
const TOKEN_INTEGER = 3;
const TOKEN_GUID = 5;
const TOKEN_INTEGER_LIST = 6;
const TOKEN_FLOAT_LIST = 7;
const TOKEN_OBRACE = 10;
const TOKEN_CBRACE = 11;
const TOKEN_OPAREN = 12;
const TOKEN_CPAREN = 13;
const TOKEN_OBRACKET = 14;
const TOKEN_CBRACKET = 15;
const TOKEN_OANGLE = 16;
const TOKEN_CANGLE = 17;
const TOKEN_DOT = 18;
const TOKEN_COMMA = 19;
const TOKEN_SEMICOLON = 20;
const TOKEN_TEMPLATE = 31;

type BinToken =
  | { kind: 'name'; value: string }
  | { kind: 'string'; value: string }
  | { kind: 'int'; value: number }
  | { kind: 'ints'; values: number[] }
  | { kind: 'floats'; values: number[] }
  | { kind: 'sym'; code: number };

export function decompressXFile(raw: Uint8Array): { mode: 'bin' | 'txt'; body: Uint8Array } {
  if (raw.byteLength < 16) {
    throw new Error('Invalid .x file: too short');
  }
  const header = String.fromCharCode(...raw.subarray(0, 16));
  if (!header.startsWith('xof ')) {
    throw new Error(`Invalid .x header: ${header}`);
  }
  const fmt = header.slice(8, 12);
  if (fmt === 'txt ') {
    return { mode: 'txt', body: raw.subarray(16) };
  }
  if (fmt === 'bin ') {
    return { mode: 'bin', body: raw.subarray(16) };
  }
  if (fmt === 'bzip' || fmt === 'tzip') {
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    let pos = 20; // Skip 16-byte header + 4-byte uncompressed size
    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    let prevDict = new Uint8Array(0);

    while (pos + 4 <= raw.byteLength) {
      const _uncompLen = view.getUint16(pos, true);
      const compLen = view.getUint16(pos + 2, true);
      pos += 4;
      if (compLen === 0 || pos + compLen > raw.byteLength) break;
      const chunk = raw.subarray(pos, pos + compLen);
      pos += compLen;
      // Strip 2-byte 'CK' MSZIP block signature
      const payload = chunk[0] === 0x43 && chunk[1] === 0x4b ? chunk.subarray(2) : chunk;
      const dec = pako.inflateRaw(
        payload,
        prevDict.byteLength > 0 ? ({ dictionary: prevDict } as pako.InflateFunctionOptions) : undefined
      );
      chunks.push(dec);
      totalLen += dec.byteLength;
      // Maintain rolling 32KB MSZIP dictionary
      if (dec.byteLength >= 32768) {
        prevDict = dec.subarray(dec.byteLength - 32768);
      } else {
        const combined = new Uint8Array(Math.min(32768, prevDict.byteLength + dec.byteLength));
        const keep = combined.byteLength - dec.byteLength;
        if (keep > 0) {
          combined.set(prevDict.subarray(prevDict.byteLength - keep), 0);
        }
        combined.set(dec, keep);
        prevDict = combined;
      }
    }

    const out = new Uint8Array(totalLen);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return { mode: fmt === 'bzip' ? 'bin' : 'txt', body: out };
  }

  throw new Error(`Unsupported .x format: ${header}`);
}

function tokenizeBinary(body: Uint8Array): BinToken[] {
  const tokens: BinToken[] = [];
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  let pos = 0;

  while (pos + 2 <= body.byteLength) {
    const tok = view.getUint16(pos, true);
    pos += 2;
    switch (tok) {
      case TOKEN_NAME: {
        if (pos + 4 > body.byteLength) break;
        const len = view.getUint32(pos, true);
        pos += 4;
        let s = '';
        for (let i = 0; i < len && pos + i < body.byteLength; i++) {
          s += String.fromCharCode(body[pos + i]);
        }
        pos += len;
        tokens.push({ kind: 'name', value: s });
        break;
      }
      case TOKEN_STRING: {
        if (pos + 4 > body.byteLength) break;
        const len = view.getUint32(pos, true);
        pos += 4;
        let s = '';
        for (let i = 0; i < len && pos + i < body.byteLength; i++) {
          s += String.fromCharCode(body[pos + i]);
        }
        pos += len;
        tokens.push({ kind: 'string', value: s });
        // Note: in binary .x, TOKEN_STRING is immediately followed by TOKEN_SEMICOLON or TOKEN_COMMA (2 bytes)
        // which the loop reads naturally on next iteration!
        break;
      }
      case TOKEN_INTEGER: {
        if (pos + 4 > body.byteLength) break;
        tokens.push({ kind: 'int', value: view.getInt32(pos, true) });
        pos += 4;
        break;
      }
      case TOKEN_GUID: {
        pos += 16;
        break;
      }
      case TOKEN_INTEGER_LIST: {
        if (pos + 4 > body.byteLength) break;
        const cnt = view.getUint32(pos, true);
        pos += 4;
        const arr: number[] = [];
        for (let i = 0; i < cnt && pos + 4 <= body.byteLength; i++) {
          arr.push(view.getInt32(pos, true));
          pos += 4;
        }
        tokens.push({ kind: 'ints', values: arr });
        break;
      }
      case TOKEN_FLOAT_LIST: {
        if (pos + 4 > body.byteLength) break;
        const cnt = view.getUint32(pos, true);
        pos += 4;
        const arr: number[] = [];
        for (let i = 0; i < cnt && pos + 4 <= body.byteLength; i++) {
          arr.push(view.getFloat32(pos, true));
          pos += 4;
        }
        tokens.push({ kind: 'floats', values: arr });
        break;
      }
      case TOKEN_OBRACE:
      case TOKEN_CBRACE:
      case TOKEN_OPAREN:
      case TOKEN_CPAREN:
      case TOKEN_OBRACKET:
      case TOKEN_CBRACKET:
      case TOKEN_OANGLE:
      case TOKEN_CANGLE:
      case TOKEN_DOT:
      case TOKEN_COMMA:
      case TOKEN_SEMICOLON:
      case TOKEN_TEMPLATE:
        tokens.push({ kind: 'sym', code: tok });
        break;
      default:
        // Primitive type token in template definitions (WORD, DWORD, FLOAT, etc.)
        if (tok >= 40 && tok <= 55) {
          tokens.push({ kind: 'sym', code: tok });
        }
        break;
    }
  }
  return tokens;
}

function parseBinaryNodes(tokens: BinToken[]): XNode[] {
  let idx = 0;

  function skipTemplate() {
    // template Name { ... }
    while (idx < tokens.length) {
      const t = tokens[idx++];
      if (t.kind === 'sym' && t.code === TOKEN_CBRACE) break;
    }
  }

  function parseObject(type: string, name: string): XNode {
    const node: XNode = { type, name, ints: [], floats: [], strings: [], children: [] };
    while (idx < tokens.length) {
      const t = tokens[idx];
      if (t.kind === 'sym' && t.code === TOKEN_CBRACE) {
        idx++;
        break;
      }
      if (t.kind === 'name') {
        const next = tokens[idx + 1];
        if (next && next.kind === 'sym' && next.code === TOKEN_OBRACE) {
          idx += 2;
          node.children.push(parseObject(t.value, ''));
          continue;
        }
        if (
          next &&
          next.kind === 'name' &&
          tokens[idx + 2]?.kind === 'sym' &&
          (tokens[idx + 2] as { kind: 'sym'; code: number }).code === TOKEN_OBRACE
        ) {
          idx += 3;
          node.children.push(parseObject(t.value, next.value));
          continue;
        }
        // Reference inside Frame/Animation e.g. { FrameName }
        if (next && next.kind === 'sym' && next.code === TOKEN_CBRACE) {
          node.strings.push(t.value);
          idx += 2;
          continue;
        }
        idx++;
        continue;
      }
      if (t.kind === 'int') {
        node.ints.push(t.value);
      } else if (t.kind === 'ints') {
        for (let i = 0; i < t.values.length; i++) node.ints.push(t.values[i]);
      } else if (t.kind === 'floats') {
        for (let i = 0; i < t.values.length; i++) node.floats.push(t.values[i]);
      } else if (t.kind === 'string') {
        node.strings.push(t.value);
      }
      idx++;
    }
    return node;
  }

  const roots: XNode[] = [];
  while (idx < tokens.length) {
    const t = tokens[idx];
    if (t.kind === 'sym' && t.code === TOKEN_TEMPLATE) {
      idx++;
      skipTemplate();
      continue;
    }
    if (t.kind === 'name') {
      const next = tokens[idx + 1];
      if (next && next.kind === 'sym' && next.code === TOKEN_OBRACE) {
        idx += 2;
        roots.push(parseObject(t.value, ''));
        continue;
      }
      if (
        next &&
        next.kind === 'name' &&
        tokens[idx + 2]?.kind === 'sym' &&
        (tokens[idx + 2] as { kind: 'sym'; code: number }).code === TOKEN_OBRACE
      ) {
        idx += 3;
        roots.push(parseObject(t.value, next.value));
        continue;
      }
    }
    idx++;
  }
  return roots;
}

function parseTextNodes(body: Uint8Array): XNode[] {
  // Decode as latin1 to keep ASCII syntax intact without breaking on EUC-KR paths inside strings
  let text = '';
  const chunk = 8192;
  for (let i = 0; i < body.length; i += chunk) {
    text += String.fromCharCode(...body.subarray(i, Math.min(i + chunk, body.length)));
  }

  let pos = 0;
  const len = text.length;

  function skipWsAndComments() {
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c <= 32) {
        pos++;
        continue;
      }
      if (c === 35 /* # */) {
        while (pos < len && text.charCodeAt(pos) !== 10) pos++;
        continue;
      }
      if (c === 47 /* / */ && text.charCodeAt(pos + 1) === 47) {
        while (pos < len && text.charCodeAt(pos) !== 10) pos++;
        continue;
      }
      break;
    }
  }

  function readString(): string {
    pos++; // skip opening "
    const start = pos;
    while (pos < len && text.charCodeAt(pos) !== 34) {
      pos++;
    }
    const val = text.slice(start, pos);
    if (pos < len) pos++; // skip closing "
    return val;
  }

  function readToken(): string {
    skipWsAndComments();
    if (pos >= len) return '';
    const c = text[pos];
    if (c === '{' || c === '}' || c === ';' || c === ',') {
      pos++;
      return c;
    }
    if (c === '"') {
      return '"' + readString();
    }
    if (c === '<') {
      const end = text.indexOf('>', pos);
      if (end !== -1) {
        pos = end + 1;
        return '<GUID>';
      }
    }
    const start = pos;
    while (pos < len) {
      const ch = text.charCodeAt(pos);
      if (ch <= 32 || ch === 123 || ch === 125 || ch === 59 || ch === 44 || ch === 34) {
        break;
      }
      pos++;
    }
    return text.slice(start, pos);
  }

  // Peek helper via save/restore
  function parseBlock(type: string, name: string): XNode {
    const node: XNode = { type, name, ints: [], floats: [], strings: [], children: [] };
    while (pos < len) {
      const tok = readToken();
      if (!tok || tok === '}') break;
      if (tok === ';' || tok === ',') continue;
      if (tok.startsWith('"')) {
        node.strings.push(tok.slice(1));
        continue;
      }
      if (tok === '{') {
        // Anonymous reference block e.g. { FrameRef }
        let depth = 1;
        while (pos < len && depth > 0) {
          const inner = readToken();
          if (inner === '{') depth++;
          else if (inner === '}') depth--;
          else if (depth === 1 && inner && !inner.startsWith('"') && inner !== ';' && inner !== ',') {
            node.strings.push(inner);
          }
        }
        continue;
      }
      const num = Number(tok);
      if (!Number.isNaN(num) && /^-?\d/.test(tok)) {
        if (tok.includes('.') || tok.includes('e') || tok.includes('E')) {
          node.floats.push(num);
        } else if (type === 'FrameTransformMatrix') {
          node.floats.push(num);
        } else {
          node.ints.push(num | 0);
        }
        continue;
      }
      // Identifier: check if child object (Name { ... } or Type Name { ... })
      const saved = pos;
      const next = readToken();
      if (next === '{') {
        node.children.push(parseBlock(tok, ''));
      } else if (next && next !== '}' && next !== ';' && next !== ',') {
        const after = readToken();
        if (after === '{') {
          node.children.push(parseBlock(tok, next));
        } else {
          pos = saved;
        }
      } else {
        pos = saved;
      }
    }
    return node;
  }

  const roots: XNode[] = [];
  while (pos < len) {
    const tok = readToken();
    if (!tok) break;
    if (tok === 'template') {
      // skip until '}'
      while (pos < len) {
        const t2 = readToken();
        if (t2 === '}') break;
      }
      continue;
    }
    if (tok === ';' || tok === ',' || tok === '}') continue;
    const next = readToken();
    if (next === '{') {
      roots.push(parseBlock(tok, ''));
    } else if (next && next !== '{' && next !== '}') {
      const after = readToken();
      if (after === '{') {
        roots.push(parseBlock(tok, next));
      }
    }
  }
  return roots;
}

/**
 * Convert DirectX row-major 4x4 matrix (LH) into Three.js Matrix4 (RH via Z flip S=diag(1,1,-1,1)).
 */
function xMatrixToThree(f: number[], start = 0): THREE.Matrix4 {
  if (f.length - start < 16) return new THREE.Matrix4();
  // Row-major in .x:
  // r0: 0 1 2 3 | r1: 4 5 6 7 | r2: 8 9 10 11 | r3: 12 13 14 15 (translation)
  // Transpose into Three column-major, then conjugate by diag(1, 1, -1, 1):
  // Negate row 2 (m2, m6, m14) and col 2 (m8, m9, m11); m10 negated twice stays +m10.
  const m = new THREE.Matrix4();
  m.set(
    f[start + 0], f[start + 4], -f[start + 8],  f[start + 12],
    f[start + 1], f[start + 5], -f[start + 9],  f[start + 13],
   -f[start + 2],-f[start + 6],  f[start + 10],-f[start + 14],
    f[start + 3], f[start + 7], -f[start + 11], f[start + 15]
  );
  return m;
}

function hasOpposingDuplicateFaces(positions: Float32Array): boolean {
  if (positions.length < 18 || positions.length % 9 !== 0) return false;

  const vertex = (offset: number) =>
    new THREE.Vector3(positions[offset], positions[offset + 1], positions[offset + 2]);
  const points: THREE.Vector3[] = [];
  let planeNormal: THREE.Vector3 | null = null;
  let positiveArea = 0;
  let negativeArea = 0;

  for (let offset = 0; offset < positions.length; offset += 9) {
    const a = vertex(offset);
    const b = vertex(offset + 3);
    const c = vertex(offset + 6);
    points.push(a, b, c);
    const normal = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (normal.lengthSq() < 1e-10) return false;
    if (!planeNormal) planeNormal = normal.clone().normalize();
    const signedArea = normal.dot(planeNormal) * 0.5;
    if (signedArea > 0) positiveArea += signedArea;
    else negativeArea -= signedArea;
  }

  if (!planeNormal) return false;
  const origin = points[0];
  let maxExtent = 1;
  for (const point of points) maxExtent = Math.max(maxExtent, point.distanceTo(origin));
  const planeTolerance = 1e-4 * maxExtent;
  if (points.some((point) => Math.abs(point.clone().sub(origin).dot(planeNormal!)) > planeTolerance)) {
    return false;
  }

  const axis = Math.abs(planeNormal.x) < 0.8
    ? new THREE.Vector3(1, 0, 0)
    : new THREE.Vector3(0, 1, 0);
  const basisU = new THREE.Vector3().crossVectors(planeNormal, axis).normalize();
  const basisV = new THREE.Vector3().crossVectors(planeNormal, basisU).normalize();
  const projected = Array.from(
    new Map(
      points.map((point) => {
        const relative = point.clone().sub(origin);
        const x = relative.dot(basisU);
        const y = relative.dot(basisV);
        return [`${x.toFixed(5)},${y.toFixed(5)}`, { x, y }] as const;
      })
    ).values()
  ).sort((a, b) => a.x - b.x || a.y - b.y);
  if (projected.length < 3) return false;

  const cross2d = (o: typeof projected[number], a: typeof projected[number], b: typeof projected[number]) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: typeof projected = [];
  for (const point of projected) {
    while (lower.length >= 2 && cross2d(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: typeof projected = [];
  for (let i = projected.length - 1; i >= 0; i--) {
    const point = projected[i];
    while (upper.length >= 2 && cross2d(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) {
      upper.pop();
    }
    upper.push(point);
  }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let hullArea = 0;
  for (let i = 0; i < hull.length; i++) {
    const current = hull[i];
    const next = hull[(i + 1) % hull.length];
    hullArea += current.x * next.y - next.x * current.y;
  }
  hullArea = Math.abs(hullArea) * 0.5;
  const tolerance = Math.max(hullArea * 0.02, 1e-5);

  return (
    hullArea > 1e-5 &&
    Math.abs(positiveArea - hullArea) <= tolerance &&
    Math.abs(negativeArea - hullArea) <= tolerance
  );
}

// Keep the first winding of coplanar duplicate faces so animation can't reveal a mirrored back-face UV.
function removeOpposingDuplicateFaces(geometry: THREE.BufferGeometry): void {
  const position = geometry.getAttribute('position');
  if (!position || position.count < 6 || position.count % 3 !== 0) return;

  const getFaceNormal = (vertexStart: number) => {
    const a = new THREE.Vector3().fromBufferAttribute(position, vertexStart);
    const b = new THREE.Vector3().fromBufferAttribute(position, vertexStart + 1);
    const c = new THREE.Vector3().fromBufferAttribute(position, vertexStart + 2);
    return new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
  };

  let referenceNormal: THREE.Vector3 | null = null;
  for (let vertex = 0; vertex < position.count; vertex += 3) {
    const normal = getFaceNormal(vertex);
    if (normal.lengthSq() > 1e-10) {
      referenceNormal = normal;
      break;
    }
  }
  if (!referenceNormal) return;

  const sourceGroups = geometry.groups.length > 0
    ? geometry.groups
    : [{ start: 0, count: position.count, materialIndex: 0 }];
  const keptVertices: number[] = [];
  const keptGroups: { start: number; count: number; materialIndex: number }[] = [];

  for (const group of sourceGroups) {
    const groupStart = keptVertices.length;
    const end = Math.min(group.start + group.count, position.count);
    for (let vertex = group.start; vertex + 2 < end; vertex += 3) {
      if (getFaceNormal(vertex).dot(referenceNormal) <= 0) continue;
      keptVertices.push(vertex, vertex + 1, vertex + 2);
    }
    const count = keptVertices.length - groupStart;
    if (count > 0) {
      keptGroups.push({ start: groupStart, count, materialIndex: group.materialIndex ?? 0 });
    }
  }
  if (keptVertices.length === position.count) return;

  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    const source = attribute.array as ArrayLike<number>;
    const values: number[] = [];
    for (const vertex of keptVertices) {
      const start = vertex * attribute.itemSize;
      for (let component = 0; component < attribute.itemSize; component++) {
        values.push(source[start + component]);
      }
    }
    const array = attribute.array instanceof Uint16Array
      ? new Uint16Array(values)
      : new Float32Array(values);
    geometry.setAttribute(
      name,
      new THREE.BufferAttribute(array, attribute.itemSize, attribute.normalized)
    );
  }

  geometry.clearGroups();
  for (const group of keptGroups) {
    geometry.addGroup(group.start, group.count, group.materialIndex);
  }
}

function normalizeTexStem(pathStr: string): string {
  const parts = pathStr.split(/[\\/]/);
  const base = parts[parts.length - 1] || '';
  return base.replace(/\.[^.]+$/, '').trim().toLowerCase();
}

function parseMaterialNode(node: XNode): ParsedXMaterial {
  const f = node.floats;
  const faceColor: [number, number, number, number] = [
    f[0] ?? 1,
    f[1] ?? 1,
    f[2] ?? 1,
    f[3] ?? 1,
  ];
  const power = f[4] ?? 16;
  const specular: [number, number, number] = [f[5] ?? 0, f[6] ?? 0, f[7] ?? 0];
  const emissive: [number, number, number] = [f[8] ?? 0, f[9] ?? 0, f[10] ?? 0];
  const texNode = node.children.find((c) => c.type === 'TextureFilename');
  const textureFilename = texNode?.strings[0] ?? null;
  return {
    name: node.name || 'material',
    faceColor,
    power,
    specular,
    emissive,
    textureFilename,
  };
}

const parsedAstCache = new WeakMap<Uint8Array, XNode[]>();

export function buildThreeFromX(
  rawXBytes: Uint8Array,
  archiveTexNames: string[],
  resolveTexture: (entryName: string) => THREE.Texture | null
): ParsedXResult {
  let roots = parsedAstCache.get(rawXBytes);
  if (!roots) {
    const { mode, body } = decompressXFile(rawXBytes);
    roots = mode === 'bin' ? parseBinaryNodes(tokenizeBinary(body)) : parseTextNodes(body);
    parsedAstCache.set(rawXBytes, roots);
  }

  const rootGroup = new THREE.Group();
  const stats: XMeshStats = {
    frames: 0,
    meshes: 0,
    vertices: 0,
    triangles: 0,
    animations: 0,
  };
  const textureMaterials = new Map<string, THREE.MeshStandardMaterial[]>();
  const uvByTexture = new Map<string, number[]>();
  const frameByName = new Map<string, THREE.Object3D>();
  const animSets: XNode[] = [];
  const pendingSkins: {
    mesh: THREE.SkinnedMesh;
    boneNames: string[];
    offsets: number[][];
    parent: THREE.Object3D;
  }[] = [];

  // Fallback texture slots (skip *98 / *99 reflection maps when picking primary skin)
  const primaryTexNames = archiveTexNames.filter(
    (n) => !n.endsWith('98') && !n.endsWith('99')
  );
  const fallbackPool = primaryTexNames.length > 0 ? primaryTexNames : archiveTexNames;
  const unknownStemMap = new Map<string, string>();
  const texNameLowerMap = new Map<string, string>();
  for (const n of archiveTexNames) {
    texNameLowerMap.set(n.toLowerCase(), n);
  }

  function resolveArchiveTexName(texFilename: string | null, matIdx: number): string | null {
    if (archiveTexNames.length === 0) return null;
    if (texFilename) {
      const stem = normalizeTexStem(texFilename);
      if (texNameLowerMap.has(stem)) {
        return texNameLowerMap.get(stem)!;
      }
      if (unknownStemMap.has(stem)) {
        return unknownStemMap.get(stem)!;
      }
      const chosen = fallbackPool[unknownStemMap.size % fallbackPool.length];
      unknownStemMap.set(stem, chosen);
      return chosen;
    }
    return fallbackPool[matIdx % fallbackPool.length];
  }

  function buildMeshObject(node: XNode, parent: THREE.Object3D): THREE.Mesh | null {
    const ints = node.ints;
    const floats = node.floats;
    if (ints.length < 2 || floats.length < 3) return null;

    const nVertices = ints[0];
    if (nVertices <= 0 || floats.length < nVertices * 3) return null;

    // Parse face list starting at ints[1] = nFaces
    const nFaces = ints[1];
    let cursor = 2;
    const triList: [number, number, number, number][] = []; // [i0, i1, i2, origFaceIdx]

    for (let f = 0; f < nFaces && cursor < ints.length; f++) {
      const nVertsInFace = ints[cursor++];
      if (nVertsInFace < 3 || cursor + nVertsInFace > ints.length) {
        cursor += Math.max(0, nVertsInFace);
        continue;
      }
      const v0 = ints[cursor];
      for (let k = 1; k < nVertsInFace - 1; k++) {
        const v1 = ints[cursor + k];
        const v2 = ints[cursor + k + 1];
        // Reverse winding for DirectX LH -> Three.js RH (Z flipped)
        triList.push([v0, v2, v1, f]);
      }
      cursor += nVertsInFace;
    }
    if (triList.length === 0) return null;

    // Child MeshNormals
    const normNode = node.children.find((c) => c.type === 'MeshNormals');
    let srcNormals: number[] | null = null;
    let normFaceMap: [number, number, number][] | null = null;
    if (normNode && normNode.ints.length > 0 && normNode.floats.length >= 3) {
      const nNorms = normNode.ints[0];
      srcNormals = normNode.floats;
      if (normNode.ints.length > 1) {
        const nNFaces = normNode.ints[1];
        let nc = 2;
        normFaceMap = [];
        for (let f = 0; f < nNFaces && nc < normNode.ints.length; f++) {
          const cnt = normNode.ints[nc++];
          if (cnt >= 3 && nc + cnt <= normNode.ints.length) {
            const a = normNode.ints[nc];
            for (let k = 1; k < cnt - 1; k++) {
              const b = normNode.ints[nc + k];
              const c = normNode.ints[nc + k + 1];
              normFaceMap.push([a, c, b]);
            }
          }
          nc += Math.max(0, cnt);
        }
      }
      if (nNorms === 0) srcNormals = null;
    }

    // Child MeshTextureCoords
    const uvNode = node.children.find((c) => c.type === 'MeshTextureCoords');
    const srcUvs = uvNode && uvNode.floats.length >= nVertices * 2 ? uvNode.floats : null;

    // Child MeshMaterialList
    const matListNode = node.children.find((c) => c.type === 'MeshMaterialList');
    const matNodes = matListNode
      ? matListNode.children.filter((c) => c.type === 'Material')
      : [];
    const parsedMats: ParsedXMaterial[] =
      matNodes.length > 0
        ? matNodes.map(parseMaterialNode)
        : [
            {
              name: 'default',
              faceColor: [1, 1, 1, 1],
              power: 16,
              specular: [0, 0, 0],
              emissive: [0, 0, 0],
              textureFilename: null,
            },
          ];

    const faceMatIndices: number[] = [];
    if (matListNode && matListNode.ints.length >= 2) {
      // ints[0] = nMaterials, ints[1] = nFaceIndexes, ints[2..] = indices
      const nFaceIdx = matListNode.ints[1];
      for (let f = 0; f < nFaces; f++) {
        const mIdx =
          f < nFaceIdx && 2 + f < matListNode.ints.length
            ? matListNode.ints[2 + f]
            : matListNode.ints[2] ?? 0;
        faceMatIndices.push(Math.max(0, Math.min(parsedMats.length - 1, mIdx)));
      }
    } else {
      for (let f = 0; f < nFaces; f++) faceMatIndices.push(0);
    }

    // Group triangles by material index so we produce clean non-indexed geometry groups
    const trisByMat = new Map<number, number[]>();
    for (let t = 0; t < triList.length; t++) {
      const mIdx = faceMatIndices[triList[t][3]] ?? 0;
      let list = trisByMat.get(mIdx);
      if (!list) {
        list = [];
        trisByMat.set(mIdx, list);
      }
      list.push(t);
    }

    const totalTris = triList.length;
    const positions = new Float32Array(totalTris * 9);
    const normals = new Float32Array(totalTris * 9);
    const uvs = new Float32Array(totalTris * 6);
    const geometry = new THREE.BufferGeometry();

    // Child SkinWeights (skinned skeletal mesh)
    const skinNodes = node.children.filter((c) => c.type === 'SkinWeights');
    const isSkinned = skinNodes.length > 0;
    const vertexInfluences: { b: number; w: number }[][] | null = isSkinned
      ? Array.from({ length: nVertices }, () => [])
      : null;
    if (isSkinned && vertexInfluences) {
      for (let b = 0; b < skinNodes.length; b++) {
        const sn = skinNodes[b];
        const nW = sn.ints[0] ?? 0;
        for (let j = 0; j < nW; j++) {
          const vi = sn.ints[1 + j];
          const w = sn.floats[j] ?? 0;
          if (vi >= 0 && vi < nVertices && w > 0) {
            vertexInfluences[vi].push({ b, w });
          }
        }
      }
      for (let v = 0; v < nVertices; v++) {
        const inf = vertexInfluences[v];
        if (inf.length === 0) {
          vertexInfluences[v] = [{ b: skinNodes.length, w: 1 }];
        } else {
          inf.sort((a, b) => b.w - a.w);
          const top = inf.slice(0, 4);
          let sum = 0;
          for (const item of top) sum += item.w;
          if (sum > 0) {
            for (const item of top) item.w /= sum;
          } else {
            top[0] = { b: skinNodes.length, w: 1 };
          }
          vertexInfluences[v] = top;
        }
      }
    }
    const skinIndices = isSkinned ? new Uint16Array(totalTris * 12) : null;
    const skinWeights = isSkinned ? new Float32Array(totalTris * 12) : null;

    const materials: THREE.MeshStandardMaterial[] = [];
    let outVert = 0;
    let hasAllNormals = Boolean(srcNormals && normFaceMap && normFaceMap.length === totalTris);

    for (const [mIdx, tIndices] of Array.from(trisByMat.entries()).sort((a, b) => a[0] - b[0])) {
      const pm = parsedMats[mIdx];
      const texKey = resolveArchiveTexName(pm.textureFilename, mIdx);
      const tex = texKey ? resolveTexture(texKey) : null;
      const emissiveMax = Math.max(...pm.emissive);
      const emissiveMin = Math.min(...pm.emissive);
      const hasNeutralHighEmission =
        emissiveMax >= 0.25 && emissiveMax - emissiveMin < 0.02;

      const mat = new THREE.MeshStandardMaterial({
        name: pm.name,
        color: tex
          ? new THREE.Color(1, 1, 1)
          : new THREE.Color(pm.faceColor[0], pm.faceColor[1], pm.faceColor[2]),
        map: tex,
        roughness: 0.45,
        metalness: 0.25,
        side: THREE.DoubleSide,
        transparent: pm.faceColor[3] < 0.99,
        opacity: pm.faceColor[3],
        emissive: new THREE.Color(pm.emissive[0], pm.emissive[1], pm.emissive[2]),
        // Some game materials store a neutral ambient tint as EmissiveColor.
        // Adding it over a diffuse map washes the texture toward white.
        emissiveIntensity: tex && hasNeutralHighEmission ? 0.05 : 0.5,
      });

      if (texKey) {
        mat.userData.textureSlotName = texKey;
        const arr = textureMaterials.get(texKey) || [];
        arr.push(mat);
        textureMaterials.set(texKey, arr);
      }

      const matSlotIdx = materials.length;
      materials.push(mat);

      const uvList = texKey ? uvByTexture.get(texKey) || [] : null;
      const groupStart = outVert;

      for (const tIdx of tIndices) {
        const [i0, i1, i2] = triList[tIdx];
        const triVerts = [i0, i1, i2];
        const nTri = normFaceMap && tIdx < normFaceMap.length ? normFaceMap[tIdx] : null;

        for (let k = 0; k < 3; k++) {
          const vi = triVerts[k];
          const pOff = outVert * 3;
          if (vi * 3 + 2 < floats.length) {
            positions[pOff] = floats[vi * 3];
            positions[pOff + 1] = floats[vi * 3 + 1];
            positions[pOff + 2] = -floats[vi * 3 + 2]; // Z flip LH->RH
          }
          if (hasAllNormals && srcNormals && nTri) {
            const ni = nTri[k];
            if (ni * 3 + 2 < srcNormals.length) {
              normals[pOff] = srcNormals[ni * 3];
              normals[pOff + 1] = srcNormals[ni * 3 + 1];
              normals[pOff + 2] = -srcNormals[ni * 3 + 2];
            } else {
              hasAllNormals = false;
            }
          }
          const uOff = outVert * 2;
          if (srcUvs && vi * 2 + 1 < srcUvs.length) {
            const u = srcUvs[vi * 2];
            const xv = srcUvs[vi * 2 + 1];
            uvs[uOff] = u;
            uvs[uOff + 1] = 1 - xv; // Flip V for flipY=true textures
            if (uvList) {
              uvList.push(u, xv); // DirectX top-down V for UV wireframe PNG
            }
          }
          if (vertexInfluences && skinIndices && skinWeights && vi >= 0 && vi < nVertices) {
            const inf = vertexInfluences[vi];
            const sOff = outVert * 4;
            for (let s = 0; s < inf.length && s < 4; s++) {
              skinIndices[sOff + s] = inf[s].b;
              skinWeights[sOff + s] = inf[s].w;
            }
          }
          outVert++;
        }
      }

      if (texKey && uvList) {
        uvByTexture.set(texKey, uvList);
      }

      geometry.addGroup(groupStart, outVert - groupStart, matSlotIdx);
    }

    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    if (hasAllNormals) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    if (skinIndices && skinWeights) {
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));
    }
    if (hasOpposingDuplicateFaces(positions)) {
      geometry.userData.hasOpposingDuplicateFaces = true;
      removeOpposingDuplicateFaces(geometry);
      for (const material of materials) material.side = THREE.FrontSide;
    }

    stats.meshes += 1;
    stats.vertices += nVertices;
    stats.triangles += totalTris;

    const matArg = materials.length === 1 ? materials[0] : materials;
    if (isSkinned) {
      const skinned = new THREE.SkinnedMesh(geometry, matArg);
      skinned.name = node.name || `Mesh_${stats.meshes}`;
      skinned.frustumCulled = false;
      pendingSkins.push({
        mesh: skinned,
        boneNames: skinNodes.map((s) => s.strings[0] ?? ''),
        offsets: skinNodes.map((s) => {
          const nW = s.ints[0] ?? 0;
          return s.floats.slice(nW, nW + 16);
        }),
        parent,
      });
      return skinned;
    }

    const mesh = new THREE.Mesh(geometry, matArg);
    mesh.name = node.name || `Mesh_${stats.meshes}`;
    return mesh;
  }

  let frameCounter = 0;
  function buildFrameNode(node: XNode, parent: THREE.Object3D) {
    if (node.type === 'AnimationSet') {
      animSets.push(node);
      return;
    }
    if (node.type === 'Mesh') {
      const m = buildMeshObject(node, parent);
      if (m) parent.add(m);
      return;
    }
    if (node.type === 'Frame') {
      stats.frames += 1;
      frameCounter += 1;
      const g = new THREE.Bone();
      const fname = node.name || `Frame_${frameCounter}`;
      g.name = fname;
      frameByName.set(fname, g);

      const ftm = node.children.find((c) => c.type === 'FrameTransformMatrix');
      if (ftm && ftm.floats.length >= 16) {
        const mat = xMatrixToThree(ftm.floats, 0);
        mat.decompose(g.position, g.quaternion, g.scale);
      }
      parent.add(g);
      for (const ch of node.children) {
        if (ch.type !== 'FrameTransformMatrix') {
          buildFrameNode(ch, g);
        }
      }
    }
  }

  for (const r of roots) {
    buildFrameNode(r, rootGroup);
  }

  // Bind SkinnedMeshes to resolved Bones & inverse bind matrices
  for (const ps of pendingSkins) {
    let fallbackBone: THREE.Bone;
    if (ps.parent instanceof THREE.Bone) {
      fallbackBone = ps.parent;
    } else {
      fallbackBone = new THREE.Bone();
      fallbackBone.name = `${ps.mesh.name}_RootBone`;
      ps.parent.add(fallbackBone);
    }

    const bones: THREE.Bone[] = [];
    const boneInverses: THREE.Matrix4[] = [];
    for (let i = 0; i < ps.boneNames.length; i++) {
      const found = frameByName.get(ps.boneNames[i]);
      if (found instanceof THREE.Bone) {
        bones.push(found);
        boneInverses.push(xMatrixToThree(ps.offsets[i], 0));
      } else {
        bones.push(fallbackBone);
        boneInverses.push(new THREE.Matrix4());
      }
    }
    // Fallback slot for unweighted vertices (index === boneNames.length)
    bones.push(fallbackBone);
    boneInverses.push(new THREE.Matrix4());

    const skel = new THREE.Skeleton(bones, boneInverses);
    ps.mesh.bind(skel, new THREE.Matrix4());
  }

  // Parse AnimationSets -> THREE.AnimationClip
  const clips: THREE.AnimationClip[] = [];
  for (let sIdx = 0; sIdx < animSets.length; sIdx++) {
    const aset = animSets[sIdx];
    const tracks: THREE.KeyframeTrack[] = [];

    for (const animNode of aset.children) {
      if (animNode.type !== 'Animation') continue;
      let targetName = animNode.strings[0] || '';
      if (!targetName) {
        const m = animNode.name.match(/^Anim_(.+)$/i);
        if (m && frameByName.has(m[1])) targetName = m[1];
      }
      const targetObj = targetName ? frameByName.get(targetName) : undefined;
      if (!targetObj) continue;

      for (const keyNode of animNode.children) {
        if (keyNode.type !== 'AnimationKey') continue;
        // ints[0] = keyType (0=rot quat, 1=scale, 2=pos, 4=4x4 matrix)
        // ints[1] = nKeys, ints[2+2k] = time_k, ints[3+2k] = nValues
        const keyType = keyNode.ints[0];
        const nKeys = keyNode.ints[1] ?? 0;
        if (nKeys <= 0) continue;
        const nVals = keyNode.ints[3] ?? (keyType === 4 ? 16 : keyType === 0 ? 4 : 3);

        if (keyType === 4) {
          const times: number[] = [];
          const posVals: number[] = [];
          const quatVals: number[] = [];
          const scaleVals: number[] = [];
          const p = new THREE.Vector3();
          const q = new THREE.Quaternion();
          const s = new THREE.Vector3();
          let prevQx = 0;
          let prevQy = 0;
          let prevQz = 0;
          let prevQw = 1;

          for (let k = 0; k < nKeys; k++) {
            const tInt = keyNode.ints[2 + k * 2] ?? k;
            const fOff = k * nVals;
            if (fOff + 16 > keyNode.floats.length) break;
            const mat = xMatrixToThree(keyNode.floats, fOff);
            mat.decompose(p, q, s);
            if (k > 0 && q.x * prevQx + q.y * prevQy + q.z * prevQz + q.w * prevQw < 0) {
              q.set(-q.x, -q.y, -q.z, -q.w);
            }
            prevQx = q.x; prevQy = q.y; prevQz = q.z; prevQw = q.w;
            times.push(tInt / 4800);
            posVals.push(p.x, p.y, p.z);
            quatVals.push(q.x, q.y, q.z, q.w);
            scaleVals.push(s.x, s.y, s.z);
          }
          if (times.length === 1) {
            times.push(times[0] + 0.001);
            posVals.push(posVals[0], posVals[1], posVals[2]);
            quatVals.push(quatVals[0], quatVals[1], quatVals[2], quatVals[3]);
            scaleVals.push(scaleVals[0], scaleVals[1], scaleVals[2]);
          }
          if (times.length >= 2) {
            tracks.push(
              new THREE.VectorKeyframeTrack(`${targetObj.uuid}.position`, times, posVals),
              new THREE.QuaternionKeyframeTrack(`${targetObj.uuid}.quaternion`, times, quatVals),
              new THREE.VectorKeyframeTrack(`${targetObj.uuid}.scale`, times, scaleVals)
            );
          }
        } else if (keyType === 0) {
          const times: number[] = [];
          const quatVals: number[] = [];
          let prevQx = 0;
          let prevQy = 0;
          let prevQz = 0;
          let prevQw = 1;

          for (let k = 0; k < nKeys; k++) {
            const tInt = keyNode.ints[2 + k * 2] ?? k;
            const fOff = k * nVals;
            if (fOff + 4 > keyNode.floats.length) break;
            const w = keyNode.floats[fOff];
            const x = keyNode.floats[fOff + 1];
            const y = keyNode.floats[fOff + 2];
            const z = keyNode.floats[fOff + 3];
            // Conjugate in D3D-LH -> after Z-mirror conversion: (x, y, -z, w)
            const q = new THREE.Quaternion(x, y, -z, w).normalize();
            if (k > 0 && q.x * prevQx + q.y * prevQy + q.z * prevQz + q.w * prevQw < 0) {
              q.set(-q.x, -q.y, -q.z, -q.w);
            }
            prevQx = q.x; prevQy = q.y; prevQz = q.z; prevQw = q.w;
            times.push(tInt / 4800);
            quatVals.push(q.x, q.y, q.z, q.w);
          }
          if (times.length === 1) {
            times.push(times[0] + 0.001);
            quatVals.push(quatVals[0], quatVals[1], quatVals[2], quatVals[3]);
          }
          if (times.length >= 2) {
            tracks.push(
              new THREE.QuaternionKeyframeTrack(`${targetObj.uuid}.quaternion`, times, quatVals)
            );
          }
        } else if (keyType === 1) {
          const times: number[] = [];
          const scaleVals: number[] = [];
          for (let k = 0; k < nKeys; k++) {
            const tInt = keyNode.ints[2 + k * 2] ?? k;
            const fOff = k * nVals;
            if (fOff + 3 > keyNode.floats.length) break;
            times.push(tInt / 4800);
            scaleVals.push(
              keyNode.floats[fOff],
              keyNode.floats[fOff + 1],
              keyNode.floats[fOff + 2]
            );
          }
          if (times.length === 1) {
            times.push(times[0] + 0.001);
            scaleVals.push(scaleVals[0], scaleVals[1], scaleVals[2]);
          }
          if (times.length >= 2) {
            tracks.push(
              new THREE.VectorKeyframeTrack(`${targetObj.uuid}.scale`, times, scaleVals)
            );
          }
        } else if (keyType === 2) {
          const times: number[] = [];
          const posVals: number[] = [];
          for (let k = 0; k < nKeys; k++) {
            const tInt = keyNode.ints[2 + k * 2] ?? k;
            const fOff = k * nVals;
            if (fOff + 3 > keyNode.floats.length) break;
            times.push(tInt / 4800);
            posVals.push(
              keyNode.floats[fOff],
              keyNode.floats[fOff + 1],
              -keyNode.floats[fOff + 2]
            );
          }
          if (times.length === 1) {
            times.push(times[0] + 0.001);
            posVals.push(posVals[0], posVals[1], posVals[2]);
          }
          if (times.length >= 2) {
            tracks.push(
              new THREE.VectorKeyframeTrack(`${targetObj.uuid}.position`, times, posVals)
            );
          }
        }
      }
    }

    if (tracks.length > 0) {
      clips.push(new THREE.AnimationClip(aset.name || `Anim_${sIdx}`, -1, tracks));
    }
  }
  stats.animations = clips.length;

  const uvTyped = new Map<string, Float32Array>();
  for (const [k, arr] of uvByTexture) {
    uvTyped.set(k, new Float32Array(arr));
  }

  return {
    group: rootGroup,
    clips,
    stats,
    textureMaterials,
    uvByTexture: uvTyped,
  };
}
