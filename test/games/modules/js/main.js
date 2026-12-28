import { twice } from 'tiny';
import { LOOK, SPEED } from './cfg.js';

const ctx = document.getElementById('c').getContext('2d');
const { level } = await (await fetch('assets/level.json')).json();
let t = 0;
function loop() {
  requestAnimationFrame(loop);
  t += SPEED;
  ctx.clearRect(0, 0, 600, 300);
  ctx.fillStyle = LOOK.box;
  ctx.fillRect(t % 600, 100, LOOK.size, LOOK.size);
  window.seen = { speed: SPEED, size: LOOK.size, twice: twice(SPEED), level };
}
loop();
