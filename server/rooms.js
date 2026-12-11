/**
 * 게임방 관리 계층 (소켓 비의존 — index.js 가 Socket.IO 와 연결).
 *
 * 담당: 방 생성/코드/참가/퇴장, 캐릭터 선택, 준비 상태, 게임 시작,
 *       턴 타임아웃(자동 패스), 재접속 토큰, 방 삭제. (SPEC 5/6)
 */
import { randomBytes } from 'node:crypto';
import {
  createGame, applyAction, publicState, drainEvents, forfeit, setConnected,
  GameError, TURN_TIME_MS, DEFENSE_TIME_MS, actorId,
} from './game/engine.js';
import { CHARACTERS, CHARACTER_IDS } from './game/characters.js';
import { chooseBotAction } from './game/bot.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 혼동 문자(I,O,0,1) 제외
const MAX_ROOMS = 500;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 5;
const EMPTY_ROOM_TTL_MS = 5 * 60_000; // 전원 이탈 시 방 보존 시간
const BOT_DELAY_MS = 1100;             // 봇이 행동하기 전 대기 (사람이 흐름을 따라갈 수 있게)
const BOT_NAMES = ['봇 알파', '봇 베타', '봇 감마', '봇 델타', '봇 오메가'];

export class RoomManager {
  /**
   * @param {object} deps
   * @param {object} deps.rng           rng.js 인터페이스
   * @param {(room) => void} deps.onRoomUpdate  로비 상태 브로드캐스트
   * @param {(room, events) => void} deps.onGameUpdate  게임 상태 브로드캐스트
   * @param {() => number} [deps.now]
   * @param {number} [deps.turnTimeMs]
   * @param {number} [deps.defenseTimeMs]
   * @param {number} [deps.botDelayMs]
   */
  constructor({
    rng, onRoomUpdate, onGameUpdate, now = Date.now,
    turnTimeMs = TURN_TIME_MS, defenseTimeMs = DEFENSE_TIME_MS, botDelayMs = BOT_DELAY_MS,
  }) {
    this.rng = rng;
    this.onRoomUpdate = onRoomUpdate;
    this.onGameUpdate = onGameUpdate;
    this.now = now;
    this.turnTimeMs = turnTimeMs;
    this.defenseTimeMs = defenseTimeMs;
    this.botDelayMs = botDelayMs;
    this.rooms = new Map();   // code -> room
    this.tokens = new Map();  // token -> {code, playerId}
  }

  /* ───────────── 방 수명 주기 ───────────── */

  createRoom(nickname) {
    if (this.rooms.size >= MAX_ROOMS) throw new GameError('SERVER_FULL', '서버에 방이 가득 찼습니다.');
    const code = this.#generateCode();
    const room = {
      code,
      hostId: null,
      status: 'lobby', // 'lobby' | 'playing'
      players: new Map(),
      game: null,
      turnTimer: null,
      deadline: null,
      destroyTimer: null,
      createdAt: this.now(),
    };
    this.rooms.set(code, room);
    const joined = this.joinRoom(code, nickname);
    return joined;
  }

