import * as THREE from 'three';
import type { Color as Side } from '@chess/shared';

export const COLORS = {
  void: new THREE.Color('#040811'),
  tintO: new THREE.Color('#8fc1ff'),
  tintK: new THREE.Color('#f1ae6b'),
  ink: new THREE.Color('#f2f5fa'),
  alert: new THREE.Color('#ff6b57'),
};

/** White plays the amber pieces and moves first, Black plays the blue pieces. */
export function sideColor(side: Side): THREE.Color {
  return side === 'w' ? COLORS.tintK : COLORS.tintO;
}

export interface RimUniforms {
  color: { value: THREE.Color };
  strength: { value: number };
  power: { value: number };
  /** Extra glow added on top (selection, check, promotion flash). */
  glow: { value: number };
  glowColor: { value: THREE.Color };
}

export type RimMaterial = THREE.MeshPhysicalMaterial & { userData: { rim: RimUniforms } };

/**
 * Adds a Fresnel rim light in the side colour to a physical material.
 * All rim materials share one shader program; only the uniforms differ.
 */
export function addRim(mat: THREE.MeshPhysicalMaterial, color: THREE.Color, strength: number, power = 2.4): RimMaterial {
  const rim: RimUniforms = {
    color: { value: color.clone() },
    strength: { value: strength },
    power: { value: power },
    glow: { value: 0 },
    glowColor: { value: color.clone() },
  };
  mat.userData.rim = rim;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = rim.color;
    shader.uniforms.uRimStrength = rim.strength;
    shader.uniforms.uRimPower = rim.power;
    shader.uniforms.uGlow = rim.glow;
    shader.uniforms.uGlowColor = rim.glowColor;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;
uniform float uGlow;
uniform vec3 uGlowColor;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  float facing = clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0);
  float rimF = pow(1.0 - facing, uRimPower);
  totalEmissiveRadiance += uRimColor * rimF * uRimStrength;
  totalEmissiveRadiance += uGlowColor * (rimF * 2.2 + 0.18) * uGlow;
}`,
      );
  };
  mat.customProgramCacheKey = () => 'dfc-rim-v1';
  return mat as RimMaterial;
}

/** Textures taken from a Meshy model; only the surface detail is reused, the colour comes from the side. */
export interface PieceMaps {
  normalMap?: THREE.Texture | null;
  roughnessMap?: THREE.Texture | null;
}

export function makePieceMaterial(side: Side, maps: PieceMaps, quality: 'high' | 'medium' | 'low'): RimMaterial {
  // Black is polished blue glass, White amber-tinted obsidian that glows warm from inside.
  // The body colour itself carries the side; the UI still names the sides White and Black.
  const blue = side === 'b';
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(blue ? '#4f93ec' : '#c06a1c'),
    emissive: new THREE.Color(blue ? '#0d3570' : '#4a1f03'),
    emissiveIntensity: 1,
    metalness: 0,
    roughness: blue ? 0.14 : 0.22,
    clearcoat: 1,
    clearcoatRoughness: blue ? 0.05 : 0.1,
    ior: blue ? 1.5 : 1.6,
    specularIntensity: 1,
    sheen: 0.35,
    sheenColor: sideColor(side).clone(),
    envMapIntensity: 1.2,
  });
  if (maps.normalMap && quality !== 'low') {
    mat.normalMap = maps.normalMap;
    mat.normalScale = new THREE.Vector2(0.55, 0.55);
  }
  if (!blue && maps.roughnessMap && quality === 'high') {
    // Subtle variation in the obsidian's polish.
    mat.roughnessMap = maps.roughnessMap;
    mat.roughness = 0.42;
  }
  return addRim(mat, sideColor(side), blue ? 1.0 : 1.2, blue ? 2.2 : 2.4);
}

/** Soft round sprite texture used for glows, dots and particles. */
export function radialTexture(size = 128, stops: [number, string][] = [
  [0, 'rgba(255,255,255,1)'],
  [0.25, 'rgba(255,255,255,0.55)'],
  [1, 'rgba(255,255,255,0)'],
]): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
