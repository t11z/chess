import type { Color as Side, GameView, Role, ServerMsg } from '@chess/shared';
import { opposite, winnerOf } from '@chess/shared';
import { BoardController } from '../board/BoardController.js';
import { GameHud, type ActionSpec } from '../ui/GameHud.js';
import { pickPromotion } from '../ui/dialogs.js';
import { confirmDialog, toast } from '../ui/overlay.js';
import { openResult } from '../ui/result.js';
import { icon } from '../ui/icons.js';
import { copyText, h } from '../util/dom.js';
import { onLangChange, t, type Key } from '../i18n.js';
import { settings } from '../settings.js';
import { sound } from '../audio/sound.js';
import { resultHeadline, type ShareInfo } from '../sharepic.js';
import { buildPgn, pgnFilename } from '../pgn.js';
import type { AppContext, Mode } from './types.js';

export type OnlineStart =
  | { kind: 'create'; color: Side | 'random'; tc: string }
  | { kind: 'join'; gameId: string }
  | { kind: 'watch'; watchId: string };

export class OnlineGame implements Mode {
  private hud: GameHud | null = null;
  private board: BoardController | null = null;
  private role: Role | null = null;
  private game: GameView | null = null;
  private invite: HTMLElement | null = null;
  private loading: HTMLElement | null = null;
  private resultShownFor: string | null = null;
  private unsubs: (() => void)[] = [];
  private tick = 0;
  private disposed = false;

