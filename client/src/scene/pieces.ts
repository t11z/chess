import * as THREE from 'three';
import type { PieceSymbol, Square } from 'chess.js';
import type { Color as Side } from '@chess/shared';
import { squareToWorld } from './coords.js';
import { COLORS, makePieceMaterial, radialTexture, sideColor, type RimMaterial } from './materials.js';
import type { Assets } from './assets.js';

export type BoardCell = { type: PieceSymbol; color: Side } | null;

interface Tween {
  from: THREE.Vector3;
  to: THREE.Vector3;
  t: number;
  dur: number;
  arc: number;
  delay: number;
  done?: () => void;
}

interface Piece {
  mesh: THREE.Mesh;
  mat: RimMaterial;
  type: PieceSymbol;
  color: Side;
  square: Square;
  tween: Tween | null;
  /** Scale animation: materialise (in) or dissolve (out). */
  fade: { dir: 1 | -1; t: number; dur: number; delay: number; done?: () => void } | null;
  glow: number;
  glowTarget: number;
  dragging: boolean;
  dropped: boolean;
}

interface Burst {
  points: THREE.Points;
  vel: Float32Array;
  life: number;
  age: number;
}

const ORDER: PieceSymbol[] = ['q', 'r', 'b', 'n', 'p'];

export class PieceLayer {
  readonly group = new THREE.Group();
  private pieces: Piece[] = [];
  private trophies: Record<Side, THREE.Mesh[]> = { w: [], b: [] };
  private trophyMats: Record<Side, RimMaterial[]> = { w: [], b: [] };
  private bursts: Burst[] = [];
  private particleTex = radialTexture(64);
  private checkSquare: Square | null = null;
  private hoverSquare: Square | null = null;
  private selectedSquare: Square | null = null;
  motion = true;

  constructor(private assets: Assets, private quality: 'high' | 'medium' | 'low') {}

  /** Meshes for raycasting; each carries userData.square. */
  meshes(): THREE.Object3D[] {
    return this.pieces.filter((p) => !p.fade || p.fade.dir > 0).map((p) => p.mesh);
  }

  /**
   * Brings the pieces in line with `board` (chess.js board(): rank 8 first).
   * Pieces that moved slide or hop, captured ones dissolve, new ones materialise.
   */
  sync(board: BoardCell[][], animate: boolean): void {
    const desired: { sq: Square; type: PieceSymbol; color: Side }[] = [];
    board.forEach((row, ri) =>
      row.forEach((cell, fi) => {
        if (cell) desired.push({ sq: `${'abcdefgh'[fi]}${8 - ri}` as Square, type: cell.type, color: cell.color });
      }),
    );
    const live = this.pieces.filter((p) => !p.fade || p.fade.dir > 0);
    const unmatched = new Set(live);
    const assign = new Map<Piece, Square>();
    const open: typeof desired = [];

    for (const d of desired) {
      const p = live.find((x) => unmatched.has(x) && x.square === d.sq && x.type === d.type && x.color === d.color);
      if (p) {
        unmatched.delete(p);
        assign.set(p, d.sq);
      } else open.push(d);
    }
    // Greedy nearest match for pieces that moved.
    const pairs: { p: Piece; d: (typeof desired)[number]; dist: number }[] = [];
    for (const d of open) {
      for (const p of unmatched) {
        if (p.type !== d.type || p.color !== d.color) continue;
        const a = squareToWorld(p.square);
        const b = squareToWorld(d.sq);
        pairs.push({ p, d, dist: Math.hypot(a.x - b.x, a.z - b.z) });
      }
    }
    pairs.sort((x, y) => x.dist - y.dist);
    const filled = new Set<(typeof desired)[number]>();
    for (const { p, d } of pairs) {
      if (!unmatched.has(p) || filled.has(d)) continue;
      unmatched.delete(p);
      filled.add(d);
      assign.set(p, d.sq);
    }
    const created = open.filter((d) => !filled.has(d));

    let maxDur = 0;
    for (const [p, sq] of assign) {
      const dur = this.moveTo(p, sq, animate);
      maxDur = Math.max(maxDur, dur);
    }
    const removed = [...unmatched];
    for (const d of created) {
      // A promotion: let the pawn walk onto the square first.
      const pawn = animate ? removed.find((r) => r.type === 'p' && r.color === d.color && near(r.square, d.sq)) : undefined;
      let delay = 0;
      if (pawn) {
        removed.splice(removed.indexOf(pawn), 1);
        delay = this.moveTo(pawn, d.sq, true);
        this.dissolve(pawn, delay, false);
      }
      this.create(d.type, d.color, d.sq, animate, delay);
    }
    for (const p of removed) this.dissolve(p, animate ? maxDur * 0.7 : 0, animate);
    this.applyHighlights();
  }

