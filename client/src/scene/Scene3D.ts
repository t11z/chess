import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import type { Square } from 'chess.js';
import type { Color as Side } from '@chess/shared';
import { Board, type Markers } from './board.js';
import { Environment } from './environment.js';
import { PieceLayer } from './pieces.js';
import { worldToSquare } from './coords.js';
import { COLORS } from './materials.js';
import type { Assets } from './assets.js';
import type { Quality as QualitySetting } from '../settings.js';
import { isCoarsePointer, prefersReducedMotion } from '../util/dom.js';

export type Quality = 'high' | 'medium' | 'low';
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}
export type ViewMode = 'player' | 'top' | 'home';
interface CamState {
  theta: number;
  phi: number;
  zoom: number;
}

export interface ScenePointerEvent {
  type: 'down' | 'move' | 'up' | 'cancel';
  /** Square under the pointer (piece hit first, then the board surface). */
  square: Square | null;
  /** Point on the drag plane, for moving a lifted piece. */
  point: THREE.Vector3 | null;
  x: number;
  y: number;
  pointerType: string;
}

const PHI: Record<ViewMode, number> = { player: 0.74, top: 0.015, home: 0.98 };
/** Box the camera keeps in view: board slab plus piece height. */
const FIT_POINTS = (() => {
  const pts: THREE.Vector3[] = [];
  for (const x of [-5.35, 5.35]) for (const z of [-5.35, 5.35]) for (const y of [-0.9, 1.25]) pts.push(new THREE.Vector3(x, y, z));
  return pts;
})();
/**
 * Portrait phones: frame only the playing field (coordinates included) so the
 * squares stay large enough to tap; the slab edge may run off the sides.
 */
const FIT_POINTS_TIGHT = (() => {
  const pts: THREE.Vector3[] = [];
  for (const x of [-4.55, 4.55]) for (const z of [-4.6, 4.6]) for (const y of [-0.05, 1.15]) pts.push(new THREE.Vector3(x, y, z));
  return pts;
})();
/** Steeper player view for narrow screens. */
const PHI_PLAYER_NARROW = 0.5;

export function resolveQuality(setting: QualitySetting): Quality {
  if (setting !== 'auto') return setting;
  return isCoarsePointer() ? 'medium' : 'high';
}

