import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import {
  Camera,
  Grid,
  Pause,
  Play,
  RotateCcw,
  Rocket,
  Sparkles,
  Sun,
  Volume2,
  VolumeX,
  Wind,
  Box,
} from 'lucide-react';
import { ActiveEffectHandle } from '../engine/effectEngine';
import { XMeshStats } from '../engine/xParser';

export interface Viewport3DHandle {
  fitCamera: () => void;
  captureScreenshot: () => void;
}

export interface AnimRange {
  start: number;
  end: number;
  rate: number;
}

interface Viewport3DProps {
  modelGroup: THREE.Group | null;
  effectGroup: THREE.Group | null;
  customEffectGroup: THREE.Group | null;
  customEffectMode: boolean;
  mixer: THREE.AnimationMixer | null;
  mainAction: THREE.AnimationAction | null;
  animRange: AnimRange | null;
  effectHandles: ActiveEffectHandle[];
  customEffectHandles: ActiveEffectHandle[];
  title: string;
  modelId: string;
  activeBodyConditionName: string | null;
  meshStats: XMeshStats | null;
  loadingMsg: string | null;
  hasWeaponSequence: boolean;
  onTriggerFireSequence: () => void;
  firePhase: 'idle' | 'fire' | 'bullet' | 'hit';
  fireProgress: number;
  mountedWeaponGroup?: THREE.Group | null;
  mountedWeaponHandles?: ActiveEffectHandle[];
  mountedFirePhase?: 'idle' | 'fire' | 'bullet' | 'hit';
  mountedFireProgress?: number;
  soundMuted: boolean;
  onToggleSoundMute: () => void;
  onDropObjFile?: (file: File) => void;
}

type LightPreset =
  | 'hangar'
  | 'pitch'
  | 'daylight'
  | 'white'
  | 'neutral'
  | 'sunset'
  | 'neon'
  | 'emerald';

const LIGHT_PRESETS: { id: LightPreset; label: string }[] = [
  { id: 'hangar', label: 'Hangar Tối' },
  { id: 'pitch', label: 'Đen Tuyệt Đối' },
  { id: 'daylight', label: 'Trời Sáng' },
  { id: 'white', label: 'Nền Trắng' },
  { id: 'neutral', label: 'Xám Trung Tính' },
  { id: 'sunset', label: 'Hoàng Hôn' },
  { id: 'neon', label: 'Tím Neon' },
  { id: 'emerald', label: 'Xanh Rừng' },
];

