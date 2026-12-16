import './style.css';
import { SnapshotBuffer } from '@tag-game/shared';
import { Hud } from './hud';
import { createInputController } from './input';
import { NetClient } from './net';
import { LocalPredictor } from './prediction';
import { Renderer } from './renderer';

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

const menu = element<HTMLDivElement>('menu');
const menuError = element<HTMLParagraphElement>('menu-error');
const nicknameInput = element<HTMLInputElement>('nickname');
const codeInput = element<HTMLInputElement>('code');
const createButton = element<HTMLButtonElement>('btn-create');
const joinButton = element<HTMLButtonElement>('btn-join');

// A shared link like https://…/#ABCD prefills the room code.
const hashCode = location.hash.replace('#', '').trim().toUpperCase();
if (/^[A-Z0-9]{4}$/.test(hashCode)) codeInput.value = hashCode;
nicknameInput.value = sessionStorage.getItem('tagNickname') ?? '';
if (new URLSearchParams(location.search).has('disconnected')) {
  showMenuError('連線已中斷。可重新加入房間，下一局上場。');
  const url = new URL(location.href);
  url.searchParams.delete('disconnected');
  history.replaceState(null, '', url);
}

function showMenuError(message: string): void {
  menuError.textContent = message;
  menuError.classList.remove('hidden');
}

function setBusy(busy: boolean): void {
  createButton.disabled = busy;
  joinButton.disabled = busy;
}

async function start(roomCode?: string): Promise<void> {
  const nickname = nicknameInput.value.trim();
  if (!nickname) {
    showMenuError('請先輸入暱稱。');
    nicknameInput.focus();
    return;
  }
  setBusy(true);
  menuError.classList.add('hidden');

  const net = new NetClient();
  try {
    await net.connect();
  } catch (error) {
    net.close();
    showMenuError(error instanceof Error ? error.message : '無法連線到遊戲。');
    setBusy(false);
    return;
  }

  const result = await net.join(nickname, roomCode);
  if (!result.ok) {
    net.close();
    showMenuError(result.error);
    setBusy(false);
    return;
  }

  location.hash = result.roomCode;
  sessionStorage.setItem('tagNickname', nickname);
  menu.classList.add('hidden');
  runGame(net, result.selfId, result.roomCode);
}

createButton.addEventListener('click', () => {
  void start();
});
joinButton.addEventListener('click', () => {
  const code = codeInput.value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4}$/.test(code)) {
    showMenuError('房間碼為 4 個英文字母或數字。');
    codeInput.focus();
    return;
  }
  void start(code);
});
for (const input of [nicknameInput, codeInput]) {
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    const code = codeInput.value.trim().toUpperCase();
    if (/^[A-Z0-9]{4}$/.test(code)) void start(code);
    else if (!codeInput.value.trim()) void start();
    else showMenuError('房間碼為 4 個英文字母或數字。');
  });
}

function runGame(net: NetClient, selfId: string, roomCode: string): void {
  const canvas = element<HTMLCanvasElement>('game');
  const renderer = new Renderer(canvas);
  const hud = new Hud(selfId, roomCode, (mode) => net.startRound(mode));
  const buffer = new SnapshotBuffer();
  const predictor = new LocalPredictor(selfId, (input) => {
    net.sendInput(input);
  });
  const input = createInputController({
    joyBase: element<HTMLDivElement>('joy-base'),
    joyThumb: element<HTMLDivElement>('joy-thumb'),
    sprintButton: element<HTMLButtonElement>('btn-sprint'),
  });

  let running = true;

  net.onSnapshot((snapshot) => {
    const now = performance.now();
    buffer.push(snapshot, now);
    predictor.onSnapshot(snapshot);
    hud.update(snapshot, predictor.state()?.stamina ?? null);
  });

  net.onTag((event) => {
    renderer.addFlash(event.x, event.y);
    const involved = event.newItId === selfId || event.oldItId === selfId;
    if (involved && !matchMedia('(prefers-reduced-motion: reduce)').matches) renderer.addShake(6);
  });

  net.onDisconnect(() => {
    running = false;
    net.close();
    const url = new URL(location.href);
    url.searchParams.set('disconnected', '1');
    location.replace(url);
  });

  const frame = (now: number): void => {
    if (!running) return;
    predictor.frame(now, input.current());
    const predicted = predictor.state();
    renderer.draw(
      {
        snapshot: buffer.latest(),
        positions: buffer.sample(now),
        selfId,
        self: predicted
          ? {
              displayX: predicted.displayX,
              displayY: predicted.displayY,
              sprinting: predicted.sprinting,
            }
          : null,
      },
      now,
    );
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
