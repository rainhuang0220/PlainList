import { Line, Mesh } from 'three';

// The star field, light sources and environment survive a data refresh. A
// planet owns both its surface material and a separate child atmosphere.
export function releaseGalaxyObjects(planets: { mesh: Mesh | null }[], orbits: Line[]) {
  for (const object of [...planets.map(planet => planet.mesh), ...orbits]) {
    if (!object) continue;
    object.removeFromParent();
    object.traverse(child => {
      if (!(child instanceof Mesh || child instanceof Line)) return;
      child.geometry.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      for (const material of materials) material.dispose();
    });
  }
  planets.length = 0;
  orbits.length = 0;
}