export const Viewport3D = React.forwardRef<Viewport3DHandle, Viewport3DProps>(
  (
    {
      modelGroup,
      effectGroup,
      customEffectGroup,
      customEffectMode,
      mixer,
      mainAction,
      animRange,
      effectHandles,
      customEffectHandles,
      title,
      modelId,
      activeBodyConditionName,
      meshStats,
      loadingMsg,
      hasWeaponSequence,
      onTriggerFireSequence,
      firePhase,
      fireProgress,
      mountedWeaponGroup = null,
      mountedWeaponHandles = [],
      mountedFirePhase = 'idle',
      mountedFireProgress = 0,
      soundMuted,
      onToggleSoundMute,
      onDropObjFile,
    },
    ref
  ) => {
    const mountRef = useRef<HTMLDivElement>(null);
    const [playing, setPlaying] = useState(true);
    const [speed, setSpeed] = useState(1);
    const [bloomEnabled, setBloomEnabled] = useState(true);
    const [bloomStrength, setBloomStrength] = useState(0.55);
    const [wireframe, setWireframe] = useState(false);
    const [showGrid, setShowGrid] = useState(true);
    const [windMotion, setWindMotion] = useState(true);
    const [lightPreset, setLightPreset] = useState<LightPreset>('hangar');
    const [fps, setFps] = useState(60);
    const [dragOverObj, setDragOverObj] = useState(false);

    // Refs for animation loop access without re-mounting WebGL context
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const bloomPassRef = useRef<UnrealBloomPass | null>(null);
    const rootStageRef = useRef<THREE.Group | null>(null);
    const gridRef = useRef<THREE.GridHelper | null>(null);
    const lightsRef = useRef<{
      hemi: THREE.HemisphereLight;
      key: THREE.DirectionalLight;
      rim: THREE.DirectionalLight;
    } | null>(null);

    const animClockRef = useRef(0);
    const lastFitModelIdRef = useRef<string>('');
    const prevGroupsRef = useRef<{
      m: THREE.Group | null;
      e: THREE.Group | null;
      c: THREE.Group | null;
    }>({
      m: null,
      e: null,
      c: null,
    });
    const keysPressedRef = useRef<Set<string>>(new Set());
    const stateRef = useRef({
      playing,
      speed,
      bloomEnabled,
      windMotion,
      mixer,
      mainAction,
      animRange,
      effectHandles,
      customEffectHandles,
      firePhase,
      fireProgress,
      mountedWeaponGroup,
      mountedWeaponHandles,
      mountedFirePhase,
      mountedFireProgress,
    });
    stateRef.current = {
      playing,
      speed,
      bloomEnabled,
      windMotion,
      mixer,
      mainAction,
      animRange,
      effectHandles,
      customEffectHandles,
      firePhase,
      fireProgress,
      mountedWeaponGroup,
      mountedWeaponHandles,
      mountedFirePhase,
      mountedFireProgress,
    };

    useEffect(() => {
      animClockRef.current = 0;
    }, [animRange, mainAction]);

    const fitCamera = () => {
      const stage = rootStageRef.current;
      const cam = cameraRef.current;
      const ctrl = controlsRef.current;
      if (!stage || !cam || !ctrl) return;

      stage.position.set(0, 0, 0);
      const box = new THREE.Box3().setFromObject(stage);
      if (box.isEmpty()) {
        cam.position.set(18, 12, 24);
        ctrl.target.set(0, 0, 0);
        ctrl.update();
        return;
      }
      const center = box.getCenter(new THREE.Vector3());
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      const radius = Math.max(2, sphere.radius);
      const dist = radius * 2.55;
      ctrl.target.copy(center);
      cam.position.set(center.x + dist * 0.65, center.y + dist * 0.35, center.z + dist * 0.85);
      cam.near = Math.max(0.1, radius * 0.002);
      cam.far = Math.max(20000, radius * 100);
      cam.updateProjectionMatrix();
      ctrl.update();
    };

    useImperativeHandle(ref, () => ({
      fitCamera,
      captureScreenshot: () => {
        const renderer = rendererRef.current;
        if (!renderer) return;
        const dataUrl = renderer.domElement.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `phidoi-${modelId}.png`;
        a.click();
      },
    }));

    // Initialize WebGL + EffectComposer once
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const scene = new THREE.Scene();
      scene.background = new THREE.Color('#060a14');
      sceneRef.current = scene;

      const w = container.clientWidth || 800;
      const h = container.clientHeight || 600;
      const camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 50000);
      camera.position.set(18, 12, 26);
      cameraRef.current = camera;

      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance',
      });
      renderer.setSize(w, h);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      container.appendChild(renderer.domElement);
      rendererRef.current = renderer;

      const composer = new EffectComposer(renderer);
      const renderPass = new RenderPass(scene, camera);
      const bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.55, 0.45, 0.72);
      const outputPass = new OutputPass();
      composer.addPass(renderPass);
      composer.addPass(bloomPass);
      composer.addPass(outputPass);
      bloomPassRef.current = bloomPass;

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controlsRef.current = controls;

      // Lights
      const hemi = new THREE.HemisphereLight('#b8d4ff', '#1e293b', 1.35);
      const key = new THREE.DirectionalLight('#ffffff', 2.1);
      key.position.set(30, 45, 35);
      const rim = new THREE.DirectionalLight('#38bdf8', 1.15);
      rim.position.set(-35, 18, -30);
      scene.add(hemi, key, rim);
      lightsRef.current = { hemi, key, rim };

      // Hangar Grid
      const grid = new THREE.GridHelper(120, 30, '#1e3a5f', '#0f1c30');
      grid.position.y = -8;
      scene.add(grid);
      gridRef.current = grid;

      const stage = new THREE.Group();
      scene.add(stage);
      rootStageRef.current = stage;

      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (document.activeElement as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const k = e.key.toLowerCase();
        if (
          k === 'w' ||
          k === 'a' ||
          k === 's' ||
          k === 'd' ||
          k === 'q' ||
          k === 'e' ||
          k === 'shift' ||
          k === 'arrowup' ||
          k === 'arrowdown' ||
          k === 'arrowleft' ||
          k === 'arrowright'
        ) {
          keysPressedRef.current.add(k);
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        keysPressedRef.current.delete(e.key.toLowerCase());
      };
      const onWindowBlur = () => {
        keysPressedRef.current.clear();
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      window.addEventListener('blur', onWindowBlur);

      const moveFwd = new THREE.Vector3();
      const moveRight = new THREE.Vector3();
      const moveUp = new THREE.Vector3(0, 1, 0);
      const moveDelta = new THREE.Vector3();

      const ro = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect || rect.width < 10 || rect.height < 10) return;
        camera.aspect = rect.width / rect.height;
        camera.updateProjectionMatrix();
        renderer.setSize(rect.width, rect.height);
        composer.setSize(rect.width, rect.height);
        bloomPass.setSize(rect.width, rect.height);
      });
      ro.observe(container);

      let rafId = 0;
      let lastTime = performance.now();
      let totalTime = 0;
      let frameAcc = 0;
      let fpsTimer = 0;

      const animate = (now: number) => {
        rafId = requestAnimationFrame(animate);
        const rawDt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;

        frameAcc++;
        fpsTimer += rawDt;
        if (fpsTimer >= 0.5) {
          setFps(Math.round(frameAcc / fpsTimer));
          frameAcc = 0;
          fpsTimer = 0;
        }

        const st = stateRef.current;
        const dt = st.playing ? rawDt * st.speed : 0;
        totalTime += dt;

        if (st.mixer) {
          if (st.mainAction && st.animRange) {
            animClockRef.current += dt * st.animRange.rate;
            const len = st.animRange.end - st.animRange.start;
            st.mainAction.time =
              len > 1e-4 ? st.animRange.start + (animClockRef.current % len) : st.animRange.start;
            st.mixer.update(0);
          } else if (dt > 0) {
            st.mixer.update(dt);
          }
        }

        // Fire sequence motion (+Z forward after DirectX LH -> Three.js RH Z-negation)
        if (st.firePhase === 'bullet') {
          stage.position.set(0, 0, st.fireProgress * 75);
        } else if (st.firePhase === 'hit') {
          stage.position.set(0, 0, 75);
        } else {
          stage.position.set(0, 0, 0);
        }

        const windSpeed = st.windMotion ? 28 : 0;
        for (const h of st.effectHandles) {
          h.group.visible = h.visible;
          if (h.visible && dt > 0) {
            h.update(dt, totalTime, windSpeed);
          }
        }
        for (const h of st.customEffectHandles) {
          h.group.visible = h.visible;
          if (h.visible && dt > 0) h.update(dt, totalTime, windSpeed);
        }

        if (st.mountedWeaponGroup) {
          if (st.mountedFirePhase === 'bullet') {
            st.mountedWeaponGroup.position.set(0, 0, st.mountedFireProgress * 75);
          } else if (st.mountedFirePhase === 'hit') {
            st.mountedWeaponGroup.position.set(0, 0, 75);
          } else {
            st.mountedWeaponGroup.position.set(0, 0, 0);
          }
        }
        for (const mh of st.mountedWeaponHandles) {
          mh.group.visible = mh.visible;
          if (mh.visible && dt > 0) {
            mh.update(dt, totalTime, windSpeed);
          }
        }

        // WASD / QE / Arrow-key 3D movement
        const keys = keysPressedRef.current;
        if (keys.size > 0) {
          camera.getWorldDirection(moveFwd).normalize();
          moveRight.crossVectors(moveFwd, camera.up).normalize();
          moveDelta.set(0, 0, 0);
          if (keys.has('w') || keys.has('arrowup')) moveDelta.add(moveFwd);
          if (keys.has('s') || keys.has('arrowdown')) moveDelta.sub(moveFwd);
          if (keys.has('d') || keys.has('arrowright')) moveDelta.add(moveRight);
          if (keys.has('a') || keys.has('arrowleft')) moveDelta.sub(moveRight);
          if (keys.has('e')) moveDelta.add(moveUp);
          if (keys.has('q')) moveDelta.sub(moveUp);
          if (moveDelta.lengthSq() > 0) {
            const dist = camera.position.distanceTo(controls.target);
            const speed = Math.max(12, dist * 0.85) * rawDt * (keys.has('shift') ? 2 : 1);
            moveDelta.normalize().multiplyScalar(speed);
            camera.position.add(moveDelta);
            controls.target.add(moveDelta);
          }
        }

        controls.update();
        const camDist = camera.position.distanceTo(controls.target);
        if (camDist * 12 > camera.far) {
          camera.far = camDist * 12;
          camera.updateProjectionMatrix();
        }
        if (st.bloomEnabled) {
          composer.render();
        } else {
          renderer.render(scene, camera);
        }
      };
      rafId = requestAnimationFrame(animate);

      return () => {
        cancelAnimationFrame(rafId);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', onWindowBlur);
        ro.disconnect();
        controls.dispose();
        composer.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, []);

    // Attach current modelGroup, built-in effects, custom effects and mounted weapon to stage
    // Reset camera angle & zoom ONLY when switching to a different modelId after its groups load
    useEffect(() => {
      const stage = rootStageRef.current;
      if (!stage) return;
      stage.clear();
      if (modelGroup) stage.add(modelGroup);
      if (effectGroup) {
        effectGroup.visible = !customEffectMode;
        stage.add(effectGroup);
      }
      if (customEffectGroup) stage.add(customEffectGroup);
      if (mountedWeaponGroup) {
        mountedWeaponGroup.visible = !customEffectMode;
        stage.add(mountedWeaponGroup);
      }

      const groupUpdated =
        modelGroup !== prevGroupsRef.current.m ||
        effectGroup !== prevGroupsRef.current.e ||
        customEffectGroup !== prevGroupsRef.current.c;
      const customGroupChanged = customEffectGroup !== prevGroupsRef.current.c;
      prevGroupsRef.current = { m: modelGroup, e: effectGroup, c: customEffectGroup };

      if (customGroupChanged && customEffectGroup) {
        fitCamera();
      } else if (
        modelId &&
        modelId !== lastFitModelIdRef.current &&
        groupUpdated &&
        (modelGroup || effectGroup || customEffectGroup || mountedWeaponGroup)
      ) {
        lastFitModelIdRef.current = modelId;
        fitCamera();
      }
    }, [modelId, modelGroup, effectGroup, customEffectGroup, customEffectMode, mountedWeaponGroup]);

    // Sync bloom strength
    useEffect(() => {
      if (bloomPassRef.current) {
        bloomPassRef.current.strength = bloomStrength;
      }
    }, [bloomStrength]);

    // Sync grid visibility
    useEffect(() => {
      if (gridRef.current) gridRef.current.visible = showGrid;
    }, [showGrid]);

    // Sync wireframe toggle on main model
    useEffect(() => {
      if (!modelGroup) return;
      modelGroup.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if ('wireframe' in m) {
              (m as THREE.MeshStandardMaterial).wireframe = wireframe;
            }
          }
        }
      });
    }, [wireframe, modelGroup]);

    // Sync lighting & background preset across high-contrast conditions
    useEffect(() => {
      const l = lightsRef.current;
      const sc = sceneRef.current;
      if (!l || !sc) return;

      const presets: Record<
        LightPreset,
        {
          bg: string;
          hemiColor: string;
          hemiGround: string;
          hemiInt: number;
          keyColor: string;
          keyInt: number;
          rimColor: string;
          rimInt: number;
        }
      > = {
        hangar: {
          bg: '#0b1220',
          hemiColor: '#b8d4ff',
          hemiGround: '#1e293b',
          hemiInt: 1.35,
          keyColor: '#ffffff',
          keyInt: 2.1,
          rimColor: '#38bdf8',
          rimInt: 1.15,
        },
        pitch: {
          bg: '#000000',
          hemiColor: '#94a3b8',
          hemiGround: '#09090b',
          hemiInt: 0.75,
          keyColor: '#ffffff',
          keyInt: 2.2,
          rimColor: '#60a5fa',
          rimInt: 1.3,
        },
        daylight: {
          bg: '#87ceeb',
          hemiColor: '#f0f9ff',
          hemiGround: '#64748b',
          hemiInt: 2.1,
          keyColor: '#fff7ed',
          keyInt: 2.8,
          rimColor: '#7dd3fc',
          rimInt: 1.0,
        },
        white: {
          bg: '#e5e7eb',
          hemiColor: '#ffffff',
          hemiGround: '#9ca3af',
          hemiInt: 2.3,
          keyColor: '#ffffff',
          keyInt: 2.4,
          rimColor: '#cbd5e1',
          rimInt: 0.9,
        },
        neutral: {
          bg: '#4b5563',
          hemiColor: '#f3f4f6',
          hemiGround: '#374151',
          hemiInt: 1.7,
          keyColor: '#ffffff',
          keyInt: 2.2,
          rimColor: '#93c5fd',
          rimInt: 1.0,
        },
        sunset: {
          bg: '#3b1518',
          hemiColor: '#fed7aa',
          hemiGround: '#451a1d',
          hemiInt: 1.4,
          keyColor: '#fb923c',
          keyInt: 2.6,
          rimColor: '#f43f5e',
          rimInt: 1.6,
        },
        neon: {
          bg: '#16082b',
          hemiColor: '#e879f9',
          hemiGround: '#1e1b4b',
          hemiInt: 1.2,
          keyColor: '#38bdf8',
          keyInt: 2.3,
          rimColor: '#f472b6',
          rimInt: 1.9,
        },
        emerald: {
          bg: '#06241b',
          hemiColor: '#a7f3d0',
          hemiGround: '#064e3b',
          hemiInt: 1.4,
          keyColor: '#6ee7b7',
          keyInt: 2.2,
          rimColor: '#22d3ee',
          rimInt: 1.35,
        },
      };

      const cfg = presets[lightPreset];
      sc.background = new THREE.Color(cfg.bg);
      l.hemi.color.set(cfg.hemiColor);
      l.hemi.groundColor.set(cfg.hemiGround);
      l.hemi.intensity = cfg.hemiInt;
      l.key.color.set(cfg.keyColor);
      l.key.intensity = cfg.keyInt;
      l.rim.color.set(cfg.rimColor);
      l.rim.intensity = cfg.rimInt;
    }, [lightPreset]);

    return (
      <div
        className="viewport-wrap"
        ref={mountRef}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            setDragOverObj(true);
          }
        }}
        onDragLeave={() => setDragOverObj(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverObj(false);
          const f = Array.from(e.dataTransfer.files || []).find((x) =>
            x.name.toLowerCase().endsWith('.obj')
          );
          if (f && onDropObjFile) {
            onDropObjFile(f);
          }
        }}
      >
        {dragOverObj && (
          <div
            style={{
              position: 'absolute',
              inset: 12,
              border: '2px dashed var(--accent)',
              borderRadius: 12,
              background: 'rgba(56, 189, 248, 0.14)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              zIndex: 30,
              pointerEvents: 'none',
              fontSize: 15,
              fontWeight: 700,
              color: '#bae6fd',
            }}
          >
            Thả file .obj vào đây để xem 3D + Hiệu ứng & Mod Skin
          </div>
        )}
        {/* Top-left HUD Telemetry */}
        <div className="hud-overlay-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontWeight: 700, fontSize: 14, color: '#f8fafc' }}>{title}</span>
            <span className="badge badge-cyan" style={{ fontFamily: 'monospace' }}>
              {modelId}
            </span>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 11, color: 'var(--text-dim)' }}>
            {activeBodyConditionName && (
              <span>
                Trạng thái: <strong style={{ color: '#fcd34d' }}>{activeBodyConditionName}</strong>
              </span>
            )}
            <span>Effects: <strong style={{ color: '#7dd3fc' }}>{effectHandles.length}</strong></span>
            {meshStats && (
              <span>
                {meshStats.triangles.toLocaleString()} tris · {meshStats.vertices.toLocaleString()} verts
              </span>
            )}
            <span>{fps} FPS</span>
          </div>
          <div style={{ fontSize: 10, color: 'rgba(148, 163, 184, 0.8)' }}>
            WASD / QE (+Shift): Di chuyển 3D · Chuột trái: Xoay · Chuột phải: Pan
          </div>
          {firePhase !== 'idle' && (
            <div style={{ fontSize: 11, color: '#fcd34d', fontWeight: 600 }}>
              Mô phỏng bắn: {firePhase === 'fire' ? '1. Khai hỏa (Fire)' : firePhase === 'bullet' ? '2. Đang bay (Bullet + Trail)' : '3. Phát nổ (Hit)'}
            </div>
          )}
        </div>

        {/* Loading Spinner Overlay */}
        {loadingMsg && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(6, 10, 19, 0.55)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              pointerEvents: 'none',
              zIndex: 20,
            }}
          >
            <div className="card" style={{ padding: '12px 18px', borderColor: 'var(--accent)' }}>
              {loadingMsg}
            </div>
          </div>
        )}

        {/* Bottom Floating Controls */}
        <div className="hud-overlay-bottom">
          <button
            className="btn btn-sm"
            onClick={() => setPlaying((p) => !p)}
            title={playing ? 'Tạm dừng' : 'Phát'}
          >
            {playing ? <Pause size={13} /> : <Play size={13} />}
          </button>

          <select
            className="btn btn-sm"
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            title="Tốc độ"
          >
            <option value={0.25}>0.25x</option>
            <option value={0.5}>0.5x</option>
            <option value={1}>1.0x</option>
            <option value={1.5}>1.5x</option>
            <option value={2}>2.0x</option>
          </select>

          {hasWeaponSequence && (
            <button
              className="btn btn-sm btn-amber"
              onClick={onTriggerFireSequence}
              disabled={firePhase !== 'idle'}
              title="Mô phỏng chuỗi: Khai hỏa → Đạn/Tên lửa bay → Phát nổ"
            >
              <Rocket size={13} /> Bắn thử
            </button>
          )}

          <button
            className={`btn btn-sm ${windMotion ? 'btn-primary' : ''}`}
            onClick={() => setWindMotion((w) => !w)}
            title="Giả lập luồng gió cho vệt khói / tia lửa"
          >
            <Wind size={13} /> Trail
          </button>

          <button
            className={`btn btn-sm ${bloomEnabled ? 'btn-primary' : ''}`}
            onClick={() => setBloomEnabled((b) => !b)}
            title="Hiệu ứng phát sáng Bloom"
          >
            <Sparkles size={13} /> Bloom
          </button>

          {bloomEnabled && (
            <input
              type="range"
              min={0}
              max={1.8}
              step={0.05}
              value={bloomStrength}
              onChange={(e) => setBloomStrength(Number(e.target.value))}
              style={{ width: 62, accentColor: '#38bdf8' }}
              title={`Bloom: ${bloomStrength.toFixed(2)}`}
            />
          )}

          <button
            className={`btn btn-sm ${wireframe ? 'btn-primary' : ''}`}
            onClick={() => setWireframe((w) => !w)}
            title="Lưới Wireframe"
          >
            <Box size={13} />
          </button>

          <button
            className={`btn btn-sm ${showGrid ? 'btn-primary' : ''}`}
            onClick={() => setShowGrid((g) => !g)}
            title="Hiện/ẩn mặt sàn"
          >
            <Grid size={13} />
          </button>

          <label
            className="btn btn-sm"
            style={{ gap: 4, padding: '2px 6px' }}
            title="Chọn preset ánh sáng & nền"
          >
            <Sun size={13} />
            <select
              value={lightPreset}
              onChange={(e) => setLightPreset(e.target.value as LightPreset)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'inherit',
                fontSize: 11,
                fontWeight: 500,
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              {LIGHT_PRESETS.map((p) => (
                <option key={p.id} value={p.id} style={{ background: '#0f172a', color: '#e2e8f0' }}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <button
            className={`btn btn-sm ${!soundMuted ? 'btn-primary' : ''}`}
            onClick={onToggleSoundMute}
            title={soundMuted ? 'Bật âm thanh .wav' : 'Tắt âm thanh .wav'}
          >
            {soundMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>

          <button className="btn btn-sm" onClick={fitCamera} title="Đưa camera về tâm">
            <RotateCcw size={13} />
          </button>

          <button
            className="btn btn-sm btn-emerald"
            onClick={() => {
              if (rendererRef.current) {
                const a = document.createElement('a');
                a.href = rendererRef.current.domElement.toDataURL('image/png');
                a.download = `phidoi-${modelId}.png`;
                a.click();
              }
            }}
            title="Chụp ảnh PNG"
          >
            <Camera size={13} />
          </button>
        </div>
      </div>
    );
  }
);
