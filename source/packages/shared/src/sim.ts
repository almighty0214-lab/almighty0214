import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  BASE_SPEED,
  COUNTDOWN_MS,
  ENLARGED_GHOST_RADIUS,
  GHOST_GROWTH_MS,
  GHOST_GROWTH_PICKUP_COUNT,
  OBSTACLES,
  PICKUP_RADIUS,
  PICKUP_RESPAWN_MS,
  PICKUPS_PER_KIND,
  PLAYER_COLORS,
  PLAYER_RADIUS,
  ROUND_MS,
  SHIELD_GRACE_MS,
  SPAWN_POINTS,
  SPRINT_MULTIPLIER,
  STAMINA_DRAIN_PER_S,
  STAMINA_MAX,
  STAMINA_REGEN_PER_S,
  STAMINA_SPRINT_MIN,
  TAG_COOLDOWN_MS,
} from './constants';
import type {
  GameMode,
  MovableBody,
  PickupSlot,
  PlayerInput,
  PodiumEntry,
  Rect,
  RoomState,
  SimEvent,
  SimOptions,
  SimPlayer,
  Vec2,
} from './types';

export function defaultSimOptions(): SimOptions {
  return {
    countdownMs: COUNTDOWN_MS,
    roundMs: ROUND_MS,
    tagCooldownMs: TAG_COOLDOWN_MS,
    spawnPoints: SPAWN_POINTS,
    obstacles: OBSTACLES,
    rng: Math.random,
  };
}

export function createRoomState(): RoomState {
  return {
    phase: 'waiting',
    phaseRemainingMs: 0,
    players: {},
    mode: 'classic',
    pickups: [],
    winner: null,
    immunityRemainingMs: 0,
    roundNumber: 0,
    podium: [],
    nextJoinOrder: 0,
  };
}

export function idleInput(): PlayerInput {
  return { seq: 0, moveX: 0, moveY: 0, sprint: false };
}

export function activePlayers(state: RoomState): SimPlayer[] {
  return Object.values(state.players).filter((player) => !player.spectator);
}

/** Players who join mid-round spectate until the next countdown. */
export function addPlayer(
  state: RoomState,
  id: string,
  nickname: string,
  options: SimOptions,
): SimPlayer {
  const joinOrder = state.nextJoinOrder++;
  const spawn = options.spawnPoints[joinOrder % options.spawnPoints.length] ?? { x: 100, y: 100 };
  const player: SimPlayer = {
    id,
    nickname,
    colorIndex: joinOrder % PLAYER_COLORS.length,
    x: spawn.x,
    y: spawn.y,
    stamina: STAMINA_MAX,
    sprinting: false,
    spectator: state.phase !== 'waiting',
    infected: false,
    infectionCooldownMs: 0,
    shielded: false,
    growthMs: 0,
    shieldGraceMs: 0,
    scoreMs: 0,
    input: idleInput(),
    lastSeq: 0,
    joinOrder,
  };
  state.players[id] = player;
  return player;
}

export function removePlayer(state: RoomState, id: string): void {
  const player = state.players[id];
  if (!player) return;
  delete state.players[id];
  if (player.infected && (state.phase === 'countdown' || state.phase === 'playing')) {
    const remaining = activePlayers(state);
    if (remaining.length >= 2 && !remaining.some((candidate) => candidate.infected)) {
      remaining[0]!.infected = true;
      remaining[0]!.infectionCooldownMs = 0;
      remaining[0]!.shielded = false;
      remaining[0]!.shieldGraceMs = 0;
    }
  }
}

export function clampMagnitude(x: number, y: number): Vec2 {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= 1) return { x, y };
  return { x: x / magnitude, y: y / magnitude };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Push a circle out of a rectangle. Returns the corrected center, or null if
 * there is no overlap.
 */
