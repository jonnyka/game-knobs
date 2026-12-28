/** How fast the ground runs, in pixels per second. */
export const RUN_SPEED = 330;
/** Upward speed at the start of a jump. */
export const JUMP = 820;
/** Pull back to the ground. */
export const GRAVITY = 2200;

export const HERO = {
  size: 46,
  color: '#ffb347',
  squash: 0.35, // how flat it gets when it lands
};

export const WORLD = {
  sky: '#16203a',
  moon: '#f4e9c9',
  moonSize: 58,
  hills: '#24345c',
  hillHeight: 90,
  ground: '#0d1526',
  spike: '#ff5d6c',
  spikeHeight: 52,
};

/** Dust that flies up on a landing. */
export const DUST = { count: 14, speed: 210, size: 6, life: 0.55 };
