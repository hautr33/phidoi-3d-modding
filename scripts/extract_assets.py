#!/usr/bin/env python3
"""
Extract PhiDoiLegend game assets (Res-obj, Res-eff, objectinfo.inf, effectinfo.inf,
omi.tex, spreff.tex, steff.tex) into sharded .pak packs + JSON metadata for the
Web 3D Model, Effect & Skin Modding Viewer.

Usage:
    python3 scripts/extract_assets.py
    python3 scripts/extract_assets.py --unpack-raw extracted
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import io
import json
import math
import os
import re
import struct
import sys
from pathlib import Path
from typing import Any

from PIL import Image

MAX_SHARD_BYTES = 42 * 1024 * 1024  # 42 MB (< 50 MB GitHub warning)
WEBP_QUALITY = 84
WEBP_METHOD = 4

ATUM_COLOR_CODE_RE = re.compile(r"\\[cytrgbmewCYTRGBMEW]")


def clean_atum_name(raw: bytes) -> str:
    s = raw.split(b"\x00", 1)[0].decode("cp1258", errors="replace")
    s = ATUM_COLOR_CODE_RE.sub("", s).strip()
    return s


def iter_gamedata(path: Path):
    data = path.read_bytes()
    if len(data) < 20:
        return
    h1, h2, total_size, count, parity = struct.unpack_from("<5I", data, 0)
    if h1 != 1000:
        return
    pos = 20
    for _ in range(count):
        if pos + 24 > len(data):
            break
        e_type, e_size, e_parity, e_name = struct.unpack_from("<3I12s", data, pos)
        name = e_name.split(b"\x00", 1)[0].decode("latin1", errors="replace")
        pos += 24
        payload = data[pos : pos + e_size]
        pos += e_size
        yield name, e_type, payload


def decode_cstr(buf: bytes) -> str:
    return buf.split(b"\x00", 1)[0].decode("latin1", errors="replace").strip()


def parse_objectinfo(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for obj_id, _, p in iter_gamedata(path):
        if len(p) < 24:
            continue
        obj_file = decode_cstr(p[0:20])
        (bc_count,) = struct.unpack_from("<I", p, 20)
        pos = 24
        bcs = []
        for _ in range(bc_count):
            if pos + 88 > len(p):
                break
            (bc_mask,) = struct.unpack_from("<Q", p, pos)
            bc_name = decode_cstr(p[pos + 8 : pos + 32])
            (
                _u1,
                _u2,
                _u3,
                eff_count,
                start_f_raw,
                end_f_raw,
                _f1,
                _f2,
                fps,
            ) = struct.unpack_from("<4I2f2If", p, pos + 32)
            start_frame = (
                round(float(start_f_raw), 3)
                if math.isfinite(start_f_raw) and 0.0 <= start_f_raw <= 100000.0
                else 0.0
            )
            end_frame = (
                round(float(end_f_raw), 3)
                if math.isfinite(end_f_raw) and 0.0 <= end_f_raw <= 100000.0
                else 0.0
            )
            sound = decode_cstr(p[pos + 68 : pos + 88])
            pos += 88
            effs = []
            for _ in range(eff_count):
                if pos + 96 > len(p):
                    break
                (e_type,) = struct.unpack_from("<I", p, pos)
                e_name = decode_cstr(p[pos + 4 : pos + 24])
                px, py, pz, tx, ty, tz, ux, uy, uz, rx, ry, rz, wait_t, check_t = (
                    struct.unpack_from("<14f", p, pos + 24)
                )
                use_bb, use_char, _f3, _f4 = struct.unpack_from("<4I", p, pos + 80)
                ef_obj: dict[str, Any] = {
                    "t": e_type,
                    "n": e_name,
                }
                p_vec = [round(px, 4), round(py, 4), round(pz, 4)]
                if p_vec != [0.0, 0.0, 0.0]:
                    ef_obj["p"] = p_vec
                tg_vec = [round(tx, 4), round(ty, 4), round(tz, 4)]
                if tg_vec != [0.0, 0.0, 1.0]:
                    ef_obj["tg"] = tg_vec
                up_vec = [round(ux, 4), round(uy, 4), round(uz, 4)]
                if up_vec != [0.0, 1.0, 0.0]:
                    ef_obj["up"] = up_vec
                w_val = round(wait_t, 4)
                if w_val != 0.0:
                    ef_obj["w"] = w_val
                if use_bb:
                    ef_obj["bb"] = int(use_bb)
                effs.append(ef_obj)
                pos += 96
            bc_obj: dict[str, Any] = {
                "n": bc_name,
                "m": f"0x{bc_mask:x}",
                "e": effs,
            }
            if start_frame != 0.0:
                bc_obj["sf"] = start_frame
            if end_frame != 0.0:
                bc_obj["ef"] = end_frame
            fps_val = round(float(fps), 3) if math.isfinite(fps) and 0 < fps < 1000 else 30.0
            if fps_val != 30.0:
                bc_obj["fps"] = fps_val
            if sound:
                bc_obj["s"] = sound
            bcs.append(bc_obj)
        entry_obj: dict[str, Any] = {"bc": bcs}
        if obj_file:
            entry_obj["f"] = obj_file
        result[obj_id] = entry_obj
    return result


def parse_effectinfo(path: Path) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for eff_id, _, p in iter_gamedata(path):
        if len(p) < 12:
            continue
        _ver, _sub, e_type = struct.unpack_from("<3I", p, 0)
        if e_type == 0 and len(p) >= 124:
            # ObjectAniData
            effect_name = decode_cstr(p[12:32])
            obj_file = decode_cstr(p[32:52])
            (scale,) = struct.unpack_from("<f", p, 52)
            obj_vel, tex_vel, col_time = struct.unpack_from("<3f", p, 60)
            alpha_blend, = struct.unpack_from("<i", p, 72)
            color = [round(x, 4) for x in struct.unpack_from("<4f", p, 76)]
            color_step = [round(x, 4) for x in struct.unpack_from("<4f", p, 92)]
            zbuf, loop, src_blend, dst_blend = struct.unpack_from("<4I", p, 108)
            result[eff_id] = {
                "t": 0,
                "name": effect_name,
                "obj": obj_file,
                "sc": round(scale, 4) if 0.0001 < abs(scale) < 10000 else 1.0,
                "ov": round(obj_vel, 4),
                "tv": round(tex_vel, 4),
                "ct": round(col_time, 4),
                "ab": int(alpha_blend),
                "c": color,
                "cs": color_step,
                "zb": int(zbuf),
                "lp": int(loop),
                "sb": int(src_blend),
                "db": int(dst_blend),
            }
        elif e_type == 1 and len(p) >= 120:
            # SpriteAniData
            effect_name = decode_cstr(p[12:32])
            size, tick, col_time = struct.unpack_from("<3f", p, 36)
            (alpha_blend,) = struct.unpack_from("<i", p, 48)
            color = [round(x, 4) for x in struct.unpack_from("<4f", p, 52)]
            color_step = [round(x, 4) for x in struct.unpack_from("<4f", p, 68)]
            (tex_count,) = struct.unpack_from("<I", p, 88)
            tex_name = decode_cstr(p[92:112])
            src_blend, dst_blend = struct.unpack_from("<2I", p, 112)
            result[eff_id] = {
                "t": 1,
                "name": effect_name,
                "sz": round(size, 4),
                "tk": round(tick, 4),
                "ct": round(col_time, 4),
                "ab": int(alpha_blend),
                "c": color,
                "cs": color_step,
                "tc": int(tex_count),
                "tx": tex_name,
                "sb": int(src_blend),
                "db": int(dst_blend),
            }
        elif e_type == 2 and len(p) >= 640:
            # ParticleSystemData
            effect_name = decode_cstr(p[12:32])
            p_count, src_blend, dst_blend = struct.unpack_from("<3I", p, 44)
            (tick,) = struct.unpack_from("<f", p, 56)
            emit_time, emit_life, part_life = struct.unpack_from("<3f", p, 68)
            color = [round(x, 4) for x in struct.unpack_from("<4f", p, 80)]
            color_step = [round(x, 4) for x in struct.unpack_from("<4f", p, 96)]
            size, vel, area, grav, col_time = struct.unpack_from("<5f", p, 136)
            (tex_count,) = struct.unpack_from("<I", p, 636)
            texs = []
            for k in range(20):
                tname = decode_cstr(p[232 + k * 20 : 232 + (k + 1) * 20])
                if tname:
                    texs.append(tname)
            result[eff_id] = {
                "t": 2,
                "name": effect_name,
                "cnt": int(p_count) if 0 < p_count <= 2000 else 10,
                "sb": int(src_blend),
                "db": int(dst_blend),
                "tk": round(tick, 4),
                "et": round(emit_time, 4),
                "el": round(emit_life, 4),
                "pl": round(part_life, 4),
                "c": color,
                "cs": color_step,
                "sz": round(size, 4),
                "vl": round(vel, 4),
                "ar": round(area, 4),
                "gr": round(grav, 4),
                "ct": round(col_time, 4),
                "tx": texs,
            }
        elif e_type == 3 and len(p) >= 480:
            # TraceAniData
            effect_name = decode_cstr(p[20:40])
            n_trace, create_t, half_sz, tex_num, tex_anim_time = struct.unpack_from(
                "<IffIf", p, 40
            )
            n_cross, alpha_blend, src_blend, dst_blend, zbuf = struct.unpack_from(
                "<5I", p, 460
            )
            texs = []
            for k in range(min(max(tex_num, 1), 20)):
                tname = decode_cstr(p[60 + k * 20 : 60 + (k + 1) * 20])
                if tname:
                    texs.append(tname)
            result[eff_id] = {
                "t": 3,
                "name": effect_name,
                "nt": int(n_trace),
                "ct": round(create_t, 4),
                "hs": round(half_sz, 4),
                "tn": int(tex_num) if 0 < tex_num <= 20 else 1,
                "ta": round(tex_anim_time, 4),
                "nc": int(n_cross) if 0 < n_cross <= 8 else 1,
                "ab": int(alpha_blend),
                "sb": int(src_blend),
                "db": int(dst_blend),
                "zb": int(zbuf),
                "tx": texs,
            }
    return result


def parse_omi(path: Path):
    data = path.read_bytes()
    _h0, item_count = struct.unpack_from("<2I", data, 0)
    items = []
    pos = 8
    for _ in range(item_count):
        rec = data[pos : pos + 576]
        pos += 576
        item_num, kind = struct.unpack_from("<IB", rec, 0)
        name = clean_atum_name(rec[5:45])
        (src_idx,) = struct.unpack_from("<I", rec, 240)
        items.append((item_num, kind, name, src_idx))

    monsters = []
    if pos + 8 <= len(data):
        _t1, mon_count = struct.unpack_from("<2I", data, pos)
        pos += 8
        for _ in range(mon_count):
            if pos + 136 > len(data):
                break
            rec = data[pos : pos + 136]
            pos += 136
            (mon_id,) = struct.unpack_from("<I", rec, 0)
            mon_name = clean_atum_name(rec[4:44])
            monsters.append((mon_id, mon_name))
    return items, monsters


class PackWriter:
    def __init__(
        self,
        out_dir: Path,
        max_shard_bytes: int = MAX_SHARD_BYTES,
        prefix: str = "pack",
    ):
        self.out_dir = out_dir
        self.out_dir.mkdir(parents=True, exist_ok=True)
        self.max_shard_bytes = max_shard_bytes
        self.prefix = prefix
        self.packs: list[str] = []
        self.entries: dict[str, list[int]] = {}
        self._buf = bytearray()
        self._pack_idx = 0

    def _flush(self):
        if not self._buf:
            return
        fname = f"{self.prefix}-{self._pack_idx:02d}.pak"
        (self.out_dir / fname).write_bytes(self._buf)
        self.packs.append(fname)
        self._pack_idx += 1
        self._buf.clear()

    def add(self, key: str, blob: bytes):
        if key in self.entries:
            return
        if self._buf and len(self._buf) + len(blob) > self.max_shard_bytes:
            self._flush()
        offset = len(self._buf)
        self._buf.extend(blob)
        self.entries[key] = [self._pack_idx, offset, len(blob)]

    def finish(self) -> dict[str, Any]:
        self._flush()
        return {"packs": self.packs, "entries": self.entries}


def convert_to_webp(payload: bytes) -> tuple[bytes, int, int] | None:
    try:
        with Image.open(io.BytesIO(payload)) as im:
            w, h = im.size
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA")
            elif im.mode == "RGB":
                # Keep RGB without alpha unless needed
                pass
            out = io.BytesIO()
            im.save(out, format="WEBP", quality=WEBP_QUALITY, method=WEBP_METHOD)
            return out.getvalue(), w, h
    except Exception:
        return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--game-dir", default="PhiDoiLegend")
    parser.add_argument("--out-dir", default="web/public/assets")
    parser.add_argument("--unpack-raw", default=None, help="Optional dir to dump raw PNG textures")
    parser.add_argument("--only-objectinfo", action="store_true", help="Only regenerate objectinfo.json without touching packs")
    parser.add_argument("--only-sounds", action="store_true", help="Only pack Res-snd/sound.dat into sound-*.pak + sounds-index.json")
    parser.add_argument("--only-icons", action="store_true", help="Only pack matched icons from bigitem.tex/item.tex into icons-*.pak + icons-index.json")
    args = parser.parse_args()

    game_dir = Path(args.game_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    if args.only_icons:
        catalog_path = out_dir / "catalog.json"
        items_path = out_dir / "items-by-id.json"
        if not catalog_path.exists():
            raise FileNotFoundError(f"Missing {catalog_path}")
        catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        items_by_id = (
            json.loads(items_path.read_text(encoding="utf-8"))
            if items_path.exists()
            else {}
        )
        big_map = {}
        big_path = game_dir / "Res-tex" / "bigitem.tex"
        if big_path.exists():
            big_map = {n.strip(): d for n, _, d in iter_gamedata(big_path)}
        small_map = {}
        small_path = game_dir / "Res-tex" / "item.tex"
        if small_path.exists():
            small_map = {n.strip(): d for n, _, d in iter_gamedata(small_path)}

        print(f"Packing pre-rendered icons (bigitem={len(big_map)}, item={len(small_map)})...")
        icon_packer = PackWriter(out_dir / "packs", max_shard_bytes=35 * 1024 * 1024, prefix="icons")
        cid_to_srckey: dict[str, str] = {}
        converted = 0
        failed = 0

        for e in catalog:
            cid = e["id"]
            cands = [cid]
            if cid.startswith("12") or cid.startswith("01"):
                cands.append("08" + cid[2:])
            for it in items_by_id.get(cid, []):
                cands.append(str(it["id"]).zfill(8))

            matched: tuple[str, str, bytes] | None = None
            for k in cands:
                if k in big_map:
                    matched = ("big", k, big_map[k])
                    break
            if not matched:
                for k in cands:
                    if k in small_map:
                        matched = ("small", k, small_map[k])
                        break
            if not matched:
                continue

            src_tag, src_name, payload = matched
            src_key = f"{src_tag}:{src_name}"
            if src_key not in icon_packer.entries:
                res = convert_to_webp(payload)
                if res is None:
                    failed += 1
                    continue
                webp_bytes, _, _ = res
                icon_packer.add(src_key, webp_bytes)
                converted += 1
            cid_to_srckey[cid] = src_key

        raw_idx = icon_packer.finish()
        final_entries = {
            cid: raw_idx["entries"][src_key]
            for cid, src_key in cid_to_srckey.items()
            if src_key in raw_idx["entries"]
        }
        icons_idx = {"packs": raw_idx["packs"], "entries": final_entries}
        idx_file = out_dir / "icons-index.json"
        idx_file.write_text(json.dumps(icons_idx, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        sizes = [(out_dir / "packs" / p).stat().st_size for p in icons_idx["packs"]]
        print(f"Packed {converted} unique icons for {len(final_entries)} catalog entries (failed={failed}) into {icons_idx['packs']} ({[round(s/1048576, 2) for s in sizes]} MB)")
        return

    if args.only_sounds:
        snd_path = game_dir / "Res-snd" / "sound.dat"
        print(f"Packing sounds from {snd_path}...")
        snd_packer = PackWriter(out_dir / "packs", max_shard_bytes=35 * 1024 * 1024, prefix="sound")
        count = 0
        for name, _et, payload in iter_gamedata(snd_path):
            key = name.strip().lower()
            if key:
                snd_packer.add(key, payload)
                count += 1
        snd_idx = snd_packer.finish()
        idx_file = out_dir / "sounds-index.json"
        idx_file.write_text(json.dumps(snd_idx, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        sizes = [(out_dir / "packs" / p).stat().st_size for p in snd_idx["packs"]]
        print(f"Packed {count} WAVs into {snd_idx['packs']} ({[round(s/1048576, 1) for s in sizes]} MB)")
        return

    if args.only_objectinfo:
        print("Parsing objectinfo.inf only...")
        objinfo = parse_objectinfo(game_dir / "Res-eff" / "objectinfo.inf")
        p = out_dir / "objectinfo.json"
        p.write_text(json.dumps(objinfo, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"Wrote {len(objinfo)} entries to {p} ({p.stat().st_size:,} bytes)")
        return

    raw_dir = Path(args.unpack_raw) if args.unpack_raw else None
    if raw_dir:
        (raw_dir / "textures").mkdir(parents=True, exist_ok=True)

    print("1/6 Parsing objectinfo.inf and effectinfo.inf...")
    objinfo = parse_objectinfo(game_dir / "Res-eff" / "objectinfo.inf")
    effinfo = parse_effectinfo(game_dir / "Res-eff" / "effectinfo.inf")
    print(f"    objectinfo: {len(objinfo)} objects | effectinfo: {len(effinfo)} effects")

    print("2/6 Parsing omi.tex...")
    items, monsters = parse_omi(game_dir / "Res-tex" / "omi.tex")
    print(f"    omi.tex: {len(items)} items, {len(monsters)} monsters")

    packer = PackWriter(out_dir / "packs")
    tex_hashes: dict[str, tuple[int, int]] = {}  # sha12 -> (w, h)
    models_meta: dict[str, Any] = {}
    stats = collections.Counter()

    def store_texture(payload: bytes) -> tuple[str, int, int] | None:
        sha = hashlib.sha256(payload).hexdigest()[:12]
        if sha in tex_hashes:
            stats["tex_dedup_hit"] += 1
            w, h = tex_hashes[sha]
            return sha, w, h
        res = convert_to_webp(payload)
        if res is None:
            stats["tex_decode_fail"] += 1
            return None
        webp_bytes, w, h = res
        packer.add(f"tex:{sha}", webp_bytes)
        tex_hashes[sha] = (w, h)
        stats["tex_unique"] += 1
        if raw_dir:
            try:
                with Image.open(io.BytesIO(payload)) as im:
                    im.save(raw_dir / "textures" / f"{sha}.png")
            except Exception:
                pass
        return sha, w, h

    def process_obj_folder(folder: Path, prefix: str):
        files = sorted(f for f in folder.iterdir() if f.suffix.lower() == ".obj")
        total = len(files)
        for idx, fp in enumerate(files):
            obj_id = fp.stem
            mesh_key = None
            tex_list = []
            for en, et, payload in iter_gamedata(fp):
                if payload.startswith(b"xof "):
                    mkey = f"{prefix}:{obj_id}"
                    packer.add(mkey, payload)
                    mesh_key = mkey
                    stats[f"{prefix}_meshes"] += 1
                else:
                    tinfo = store_texture(payload)
                    if tinfo:
                        sha, w, h = tinfo
                        tex_list.append(
                            {"n": en, "t": et, "h": sha, "w": w, "ht": h}
                        )
                    else:
                        stats["tex_skipped_in_model"] += 1
            if mesh_key or tex_list:
                models_meta[f"{prefix}:{obj_id}"] = {
                    "m": mesh_key,
                    "tx": tex_list,
                }
            if (idx + 1) % 1000 == 0 or idx + 1 == total:
                print(f"    {folder.name}: {idx + 1}/{total}")

    print("3/6 Packing Res-obj...")
    process_obj_folder(game_dir / "Res-obj", "obj")

    print("4/6 Packing Res-eff...")
    process_obj_folder(game_dir / "Res-eff", "eff")

    print("5/6 Packing spreff.tex and steff.tex...")
    spreff_index: dict[str, str] = {}
    for tex_archive in ["spreff.tex", "steff.tex"]:
        p = game_dir / "Res-tex" / tex_archive
        if not p.exists():
            continue
        for en, et, payload in iter_gamedata(p):
            tinfo = store_texture(payload)
            if tinfo:
                sha, _, _ = tinfo
                spreff_index[en.lower()] = sha
    print(f"    spreff/steff indexed: {len(spreff_index)} sprites")

    print("6/6 Building catalog.json and writing metadata...")
    # Map monster IDs -> names
    mon_names: dict[str, str] = {}
    for mon_id, mname in monsters:
        key = f"{mon_id:08d}"
        if mname:
            mon_names[key] = mname

    # Map objectinfo / Res-obj IDs -> linked item names & primary kind
    linked_items: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    res_obj_ids = {k[4:] for k in models_meta if k.startswith("obj:")}

    for item_num, kind, name, src_idx in items:
        if not name:
            continue
        sid = f"{src_idx:08d}"
        candidates = []
        if kind == 16:
            candidates = [f"12{sid[2:]}", sid]
        elif kind <= 15:
            candidates = [f"07{sid[2:]}", sid]
        else:
            candidates = [sid, f"12{sid[2:]}", f"01{sid[2:]}"]
        target = next((c for c in candidates if c in objinfo or c in res_obj_ids), None)
        if target:
            linked_items[target].append({"id": item_num, "k": kind, "n": name})

    # Build unified catalog entries
    all_ids = sorted(set(res_obj_ids) | set(objinfo.keys()))
    catalog = []

    def classify(cid: str, items_for_id: list[dict[str, Any]]) -> str:
        kinds = {it["k"] for it in items_for_id}
        if cid.startswith("07") or (kinds & set(range(0, 16))):
            return "weapon"
        if cid.startswith(("12", "01")) or 16 in kinds:
            return "gear"
        if cid.startswith("02") or cid in mon_names:
            return "monster"
        if cid.startswith("03"):
            return "map"
        if cid.startswith("06"):
            return "effect"
        return "other"

    for cid in all_ids:
        has_res_obj = f"obj:{cid}" in models_meta
        oi = objinfo.get(cid)
        # Check if objectinfo references an external .obj or effect meshes
        eff_count = sum(len(bc["e"]) for bc in oi["bc"]) if oi else 0
        bc_names = [bc["n"] for bc in oi["bc"] if bc["e"]] if oi else []

        # Skip pure empty entries that have neither mesh nor effects
        has_eff_mesh = False
        if oi:
            for bc in oi["bc"]:
                for ef in bc["e"]:
                    ekey = ef["n"].replace(".eff", "")
                    einfo = effinfo.get(ekey)
                    if einfo and einfo["t"] == 0:
                        mstem = einfo["obj"].replace(".obj", "")
                        if f"eff:{mstem}" in models_meta or f"obj:{mstem}" in models_meta:
                            has_eff_mesh = True
                            break
        if not has_res_obj and eff_count == 0 and not has_eff_mesh:
            continue

        it_list = linked_items.get(cid, [])
        cat = classify(cid, it_list)

        # Pick display title
        if cid in mon_names:
            title = mon_names[cid]
        elif it_list:
            # Prefer clean ASCII/Vietnamese names without "???"
            clean_names = [it["n"] for it in it_list if "???" not in it["n"]]
            title = clean_names[0] if clean_names else it_list[0]["n"]
        elif oi and oi["f"] and oi["f"] not in (f"{cid}.obj", cid):
            title = oi["f"]
        else:
            title = cid

        extra_names = []
        seen_n = {title}
        for it in it_list:
            if it["n"] not in seen_n and len(extra_names) < 8:
                seen_n.add(it["n"])
                extra_names.append(it["n"])

        catalog.append(
            {
                "id": cid,
                "t": title,
                "c": cat,
                "hm": 1 if (has_res_obj or has_eff_mesh) else 0,
                "ro": 1 if has_res_obj else 0,
                "ec": eff_count,
                "bc": bc_names,
                "an": extra_names,
            }
        )

    # Also add standalone Res-eff 3D effect models not already covered
    covered_eff = set()
    for e in effinfo.values():
        if e["t"] == 0 and e["obj"]:
            covered_eff.add(e["obj"].replace(".obj", ""))
    for mkey in sorted(models_meta):
        if mkey.startswith("eff:"):
            eid = mkey[4:]
            if eid not in objinfo and eid not in res_obj_ids:
                catalog.append(
                    {
                        "id": f"eff:{eid}",
                        "t": f"Effect Mesh {eid}",
                        "c": "effect",
                        "hm": 1,
                        "ro": 0,
                        "ec": 1 if eid in effinfo else 0,
                        "bc": [],
                        "an": [],
                    }
                )

    pack_index = packer.finish()

    def write_json(name: str, obj: Any):
        p = out_dir / name
        p.write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        return p.stat().st_size

    s1 = write_json("packs-index.json", pack_index)
    s2 = write_json("models-meta.json", models_meta)
    s3 = write_json("spreff-index.json", spreff_index)
    s4 = write_json("objectinfo.json", objinfo)
    s5 = write_json("effectinfo.json", effinfo)
    s6 = write_json("catalog.json", catalog)
    # Write item lookup per ID for Info tab
    write_json("items-by-id.json", linked_items)

    pack_sizes = [(out_dir / "packs" / p).stat().st_size for p in pack_index["packs"]]
    total_pack_mb = sum(pack_sizes) / (1024 * 1024)
    total_json_mb = (s1 + s2 + s3 + s4 + s5 + s6) / (1024 * 1024)

    print("\n=== EXTRACTION COMPLETE ===")
    print(f"Stats: {dict(stats)}")
    print(f"Catalog entries: {len(catalog)}")
    print(f"Packs ({len(pack_sizes)} shards): {total_pack_mb:.1f} MB (max shard: {max(pack_sizes)/(1024*1024):.1f} MB)")
    print(f"JSON metadata: {total_json_mb:.1f} MB")
    print(f"Total web/public/assets: {total_pack_mb + total_json_mb:.1f} MB")


if __name__ == "__main__":
    main()
