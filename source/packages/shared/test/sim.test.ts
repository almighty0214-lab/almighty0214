import { describe, expect, it } from 'vitest';
import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  BASE_SPEED,
  ENLARGED_GHOST_RADIUS,
  GHOST_GROWTH_MS,
  PLAYER_RADIUS,
  PICKUP_RESPAWN_MS,
  SHIELD_GRACE_MS,
  SPRINT_MULTIPLIER,
  STAMINA_MAX,
  STAMINA_SPRINT_MIN,
  TICK_MS,
  addPlayer,
  beginRound,
  SPAWN_POINTS,
  MAX_PLAYERS_PER_ROOM,
  clampMagnitude,
  createRoomState,
  defaultSimOptions,
  idleInput,
  removePlayer,
  playerRadius,
  resolveCircleRect,
  stepBody,
  stepRoom,
} from '../src/index';
import type { MovableBody, RoomState, SimEvent, SimOptions } from '../src/index';

function testOptions(overrides: Partial<SimOptions> = {}): SimOptions {
  return {
    ...defaultSimOptions(),
    countdownMs: 100,
    roundMs: 10_000,
    tagCooldownMs: 500,
    rng: () => 0, // deterministic: first player (by join order) is infected
    ...overrides,
  };
}

function makeBody(overrides: Partial<MovableBody> = {}): MovableBody {
  return {
    x: 800,
    y: 450,
    stamina: STAMINA_MAX,
    sprinting: false,
    input: idleInput(),
    ...overrides,
  };
}

function run(state: RoomState, ms: number, options: SimOptions): SimEvent[] {
  const events: SimEvent[] = [];
  for (let elapsed = 0; elapsed < ms; elapsed += TICK_MS) {
    events.push(...stepRoom(state, TICK_MS, options));
  }
  return events;
}

/** Step until the predicate holds (checked after every tick) or maxMs elapses. */
function runUntil(
  state: RoomState,
  options: SimOptions,
  predicate: () => boolean,
  maxMs = 30_000,
): SimEvent[] {
  const events: SimEvent[] = [];
  for (let elapsed = 0; elapsed < maxMs; elapsed += TICK_MS) {
    events.push(...stepRoom(state, TICK_MS, options));
    if (predicate()) return events;
  }
  throw new Error('runUntil: predicate never became true');
}

describe('clampMagnitude', () => {
  it('leaves unit and sub-unit vectors untouched', () => {
    expect(clampMagnitude(0.5, 0)).toEqual({ x: 0.5, y: 0 });
    expect(clampMagnitude(0, -1)).toEqual({ x: 0, y: -1 });
  });

  it('normalizes oversized vectors so diagonals are not faster', () => {
    const clamped = clampMagnitude(1, 1);
    expect(Math.hypot(clamped.x, clamped.y)).toBeCloseTo(1, 10);
  });
});

describe('stepBody movement', () => {
  it('moves at BASE_SPEED without sprint', () => {
    const body = makeBody({ input: { seq: 1, moveX: 1, moveY: 0, sprint: false } });
    const startX = body.x;
    for (let i = 0; i < 60; i++) stepBody(body, TICK_MS, []);
    expect(body.x - startX).toBeCloseTo(BASE_SPEED, 5);
  });

  it('moves at sprint speed while stamina lasts', () => {
    const body = makeBody({ input: { seq: 1, moveX: 1, moveY: 0, sprint: true } });
    const startX = body.x;
    for (let i = 0; i < 60; i++) stepBody(body, TICK_MS, []);
    expect(body.x - startX).toBeCloseTo(BASE_SPEED * SPRINT_MULTIPLIER, 5);
    expect(body.stamina).toBeLessThan(STAMINA_MAX);
  });

  it('clamps the body inside the arena', () => {
    const body = makeBody({
      x: ARENA_WIDTH - PLAYER_RADIUS - 1,
      input: { seq: 1, moveX: 1, moveY: 0, sprint: true },
    });
    for (let i = 0; i < 300; i++) stepBody(body, TICK_MS, []);
    expect(body.x).toBe(ARENA_WIDTH - PLAYER_RADIUS);
  });

  it('never exceeds sprint speed even for degenerate inputs', () => {
    const body = makeBody({ input: { seq: 1, moveX: 1, moveY: 1, sprint: true } });
    const start = { x: body.x, y: body.y };
    for (let i = 0; i < 60; i++) stepBody(body, TICK_MS, []);
    const travelled = Math.hypot(body.x - start.x, body.y - start.y);
    expect(travelled).toBeLessThanOrEqual(BASE_SPEED * SPRINT_MULTIPLIER + 1e-6);
  });
});

