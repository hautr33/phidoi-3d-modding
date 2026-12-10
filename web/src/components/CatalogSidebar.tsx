import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Sparkles, Box, Filter, Rocket, Shield, Skull, Map as MapIcon } from 'lucide-react';
import { AssetStore } from '../engine/assetStore';
import { CatalogCategory, CatalogEntry } from '../types/assets';

interface CatalogSidebarProps {
  catalog: CatalogEntry[];
  selectedId: string | null;
  onSelect: (entry: CatalogEntry) => void;
  store: AssetStore;
  iconsVersion: number;
}

const CategoryFallbackIcon: React.FC<{ category: CatalogCategory }> = ({ category }) => {
  switch (category) {
    case 'weapon':
      return <Rocket size={15} color="#fbbf24" style={{ opacity: 0.7 }} />;
    case 'gear':
      return <Shield size={15} color="#38bdf8" style={{ opacity: 0.7 }} />;
    case 'monster':
      return <Skull size={15} color="#f43f5e" style={{ opacity: 0.7 }} />;
    case 'effect':
      return <Sparkles size={15} color="#c084fc" style={{ opacity: 0.7 }} />;
    case 'map':
      return <MapIcon size={15} color="#34d399" style={{ opacity: 0.7 }} />;
    default:
      return <Box size={15} color="#94a3b8" style={{ opacity: 0.7 }} />;
  }
};

const CatalogThumb = React.memo<{
  entry: CatalogEntry;
  store: AssetStore;
  iconsVersion: number;
}>(({ entry, store, iconsVersion }) => {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!store.hasIcon(entry.id)) {
      setUrl(null);
      return;
    }
    void store.loadIconUrl(entry.id).then((loaded) => {
      if (!cancelled) setUrl(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [entry.id, store, iconsVersion]);

  return (
    <div
      style={{
        width: 54,
        height: 36,
        flexShrink: 0,
        borderRadius: 4,
        background: '#0b1120',
        border: '1px solid rgba(148, 163, 184, 0.16)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
      }}
    >
      {url ? (
        <img
          src={url}
          alt={entry.t}
          loading="lazy"
          style={{ width: '100%', height: '100%', objectFit: 'contain' }}
        />
      ) : (
        <CategoryFallbackIcon category={entry.c} />
      )}
    </div>
  );
});

const CATEGORIES: { id: 'all' | CatalogCategory; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'weapon', label: 'Tên lửa & Vũ khí' },
  { id: 'gear', label: 'Phi cơ & Giáp' },
  { id: 'monster', label: 'Quái & Boss' },
  { id: 'effect', label: 'Hiệu ứng 3D' },
  { id: 'map', label: 'Map Props' },
];

const ROW_HEIGHT = 56;

export const CatalogSidebar: React.FC<CatalogSidebarProps> = ({
  catalog,
  selectedId,
  onSelect,
  store,
  iconsVersion,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'all' | CatalogCategory>('weapon');
  const [onlyWithEffects, setOnlyWithEffects] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((entry) => {
      if (category !== 'all' && entry.c !== category) return false;
      if (onlyWithEffects && entry.ec === 0) return false;
      if (!q) return true;
      if (entry.id.toLowerCase().includes(q)) return true;
      if (entry.t.toLowerCase().includes(q)) return true;
      if (entry.an.some((n) => n.toLowerCase().includes(q))) return true;
      if (entry.bc.some((b) => b.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [catalog, category, onlyWithEffects, query]);

  const containerHeight = listRef.current?.clientHeight || 600;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 4);
  const visibleCount = Math.ceil(containerHeight / ROW_HEIGHT) + 10;
  const endIdx = Math.min(filtered.length, startIdx + visibleCount);
  const visibleItems = filtered.slice(startIdx, endIdx);

  const catCounts = useMemo(() => {
    const m: Record<string, number> = { all: catalog.length };
    for (const c of catalog) {
      m[c.c] = (m[c.c] || 0) + 1;
    }
    return m;
  }, [catalog]);

  return (
    <aside className="sidebar">
      <div style={{ padding: 10, borderBottom: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ position: 'relative' }}>
          <Search size={14} style={{ position: 'absolute', left: 9, top: 9, color: 'var(--text-dim)' }} />
          <input
            className="input"
            style={{ paddingLeft: 28 }}
            placeholder="Tìm tên, ID (vd: Trok, Bawoo, 12000100)..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (listRef.current) listRef.current.scrollTop = 0;
              setScrollTop(0);
            }}
          />
        </div>

        <div className="pill-row">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              className={`pill ${category === cat.id ? 'active' : ''}`}
              onClick={() => {
                setCategory(cat.id);
                if (listRef.current) listRef.current.scrollTop = 0;
                setScrollTop(0);
              }}
            >
              {cat.label} ({catCounts[cat.id] || 0})
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 11,
              color: 'var(--text-dim)',
              cursor: 'pointer',
              userSelect: 'none',
            }}
          >
            <input
              type="checkbox"
              checked={onlyWithEffects}
              onChange={(e) => setOnlyWithEffects(e.target.checked)}
            />
            <Filter size={12} /> Chỉ hiện model có Effect
          </label>
          <span style={{ fontSize: 11, color: 'var(--text-dim)' }}>
            {filtered.length.toLocaleString()} kết quả
          </span>
        </div>
      </div>

      <div
        ref={listRef}
        style={{ flex: 1, overflowY: 'auto', position: 'relative' }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: filtered.length * ROW_HEIGHT, position: 'relative' }}>
          <div
            style={{
              position: 'absolute',
              top: startIdx * ROW_HEIGHT,
              left: 0,
              right: 0,
            }}
          >
            {visibleItems.map((item) => {
              const active = item.id === selectedId;
              return (
                <div
                  key={item.id}
                  className={`catalog-item ${active ? 'active' : ''}`}
                  style={{
                    height: ROW_HEIGHT,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                  }}
                  onClick={() => onSelect(item)}
                >
                  <CatalogThumb entry={item} store={store} iconsVersion={iconsVersion} />
                  <div
                    style={{
                      flex: 1,
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      gap: 3,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                      <span
                        style={{
                          fontWeight: 600,
                          fontSize: 12,
                          color: active ? '#f8fafc' : 'var(--text-main)',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {item.t}
                      </span>
                      <span style={{ fontSize: 10, color: 'var(--text-dim)', fontFamily: 'monospace', flexShrink: 0 }}>
                        {item.id}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span className="badge badge-slate">{item.c}</span>
                      {item.ec > 0 && (
                        <span className="badge badge-amber">
                          <Sparkles size={9} /> {item.ec} eff
                        </span>
                      )}
                      {item.ro === 1 && (
                        <span className="badge badge-cyan">
                          <Box size={9} /> 3D
                        </span>
                      )}
                      {item.an.length > 0 && (
                        <span
                          style={{
                            fontSize: 10,
                            color: 'var(--text-dim)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          +{item.an.length} item
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </aside>
  );
};
