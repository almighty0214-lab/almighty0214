// src/index.ts
import { fileURLToPath } from "url";

// src/server.ts
import { createServer } from "http";
import { existsSync } from "fs";
import { networkInterfaces } from "os";
import express from "express";
import { Server } from "socket.io";

// ../../packages/shared/src/constants.ts
var ARENA_WIDTH = 2400;
var ARENA_HEIGHT = 1440;
var PLAYER_RADIUS = 18;
var ENLARGED_GHOST_RADIUS = 27;
var GHOST_GROWTH_MS = 8e3;
var GHOST_GROWTH_PICKUP_COUNT = 2;
var PICKUP_RADIUS = 18;
var PICKUP_RESPAWN_MS = 12e3;
var SHIELD_GRACE_MS = 1200;
var PICKUPS_PER_KIND = 4;
var BASE_SPEED = 230;
var SPRINT_MULTIPLIER = 1.6;
var STAMINA_MAX = 100;
var STAMINA_DRAIN_PER_S = 35;
var STAMINA_REGEN_PER_S = 22;
var STAMINA_SPRINT_MIN = 10;
var TAG_COOLDOWN_MS = 1800;
var TICK_RATE = 60;
var TICK_MS = 1e3 / TICK_RATE;
var SNAPSHOT_RATE = 20;
var SNAPSHOT_EVERY = TICK_RATE / SNAPSHOT_RATE;
var COUNTDOWN_MS = 3e3;
var ROUND_MS = 12e4;
var MAX_PLAYERS_PER_ROOM = 50;
var MAX_NICKNAME_LENGTH = 16;
var ROOM_CODE_LENGTH = 4;
var INPUT_QUEUE_MAX = 8;
var PLAYER_COLORS = [
  "#38bdf8",
  "#4ade80",
  "#facc15",
  "#c084fc",
  "#fb923c",
  "#f472b6",
  "#2dd4bf",
  "#a3e635"
];
var OBSTACLES = [
  { x: 330, y: 220, w: 145, h: 255 },
  { x: 560, y: 930, w: 165, h: 240 },
  { x: 790, y: 510, w: 145, h: 215 },
  { x: 1080, y: 240, w: 240, h: 100 },
  { x: 1080, y: 1100, w: 240, h: 100 },
  { x: 1465, y: 715, w: 145, h: 215 },
  { x: 1675, y: 270, w: 165, h: 240 },
  { x: 1925, y: 965, w: 145, h: 255 }
];
var SPAWN_COLUMNS = 11;
var SPAWN_ROWS = 7;
var SPAWN_MARGIN = 120;
var SPAWN_CLEARANCE = PLAYER_RADIUS + 28;
function distanceFromCenterSquared({ x, y }) {
  return (x - ARENA_WIDTH / 2) ** 2 + (y - ARENA_HEIGHT / 2) ** 2;
}
var SPAWN_POINTS = Array.from(
  { length: SPAWN_COLUMNS * SPAWN_ROWS },
  (_, index) => ({
    x: SPAWN_MARGIN + index % SPAWN_COLUMNS * (ARENA_WIDTH - 2 * SPAWN_MARGIN) / (SPAWN_COLUMNS - 1),
    y: SPAWN_MARGIN + Math.floor(index / SPAWN_COLUMNS) * (ARENA_HEIGHT - 2 * SPAWN_MARGIN) / (SPAWN_ROWS - 1)
  })
).filter(
  ({ x, y }) => OBSTACLES.every(
    (rect) => x < rect.x - SPAWN_CLEARANCE || x > rect.x + rect.w + SPAWN_CLEARANCE || y < rect.y - SPAWN_CLEARANCE || y > rect.y + rect.h + SPAWN_CLEARANCE
  )
).sort((a, b) => distanceFromCenterSquared(a) - distanceFromCenterSquared(b));