describe('stamina', () => {
  it('drains while sprinting and regenerates when walking', () => {
    const body = makeBody({ input: { seq: 1, moveX: 1, moveY: 0, sprint: true } });
    for (let i = 0; i < 120; i++) stepBody(body, TICK_MS, []);
    const drained = body.stamina;
    expect(drained).toBeLessThan(STAMINA_MAX);

    body.input = { seq: 2, moveX: 1, moveY: 0, sprint: false };
    for (let i = 0; i < 120; i++) stepBody(body, TICK_MS, []);
    expect(body.stamina).toBeGreaterThan(drained);
  });

  it('cannot start sprinting below the minimum threshold', () => {
    const body = makeBody({
      stamina: STAMINA_SPRINT_MIN - 1,
      input: { seq: 1, moveX: 1, moveY: 0, sprint: true },
    });
    stepBody(body, TICK_MS, []);
    expect(body.sprinting).toBe(false);
  });

  it('keeps sprinting below the threshold until stamina hits zero (hysteresis)', () => {
    const body = makeBody({
      stamina: STAMINA_SPRINT_MIN + 1,
      input: { seq: 1, moveX: 1, moveY: 0, sprint: true },
    });
    stepBody(body, TICK_MS, []);
    expect(body.sprinting).toBe(true);
    body.stamina = STAMINA_SPRINT_MIN - 5;
    stepBody(body, TICK_MS, []);
    expect(body.sprinting).toBe(true);
    body.stamina = 0;
    stepBody(body, TICK_MS, []);
    expect(body.sprinting).toBe(false);
  });
});

describe('resolveCircleRect', () => {
  const rect = { x: 100, y: 100, w: 200, h: 100 };

  it('returns null when there is no overlap', () => {
    expect(resolveCircleRect(50, 50, 10, rect)).toBeNull();
  });

  it('pushes a circle out of a rect edge', () => {
    const resolved = resolveCircleRect(95, 150, 10, rect);
    expect(resolved).not.toBeNull();
    expect(resolved!.x).toBeCloseTo(90, 5);
    expect(resolved!.y).toBe(150);
  });

  it('pushes a fully-contained circle out through the nearest face', () => {
    const resolved = resolveCircleRect(110, 150, 10, rect);
    expect(resolved).toEqual({ x: 90, y: 150 });
  });

  it('blocks walking through an obstacle', () => {
    const body = makeBody({ x: 60, y: 150, input: { seq: 1, moveX: 1, moveY: 0, sprint: false } });
    for (let i = 0; i < 600; i++) stepBody(body, TICK_MS, [rect]);
    expect(body.x).toBeLessThanOrEqual(rect.x - PLAYER_RADIUS + 1e-6);
  });
});

