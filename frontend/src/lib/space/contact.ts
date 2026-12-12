import * as THREE from "three";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";

/** Soft shade where things touch. See-through helpers (walls, glows, camera
 * views) are left out: they have no surface to touch anything with. */
export class ContactShadows extends GTAOPass {
  override render(...args: Parameters<GTAOPass["render"]>): void {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverseVisible((o) => {
      const material = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (material && !Array.isArray(material) && material.transparent) hidden.push(o);
    });
    for (const o of hidden) o.visible = false;
    super.render(...args);
    for (const o of hidden) o.visible = true;
  }
}
