import * as THREE from 'three';
import { COLORS, addRim, radialTexture } from './materials.js';
import type { MeshAsset } from './assets.js';
import { mulberry } from './board.js';

const POINT_VERT = /* glsl */ `
attribute float size;
attribute float phase;
attribute vec3 tint;
uniform float uTime;
uniform float uPixelRatio;
uniform float uAtten;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  float tw = 0.7 + 0.3 * sin(uTime * (0.5 + phase * 1.6) + phase * 31.0);
  float att = mix(1.0, 120.0 / max(1.0, -mv.z), uAtten);
  gl_PointSize = size * uPixelRatio * att * (0.85 + 0.15 * tw);
  vColor = tint;
  vAlpha = tw;
}`;

const POINT_FRAG = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float d = length(c);
  float a = pow(smoothstep(0.5, 0.0, d), 1.7) * vAlpha;
  gl_FragColor = vec4(vColor * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function pointMaterial(atten: boolean, pixelRatio: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: POINT_VERT,
    fragmentShader: POINT_FRAG,
    uniforms: { uTime: { value: 0 }, uPixelRatio: { value: pixelRatio }, uAtten: { value: atten ? 1 : 0 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/** Stars, dust disk, nebula and a distant pulsar, plus asteroids and an orbit ring around the board. */
export class Environment {
  readonly group = new THREE.Group();
  /** Far background; turned with the board orientation so both players see the same sky. */
  readonly sky = new THREE.Group();
  private pointMats: THREE.ShaderMaterial[] = [];
  private disk: THREE.Points;
  private pulsarSpin = new THREE.Group();
  private pulsarCore: THREE.Sprite;
  private asteroids: { mesh: THREE.Mesh; radius: number; speed: number; angle: number; y: number; spin: THREE.Vector3 }[] = [];
  private ring: THREE.Object3D;
  private skyTarget = 0;

  constructor(assets: { asteroids: MeshAsset[]; ring: MeshAsset | null }, quality: 'high' | 'medium' | 'low', pixelRatio: number) {
    this.group.add(this.sky);
    const rnd = mulberry(42);

    // Stars.
    const starCount = quality === 'high' ? 3200 : quality === 'medium' ? 2200 : 1300;
    this.sky.add(this.makeStars(starCount, rnd, pixelRatio));

    // Nebula clouds below and behind the board.
    const neb = radialTexture(256, [
      [0, 'rgba(255,255,255,0.9)'],
      [0.35, 'rgba(255,255,255,0.35)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    const clouds: [number, number, number, number, number, THREE.Color, number][] = [
      [-140, -160, -230, 260, 150, COLORS.tintO, 0.09],
      [90, -190, -200, 300, 170, COLORS.tintK, 0.06],
      [-30, -230, -120, 340, 220, COLORS.tintO, 0.05],
      [170, -120, -260, 200, 120, COLORS.tintO, 0.05],
      [-200, -60, -120, 220, 140, COLORS.tintK, 0.04],
    ];
    for (const [x, y, z, sx, sy, color, opacity] of clouds) {
      const s = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: neb, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      s.position.set(x, y, z);
      s.scale.set(sx, sy, 1);
      s.material.rotation = rnd() * Math.PI;
      s.renderOrder = -2;
      this.sky.add(s);
    }

    // Dust disk far below the board.
    this.disk = this.makeDisk(quality === 'low' ? 2500 : 6000, rnd, pixelRatio);
    this.disk.position.set(0, -85, -40);
    this.disk.rotation.set(0.32, 0, 0.12);
    this.sky.add(this.disk);

    // Pulsar.
    const pulsar = new THREE.Group();
    pulsar.position.set(-95, -115, -165);
    const glow = radialTexture(128);
    this.pulsarCore = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glow, color: new THREE.Color('#e8f2ff').multiplyScalar(2.2), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.pulsarCore.scale.setScalar(16);
    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: glow, color: COLORS.tintO, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    halo.scale.setScalar(70);
    pulsar.add(halo, this.pulsarCore);
    const tilt = new THREE.Group();
    tilt.rotation.z = THREE.MathUtils.degToRad(26);
    const beamTex = beamTexture();
    for (const dir of [1, -1]) {
      for (const rot of [0, Math.PI / 2]) {
        const geo = new THREE.PlaneGeometry(9, 150);
        geo.translate(0, 75, 0);
        const m = new THREE.Mesh(
          geo,
          new THREE.MeshBasicMaterial({
            map: beamTex,
            color: new THREE.Color('#bcd9ff'),
            transparent: true,
            opacity: 0.55,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        if (dir < 0) m.rotation.z = Math.PI;
        m.rotation.y = rot;
        tilt.add(m);
      }
    }
    this.pulsarSpin.add(tilt);
    pulsar.add(this.pulsarSpin);
    pulsar.rotation.set(0.5, 0, -0.35);
    pulsar.renderOrder = -1;
    this.sky.add(pulsar);

    // Asteroids around the board.
    const count = quality === 'low' ? 4 : 7;
    for (let i = 0; i < count && assets.asteroids.length; i++) {
      const src = assets.asteroids[i % assets.asteroids.length];
      const mat = new THREE.MeshStandardMaterial({
        map: src.material?.map ?? null,
        normalMap: src.material?.normalMap ?? null,
        roughnessMap: src.material?.roughnessMap ?? null,
        color: new THREE.Color('#6f7685'),
        roughness: 0.95,
        metalness: 0,
        envMapIntensity: 0.6,
      });
      const geo = src.geometry.clone();
      geo.computeBoundingSphere();
      const r = geo.boundingSphere!.radius || 1;
      geo.translate(-geo.boundingSphere!.center.x, -geo.boundingSphere!.center.y, -geo.boundingSphere!.center.z);
      const scale = (0.35 + rnd() * 0.75) / r;
      geo.scale(scale, scale, scale);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false;
      const radius = 8.4 + rnd() * 5;
      this.asteroids.push({
        mesh,
        radius,
        speed: (0.012 + rnd() * 0.02) * (rnd() > 0.3 ? 1 : -1),
        angle: (i / count) * Math.PI * 2 + rnd() * 0.5,
        y: -3.2 + rnd() * 4.2,
        spin: new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(0.25),
      });
      this.group.add(mesh);
    }

    // Orbit ring.
    this.ring = this.makeRing(assets.ring);
    this.group.add(this.ring);
  }

  /** 'w' or 'b': which side the camera looks from. */
  setSkyFacing(side: 'w' | 'b', instant = false): void {
    this.skyTarget = side === 'w' ? 0 : Math.PI;
    if (instant) this.sky.rotation.y = this.skyTarget;
  }

  update(dt: number, t: number, motion: boolean): void {
    for (const m of this.pointMats) m.uniforms.uTime.value = t;
    const k = motion ? 1 : 0.15;
    this.disk.rotation.y += dt * 0.006 * k;
    this.pulsarSpin.rotation.y += dt * ((Math.PI * 2) / 40) * k;
    const flicker = 0.92 + 0.08 * Math.sin(t * 9.3) * Math.sin(t * 3.1);
    this.pulsarCore.scale.setScalar(16 * flicker);
    for (const a of this.asteroids) {
      a.angle += dt * a.speed * k;
      a.mesh.position.set(Math.cos(a.angle) * a.radius, a.y + Math.sin(t * 0.3 + a.radius) * 0.25 * k, Math.sin(a.angle) * a.radius);
      a.mesh.rotation.x += a.spin.x * dt * k;
      a.mesh.rotation.y += a.spin.y * dt * k;
      a.mesh.rotation.z += a.spin.z * dt * k;
    }
    this.ring.rotation.y += dt * 0.02 * k;
    // Ease the sky towards the player's side.
    const d = this.skyTarget - this.sky.rotation.y;
    this.sky.rotation.y += d * Math.min(1, dt * 2.5);
  }

  setPixelRatio(pr: number): void {
    for (const m of this.pointMats) m.uniforms.uPixelRatio.value = pr;
  }

  private makeStars(n: number, rnd: () => number, pr: number): THREE.Points {
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const phase = new Float32Array(n);
    const tint = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const u = rnd() * 2 - 1;
      const th = rnd() * Math.PI * 2;
      const r = 380 + rnd() * 220;
      const s = Math.sqrt(1 - u * u);
      pos.set([Math.cos(th) * s * r, u * r, Math.sin(th) * s * r], i * 3);
      const big = rnd() < 0.04;
      size[i] = big ? 3.2 + rnd() * 2.5 : 1.1 + rnd() * 1.7;
      phase[i] = rnd();
      const pick = rnd();
      if (pick < 0.7) c.set('#e9f0ff');
      else if (pick < 0.88) c.copy(COLORS.tintO);
      else c.copy(COLORS.tintK);
      c.multiplyScalar(big ? 1.3 : 0.55 + rnd() * 0.5);
      tint.set([c.r, c.g, c.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('phase', new THREE.BufferAttribute(phase, 1));
    geo.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
    const mat = pointMaterial(false, pr);
    this.pointMats.push(mat);
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = -3;
    pts.frustumCulled = false;
    return pts;
  }

  private makeDisk(n: number, rnd: () => number, pr: number): THREE.Points {
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const phase = new Float32Array(n);
    const tint = new Float32Array(n * 3);
    const c = new THREE.Color();
    for (let i = 0; i < n; i++) {
      const t = Math.pow(rnd(), 0.7);
      const r = 25 + t * 140;
      const arm = Math.floor(rnd() * 2);
      const th = rnd() * Math.PI * 2 * 0.25 + arm * Math.PI + r * 0.035 + (rnd() - 0.5) * 1.4;
      pos.set([Math.cos(th) * r, (rnd() - 0.5) * (4 + t * 6), Math.sin(th) * r], i * 3);
      size[i] = 1.2 + rnd() * 2.6;
      phase[i] = rnd();
      c.copy(COLORS.tintK).lerp(COLORS.tintO, Math.min(1, t * 1.4));
      c.multiplyScalar(0.25 + (1 - t) * 0.45);
      tint.set([c.r, c.g, c.b], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('size', new THREE.BufferAttribute(size, 1));
    geo.setAttribute('phase', new THREE.BufferAttribute(phase, 1));
    geo.setAttribute('tint', new THREE.BufferAttribute(tint, 3));
    const mat = pointMaterial(true, pr);
    this.pointMats.push(mat);
    const pts = new THREE.Points(geo, mat);
    pts.renderOrder = -2;
    pts.frustumCulled = false;
    return pts;
  }

  private makeRing(src: MeshAsset | null): THREE.Object3D {
    const holder = new THREE.Group();
    holder.position.y = -1.25;
    holder.rotation.x = 0.07;
    const target = 8.1;
    if (src) {
      const geo = src.geometry.clone();
      // The Meshy ring lies in the XY plane; lay it flat.
      geo.rotateX(-Math.PI / 2);
      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      const center = new THREE.Vector3();
      box.getCenter(center);
      geo.translate(-center.x, -center.y, -center.z);
      const radius = Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2;
      const s = target / radius;
      geo.scale(s, s * 0.6, s);
      const mat = addRim(
        new THREE.MeshPhysicalMaterial({
          map: src.material?.map ?? null,
          normalMap: src.material?.normalMap ?? null,
          color: new THREE.Color('#2b313c'),
          metalness: 0.6,
          roughness: 0.35,
          clearcoat: 0.6,
          envMapIntensity: 1,
        }),
        COLORS.tintO,
        0.6,
        3,
      );
      holder.add(new THREE.Mesh(geo, mat));
    } else {
      holder.add(
        new THREE.Mesh(
          new THREE.TorusGeometry(target, 0.06, 12, 160).rotateX(Math.PI / 2),
          new THREE.MeshStandardMaterial({ color: '#2b313c', metalness: 0.6, roughness: 0.35 }),
        ),
      );
    }
    // A faint luminous track just inside the ring.
    const track = new THREE.Mesh(
      new THREE.RingGeometry(target - 0.55, target - 0.5, 200).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: COLORS.tintO,
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    holder.add(track);
    return holder;
  }
}

function beamTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d')!;
  const along = g.createLinearGradient(0, 0, 0, 256);
  along.addColorStop(0, 'rgba(255,255,255,0)');
  along.addColorStop(0.15, 'rgba(255,255,255,0.35)');
  along.addColorStop(1, 'rgba(255,255,255,1)');
  g.fillStyle = along;
  g.fillRect(0, 0, 64, 256);
  g.globalCompositeOperation = 'destination-in';
  const across = g.createLinearGradient(0, 0, 64, 0);
  across.addColorStop(0, 'rgba(255,255,255,0)');
  across.addColorStop(0.5, 'rgba(255,255,255,1)');
  across.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = across;
  g.fillRect(0, 0, 64, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