  /** Captured pieces as small trophies beside the board. `byW` are pieces White has taken. */
  setTrophies(byW: PieceSymbol[], byB: PieceSymbol[], animate: boolean): void {
    this.layoutTrophies('w', sortPieces(byW), animate);
    this.layoutTrophies('b', sortPieces(byB), animate);
  }

  setCheck(sq: Square | null): void {
    this.checkSquare = sq;
    this.applyHighlights();
  }

  setHover(sq: Square | null): void {
    if (sq === this.hoverSquare) return;
    this.hoverSquare = sq;
    this.applyHighlights();
  }

  setSelected(sq: Square | null): void {
    this.selectedSquare = sq;
    this.applyHighlights();
  }

  /** Flash all pieces of one side, used for the mate pulse. */
  flash(side: Side, amount = 1.4): void {
    for (const p of this.pieces) if (p.color === side) p.glow = Math.max(p.glow, amount);
  }

  beginDrag(sq: Square): boolean {
    const p = this.at(sq);
    if (!p) return false;
    p.dragging = true;
    p.tween = null;
    return true;
  }

  dragTo(sq: Square, point: THREE.Vector3): void {
    const p = this.at(sq);
    if (!p || !p.dragging) return;
    const target = new THREE.Vector3(point.x, 0.42, point.z);
    p.mesh.position.lerp(target, this.motion ? 0.55 : 1);
  }

  /** Ends a drag. When the drop was not a legal move the piece slides back; otherwise the next sync places it. */
  endDrag(sq: Square, accepted: boolean): void {
    const p = this.at(sq);
    if (!p) return;
    p.dragging = false;
    p.dropped = true;
    if (!accepted) this.moveTo(p, p.square, true);
  }