describe('infection rounds', () => {
  function setup(overrides: Partial<SimOptions> = {}) {
    const options = testOptions(overrides);
    const state = createRoomState();
    const a = addPlayer(state, 'a', 'Ada', options);
    const b = addPlayer(state, 'b', 'Bob', options);
    const c = addPlayer(state, 'c', 'Cy', options);
    return { state, options, a, b, c };
  }

  it('waits for the host and assigns one ghost when a small room starts', () => {
    const { state, options, a, b } = setup();
    run(state, 500, options);
    expect(state.phase).toBe('waiting');
    expect(beginRound(state, options)).toBe(true);
    expect(beginRound(state, options)).toBe(false);
    run(state, 200, options);
    expect(state.phase).toBe('playing');
    expect(a.infected).toBe(true);
    expect(b.infected).toBe(false);
    expect(state.immunityRemainingMs).toBeGreaterThan(0);
  });

  it('keeps the original ghost, delays spread by newly infected players, and ends when all turn', () => {
    const { state, options, a, b, c } = setup();
    beginRound(state, options);
    run(state, 200 + options.tagCooldownMs, options);
    a.x = 560;
    a.y = b.y = c.y = 500;
    b.x = 590;
    c.x = 620;
    const first = stepRoom(state, TICK_MS, options);
    expect(first).toContainEqual(
      expect.objectContaining({ type: 'tag', oldItId: 'a', newItId: 'b' }),
    );
    expect(a.infected).toBe(true);
    expect(b.infected).toBe(true);
    expect(c.infected).toBe(false);
    run(state, options.tagCooldownMs / 2, options);
    expect(c.infected).toBe(false);
    run(state, options.tagCooldownMs, options);
    expect(c.infected).toBe(true);
    expect(state.phase).toBe('podium');
    expect(state.winner).toBe('infected');
    expect(c.scoreMs).toBeGreaterThan(b.scoreMs);
  });

  it('awards the survivors at the deadline and seats spectators only in the next round', () => {
    const { state, options } = setup({ roundMs: 500 });
    beginRound(state, options);
    run(state, 200, options);
    const late = addPlayer(state, 'd', 'Dora', options);
    expect(late.spectator).toBe(true);
    runUntil(state, options, () => state.phase === 'podium');
    expect(state.winner).toBe('survivors');
    expect(state.podium.map((entry) => entry.id)).toEqual(['b', 'c', 'a']);
    expect(beginRound(state, options)).toBe(true);
    expect(late.spectator).toBe(false);
  });

  it('assigns a replacement when the only ghost leaves, then resets if only one player remains', () => {
    const { state, options, b } = setup();
    beginRound(state, options);
    run(state, 200, options);
    removePlayer(state, 'a');
    expect(b.infected).toBe(true);
    removePlayer(state, 'c');
    stepRoom(state, TICK_MS, options);
    expect(state.phase).toBe('waiting');
    expect(b.infected).toBe(false);
  });

  it('gives 50 players distinct safe spawn locations and assigns five ghosts', () => {
    const options = testOptions();
    const state = createRoomState();
    expect(SPAWN_POINTS.length).toBeGreaterThanOrEqual(MAX_PLAYERS_PER_ROOM);
    for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) addPlayer(state, String(i), 'Player', options);
    expect(beginRound(state, options)).toBe(true);
    const players = Object.values(state.players);
    expect(new Set(players.map(({ x, y }) => `${x},${y}`)).size).toBe(MAX_PLAYERS_PER_ROOM);
    expect(players.filter((player) => player.infected)).toHaveLength(5);
    const xs = players.map((player) => player.x);
    const ys = players.map((player) => player.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(ARENA_WIDTH * 0.7);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(ARENA_HEIGHT * 0.7);
    expect(
      players.every((player, index) =>
        players
          .slice(index + 1)
          .every((other) => Math.hypot(player.x - other.x, player.y - other.y) >= 180),
      ),
    ).toBe(true);
    expect(
      players.every(({ x, y }) =>
        options.obstacles.every((rect) => resolveCircleRect(x, y, PLAYER_RADIUS, rect) === null),
      ),
    ).toBe(true);
  });
});