export function resolveCircleRect(x: number, y: number, radius: number, rect: Rect): Vec2 | null {
  const closestX = clamp(x, rect.x, rect.x + rect.w);
  const closestY = clamp(y, rect.y, rect.y + rect.h);
  const dx = x - closestX;
  const dy = y - closestY;
  const d2 = dx * dx + dy * dy;
  if (d2 >= radius * radius) return null;
  if (d2 > 0) {
    const distance = Math.sqrt(d2);
    const push = (radius - distance) / distance;
    return { x: x + dx * push, y: y + dy * push };
  }
  // Center is inside the rect: exit through the face with the least penetration.
  const left = x - rect.x;
  const right = rect.x + rect.w - x;
  const top = y - rect.y;
  const bottom = rect.y + rect.h - y;
  const least = Math.min(left, right, top, bottom);
  if (least === left) return { x: rect.x - radius, y };
  if (least === right) return { x: rect.x + rect.w + radius, y };
  if (least === top) return { x, y: rect.y - radius };
  return { x, y: rect.y + rect.h + radius };
}

export function playerRadius(growthMs: number): number {
  return growthMs > 0 ? ENLARGED_GHOST_RADIUS : PLAYER_RADIUS;
}

/**
 * Integrate one body for dtMs using its current input. Deterministic and pure
 * with respect to its arguments — the exact same code runs on the server (as
 * the authority) and on the client (as the prediction).
 */
export function stepBody(
  body: MovableBody,
  dtMs: number,
  obstacles: readonly Rect[],
  radius = PLAYER_RADIUS,
): void {
  const dt = dtMs / 1000;
  const move = clampMagnitude(body.input.moveX, body.input.moveY);
  const moving = move.x !== 0 || move.y !== 0;

  if (body.input.sprint && moving) {
    body.sprinting = body.sprinting ? body.stamina > 0 : body.stamina >= STAMINA_SPRINT_MIN;
  } else {
    body.sprinting = false;
  }
  if (body.sprinting) {
    body.stamina = Math.max(0, body.stamina - STAMINA_DRAIN_PER_S * dt);
  } else {
    body.stamina = Math.min(STAMINA_MAX, body.stamina + STAMINA_REGEN_PER_S * dt);
  }

  const speed = BASE_SPEED * (body.sprinting ? SPRINT_MULTIPLIER : 1);
  body.x += move.x * speed * dt;
  body.y += move.y * speed * dt;

  body.x = clamp(body.x, radius, ARENA_WIDTH - radius);
  body.y = clamp(body.y, radius, ARENA_HEIGHT - radius);
  for (const rect of obstacles) {
    const resolved = resolveCircleRect(body.x, body.y, radius, rect);
    if (resolved) {
      body.x = resolved.x;
      body.y = resolved.y;
    }
  }
}

function computePodium(state: RoomState): PodiumEntry[] {
  return activePlayers(state)
    .slice()
    .sort((a, b) => b.scoreMs - a.scoreMs)
    .map((player) => ({
      id: player.id,
      nickname: player.nickname,
      colorIndex: player.colorIndex,
      scoreMs: player.scoreMs,
    }));
}

export function beginRound(
  state: RoomState,
  options: SimOptions,
  mode: GameMode = 'classic',
): boolean {
  if (state.phase !== 'waiting' && state.phase !== 'podium') return false;
  const players = Object.values(state.players).sort((a, b) => a.joinOrder - b.joinOrder);
  if (players.length < 2) return false;

  state.phase = 'countdown';
  state.mode = mode;
  state.pickups = [];
  state.phaseRemainingMs = options.countdownMs;
  state.roundNumber += 1;
  state.podium = [];
  state.winner = null;
  state.immunityRemainingMs = 0;
  const available = players.slice();
  players.forEach((player, index) => {
    player.spectator = false;
    const spawn = options.spawnPoints[index % options.spawnPoints.length];
    if (spawn) {
      player.x = spawn.x;
      player.y = spawn.y;
    }
    player.stamina = STAMINA_MAX;
    player.sprinting = false;
    player.scoreMs = 0;
    player.infected = false;
    player.infectionCooldownMs = 0;
    player.shielded = false;
    player.growthMs = 0;
    player.shieldGraceMs = 0;
  });
  // One initial ghost per 12 players (up to five in a full room).
  for (let index = 0; index < Math.ceil(players.length / 12); index++) {
    const [chosen] = available.splice(Math.floor(options.rng() * available.length), 1);
    chosen!.infected = true;
  }
  if (mode === 'items') {
    for (let index = 0; index < PICKUPS_PER_KIND; index++) {
      state.pickups.push(
        { kind: 'shield', position: null, cooldownMs: 0 },
        { kind: 'energy', position: null, cooldownMs: 0 },
      );
    }
    for (let index = 0; index < GHOST_GROWTH_PICKUP_COUNT; index++) {
      state.pickups.push({ kind: 'growth', position: null, cooldownMs: 0 });
    }
    for (const pickup of state.pickups) placePickup(pickup, state, players, options);
  }
  return true;
}

