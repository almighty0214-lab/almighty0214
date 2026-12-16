import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const port = 43219;
const endpoint = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['start.mjs'], {
  cwd: fileURLToPath(new URL('.', import.meta.url)),
  env: { ...process.env, PORT: String(port) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
child.stdout.on('data', (data) => { output += data; });
child.stderr.on('data', (data) => { output += data; });
const sockets = new Set();

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    sockets.add(ws);
    const timer = setTimeout(() => reject(new Error('WebSocket connection timeout')), 5000);
    const pending = new Map();
    let sequence = 0;
    const client = {
      snapshot: null,
      emit(event, data) { ws.send('42' + JSON.stringify([event, data])); },
      request(event, data) {
        return new Promise((accept, fail) => {
          const id = sequence++;
          const expiry = setTimeout(() => { pending.delete(id); fail(new Error('Request timeout')); }, 5000);
          pending.set(id, (result) => { clearTimeout(expiry); accept(result); });
          ws.send('42' + id + JSON.stringify([event, data]));
        });
      },
      close() { ws.close(); },
    };
    ws.onerror = () => reject(new Error('WebSocket error'));
    ws.onmessage = ({ data }) => {
      if (data.startsWith('0')) ws.send('40');
      else if (data.startsWith('40')) { clearTimeout(timer); resolve(client); }
      else if (data === '2') ws.send('3');
      else if (data.startsWith('43')) {
        const opening = data.indexOf('[');
        const id = Number(data.slice(2, opening));
        pending.get(id)?.(JSON.parse(data.slice(opening))[0]);
        pending.delete(id);
      } else if (data.startsWith('42')) {
        const [event, payload] = JSON.parse(data.slice(2));
        if (event === 'snapshot') client.snapshot = payload;
      }
    };
  });
}

async function until(predicate, message, timeout = 6000) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await delay(25);
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 40; attempt++) {
    try { ready = (await fetch(endpoint + '/healthz')).ok; } catch { /* starting */ }
    if (ready) break;
    await delay(100);
  }
  assert.ok(ready, output);
  assert.ok((await (await fetch(endpoint)).text()).includes('掃碼加入房間'));
  for (const mode of ['classic', 'items']) {
    const clients = await Promise.all(Array.from({ length: 50 }, connect));
    try {
      const hostJoin = await clients[0].request('join', { nickname: 'Host' });
      assert.ok(hostJoin.ok);
      const joins = await Promise.all(clients.slice(1).map((client, index) =>
        client.request('join', { nickname: 'Player ' + index, roomCode: hostJoin.roomCode }),
      ));
      assert.ok(joins.every((joined) => joined.ok));
      const ids = [hostJoin.selfId, ...joins.map((joined) => joined.selfId)];
      assert.equal((await clients[0].request('startRound', mode)).ok, true);
      await until(() => clients.every((client) => client.snapshot?.phase === 'playing'), 'Round did not start');
      assert.ok(clients.every((client) => client.snapshot.players.length === 50));
      assert.ok(clients.every((client) => client.snapshot.mode === mode));
      assert.ok(clients.every((client) => client.snapshot.phaseRemainingMs > 118000 &&
        client.snapshot.phaseRemainingMs <= 120000));
      assert.ok(clients.every((client) => client.snapshot.pickups.length === (mode === 'items' ? 10 : 0)));
      const initial = clients.map((client, index) =>
        client.snapshot.players.find((player) => player.id === ids[index]),
      );
      let seq = 0;
      const driver = setInterval(() => {
        seq++;
        clients.forEach((client, index) => {
          client.emit('input', { seq, moveX: index % 2 === 0 ? 1 : -1, moveY: 0, sprint: false });
        });
      }, 50);
      try {
        await until(() => clients.every((client) => client.snapshot?.lastSeq >= 35), 'Input synchronization timeout');
        const moved = clients.filter((client, index) => {
          const player = client.snapshot.players.find((entry) => entry.id === ids[index]);
          return Math.abs(player.x - initial[index].x) > 10;
        });
        assert.ok(moved.length >= 40, `Only ${moved.length} players moved`);
        console.log(`${mode}: 50 players joined, countdown 120 seconds, ${moved.length} moved.`);
      } finally { clearInterval(driver); }
    } finally {
      clients.forEach((client) => client.close());
    }
    await delay(100);
  }
} finally {
  for (const socket of sockets) socket.close();
  child.kill('SIGTERM');
}
