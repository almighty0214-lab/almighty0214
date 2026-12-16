import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import type {
  ClientToServerEvents,
  GameMode,
  InputMessage,
  JoinResult,
  ServerToClientEvents,
  Snapshot,
  TagBroadcast,
} from '@tag-game/shared';

type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** Thin typed wrapper around the socket.io connection. */
export class NetClient {
  private socket: GameSocket | null = null;

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.socket?.connected) {
        resolve();
        return;
      }
      const socket: GameSocket = this.socket ?? io();
      this.socket = socket;
      const timer = setTimeout(() => {
        reject(new Error('連不到遊戲伺服器。'));
      }, 8000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('連線失敗。'));
      });
    });
  }

  join(nickname: string, roomCode?: string): Promise<JoinResult> {
    const socket = this.socket;
    if (!socket) return Promise.resolve({ ok: false, error: '尚未連線。' });
    return new Promise((resolve) => {
      const message = roomCode ? { nickname, roomCode } : { nickname };
      socket.timeout(8000).emit('join', message, (error, result) => {
        if (error || !result) resolve({ ok: false, error: '加入逾時，請再試一次。' });
        else resolve(result);
      });
    });
  }

  close(): void {
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
  }

  async startRound(mode: GameMode): Promise<{ ok: boolean; error?: string }> {
    try {
      return (
        (await this.socket?.timeout(4000).emitWithAck('startRound', mode)) ?? {
          ok: false,
          error: '尚未連線。',
        }
      );
    } catch {
      return { ok: false, error: '開始指令逾時，請再試一次。' };
    }
  }

  /** Inputs are volatile: a lost packet is stale by the next tick anyway. */
  sendInput(input: InputMessage): void {
    this.socket?.volatile.emit('input', input);
  }

  onSnapshot(handler: (snapshot: Snapshot) => void): void {
    this.socket?.on('snapshot', handler);
  }

  onTag(handler: (event: TagBroadcast) => void): void {
    this.socket?.on('tag', handler);
  }

  onDisconnect(handler: () => void): void {
    this.socket?.on('disconnect', handler);
  }
}
