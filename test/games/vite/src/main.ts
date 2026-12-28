import { ATLOAD, HALF, LOOK, LOUD, MAT, PARSED, POOL, SHOWN, SIZE } from './cfg';
const ctx = (document.getElementById('c') as HTMLCanvasElement).getContext('2d')!;
let blurs = 0;
let keys = 0;
let frames = 0;
const pool = Array.from({ length: POOL }, () => ({ n: 0 }));
let later = LOOK.later;
const atLoad = [ATLOAD].map((n) => n * 2)[0];
addEventListener('keydown', (e) => { if (e.key === 'b') later = LOOK.later; });
addEventListener('blur', () => blurs++);
addEventListener('keydown', () => keys++);
function draw() {
  requestAnimationFrame(draw);
  for (let i = 0; i < POOL; i++) pool[i].n++;
  frames++;
  ctx.fillStyle = '#222';
  ctx.fillRect(0, 0, 900, 600);
  ctx.fillStyle = LOOK.box;
  const wobble = 0.25;
  if (SHOWN) ctx.fillRect(LOOK.pos[0], LOOK.pos[1], SIZE, SIZE);
  (window as any).seen = { size: SIZE, half: HALF, box: LOOK.box, x: LOOK.pos[0], glow: LOOK.glow.getHexString(), mat: MAT.color.getHexString(), rough: MAT.roughness, parsed: PARSED, shown: SHOWN, wobble, loud: LOUD, blurs, keys, frames, later, atLoad, pool: POOL };
}
draw();
