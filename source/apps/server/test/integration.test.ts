import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { ARENA_HEIGHT, ARENA_WIDTH } from '@tag-game/shared';
import type {
  ClientToServerEvents,
  GameMode,
  JoinResult,
  ServerToClientEvents,
  Snapshot,
} from '@tag-game/shared';
import { createGameServer } from '../src/server';
import type { RunningGameServer } from '../src/server';

type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

const PORT = 43158;
const URL = `http://127.0.0.1:${PORT}`;
const TAG_COOLDOWN_MS = 300;

let server: RunningGameServer;
const clients: TestClient[] = [];

function newClient(): TestClient {
  const socket: TestClient = connect(URL, { transports: ['websocket'], forceNew: true });
  clients.push(socket);
  return socket;
}

function join(socket: TestClient, nickname: string, roomCode?: string): Promise<JoinResult> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('join timed out')), 5000);
    socket.emit('join', roomCode ? { nickname, roomCode } : { nickname }, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function waitForSnapshot(
  socket: TestClient,
  predicate: (snapshot: Snapshot) => boolean,
  timeoutMs = 10_000,
): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('snapshot', handler);
      reject(new Error('timed out waiting for snapshot'));
    }, timeoutMs);
    const handler = (snapshot: Snapshot): void => {
      if (predicate(snapshot)) {
        clearTimeout(timer);
        socket.off('snapshot', handler);
        resolve(snapshot);
      }
    };
    socket.on('snapshot', handler);
  });
}

function startRound(socket: TestClient, mode: GameMode = 'classic') {
  return socket.timeout(4000).emitWithAck('startRound', mode);
}

beforeAll(async () => {
  server = await createGameServer({
    port: PORT,
    webDistPath: null,
    roomOptions: {
      countdownMs: 150,
      roundMs: 12_000,
      tagCooldownMs: TAG_COOLDOWN_MS,
      rng: () => 0,
    },
  });
});

afterAll(async () => {
  for (const client of clients) client.disconnect();
  await server.close();
});

describe('real clients against a running server', () => {
  it.each(['classic', 'items'] as const)(
    'plays %s with 50 moving clients and synchronized outcomes',
    async (mode) => {
      const host = newClient();
      const joined = await join(host, 'Host');
      if (!joined.ok) throw new Error(joined.error);

      const group = [host, ...Array.from({ length: 49 }, () => newClient())];
      const results = await Promise.all(
        group.slice(1).map((client, i) => join(client, `玩家 ${i + 2}`, joined.roomCode)),
      );
      const ids = [
        joined.selfId,
        ...results.map((result) => {
          if (!result.ok) throw new Error(result.error);
          return result.selfId;
        }),
      ];
      const rejected = await join(newClient(), 'Overflow', joined.roomCode);
      expect(rejected).toMatchObject({ ok: false, error: expect.stringContaining('已滿') });
      expect(await startRound(group[1]!)).toMatchObject({ ok: false });

      const latest = new Map<TestClient, Snapshot>();
      group.forEach((client) => client.on('snapshot', (snapshot) => latest.set(client, snapshot)));
      const started = Promise.all(
        group.map((client) => waitForSnapshot(client, (s) => s.phase === 'playing')),
      );
      expect(await startRound(host, mode)).toMatchObject({ ok: true });
      const initial = await started;
      expect(initial.every((snapshot) => snapshot.mode === mode)).toBe(true);
      expect(
        initial.every((snapshot) => snapshot.pickups.length === (mode === 'items' ? 10 : 0)),
      ).toBe(true);
      expect(
        initial.every(
          (snapshot) =>
            snapshot.players.length === 50 &&
            snapshot.players.filter((player) => player.infected).length === 5,
        ),
      ).toBe(true);

      const tally = new Map<TestClient, number>();
      group.forEach((client) =>
        client.on('tag', () => tally.set(client, (tally.get(client) ?? 0) + 1)),
      );
      let seq = 0;
      let inputPackets = 0;
      const driver = setInterval(() => {
        seq++;
        group.forEach((client, index) => {
          const self = latest.get(client)?.players.find((player) => player.id === ids[index]);
          if (!self) return;
          // Everyone moves toward the same open central corridor and keeps moving.
          const dx = ARENA_WIDTH / 2 + 90 * Math.cos(seq / 30 + index) - self.x;
          const dy = ARENA_HEIGHT / 2 + 90 * Math.sin(seq / 30 + index) - self.y;
          const norm = Math.max(1, Math.hypot(dx, dy));
          client.emit('input', {
            seq,
            moveX: dx / norm,
            moveY: dy / norm,
            sprint: index % 4 === 0,
          });
          inputPackets++;
        });
      }, 1000 / 60);
      try {
        const moving = await Promise.all(
          group.map((client) =>
            waitForSnapshot(client, (s) => s.lastSeq > 35 && s.phase === 'playing'),
          ),
        );
        expect(
          moving.every((snapshot, index) => {
            const prior = initial[index]!.players.find((player) => player.id === ids[index])!;
            const current = snapshot.players.find((player) => player.id === ids[index])!;
            return Math.hypot(prior.x - current.x, prior.y - current.y) > 10;
          }),
        ).toBe(true);
        const finished = await Promise.all(
          group.map((client) => waitForSnapshot(client, (s) => s.phase === 'podium', 15_000)),
        );
        const infections = tally.get(host) ?? 0;
        expect(infections).toBeGreaterThan(0);
        expect(group.every((client) => tally.get(client) === infections)).toBe(true);
        expect(
          finished.every(
            (snapshot) =>
              snapshot.winner === finished[0]!.winner &&
              snapshot.players.filter((player) => player.infected).length === 5 + infections,
          ),
        ).toBe(true);
        console.info(
          `${mode}: 50 clients, ${inputPackets} movement packets, ${infections} infections, ${finished[0]!.winner} won`,
        );
      } finally {
        clearInterval(driver);
        group.forEach((client) => client.disconnect());
      }
    },
    22_000,
  );

  it('transfers the host role if the original host leaves', async () => {
    const a = newClient();
    const joined = await join(a, 'Host');
    if (!joined.ok) throw new Error(joined.error);
    const b = newClient();
    const bResult = await join(b, 'Next host', joined.roomCode);
    if (!bResult.ok) throw new Error(bResult.error);
    const promoted = waitForSnapshot(b, (s) => s.hostId === bResult.selfId);
    a.disconnect();
    await promoted;
    expect(await startRound(b)).toMatchObject({ ok: false });
  });

  it('rejects joins to unknown rooms', async () => {
    const c = newClient();
    const result = await join(c, 'Zed', 'ZZZ2');
    expect(result.ok).toBe(false);
  });
});