// ../../packages/shared/src/protocol.ts
import { z } from "zod";
var roomCodeSchema = z.string().length(ROOM_CODE_LENGTH).regex(/^[A-Za-z0-9]+$/).transform((code) => code.toUpperCase());
var joinMessageSchema = z.strictObject({
  nickname: z.string().trim().min(1).max(MAX_NICKNAME_LENGTH),
  roomCode: roomCodeSchema.optional()
});
var inputMessageSchema = z.strictObject({
  seq: z.number().int().min(0).max(2 ** 31),
  moveX: z.number().min(-1).max(1),
  moveY: z.number().min(-1).max(1),
  sprint: z.boolean()
});

// ../../packages/shared/src/sim.ts
function defaultSimOptions() {
  return {
    countdownMs: COUNTDOWN_MS,
    roundMs: ROUND_MS,
    tagCooldownMs: TAG_COOLDOWN_MS,
    spawnPoints: SPAWN_POINTS,
    obstacles: OBSTACLES,
    rng: Math.random
  };
}
function createRoomState() {
  return {
    phase: "waiting",
    phaseRemainingMs: 0,
    players: {},
    mode: "classic",
    pickups: [],
    winner: null,
    immunityRemainingMs: 0,
    roundNumber: 0,
    podium: [],
    nextJoinOrder: 0
  };
}
function idleInput() {
  return { seq: 0, moveX: 0, moveY: 0, sprint: false };
}
function activePlayers(state) {
  return Object.values(state.players).filter((player) => !player.spectator);
}
function addPlayer(state, id, nickname, options) {
  const joinOrder = state.nextJoinOrder++;
  const spawn = options.spawnPoints[joinOrder % options.spawnPoints.length] ?? { x: 100, y: 100 };
  const player = {
    id,
    nickname,
    colorIndex: joinOrder % PLAYER_COLORS.length,
    x: spawn.x,
    y: spawn.y,
    stamina: STAMINA_MAX,
    sprinting: false,
    spectator: state.phase !== "waiting",
    infected: false,
    infectionCooldownMs: 0,
    shielded: false,
    growthMs: 0,
    shieldGraceMs: 0,
    scoreMs: 0,
    input: idleInput(),
    lastSeq: 0,
    joinOrder
  };
  state.players[id] = player;
  return player;
}
function removePlayer(state, id) {
  const player = state.players[id];
  if (!player) return;
  delete state.players[id];
  if (player.infected && (state.phase === "countdown" || state.phase === "playing")) {
    const remaining = activePlayers(state);
    if (remaining.length >= 2 && !remaining.some((candidate) => candidate.infected)) {
      remaining[0].infected = true;
      remaining[0].infectionCooldownMs = 0;
      remaining[0].shielded = false;
      remaining[0].shieldGraceMs = 0;
    }
  }
}
function clampMagnitude(x, y) {
  const magnitude = Math.hypot(x, y);
  if (magnitude <= 1) return { x, y };
  return { x: x / magnitude, y: y / magnitude };
}
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
function resolveCircleRect(x, y, radius, rect) {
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
function playerRadius(growthMs) {
  return growthMs > 0 ? ENLARGED_GHOST_RADIUS : PLAYER_RADIUS;
}
function stepBody(body, dtMs, obstacles, radius = PLAYER_RADIUS) {
  const dt = dtMs / 1e3;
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
function computePodium(state) {
  return activePlayers(state).slice().sort((a, b) => b.scoreMs - a.scoreMs).map((player) => ({
    id: player.id,
    nickname: player.nickname,
    colorIndex: player.colorIndex,
    scoreMs: player.scoreMs
  }));
}
function beginRound(state, options, mode = "classic") {
  if (state.phase !== "waiting" && state.phase !== "podium") return false;
  const players = Object.values(state.players).sort((a, b) => a.joinOrder - b.joinOrder);
  if (players.length < 2) return false;
  state.phase = "countdown";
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
  for (let index = 0; index < Math.ceil(players.length / 12); index++) {
    const [chosen] = available.splice(Math.floor(options.rng() * available.length), 1);
    chosen.infected = true;
  }
  if (mode === "items") {
    for (let index = 0; index < PICKUPS_PER_KIND; index++) {
      state.pickups.push(
        { kind: "shield", position: null, cooldownMs: 0 },
        { kind: "energy", position: null, cooldownMs: 0 }
      );
    }
    for (let index = 0; index < GHOST_GROWTH_PICKUP_COUNT; index++) {
      state.pickups.push({ kind: "growth", position: null, cooldownMs: 0 });
    }
    for (const pickup of state.pickups) placePickup(pickup, state, players, options);
  }
  return true;
}
function backToWaiting(state, events) {
  state.phase = "waiting";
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
  events.push({ type: "phase", phase: "waiting" });
}
var PICKUP_GRID_SPACING = 160;
var PICKUP_EDGE_MARGIN = 80;
var PICKUP_PLAYER_CLEARANCE = 72;
var PICKUP_ITEM_CLEARANCE = 150;
var PICKUP_RETRY_MS = 500;
var PICKUP_CANDIDATES = [];
for (let y = PICKUP_EDGE_MARGIN; y <= ARENA_HEIGHT - PICKUP_EDGE_MARGIN; y += PICKUP_GRID_SPACING) {
  for (let x = PICKUP_EDGE_MARGIN; x <= ARENA_WIDTH - PICKUP_EDGE_MARGIN; x += PICKUP_GRID_SPACING) {
    PICKUP_CANDIDATES.push({ x, y });
  }
}
function distanceSquared(a, b) {
  return (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
}
function placePickup(pickup, state, players, options) {
  const activePositions = state.pickups.flatMap(
    ({ position, cooldownMs }) => position && cooldownMs === 0 ? [position] : []
  );
  const previousPosition = pickup.position;
  const candidates = PICKUP_CANDIDATES.filter(
    (point) => (!previousPosition || distanceSquared(point, previousPosition) >= PICKUP_ITEM_CLEARANCE ** 2) && options.obstacles.every(
      (rect) => !resolveCircleRect(point.x, point.y, PICKUP_RADIUS + 12, rect)
    ) && players.every((player) => distanceSquared(point, player) >= PICKUP_PLAYER_CLEARANCE ** 2) && activePositions.every(
      (position) => distanceSquared(point, position) >= PICKUP_ITEM_CLEARANCE ** 2
    )
  );
  const next = candidates[Math.floor(options.rng() * candidates.length)];
  if (next) pickup.position = next;
  pickup.cooldownMs = next ? 0 : PICKUP_RETRY_MS;
}
function canCollect(kind, player, obstacles) {
  if (kind === "growth") {
    const radius = ENLARGED_GHOST_RADIUS;
    return player.infected && player.growthMs === 0 && player.x >= radius && player.x <= ARENA_WIDTH - radius && player.y >= radius && player.y <= ARENA_HEIGHT - radius && obstacles.every((rect) => !resolveCircleRect(player.x, player.y, radius, rect));
  }
  return !player.infected && (kind === "shield" ? !player.shielded : player.stamina < STAMINA_MAX);
}
function collectPickups(state, active, dtMs, options) {
  for (const pickup of state.pickups) {
    if (pickup.cooldownMs > 0) {
      pickup.cooldownMs = Math.max(0, pickup.cooldownMs - dtMs);
      if (pickup.cooldownMs === 0) placePickup(pickup, state, active, options);
      continue;
    }
    const position = pickup.position;
    if (!position) continue;
    const reach = PLAYER_RADIUS + PICKUP_RADIUS;
    let closest;
    let closestDistance = reach ** 2;
    for (const player of active) {
      if (!canCollect(pickup.kind, player, options.obstacles)) continue;
      const distance = distanceSquared(player, position);
      if (distance > closestDistance || closest && distance === closestDistance) continue;
      closest = player;
      closestDistance = distance;
    }
    if (!closest) continue;
    if (pickup.kind === "shield") closest.shielded = true;
    else if (pickup.kind === "energy") closest.stamina = STAMINA_MAX;
    else closest.growthMs = GHOST_GROWTH_MS;
    pickup.cooldownMs = PICKUP_RESPAWN_MS;
  }
}
function stepRoom(state, dtMs, options) {
  const events = [];
  const active = activePlayers(state);
  switch (state.phase) {
    case "waiting": {
      for (const player of active) stepBody(player, dtMs, options.obstacles);
      break;
    }
    case "countdown": {
      state.phaseRemainingMs -= dtMs;
      if (active.length < 2) {
        backToWaiting(state, events);
        break;
      }
      if (state.phaseRemainingMs <= 0) {
        state.phase = "playing";
        state.phaseRemainingMs = options.roundMs;
        state.immunityRemainingMs = options.tagCooldownMs;
        events.push({ type: "phase", phase: "playing" });
      }
      break;
    }
    case "playing": {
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
            type: "tag",
            oldItId: chaser.id,
            newItId: player.id,
            x: (player.x + chaser.x) / 2,
            y: (player.y + chaser.y) / 2
          });
        }
      }
      const everyoneInfected = active.every((player) => player.infected);
      if (everyoneInfected || state.phaseRemainingMs <= 0) {
        state.phase = "podium";
        state.phaseRemainingMs = 0;
        state.podium = computePodium(state).slice(0, 5);
        state.winner = everyoneInfected ? "infected" : "survivors";
        events.push({ type: "phase", phase: "podium" });
      }
      break;
    }
    case "podium":
      break;
  }
  return events;
}

