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
  const scene = useRef<{ update: (buffer: ArrayBuffer) => void; reset: (side?: boolean) => void; toggle: (points: boolean) => void } | null>(null);
  const [cloud, setCloud] = useState(false);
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
    const points = new THREE.Points(new THREE.BufferGeometry(),
      new THREE.PointsMaterial({ vertexColors: true, size: 2, sizeAttenuation: false }));
    points.visible = false;
    world.add(surface, points);
    const draw = () => renderer.render(world, eye);
    const reset = (side = false) => {
      // Median scene depth is normalized to one. Keep the original viewpoint
      // stable across frames, even if far-away background points change.
      controls.target.set(0, 0, -1);
      eye.position.set(side ? 0.5 : 0, side ? 0.12 : 0, side ? 0.15 : 0);
      controls.update();
      draw();
    };
    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      eye.aspect = w / h;
      eye.fov = Math.max(56, 2 * Math.atan(0.93 / eye.aspect) * 180 / Math.PI);
      eye.updateProjectionMatrix();
      renderer.setSize(w, h);
      draw();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    controls.addEventListener("change", draw);
    resize();
    scene.current = { reset, toggle: showPoints => {
      points.visible = showPoints;
      surface.visible = !showPoints;
      draw();
    }, update: buffer => {
      const initial = !surface.geometry.boundingSphere;
      const next = geometry(buffer);
      surface.geometry.dispose();
      surface.geometry = next;
      points.geometry.dispose();
      points.geometry = new THREE.BufferGeometry();
      points.geometry.setAttribute("position", next.getAttribute("position"));
      points.geometry.setAttribute("color", next.getAttribute("color"));
      if (initial) reset();
      else draw();
    }};
    return () => {
      observer.disconnect();
      controls.dispose();
      points.geometry.dispose();
      points.material.dispose();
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
    <div className="absolute right-3 top-3 flex gap-1 rounded-2xl bg-bar p-1">
      <Button size="sm" onClick={() => {
        scene.current?.toggle(!cloud);
        setCloud(!cloud);
      }}>{cloud ? "Mesh" : "Point cloud"}</Button>
      <Button size="sm" onClick={() => scene.current?.reset(true)}>Side view</Button>
      <Button size="sm" onClick={() => scene.current?.reset()}>Reset view</Button>
    </div>
  </div>;
}
