import React, { useState } from 'react';
import {
  Download,
  Eye,
  EyeOff,
  FileDown,
  Info,
  Layers,
  Palette,
  Rocket,
  RotateCcw,
  Sliders,
  Sparkles,
  Upload,
  Volume2,
} from 'lucide-react';
import {
  BodyConditionInfo,
  CatalogEntry,
  LinkedItemMeta,
  ObjectEffectLink,
  TextureSlotInfo,
} from '../types/assets';
import { ActiveEffectHandle } from '../engine/effectEngine';
import { XMeshStats } from '../engine/xParser';

interface InspectorPanelProps {
  selected: CatalogEntry | null;
  bodyConditions: BodyConditionInfo[];
  activeBcIndex: number;
  onSelectBc: (index: number) => void;
  effectHandles: ActiveEffectHandle[];
  onToggleEffect: (uid: string) => void;
  onChangeEffectScale: (uid: string, scale: number) => void;
  onChangeEffectColor: (uid: string, hex: string) => void;
  onChangeEffectAlpha: (uid: string, alpha: number) => void;
  onResetEffectColor: (uid: string) => void;
  onPlaySound: (wavName: string) => void;
  weaponHardpoints: ObjectEffectLink[];
  weaponCatalog: CatalogEntry[];
  mountedWeaponId: string | null;
  hardpointMode: 'all' | 'missiles' | 'guns';
  onChangeHardpointMode: (mode: 'all' | 'missiles' | 'guns') => void;
  onMountWeapon: (weaponId: string | null) => void;
  onFireMountedWeapon: () => void;
  mountedFirePhase: 'idle' | 'fire' | 'bullet' | 'hit';
  hasWeaponSequence: boolean;
  onTriggerFireSequence: () => void;
  textureSlots: TextureSlotInfo[];
  onUploadSkinFile: (slotKey: string, file: File) => void;
  onApplyHsvSkin: (slotKey: string, hue: number, sat: number, bright: number) => void;
  onResetSkin: (slotKey: string) => void;
  onDownloadSlotPng: (slot: TextureSlotInfo) => void;
  onDownloadSlotUv: (slot: TextureSlotInfo) => void;
  onExportArchive: (modelKey: string) => void;
  linkedItems: LinkedItemMeta[];
  meshStats: XMeshStats | null;
  onDownloadRawX: () => void;
  hasRawX: boolean;
}