// src/rateLimit.ts
var TokenBucket = class {
  constructor(capacity, refillPerSecond, now = Date.now()) {
    this.capacity = capacity;
    this.refillPerSecond = refillPerSecond;
    this.tokens = capacity;
    this.lastRefill = now;
  }
  capacity;
  refillPerSecond;
  tokens;
  lastRefill;
  tryRemove(now = Date.now()) {
    const elapsedSeconds = Math.max(0, now - this.lastRefill) / 1e3;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSeconds * this.refillPerSecond);
    this.lastRefill = now;
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return true;
    }
    return false;
  }
};
var INPUT_BUCKET_CAPACITY = 180;
var INPUT_BUCKET_REFILL_PER_S = 90;

// src/room.ts
var Room = class {
  constructor(code, overrides = {}) {
    this.code = code;
    this.options = { ...defaultSimOptions(), ...overrides };
  }
  code;
  state = createRoomState();
  options;
  sockets = /* @__PURE__ */ new Map();
  inputQueues = /* @__PURE__ */ new Map();
  lastInputAt = /* @__PURE__ */ new Map();
  tickCount = 0;
  accumulatorMs = 0;
  lastPumpAt = 0;
  interval = null;
  get playerCount() {
    return this.sockets.size;
  }
  get isEmpty() {
    return this.sockets.size === 0;
  }
  join(socket, nickname) {
    this.sockets.set(socket.id, socket);
    this.inputQueues.set(socket.id, []);
    addPlayer(this.state, socket.id, nickname, this.options);
    void socket.join(this.code);
    if (!this.interval) this.start();
  }
  leave(socketId) {
    this.sockets.delete(socketId);
    this.inputQueues.delete(socketId);
    this.lastInputAt.delete(socketId);
    removePlayer(this.state, socketId);
    if (this.isEmpty) this.stop();
  }
  startRound(socketId, mode) {
    if (socketId !== this.hostId) return { ok: false, error: "\u53EA\u6709\u623F\u4E3B\u53EF\u4EE5\u958B\u59CB\u3002" };
    if (!beginRound(this.state, this.options, mode)) {
      return { ok: false, error: "\u9700\u8981\u81F3\u5C11\u5169\u4EBA\uFF0C\u4E14\u672C\u5C40\u5C1A\u672A\u958B\u59CB\u6216\u5DF2\u7D50\u675F\u3002" };
    }
    return { ok: true };
  }
  get hostId() {
    return this.sockets.keys().next().value ?? null;
  }
  /** Queue a validated input; one is consumed per tick. Bounded so a client cannot build a backlog. */
  queueInput(socketId, input) {
    const queue = this.inputQueues.get(socketId);
    if (!queue) return;
    if (queue.length >= INPUT_QUEUE_MAX) queue.shift();
    queue.push(input);
    this.lastInputAt.set(socketId, this.tickCount);
  }
  start() {
    this.lastPumpAt = Date.now();
    this.accumulatorMs = 0;
    this.interval = setInterval(this.pump, TICK_MS / 2);
  }
  stop() {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }
  pump = () => {
    const now = Date.now();
    let elapsed = now - this.lastPumpAt;
    this.lastPumpAt = now;
    if (elapsed > 250) elapsed = 250;
    this.accumulatorMs += elapsed;
    while (this.accumulatorMs >= TICK_MS) {
      this.accumulatorMs -= TICK_MS;
      this.tick();
    }
  };
  tick() {
    this.tickCount += 1;
    for (const [id, player] of Object.entries(this.state.players)) {
      const input = this.inputQueues.get(id)?.shift();
      if (input) {
        player.input = input;
        player.lastSeq = input.seq;
      } else if (this.tickCount - (this.lastInputAt.get(id) ?? 0) > 15) {
        player.input = idleInput();
      }
    }
    const events = stepRoom(this.state, TICK_MS, this.options);
    for (const event of events) {
      if (event.type === "tag") {
        for (const socket of this.sockets.values()) {
          socket.emit("tag", {
            oldItId: event.oldItId,
            newItId: event.newItId,
            x: event.x,
            y: event.y
          });
        }
      }
    }
    if (this.tickCount % SNAPSHOT_EVERY === 0) this.broadcastSnapshot();
  }
  broadcastSnapshot() {
    const players = Object.values(this.state.players).map((player) => ({
      id: player.id,
      nickname: player.nickname,
      colorIndex: player.colorIndex,
      x: player.x,
      y: player.y,
      stamina: player.stamina,
      sprinting: player.sprinting,
      spectator: player.spectator,
      infected: player.infected,
      shielded: player.shielded,
      growthMs: Math.ceil(player.growthMs),
      scoreMs: player.scoreMs
    }));
    const base = {
      tick: this.tickCount,
      phase: this.state.phase,
      phaseRemainingMs: Math.max(0, Math.round(this.state.phaseRemainingMs)),
      roundNumber: this.state.roundNumber,
      hostId: this.hostId,
      winner: this.state.winner,
      immunityMs: Math.max(0, Math.round(this.state.immunityRemainingMs)),
      players,
      mode: this.state.mode,
      pickups: this.state.phase === "playing" ? this.state.pickups.flatMap(
        ({ kind, position, cooldownMs }) => position && cooldownMs === 0 ? [{ kind, ...position }] : []
      ) : [],
      podium: this.state.podium
    };
    for (const [id, socket] of this.sockets) {
      socket.volatile.emit("snapshot", { ...base, lastSeq: this.state.players[id]?.lastSeq ?? 0 });
    }
  }
};

