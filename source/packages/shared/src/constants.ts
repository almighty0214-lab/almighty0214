import type { Rect, Vec2 } from './types';

/** Arena size in world units. */
export const ARENA_WIDTH = 2400;
export const ARENA_HEIGHT = 1440;

export const PLAYER_RADIUS = 18;
export const ENLARGED_GHOST_RADIUS = 27;
export const GHOST_GROWTH_MS = 8000;
export const GHOST_GROWTH_PICKUP_COUNT = 2;
export const PICKUP_RADIUS = 18;
export const PICKUP_RESPAWN_MS = 12_000;
export const SHIELD_GRACE_MS = 1200;
export const PICKUPS_PER_KIND = 4;

/** Base movement speed in world units per second. */
export const BASE_SPEED = 230;
export const SPRINT_MULTIPLIER = 1.6;

export const STAMINA_MAX = 100;
export const STAMINA_DRAIN_PER_S = 35;
export const STAMINA_REGEN_PER_S = 22;
/** Minimum stamina required to start sprinting (hysteresis so sprint does not flicker at 0). */
export const STAMINA_SPRINT_MIN = 10;

/** Grace period at round start and before newly infected players can spread infection. */
export const TAG_COOLDOWN_MS = 1800;

/** Authoritative simulation rate. */
export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;
/** Snapshot broadcast rate. */
export const SNAPSHOT_RATE = 20;
export const SNAPSHOT_EVERY = TICK_RATE / SNAPSHOT_RATE;

/** How far in the past remote players are rendered (interpolation buffer). */
export const INTERP_DELAY_MS = 100;

export const COUNTDOWN_MS = 3000;
export const ROUND_MS = 120_000;

export const MAX_PLAYERS_PER_ROOM = 50;
export const MAX_NICKNAME_LENGTH = 16;
export const ROOM_CODE_LENGTH = 4;

/** Server keeps at most this many unprocessed inputs per player (one is consumed per tick). */
export const INPUT_QUEUE_MAX = 8;

/** Distinct player colors on a dark arena. */
export const PLAYER_COLORS = [
  '#38bdf8',
  '#4ade80',
  '#facc15',
  '#c084fc',
  '#fb923c',
  '#f472b6',
  '#2dd4bf',
  '#a3e635',
] as const;

export const OBSTACLES: readonly Rect[] = [
  { x: 330, y: 220, w: 145, h: 255 },
  { x: 560, y: 930, w: 165, h: 240 },
  { x: 790, y: 510, w: 145, h: 215 },
  { x: 1080, y: 240, w: 240, h: 100 },
  { x: 1080, y: 1100, w: 240, h: 100 },
  { x: 1465, y: 715, w: 145, h: 215 },
  { x: 1675, y: 270, w: 165, h: 240 },
  { x: 1925, y: 965, w: 145, h: 255 },
];

// Fill the central lanes first in small rooms, then spread out as more players join.
const SPAWN_COLUMNS = 11;
const SPAWN_ROWS = 7;
const SPAWN_MARGIN = 120;
const SPAWN_CLEARANCE = PLAYER_RADIUS + 28;

function distanceFromCenterSquared({ x, y }: Vec2): number {
  return (x - ARENA_WIDTH / 2) ** 2 + (y - ARENA_HEIGHT / 2) ** 2;
}

export const SPAWN_POINTS: readonly Vec2[] = Array.from(
  { length: SPAWN_COLUMNS * SPAWN_ROWS },
  (_, index) => ({
    x:
      SPAWN_MARGIN +
      ((index % SPAWN_COLUMNS) * (ARENA_WIDTH - 2 * SPAWN_MARGIN)) / (SPAWN_COLUMNS - 1),
    y:
      SPAWN_MARGIN +
      (Math.floor(index / SPAWN_COLUMNS) * (ARENA_HEIGHT - 2 * SPAWN_MARGIN)) / (SPAWN_ROWS - 1),
  }),
)
  .filter(({ x, y }) =>
    OBSTACLES.every(
      (rect) =>
        x < rect.x - SPAWN_CLEARANCE ||
        x > rect.x + rect.w + SPAWN_CLEARANCE ||
        y < rect.y - SPAWN_CLEARANCE ||
        y > rect.y + rect.h + SPAWN_CLEARANCE,
    ),
  )
  .sort((a, b) => distanceFromCenterSquared(a) - distanceFromCenterSquared(b));