export class Scene3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly board: Board;
  readonly pieces: PieceLayer;
  readonly env: Environment;
  onPointer: ((e: ScenePointerEvent) => boolean | void) | null = null;
  onHover: ((sq: Square | null) => void) | null = null;

  private controls: OrbitControls;
  private composer: EffectComposer | null = null;
  private renderPass: RenderPass | null = null;
  private bloom: UnrealBloomPass | null = null;
  private keyLight: THREE.DirectionalLight;
  private quality: Quality;
  private autoQuality: boolean;
  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private width = 1;
  private height = 1;
  private raycaster = new THREE.Raycaster();
  private dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.42);
  private gesture: { id: number; consumed: boolean } | null = null;

  // Camera state in spherical terms around the board centre.
  private side: Side = 'w';
  private view: ViewMode = 'home';
  private cam: CamState = { theta: 0, phi: PHI.home, zoom: 1 };
  private camTween: { from: CamState; to: CamState; t: number; dur: number } | null = null;
  private fitDist = 20;
  private userControl = false;
  private attract = true;

  private last = performance.now();
  private elapsed = 0;
  private pulseT = 0;
  private frameTimes: number[] = [];
  private motion = !prefersReducedMotion();

  constructor(private container: HTMLElement, assets: Assets, qualitySetting: QualitySetting) {
    this.quality = resolveQuality(qualitySetting);
    this.autoQuality = qualitySetting === 'auto';
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', alpha: false });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    container.append(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 1500);
    this.scene.background = COLORS.void.clone();

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.32;
    pmrem.dispose();

    this.keyLight = new THREE.DirectionalLight(new THREE.Color('#dfe9ff'), 2.4);
    this.keyLight.position.set(-6, 13, 7);
    this.keyLight.shadow.camera.left = -7;
    this.keyLight.shadow.camera.right = 7;
    this.keyLight.shadow.camera.top = 7;
    this.keyLight.shadow.camera.bottom = -7;
    this.keyLight.shadow.camera.near = 2;
    this.keyLight.shadow.camera.far = 40;
    this.keyLight.shadow.bias = -0.0004;
    this.keyLight.shadow.normalBias = 0.02;
    this.scene.add(this.keyLight);
    const warm = new THREE.DirectionalLight(COLORS.tintK, 0.55);
    warm.position.set(8, 3, -7);
    const cool = new THREE.DirectionalLight(COLORS.tintO, 0.45);
    cool.position.set(-8, 2.5, 8);
    const under = new THREE.DirectionalLight(new THREE.Color('#9fc3ff'), 0.25);
    under.position.set(-4, -8, -10);
    this.scene.add(warm, cool, under);

    const aniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.board = new Board(assets.board, aniso);
    this.pieces = new PieceLayer(assets, this.quality);
    this.pieces.motion = this.motion;
    this.env = new Environment(assets, this.quality, 1);
    this.scene.add(this.board.group, this.pieces.group, this.env.group);

    // Our pointer handlers must run before OrbitControls sees the event.
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => this.handleDown(e));
    el.addEventListener('pointermove', (e) => this.handleMove(e));
    el.addEventListener('pointerup', (e) => this.handleUp(e, false));
    el.addEventListener('pointercancel', (e) => this.handleUp(e, true));
    el.addEventListener('pointerleave', () => this.onHover?.(null));
    el.addEventListener('contextmenu', (e) => e.preventDefault());

    this.controls = new OrbitControls(this.camera, el);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.7;
    this.controls.minPolarAngle = 0.01;
    this.controls.maxPolarAngle = 1.18;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };
    this.controls.enabled = false;
    this.controls.addEventListener('start', () => {
      this.userControl = true;
      this.camTween = null;
    });
    this.controls.addEventListener('end', () => this.readCamera());

    this.applyQuality();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  get currentQuality(): Quality {
    return this.quality;
  }

  setQualitySetting(setting: QualitySetting): void {
    this.autoQuality = setting === 'auto';
    const q = resolveQuality(setting);
    if (q === this.quality) return;
    this.quality = q;
    this.applyQuality();
  }

  /** Screen space covered by UI; the board is framed inside the rest. */
  setInsets(insets: Insets): void {
    const changed = (Object.keys(insets) as (keyof Insets)[]).some((k) => Math.abs(insets[k] - this.insets[k]) > 0.5);
    if (!changed) return;
    const wasNarrow = this.isNarrow();
    this.insets = { ...insets };
    this.applyViewOffset();
    this.onNarrowChange(wasNarrow);
  }

  setOrientation(side: Side, animate = true): void {
    this.side = side;
    this.env.setSkyFacing(side, !animate || !this.motion);
    this.goTo(this.view, animate);
  }

  get orientation(): Side {
    return this.side;
  }

  setView(view: ViewMode, animate = true): void {
    this.view = view;
    this.attract = view === 'home';
    this.controls.enabled = view !== 'home';
    this.goTo(view, animate);
  }

  get currentView(): ViewMode {
    return this.view;
  }

  setMarkers(m: Markers): void {
    this.board.setMarkers(m);
    this.pieces.setSelected(m.selected ?? null);
    this.pieces.setCheck(m.check ?? null);
  }

  /** One bright pulse through the scene, for mate. */
  pulse(): void {
    this.pulseT = 1;
  }

  /** Renders the board from a fixed beauty angle into a new canvas of the given size. */
  capture(w: number, h: number, insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 }): HTMLCanvasElement {
    const prevPR = this.renderer.getPixelRatio();
    const prevSize = this.renderer.getSize(new THREE.Vector2());
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.composer?.setPixelRatio(1);
    this.composer?.setSize(w, h);

    const cam = this.camera.clone();
    cam.aspect = w / h;
    cam.clearViewOffset();
    applyOffset(cam, w, h, insets);
    const theta = (this.side === 'w' ? 0 : Math.PI) + 0.42;
    const phi = 0.82;
    const dist = fitDistance(cam, theta, phi, w, h, insets, 18) * 1.02;
    placeCamera(cam, theta, phi, dist);
    this.renderWith(cam);

    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0, w, h);

    this.renderer.setPixelRatio(prevPR);
    this.renderer.setSize(prevSize.x, prevSize.y, false);
    this.composer?.setPixelRatio(prevPR);
    this.composer?.setSize(prevSize.x, prevSize.y);
    this.renderWith(this.camera);
    return out;
  }

  /** Square under a client position, for UI that needs it. */
  squareAt(clientX: number, clientY: number): Square | null {
    return this.pick(clientX, clientY).square;
  }

  // ---------------------------------------------------------------- internals

  private goTo(view: ViewMode, animate: boolean): void {
    const theta = this.side === 'w' ? 0 : Math.PI;
    const to = { theta: view === 'home' ? this.cam.theta : theta, phi: this.phiFor(view), zoom: 1 };
    if (view !== 'home') {
      // Take the short way round.
      let d = to.theta - this.cam.theta;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      to.theta = this.cam.theta + d;
    }
    this.userControl = false;
    if (!animate || !this.motion) {
      this.cam = to;
      this.camTween = null;
      this.updateCamera(true);
      return;
    }
    this.camTween = { from: { ...this.cam }, to, t: 0, dur: 1.1 };
  }

  /** Free area narrower than tall (portrait phone): the board gets a steeper, tighter frame. */
  private isNarrow(): boolean {
    const fw = this.width - this.insets.left - this.insets.right;
    const fh = this.height - this.insets.top - this.insets.bottom;
    return fh > 0 && fw / fh < 0.72;
  }

  /** Portrait and landscape use different player angles; keep a running camera move on target. */
  private onNarrowChange(wasNarrow: boolean): void {
    if (this.isNarrow() === wasNarrow || this.view !== 'player') return this.updateCamera(true);
    if (this.camTween) {
      this.camTween.to.phi = this.phiFor(this.view);
      this.updateCamera(true);
    } else this.goTo(this.view, false);
  }

  private phiFor(view: ViewMode): number {
    return view === 'player' && this.isNarrow() ? PHI_PLAYER_NARROW : PHI[view];
  }

  private readCamera(): void {
    const offset = this.camera.position.clone().sub(this.controls.target);
    const s = new THREE.Spherical().setFromVector3(offset);
    this.cam.theta = s.theta;
    this.cam.phi = s.phi;
    this.cam.zoom = s.radius / this.fitDist;
  }

  private updateCamera(refit: boolean): void {
    if (refit) {
      const pts = this.view !== 'home' && this.isNarrow() ? FIT_POINTS_TIGHT : FIT_POINTS;
      this.fitDist = fitDistance(this.camera, this.cam.theta, this.cam.phi, this.width, this.height, this.insets, this.fitDist, pts);
    }
    placeCamera(this.camera, this.cam.theta, this.cam.phi, this.fitDist * this.cam.zoom);
    this.controls.target.set(0, 0, 0);
    this.controls.minDistance = this.fitDist * 0.55;
    this.controls.maxDistance = this.fitDist * 1.7;
  }

  private resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const wasNarrow = this.isNarrow();
    this.width = w;
    this.height = h;
    this.renderer.setSize(w, h, false);
    this.composer?.setSize(w, h);
    this.camera.aspect = w / h;
    this.applyViewOffset();
    this.onNarrowChange(wasNarrow);
  }

  private applyViewOffset(): void {
    applyOffset(this.camera, this.width, this.height, this.insets);
  }

  private applyQuality(): void {
    const dpr = window.devicePixelRatio || 1;
    const pr = this.quality === 'high' ? Math.min(dpr, 2) : this.quality === 'medium' ? Math.min(dpr, 1.75) : Math.min(dpr, 1.25);
    this.renderer.setPixelRatio(pr);
    this.env.setPixelRatio(pr);
    const shadows = this.quality !== 'low';
    this.renderer.shadowMap.enabled = shadows;
    this.keyLight.castShadow = shadows;
    const size = this.quality === 'high' ? 2048 : 1024;
    if (this.keyLight.shadow.mapSize.x !== size) {
      this.keyLight.shadow.mapSize.set(size, size);
      this.keyLight.shadow.map?.dispose();
      this.keyLight.shadow.map = null;
    }
    if (this.quality === 'low') {
      this.composer?.dispose();
      this.composer = null;
      this.bloom = null;
      this.renderPass = null;
    } else if (!this.composer) {
      this.composer = new EffectComposer(this.renderer);
      this.renderPass = new RenderPass(this.scene, this.camera);
      this.composer.addPass(this.renderPass);
      this.bloom = new UnrealBloomPass(new THREE.Vector2(this.width, this.height), 0.62, 0.55, 0.82);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    }
    this.composer?.setPixelRatio(pr);
    this.composer?.setSize(this.width, this.height);
    // Materials must recompile when shadows are toggled.
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.needsUpdate = true;
    });
  }

  private frame(): void {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.elapsed += dt;
    const t = this.elapsed;

    if (this.camTween) {
      const tw = this.camTween;
      tw.t = Math.min(1, tw.t + dt / tw.dur);
      const e = tw.t < 0.5 ? 4 * tw.t ** 3 : 1 - (-2 * tw.t + 2) ** 3 / 2;
      this.cam = {
        theta: tw.from.theta + (tw.to.theta - tw.from.theta) * e,
        phi: tw.from.phi + (tw.to.phi - tw.from.phi) * e,
        zoom: tw.from.zoom + (tw.to.zoom - tw.from.zoom) * e,
      };
      this.updateCamera(true);
      if (tw.t >= 1) this.camTween = null;
    } else if (this.attract && this.motion) {
      this.cam.theta += dt * 0.045;
      this.updateCamera(false);
    } else if (this.controls.enabled && this.userControl) {
      this.controls.update();
    }

    this.env.update(dt, t, this.motion);
    this.board.update(t);
    this.pieces.update(dt, t);

    if (this.pulseT > 0) this.pulseT = Math.max(0, this.pulseT - dt * 0.7);
    const p = this.pulseT * this.pulseT;
    if (this.bloom) this.bloom.strength = 0.62 + p * 1.1;
    this.keyLight.intensity = 2.4 + p * 2;

    this.renderWith(this.camera);
    this.trackPerformance(dt);
  }

  private renderWith(cam: THREE.Camera): void {
    if (this.composer && this.renderPass) {
      this.renderPass.camera = cam;
      this.composer.render();
    } else {
      this.renderer.render(this.scene, cam);
    }
  }

  /** In auto mode, steps the quality down when frames are consistently slow. */
  private trackPerformance(dt: number): void {
    if (!this.autoQuality || this.quality === 'low' || document.hidden) return;
    this.frameTimes.push(dt);
    if (this.frameTimes.length < 150) return;
    const avg = this.frameTimes.reduce((a, b) => a + b, 0) / this.frameTimes.length;
    this.frameTimes = [];
    if (avg > 1 / 36) {
      this.quality = this.quality === 'high' ? 'medium' : 'low';
      this.applyQuality();
    }
  }

  private pick(clientX: number, clientY: number): { square: Square | null; point: THREE.Vector3 | null } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const point = new THREE.Vector3();
    const hitPlane = this.raycaster.ray.intersectPlane(this.dragPlane, point) ? point : null;
    const hits = this.raycaster.intersectObjects(this.pieces.meshes(), false);
    if (hits.length) return { square: hits[0].object.userData.square as Square, point: hitPlane };
    const surf = this.raycaster.intersectObject(this.board.surface, false);
    if (surf.length) return { square: worldToSquare(surf[0].point.x, surf[0].point.z), point: hitPlane };
    return { square: null, point: hitPlane };
  }

  private handleDown(e: PointerEvent): void {
    if (e.button > 0 || this.view === 'home') return;
    const { square, point } = this.pick(e.clientX, e.clientY);
    const consumed = !!this.onPointer?.({ type: 'down', square, point, x: e.clientX, y: e.clientY, pointerType: e.pointerType });
    if (consumed) {
      // Keep OrbitControls out of this gesture.
      this.controls.enabled = false;
      this.renderer.domElement.setPointerCapture(e.pointerId);
    }
    this.gesture = { id: e.pointerId, consumed };
  }

  private handleMove(e: PointerEvent): void {
    if (this.gesture && this.gesture.id === e.pointerId && this.gesture.consumed) {
      const { point } = this.pick(e.clientX, e.clientY);
      const square = point ? worldToSquare(point.x, point.z) : null;
      this.onPointer?.({ type: 'move', square, point, x: e.clientX, y: e.clientY, pointerType: e.pointerType });
      return;
    }
    if (e.pointerType === 'mouse' && !this.gesture && this.view !== 'home') {
      this.onHover?.(this.pick(e.clientX, e.clientY).square);
    }
  }

  private handleUp(e: PointerEvent, cancel: boolean): void {
    const g = this.gesture;
    if (!g || g.id !== e.pointerId) return;
    this.gesture = null;
    if (g.consumed) {
      const { point, square: hit } = this.pick(e.clientX, e.clientY);
      const square = hit ?? (point ? worldToSquare(point.x, point.z) : null);
      this.onPointer?.({ type: cancel ? 'cancel' : 'up', square, point, x: e.clientX, y: e.clientY, pointerType: e.pointerType });
      this.controls.enabled = this.view !== 'home';
      if (this.renderer.domElement.hasPointerCapture(e.pointerId)) this.renderer.domElement.releasePointerCapture(e.pointerId);
    }
  }
}