type InspectorTab = 'effects' | 'skin' | 'info';

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  selected,
  bodyConditions,
  activeBcIndex,
  onSelectBc,
  effectHandles,
  onToggleEffect,
  onChangeEffectScale,
  onChangeEffectColor,
  onChangeEffectAlpha,
  onResetEffectColor,
  onPlaySound,
  weaponHardpoints,
  weaponCatalog,
  mountedWeaponId,
  hardpointMode,
  onChangeHardpointMode,
  onMountWeapon,
  onFireMountedWeapon,
  mountedFirePhase,
  hasWeaponSequence,
  onTriggerFireSequence,
  textureSlots,
  onUploadSkinFile,
  onApplyHsvSkin,
  onResetSkin,
  onDownloadSlotPng,
  onDownloadSlotUv,
  onExportArchive,
  linkedItems,
  meshStats,
  onDownloadRawX,
  hasRawX,
}) => {
  const [tab, setTab] = useState<InspectorTab>('effects');
  const [dragOverSlot, setDragOverSlot] = useState<string | null>(null);
  const [openHsvSlot, setOpenHsvSlot] = useState<string | null>(null);
  const [hsv, setHsv] = useState<{ hue: number; sat: number; bright: number }>({
    hue: 0,
    sat: 100,
    bright: 100,
  });
  const [weaponSearch, setWeaponSearch] = useState('');

  const activeBc = bodyConditions[activeBcIndex] ?? null;

  // Unique exportable archives represented by textureSlots
  const exportableArchives = Array.from(
    new Map(
      textureSlots.map((s) => [
        s.sourceModelKey,
        {
          modelKey: s.sourceModelKey,
          isEffect: s.isEffectMesh,
          moddedCount: textureSlots.filter(
            (x) => x.sourceModelKey === s.sourceModelKey && x.isModded
          ).length,
        },
      ])
    ).values()
  );

  const effectTypeBadge = (t: string) => {
    if (t === 'ObjectAni') return 'badge-cyan';
    if (t === 'SpriteAni') return 'badge-purple';
    if (t === 'Particle') return 'badge-amber';
    if (t === 'Trace') return 'badge-emerald';
    return 'badge-slate';
  };

  return (
    <aside className="inspector">
      <div className="tab-bar">
        <button
          className={`tab-btn ${tab === 'effects' ? 'active' : ''}`}
          onClick={() => setTab('effects')}
        >
          <Sparkles size={13} /> Hiệu ứng ({effectHandles.length})
        </button>
        <button
          className={`tab-btn ${tab === 'skin' ? 'active' : ''}`}
          onClick={() => setTab('skin')}
        >
          <Palette size={13} /> Mod Skin ({textureSlots.length})
        </button>
        <button
          className={`tab-btn ${tab === 'info' ? 'active' : ''}`}
          onClick={() => setTab('info')}
        >
          <Info size={13} /> Thông tin
        </button>
      </div>

      {!selected ? (
        <div style={{ padding: 20, color: 'var(--text-dim)', textAlign: 'center' }}>
          Chọn một model ở danh sách bên trái để xem hiệu ứng và mod skin.
        </div>
      ) : (
        <>
          {/* TAB 1: EFFECTS */}
          {tab === 'effects' && (
            <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {hasWeaponSequence && (
                <button className="btn btn-amber" onClick={onTriggerFireSequence} style={{ width: '100%' }}>
                  <Rocket size={14} /> Mô phỏng bắn (Fire → Bullet → Hit)
                </button>
              )}

              <div>
                <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)', marginBottom: 6 }}>
                  TRẠNG THÁI (BODY CONDITION)
                </div>
                {bodyConditions.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>
                    Model này không có BodyCondition trong objectinfo.inf.
                  </div>
                ) : (
                  <div className="pill-row">
                    {bodyConditions.map((bc, idx) => (
                      <button
                        key={`${bc.n}-${idx}`}
                        className={`pill ${idx === activeBcIndex ? 'active' : ''}`}
                        onClick={() => onSelectBc(idx)}
                      >
                        {bc.n || bc.m} ({bc.e.length})
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {weaponHardpoints.length > 0 && (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 7, borderColor: 'rgba(56, 189, 248, 0.35)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: '#7dd3fc' }}>
                      LẮP VŨ KHÍ ({weaponHardpoints.length} nòng)
                    </span>
                    {mountedWeaponId && (
                      <button className="btn btn-sm" onClick={() => onMountWeapon(null)}>
                        Tháo vũ khí
                      </button>
                    )}
                  </div>

                  <input
                    className="input"
                    style={{ padding: '5px 8px', fontSize: 11 }}
                    placeholder="Lọc tên lửa / súng (vd: Trok, Hurricane)..."
                    value={weaponSearch}
                    onChange={(e) => setWeaponSearch(e.target.value)}
                  />

                  <select
                    className="input"
                    style={{ padding: '5px 8px', fontSize: 11 }}
                    value={mountedWeaponId ?? ''}
                    onChange={(e) => onMountWeapon(e.target.value || null)}
                  >
                    <option value="">-- Chọn vũ khí để lắp --</option>
                    {weaponCatalog
                      .filter((w) => {
                        const q = weaponSearch.trim().toLowerCase();
                        return (
                          !q ||
                          w.t.toLowerCase().includes(q) ||
                          w.id.toLowerCase().includes(q)
                        );
                      })
                      .slice(0, 120)
                      .map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.t} ({w.id})
                        </option>
                      ))}
                  </select>

                  <div style={{ display: 'flex', gap: 5, alignItems: 'center' }}>
                    <select
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      value={hardpointMode}
                      onChange={(e) =>
                        onChangeHardpointMode(e.target.value as 'all' | 'missiles' | 'guns')
                      }
                    >
                      <option value="all">Tất cả nòng ({weaponHardpoints.length})</option>
                      <option value="missiles">Nòng Tên lửa (2, 3)</option>
                      <option value="guns">Nòng Súng (0, 1)</option>
                    </select>

                    {mountedWeaponId && (
                      <button
                        className="btn btn-sm btn-amber"
                        disabled={mountedFirePhase !== 'idle'}
                        onClick={onFireMountedWeapon}
                      >
                        <Rocket size={12} /> Bắn từ Giáp
                      </button>
                    )}
                  </div>
                </div>
              )}

              {activeBc && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-dim)' }}>
                      EFFECT ĐÍNH KÈM ({effectHandles.length})
                    </span>
                    {activeBc.s && (
                      <button
                        className="btn btn-sm"
                        onClick={() => onPlaySound(activeBc.s!)}
                        title="Nghe âm thanh .wav"
                      >
                        <Volume2 size={11} /> {activeBc.s}
                      </button>
                    )}
                  </div>

                  {effectHandles.length === 0 && (
                    <div className="card" style={{ color: 'var(--text-dim)', fontSize: 12 }}>
                      Trạng thái <strong>{activeBc.n || activeBc.m}</strong> chỉ kích hoạt animation khung xương ({activeBc.sf ?? 0}–{activeBc.ef ?? 0}), không gắn effect riêng.
                    </div>
                  )}

                  {effectHandles.map((h) => {
                    const info = h.info;
                    let colorCss = '#38bdf8';
                    let blendStr = 'Normal';
                    if (info && 'c' in info) {
                      const [r, g, b] = info.c;
                      colorCss = `rgb(${Math.round(Math.min(1, Math.max(0, r)) * 255)}, ${Math.round(Math.min(1, Math.max(0, g)) * 255)}, ${Math.round(Math.min(1, Math.max(0, b)) * 255)})`;
                    }
                    if (info && info.db === 2) blendStr = 'Additive (Light)';
                    else if (info && info.db === 6) blendStr = 'Alpha';

                    return (
                      <div key={h.uid} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6, opacity: h.visible ? 1 : 0.5 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            <span className={`badge ${effectTypeBadge(h.typeLabel)}`}>
                              {h.typeLabel}
                            </span>
                            <span style={{ fontFamily: 'monospace', fontSize: 12, fontWeight: 600 }}>
                              {h.link.n}
                            </span>
                          </div>
                          <button
                            className="btn btn-sm"
                            onClick={() => onToggleEffect(h.uid)}
                            title={h.visible ? 'Ẩn effect' : 'Hiện effect'}
                          >
                            {h.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                          </button>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11, color: 'var(--text-dim)', alignItems: 'center' }}>
                          <label
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}
                            title="ColorShop: Đổi màu effect trực tiếp"
                          >
                            <input
                              type="color"
                              value={h.currentColorHex}
                              onChange={(e) => onChangeEffectColor(h.uid, e.target.value)}
                              style={{
                                width: 18,
                                height: 18,
                                padding: 0,
                                border: '1px solid rgba(255,255,255,0.3)',
                                borderRadius: 3,
                                background: 'transparent',
                                cursor: 'pointer',
                              }}
                            />
                            {blendStr}
                          </label>
                          {h.currentColorHex !== h.defaultColorHex && (
                            <button
                              className="btn btn-sm"
                              style={{ padding: '1px 5px', fontSize: 10 }}
                              onClick={() => onResetEffectColor(h.uid)}
                              title="Khôi phục màu effect gốc"
                            >
                              <RotateCcw size={10} />
                            </button>
                          )}
                          <span>
                            Pos: [{(h.link.p ?? [0, 0, 0]).map((v) => v.toFixed(1)).join(', ')}]
                          </span>
                          {info?.t === 0 && info.obj && (
                            <span style={{ color: '#7dd3fc' }}>Mesh: {info.obj}</span>
                          )}
                          {info?.t === 1 && info.tx && <span>Tex: {info.tx}</span>}
                          {(info?.t === 2 || info?.t === 3) && info.tx[0] && (
                            <span>Tex: {info.tx[0]}</span>
                          )}
                        </div>

                        {h.setScale && (
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                              color: 'var(--text-dim)',
                            }}
                            title="Chỉnh kích thước riêng cho effect này"
                          >
                            <span style={{ minWidth: 84 }}>
                              Kích thước {Math.round((h.currentScale ?? 1) * 100)}%
                            </span>
                            <input
                              type="range"
                              min={0.1}
                              max={5}
                              step={0.1}
                              value={h.currentScale ?? 1}
                              onChange={(e) =>
                                onChangeEffectScale(h.uid, Number(e.target.value))
                              }
                              style={{ flex: 1, cursor: 'pointer' }}
                            />
                            {Math.abs((h.currentScale ?? 1) - 1) > 0.01 && (
                              <button
                                className="btn btn-sm"
                                style={{ padding: '1px 5px', fontSize: 10 }}
                                onClick={() => onChangeEffectScale(h.uid, 1)}
                                title="Đặt lại kích thước 100%"
                              >
                                <RotateCcw size={10} />
                              </button>
                            )}
                          </label>
                        )}

                        {h.setAlpha && (
                          <label
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontSize: 11,
                              color: 'var(--text-dim)',
                              marginTop: 2,
                            }}
                          >
                            <span style={{ minWidth: 68 }}>
                              Alpha {Math.round((h.currentAlpha ?? 1) * 100)}%
                            </span>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.05}
                              value={h.currentAlpha ?? 1}
                              onChange={(e) => onChangeEffectAlpha(h.uid, Number(e.target.value))}
                              style={{ flex: 1, cursor: 'pointer' }}
                            />
                            {h.defaultAlpha !== undefined &&
                              Math.abs((h.currentAlpha ?? h.defaultAlpha) - h.defaultAlpha) > 0.01 && (
                                <button
                                  className="btn btn-sm"
                                  style={{ padding: '1px 5px', fontSize: 10 }}
                                  onClick={() => onChangeEffectAlpha(h.uid, h.defaultAlpha!)}
                                  title="Khôi phục alpha gốc"
                                >
                                  <RotateCcw size={10} />
                                </button>
                              )}
                          </label>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: SKIN MODDING STUDIO */}
          {tab === 'skin' && (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
              <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.45 }}>
                  Tải texture gốc + UV Map về chỉnh sửa hoặc kéo thả ảnh (<code>.png</code>, <code>.jpg</code>, <code>.tga</code>) vào slot để xem trực tiếp cùng hiệu ứng 3D.
                </div>

                {textureSlots.length === 0 && (
                  <div className="card" style={{ color: 'var(--text-dim)', fontSize: 12 }}>
                    Model/hiệu ứng hiện tại không có texture slot nào có thể mod.
                  </div>
                )}

                {textureSlots.map((slot) => {
                  const isDragging = dragOverSlot === slot.slotKey;
                  const hsvOpen = openHsvSlot === slot.slotKey;
                  return (
                    <div
                      key={slot.slotKey}
                      className="card"
                      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverSlot(slot.slotKey);
                      }}
                      onDragLeave={() => setDragOverSlot(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverSlot(null);
                        const f = e.dataTransfer.files?.[0];
                        if (f) onUploadSkinFile(slot.slotKey, f);
                      }}
                    >
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                        <img
                          src={slot.previewUrl}
                          alt={slot.entryName}
                          style={{
                            width: 56,
                            height: 56,
                            objectFit: 'contain',
                            borderRadius: 6,
                            background: '#050810',
                            border: '1px solid var(--border)',
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontWeight: 700, fontFamily: 'monospace', fontSize: 12 }}>
                              {slot.entryName}
                            </span>
                            {slot.isEffectMesh && (
                              <span className="badge badge-amber">Effect Mesh</span>
                            )}
                            {slot.isModded && (
                              <span className="badge badge-emerald">MODDED</span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 2 }}>
                            {slot.width} × {slot.height} px · {slot.sourceModelKey}
                          </div>
                        </div>
                      </div>

                      <div className={`dropzone ${isDragging ? 'dragging' : ''}`}>
                        Kéo thả ảnh skin mới (.png / .jpg / .tga) vào đây
                      </div>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        <label className="btn btn-sm btn-primary" style={{ cursor: 'pointer' }}>
                          <Upload size={11} /> Thay Skin
                          <input
                            type="file"
                            accept=".png,.jpg,.jpeg,.webp,.tga"
                            style={{ display: 'none' }}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) onUploadSkinFile(slot.slotKey, f);
                              e.target.value = '';
                            }}
                          />
                        </label>

                        <button
                          className="btn btn-sm"
                          onClick={() => onDownloadSlotPng(slot)}
                          title="Tải ảnh Texture hiện tại (.png)"
                        >
                          <Download size={11} /> Texture
                        </button>

                        <button
                          className="btn btn-sm"
                          disabled={!slot.uvTriangles || slot.uvTriangles.length === 0}
                          onClick={() => onDownloadSlotUv(slot)}
                          title="Tải lưới UV Wireframe (.png) để vẽ skin chính xác"
                        >
                          <Layers size={11} /> UV Map
                        </button>

                        <button
                          className={`btn btn-sm ${hsvOpen ? 'btn-amber' : ''}`}
                          onClick={() => {
                            setOpenHsvSlot(hsvOpen ? null : slot.slotKey);
                            setHsv({ hue: 0, sat: 100, bright: 100 });
                          }}
                          title="Đổi tông màu nhanh"
                        >
                          <Sliders size={11} /> Màu
                        </button>

                        {slot.isModded && (
                          <button
                            className="btn btn-sm"
                            onClick={() => onResetSkin(slot.slotKey)}
                            title="Khôi phục texture gốc"
                          >
                            <RotateCcw size={11} /> Gốc
                          </button>
                        )}
                      </div>

                      {hsvOpen && (
                        <div
                          style={{
                            background: '#080d18',
                            border: '1px solid var(--border)',
                            borderRadius: 6,
                            padding: 8,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 6,
                            fontSize: 11,
                          }}
                        >
                          <label style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span>Hue ({hsv.hue}°)</span>
                            <input
                              type="range"
                              min={-180}
                              max={180}
                              value={hsv.hue}
                              onChange={(e) => {
                                const next = { ...hsv, hue: Number(e.target.value) };
                                setHsv(next);
                                onApplyHsvSkin(slot.slotKey, next.hue, next.sat, next.bright);
                              }}
                            />
                          </label>
                          <label style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span>Saturation ({hsv.sat}%)</span>
                            <input
                              type="range"
                              min={0}
                              max={240}
                              value={hsv.sat}
                              onChange={(e) => {
                                const next = { ...hsv, sat: Number(e.target.value) };
                                setHsv(next);
                                onApplyHsvSkin(slot.slotKey, next.hue, next.sat, next.bright);
                              }}
                            />
                          </label>
                          <label style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                            <span>Brightness ({hsv.bright}%)</span>
                            <input
                              type="range"
                              min={40}
                              max={200}
                              value={hsv.bright}
                              onChange={(e) => {
                                const next = { ...hsv, bright: Number(e.target.value) };
                                setHsv(next);
                                onApplyHsvSkin(slot.slotKey, next.hue, next.sat, next.bright);
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {exportableArchives.length > 0 && (
                <div
                  style={{
                    padding: 10,
                    borderTop: '1px solid var(--border)',
                    background: '#080d18',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  {exportableArchives.map((arch) => {
                    const stem = arch.modelKey.replace(/^(obj|eff):/, '');
                    const folderHint = arch.modelKey.startsWith('eff:') ? 'Res-eff' : 'Res-obj';
                    return (
                      <button
                        key={arch.modelKey}
                        className="btn btn-emerald"
                        style={{ width: '100%' }}
                        onClick={() => onExportArchive(arch.modelKey)}
                      >
                        <FileDown size={14} /> Xuất {stem}.obj ({folderHint})
                        {arch.moddedCount > 0 ? ` · ${arch.moddedCount} skin mới` : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: INFO */}
          {tab === 'info' && (
            <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-dim)' }}>THÔNG SỐ MESH</div>
                <div style={{ fontSize: 12 }}>ID: <code>{selected.id}</code></div>
                <div style={{ fontSize: 12 }}>Phân loại: <strong>{selected.c}</strong></div>
                {meshStats && (
                  <>
                    <div style={{ fontSize: 12 }}>Frames: {meshStats.frames} · Meshes: {meshStats.meshes}</div>
                    <div style={{ fontSize: 12 }}>
                      Vertices: {meshStats.vertices.toLocaleString()} · Triangles: {meshStats.triangles.toLocaleString()}
                    </div>
                    <div style={{ fontSize: 12 }}>Animation Clips: {meshStats.animations}</div>
                  </>
                )}
                {hasRawX && (
                  <button className="btn btn-sm" style={{ marginTop: 6 }} onClick={onDownloadRawX}>
                    <Download size={12} /> Tải file DirectX .x gốc
                  </button>
                )}
              </div>

              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-dim)' }}>
                  ITEM DÙNG MODEL NÀY ({linkedItems.length})
                </div>
                {linkedItems.length === 0 ? (
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>Không có bản ghi omi.tex liên kết trực tiếp.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 360, overflowY: 'auto' }}>
                    {linkedItems.map((it) => (
                      <div
                        key={it.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          padding: '4px 6px',
                          borderRadius: 4,
                          background: '#080d18',
                        }}
                      >
                        <span>{it.n}</span>
                        <span style={{ color: 'var(--text-dim)', fontFamily: 'monospace' }}>
                          {it.id} (k{it.k})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </aside>
  );
};