  joinRoom(code, nickname) {
    const room = this.rooms.get(normalizeCode(code));
    if (!room) throw new GameError('NO_ROOM', '존재하지 않는 방 코드입니다.');
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '이미 게임이 진행 중인 방입니다.');
    if (room.players.size >= MAX_PLAYERS) throw new GameError('ROOM_FULL', '방이 가득 찼습니다. (최대 5명)');
    const nick = sanitizeNickname(nickname);
    const player = {
      id: 'p_' + randomBytes(6).toString('hex'),
      nickname: this.#uniqueNickname(room, nick),
      charId: null,
      ready: false,
      connected: true,
    };
    room.players.set(player.id, player);
    if (!room.hostId) room.hostId = player.id;
    const token = randomBytes(16).toString('hex');
    this.tokens.set(token, { code: room.code, playerId: player.id });
    this.#cancelDestroy(room);
    return { room, player, token };
  }

  /** 재접속: 토큰으로 자리 복구 (SPEC 6. 재접속 기능) */
  resume(token) {
    const ref = this.tokens.get(token);
    if (!ref) return null;
    const room = this.rooms.get(ref.code);
    if (!room) { this.tokens.delete(token); return null; }
    const player = room.players.get(ref.playerId);
    if (!player) { this.tokens.delete(token); return null; }
    player.connected = true;
    if (room.game) setConnected(room.game, player.id, true);
    this.#cancelDestroy(room);
    return { room, player };
  }

  /** 명시적 퇴장: 로비에서는 자리 제거, 게임 중에는 탈락 처리 */
  leave(room, playerId, token) {
    const player = room.players.get(playerId);
    if (!player) return;
    if (token) this.tokens.delete(token);

    if (room.status === 'playing' && room.game && room.game.status === 'active') {
      forfeit(room.game, playerId, this.rng, this.now);
      room.players.delete(playerId);
      this.#afterGameChange(room);
    } else {
      room.players.delete(playerId);
    }

    if (!this.#hasHumans(room)) {
      this.destroyRoom(room); // 사람이 없고 봇만 남은 방은 정리
      return;
    }
    if (room.hostId === playerId) this.#promoteHost(room); // 방장 승계 (사람에게만)
    this.onRoomUpdate(room);
  }

  /** 연결 끊김 (소켓 drop): 탈락이 아니라 오프라인 표시 + 재접속 대기 */
  handleDisconnect(room, playerId) {
    const player = room.players.get(playerId);
    if (!player) return;
    player.connected = false;

    if (room.status === 'lobby') {
      // 로비에서 끊기면 자리를 제거 (방 코드로 다시 들어올 수 있음)
      room.players.delete(playerId);
      if (!this.#hasHumans(room)) { this.destroyRoom(room); return; }
      if (room.hostId === playerId) this.#promoteHost(room);
      player.ready = false;
      this.onRoomUpdate(room);
      return;
    }

    // 게임 중: 오프라인 표시, 턴은 타임아웃으로 자동 패스됨
    if (room.game) setConnected(room.game, playerId, false);
    this.#afterGameChange(room, { skipTimerReset: true });

    // 전원 오프라인이면 일정 시간 후 방 삭제 (SPEC 6. 게임방 삭제 처리)
    if (this.#humans(room).every((p) => !p.connected)) {
      this.#scheduleDestroy(room);
    }
  }

  destroyRoom(room) {
    if (room.turnTimer) clearTimeout(room.turnTimer);
    if (room.destroyTimer) clearTimeout(room.destroyTimer);
    if (room.botTimer) clearTimeout(room.botTimer);
    room.botSeq = (room.botSeq || 0) + 1; // 대기 중인 봇 콜백 무효화
    for (const [token, ref] of this.tokens) {
      if (ref.code === room.code) this.tokens.delete(token);
    }
    this.rooms.delete(room.code);
  }

  /* ───────────── 로비 행동 ───────────── */

  selectCharacter(room, playerId, charId) {
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '게임 중에는 캐릭터를 바꿀 수 없습니다.');
    const player = room.players.get(playerId);
    if (!player) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    // own-property 검사: '__proto__', 'constructor' 등 프로토타입 체인 키 차단
    if (typeof charId !== 'string' || !Object.hasOwn(CHARACTERS, charId)) {
      throw new GameError('BAD_CHAR', '알 수 없는 캐릭터입니다.');
    }
    const holder = [...room.players.values()].find((p) => p.id !== playerId && p.charId === charId);
    if (holder && !holder.isBot) throw new GameError('CHAR_TAKEN', '다른 플레이어가 이미 선택한 캐릭터입니다.');
    player.charId = charId;
    if (holder) holder.charId = this.#freeCharacter(room); // 봇이 가진 캐릭터면 봇이 양보
    player.ready = false; // 캐릭터 변경 시 준비 해제
    this.onRoomUpdate(room);
  }

  setReady(room, playerId, ready) {
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '게임 중에는 준비 상태를 바꿀 수 없습니다.');
    const player = room.players.get(playerId);
    if (!player) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    if (ready && !player.charId) throw new GameError('NO_CHAR', '먼저 캐릭터를 선택하세요.');
    player.ready = !!ready;
    this.onRoomUpdate(room);
  }

  /** 봇 추가 (방장 전용, 로비에서만) */
  addBot(room, playerId) {
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '게임 중에는 봇을 추가할 수 없습니다.');
    if (room.hostId !== playerId) throw new GameError('NOT_HOST', '방장만 봇을 추가할 수 있습니다.');
    if (room.players.size >= MAX_PLAYERS) throw new GameError('ROOM_FULL', '방이 가득 찼습니다. (최대 5명)');
    const usedNames = new Set([...room.players.values()].map((p) => p.nickname));
    const bot = {
      id: 'b_' + randomBytes(6).toString('hex'),
      nickname: BOT_NAMES.find((n) => !usedNames.has(n)) ?? this.#uniqueNickname(room, '봇'),
      charId: this.#freeCharacter(room),
      ready: true,
      connected: true,
      isBot: true,
    };
    room.players.set(bot.id, bot);
    this.onRoomUpdate(room);
    return bot;
  }

  /** 봇 제거 (방장 전용, 로비에서만) */
  removeBot(room, playerId, botId) {
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '게임 중에는 봇을 뺄 수 없습니다.');
    if (room.hostId !== playerId) throw new GameError('NOT_HOST', '방장만 봇을 뺄 수 있습니다.');
    const bot = room.players.get(botId);
    if (!bot || !bot.isBot) throw new GameError('NO_BOT', '해당 봇이 없습니다.');
    room.players.delete(botId);
    this.onRoomUpdate(room);
  }

  startGame(room, playerId) {
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '이미 게임이 진행 중입니다.');
    if (room.hostId !== playerId) throw new GameError('NOT_HOST', '방장만 게임을 시작할 수 있습니다.');
    const players = [...room.players.values()];
    if (players.length < MIN_PLAYERS) throw new GameError('NOT_ENOUGH', `최소 ${MIN_PLAYERS}명이 필요합니다.`);
    if (!players.every((p) => p.charId)) throw new GameError('NO_CHAR', '모든 플레이어가 캐릭터를 선택해야 합니다.');
    if (!players.every((p) => p.ready || p.id === room.hostId)) {
      throw new GameError('NOT_READY', '모든 플레이어가 준비를 완료해야 합니다.');
    }
    room.game = createGame(
      players.map((p) => ({ id: p.id, nickname: p.nickname, charId: p.charId, isBot: !!p.isBot })),
      this.rng,
      this.now,
    );
    room.status = 'playing';
    for (const p of players) p.ready = !!p.isBot;
    this.onRoomUpdate(room);
    this.#afterGameChange(room);
  }

  /* ───────────── 게임 행동 ───────────── */

  handleAction(room, playerId, action) {
    if (room.status !== 'playing' || !room.game) throw new GameError('NO_GAME', '진행 중인 게임이 없습니다.');
    const result = applyAction(room.game, playerId, action, this.rng, this.now);
    if (result.duplicate) return result; // 중복 요청: 상태 변화 없음, 브로드캐스트 생략
    this.#afterGameChange(room);
    return result;
  }

  /* ───────────── 내부 ───────────── */

  /** 게임 상태 변화 후처리: 타이머 재장전 + 브로드캐스트 + 종료 처리 */
  #afterGameChange(room, { skipTimerReset = false } = {}) {
    const game = room.game;
    if (!game) return;

    if (game.status === 'ended') {
      if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
      room.deadline = null;
      room.armedPhase = null;
      this.onGameUpdate(room, drainEvents(game));
      // 게임 종료 → 방은 로비로 복귀 (재대결 가능). 최종 상태는 클라이언트가 오버레이로 유지.
      room.status = 'lobby';
      // 게임 중 끊긴 채 복귀하지 못한 플레이어(유령)는 자리에서 제거 — 방 누수/재대결 불가 방지
      for (const [id, pl] of [...room.players]) {
        if (!pl.connected) room.players.delete(id);
      }
      if (!this.#hasHumans(room)) { this.destroyRoom(room); return; }
      if (!room.players.has(room.hostId)) this.#promoteHost(room);
      for (const p of room.players.values()) p.ready = !!p.isBot;
      this.onRoomUpdate(room);
      return;
    }

    // 행동할 사람이 실제로 바뀌었을 때만 타이머 재장전 (턴 시작, 방어 시작/끝).
    // 에너지 드링크처럼 턴이 이어지는 행동으로 제한 시간이 늘어나지 않게 한다.
    if (!skipTimerReset && room.armedPhase !== game.phaseSeq) this.#armTurnTimer(room);
    this.onGameUpdate(room, drainEvents(game));
    this.#maybeScheduleBot(room);
  }

  /**
   * 지금 행동할 사람이 봇이면 잠시 뒤 봇 행동을 실행한다 (이미 예약돼 있으면 유지).
   * 오프라인 사람이 방어할 차례인 경우에도 봇 판단으로 자동 방어해 게임이 멈추지 않게 한다.
   */
  #maybeScheduleBot(room) {
    const game = room.game;
    if (!game || game.status !== 'active' || room.botTimer) return;
    const actor = actorId(game);
    const pl = room.players.get(actor);
    const auto = pl?.isBot || (game.pending && pl && !pl.connected);
    if (!auto) return;
    const seq = room.botSeq = (room.botSeq || 0) + 1;
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (room.botSeq !== seq || !this.rooms.has(room.code)) return; // 방 삭제 등으로 무효
      const g = room.game;
      if (!g || g.status !== 'active') return;
      if (actorId(g) !== actor) { this.#maybeScheduleBot(room); return; } // 그 사이 차례가 바뀜
      try {
        const fallback = g.pending ? { type: 'defend', cardIds: [] } : { type: 'pray' };
        let action;
        try { action = chooseBotAction(g, actor, this.rng); } catch { action = fallback; }
        try {
          applyAction(g, actor, action, this.rng, this.now);
        } catch (err) {
          if (!(err instanceof GameError)) throw err;
          try { applyAction(g, actor, fallback, this.rng, this.now); } catch (e2) {
            if (!(e2 instanceof GameError)) throw e2;
            applyAction(g, actor, { type: 'pass' }, this.rng, this.now);
          }
        }
        this.#afterGameChange(room);
      } catch (err) {
        console.error('[bot]', err);
      }
    }, this.botDelayMs);
    if (room.botTimer.unref) room.botTimer.unref();
  }

  #humans(room) {
    return [...room.players.values()].filter((p) => !p.isBot);
  }

  #hasHumans(room) {
    return this.#humans(room).length > 0;
  }

  #promoteHost(room) {
    room.hostId = this.#humans(room)[0]?.id ?? null;
  }

  /** 방에서 아직 아무도 고르지 않은 캐릭터 하나 (무작위) */
  #freeCharacter(room) {
    const used = new Set([...room.players.values()].map((p) => p.charId));
    const free = CHARACTER_IDS.filter((c) => !used.has(c));
    return free.length ? this.rng.pick(free) : null;
  }

  /** 제한 시간 초과: 자기 턴이면 자동 패스, 방어 중이면 방어 없이 맞는다 */
  #armTurnTimer(room) {
    if (room.turnTimer) clearTimeout(room.turnTimer);
    // 시퀀스 토큰: 늦게 발화한 구(舊) 타이머 콜백은 무효 처리
    const seq = room.timerSeq = (room.timerSeq || 0) + 1;
    const game = room.game;
    room.armedPhase = game.phaseSeq;
    const ms = game.pending ? this.defenseTimeMs : this.turnTimeMs;
    room.deadline = this.now() + ms;
    room.turnTimer = setTimeout(() => {
      try {
        if (room.timerSeq !== seq) return;
        const g = room.game;
        if (!g || g.status !== 'active') return;
        const actor = actorId(g);
        const action = g.pending
          ? { type: 'defend', cardIds: [], timeout: true }
          : { type: 'pass', timeout: true };
        applyAction(g, actor, action, this.rng, this.now);
        this.#afterGameChange(room);
      } catch (err) {
        console.error('[turn-timer]', err);
      }
    }, ms);
    if (room.turnTimer.unref) room.turnTimer.unref();
  }

  #scheduleDestroy(room) {
    if (room.destroyTimer) return;
    room.destroyTimer = setTimeout(() => {
      room.destroyTimer = null;
      // 레이스 가드: 그 사이 누군가 재접속했다면 방을 유지
      if (this.#humans(room).some((p) => p.connected)) return;
      this.destroyRoom(room);
    }, EMPTY_ROOM_TTL_MS);
    if (room.destroyTimer.unref) room.destroyTimer.unref();
  }

  #cancelDestroy(room) {
    if (room.destroyTimer) { clearTimeout(room.destroyTimer); room.destroyTimer = null; }
  }

  #generateCode() {
    for (let tries = 0; tries < 100; tries++) {
      let code = '';
      for (let i = 0; i < 6; i++) code += CODE_CHARS[this.rng.int(0, CODE_CHARS.length - 1)];
      if (!this.rooms.has(code)) return code;
    }
    throw new GameError('CODE_FAIL', '방 코드를 생성하지 못했습니다.');
  }

  #uniqueNickname(room, nick) {
    let result = nick;
    let n = 2;
    const names = () => [...room.players.values()].map((p) => p.nickname);
    while (names().includes(result)) result = `${nick}${n++}`;
    return result;
  }

  /** 로비 화면용 방 상태 */
  roomView(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      status: room.status,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      players: [...room.players.values()].map((p) => ({
        id: p.id,
        nickname: p.nickname,
        charId: p.charId,
        ready: p.ready,
        connected: p.connected,
        isBot: !!p.isBot,
      })),
    };
  }

  /** 전투 화면용 게임 상태 (손패는 viewerId 본인 것만) */
  gameView(room, viewerId = null) {
    if (!room.game) return null;
    return publicState(room.game, room.deadline, viewerId);
  }
}

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function sanitizeNickname(nickname) {
  const nick = String(nickname || '').trim().slice(0, 12);
  if (!nick) throw new GameError('BAD_NICK', '닉네임을 입력하세요.');
  return nick;
}