// src/roomManager.ts
var CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
var MAX_ROOMS = 200;
var RoomManager = class {
  constructor(roomOptions = {}) {
    this.roomOptions = roomOptions;
  }
  roomOptions;
  rooms = /* @__PURE__ */ new Map();
  get size() {
    return this.rooms.size;
  }
  create() {
    if (this.rooms.size >= MAX_ROOMS) return null;
    let code;
    do {
      code = this.generateCode();
    } while (this.rooms.has(code));
    const room = new Room(code, this.roomOptions);
    this.rooms.set(code, room);
    return room;
  }
  get(code) {
    return this.rooms.get(code);
  }
  /** Remove a socket from its room and garbage-collect the room when empty. */
  leave(room, socketId) {
    room.leave(socketId);
    if (room.isEmpty) this.rooms.delete(room.code);
  }
  closeAll() {
    for (const room of this.rooms.values()) room.stop();
    this.rooms.clear();
  }
  generateCode() {
    let code = "";
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    return code;
  }
};

// src/server.ts
async function createGameServer(options) {
  const app = express();
  app.get("/healthz", (_req, res) => {
    res.json({ ok: true });
  });
  app.get("/lan-addresses", (req, res) => {
    const remote = req.socket.remoteAddress ?? "";
    if (remote !== "::1" && !/^(?:::ffff:)?127\./.test(remote)) {
      res.status(403).end();
      return;
    }
    res.set("Cache-Control", "no-store");
    try {
      const addresses = Object.entries(networkInterfaces()).flatMap(
        ([name, interfaces]) => (interfaces ?? []).filter(
          ({ family, internal, address }) => family === "IPv4" && !internal && !address.startsWith("169.254.")
        ).map(({ address }) => ({ name, address }))
      );
      const preferWifi = ({ name }) => /wi-?fi|wlan|wireless|無線|^wl/i.test(name);
      addresses.sort((a, b) => Number(preferWifi(b)) - Number(preferWifi(a)));
      res.json(addresses);
    } catch {
      res.json([]);
    }
  });
  if (options.webDistPath && existsSync(options.webDistPath)) {
    app.use(express.static(options.webDistPath));
  }
  const httpServer = createServer(app);
  const io = new Server(httpServer, { serveClient: false });
  const manager = new RoomManager(options.roomOptions);
  io.on("connection", (socket) => {
    let room = null;
    const inputBucket = new TokenBucket(INPUT_BUCKET_CAPACITY, INPUT_BUCKET_REFILL_PER_S);
    const joinBucket = new TokenBucket(3, 0.5);
    socket.on("join", (raw, ack) => {
      if (typeof ack !== "function") return;
      if (!joinBucket.tryRemove()) {
        ack({ ok: false, error: "\u52A0\u5165\u64CD\u4F5C\u592A\u983B\u7E41\uFF0C\u8ACB\u7A0D\u7B49\u518D\u8A66\u3002" });
        return;
      }
      if (room) {
        ack({ ok: false, error: "\u4F60\u5DF2\u5728\u623F\u9593\u5167\u3002" });
        return;
      }
      const parsed = joinMessageSchema.safeParse(raw);
      if (!parsed.success) {
        ack({ ok: false, error: "\u8ACB\u6AA2\u67E5\u66B1\u7A31\u8207\u623F\u9593\u78BC\u3002" });
        return;
      }
      const { nickname, roomCode } = parsed.data;
      let target;
      if (roomCode) {
        target = manager.get(roomCode) ?? null;
        if (!target) {
          ack({ ok: false, error: `\u627E\u4E0D\u5230\u623F\u9593 ${roomCode}\u3002` });
          return;
        }
        if (target.playerCount >= MAX_PLAYERS_PER_ROOM) {
          ack({ ok: false, error: `\u623F\u9593 ${roomCode} \u5DF2\u6EFF\u3002` });
          return;
        }
      } else {
        target = manager.create();
        if (!target) {
          ack({ ok: false, error: "\u4F3A\u670D\u5668\u623F\u9593\u5DF2\u6EFF\uFF0C\u8ACB\u7A0D\u5F8C\u518D\u8A66\u3002" });
          return;
        }
      }
      target.join(socket, nickname);
      room = target;
      ack({ ok: true, roomCode: target.code, selfId: socket.id });
    });
    socket.on("startRound", (mode, ack) => {
      if (!room) return;
      if (typeof mode === "function") {
        mode(room.startRound(socket.id, "classic"));
        return;
      }
      if (typeof ack !== "function") return;
      if (mode !== "classic" && mode !== "items") {
        ack({ ok: false, error: "\u8ACB\u9078\u64C7\u6709\u6548\u7684\u904A\u6232\u6A21\u5F0F\u3002" });
        return;
      }
      ack(room.startRound(socket.id, mode));
    });
    socket.on("input", (raw) => {
      if (!room) return;
      if (!inputBucket.tryRemove()) return;
      const parsed = inputMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      room.queueInput(socket.id, parsed.data);
    });
    socket.on("disconnect", () => {
      if (room) {
        manager.leave(room, socket.id);
        room = null;
      }
    });
  });
  await new Promise((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, options.host ?? "0.0.0.0", () => {
      httpServer.removeListener("error", reject);
      resolve();
    });
  });
  return {
    port: httpServer.address().port,
    httpServer,
    io,
    close: async () => {
      manager.closeAll();
      io.disconnectSockets(true);
      await io.close();
      await new Promise((resolve) => {
        httpServer.close(() => {
          resolve();
        });
      });
    }
  };
}

// src/index.ts
var port = Number(process.env.PORT ?? 3e3);
var webDistPath = process.env.WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
var running = await createGameServer({ port, webDistPath });
console.log(`tag-game server listening on http://localhost:${running.port}`);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    void running.close().then(() => {
      process.exit(0);
    });
  });
}
