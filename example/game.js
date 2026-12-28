import { DUST, GRAVITY, HERO, JUMP, RUN_SPEED, WORLD } from './tuning.js';

const view = document.getElementById('view');
const ctx = view.getContext('2d');
const hero = { y: 0, vy: 0, flat: 0 };
const dust = [];
let spikes = [700, 1200, 1750];
let far = 0;
let last = performance.now();
let idle = 0; // the game plays itself until you press something

const jump = () => {
  if (hero.y === 0) hero.vy = JUMP;
};
addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    idle = -6;
    jump();
  }
});
view.addEventListener('pointerdown', () => {
  idle = -6;
  jump();
});

function step(dt) {
  far += RUN_SPEED * dt;
  idle += dt;
  if (hero.y > 0 || hero.vy > 0) {
    hero.vy -= GRAVITY * dt;
    hero.y += hero.vy * dt;
    if (hero.y <= 0) {
      hero.y = hero.vy = 0;
      hero.flat = 1;
      for (let i = 0; i < DUST.count; i++) {
        const a = Math.PI * Math.random();
        dust.push({ x: 0, y: 0, vx: Math.cos(a) * DUST.speed - RUN_SPEED * 0.4, vy: Math.sin(a) * DUST.speed, left: DUST.life });
      }
    }
  }
  hero.flat = Math.max(0, hero.flat - dt * 5);
  for (const d of dust) {
    d.x += d.vx * dt;
    d.y = Math.max(0, d.y + d.vy * dt);
    d.vy -= 700 * dt;
    d.left -= dt;
  }
  while (dust[0]?.left <= 0) dust.shift();
  spikes = spikes.map((x) => x - RUN_SPEED * dt);
  if (spikes[0] < -400) spikes = [...spikes.slice(1), spikes.at(-1) + 420 + Math.random() * 380];
  const reach = (RUN_SPEED * JUMP) / GRAVITY;
  if (idle > 0 && spikes.some((x) => x > 0 && x < reach)) jump();
}

function draw() {
  const w = (view.width = innerWidth);
  const h = (view.height = innerHeight);
  const floor = h * 0.74;
  const at = w * 0.28;
  ctx.fillStyle = WORLD.sky;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = WORLD.moon;
  ctx.beginPath();
  ctx.arc(w * 0.62, h * 0.24, WORLD.moonSize, 0, 7);
  ctx.fill();
  ctx.fillStyle = WORLD.hills;
  ctx.beginPath();
  ctx.moveTo(0, h);
  for (let x = 0; x <= w + 12; x += 12) {
    const t = (x + far * 0.25) / 170;
    ctx.lineTo(x, floor - WORLD.hillHeight * (0.6 + 0.4 * Math.sin(t) + 0.25 * Math.sin(t * 2.3)));
  }
  ctx.lineTo(w, h);
  ctx.fill();
  ctx.fillStyle = WORLD.ground;
  ctx.fillRect(0, floor, w, h - floor);
  ctx.fillStyle = WORLD.spike;
  for (const x of spikes) {
    ctx.beginPath();
    ctx.moveTo(at + x - 17, floor);
    ctx.lineTo(at + x, floor - WORLD.spikeHeight);
    ctx.lineTo(at + x + 17, floor);
    ctx.fill();
  }
  ctx.fillStyle = HERO.color;
  for (const d of dust) {
    ctx.globalAlpha = Math.max(0, d.left / DUST.life);
    ctx.fillRect(at + d.x, floor - d.y - DUST.size, DUST.size, DUST.size);
  }
  ctx.globalAlpha = 1;
  const tall = HERO.size * (1 - HERO.squash * hero.flat);
  const wide = HERO.size * (1 + HERO.squash * hero.flat);
  ctx.beginPath();
  ctx.roundRect(at - wide / 2, floor - hero.y - tall, wide, tall, HERO.size * 0.28);
  ctx.fill();
  ctx.fillStyle = WORLD.ground;
  ctx.fillRect(at + wide * 0.12, floor - hero.y - tall * 0.7, wide * 0.1, tall * 0.2);
  ctx.fillRect(at + wide * 0.32, floor - hero.y - tall * 0.7, wide * 0.1, tall * 0.2);
}

requestAnimationFrame(function loop(now) {
  requestAnimationFrame(loop);
  step(Math.min(0.03, (now - last) / 1000));
  last = now;
  draw();
});
