/**
 * People and the dog, procedurally: jointed limbs so they can walk.
 * Heights in feet; local +z is the way they face.
 */
import * as THREE from "three";
import type { Kit } from "./kit3d";

export interface Rig {
  root: THREE.Group;
  body: THREE.Group;
  hips: THREE.Group[];
  knees: THREE.Group[];
  shoulders: THREE.Group[];
  elbows: THREE.Group[];
  tail: THREE.Group | null;
  materials: THREE.MeshStandardMaterial[];
  height: number;
  dog: boolean;
}

interface Look {
  h: number;
  skin: number;
  hair: number;
  hairStyle: "short" | "long" | "ponytail";
  top: number;
  bottom: number;
  shoes: number;
  sleeves: "long" | "short";
  shorts?: boolean;
  female?: boolean;
  child?: boolean;
}

const LOOKS: Record<string, Look> = {
  dan: { h: 5.85, skin: 0xe0b08f, hair: 0x3b2a1e, hairStyle: "short", top: 0x2f6db3, bottom: 0x3a4250, shoes: 0x2a2a2a, sleeves: "long" },
  priya: { h: 5.4, skin: 0xb98262, hair: 0x1d1512, hairStyle: "long", top: 0x8e57b8, bottom: 0x2b2b33, shoes: 0xe8e8e8, sleeves: "long", female: true },
  maya: { h: 4.7, skin: 0xc89a7a, hair: 0x2a1d14, hairStyle: "ponytail", top: 0xf29b38, bottom: 0x4a5b8c, shoes: 0xff6b81, sleeves: "short", female: true, child: true },
  leo: { h: 4.0, skin: 0xd9a988, hair: 0x6b4a2b, hairStyle: "short", top: 0x30b158, bottom: 0x5b6b7c, shoes: 0x2f80ed, sleeves: "short", shorts: true, child: true },
};

function own(list: THREE.MeshStandardMaterial[], hex: number, rough = 0.8): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: hex, roughness: rough });
  list.push(m);
  return m;
}

export function buildPerson(k: Kit, id: string, fallback: string): Rig {
  const L = LOOKS[id] ?? { ...LOOKS.dan, top: new THREE.Color(fallback).getHex() };
  const H = L.h;
  const materials: THREE.MeshStandardMaterial[] = [];
  const skin = own(materials, L.skin, 0.65);
  const hair = own(materials, L.hair, 0.9);
  const top = own(materials, L.top, 0.9);
  const bottom = own(materials, L.bottom, 0.9);
  const shoes = own(materials, L.shoes, 0.6);
  const dark = own(materials, 0x1c1c1e, 0.4);

  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const headH = L.child ? H * 0.155 : H * 0.13;
  const headR = headH / 2;
  const hipY = H * (L.child ? 0.47 : 0.5);
  const shoulderY = H - headH - H * 0.05;
  const shoulderX = H * (L.female || L.child ? 0.115 : 0.128);
  const hipX = H * 0.052;
  const legLen = hipY - 0.12;
  const thigh = legLen * 0.5;
  const shin = legLen * 0.5;
  const upper = (shoulderY - hipY) * 0.62;
  const fore = upper * 0.95;

  // torso: pelvis, waist, chest
  const tw = shoulderX * 2;
  k.rbox(body, tw * 0.78, H * 0.1, H * 0.12, H * 0.03, 0, hipY - H * 0.04, 0, bottom);
  k.rbox(body, tw * 0.74, (shoulderY - hipY) * 0.55, H * 0.115, H * 0.04, 0, hipY + H * 0.04, 0, top);
  k.rbox(body, tw * (L.female ? 0.86 : 0.95), (shoulderY - hipY) * 0.5, H * 0.13, H * 0.05, 0, shoulderY - (shoulderY - hipY) * 0.48 + H * 0.02, 0, top);
  // neck, head, face
  k.cyl(body, H * 0.028, H * 0.032, H * 0.06, 0, shoulderY, 0, skin, 10);
  const headY = H - headR * 1.02;
  const head = k.sphere(body, headR, 0, headY, 0, skin, 18);
  head.scale.set(0.88, 1.05, 0.98);
  k.sphere(body, headR * 0.16, 0, headY - headR * 0.1, headR * 0.92, skin, 8);
  for (const s of [-1, 1]) k.sphere(body, headR * 0.09, s * headR * 0.33, headY + headR * 0.12, headR * 0.82, dark, 6);
  for (const s of [-1, 1]) k.sphere(body, headR * 0.18, s * headR * 0.86, headY, 0, skin, 8).scale.set(0.5, 1, 0.8);
  // hair
  const cap = new THREE.Mesh(k.geo(`hair${headR.toFixed(3)}`, () => new THREE.SphereGeometry(headR * 1.07, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.55)), hair);
  cap.position.set(0, headY + headR * 0.05, -headR * 0.06);
  cap.scale.set(0.9, 1.05, 1.02);
  body.add(cap);
  if (L.hairStyle === "long") k.rbox(body, headR * 1.7, headR * 2.3, headR * 0.5, headR * 0.2, 0, headY - headR * 1.6, -headR * 0.55, hair);
  if (L.hairStyle === "ponytail") {
    k.sphere(body, headR * 0.3, 0, headY + headR * 0.2, -headR * 1.0, hair, 10);
    const tail = k.limb(body, headR * 0.22, headR * 1.4, hair, 0, headY + headR * 0.1, -headR * 1.15);
    tail.rotation.x = 0.25;
  }

  const hips: THREE.Group[] = [];
  const knees: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(s * hipX, hipY, 0);
    k.limb(hip, H * 0.036, thigh + H * 0.02, bottom);
    const knee = new THREE.Group();
    knee.position.y = -thigh;
    k.limb(knee, H * 0.028, shin, L.shorts ? skin : bottom);
    if (L.shorts) k.cyl(hip, H * 0.042, H * 0.04, thigh * 0.7, 0, -thigh * 0.75, 0, bottom, 10);
    k.rbox(knee, H * 0.06, 0.2, H * 0.16, 0.06, 0, -shin - 0.02, H * 0.03, shoes);
    hip.add(knee);
    body.add(hip);
    hips.push(hip);
    knees.push(knee);
  }
  const shoulders: THREE.Group[] = [];
  const elbows: THREE.Group[] = [];
  for (const s of [-1, 1]) {
    const sh = new THREE.Group();
    sh.position.set(s * shoulderX, shoulderY - H * 0.02, 0);
    sh.rotation.z = s * 0.06;
    k.sphere(sh, H * 0.03, 0, 0, 0, top, 10);
    k.limb(sh, H * 0.025, upper, top);
    const el = new THREE.Group();
    el.position.y = -upper;
    k.limb(el, H * 0.021, fore, L.sleeves === "long" ? top : skin);
    k.sphere(el, H * 0.024, 0, -fore - H * 0.01, 0, skin, 8).scale.set(0.8, 1.2, 1);
    sh.add(el);
    body.add(sh);
    shoulders.push(sh);
    elbows.push(el);
  }
  root.traverse((o) => (o.castShadow = true));
  return { root, body, hips, knees, shoulders, elbows, tail: null, materials, height: H, dog: false };
}

