import * as THREE from 'three';
import type { Square } from 'chess.js';
import { FILES, squareToWorld } from './coords.js';
import { COLORS } from './materials.js';
import type { MeshAsset } from './assets.js';

/** Half size of the playable 8x8 area and of the whole top face including the frame. */
const HALF = 4;
const TOP_HALF = 5;

export interface Markers {
  last?: [Square, Square] | null;
  selected?: Square | null;
  targets?: { sq: Square; capture: boolean }[];
  check?: Square | null;
  hover?: Square | null;
}

type MarkerKind = 'last' | 'selected' | 'dot' | 'ring' | 'check' | 'hover';

export class Board {
  readonly group = new THREE.Group();
  /** Flat top face, also used for picking squares. */
  readonly surface: THREE.Mesh;
  private colorCanvas = document.createElement('canvas');
  private colorTex: THREE.CanvasTexture;
  private markerGroup = new THREE.Group();
  private pools = new Map<MarkerKind, THREE.Mesh[]>();
  private used = new Map<MarkerKind, number>();
  private textures: Record<'soft' | 'dot' | 'ring', THREE.CanvasTexture>;
  private hint: THREE.Group | null = null;
  private hintMat: THREE.MeshBasicMaterial;
  private checkMeshes: THREE.Mesh[] = [];
  private coords = true;

