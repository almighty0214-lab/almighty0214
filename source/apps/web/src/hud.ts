import type { GameMode, Snapshot } from '@tag-game/shared';
import { bindRoomShare } from './share';

function get<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function formatSeconds(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const MODE_LABELS: Record<GameMode, string> = { classic: '經典感染', items: '道具模式' };
const MODE_OPTIONS =
  '<label class="mode-label">玩法<select class="mode-select">' +
  '<option value="classic">經典感染</option><option value="items">道具模式</option>' +
  '</select></label><p class="mode-note"></p>';

export class Hud {
  private readonly timer = get('timer');
  private readonly roundLabel = get('round-label');
  private readonly scoreboard = get('scoreboard');
  private readonly banner = get('banner');
  private readonly spectator = get('spectator');
  private readonly staminaWrap = get('stamina-wrap');
  private readonly staminaBar = get('stamina-bar');
  private readonly staminaLabel = get('stamina-label');
  private readonly podium = get('podium');
  private readonly podiumList = get('podium-list');
  private readonly podiumTitle = get('podium-title');
  private readonly podiumNote = get('podium-note');
  private readonly rematch = get<HTMLButtonElement>('btn-rematch');
  private readonly rematchMode = get('rematch-mode');
  private selectedMode: GameMode = 'classic';
  private lastBanner = '';
  private lastStats = '';
  private renderedRound = -1;

  constructor(
    private readonly selfId: string,
    roomCode: string,
    private readonly startRound: (mode: GameMode) => Promise<{ ok: boolean; error?: string }>,
  ) {
    bindRoomShare(roomCode);
    this.rematchMode.innerHTML = MODE_OPTIONS;
    this.bindModePicker(this.rematchMode);
    this.rematch.onclick = () => {
      void this.requestStart(this.rematch, this.podiumNote);
    };
    get('hud').classList.remove('hidden');
  }

  update(snapshot: Snapshot, predictedStamina: number | null): void {
    const self = snapshot.players.find((player) => player.id === this.selfId);
    const active = snapshot.players.filter((player) => !player.spectator);
    const infected = active.filter((player) => player.infected).length;
    const isHost = this.selfId === snapshot.hostId;
    const ready = snapshot.players.length >= 2;

    this.timer.textContent =
      snapshot.phase === 'playing' ? formatSeconds(snapshot.phaseRemainingMs) : '—';
    const roundLabel = snapshot.phase === 'waiting' ? '本局剩餘' : MODE_LABELS[snapshot.mode];
    if (this.roundLabel.textContent !== roundLabel) this.roundLabel.textContent = roundLabel;
    const role = self?.spectator ? '觀戰' : self?.infected ? '你是鬼' : '你是逃生者';
    const stats =
      snapshot.phase === 'waiting'
        ? `<span>等候入場</span><strong>${snapshot.players.length} / 50 人</strong>`
        : `<span>${role}</span><strong>逃生 ${active.length - infected} · 鬼 ${infected}</strong>`;
    if (stats !== this.lastStats) {
      this.lastStats = stats;
      this.scoreboard.innerHTML = stats;
    }

    this.spectator.classList.toggle('hidden', !self?.spectator);
    this.staminaWrap.classList.toggle('hidden', !self || self.spectator);
    let staminaLabel = self?.shielded ? '體力 · 護盾已裝備' : '體力';
    if (snapshot.phase === 'playing' && self && self.growthMs > 0) {
      staminaLabel = `放大中 · ${Math.ceil(self.growthMs / 1000)} 秒`;
    }
    if (this.staminaLabel.textContent !== staminaLabel)
      this.staminaLabel.textContent = staminaLabel;
    this.staminaLabel.classList.toggle('shield-ready', self?.shielded === true);
    this.staminaBar.style.width = `${Math.round(predictedStamina ?? self?.stamina ?? 0)}%`;

    let banner = '';
    if (snapshot.phase === 'waiting') {
      banner = '<h2>集合中</h2><p>點右上角顯示 QR Code，讓朋友掃碼加入。</p>';
      banner += isHost
        ? `${MODE_OPTIONS}<button class="primary" ${ready ? '' : 'disabled'}>開始遊戲</button><p id="start-note">${ready ? '人到齊後即可開局。' : '至少需要 2 位玩家。'}</p>`
        : '<p>請等房主開始遊戲。</p>';
    } else if (snapshot.phase === 'countdown') {
      banner = `<strong class="big">${Math.max(1, Math.ceil(snapshot.phaseRemainingMs / 1000))}</strong><p>${role}・準備開始</p>`;
    }
    if (banner !== this.lastBanner) {
      this.lastBanner = banner;
      this.banner.innerHTML = banner;
      this.banner.classList.toggle('hidden', !banner);
      const button = this.banner.querySelector('button');
      if (button) {
        this.bindModePicker(this.banner);
        button.onclick = () => {
          void this.requestStart(button, get('start-note'));
        };
      }
    }

    const finished = snapshot.phase === 'podium';
    this.podium.classList.toggle('hidden', !finished);
    this.rematch.classList.toggle('hidden', !isHost);
    this.rematchMode.classList.toggle('hidden', !isHost);
    if (finished && this.renderedRound !== snapshot.roundNumber) {
      this.renderedRound = snapshot.roundNumber;
      this.selectedMode = snapshot.mode;
      this.bindModePicker(this.rematchMode);
      this.podiumTitle.textContent = snapshot.winner === 'infected' ? '鬼隊獲勝' : '逃生隊獲勝';
      this.podiumList.replaceChildren(
        ...snapshot.podium.map((entry) => {
          const row = document.createElement('li');
          const time = document.createElement('span');
          time.textContent = `${(entry.scoreMs / 1000).toFixed(1)} 秒`;
          row.append(entry.nickname, time);
          return row;
        }),
      );
    }
    if (finished) {
      const note = isHost
        ? ready
          ? '等大家準備好，再開始下一局。'
          : '等待更多玩家加入。'
        : '等房主開始下一局。';
      if (this.podiumNote.dataset.message !== note) {
        this.podiumNote.dataset.message = note;
        this.podiumNote.textContent = note;
      }
      this.rematch.disabled = !ready;
    }
  }

  private bindModePicker(container: HTMLElement): void {
    const select = container.querySelector('select')!;
    const note = container.querySelector('.mode-note')!;
    const updateNote = (): void => {
      note.textContent =
        this.selectedMode === 'items'
          ? '逃生者可撿護盾和能量飲，鬼可撿紫色放大道具。'
          : '單純追逐，場上沒有道具。';
    };
    select.value = this.selectedMode;
    select.onchange = () => {
      this.selectedMode = select.value === 'items' ? 'items' : 'classic';
      updateNote();
    };
    updateNote();
  }

  private async requestStart(button: HTMLButtonElement, note: HTMLElement): Promise<void> {
    button.disabled = true;
    const result = await this.startRound(this.selectedMode);
    if (!result.ok) note.textContent = result.error ?? '目前無法開始。';
    button.disabled = false;
  }
}
