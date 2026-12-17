# PhiDoiLegend 3D Studio — Model, Effect & Skin Modding Viewer

Web-based 3D model, effect, and skin modding viewer for **Phi Đội / Ace Online / AirRivals (ProjectAtum)** built with React, TypeScript, Three.js, and GitHub Pages.

**Live GitHub Pages:** https://hautr33.github.io/phidoi-3d-modding/

## Tính năng chính
- **100% Game Assets (10,920 entries)**: Tên lửa & Vũ khí, Phi cơ & Giáp, Quái & Boss, Hiệu ứng 3D, Map Props được tách từ `Res-obj`, `Res-eff`, `Res-tex/omi.tex`, `objectinfo.inf`, `effectinfo.inf`, `spreff.tex`, `steff.tex`.
- **Render Model + Hiệu ứng đi kèm**: Tự động load các hiệu ứng gắn theo từng `BodyCondition` (`fire`, `bullet`, `hit`, `Booster1..4`, `Landing`, `Explosion`, v.v.):
  - `ObjectAni` (3D effect mesh + glowing aura + keyframe animation)
  - `SpriteAni` (billboard sprite flashes)
  - `ParticleSystem` (real-time particle emitters)
  - `TraceAni` (ribbon trails)
  - **Mô phỏng bắn (Fire → Bullet → Hit)** + **UnrealBloom** post-processing.
- **Custom Effect Composer**: ghép nhiều mẫu `Object`, `Trace`, `Particle` trong cùng preview; chỉnh vị trí, hướng và thông số từng thành phần trực tiếp trong viewport.
- **Live Skin Modding Studio**:
  - Tải texture gốc (`.png`) và lưới **UV Map wireframe** (`1024×1024` `.png`) cho từng material slot (kể cả mesh hiệu ứng 3D).
  - Kéo thả / upload ảnh skin mới (`.png`, `.jpg`, `.webp`, `.tga`) hoặc chỉnh nhanh Hue / Saturation / Brightness để xem trực tiếp trên model 3D kèm hiệu ứng.
  - **Xuất file `.obj`** (`CGameData` archive kèm 32-bit TGA) để chép thẳng vào `PhiDoiLegend/Res-obj/` hoặc `Res-eff/`.
- **Mở folder `PhiDoiLegend` trực tiếp trên trình duyệt**: Chọn thư mục game local để duyệt và kiểm thử các file `.obj` vừa mod mà không cần upload lên mạng.

## Tái trích xuất asset từ thư mục game
```bash
python3 scripts/extract_assets.py --game-dir PhiDoiLegend --out-dir web/public/assets
```