  constructor(slab: MeshAsset | null, private anisotropy: number) {
    this.colorCanvas.width = this.colorCanvas.height = 2048;
    this.colorTex = new THREE.CanvasTexture(this.colorCanvas);
    this.colorTex.colorSpace = THREE.SRGBColorSpace;
    this.colorTex.anisotropy = anisotropy;
    this.drawSurface();

    const rough = new THREE.CanvasTexture(drawRoughness());
    rough.anisotropy = anisotropy;
    const topMat = new THREE.MeshPhysicalMaterial({
      map: this.colorTex,
      roughnessMap: rough,
      roughness: 1,
      metalness: 0,
      clearcoat: 0.55,
      clearcoatRoughnessMap: rough,
      clearcoatRoughness: 0.6,
      envMapIntensity: 0.9,
    });
    const top = new THREE.PlaneGeometry(TOP_HALF * 2, TOP_HALF * 2);
    top.rotateX(-Math.PI / 2);
    this.surface = new THREE.Mesh(top, topMat);
    this.surface.receiveShadow = true;
    this.surface.name = 'board-surface';
    this.group.add(this.surface);

    this.group.add(this.buildSlab(slab));
    this.group.add(this.buildEdgeLight());

    this.textures = { soft: softSquareTexture(), dot: dotTexture(), ring: ringTexture() };
    this.markerGroup.position.y = 0.006;
    this.group.add(this.markerGroup);

    this.hintMat = new THREE.MeshBasicMaterial({
      color: COLORS.ink.clone().multiplyScalar(1.6),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
  }

  setCoords(on: boolean): void {
    if (on === this.coords) return;
    this.coords = on;
    this.drawSurface();
    this.colorTex.needsUpdate = true;
  }

  setMarkers(m: Markers): void {
    for (const k of this.pools.keys()) this.used.set(k, 0);
    if (m.last) {
      this.place('last', m.last[0]);
      this.place('last', m.last[1]);
    }
    if (m.hover) this.place('hover', m.hover);
    if (m.selected) this.place('selected', m.selected);
    for (const t of m.targets ?? []) this.place(t.capture ? 'ring' : 'dot', t.sq);
    this.checkMeshes = [];
    if (m.check) this.checkMeshes.push(this.place('check', m.check));
    for (const [kind, pool] of this.pools) {
      const n = this.used.get(kind) ?? 0;
      pool.forEach((mesh, i) => (mesh.visible = i < n));
    }
  }

  /** Arc arrow for hints and the analysis' best move; null removes it. */
  setHint(move: [Square, Square] | null, color: THREE.Color = COLORS.ink): void {
    if (this.hint) {
      this.group.remove(this.hint);
      this.hint.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      this.hint = null;
    }
    if (!move) return;
    const a = squareToWorld(move[0]);
    const b = squareToWorld(move[1]);
    const start = new THREE.Vector3(a.x, 0.08, a.z);
    const end = new THREE.Vector3(b.x, 0.08, b.z);
    const dist = start.distanceTo(end);
    const dir = end.clone().sub(start).normalize();
    const headLen = 0.34;
    const shaftEnd = end.clone().addScaledVector(dir, -headLen * 0.85);
    const mid = start.clone().lerp(shaftEnd, 0.5);
    mid.y += 0.25 + dist * 0.12;
    const curve = new THREE.QuadraticBezierCurve3(start, mid, shaftEnd);
    const g = new THREE.Group();
    this.hintMat.color.copy(color).multiplyScalar(1.6);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.045, 10, false), this.hintMat));
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.15, headLen, 18), this.hintMat);
    const tangent = curve.getTangent(1);
    head.position.copy(shaftEnd).addScaledVector(tangent, headLen / 2);
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
    g.add(head);
    const startDot = new THREE.Mesh(new THREE.SphereGeometry(0.07, 16, 12), this.hintMat);
    startDot.position.copy(start);
    g.add(startDot);
    this.hint = g;
    this.group.add(g);
  }

  /** Animates pulsing markers. */
  update(t: number): void {
    const pulse = 0.55 + 0.45 * Math.sin(t * 5.2);
    for (const m of this.checkMeshes) (m.material as THREE.MeshBasicMaterial).opacity = 0.55 + 0.4 * pulse;
    if (this.hint) this.hintMat.opacity = 0.65 + 0.25 * Math.sin(t * 3);
  }

  private place(kind: MarkerKind, sq: Square): THREE.Mesh {
    let pool = this.pools.get(kind);
    if (!pool) {
      pool = [];
      this.pools.set(kind, pool);
    }
    const i = this.used.get(kind) ?? 0;
    let mesh = pool[i];
    if (!mesh) {
      mesh = this.makeMarker(kind);
      pool.push(mesh);
      this.markerGroup.add(mesh);
    }
    this.used.set(kind, i + 1);
    const { x, z } = squareToWorld(sq);
    mesh.position.set(x, 0, z);
    mesh.visible = true;
    return mesh;
  }

  private makeMarker(kind: MarkerKind): THREE.Mesh {
    const spec: Record<MarkerKind, { tex: 'soft' | 'dot' | 'ring'; color: THREE.Color; size: number; opacity: number; y: number }> = {
      last: { tex: 'soft', color: COLORS.tintO, size: 1, opacity: 0.22, y: 0 },
      hover: { tex: 'soft', color: COLORS.ink, size: 1, opacity: 0.1, y: 0.001 },
      selected: { tex: 'soft', color: COLORS.tintO, size: 1, opacity: 0.5, y: 0.002 },
      dot: { tex: 'dot', color: COLORS.ink, size: 0.42, opacity: 0.75, y: 0.003 },
      ring: { tex: 'ring', color: COLORS.ink, size: 1.02, opacity: 0.7, y: 0.003 },
      check: { tex: 'soft', color: COLORS.alert, size: 1.15, opacity: 0.8, y: 0.004 },
    };
    const s = spec[kind];
    const geo = new THREE.PlaneGeometry(s.size, s.size);
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, s.y, 0);
    const mat = new THREE.MeshBasicMaterial({
      map: this.textures[s.tex],
      color: s.color,
      transparent: true,
      opacity: s.opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 2;
    return mesh;
  }

  private buildSlab(slab: MeshAsset | null): THREE.Object3D {
    if (slab) {
      const geo = slab.geometry.clone();
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      // The Meshy slab's flat plateau spans about 90 % of its width.
      const plateau = (box.max.x - box.min.x) * 0.453;
      const sxz = TOP_HALF / plateau;
      const height = box.max.y - box.min.y;
      const sy = 1.15 / height;
      const cx = (box.max.x + box.min.x) / 2;
      const cz = (box.max.z + box.min.z) / 2;
      geo.translate(-cx, -box.max.y, -cz);
      geo.scale(sxz, sy, sxz);
      geo.translate(0, -0.004, 0);
      const src = slab.material;
      const mat = new THREE.MeshStandardMaterial({
        map: src?.map ?? null,
        normalMap: src?.normalMap ?? null,
        roughnessMap: src?.roughnessMap ?? null,
        color: new THREE.Color('#56606f'),
        roughness: 0.9,
        metalness: 0,
        envMapIntensity: 0.7,
      });
      if (mat.map) mat.map.anisotropy = this.anisotropy;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      return mesh;
    }
    // Fallback: bevelled slab.
    const shape = new THREE.Shape();
    const r = 0.4;
    const s = TOP_HALF + 0.3;
    shape.moveTo(-s + r, -s);
    shape.lineTo(s - r, -s);
    shape.quadraticCurveTo(s, -s, s, -s + r);
    shape.lineTo(s, s - r);
    shape.quadraticCurveTo(s, s, s - r, s);
    shape.lineTo(-s + r, s);
    shape.quadraticCurveTo(-s, s, -s, s - r);
    shape.lineTo(-s, -s + r);
    shape.quadraticCurveTo(-s, -s, -s + r, -s);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 1.0, bevelEnabled: true, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 3 });
    geo.rotateX(Math.PI / 2);
    geo.translate(0, -0.13, 0);
    return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#141a24', roughness: 0.85 }));
  }

  /** Thin lines of light along the playing area and the outer edge. */
  private buildEdgeLight(): THREE.Object3D {
    const g = new THREE.Group();
    const mk = (half: number, width: number, opacity: number) => {
      const shape = new THREE.Shape();
      shape.moveTo(-half - width, -half - width);
      shape.lineTo(half + width, -half - width);
      shape.lineTo(half + width, half + width);
      shape.lineTo(-half - width, half + width);
      shape.lineTo(-half - width, -half - width);
      const hole = new THREE.Path();
      hole.moveTo(-half, -half);
      hole.lineTo(-half, half);
      hole.lineTo(half, half);
      hole.lineTo(half, -half);
      hole.lineTo(-half, -half);
      shape.holes.push(hole);
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2);
      const mat = new THREE.MeshBasicMaterial({
        color: COLORS.tintO.clone().multiplyScalar(1.4),
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const m = new THREE.Mesh(geo, mat);
      m.position.y = 0.003;
      return m;
    };
    g.add(mk(HALF, 0.018, 0.5));
    g.add(mk(TOP_HALF - 0.12, 0.012, 0.28));
    return g;
  }

  private drawSurface(): void {
    const c = this.colorCanvas;
    const g = c.getContext('2d')!;
    const S = c.width;
    const u = S / (TOP_HALF * 2); // pixels per unit
    const X = (wx: number) => (wx + TOP_HALF) * u;
    const Z = (wz: number) => (wz + TOP_HALF) * u;

    // Stone base.
    const base = g.createRadialGradient(S / 2, S / 2, S * 0.1, S / 2, S / 2, S * 0.75);
    base.addColorStop(0, '#121a27');
    base.addColorStop(1, '#0a0f18');
    g.fillStyle = base;
    g.fillRect(0, 0, S, S);
    const rnd = mulberry(7);
    // Fine grain.
    for (let i = 0; i < 26000; i++) {
      const a = rnd() * 0.05;
      g.fillStyle = rnd() > 0.5 ? `rgba(200,215,240,${a})` : `rgba(0,0,0,${a * 2})`;
      const s = 1 + rnd() * 2.2;
      g.fillRect(rnd() * S, rnd() * S, s, s);
    }
    // Faint veins.
    g.lineCap = 'round';
    for (let i = 0; i < 14; i++) {
      g.strokeStyle = `rgba(160,185,225,${0.025 + rnd() * 0.035})`;
      g.lineWidth = 1 + rnd() * 2.5;
      g.beginPath();
      let x = rnd() * S;
      let y = rnd() * S;
      g.moveTo(x, y);
      for (let k = 0; k < 6; k++) {
        const nx = x + (rnd() - 0.5) * S * 0.35;
        const ny = y + (rnd() - 0.3) * S * 0.3;
        g.quadraticCurveTo(x + (rnd() - 0.5) * 200, y + (rnd() - 0.5) * 200, nx, ny);
        x = nx;
        y = ny;
      }
      g.stroke();
    }

    // Squares: matte light stone and polished dark stone.
    for (let f = 0; f < 8; f++) {
      for (let r = 0; r < 8; r++) {
        const light = (f + r) % 2 === 1;
        const x0 = X(f - HALF);
        const z0 = Z(HALF - r - 1);
        g.fillStyle = light ? 'rgba(150,172,206,0.17)' : 'rgba(0,3,10,0.42)';
        g.fillRect(x0, z0, u, u);
        if (light) {
          for (let i = 0; i < 160; i++) {
            g.fillStyle = `rgba(220,230,248,${rnd() * 0.06})`;
            g.fillRect(x0 + rnd() * u, z0 + rnd() * u, 1.5, 1.5);
          }
        }
      }
    }
    // Engraved grid.
    g.strokeStyle = 'rgba(211,222,238,0.14)';
    g.lineWidth = 2;
    for (let i = 1; i < 8; i++) {
      g.beginPath();
      g.moveTo(X(-HALF + i), Z(-HALF));
      g.lineTo(X(-HALF + i), Z(HALF));
      g.moveTo(X(-HALF), Z(-HALF + i));
      g.lineTo(X(HALF), Z(-HALF + i));
      g.stroke();
    }
    g.strokeStyle = 'rgba(211,222,238,0.42)';
    g.lineWidth = 3;
    g.strokeRect(X(-HALF), Z(-HALF), 8 * u, 8 * u);
    g.strokeStyle = 'rgba(211,222,238,0.16)';
    g.lineWidth = 2;
    g.strokeRect(X(-HALF - 0.16), Z(-HALF - 0.16), 8.32 * u, 8.32 * u);
    // Small orbit ticks in the frame corners, a nod to the Deep Field mark.
    g.strokeStyle = 'rgba(143,193,255,0.35)';
    g.lineWidth = 2;
    for (const [cx, cz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      g.beginPath();
      g.arc(X(cx * 4.5), Z(cz * 4.5), 0.16 * u, 0, Math.PI * 2);
      g.stroke();
      g.fillStyle = 'rgba(143,193,255,0.6)';
      g.beginPath();
      g.arc(X(cx * 4.5), Z(cz * 4.5), 0.045 * u, 0, Math.PI * 2);
      g.fill();
    }

    if (this.coords) {
      g.fillStyle = 'rgba(211,222,238,0.62)';
      g.font = `500 ${Math.round(0.3 * u)}px "IBM Plex Mono", ui-monospace, monospace`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const text = (s: string, wx: number, wz: number, flip: boolean) => {
        g.save();
        g.translate(X(wx), Z(wz));
        if (flip) g.rotate(Math.PI);
        g.fillText(s, 0, 0);
        g.restore();
      };
      for (let i = 0; i < 8; i++) {
        const fx = i - 3.5;
        text(FILES[i], fx, 4.48, false); // White's edge
        text(FILES[i], fx, -4.48, true); // Black's edge
        const rz = 3.5 - i;
        text(String(i + 1), -4.48, rz, false);
        text(String(i + 1), 4.48, rz, true);
      }
    }
  }
}

function drawRoughness(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  const S = 512;
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const u = S / (TOP_HALF * 2);
  g.fillStyle = 'rgb(150,150,150)'; // frame: honed
  g.fillRect(0, 0, S, S);
  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      const light = (f + r) % 2 === 1;
      g.fillStyle = light ? 'rgb(215,215,215)' : 'rgb(38,38,38)';
      g.fillRect((f - HALF + TOP_HALF) * u, (HALF - r - 1 + TOP_HALF) * u, u, u);
    }
  }
  return c;
}

function softSquareTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.filter = 'blur(10px)';
  g.fillStyle = '#fff';
  roundRect(g, 18, 18, S - 36, S - 36, 18);
  g.fill();
  g.filter = 'none';
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 3;
  roundRect(g, 10, 10, S - 20, S - 20, 14);
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function dotTexture(): THREE.CanvasTexture {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.9)');
  grad.addColorStop(0.6, 'rgba(255,255,255,0.25)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function ringTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(255,255,255,0.95)';
  g.lineWidth = 6;
  g.beginPath();
  g.arc(S / 2, S / 2, S * 0.4, 0, Math.PI * 2);
  g.stroke();
  g.filter = 'blur(6px)';
  g.lineWidth = 10;
  g.strokeStyle = 'rgba(255,255,255,0.5)';
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Small seeded PRNG so the stone looks the same on every visit. */
export function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