export function buildDog(k: Kit, color: string): Rig {
  const materials: THREE.MeshStandardMaterial[] = [];
  const coat = own(materials, new THREE.Color(color).lerp(new THREE.Color(0xd9a35f), 0.6).getHex(), 0.95);
  const light = own(materials, 0xe8c48a, 0.95);
  const dark = own(materials, 0x1a1412, 0.4);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  // torso along z
  const torso = k.limb(body, 0.42, 2.0, coat, 0, 0, 0);
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, 1.55, 0);
  k.sphere(body, 0.46, 0, 1.6, 0.6, coat, 14);
  k.sphere(body, 0.3, 0, 1.35, 0.85, light, 10);
  // neck and head
  const neck = k.limb(body, 0.24, 0.7, coat, 0, 0, 0);
  neck.position.set(0, 2.0, 0.95);
  neck.rotation.x = -0.6;
  k.sphere(body, 0.34, 0, 2.35, 1.2, coat, 14);
  k.rbox(body, 0.3, 0.26, 0.5, 0.1, 0, 2.08, 1.5, light);
  k.sphere(body, 0.07, 0, 2.3, 1.75, dark, 8);
  for (const s of [-1, 1]) {
    k.sphere(body, 0.05, s * 0.15, 2.45, 1.48, dark, 6);
    const ear = k.sphere(body, 0.2, s * 0.32, 2.3, 1.12, coat, 10);
    ear.scale.set(0.35, 1.1, 0.75);
    ear.rotation.z = s * 0.25;
  }
  const hips: THREE.Group[] = [];
  const knees: THREE.Group[] = [];
  for (const [x, z] of [[-0.24, 0.65], [0.24, -0.65], [0.24, 0.65], [-0.24, -0.65]] as const) {
    const hip = new THREE.Group();
    hip.position.set(x, 1.4, z);
    k.limb(hip, 0.12, 0.75, coat);
    const knee = new THREE.Group();
    knee.position.y = -0.7;
    k.limb(knee, 0.095, 0.6, coat);
    k.sphere(knee, 0.12, 0, -0.62, 0.05, light, 8).scale.set(1, 0.6, 1.3);
    hip.add(knee);
    body.add(hip);
    hips.push(hip);
    knees.push(knee);
  }
  const tail = new THREE.Group();
  tail.position.set(0, 1.75, -1.05);
  const t = k.limb(tail, 0.08, 1.1, coat);
  t.position.set(0, 0.45, -0.25);
  t.rotation.x = Math.PI - 0.6;
  body.add(tail);
  root.traverse((o) => (o.castShadow = true));
  return { root, body, hips, knees, shoulders: [], elbows: [], tail, materials, height: 2.7, dog: true };
}

/** Walk cycle (or stand). `phase` advances with distance walked. */
export function pose(r: Rig, phase: number, walking: boolean, now: number) {
  const amp = walking ? 1 : 0;
  if (r.dog) {
    r.hips.forEach((h, i) => (h.rotation.x = Math.sin(phase * 1.3 + (i % 2) * Math.PI) * 0.5 * amp));
    r.knees.forEach((kn, i) => (kn.rotation.x = Math.max(0, Math.sin(phase * 1.3 + (i % 2) * Math.PI - 0.8)) * 0.6 * amp));
    if (r.tail) r.tail.rotation.y = Math.sin(now / 140) * 0.45;
    r.body.position.y = walking ? Math.abs(Math.sin(phase * 1.3)) * 0.06 : 0;
    return;
  }
  const s = Math.sin(phase);
  r.hips[0].rotation.x = -s * 0.42 * amp;
  r.hips[1].rotation.x = s * 0.42 * amp;
  r.knees[0].rotation.x = (0.05 + Math.max(0, Math.sin(phase + 1.2)) * 0.75) * amp;
  r.knees[1].rotation.x = (0.05 + Math.max(0, Math.sin(phase + Math.PI + 1.2)) * 0.75) * amp;
  r.shoulders[0].rotation.x = s * 0.38 * amp;
  r.shoulders[1].rotation.x = -s * 0.38 * amp;
  r.elbows.forEach((e) => (e.rotation.x = -0.15 - 0.25 * amp));
  r.body.position.y = walking ? Math.abs(Math.cos(phase)) * 0.06 : Math.sin(now / 900) * 0.01;
}