function placeCamera(cam: THREE.PerspectiveCamera, theta: number, phi: number, dist: number): void {
  const s = Math.sin(phi);
  cam.position.set(dist * s * Math.sin(theta), dist * Math.cos(phi), dist * s * Math.cos(theta));
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld(true);
}

/** Shifts the projection so the board centre sits in the middle of the free area. */
function applyOffset(cam: THREE.PerspectiveCamera, w: number, h: number, ins: Insets): void {
  const freeW = Math.max(1, w - ins.left - ins.right);
  const freeH = Math.max(1, h - ins.top - ins.bottom);
  const cx = ins.left + freeW / 2;
  const cy = ins.top + freeH / 2;
  cam.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);
  cam.updateProjectionMatrix();
}

/** Smallest distance at which the board box fits into the free area (binary search). */
function fitDistance(cam: THREE.PerspectiveCamera, theta: number, phi: number, w: number, h: number, ins: Insets, guess: number, points: THREE.Vector3[] = FIT_POINTS): number {
  const margin = Math.min(w, h) * 0.03;
  const left = ins.left + margin;
  const right = w - ins.right - margin;
  const top = ins.top + margin;
  const bottom = h - ins.bottom - margin;
  if (right - left < 40 || bottom - top < 40) return guess;
  const v = new THREE.Vector3();
  const fits = (d: number) => {
    placeCamera(cam, theta, phi, d);
    for (const p of points) {
      v.copy(p).project(cam);
      const px = ((v.x + 1) / 2) * w;
      const py = ((1 - v.y) / 2) * h;
      if (v.z > 1 || px < left || px > right || py < top || py > bottom) return false;
    }
    return true;
  };
  let lo = 6;
  let hi = 140;
  if (!fits(hi)) return hi;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}
