import type * as THREE from "three";

/**
 * Move the near plane out as the camera zooms out. Depth precision is spent
 * mostly right in front of the near plane, so a fixed close one makes surfaces
 * a few millimetres apart flicker through each other when seen from far away.
 */
export function fitNear(camera: THREE.PerspectiveCamera, target: THREE.Vector3, closest: number) {
  const near = Math.max(closest, camera.position.distanceTo(target) * 0.02);
  if (Math.abs(near - camera.near) < camera.near * 0.05) return;
  camera.near = near;
  camera.updateProjectionMatrix();
}
