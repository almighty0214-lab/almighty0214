import {
  ARENA_HEIGHT,
  ARENA_WIDTH,
  OBSTACLES,
  PLAYER_RADIUS,
  playerRadius,
  TAG_COOLDOWN_MS,
} from '@tag-game/shared';
import type { Pickup, Snapshot, Vec2 } from '@tag-game/shared';
import ghostSpriteUrl from './sprites/ghost.svg?url';
import runnerSpriteUrl from './sprites/runner.svg?url';

export interface RenderView {
  snapshot: Snapshot | null;
  /** Interpolated remote positions (from the snapshot buffer). */
  positions: Map<string, Vec2>;
  selfId: string;
  /** Predicted local player, or null while spectating. */
  self: { displayX: number; displayY: number; sprinting: boolean } | null;
}

interface Flash {
  x: number;
  y: number;
  at: number;
}

const FLASH_MS = 450;
const SHAKE_MS = 280;
const SPRITE_SIZE = 54;
const MIN_PLAYER_VIEW_SCALE = 0.5;
const PICKUP_COLORS: Record<Pickup['kind'], string> = {
  shield: '#ffd16b',
  energy: '#a9f26e',
  growth: '#d4a2ff',
};

function loadSprite(url: string): HTMLImageElement {
  const sprite = new Image();
  sprite.src = url;
  return sprite;
}