  constructor(private ctx: AppContext, start: OnlineStart, private hooks: { home: () => void; goto: (path: string) => void }) {
    const s = ctx.socket;
    this.unsubs.push(
      s.on((m) => this.onMessage(m)),
      s.onStatus((st) => this.onStatus(st)),
      settings.subscribe((v, changed) => {
        if (changed.includes('name')) s.send({ t: 'name', name: v.name });
      }),
      onLangChange(() => this.refresh()),
    );
    this.showLoading();
    if (start.kind === 'create') s.send({ t: 'create', color: start.color, tc: start.tc });
    else if (start.kind === 'join') s.send({ t: 'join', gameId: start.gameId });
    else s.send({ t: 'watch', watchId: start.watchId });
    this.tick = window.setInterval(() => this.updateClaim(), 1000);
    window.addEventListener('keydown', this.onKey);
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.tick);
    window.removeEventListener('keydown', this.onKey);
    this.unsubs.forEach((u) => u());
    this.ctx.socket.send({ t: 'leave' });
    this.board?.dispose();
    this.hud?.dispose();
    this.loading?.remove();
  }

  // ---------------------------------------------------------------- server messages

  private onMessage(m: ServerMsg): void {
    if (this.disposed) return;
    switch (m.t) {
      case 'created':
        history.replaceState(null, '', `/g/${m.gameId}`);
        this.ctx.socket.send({ t: 'join', gameId: m.gameId });
        break;
      case 'state':
        this.onState(m.role, m.game);
        break;
      case 'say': {
        const name = this.nameOf(m.from);
        const text = t(`quick.${m.id}` as Key);
        this.hud?.addChat(name, m.from, text);
        this.hud?.bubble(m.from, text);
        if (m.from !== this.role) sound.play('notify');
        break;
      }
      case 'react':
        this.hud?.reactionFly(m.id, m.from);
        sound.play('react');
        break;
      case 'error':
        if (m.code === 'not_found') this.showNotFound();
        else if (m.code === 'rate_limited') toast(t('error.rate_limited'));
        else if (m.code === 'illegal_move') toast(t('error.illegal_move'), 'alert');
        break;
    }
  }

  private onStatus(st: 'connecting' | 'open' | 'closed'): void {
    if (!this.hud) return;
    if (st === 'closed') this.hud.showBanner('net', t('game.reconnecting'));
    else if (st === 'open') this.hud.hideBanner('net');
  }

  private onState(role: Role, g: GameView): void {
    const prev = this.game && this.game.id === g.id ? this.game : null;
    this.role = role;
    this.game = g;
    if (!this.hud || !prev) this.setup(role, g);
    const board = this.board!;
    board.setMoves(g.moves, { animate: !!prev });
    board.setInteractive(this.isPlayer() && g.status === 'active' ? (role as Side) : null);

    if (prev?.status === 'waiting' && g.status === 'active') {
      sound.play('start');
      const opp = g.players[opposite(role as Side)];
      if (opp) toast(t('opponent.joined', { name: opp.name || t('game.guest') }));
    }
    if (g.status === 'waiting' && this.isPlayer()) this.showInvite();
    else this.hideInvite();

    // Offers.
    const me = this.isPlayer() ? (role as Side) : null;
    if (g.status === 'active' && me && g.drawOffer === opposite(me)) {
      if (prev?.drawOffer !== g.drawOffer) sound.play('notify');
      this.hud!.showBanner('draw', t('draw.offered'), [
        { label: t('act.accept'), primary: true, onClick: () => this.ctx.socket.send({ t: 'draw', action: 'accept' }) },
        { label: t('act.decline'), onClick: () => this.ctx.socket.send({ t: 'draw', action: 'decline' }) },
      ]);
    } else if (g.status === 'active' && me && g.drawOffer === me) this.hud!.showBanner('draw', t('draw.sent'));
    else this.hud!.hideBanner('draw');

    if (g.status === 'ended' && me && !g.nextGameId && g.rematchOffer === opposite(me)) {
      if (prev?.rematchOffer !== g.rematchOffer) sound.play('notify');
      this.hud!.showBanner('rematch', t('rematch.offered'), [
        { label: t('act.accept'), primary: true, onClick: () => this.ctx.socket.send({ t: 'rematch', action: 'accept' }) },
        { label: t('act.decline'), onClick: () => this.ctx.socket.send({ t: 'rematch', action: 'decline' }) },
      ]);
    } else if (g.status === 'ended' && me && g.rematchOffer === me && !g.nextGameId) this.hud!.showBanner('rematch', t('rematch.sent'));
    else this.hud!.hideBanner('rematch');

    if (g.nextGameId && me) {
      this.hooks.goto(`/g/${g.nextGameId}`);
      return;
    }

    if (g.status === 'ended') {
      if (prev && prev.status !== 'ended') this.onEnded(g);
      else if (!prev) this.showEndedBanner(g);
    }
    this.updateClaim();
    this.refresh();
  }

  private setup(role: Role, g: GameView): void {
    this.loading?.remove();
    this.loading = null;
    this.board?.dispose();
    this.hud?.dispose();
    const side: Side = role === 'b' ? 'b' : 'w';
    this.ctx.scene.setOrientation(side, false);
    this.ctx.scene.setView('player');
    const player = role !== 'spectator';
    this.hud = new GameHud({
      tabs: player ? ['moves', 'chat'] : ['moves'],
      onViewPly: (ply) => this.board?.view(ply),
      onHome: () => this.hooks.home(),
      onSay: (id) => this.ctx.socket.send({ t: 'say', id }),
      onReact: (id) => this.ctx.socket.send({ t: 'react', id }),
      onInsets: (ins) => this.ctx.scene.setInsets(ins),
      pgn: () => {
        const game = this.game!;
        const date = new Date(game.createdAt);
        const info = { ...this.shareInfo(), date, tc: game.tc?.id ?? null, site: `${location.origin}/w/${game.watchId}` };
        return { text: buildPgn(info, game.moves), filename: pgnFilename(date) };
      },
    });
    this.board = new BoardController(this.ctx.scene, {
      pickPromotion: (c) => pickPromotion(c),
      onMove: (uci) => this.sendMove(uci),
      onChange: () => this.refresh(),
    });
    this.hud.setClockSource(g.clocks ? () => this.clockState() : null);
    this.onStatus(this.ctx.socket.status);
  }

  private sendMove(uci: string): void {
    const g = this.game;
    const board = this.board;
    if (!g || !board || g.status !== 'active' || !this.isPlayer() || board.chess.turn() !== this.role) return;
    const ply = board.length;
    if (!board.pushMove(uci)) return;
    this.ctx.socket.send({ t: 'move', ply, uci });
  }

  private onEnded(g: GameView): void {
    const winner = winnerOf(g.result);
    if (g.reason === 'aborted') {
      this.showEndedBanner(g);
      return;
    }
    if (g.reason === 'checkmate' && winner) {
      this.ctx.scene.pulse();
      this.ctx.scene.pieces.flash(winner, 1.6);
    }
    const me = this.isPlayer() ? (this.role as Side) : null;
    setTimeout(() => sound.play(!winner ? 'draw' : !me || winner === me ? 'mate' : 'notify'), 350);
    setTimeout(() => !this.disposed && this.showResult(), 1100);
  }

  private showResult(): void {
    const g = this.game;
    if (!g || g.status !== 'ended' || g.reason === 'aborted') return;
    this.resultShownFor = g.id;
    const winner = winnerOf(g.result);
    const me = this.isPlayer() ? (this.role as Side) : null;
    const outcome = !me ? 'neutral' : !winner ? 'draw' : winner === me ? 'win' : 'loss';
    const title = !me ? resultHeadline(g) : outcome === 'win' ? t('result.youWin') : outcome === 'loss' ? t('result.youLose') : t('result.draw');
    openResult({
      title,
      outcome,
      scene: this.ctx.scene,
      info: this.shareInfo(),
      actions: me
        ? [
            { label: t('act.rematch'), icon: 'flip', primary: true, onClick: () => this.ctx.socket.send({ t: 'rematch', action: 'offer' }) },
            { label: t('act.home'), icon: 'home', onClick: () => this.hooks.home() },
          ]
        : [{ label: t('act.home'), icon: 'home', onClick: () => this.hooks.home() }],
    });
  }

  private showEndedBanner(g: GameView): void {
    const text = g.reason === 'aborted' ? t('result.aborted') : `${resultHeadline(g)} ${g.reason ? t(`reason.${g.reason}` as Key) : ''}`.trim();
    this.hud?.showBanner('ended', text, [{ label: t('act.home'), onClick: () => this.hooks.home() }]);
  }

  private shareInfo(): ShareInfo {
    const g = this.game!;
    return {
      result: g.result,
      reason: g.reason,
      white: g.players.w?.name || t('game.guest'),
      black: g.players.b?.name || t('game.guest'),
      moves: g.moves.length,
      date: new Date(),
    };
  }

  // ---------------------------------------------------------------- waiting room

  private showInvite(): void {
    const g = this.game;
    if (!g || !this.hud || this.invite) return;
    const link = `${location.origin}/g/${g.id}`;
    const watch = `${location.origin}/w/${g.watchId}`;
    const input = h('input', { class: 'input mono', value: link, readonly: true, 'aria-label': t('invite.copy') }) as HTMLInputElement;
    input.addEventListener('focus', () => input.select());
    const canShare = typeof navigator.share === 'function';
    this.invite = h(
      'div',
      { class: 'invite-wrap' },
      h(
        'div',
        { class: 'invite glass interactive' },
        h('p', { class: 'label counter' }, h('span', { class: 'spinner', style: { width: '10px', height: '10px', display: 'inline-block', marginRight: '10px', verticalAlign: '-1px' } }), t('invite.kicker')),
        h('h2', { class: 't-headline' }, t('invite.title')),
        h('p', { class: 't-small' }, t('invite.lead')),
        h(
          'div',
          { class: 'copyrow' },
          input,
          h('button', { class: 'btn primary', onClick: async () => (await copyText(link)) && toast(t('invite.copied')) }, icon('copy', 16), canShare ? null : t('invite.copy')),
        ),
        canShare
          ? h(
              'button',
              { class: 'btn block', onClick: () => void navigator.share({ title: t('brand.name'), text: t('invite.shareText'), url: link }).catch(() => undefined) },
              icon('share', 16),
              t('invite.share'),
            )
          : null,
        h(
          'button',
          {
            class: 'btn ghost small agent-prompt',
            onClick: async () => (await copyText(t('invite.agentPrompt', { mcp: `${location.origin}/mcp`, link }))) && toast(t('invite.agentCopied')),
          },
          icon('copy', 15),
          t('invite.agent'),
        ),
        h(
          'div',
          { class: 'watch-row' },
          h('button', { class: 'btn ghost small', onClick: async () => (await copyText(watch)) && toast(t('invite.watchCopied')) }, icon('eye', 15), t('invite.watch')),
          h('button', { class: 'btn ghost small', onClick: () => this.abort() }, t('invite.cancel')),
        ),
      ),
    );
    this.hud.root.append(this.invite);
  }

  private hideInvite(): void {
    this.invite?.remove();
    this.invite = null;
  }

  private abort(): void {
    this.ctx.socket.send({ t: 'abort' });
    this.hooks.home();
  }

  private showLoading(): void {
    this.loading = h(
      'div',
      { class: 'invite-wrap' },
      h('div', { class: 'invite glass interactive', style: { alignItems: 'center', textAlign: 'center' } }, h('div', { class: 'spinner' }), h('p', { class: 'label' }, t('game.connecting'))),
    );
    document.getElementById('app')!.replaceChildren(this.loading);
    this.ctx.scene.setInsets({ top: 0, right: 0, bottom: 0, left: 0 });
  }

  private showNotFound(): void {
    if (this.game) return;
    this.loading?.remove();
    this.loading = h(
      'div',
      { class: 'invite-wrap' },
      h(
        'div',
        { class: 'invite glass interactive' },
        h('h2', { class: 't-title' }, t('game.notFound')),
        h('div', { class: 'panel-actions' }, h('button', { class: 'btn primary', onClick: () => this.hooks.home() }, t('act.home'))),
      ),
    );
    document.getElementById('app')!.replaceChildren(this.loading);
  }

  // ---------------------------------------------------------------- helpers

  private isPlayer(): boolean {
    return this.role === 'w' || this.role === 'b';
  }

  private nameOf(side: Side): string {
    if (this.role === side) return settings.get().name || t('game.you');
    return this.game?.players[side]?.name || t('game.guest');
  }

  private clockState() {
    const g = this.game;
    if (!g?.clocks) return null;
    const c = { w: g.clocks.w, b: g.clocks.b, running: g.status === 'active' ? g.clockRunning : null };
    if (c.running) c[c.running] = Math.max(0, c[c.running] - (this.ctx.socket.serverNow() - g.now));
    return c;
  }

  private updateClaim(): void {
    const g = this.game;
    if (!g || !this.hud) return;
    if (!this.isPlayer() || g.status !== 'active' || !g.claimableAt) {
      this.hud.hideBanner('claim');
      return;
    }
    const left = g.claimableAt - this.ctx.socket.serverNow();
    if (left > 0) this.hud.showBanner('claim', t('claim.wait', { t: `${Math.ceil(left / 1000)} s` }));
    else this.hud.showBanner('claim', t('claim.now'), [{ label: t('act.claim'), primary: true, onClick: () => this.ctx.socket.send({ t: 'claim' }) }]);
  }

  private onKey = (e: KeyboardEvent) => {
    const b = this.board;
    if (!b || (e.target as HTMLElement)?.tagName === 'INPUT' || document.querySelector('.overlay')) return;
    if (e.key === 'ArrowLeft') b.view(b.ply - 1);
    else if (e.key === 'ArrowRight') b.view(b.ply + 1);
    else if (e.key === 'ArrowUp') b.view(0);
    else if (e.key === 'ArrowDown') b.view(b.length);
    else return;
    e.preventDefault();
  };

  private async resign(): Promise<void> {
    const ok = await confirmDialog(t('confirm.resign'), t('confirm.yes'), t('confirm.no'));
    if (ok) this.ctx.socket.send({ t: 'resign' });
  }

  private refresh(): void {
    const g = this.game;
    const hud = this.hud;
    const board = this.board;
    if (!g || !hud || !board || this.disposed) return;
    const bottomSide = this.ctx.scene.orientation;
    const topSide = opposite(bottomSide);
    const card = (side: Side) => {
      const p = g.players[side];
      const mine = this.role === side;
      let sub = '';
      if (!p) sub = t('game.waiting');
      else if (!p.connected && g.status !== 'ended') sub = t('game.offline');
      if (p?.agent) sub = [t('agent.badge'), sub].filter(Boolean).join(' · ');
      if (side === bottomSide && g.spectators > 0) sub = [sub, (g.spectators === 1 ? t('game.spectators1') : t('game.spectators', { n: g.spectators }))].filter(Boolean).join(' · ');
      return {
        name: mine ? `${p?.name || settings.get().name || t('game.you')}` : p?.name || t('game.guest'),
        side,
        self: mine,
        sub,
        online: p ? p.connected : null,
      };
    };
    hud.setPlayers(card(topSide), card(bottomSide));
    hud.setTurn(g.status === 'active' ? board.chess.turn() : null);
    hud.setMoves(board.moves, board.ply);
    if (!board.isLive) {
      hud.showBanner('view', t('game.viewing', { n: Math.ceil(board.ply / 2) }), [{ label: t('game.live'), primary: true, onClick: () => board.view(board.length) }]);
    } else hud.hideBanner('view');

    const actions: ActionSpec[] = [
      { id: 'flip', label: t('act.flip'), icon: 'flip', toolbar: !this.isPlayer(), onClick: () => (this.ctx.scene.setOrientation(opposite(this.ctx.scene.orientation)), this.refresh()) },
      { id: 'top', label: t('act.top'), icon: 'top', onClick: () => this.ctx.scene.setView(this.ctx.scene.currentView === 'top' ? 'player' : 'top') },
    ];
    if (this.isPlayer()) {
      if (g.status === 'active') {
        const me = this.role as Side;
        actions.push({ id: 'draw', label: t('act.draw'), icon: 'draw', disabled: g.drawOffer === me, onClick: () => this.ctx.socket.send({ t: 'draw', action: 'offer' }) });
        if (g.moves.length < 2) actions.push({ id: 'abort', label: t('act.abort'), icon: 'close', toolbar: true, onClick: () => this.ctx.socket.send({ t: 'abort' }) });
        else actions.push({ id: 'resign', label: t('act.resign'), icon: 'flag', toolbar: true, onClick: () => void this.resign() });
      } else if (g.status === 'ended') {
        if (g.reason !== 'aborted') {
          actions.push({ id: 'share', label: t('act.share'), icon: 'share', onClick: () => this.showResult() });
          actions.push({
            id: 'rematch',
            label: t('act.rematch'),
            icon: 'flip',
            primary: true,
            toolbar: true,
            disabled: g.rematchOffer === this.role,
            onClick: () => this.ctx.socket.send({ t: 'rematch', action: 'offer' }),
          });
        }
        actions.push({ id: 'home', label: t('act.newGame'), icon: 'home', onClick: () => this.hooks.home() });
      }
    } else if (g.status === 'ended' && g.reason !== 'aborted') {
      actions.push({ id: 'share', label: t('act.share'), icon: 'share', onClick: () => this.showResult() });
    }
    hud.setActions(actions);
    if (g.status === 'ended' && this.resultShownFor !== g.id && !this.isPlayer()) this.resultShownFor = g.id;
  }
}