describe('item mode', () => {
  function setup(kind: 'shield' | 'energy' | 'growth') {
    const options = testOptions({
      roundMs: 30_000,
      obstacles: [],
      spawnPoints: [
        { x: 700, y: 600 },
        { x: 400, y: 600 },
        { x: 900, y: 600 },
      ],
    });
    const state = createRoomState();
    const ghost = addPlayer(state, 'ghost', 'Ghost', options);
    const runner = addPlayer(state, 'runner', 'Runner', options);
    const other = addPlayer(state, 'other', 'Other', options);
    beginRound(state, options, 'items');
    state.pickups = [{ kind, position: { x: 400, y: 600 }, cooldownMs: 0 }];
    return { options, state, ghost, runner, other };
  }

  it('does not spawn items in classic mode and resets the shield between rounds', () => {
    const { options, state, runner } = setup('shield');
    run(state, options.countdownMs + 2 * TICK_MS, options);
    expect(runner.shielded).toBe(true);
    run(state, options.roundMs + TICK_MS, options);
    expect(state.phase).toBe('podium');
    expect(beginRound(state, options)).toBe(true);
    expect(state.mode).toBe('classic');
    expect(state.pickups).toEqual([]);
    expect(runner.shielded).toBe(false);
  });

  it('consumes a shield on first contact and only allows infection after the grace period', () => {
    const { options, state, ghost, runner } = setup('shield');
    run(state, options.countdownMs + options.tagCooldownMs + 2 * TICK_MS, options);
    expect(runner.shielded).toBe(true);
    ghost.x = runner.x;
    expect(stepRoom(state, TICK_MS, options).filter((event) => event.type === 'tag')).toEqual([]);
    expect(runner.shielded).toBe(false);
    expect(runner.shieldGraceMs).toBe(SHIELD_GRACE_MS);
    run(state, SHIELD_GRACE_MS / 2, options);
    expect(runner.infected).toBe(false);
    run(state, SHIELD_GRACE_MS / 2 + 2 * TICK_MS, options);
    expect(runner.infected).toBe(true);
  });

  it('replenishes only an eligible escapee and respawns after 12 seconds', () => {
    const { options, state, ghost, runner, other } = setup('energy');
    run(state, options.countdownMs + 2 * TICK_MS, options);
    expect(state.pickups[0]!.cooldownMs).toBe(0); // The runner is already full.
    ghost.x = 400;
    runner.x = 420;
    other.x = 409;
    ghost.stamina = runner.stamina = other.stamina = 20;
    stepRoom(state, TICK_MS, options);
    expect(other.stamina).toBe(STAMINA_MAX);
    expect(ghost.stamina).toBeLessThan(30);
    expect(runner.stamina).toBeLessThan(30);
    expect(state.pickups[0]!.cooldownMs).toBe(PICKUP_RESPAWN_MS);
    runner.x = 800;
    other.x = 900;
    run(state, PICKUP_RESPAWN_MS / 2, options);
    expect(state.pickups[0]!.cooldownMs).toBeGreaterThan(0);
    run(state, PICKUP_RESPAWN_MS / 2 + 2 * TICK_MS, options);
    expect(state.pickups[0]!.cooldownMs).toBe(0);
    expect(state.pickups[0]!.position).not.toEqual({ x: 400, y: 600 });
  });

  it('only grows ghosts, extends infection reach, and returns to normal size', () => {
    const { options, state, ghost, runner, other } = setup('growth');
    run(state, options.countdownMs + options.tagCooldownMs + 2 * TICK_MS, options);
    expect(runner.growthMs).toBe(0);
    expect(state.pickups[0]!.cooldownMs).toBe(0);
    ghost.x = runner.x + 42; // Outside normal reach of 36.
    stepRoom(state, TICK_MS, options);
    expect(runner.infected).toBe(false);
    ghost.x = runner.x + 34;
    runner.x = ghost.x + 42;
    stepRoom(state, TICK_MS, options);
    expect(ghost.growthMs).toBe(GHOST_GROWTH_MS);
    expect(runner.infected).toBe(true); // Inside enlarged reach of 45.
    expect(other.infected).toBe(false);
    run(state, GHOST_GROWTH_MS + TICK_MS, options);
    expect(playerRadius(ghost.growthMs)).toBe(PLAYER_RADIUS);
  });

  it('uses the larger radius against obstacles and arena bounds', () => {
    const rect = { x: 400, y: 500, w: 120, h: 100 };
    const body = makeBody({ x: 380, y: 550 });
    stepBody(body, TICK_MS, [rect], ENLARGED_GHOST_RADIUS);
    expect(body.x).toBeCloseTo(rect.x - ENLARGED_GHOST_RADIUS);
    body.x = 10;
    stepBody(body, TICK_MS, [], ENLARGED_GHOST_RADIUS);
    expect(body.x).toBe(ENLARGED_GHOST_RADIUS);
  });

  it('randomizes the starting items and avoids obstacles, players, and other items in a full room', () => {
    function layout(rng: () => number) {
      const options = testOptions({ rng, obstacles: defaultSimOptions().obstacles });
      const state = createRoomState();
      for (let i = 0; i < MAX_PLAYERS_PER_ROOM; i++) addPlayer(state, String(i), 'Player', options);
      beginRound(state, options, 'items');
      const positions = state.pickups.map((pickup) => {
        expect(pickup.cooldownMs).toBe(0);
        expect(pickup.position).not.toBeNull();
        return pickup.position!;
      });
      expect(state.pickups.filter(({ kind }) => kind === 'shield')).toHaveLength(4);
      expect(state.pickups.filter(({ kind }) => kind === 'energy')).toHaveLength(4);
      expect(state.pickups.filter(({ kind }) => kind === 'growth')).toHaveLength(2);
      for (const [index, position] of positions.entries()) {
        expect(position.x).toBeGreaterThan(PLAYER_RADIUS);
        expect(position.x).toBeLessThan(ARENA_WIDTH - PLAYER_RADIUS);
        expect(position.y).toBeGreaterThan(PLAYER_RADIUS);
        expect(position.y).toBeLessThan(ARENA_HEIGHT - PLAYER_RADIUS);
        expect(
          options.obstacles.every((rect) => !resolveCircleRect(position.x, position.y, 18, rect)),
        ).toBe(true);
        expect(
          Object.values(state.players).every(
            (player) => Math.hypot(player.x - position.x, player.y - position.y) >= 72,
          ),
        ).toBe(true);
        expect(
          positions
            .slice(index + 1)
            .every((other) => Math.hypot(other.x - position.x, other.y - position.y) >= 150),
        ).toBe(true);
      }
      return positions;
    }
    expect(layout(() => 0)).not.toEqual(layout(() => 0.9));
  });
});
