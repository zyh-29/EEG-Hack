"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Button } from "@/components/ui/button";

/** Same packed surface as Space. Coordinates here are camera-relative, without a floor or metric grid. */
function geometry(data: ArrayBuffer) {
  const header = new DataView(data);
  const n = header.getUint32(0, true), m = header.getUint32(4, true);
  if (!n || !m || data.byteLength !== 8 + 15*n + 12*m) throw new Error("Invalid surface");
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(data, 8, 3*n), 3));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(data, 8 + 12*n, 3*m), 1));
  const rgb = new Uint8Array(data, 8 + 12*(n+m), 3*n);
  const color = new THREE.BufferAttribute(new Float32Array(rgb.length), 3);
  const linear = Float32Array.from({ length: 256 }, (_, i) => new THREE.Color().setRGB(i/255, 0, 0, THREE.SRGBColorSpace).r);
  for (let i = 0; i < rgb.length; i++) color.array[i] = linear[rgb[i]];
  g.setAttribute("color", color);
  g.computeBoundingSphere();
  return g;
}

export function SingleSurface({ data }: { data: ArrayBuffer }) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<{ update: (buffer: ArrayBuffer) => void; reset: () => void } | null>(null);
  const [failure, setFailure] = useState(false);
  useEffect(() => {
    const el = host.current!;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      queueMicrotask(() => setFailure(true));
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x101318);
    el.appendChild(renderer.domElement);
    const world = new THREE.Scene();
    const eye = new THREE.PerspectiveCamera(50, 1, 0.005, 100);
    const controls = new OrbitControls(eye, renderer.domElement);
    const surface = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.DoubleSide,
    }));
    world.add(surface);
    const draw = () => renderer.render(world, eye);
    const reset = () => {
      const bounds = surface.geometry.boundingSphere;
      if (!bounds) return;
      const distance = bounds.radius * 2.5 / Math.min(eye.aspect, 1);
      controls.target.copy(bounds.center);
      eye.position.copy(bounds.center).add(new THREE.Vector3(0, 0, Math.max(0.1, distance)));
      controls.update();
      draw();
    };
    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      eye.aspect = w / h;
      eye.updateProjectionMatrix();
      renderer.setSize(w, h);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    controls.addEventListener("change", draw);
    resize();
    scene.current = { reset, update: buffer => {
      const initial = !surface.geometry.boundingSphere;
      const next = geometry(buffer);
      surface.geometry.dispose();
      surface.geometry = next;
      if (initial) reset();
      else draw();
    }};
    return () => {
      observer.disconnect();
      controls.dispose();
      surface.material.dispose();
      surface.geometry.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      scene.current = null;
    };
  }, []);
  useEffect(() => {
    try { scene.current?.update(data); }
    catch { queueMicrotask(() => setFailure(true)); }
  }, [data]);
  return <div className="relative">
    <div ref={host} className="h-[58dvh] min-h-64 overflow-hidden rounded-2xl" />
    {failure && <p role="alert">Unable to draw the surface. Check WebGL and reload.</p>}
    <Button className="absolute right-3 top-3 bg-bar!" size="sm" onClick={() => scene.current?.reset()}>Reset view</Button>
  </div>;
}
