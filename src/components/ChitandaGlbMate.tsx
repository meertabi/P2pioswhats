import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from 'react';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  DEFAULT_BUDDY_POSE,
  type BadgeMode,
  type BuddyMateHandle,
  type BuddyPose,
} from '../types/buddy.ts';

export interface GlbModelReport {
  url: string;
  meshCount: number;
  boneCount: number;
  totalClips: number;
  animatedClips: string[];
  staticPoseClips: string[];
  usableMorphTargets: string[];
  ignoredDummyMorphTargets: number;
}

export interface ChitandaGlbMateProps {
  modelUrl?: string;
  paused?: boolean;
  onReady?: (report: GlbModelReport) => void;
  onFallbackRequired?: (reason: string) => void;
  className?: string;
}

const DEFAULT_GLB_URL = '/buddy/Chibi_catgirl.glb';
const CACHE_STORAGE_NAME = 'p2p-buddy-glb-v1';

const glbCache = new Map<string, Promise<GLTF>>();

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

async function fetchGlbBufferWithCache(url: string): Promise<ArrayBuffer> {
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_STORAGE_NAME);
      const cached = await cache.match(url);
      if (cached && cached.ok) {
        return await cached.arrayBuffer();
      }
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${url}`);
      }
      await cache.put(url, res.clone());
      return await res.arrayBuffer();
    } catch {
      // Fallback to standard fetch if Cache API is blocked in private mode / WebView
    }
  }
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return await res.arrayBuffer();
}

function loadGlbCached(url: string): Promise<GLTF> {
  THREE.Cache.enabled = true;
  const existing = glbCache.get(url);
  if (existing) return existing;

  const promise = (async () => {
    const loader = new GLTFLoader();
    try {
      const buffer = await fetchGlbBufferWithCache(url);
      return await new Promise<GLTF>((resolve, reject) => {
        loader.parse(buffer, '', resolve, reject);
      });
    } catch (err) {
      glbCache.delete(url);
      throw err;
    }
  })();

  glbCache.set(url, promise);
  return promise;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 60);
    g.addColorStop(0, 'rgba(10, 16, 26, 0.85)');
    g.addColorStop(0.55, 'rgba(10, 16, 26, 0.35)');
    g.addColorStop(1, 'rgba(10, 16, 26, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

type ClipBucket =
  | 'idle'
  | 'walk'
  | 'run'
  | 'jump'
  | 'sit'
  | 'sleep'
  | 'wave'
  | 'drag'
  | 'curious';

function classifyAnimationClip(name: string): ClipBucket | null {
  const n = name.toLowerCase();
  if (/walk|stroll/.test(n)) return 'walk';
  if (/run|sprint|dash/.test(n)) return 'run';
  if (/sleep|nap|lie/.test(n)) return 'sleep';
  if (/sit|ledge|chair/.test(n)) return 'sit';
  if (/jump|hop|leap/.test(n)) return 'jump';
  if (/wave|greet|hello/.test(n)) return 'wave';
  if (/drag|fluster|hold/.test(n)) return 'drag';
  if (/curious|tilt|look/.test(n)) return 'curious';
  if (/idle|stand|breath/.test(n)) return 'idle';
  return null;
}

interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
  kind: 'blinkL' | 'blinkR' | 'blink' | 'happy' | 'surprised' | 'mouthOpen';
}

function classifyMorphTarget(name: string): MorphBinding['kind'] | null {
  if (!name || /^v_none/i.test(name)) return null;
  const n = name.toLowerCase();
  if (/blink.*l|wink.*l|eye.*close.*l/.test(n)) return 'blinkL';
  if (/blink.*r|wink.*r|eye.*close.*r/.test(n)) return 'blinkR';
  if (/blink|eye.*close/.test(n)) return 'blink';
  if (/happy|smile|joy|laugh/.test(n)) return 'happy';
  if (/surpris|shock|wow|fluster/.test(n)) return 'surprised';
  if (/^(aa|a|oh|ou|mouth_open|open)$/.test(n) || /mouth.*open|yawn/.test(n)) return 'mouthOpen';
  return null;
}

interface CalibratedBone {
  bone: THREE.Bone;
  restLocalQ: THREE.Quaternion;
  restWorldQInv: THREE.Quaternion;
  restWorldQ: THREE.Quaternion;
}

interface RigSkeleton {
  hip?: CalibratedBone;
  spineLow?: CalibratedBone;
  spineMid?: CalibratedBone;
  chest?: CalibratedBone;
  neck?: CalibratedBone;
  head?: CalibratedBone;
  shoulderL?: CalibratedBone;
  upperArmL?: CalibratedBone;
  forearmL?: CalibratedBone;
  handL?: CalibratedBone;
  shoulderR?: CalibratedBone;
  upperArmR?: CalibratedBone;
  forearmR?: CalibratedBone;
  handR?: CalibratedBone;
  thighL?: CalibratedBone;
  shinL?: CalibratedBone;
  footL?: CalibratedBone;
  thighR?: CalibratedBone;
  shinR?: CalibratedBone;
  footR?: CalibratedBone;
  eyeL?: CalibratedBone;
  eyeR?: CalibratedBone;
  hairL: CalibratedBone[];
  hairR: CalibratedBone[];
}

// Reusable scratch math objects (zero GC churn inside render loop)
const _box = new THREE.Box3();
const _meshBox = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _eyesCenter = new THREE.Vector3();
const _skinCenter = new THREE.Vector3();

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vTarget = new THREE.Vector3();
const _axisX = new THREE.Vector3(1, 0, 0);
const _axisY = new THREE.Vector3(0, 1, 0);
const _axisZ = new THREE.Vector3(0, 0, 1);

const _qWorld = new THREE.Quaternion();
const _qParentWorld = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qLocal = new THREE.Quaternion();
const _qStep = new THREE.Quaternion();

function alignBoneSegment(
  rootObj: THREE.Object3D,
  bone: THREE.Bone | undefined,
  childBone: THREE.Bone | undefined,
  desiredWorldDir: THREE.Vector3
) {
  if (!bone || !childBone || !bone.parent) return;
  rootObj.updateMatrixWorld(true);
  bone.getWorldPosition(_vA);
  childBone.getWorldPosition(_vB);
  _vDir.subVectors(_vB, _vA);
  if (_vDir.lengthSq() < 1e-8) return;
  _vDir.normalize();
  _vTarget.copy(desiredWorldDir).normalize();
  _qDelta.setFromUnitVectors(_vDir, _vTarget);
  bone.getWorldQuaternion(_qWorld);
  bone.parent.getWorldQuaternion(_qParentWorld);
  _qWorld.premultiply(_qDelta);
  bone.quaternion.copy(_qParentWorld.invert().multiply(_qWorld)).normalize();
  rootObj.updateMatrixWorld(true);
}

function captureCalibratedBone(bone: THREE.Bone | undefined): CalibratedBone | undefined {
  if (!bone) return undefined;
  const restLocalQ = bone.quaternion.clone();
  const restWorldQ = new THREE.Quaternion();
  bone.getWorldQuaternion(restWorldQ);
  const restWorldQInv = restWorldQ.clone().invert();
  return { bone, restLocalQ, restWorldQ, restWorldQInv };
}

function applyCharacterRotation(
  cb: CalibratedBone | undefined,
  pitchFwdX: number,
  yawY: number,
  rollRightZ: number
) {
  if (!cb) return;
  _qDelta.identity();
  if (Math.abs(yawY) > 1e-4) {
    _qStep.setFromAxisAngle(_axisY, yawY);
    _qDelta.multiply(_qStep);
  }
  if (Math.abs(pitchFwdX) > 1e-4) {
    _qStep.setFromAxisAngle(_axisX, pitchFwdX);
    _qDelta.multiply(_qStep);
  }
  if (Math.abs(rollRightZ) > 1e-4) {
    _qStep.setFromAxisAngle(_axisZ, rollRightZ);
    _qDelta.multiply(_qStep);
  }
  _qLocal
    .copy(cb.restWorldQInv)
    .multiply(_qDelta)
    .multiply(cb.restWorldQ);
  cb.bone.quaternion.copy(cb.restLocalQ).multiply(_qLocal);
}

/**
 * Lazy-loaded Three.js + GLTFLoader 3D Companion renderer for `/buddy/Chibi_catgirl.glb`.
 * Drives natural procedural skeletal animation across all 45 Rigify deform + hair bones,
 * supports blinking, eye-tracking, hair physics, reduced rendering when hidden/idle, and reactive badges.
 */
export const ChitandaGlbMate = forwardRef<BuddyMateHandle, ChitandaGlbMateProps>(
  function ChitandaGlbMate(
    { modelUrl = DEFAULT_GLB_URL, paused = false, onReady, onFallbackRequired, className = '' },
    ref
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const badgeSparksRef = useRef<HTMLDivElement | null>(null);
    const badgeQuestionRef = useRef<HTMLDivElement | null>(null);
    const badgeMusicRef = useRef<HTMLDivElement | null>(null);
    const badgeStarRef = useRef<HTMLDivElement | null>(null);
    const badgeAlertRef = useRef<HTMLDivElement | null>(null);
    const badgeHeartRef = useRef<HTMLDivElement | null>(null);
    const badgeZzzRef = useRef<HTMLDivElement | null>(null);
    const badgeAngryRef = useRef<HTMLDivElement | null>(null);
    const badgeTearRef = useRef<HTMLDivElement | null>(null);
    const badgeBlushRef = useRef<HTMLDivElement | null>(null);

    const poseRef = useRef<BuddyPose>({ ...DEFAULT_BUDDY_POSE });
    const behaviorRef = useRef<string>('idle');
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const dirtyRef = useRef(true);
    const lastBadgeRef = useRef<BadgeMode>('none');
    const onReadyRef = useRef(onReady);
    onReadyRef.current = onReady;
    const onFallbackRef = useRef(onFallbackRequired);
    onFallbackRef.current = onFallbackRequired;

    const syncBadges = (badgeMode: BadgeMode) => {
      if (lastBadgeRef.current === badgeMode) return;
      lastBadgeRef.current = badgeMode;
      const map: Record<Exclude<BadgeMode, 'none'>, React.RefObject<HTMLDivElement | null>> = {
        sparks: badgeSparksRef,
        question: badgeQuestionRef,
        music: badgeMusicRef,
        star: badgeStarRef,
        alert: badgeAlertRef,
        heart: badgeHeartRef,
        zzz: badgeZzzRef,
        angry: badgeAngryRef,
        tear: badgeTearRef,
        blush: badgeBlushRef,
      };
      (Object.keys(map) as Array<Exclude<BadgeMode, 'none'>>).forEach((k) => {
        const el = map[k].current;
        if (el) el.style.opacity = badgeMode === k ? '1' : '0';
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        applyPose(pose: BuddyPose, badgeMode: BadgeMode = 'none', behavior?: string) {
          poseRef.current = pose;
          if (behavior) behaviorRef.current = behavior;
          dirtyRef.current = true;
          syncBadges(badgeMode);
        },
      }),
      []
    );

    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      let disposed = false;
      let frameId = 0;
      let renderer: THREE.WebGLRenderer | null = null;
      let envRT: THREE.WebGLRenderTarget | null = null;
      let shadowGeo: THREE.PlaneGeometry | null = null;
      let shadowMat: THREE.MeshBasicMaterial | null = null;
      let shadowTex: THREE.CanvasTexture | null = null;

      const isSoftwareGl = detectSoftwareWebGL();

      try {
        renderer = new THREE.WebGLRenderer({
          alpha: true,
          premultipliedAlpha: false,
          antialias: !isSoftwareGl,
          powerPreference: 'high-performance',
        });
      } catch {
        onFallbackRef.current?.('webgl_init_failed');
        return;
      }

      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;
      renderer.setClearColor(0x000000, 0);
      const maxDpr = typeof window !== 'undefined' && window.innerWidth < 640 ? 1.25 : 1.5;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, maxDpr));
      renderer.shadowMap.enabled = false;
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.pointerEvents = 'none';
      container.innerHTML = '';
      container.appendChild(renderer.domElement);

      const handleContextLost = (ev: Event) => {
        ev.preventDefault();
        disposed = true;
        window.cancelAnimationFrame(frameId);
        window.clearTimeout(frameId);
        onFallbackRef.current?.('webgl_context_lost');
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);

      const scene = new THREE.Scene();

      const pmremGenerator = new THREE.PMREMGenerator(renderer);
      try {
        envRT = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
        scene.environment = envRT.texture;
      } finally {
        pmremGenerator.dispose();
      }

      const hemi = new THREE.HemisphereLight(0xfff9f5, 0xc7d2e8, 0.92);
      scene.add(hemi);
      const key = new THREE.DirectionalLight(0xfff4e8, 1.25);
      key.position.set(2.2, 3.8, 3.2);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0xd9e6ff, 0.65);
      rim.position.set(-2.4, 2.5, -2.5);
      scene.add(rim);

      const camera = new THREE.PerspectiveCamera(27, 120 / 156, 0.1, 30);
      camera.position.set(0, 0.86, 4.15);
      camera.lookAt(0, 0.76, 0);

      const updateSize = () => {
        if (!renderer || !container) return;
        const rect = container.getBoundingClientRect();
        const w = Math.max(64, Math.round(rect.width || 120));
        const h = Math.max(80, Math.round(rect.height || 156));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        dirtyRef.current = true;
      };
      updateSize();

      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : null;
      ro?.observe(container);

      shadowTex = createContactShadowTexture();
      shadowGeo = new THREE.PlaneGeometry(1.05, 0.72);
      shadowMat = new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.34,
      });
      const shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
      shadowMesh.rotation.x = -Math.PI / 2;
      shadowMesh.position.set(0, 0.006, 0);
      scene.add(shadowMesh);

      const actorRoot = new THREE.Group();
      scene.add(actorRoot);

      let mixer: THREE.AnimationMixer | null = null;
      let activeAction: THREE.AnimationAction | null = null;
      const bucketActions = new Map<ClipBucket, THREE.AnimationAction>();
      const morphBindings: MorphBinding[] = [];
      let rig: RigSkeleton | null = null;
      let hasDynamicClip = false;
      let lastAppliedBehavior = '';
      let smoothYaw = 0;

      // Smoothed hair physics momentum state
      let hairSwingX = 0;
      let hairFlareZ = 0;

      const afterDraw = (cb: () => void) => {
        if (!renderer || disposed) return;
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (!gl || typeof gl.fenceSync !== 'function') {
          frameId = window.setTimeout(cb, 70);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 70);
          }
        };
        frameId = window.setTimeout(poll, 5);
      };

      const switchActionForBehavior = (behavior: string) => {
        if (!hasDynamicClip || (!activeAction && bucketActions.size === 0)) return;
        let bucket: ClipBucket = 'idle';
        if (behavior === 'walk' || behavior === 'approachComposer' || behavior === 'edgePeek') {
          bucket = 'walk';
        } else if (behavior === 'run') {
          bucket = 'run';
        } else if (behavior === 'jump' || behavior === 'hopDown') {
          bucket = 'jump';
        } else if (behavior === 'sit' || behavior === 'ledgeSit') {
          bucket = 'sit';
        } else if (behavior === 'sleep') {
          bucket = 'sleep';
        } else if (behavior === 'wave') {
          bucket = 'wave';
        } else if (behavior === 'drag') {
          bucket = 'drag';
        } else if (behavior === 'curious') {
          bucket = 'curious';
        }

        const nextAction =
          bucketActions.get(bucket) ||
          (bucket === 'run' ? bucketActions.get('walk') : undefined) ||
          bucketActions.get('idle');

        if (nextAction && nextAction !== activeAction) {
          nextAction.reset().play();
          if (activeAction) {
            activeAction.crossFadeTo(nextAction, 0.25, true);
          }
          activeAction = nextAction;
        }
      };

      const applyProceduralSkeleton = (pose: BuddyPose, behavior: string, dt: number) => {
        if (!rig || hasDynamicClip) return;
        const t = pose.windTime;
        const breathe = Math.sin(t * 2.5);
        const expr = pose.expression;

        // 1. Hip, Spine, Chest, Neck, Head
        let hipPitch = 0;
        let hipDropY = 0;
        let spinePitch = breathe * 0.025;
        let spineRoll = 0;
        let spineYaw = 0;
        let headPitch = pose.headNod * 0.032 + breathe * 0.015;
        let headRoll = -pose.headTilt * 1.15;
        let headYaw = pose.pupilX * 0.24;

        // Legs (in character space: -pitchX raises leg forward, +kneeX bends shin back)
        let thighLPitch = -pose.legL;
        let thighLRoll = 0.04;
        let kneeLBend = Math.max(0, pose.kneeL);
        let footLPitch = pose.footL;

        let thighRPitch = -pose.legR;
        let thighRRoll = -0.04;
        let kneeRBend = Math.max(0, pose.kneeR);
        let footRPitch = pose.footR;

        // Arms (-pitchX swings forward, +Z raises Left outward, -Z raises Right outward)
        let shLRoll = 0;
        let armLPitch = -pose.armL;
        let armLRoll = pose.armFlareL;
        let armLYaw = 0;
        let forearmLPitch = Math.min(0, pose.elbowL);
        let forearmLRoll = 0;

        let shRRoll = 0;
        let armRPitch = -pose.armR;
        let armRRoll = -pose.armFlareR;
        let armRYaw = 0;
        let forearmRPitch = Math.min(0, pose.elbowR);
        let forearmRRoll = 0;

        // Behavior overrides
        if (pose.sleepingPose || behavior === 'sleep') {
          hipPitch = 0.35;
          hipDropY = -0.32;
          spinePitch = 0.65 + breathe * 0.035;
          headPitch = 0.42 + breathe * 0.02;
          headRoll = 0.28;
          thighLPitch = -1.25;
          kneeLBend = 1.65;
          thighRPitch = -1.25;
          kneeRBend = 1.65;
          armLPitch = -0.95;
          armLRoll = -0.22;
          forearmLPitch = -1.15;
          armRPitch = -0.95;
          armRRoll = 0.22;
          forearmRPitch = -1.15;
        } else if (pose.sittingPose || behavior === 'ledgeSit' || behavior === 'sit') {
          hipDropY = behavior === 'sit' ? -0.34 : -0.14;
          thighLPitch = -1.36 + (behavior === 'ledgeSit' ? Math.sin(t * 4.2) * 0.08 : 0);
          thighRPitch = -1.36 - (behavior === 'ledgeSit' ? Math.sin(t * 4.2) * 0.08 : 0);
          thighLRoll = 0.08;
          thighRRoll = -0.08;
          kneeLBend = 1.32 + pose.kneeL * 0.45;
          kneeRBend = 1.32 + Math.abs(pose.kneeR) * 0.45;
          footLPitch = 0.22;
          footRPitch = 0.22;
          spinePitch = 0.06 + breathe * 0.025;
          if (!pose.claspedHands) {
            armLPitch = -0.22;
            armLRoll = 0.12 + pose.armFlareL * 0.4;
            forearmLPitch = -0.45;
            armRPitch = -0.22;
            armRRoll = -0.12 - pose.armFlareR * 0.4;
            forearmRPitch = -0.45;
          }
        } else if (behavior === 'walk' || behavior === 'run' || behavior === 'approachComposer' || behavior === 'edgePeek') {
          const isFast = behavior === 'run' || behavior === 'approachComposer';
          spinePitch = (isFast ? 0.16 : 0.07) + Math.abs(pose.legL) * 0.05;
          spineYaw = pose.legL * 0.16;
          hipDropY = -Math.abs(pose.legL) * (isFast ? 0.06 : 0.03);
          thighLRoll = 0.02;
          thighRRoll = -0.02;
          armLRoll = 0.05;
          armRRoll = -0.05;
        }

        // Emotional & affectionate expressions
        if (expr === 'love' || expr === 'pet' || expr === 'blush' || expr === 'flirt') {
          const sway = Math.sin(t * 2.8);
          spineRoll += sway * 0.06;
          headRoll += sway * 0.09 + 0.12;
          headPitch -= 0.05;
          if (expr === 'flirt') {
            // Cute shy hand near cheek & gentle wave/finger pose
            armRPitch = -0.95;
            armRRoll = -0.45;
            forearmRPitch = -1.65;
            forearmRRoll = 0.25;
            armLPitch = -0.28;
            armLRoll = -0.14;
            forearmLPitch = -0.42;
          } else {
            pose = { ...pose, claspedHands: true };
          }
        } else if (expr === 'sad' || expr === 'cry') {
          const sob = expr === 'cry' ? Math.sin(t * 16) * 0.035 : 0;
          spinePitch += 0.22 + sob;
          headPitch += 0.28 + Math.sin(t * 3.2) * 0.03;
          headRoll += Math.sin(t * 2.1) * 0.06;
          shLRoll = -0.12;
          shRRoll = 0.12;
          if (expr === 'cry') {
            // Hands raised up slightly near face/eyes in crying gesture
            armLPitch = -1.05;
            armLRoll = -0.18;
            forearmLPitch = -1.58;
            forearmLRoll = -0.18;
            armRPitch = -1.05;
            armRRoll = 0.18;
            forearmRPitch = -1.58;
            forearmRRoll = 0.18;
          } else {
            armLPitch = -0.15;
            forearmLPitch = -0.35;
            armRPitch = -0.15;
            forearmRPitch = -0.35;
          }
        } else if (expr === 'angry' || expr === 'pout') {
          const huff = Math.sin(t * 9) * 0.04;
          spinePitch -= 0.06;
          headPitch += 0.14;
          headYaw += Math.sin(t * 6.5) * (expr === 'angry' ? 0.14 : 0.06);
          headRoll += expr === 'pout' ? -0.16 : 0;
          shLRoll = 0.08;
          shRRoll = -0.08;
          // Hands on hips / akimbo pout stance
          armLPitch = 0.12;
          armLRoll = 0.58 + huff * 0.4;
          forearmLPitch = -0.95;
          forearmLRoll = -0.78;
          armRPitch = 0.12;
          armRRoll = -0.58 - huff * 0.4;
          forearmRPitch = -0.95;
          forearmRRoll = 0.78;
        }

        // Clasped hands near chest (affectionate / excited / happy / curious)
        if (pose.claspedHands && !pose.sleepingPose && behavior !== 'drag') {
          const gentlePulse = Math.sin(t * 4.5) * 0.04;
          armLPitch = -0.58 - gentlePulse;
          armLRoll = -0.24;
          armLYaw = -0.18;
          forearmLPitch = -1.25;
          forearmLRoll = -0.32;

          armRPitch = -0.58 - gentlePulse;
          armRRoll = 0.24;
          armRYaw = 0.18;
          forearmRPitch = -1.25;
          forearmRRoll = 0.32;
        } else if (behavior === 'wave' && pose.armFlareR > 0.5) {
          // Cheerful raised arm wave + gentle sway on other arm
          armRPitch = -0.35;
          armRRoll = -(2.05 + Math.sin(t * 9.5) * 0.28);
          forearmRPitch = -0.45 - Math.sin(t * 9.5) * 0.25;
          armLPitch = -0.12;
          armLRoll = 0.12;
          forearmLPitch = -0.25;
        }

        // Apply calibrated transforms cleanly
        if (rig.hip) {
          rig.hip.bone.position.y = hipDropY;
          applyCharacterRotation(rig.hip, hipPitch, 0, 0);
        }
        applyCharacterRotation(rig.spineLow, spinePitch * 0.35, spineYaw * 0.4, spineRoll * 0.4);
        applyCharacterRotation(rig.spineMid, spinePitch * 0.35, spineYaw * 0.4, spineRoll * 0.4);
        applyCharacterRotation(rig.chest, spinePitch * 0.3, spineYaw * 0.2, spineRoll * 0.2);
        applyCharacterRotation(rig.neck, headPitch * 0.35, headYaw * 0.35, headRoll * 0.35);
        applyCharacterRotation(rig.head, headPitch * 0.65, headYaw * 0.65, headRoll * 0.65);

        applyCharacterRotation(rig.shoulderL, 0, 0, shLRoll);
        applyCharacterRotation(rig.upperArmL, armLPitch, armLYaw, armLRoll);
        applyCharacterRotation(rig.forearmL, forearmLPitch, 0, forearmLRoll);
        applyCharacterRotation(rig.handL, 0.08, 0, 0);

        applyCharacterRotation(rig.shoulderR, 0, 0, shRRoll);
        applyCharacterRotation(rig.upperArmR, armRPitch, armRYaw, armRRoll);
        applyCharacterRotation(rig.forearmR, forearmRPitch, 0, forearmRRoll);
        applyCharacterRotation(rig.handR, 0.08, 0, 0);

        applyCharacterRotation(rig.thighL, thighLPitch, 0, thighLRoll);
        applyCharacterRotation(rig.shinL, kneeLBend, 0, 0);
        applyCharacterRotation(rig.footL, footLPitch, 0, 0);

        applyCharacterRotation(rig.thighR, thighRPitch, 0, thighRRoll);
        applyCharacterRotation(rig.shinR, kneeRBend, 0, 0);
        applyCharacterRotation(rig.footR, footRPitch, 0, 0);

        // Eyes: subtle gaze tracking + snappy anime blink squash
        if (rig.eyeL) {
          applyCharacterRotation(rig.eyeL, pose.pupilY * 0.08, pose.pupilX * 0.14, 0);
          rig.eyeL.bone.scale.set(1, Math.max(0.14, 1 - pose.blinkL * 0.86), 1);
        }
        if (rig.eyeR) {
          applyCharacterRotation(rig.eyeR, pose.pupilY * 0.08, pose.pupilX * 0.14, 0);
          rig.eyeR.bone.scale.set(1, Math.max(0.14, 1 - pose.blinkR * 0.86), 1);
        }

        // Secondary hair physics along multi-segment Hair.L / Hair.R chains
        const speedMag = Math.min(1, Math.hypot(pose.velX, pose.velY) / 180);
        const targetSwing = Math.max(-0.35, Math.min(0.35, pose.velY * 0.0014)) + speedMag * 0.18;
        const targetFlare = Math.max(-0.4, Math.min(0.4, -pose.velX * 0.0018));
        const smoothK = Math.min(1, dt * 8.5);
        hairSwingX += (targetSwing - hairSwingX) * smoothK;
        hairFlareZ += (targetFlare - hairFlareZ) * smoothK;

        rig.hairL.forEach((hb, idx) => {
          const wave = Math.sin(t * (3.1 + speedMag * 4.5) - idx * 0.55);
          const amp = 0.035 + idx * 0.022 + speedMag * 0.075;
          applyCharacterRotation(
            hb,
            hairSwingX * (0.3 + idx * 0.14) + wave * amp * 0.6,
            0,
            Math.max(0, hairFlareZ) * (0.25 + idx * 0.15) + Math.abs(wave) * amp * 0.45 + 0.03
          );
        });
        rig.hairR.forEach((hb, idx) => {
          const wave = Math.sin(t * (3.1 + speedMag * 4.5) - idx * 0.55 + 0.4);
          const amp = 0.035 + idx * 0.022 + speedMag * 0.075;
          applyCharacterRotation(
            hb,
            hairSwingX * (0.3 + idx * 0.14) + wave * amp * 0.6,
            0,
            Math.min(0, hairFlareZ) * (0.25 + idx * 0.15) - Math.abs(wave) * amp * 0.45 - 0.03
          );
        });
      };

      let lastTs = performance.now();

      const tick = (ts?: number) => {
        if (disposed || !renderer) return;

        if (pausedRef.current || document.hidden) {
          lastTs = performance.now();
          frameId = window.setTimeout(() => tick(), 300);
          return;
        }

        const now = typeof ts === 'number' ? ts : performance.now();
        const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
        lastTs = now;

        const pose = poseRef.current;
        const behavior = behaviorRef.current;

        if (behavior !== lastAppliedBehavior) {
          lastAppliedBehavior = behavior;
          switchActionForBehavior(behavior);
          dirtyRef.current = true;
        }

        if (mixer && hasDynamicClip) {
          mixer.update(dt);
        } else {
          applyProceduralSkeleton(pose, behavior, dt);
        }

        const targetYaw = pose.turnRatio * 1.35;
        const yawDiff = targetYaw - smoothYaw;
        smoothYaw += yawDiff * Math.min(1, dt * 10);

        actorRoot.position.set(
          pose.offsetX * 0.005,
          -pose.offsetY * 0.0052,
          0
        );
        actorRoot.rotation.set(
          pose.headNod * 0.01,
          smoothYaw,
          -(pose.dragTilt + pose.bodyLean * 0.24),
          'YXZ'
        );
        actorRoot.scale.set(pose.squashX, pose.squashY, pose.squashX);

        if (shadowMat) {
          shadowMat.opacity = pose.shadowOpacity;
          shadowMesh.scale.set(pose.shadowScale, pose.shadowScale, 1);
          shadowMesh.position.x = actorRoot.position.x;
        }

        if (morphBindings.length > 0) {
          for (const mb of morphBindings) {
            const influences = mb.mesh.morphTargetInfluences;
            if (!influences) continue;
            let val = 0;
            if (mb.kind === 'blinkL') val = pose.blinkL;
            else if (mb.kind === 'blinkR') val = pose.blinkR;
            else if (mb.kind === 'blink') val = Math.max(pose.blinkL, pose.blinkR);
            else if (mb.kind === 'happy') {
              val =
                pose.expression === 'happy' ||
                pose.expression === 'love' ||
                pose.expression === 'flirt' ||
                pose.expression === 'excited' ||
                pose.expression === 'pet'
                  ? 1
                  : 0;
            } else if (mb.kind === 'surprised') {
              val = pose.expression === 'curious' || pose.expression === 'flustered' ? 1 : 0;
            } else if (mb.kind === 'mouthOpen') {
              val = pose.expression === 'yawn' || pose.expression === 'excited' ? 0.75 : 0;
            }
            influences[mb.index] = val;
          }
        }

        renderer.render(scene, camera);

        if (isSoftwareGl) {
          afterDraw(() => tick());
        } else {
          frameId = window.requestAnimationFrame(tick);
        }
      };

      loadGlbCached(modelUrl)
        .then((gltf) => {
          if (disposed || !renderer) return;

          const model = SkeletonUtils.clone(gltf.scene);

          const nodesToRemove: THREE.Object3D[] = [];
          model.traverse((obj) => {
            if ((obj as THREE.Camera).isCamera || (obj as THREE.Light).isLight) {
              nodesToRemove.push(obj);
            }
          });
          nodesToRemove.forEach((n) => n.parent?.remove(n));

          let meshCount = 0;
          let boneCount = 0;
          let ignoredDummyMorphTargets = 0;
          const usableMorphTargetsSet = new Set<string>();
          const maxAniso = renderer.capabilities.getMaxAnisotropy();

          let hasEyesBox = false;
          _eyesCenter.set(0, 0, 0);
          let hasSkinBox = false;
          _skinCenter.set(0, 0, 0);

          const bonesByName = new Map<string, THREE.Bone>();

          model.traverse((obj) => {
            if ((obj as THREE.Bone).isBone) {
              boneCount += 1;
              bonesByName.set(obj.name, obj as THREE.Bone);
            }
            if ((obj as THREE.Mesh).isMesh) {
              meshCount += 1;
              const mesh = obj as THREE.Mesh;
              mesh.frustumCulled = false;

              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              const targetAniso = window.innerWidth < 640 ? Math.min(4, maxAniso) : maxAniso;
              mats.forEach((mat) => {
                if (!mat) return;
                const anyMat = mat as THREE.MeshStandardMaterial & { map?: THREE.Texture | null };
                if (anyMat.map) {
                  anyMat.map.colorSpace = THREE.SRGBColorSpace;
                  anyMat.map.anisotropy = targetAniso;
                }
              });

              const dict = mesh.morphTargetDictionary;
              if (dict) {
                Object.entries(dict).forEach(([tName, tIdx]) => {
                  if (/^v_none/i.test(tName)) {
                    ignoredDummyMorphTargets += 1;
                    return;
                  }
                  const kind = classifyMorphTarget(tName);
                  if (kind) {
                    usableMorphTargetsSet.add(tName);
                    morphBindings.push({ mesh, index: tIdx, kind });
                  }
                });
              }
            }
          });

          const clips = gltf.animations || [];
          const animatedClips: string[] = [];
          const staticPoseClips: string[] = [];
          if (clips.length > 0) {
            mixer = new THREE.AnimationMixer(model);
            clips.forEach((clip) => {
              if (clip.duration > 0.05) {
                animatedClips.push(clip.name);
                const bucket = classifyAnimationClip(clip.name);
                if (bucket && !bucketActions.has(bucket)) {
                  const act = mixer!.clipAction(clip);
                  act.loop = THREE.LoopRepeat;
                  bucketActions.set(bucket, act);
                }
              } else {
                staticPoseClips.push(clip.name);
              }
            });

            hasDynamicClip = animatedClips.length > 0;
            if (hasDynamicClip) {
              const startAction =
                bucketActions.get('idle') ||
                Array.from(bucketActions.values())[0] ||
                mixer.clipAction(clips.find((c) => c.duration > 0.05)!);
              startAction.play();
              activeAction = startAction;
              mixer.update(0);
            }
          }

          actorRoot.add(model);
          model.updateMatrixWorld(true);

          let orientPivot: THREE.Group = actorRoot;

          _box.makeEmpty();
          model.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const mesh = obj as THREE.Mesh;
              _meshBox.setFromObject(mesh);
              if (!_meshBox.isEmpty()) {
                _box.union(_meshBox);
                const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
                const matNames = mats.map((m) => m?.name?.toLowerCase() || '').join(' ');
                if (matNames.includes('eyes')) {
                  _meshBox.getCenter(_eyesCenter);
                  hasEyesBox = true;
                } else if (matNames.includes('skin') || matNames.includes('body')) {
                  _meshBox.getCenter(_skinCenter);
                  hasSkinBox = true;
                }
              }
            }
          });

          if (!_box.isEmpty()) {
            _box.getSize(_size);
            _box.getCenter(_center);

            const targetHeight = 1.54;
            const scale = targetHeight / Math.max(0.001, _size.y);
            model.scale.multiplyScalar(scale);

            model.position.set(
              -_center.x * scale,
              -_box.min.y * scale,
              -_center.z * scale
            );

            if (hasEyesBox && hasSkinBox) {
              const dx = _eyesCenter.x - _skinCenter.x;
              const dz = _eyesCenter.z - _skinCenter.z;
              if (Math.hypot(dx, dz) > 0.001) {
                const currentFacingYaw = Math.atan2(dx, dz);
                const pivot = new THREE.Group();
                actorRoot.remove(model);
                pivot.add(model);
                pivot.rotation.y = -currentFacingYaw;
                actorRoot.add(pivot);
                orientPivot = pivot;
              }
            }
          }

          orientPivot.updateMatrixWorld(true);

          // Calibrate asymmetric rest arms from T-pose into natural symmetric relaxed posture
          if (!hasDynamicClip) {
            const uL = bonesByName.get('DEF-upper_arm.L_0217');
            const fL = bonesByName.get('DEF-forearm.L_0219');
            const hL = bonesByName.get('DEF-hand.L_0221');
            alignBoneSegment(orientPivot, uL, fL, new THREE.Vector3(0.32, -0.94, 0.06));
            alignBoneSegment(orientPivot, fL, hL, new THREE.Vector3(0.16, -0.96, 0.22));

            const uR = bonesByName.get('DEF-upper_arm.R_06');
            const fR = bonesByName.get('DEF-forearm.R_0336');
            const hR = bonesByName.get('DEF-hand.R_0338');
            alignBoneSegment(orientPivot, uR, fR, new THREE.Vector3(-0.32, -0.94, 0.06));
            alignBoneSegment(orientPivot, fR, hR, new THREE.Vector3(-0.16, -0.96, 0.22));

            orientPivot.updateMatrixWorld(true);

            const cap = (name: string) => captureCalibratedBone(bonesByName.get(name));
            const hairLNames = [
              'Hair.L_026',
              'Hair.L.001_027',
              'Hair.L.002_028',
              'Hair.L.003_029',
              'Hair.L.004_030',
              'Hair.L.005_031',
            ];
            const hairRNames = [
              'Hair.R_020',
              'Hair.R.001_021',
              'Hair.R.002_022',
              'Hair.R.003_023',
              'Hair.R.004_024',
              'Hair.R.005_025',
            ];

            rig = {
              hip: cap('DEF-spine_013'),
              spineLow: cap('DEF-spine.001_014'),
              spineMid: cap('DEF-spine.002_015'),
              chest: cap('DEF-spine.003_016'),
              neck: cap('DEF-spine.004_017'),
              head: cap('DEF-spine.006_019') || cap('DEF-spine.005_018'),
              shoulderL: cap('DEF-shoulder.L_0205'),
              upperArmL: cap('DEF-upper_arm.L_0217'),
              forearmL: cap('DEF-forearm.L_0219'),
              handL: cap('DEF-hand.L_0221'),
              shoulderR: cap('DEF-shoulder.R_0329'),
              upperArmR: cap('DEF-upper_arm.R_06'),
              forearmR: cap('DEF-forearm.R_0336'),
              handR: cap('DEF-hand.R_0338'),
              thighL: cap('DEF-thigh.L_089'),
              shinL: cap('DEF-shin.L_091'),
              footL: cap('DEF-foot.L_093'),
              thighR: cap('DEF-thigh.R_0114'),
              shinR: cap('DEF-shin.R_0116'),
              footR: cap('DEF-foot.R_0118'),
              eyeL: cap('DEF-eye.L_0148'),
              eyeR: cap('DEF-eye.R_0153'),
              hairL: hairLNames.map(cap).filter((x): x is CalibratedBone => Boolean(x)),
              hairR: hairRNames.map(cap).filter((x): x is CalibratedBone => Boolean(x)),
            };
          }

          dirtyRef.current = true;
          renderer.render(scene, camera);
          if (!pausedRef.current) {
            tick();
          }

          onReadyRef.current?.({
            url: modelUrl,
            meshCount,
            boneCount,
            totalClips: clips.length,
            animatedClips,
            staticPoseClips,
            usableMorphTargets: Array.from(usableMorphTargetsSet),
            ignoredDummyMorphTargets,
          });
        })
        .catch((err) => {
          if (disposed) return;
          const msg = err instanceof Error ? err.message : 'glb_load_failed';
          onFallbackRef.current?.(msg);
        });

      return () => {
        disposed = true;
        window.cancelAnimationFrame(frameId);
        window.clearTimeout(frameId);
        ro?.disconnect();
        mixer?.stopAllAction();
        if (renderer) {
          renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
          renderer.dispose();
        }
        envRT?.dispose();
        shadowGeo?.dispose();
        shadowMat?.dispose();
        shadowTex?.dispose();
        if (container) container.innerHTML = '';
      };
    }, [modelUrl]);

    return (
      <div className={`relative w-full h-full pointer-events-none select-none overflow-visible ${className}`}>
        <div ref={mountRef} className="w-full h-full pointer-events-none" />

        {/* Anime expression & emotional overlays */}
        <div
          ref={badgeSparksRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[6%] right-[6%] w-[24%] h-[20%]"
        >
          <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
            <g stroke="#241c1f" strokeWidth="2.2" fill="#ffe766" strokeLinejoin="round">
              <polygon points="10,20 26,4 31,9 14,24" />
              <polygon points="21,29 44,18 47,25 23,34" />
              <polygon points="24,41 48,40 48,47 23,46" />
            </g>
          </svg>
        </div>

        <div
          ref={badgeQuestionRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[5%] right-[10%] w-[16%] h-[18%]"
        >
          <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
            <text
              x="20"
              y="38"
              textAnchor="middle"
              fontSize="36"
              fontWeight="900"
              fill="#6a60d6"
              stroke="#ffffff"
              strokeWidth="4"
              paintOrder="stroke"
            >
              ?
            </text>
          </svg>
        </div>

        <div
          ref={badgeMusicRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[7%] right-[10%] w-[16%] h-[18%]"
        >
          <svg viewBox="0 0 40 50" className="w-full h-full overflow-visible">
            <text
              x="20"
              y="36"
              textAnchor="middle"
              fontSize="32"
              fontWeight="900"
              fill="#b04be6"
              stroke="#ffffff"
              strokeWidth="4"
              paintOrder="stroke"
            >
              ♪
            </text>
          </svg>
        </div>

        <div
          ref={badgeStarRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[5%] right-[8%] w-[18%] h-[18%]"
        >
          <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
            <polygon
              points="22,4 27,16 40,17 30,25 33,38 22,31 11,38 14,25 4,17 17,16"
              fill="#ffe055"
              stroke="#4a3110"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <div
          ref={badgeAlertRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[4%] right-[8%] w-[18%] h-[18%]"
        >
          <svg viewBox="0 0 44 44" className="w-full h-full overflow-visible">
            <text
              x="22"
              y="34"
              textAnchor="middle"
              fontSize="30"
              fontWeight="900"
              fill="#e63b4b"
              stroke="#ffffff"
              strokeWidth="4"
              paintOrder="stroke"
            >
              !?
            </text>
          </svg>
        </div>

        <div
          ref={badgeHeartRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[6%] left-[8%] w-[24%] h-[22%]"
        >
          <svg viewBox="0 0 54 54" className="w-full h-full overflow-visible">
            <path
              d="M27 42 C13 32 7 23 7 15.5 C7 9.2 12 5 17.8 5 C22 5 25.2 7.6 27 10.8 C28.8 7.6 32 5 36.2 5 C42 5 47 9.2 47 15.5 C47 23 41 32 27 42 Z"
              fill="#ff5c93"
              stroke="#6b1f3b"
              strokeWidth="2.4"
            />
          </svg>
        </div>

        <div
          ref={badgeBlushRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[8%] left-[10%] w-[24%] h-[20%]"
        >
          <svg viewBox="0 0 60 50" className="w-full h-full overflow-visible">
            <ellipse cx="18" cy="26" rx="11" ry="6" fill="rgba(255,105,155,0.75)" />
            <path d="M40 16 L43 10 L46 16 L52 19 L46 22 L43 28 L40 22 L34 19 Z" fill="#ff94b8" />
          </svg>
        </div>

        <div
          ref={badgeAngryRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[6%] right-[10%] w-[20%] h-[20%]"
        >
          <svg viewBox="0 0 50 50" className="w-full h-full overflow-visible">
            <g stroke="#e63547" strokeWidth="4" strokeLinecap="round" fill="none">
              <path d="M12 19 Q21 21 19 10" />
              <path d="M38 19 Q29 21 31 10" />
              <path d="M12 31 Q21 29 19 40" />
              <path d="M38 31 Q29 29 31 40" />
            </g>
          </svg>
        </div>

        <div
          ref={badgeTearRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[26%] left-[12%] w-[18%] h-[18%]"
        >
          <svg viewBox="0 0 40 44" className="w-full h-full overflow-visible">
            <path
              d="M20 4 C20 4 32 19 32 27 C32 34 26.6 39 20 39 C13.4 39 8 34 8 27 C8 19 20 4 20 4 Z"
              fill="#60c5ff"
              stroke="#1d5f8a"
              strokeWidth="2.4"
            />
            <ellipse cx="16" cy="25" rx="2.5" ry="4" fill="#ffffff" opacity="0.7" />
          </svg>
        </div>

        <div
          ref={badgeZzzRef}
          style={{ opacity: 0, transition: 'opacity 140ms ease' }}
          className="pointer-events-none absolute top-[18%] right-[8%] w-[24%] h-[22%]"
        >
          <svg viewBox="0 0 60 55" className="w-full h-full overflow-visible">
            <text
              x="16"
              y="40"
              fontSize="18"
              fontWeight="900"
              fill="#7c87e6"
              stroke="#ffffff"
              strokeWidth="3.5"
              paintOrder="stroke"
            >
              Z
            </text>
            <text
              x="31"
              y="26"
              fontSize="22"
              fontWeight="900"
              fill="#6a75d6"
              stroke="#ffffff"
              strokeWidth="3.5"
              paintOrder="stroke"
            >
              Z
            </text>
          </svg>
        </div>
      </div>
    );
  }
);

export default ChitandaGlbMate;
