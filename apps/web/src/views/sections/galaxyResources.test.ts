import { describe, expect, it, vi } from 'vitest';
import { Line, Mesh, Scene } from 'three';
import { releaseGalaxyObjects } from './galaxyResources';

describe('galaxy scene rebuilds', () => {
  it('releases all twelve planets with their atmospheres and orbits, preserving persistent scene objects', () => {
    const scene = new Scene();
    const glow = new Mesh();
    scene.add(glow);
    const disposed = vi.fn();
    for (let iteration = 1; iteration <= 3; iteration += 1) {
      const planets = Array.from({ length: 12 }, () => ({ mesh: new Mesh().add(new Mesh()) }));
      const orbits = Array.from({ length: 12 }, () => new Line());
      for (const obj of [...planets.map(planet => planet.mesh), ...orbits]) {
        obj.traverse(child => {
          if (child instanceof Mesh || child instanceof Line) {
            child.geometry.addEventListener('dispose', disposed);
            child.material.addEventListener('dispose', disposed);
          }
        });
        scene.add(obj);
      }
      expect(scene.children).toHaveLength(25);
      releaseGalaxyObjects(planets, orbits);
      releaseGalaxyObjects(planets, orbits);
      expect(planets).toHaveLength(0);
      expect(orbits).toHaveLength(0);
      expect(scene.children).toEqual([glow]);
      expect(disposed).toHaveBeenCalledTimes(iteration * 12 * 3 * 2);
    }
  });
});