function backToWaiting(state: RoomState, events: SimEvent[]): void {
  state.phase = 'waiting';
  state.pickups = [];
  state.phaseRemainingMs = 0;
  state.winner = null;
  state.immunityRemainingMs = 0;
  state.podium = [];
  for (const player of Object.values(state.players)) {
    player.spectator = false;
    player.infected = false;
    player.shielded = false;
    player.growthMs = 0;
    player.shieldGraceMs = 0;
    player.scoreMs = 0;
  }
  events.push({ type: 'phase', phase: 'waiting' });
}

const PICKUP_GRID_SPACING = 160;
const PICKUP_EDGE_MARGIN = 80;
const PICKUP_PLAYER_CLEARANCE = 72;
const PICKUP_ITEM_CLEARANCE = 150;
const PICKUP_RETRY_MS = 500;
const PICKUP_CANDIDATES: Vec2[] = [];
for (let y = PICKUP_EDGE_MARGIN; y <= ARENA_HEIGHT - PICKUP_EDGE_MARGIN; y += PICKUP_GRID_SPACING) {
  for (
    let x = PICKUP_EDGE_MARGIN;
    x <= ARENA_WIDTH - PICKUP_EDGE_MARGIN;
    x += PICKUP_GRID_SPACING
  ) {
    PICKUP_CANDIDATES.push({ x, y });
  }
}

function distanceSquared(a: Vec2, b: Vec2): number {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}

function placePickup(
  pickup: PickupSlot,
  state: RoomState,
  players: SimPlayer[],
  options: SimOptions,
): void {
  const activePositions = state.pickups.flatMap(({ position, cooldownMs }) =>
    position && cooldownMs === 0 ? [position] : [],
  );
  const previousPosition = pickup.position;
  const candidates = PICKUP_CANDIDATES.filter(
    (point) =>
      (!previousPosition ||
        distanceSquared(point, previousPosition) >= PICKUP_ITEM_CLEARANCE ** 2) &&
      options.obstacles.every(
        (rect) => !resolveCircleRect(point.x, point.y, PICKUP_RADIUS + 12, rect),
      ) &&
      players.every((player) => distanceSquared(point, player) >= PICKUP_PLAYER_CLEARANCE ** 2) &&
      activePositions.every(
        (position) => distanceSquared(point, position) >= PICKUP_ITEM_CLEARANCE ** 2,
      ),
  );
  const next = candidates[Math.floor(options.rng() * candidates.length)];
  if (next) pickup.position = next;
  pickup.cooldownMs = next ? 0 : PICKUP_RETRY_MS;
}

function canCollect(
  kind: PickupSlot['kind'],
  player: SimPlayer,
  obstacles: readonly Rect[],
): boolean {
  if (kind === 'growth') {
    const radius = ENLARGED_GHOST_RADIUS;
    return (
      player.infected &&
      player.growthMs === 0 &&
      player.x >= radius &&
      player.x <= ARENA_WIDTH - radius &&
      player.y >= radius &&
      player.y <= ARENA_HEIGHT - radius &&
      obstacles.every((rect) => !resolveCircleRect(player.x, player.y, radius, rect))
    );
  }
  return !player.infected && (kind === 'shield' ? !player.shielded : player.stamina < STAMINA_MAX);
}