export class Renderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ghostSprite = loadSprite(ghostSpriteUrl);
  private readonly runnerSprite = loadSprite(runnerSpriteUrl);
  private cssWidth = 0;
  private cssHeight = 0;
  private flashes: Flash[] = [];
  private shakeStart = -Infinity;
  private shakeMagnitude = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported.');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', () => {
      this.resize();
    });
  }

  addFlash(x: number, y: number): void {
    this.flashes.push({ x, y, at: performance.now() });
  }

  addShake(magnitude: number): void {
    this.shakeStart = performance.now();
    this.shakeMagnitude = magnitude;
  }

  private resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.cssWidth = window.innerWidth;
    this.cssHeight = window.innerHeight;
    this.canvas.width = Math.round(this.cssWidth * dpr);
    this.canvas.height = Math.round(this.cssHeight * dpr);
  }

  draw(view: RenderView, now: number): void {
    const { ctx } = this;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#0a0d13';
    ctx.fillRect(0, 0, this.cssWidth, this.cssHeight);

    const padding = 20;
    const fit = Math.min(
      (this.cssWidth - padding * 2) / ARENA_WIDTH,
      (this.cssHeight - padding * 2) / ARENA_HEIGHT,
    );
    const scale = view.self ? Math.max(fit, MIN_PLAYER_VIEW_SCALE) : fit;
    const worldWidth = ARENA_WIDTH * scale;
    const worldHeight = ARENA_HEIGHT * scale;
    let offsetX = (this.cssWidth - worldWidth) / 2;
    let offsetY = (this.cssHeight - worldHeight) / 2;
    if (view.self && worldWidth > this.cssWidth) {
      offsetX = Math.min(
        0,
        Math.max(this.cssWidth - worldWidth, this.cssWidth / 2 - view.self.displayX * scale),
      );
    }
    if (view.self && worldHeight > this.cssHeight - 145) {
      offsetY = Math.min(
        72,
        Math.max(
          this.cssHeight - 73 - worldHeight,
          this.cssHeight / 2 - view.self.displayY * scale,
        ),
      );
    }

    const shakeAge = now - this.shakeStart;
    if (shakeAge < SHAKE_MS) {
      const falloff = this.shakeMagnitude * (1 - shakeAge / SHAKE_MS);
      offsetX += (Math.random() * 2 - 1) * falloff;
      offsetY += (Math.random() * 2 - 1) * falloff;
    }

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this.drawArena(ctx);

    const snapshot = view.snapshot;
    if (snapshot) {
      for (const pickup of snapshot.pickups) this.drawPickup(ctx, pickup);
      for (const player of snapshot.players) {
        if (player.spectator) continue;
        const isSelf = player.id === view.selfId;
        let x = player.x;
        let y = player.y;
        let sprinting = player.sprinting;
        if (isSelf && view.self) {
          x = view.self.displayX;
          y = view.self.displayY;
          sprinting = view.self.sprinting;
        } else {
          const interpolated = view.positions.get(player.id);
          if (interpolated) {
            x = interpolated.x;
            y = interpolated.y;
          }
        }
        const isIt = player.infected;
        this.drawPlayer(ctx, {
          x,
          y,
          nickname: player.nickname,
          isIt,
          isSelf,
          sprinting,
          shielded: player.shielded,
          growthMs: player.growthMs,
          immunityFraction: isIt ? snapshot.immunityMs / TAG_COOLDOWN_MS : 0,
          now,
        });
      }
    }

    this.drawFlashes(ctx, now);
    ctx.restore();
    if (snapshot?.phase === 'playing') this.drawOverview(ctx, snapshot, view.selfId);
  }

  private drawOverview(ctx: CanvasRenderingContext2D, snapshot: Snapshot, selfId: string): void {
    const mapScale = Math.min(124, this.cssWidth * 0.29) / ARENA_WIDTH;
    const mapWidth = ARENA_WIDTH * mapScale;
    const mapHeight = ARENA_HEIGHT * mapScale;
    const left = this.cssWidth - mapWidth - 12;
    const top = 65;

    ctx.save();
    ctx.translate(left, top);
    ctx.fillStyle = '#0a1826';
    ctx.strokeStyle = '#527287';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0, 0, mapWidth, mapHeight, 5);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#375164';
    for (const rect of OBSTACLES) {
      ctx.fillRect(rect.x * mapScale, rect.y * mapScale, rect.w * mapScale, rect.h * mapScale);
    }

    for (const pickup of snapshot.pickups) {
      ctx.fillStyle = PICKUP_COLORS[pickup.kind];
      ctx.fillRect(pickup.x * mapScale - 1.5, pickup.y * mapScale - 1.5, 3, 3);
    }
    for (const player of snapshot.players) {
      if (player.spectator || player.id === selfId) continue;
      ctx.fillStyle = player.infected ? '#ff7289' : '#58e8d8';
      ctx.fillRect(player.x * mapScale - 1, player.y * mapScale - 1, 2, 2);
    }
    const self = snapshot.players.find((player) => player.id === selfId && !player.spectator);
    if (self) {
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(self.x * mapScale, self.y * mapScale, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawArena(ctx: CanvasRenderingContext2D): void {
    ctx.fillStyle = '#0e141f';
    ctx.beginPath();
    ctx.roundRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT, 18);
    ctx.fill();

    ctx.strokeStyle = 'rgba(148, 163, 184, 0.05)';
    ctx.lineWidth = 1;
    for (let x = 100; x < ARENA_WIDTH; x += 100) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, ARENA_HEIGHT);
      ctx.stroke();
    }
    for (let y = 100; y < ARENA_HEIGHT; y += 100) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(ARENA_WIDTH, y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#24334d';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(0, 0, ARENA_WIDTH, ARENA_HEIGHT, 18);
    ctx.stroke();

    for (const rect of OBSTACLES) {
      ctx.fillStyle = '#1b2536';
      ctx.beginPath();
      ctx.roundRect(rect.x, rect.y, rect.w, rect.h, 8);
      ctx.fill();
      ctx.strokeStyle = '#31415e';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  private drawPickup(ctx: CanvasRenderingContext2D, pickup: Pickup): void {
    ctx.save();
    ctx.translate(pickup.x, pickup.y);
    ctx.fillStyle = '#0b1b28';
    ctx.strokeStyle = PICKUP_COLORS[pickup.kind];
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(-20, -20, 40, 40, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = PICKUP_COLORS[pickup.kind];
    ctx.beginPath();
    if (pickup.kind === 'shield') {
      ctx.moveTo(0, -12);
      ctx.lineTo(11, -7);
      ctx.lineTo(9, 5);
      ctx.lineTo(0, 12);
      ctx.lineTo(-9, 5);
      ctx.lineTo(-11, -7);
    } else if (pickup.kind === 'growth') {
      ctx.moveTo(0, -13);
      ctx.lineTo(12, 0);
      ctx.lineTo(5, 0);
      ctx.lineTo(5, 12);
      ctx.lineTo(-5, 12);
      ctx.lineTo(-5, 0);
      ctx.lineTo(-12, 0);
    } else {
      ctx.moveTo(1, -13);
      ctx.lineTo(-9, 2);
      ctx.lineTo(-1, 2);
      ctx.lineTo(-3, 13);
      ctx.lineTo(10, -4);
      ctx.lineTo(2, -4);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawPlayer(
    ctx: CanvasRenderingContext2D,
    player: {
      x: number;
      y: number;
      nickname: string;
      isIt: boolean;
      isSelf: boolean;
      sprinting: boolean;
      shielded: boolean;
      growthMs: number;
      immunityFraction: number;
      now: number;
    },
  ): void {
    const { x, y } = player;
    const radius = playerRadius(player.growthMs);
    const spriteSize = (SPRITE_SIZE * radius) / PLAYER_RADIUS;

    if (player.isIt) {
      // Chaser: pulsing red glow ring.
      const pulse = 4 + Math.sin(player.now / 140) * 2;
      ctx.save();
      ctx.shadowColor = 'rgba(239, 68, 68, 0.9)';
      ctx.shadowBlur = 10;
      ctx.strokeStyle = player.growthMs > 0 ? PICKUP_COLORS.growth : 'rgba(239, 68, 68, 0.85)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(x, y, radius + pulse + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      if (player.immunityFraction > 0) {
        // Cooldown arc: the chaser cannot tag until this drains.
        ctx.save();
        ctx.strokeStyle = 'rgba(248, 250, 252, 0.85)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(
          x,
          y,
          radius + 14,
          -Math.PI / 2,
          -Math.PI / 2 + Math.PI * 2 * Math.min(1, player.immunityFraction),
        );
        ctx.stroke();
        ctx.restore();
      }
    }

    if (player.isSelf) {
      ctx.save();
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.5)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, radius + 7, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (player.shielded) {
      ctx.save();
      ctx.strokeStyle = PICKUP_COLORS.shield;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.arc(x, y, radius + 13, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    const sprite = player.isIt ? this.ghostSprite : this.runnerSprite;
    const hover = player.isIt ? Math.sin(player.now / 180) * 2 - 2 : 0;
    if (sprite.complete && sprite.naturalWidth > 0) {
      if (player.sprinting) {
        ctx.save();
        ctx.shadowColor = player.isIt ? '#ff7289' : '#58e8d8';
        ctx.shadowBlur = 12;
      }
      ctx.drawImage(sprite, x - spriteSize / 2, y - spriteSize / 2 + hover, spriteSize, spriteSize);
      if (player.sprinting) ctx.restore();
    } else {
      ctx.fillStyle = player.isIt ? '#ff7289' : '#58e8d8';
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.save();
    ctx.font = '650 24px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = player.isIt ? 'rgba(252, 165, 165, 0.95)' : 'rgba(226, 232, 240, 0.85)';
    ctx.strokeStyle = '#08131e';
    ctx.lineWidth = 3.5;
    ctx.lineJoin = 'round';
    const labelY = y - spriteSize / 2 - 7;
    ctx.strokeText(player.nickname, x, labelY);
    ctx.fillText(player.nickname, x, labelY);
    ctx.restore();
  }

  private drawFlashes(ctx: CanvasRenderingContext2D, now: number): void {
    this.flashes = this.flashes.filter((flash) => now - flash.at < FLASH_MS);
    for (const flash of this.flashes) {
      const t = (now - flash.at) / FLASH_MS;
      const radius = PLAYER_RADIUS * (1.2 + t * 5);
      ctx.save();
      ctx.globalAlpha = (1 - t) * 0.9;
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 6 * (1 - t) + 1;
      ctx.beginPath();
      ctx.arc(flash.x, flash.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = (1 - t) * 0.25;
      ctx.fillStyle = '#fecaca';
      ctx.beginPath();
      ctx.arc(flash.x, flash.y, radius * 0.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}
