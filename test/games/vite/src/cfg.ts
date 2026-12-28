import * as THREE from 'three';
/** Box edge in pixels. */
export const SIZE = 80;
export const HALF = SIZE * 0.5;
export const LOOK = {
  // colour of the box
  box: '#ff8800',
  pos: [100, 120],
  later: 5,
  glow: new THREE.Color(0x112233),
};
export const MAT = new THREE.MeshStandardMaterial({ color: 0x445566, roughness: 0.4 });
export const LOUD = Math.round(3.7);
const hex = (s: string) => Number.parseInt(s.slice(1), 16);
export const PARSED = hex('#0a0b0c');
export const SHOWN = true;
export const ATLOAD = 3;
export const POOL = 3;