function collectPickups(
  state: RoomState,
  active: SimPlayer[],
  dtMs: number,
  options: SimOptions,
): void {
  for (const pickup of state.pickups) {
    if (pickup.cooldownMs > 0) {
      pickup.cooldownMs = Math.max(0, pickup.cooldownMs - dtMs);
      if (pickup.cooldownMs === 0) placePickup(pickup, state, active, options);
      continue;
    }

    const position = pickup.position;
    if (!position) continue;
    const reach = PLAYER_RADIUS + PICKUP_RADIUS;
    let closest: SimPlayer | undefined;
    let closestDistance = reach ** 2;
    for (const player of active) {
      if (!canCollect(pickup.kind, player, options.obstacles)) continue;
      const distance = distanceSquared(player, position);
      if (distance > closestDistance || (closest && distance === closestDistance)) continue;
      closest = player;
      closestDistance = distance;
    }
    if (!closest) continue;
    if (pickup.kind === 'shield') closest.shielded = true;
    else if (pickup.kind === 'energy') closest.stamina = STAMINA_MAX;
    else closest.growthMs = GHOST_GROWTH_MS;
    pickup.cooldownMs = PICKUP_RESPAWN_MS;
  }
}

/**
 * Advance the authoritative room simulation by dtMs. Pure with respect to its
 * inputs (mutates `state`, returns the events that happened this step).
 *
 * The host starts each countdown. The simulation advances play and declares the winner.
 */
export function stepRoom(state: RoomState, dtMs: number, options: SimOptions): SimEvent[] {
  const events: SimEvent[] = [];
  const active = activePlayers(state);

  switch (state.phase) {
    case 'waiting': {
      for (const player of active) stepBody(player, dtMs, options.obstacles);
      break;
    }

    case 'countdown': {
      // Players are frozen on their spawn points until the round starts.
      state.phaseRemainingMs -= dtMs;
      if (active.length < 2) {
        backToWaiting(state, events);
        break;
      }
      if (state.phaseRemainingMs <= 0) {
        state.phase = 'playing';
        state.phaseRemainingMs = options.roundMs;
        state.immunityRemainingMs = options.tagCooldownMs;
        events.push({ type: 'phase', phase: 'playing' });
      }
      break;
    }

    case 'playing': {
      if (active.length < 2) {
        backToWaiting(state, events);
        break;
      }
      for (const player of active) {
        player.growthMs = Math.max(0, player.growthMs - dtMs);
        stepBody(player, dtMs, options.obstacles, playerRadius(player.growthMs));
      }

      state.immunityRemainingMs = Math.max(0, state.immunityRemainingMs - dtMs);
      for (const player of active) {
        player.infectionCooldownMs = Math.max(0, player.infectionCooldownMs - dtMs);
        player.shieldGraceMs = Math.max(0, player.shieldGraceMs - dtMs);
        if (!player.infected) player.scoreMs += Math.min(dtMs, state.phaseRemainingMs);
      }

      if (state.phaseRemainingMs > dtMs) collectPickups(state, active, dtMs, options);

      // Only ghosts that were already infectious at the start of the step can spread it.
      const chasers = active.filter((player) => player.infected && player.infectionCooldownMs <= 0);
      state.phaseRemainingMs = Math.max(0, state.phaseRemainingMs - dtMs);
      if (state.immunityRemainingMs <= 0 && state.phaseRemainingMs > 0) {
        for (const player of active) {
          if (player.infected || player.shieldGraceMs > 0) continue;
          const chaser = chasers.find((candidate) => {
            const reach = PLAYER_RADIUS + playerRadius(candidate.growthMs);
            return distanceSquared(player, candidate) <= reach ** 2;
          });
          if (!chaser) continue;
          if (player.shielded) {
            player.shielded = false;
            player.shieldGraceMs = SHIELD_GRACE_MS;
            continue;
          }
          player.infected = true;
          player.infectionCooldownMs = options.tagCooldownMs;
          events.push({
            type: 'tag',
            oldItId: chaser.id,
            newItId: player.id,
            x: (player.x + chaser.x) / 2,
            y: (player.y + chaser.y) / 2,
          });
        }
      }

      const everyoneInfected = active.every((player) => player.infected);
      if (everyoneInfected || state.phaseRemainingMs <= 0) {
        state.phase = 'podium';
        state.phaseRemainingMs = 0;
        state.podium = computePodium(state).slice(0, 5);
        state.winner = everyoneInfected ? 'infected' : 'survivors';
        events.push({ type: 'phase', phase: 'podium' });
      }
      break;
    }

    case 'podium':
      break; // Host decides when to start the next round.
  }

  return events;
}
