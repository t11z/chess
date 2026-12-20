import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import type { PieceSymbol } from 'chess.js';
import type { PieceMaps } from './materials.js';

/** Target height of each piece in squares, and the largest base diameter allowed. */
export const PIECE_SIZE: Record<PieceSymbol, { height: number; foot: number }> = {
  k: { height: 1.24, foot: 0.74 },
  q: { height: 1.1, foot: 0.72 },
  b: { height: 0.96, foot: 0.64 },
  n: { height: 0.9, foot: 0.66 },
  r: { height: 0.8, foot: 0.66 },
  p: { height: 0.66, foot: 0.56 },
};

const PIECE_FILES: Record<PieceSymbol, string> = {
  k: 'king',
  q: 'queen',
  r: 'rook',
  b: 'bishop',
  n: 'knight',
  p: 'pawn',
};

export interface PieceAsset {
  geometry: THREE.BufferGeometry;
  maps: PieceMaps;
}

export interface MeshAsset {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial | null;
}

export interface Assets {
  pieces: Record<PieceSymbol, PieceAsset>;
  board: MeshAsset | null;
  asteroids: MeshAsset[];
  ring: MeshAsset | null;
}

const BASE = '/assets/models/';

/** Loads every model; failures fall back to procedural geometry so the game always works. */
export async function loadAssets(onProgress: (fraction: number) => void): Promise<Assets> {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);

  const names = [...Object.values(PIECE_FILES), 'board', 'asteroid-a', 'asteroid-b', 'asteroid-c', 'orbit-ring'];
  let done = 0;
  const results = new Map<string, MeshAsset | null>();
  await Promise.all(
    names.map(async (name) => {
      try {
        const gltf = await loader.loadAsync(`${BASE}${name}.glb`);
        results.set(name, extractMesh(gltf.scene));
      } catch (err) {
        console.warn(`Model ${name} failed to load, using a fallback.`, err);
        results.set(name, null);
      }
      done++;
      onProgress(done / names.length);
    }),
  );

  const pieces = {} as Record<PieceSymbol, PieceAsset>;
  for (const [type, file] of Object.entries(PIECE_FILES) as [PieceSymbol, string][]) {
    const asset = results.get(file);
    const geometry = asset ? asset.geometry : fallbackPiece(type);
    normalizePiece(geometry, type);
    pieces[type] = {
      geometry,
      maps: {
        normalMap: asset?.material?.normalMap ?? null,
        roughnessMap: asset?.material?.roughnessMap ?? null,
      },
    };
  }
  return {
    pieces,
    board: results.get('board') ?? null,
    asteroids: ['asteroid-a', 'asteroid-b', 'asteroid-c'].map((n) => results.get(n)).filter((a): a is MeshAsset => !!a),
    ring: results.get('orbit-ring') ?? null,
  };
}

/** Bakes the node transforms of the first mesh into its geometry. */
function extractMesh(root: THREE.Object3D): MeshAsset | null {
  root.updateMatrixWorld(true);
  let found: THREE.Mesh | null = null;
  root.traverse((o) => {
    if (!found && (o as THREE.Mesh).isMesh) found = o as THREE.Mesh;
  });
  if (!found) return null;
  const mesh = found as THREE.Mesh;
  const geometry = toFloatAttributes(mesh.geometry as THREE.BufferGeometry);
  geometry.applyMatrix4(mesh.matrixWorld);
  // Quantized attributes are fine for rendering; normals are needed for lighting.
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const mat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  return { geometry, material: (mat as THREE.MeshStandardMaterial) ?? null };
}

/**
 * Meshopt/KHR_mesh_quantization stores positions as normalized integers with the
 * dequantization in the node transform. Baking that transform into integer storage
 * would clamp the values, so convert position and normal to plain floats first.
 */
function toFloatAttributes(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  if (src.index) geometry.setIndex(src.index.clone());
  for (const [name, attr] of Object.entries(src.attributes)) {
    const a = attr as THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    const isPlainFloat = !(a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute && a.array instanceof Float32Array && !a.normalized;
    if (isPlainFloat || (name !== 'position' && name !== 'normal' && name !== 'tangent')) {
      geometry.setAttribute(name, (a as THREE.BufferAttribute).clone());
      continue;
    }
    const n = a.count;
    const size = a.itemSize;
    const out = new Float32Array(n * size);
    for (let i = 0; i < n; i++) {
      out[i * size] = a.getX(i);
      if (size > 1) out[i * size + 1] = a.getY(i);
      if (size > 2) out[i * size + 2] = a.getZ(i);
      if (size > 3) out[i * size + 3] = a.getW(i);
    }
    geometry.setAttribute(name, new THREE.BufferAttribute(out, size));
  }
  return geometry;
}

/** Stands the piece on y=0, centres it and scales it to its target size. */
function normalizePiece(geometry: THREE.BufferGeometry, type: PieceSymbol): void {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  geometry.translate(-center.x, -box.min.y, -center.z);
  const { height, foot } = PIECE_SIZE[type];
  const s = Math.min(height / size.y, foot / Math.max(size.x, size.z));
  geometry.scale(s, s, s);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

/** Simple turned profiles, used only when a model cannot be loaded. */
function fallbackPiece(type: PieceSymbol): THREE.BufferGeometry {
  const P = (pts: [number, number][]) => pts.map(([x, y]) => new THREE.Vector2(x, y));
  const base: [number, number][] = [
    [0, 0],
    [0.36, 0],
    [0.36, 0.06],
    [0.3, 0.1],
    [0.26, 0.14],
  ];
  const profiles: Record<PieceSymbol, [number, number][]> = {
    p: [...base, [0.15, 0.3], [0.12, 0.5], [0.2, 0.55], [0.12, 0.6], [0.16, 0.7], [0.15, 0.82], [0.08, 0.9], [0, 0.92]],
    r: [...base, [0.22, 0.3], [0.2, 0.65], [0.28, 0.7], [0.28, 0.9], [0.18, 0.9], [0.18, 0.84], [0, 0.84]],
    b: [...base, [0.15, 0.35], [0.11, 0.6], [0.22, 0.66], [0.1, 0.7], [0.18, 0.86], [0.14, 1.0], [0.05, 1.08], [0.06, 1.12], [0, 1.15]],
    n: [...base, [0.2, 0.3], [0.2, 0.45], [0.26, 0.5], [0, 0.5]],
    q: [...base, [0.16, 0.4], [0.11, 0.75], [0.25, 0.82], [0.12, 0.88], [0.22, 1.1], [0.14, 1.15], [0.06, 1.2], [0, 1.24]],
    k: [...base, [0.17, 0.4], [0.12, 0.8], [0.26, 0.86], [0.13, 0.92], [0.22, 1.15], [0.1, 1.2], [0.06, 1.24], [0, 1.25]],
  };
  const lathe = new THREE.LatheGeometry(P(profiles[type]), 40);
  if (type !== 'n') return lathe;
  // Knight: turned base plus a stylised head facing +Z (same as the Meshy model).
  const head = new THREE.BoxGeometry(0.26, 0.5, 0.46);
  head.translate(0, 0.72, 0.06);
  head.rotateX(-0.25);
  return mergeSimple([lathe.toNonIndexed(), head.toNonIndexed()]);
}

function mergeSimple(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  for (const g of geos) {
    g.computeVertexNormals();
    positions.push(...(g.getAttribute('position').array as Float32Array));
    normals.push(...(g.getAttribute('normal').array as Float32Array));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return out;
}
