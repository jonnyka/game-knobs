const LOOK = { box: '#ff8800', size: 40 };
const ctx = document.getElementById('c').getContext('2d');
let t = 0;
import('./extra.js').then((m) => { window.extra = m.EXTRA; });
function loop() {
  requestAnimationFrame(loop);
  t += SPEED;
  ctx.clearRect(0, 0, 600, 300);
  ctx.fillStyle = LOOK.box;
  ctx.fillRect(t % 600, 100, LOOK.size, LOOK.size);
  window.seen = { speed: SPEED, size: LOOK.size, extra: window.extra };
}
loop();