  update(dt: number, t: number): void {
    for (const p of this.pieces) {
      if (p.tween) this.stepTween(p, dt);
      if (p.fade) this.stepFade(p, dt);
      // Glow: selection and hover glow are steady, check pulses.
      let target = p.glowTarget;
      if (this.checkSquare && p.square === this.checkSquare && p.type === 'k') target = 0.9 + 0.6 * Math.sin(t * 6);
      p.glow += (target - p.glow) * Math.min(1, dt * 7);
      p.mat.userData.rim.glow.value = Math.max(0, p.glow);
    }
    this.pieces = this.pieces.filter((p) => p.mesh.parent);
    for (const side of ['w', 'b'] as Side[]) {
      this.trophies[side].forEach((m, i) => {
        const base = m.userData.baseY as number;
        m.position.y = base + Math.sin(t * 0.9 + i * 0.7) * 0.05 * (this.motion ? 1 : 0);
        m.rotation.y += dt * 0.25 * (this.motion ? 1 : 0);
        const s = m.userData.scale as number;
        const cur = m.scale.x;
        m.scale.setScalar(cur + (s - cur) * Math.min(1, dt * 6));
      });
    }
    for (const b of this.bursts) {
      b.age += dt;
      const pos = b.points.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < pos.count; i++) {
        b.vel[i * 3 + 1] -= dt * 0.6;
        pos.setXYZ(i, pos.getX(i) + b.vel[i * 3] * dt, pos.getY(i) + b.vel[i * 3 + 1] * dt, pos.getZ(i) + b.vel[i * 3 + 2] * dt);
      }
      pos.needsUpdate = true;
      (b.points.material as THREE.PointsMaterial).opacity = Math.max(0, 1 - b.age / b.life);
    }
    for (const b of this.bursts.filter((x) => x.age >= x.life)) {
      this.group.remove(b.points);
      b.points.geometry.dispose();
      (b.points.material as THREE.Material).dispose();
    }
    this.bursts = this.bursts.filter((x) => x.age < x.life);
  }

  private at(sq: Square): Piece | undefined {
    return this.pieces.find((p) => p.square === sq && (!p.fade || p.fade.dir > 0));
  }

  private applyHighlights(): void {
    for (const p of this.pieces) {
      let g = 0;
      if (p.square === this.hoverSquare) g = 0.35;
      if (p.square === this.selectedSquare) g = 0.75;
      p.glowTarget = g;
      const isCheck = this.checkSquare === p.square && p.type === 'k';
      p.mat.userData.rim.glowColor.value.copy(isCheck ? COLORS.alert : sideColor(p.color));
    }
  }

  private create(type: PieceSymbol, color: Side, sq: Square, animate: boolean, delay = 0): Piece {
    const asset = this.assets.pieces[type];
    const mat = makePieceMaterial(color, asset.maps, this.quality);
    const mesh = new THREE.Mesh(asset.geometry, mat);
    mesh.castShadow = this.quality !== 'low';
    if (type === 'n') mesh.rotation.y = color === 'w' ? Math.PI : 0;
    const { x, z } = squareToWorld(sq);
    mesh.position.set(x, 0, z);
    mesh.userData.square = sq;
    const p: Piece = { mesh, mat, type, color, square: sq, tween: null, fade: null, glow: 0, glowTarget: 0, dragging: false, dropped: false };
    if (animate) {
      mesh.scale.setScalar(0.001);
      p.fade = { dir: 1, t: 0, dur: 0.45, delay };
      p.glow = 2.2;
    }
    this.group.add(mesh);
    this.pieces.push(p);
    return p;
  }

  /** Starts a move to `sq`; returns its duration in seconds. */
  private moveTo(p: Piece, sq: Square, animate: boolean): number {
    p.square = sq;
    p.mesh.userData.square = sq;
    const { x, z } = squareToWorld(sq);
    const to = new THREE.Vector3(x, 0, z);
    if (p.dragging) return 0;
    const from = p.mesh.position.clone();
    const dist = Math.hypot(from.x - to.x, from.z - to.z);
    if (!animate || dist < 0.001) {
      if (dist >= 0.001 || from.y !== 0) p.mesh.position.copy(to);
      p.tween = null;
      p.dropped = false;
      return 0;
    }
    const quick = p.dropped || !this.motion;
    p.dropped = false;
    const dur = quick ? 0.14 : 0.3 + Math.min(0.25, dist * 0.035);
    const arc = quick ? 0 : p.type === 'n' ? 0.55 : 0.12 + dist * 0.05;
    p.tween = { from, to, t: 0, dur, arc, delay: 0 };
    return dur;
  }

  private stepTween(p: Piece, dt: number): void {
    const tw = p.tween!;
    if (tw.delay > 0) {
      tw.delay -= dt;
      return;
    }
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    const e = easeInOut(tw.t);
    p.mesh.position.lerpVectors(tw.from, tw.to, e);
    p.mesh.position.y = tw.from.y * (1 - e) + Math.sin(Math.PI * tw.t) * tw.arc;
    if (tw.t >= 1) {
      p.mesh.position.copy(tw.to);
      p.tween = null;
      tw.done?.();
    }
  }

  private dissolve(p: Piece, delay: number, burst: boolean): void {
    p.fade = {
      dir: -1,
      t: 0,
      dur: 0.42,
      delay,
      done: () => {
        this.group.remove(p.mesh);
        p.mat.dispose();
      },
    };
    if (burst) {
      // Emit the light burst when the piece starts to fade.
      const sq = p.square;
      const color = sideColor(p.color);
      setTimeout(() => this.emitBurst(sq, color), Math.max(0, delay * 1000));
    }
  }

  private stepFade(p: Piece, dt: number): void {
    const f = p.fade!;
    if (f.delay > 0) {
      f.delay -= dt;
      return;
    }
    f.t = Math.min(1, f.t + dt / f.dur);
    if (f.dir > 0) {
      const e = easeOutBack(f.t);
      p.mesh.scale.setScalar(Math.max(0.001, e));
    } else {
      p.glow = 2.5 * f.t;
      p.mesh.scale.setScalar(Math.max(0.001, 1 - easeInOut(f.t)));
      p.mesh.position.y += dt * 0.6;
    }
    if (f.t >= 1) {
      p.fade = null;
      if (f.dir > 0) p.mesh.scale.setScalar(1);
      f.done?.();
    }
  }

  private emitBurst(sq: Square, color: THREE.Color): void {
    if (!this.motion) return;
    const n = this.quality === 'low' ? 24 : 56;
    const { x, z } = squareToWorld(sq);
    const pos = new Float32Array(n * 3);
    const vel = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos.set([x + (Math.random() - 0.5) * 0.3, 0.2 + Math.random() * 0.6, z + (Math.random() - 0.5) * 0.3], i * 3);
      const a = Math.random() * Math.PI * 2;
      const s = 0.4 + Math.random() * 1.2;
      vel.set([Math.cos(a) * s, 0.5 + Math.random() * 1.4, Math.sin(a) * s], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      map: this.particleTex,
      color: color.clone().multiplyScalar(1.8),
      size: 0.16,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const points = new THREE.Points(geo, mat);
    this.group.add(points);
    this.bursts.push({ points, vel, life: 1.1, age: 0 });
  }

  private layoutTrophies(by: Side, types: PieceSymbol[], animate: boolean): void {
    // Pieces White has taken (black ones) float on White's right, and vice versa.
    const victim: Side = by === 'w' ? 'b' : 'w';
    const list = this.trophies[by];
    const mats = this.trophyMats[by];
    while (list.length > types.length) {
      const m = list.pop()!;
      this.group.remove(m);
      mats.pop()?.dispose();
    }
    types.forEach((type, i) => {
      let m = list[i];
      if (m && m.userData.type !== type) {
        this.group.remove(m);
        mats[i]?.dispose();
        m = undefined as unknown as THREE.Mesh;
      }
      if (!m) {
        const asset = this.assets.pieces[type];
        const mat = makePieceMaterial(victim, asset.maps, this.quality);
        mat.userData.rim.strength.value *= 1.4;
        m = new THREE.Mesh(asset.geometry, mat);
        m.userData.type = type;
        m.scale.setScalar(animate ? 0.001 : 0.46);
        list[i] = m;
        mats[i] = mat;
        this.group.add(m);
      }
      const col = Math.floor(i / 8);
      const row = i % 8;
      const side = by === 'w' ? 1 : -1;
      m.position.x = side * (6.15 + col * 0.5);
      m.position.z = side * (3.5 - row * 0.62);
      m.userData.baseY = -0.25;
      m.userData.scale = 0.46;
    });
  }
}

function near(a: Square, b: Square): boolean {
  const pa = squareToWorld(a);
  const pb = squareToWorld(b);
  return Math.abs(pa.x - pb.x) <= 1.01 && Math.abs(pa.z - pb.z) <= 1.01;
}

function sortPieces(list: PieceSymbol[]): PieceSymbol[] {
  return [...list].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
}

function easeInOut(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
