/**
 * 게임방 관리 계층 (소켓 비의존 — index.js 가 Socket.IO 와 연결).
 *
 * 담당: 방 생성/코드/참가/퇴장, 캐릭터 선택, 준비 상태, 방 옵션, 게임 시작/한 판 더,
 *       턴 타이머(45/15초) + AFK 사다리 + 자동 조종 + 빨리 감기, 유언장 타이머, 유령 봇,
 *       한마디/재촉 레이트 리밋, 오늘의 전적, 재접속 토큰, 방 삭제. (SPEC 5/6, FUN_SPEC 5.4)
 */
import { randomBytes } from 'node:crypto';
import {
  createGame, applyAction, publicState, drainEvents, forfeit, setConnected, resolveWillDefault,
  GameError, TURN_TIME_MS, DEFENSE_TIME_MS, actorId, RULES_V3,
} from './game/engine.js';
import { CHARACTERS, CHARACTER_IDS } from './game/characters.js';
import { chooseBotAction, chooseBotGhostAction } from './game/bot.js';
import { paceMs } from './game/pacing.js';
import { WILL_MS } from './game/cards.js';
import { SAY_MAX_PHRASE, POKE_PHRASE } from './game/phrases.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 혼동 문자(I,O,0,1) 제외
const MAX_ROOMS = 500;
const MIN_PLAYERS = 3;
const MAX_PLAYERS = 5;
const EMPTY_ROOM_TTL_MS = 5 * 60_000; // 전원 이탈 시 방 보존 시간
const BOT_NAMES = ['봇 알파', '봇 베타', '봇 감마', '봇 델타', '봇 오메가'];

/* 자동 행동 템포 (ms) */
export const BOT_TURN = 1000;        // 봇/자동 조종의 그 턴 첫 행동
export const BOT_CHAIN = 650;        // 같은 턴 두 번째 이후 행동
export const BOT_DEFENSE = 650;      // 방어
export const BOT_FF = 220;           // 빨리 감기
export const AUTOPILOT = 1500;       // AFK 자동 조종 대기
export const OFFLINE_GRACE = 3000;   // 오프라인 사람 자기 턴 유예
export const AFK_TURN = 15_000;      // AFK 1회 이상: 턴 제한
export const AFK_DEFENSE = 8000;     // AFK 1회 이상: 방어 제한
export const FIRST_ROUND_BONUS = 15_000;
export const PACE_EXTEND_MAX = 2500; // 연출만큼 마감 연장 상한
export const REMATCH_DELAY = 3000;

const SAY_CAPACITY = 3;
const SAY_REFILL_MS = 4000;
const POKE_AFTER_MS = 10_000;
const POKE_COOLDOWN_MS = 6000;

export class RoomManager {
  /**
   * @param {object} deps
   * @param {object} deps.rng           rng.js 인터페이스
   * @param {(room) => void} deps.onRoomUpdate  로비 상태 브로드캐스트
   * @param {(room, events) => void} deps.onGameUpdate  게임 상태 브로드캐스트
   * @param {(room, msg) => void} [deps.onSay]  한마디/재촉 브로드캐스트
   * @param {() => number} [deps.now]
   * @param {number} [deps.turnTimeMs]
   * @param {number} [deps.defenseTimeMs]
   * @param {number} [deps.botDelayMs]   주면 모든 자동 행동 템포를 이 값으로 (테스트 결정성)
   * @param {number} [deps.paceFactor]   연출 페이싱 반영 비율 (테스트는 0)
   * @param {number} [deps.rematchDelayMs]
   * @param {number} [deps.willMs]
   * @param {number} [deps.firstRoundBonusMs]
   */
  constructor({
    rng, onRoomUpdate, onGameUpdate, onSay = () => {}, now = Date.now,
    turnTimeMs = TURN_TIME_MS, defenseTimeMs = DEFENSE_TIME_MS, botDelayMs,
    paceFactor = 1, rematchDelayMs = REMATCH_DELAY, willMs = WILL_MS, firstRoundBonusMs = FIRST_ROUND_BONUS,
  }) {
    this.rng = rng;
    this.onRoomUpdate = onRoomUpdate;
    this.onGameUpdate = onGameUpdate;
    this.onSay = onSay;
    this.now = now;
    this.turnTimeMs = turnTimeMs;
    this.defenseTimeMs = defenseTimeMs;
    this.paceFactor = paceFactor;
    this.rematchDelayMs = rematchDelayMs;
    this.willMs = willMs;
    this.firstRoundBonusMs = firstRoundBonusMs;
    const d = (v) => (botDelayMs === undefined ? v : botDelayMs);
    this.tempo = {
      turn: d(BOT_TURN), chain: d(BOT_CHAIN), defense: d(BOT_DEFENSE), ff: d(BOT_FF),
      autopilot: d(AUTOPILOT), offline: d(OFFLINE_GRACE),
    };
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
      options: { chaosEvents: true, ghostMeddle: true },
      paceMs: 0,
      turnTotalMs: 0,
      phaseStartedAt: null,
      lastPokeAt: 0,
      lastAutoActor: null,
      lastAutoTurn: -1,
      willTimers: new Map(),
      series: { games: 0, wins: new Map(), streakId: null, streak: 0 },
      lastResult: null,
      rematch: null,
      rematchTimer: null,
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
      afk: 0,
      sayTokens: SAY_CAPACITY,
      sayAt: this.now(),
    };
    room.players.set(player.id, player);
    if (!room.hostId) room.hostId = player.id;
    const token = randomBytes(16).toString('hex');
    this.tokens.set(token, { code: room.code, playerId: player.id });
    this.#cancelDestroy(room);
    this.#checkRematch(room, { silent: true });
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
    player.afk = 0;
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
    this.#checkRematch(room, { silent: true });
    this.onRoomUpdate(room);
  }

  /** 연결 끊김 (소켓 drop): 탈락이 아니라 오프라인 표시 + 자동 조종 */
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
      this.#checkRematch(room, { silent: true });
      this.onRoomUpdate(room);
      return;
    }

    // 게임 중: 오프라인 표시, 차례가 오면 자동 조종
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
    if (room.rematchTimer) clearTimeout(room.rematchTimer);
    this.#clearWillTimers(room);
    room.botSeq = (room.botSeq || 0) + 1; // 대기 중인 봇 콜백 무효화
    room.timerSeq = (room.timerSeq || 0) + 1;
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

  /** 방 옵션 (방장 전용, 로비에서만). 불리언이 아닌 값은 무시 */
  setOptions(room, playerId, opts = {}) {
    if (room.hostId !== playerId) throw new GameError('NOT_HOST', '방장만 옵션을 바꿀 수 있습니다.');
    if (room.status !== 'lobby') throw new GameError('IN_GAME', '게임 중에는 옵션을 바꿀 수 없습니다.');
    if (typeof opts.chaosEvents === 'boolean') room.options.chaosEvents = opts.chaosEvents;
    if (typeof opts.ghostMeddle === 'boolean') room.options.ghostMeddle = opts.ghostMeddle;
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
      afk: 0,
      sayTokens: SAY_CAPACITY,
      sayAt: this.now(),
    };
    room.players.set(bot.id, bot);
    if (room.rematch && !room.rematch.votes.includes(bot.id)) room.rematch.votes.push(bot.id);
    this.#checkRematch(room, { silent: true });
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
    this.#checkRematch(room, { silent: true });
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
    this.#launch(room);
  }

  /** 한 판 더 투표 (결과 화면). 접속 중인 사람 전원 찬성이면 카운트다운 후 시작 */
  voteRematch(room, playerId, yes) {
    if (room.status !== 'lobby' || !room.rematch) throw new GameError('NO_REMATCH', '지금은 한 판 더를 할 수 없어요.');
    const player = room.players.get(playerId);
    if (!player) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    if (!player.charId) throw new GameError('NO_CHAR', '먼저 캐릭터를 선택하세요.');
    const votes = room.rematch.votes;
    const i = votes.indexOf(playerId);
    if (yes && i < 0) votes.push(playerId);
    if (!yes && i >= 0) votes.splice(i, 1);
    this.#checkRematch(room, { silent: true });
    this.onRoomUpdate(room);
  }

  /* ───────────── 게임 행동 ───────────── */

  handleAction(room, playerId, action) {
    if (room.status !== 'playing' || !room.game) throw new GameError('NO_GAME', '진행 중인 게임이 없습니다.');
    const result = applyAction(room.game, playerId, action, this.rng, this.now);
    if (result.duplicate) return result; // 중복 요청: 상태 변화 없음, 브로드캐스트 생략
    const pl = room.players.get(playerId);
    if (pl) pl.afk = 0;
    this.#afterGameChange(room);
    return result;
  }

  /** 자동 조종 해제 ('내가 할게요') */
  wake(room, playerId) {
    if (room.status !== 'playing' || !room.game || room.game.status !== 'active') {
      throw new GameError('NO_GAME', '진행 중인 게임이 없습니다.');
    }
    const pl = room.players.get(playerId);
    if (!pl) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    pl.afk = 0;
    const game = room.game;
    if (actorId(game) === playerId && room.botTimer && room.botActor === playerId) {
      clearTimeout(room.botTimer);
      room.botTimer = null;
      room.botSeq = (room.botSeq || 0) + 1;
      this.#armTurnTimer(room, { limit: game.pending ? this.defenseTimeMs : AFK_TURN });
    }
    this.onGameUpdate(room, []);
    this.#maybeScheduleBot(room);
  }

  /** 한마디 (고정 문구 0~11, 토큰 버킷) */
  say(room, playerId, phraseId) {
    const pl = room.players.get(playerId);
    if (!pl) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    if (!Number.isInteger(phraseId) || phraseId < 0 || phraseId > SAY_MAX_PHRASE) {
      throw new GameError('BAD_PHRASE', '알 수 없는 문구입니다.');
    }
    this.#takeSayToken(pl);
    this.onSay(room, { playerId, phraseId });
  }

  /** 재촉: 지금 행동할 사람(접속 중, 자동 조종 아님)에게 '빨리빨리' */
  poke(room, playerId) {
    const game = room.game;
    if (room.status !== 'playing' || !game || game.status !== 'active') throw new GameError('NO_GAME', '진행 중인 게임이 없습니다.');
    const pl = room.players.get(playerId);
    if (!pl) throw new GameError('NO_PLAYER', '방에 없는 플레이어입니다.');
    const targetId = actorId(game);
    const target = room.players.get(targetId);
    if (!target || target.isBot || !target.connected || this.#isAuto(target) || targetId === playerId) {
      throw new GameError('POKE_TARGET', '재촉할 사람이 없어요');
    }
    const now = this.now();
    if (room.phaseStartedAt === null || now - room.phaseStartedAt < POKE_AFTER_MS) throw new GameError('POKE_EARLY', '조금만 기다려 줘요');
    if (now - room.lastPokeAt < POKE_COOLDOWN_MS) throw new GameError('POKE_COOLDOWN', '방금 재촉했어요');
    this.#takeSayToken(pl);
    room.lastPokeAt = now;
    this.onSay(room, { playerId, phraseId: POKE_PHRASE, targetId, poke: true });
  }

  /* ───────────── 내부 ───────────── */

  #takeSayToken(pl) {
    const now = this.now();
    if (pl.sayTokens === undefined) { pl.sayTokens = SAY_CAPACITY; pl.sayAt = now; }
    const add = Math.floor((now - pl.sayAt) / SAY_REFILL_MS);
    if (add > 0) {
      pl.sayTokens = Math.min(SAY_CAPACITY, pl.sayTokens + add);
      pl.sayAt += add * SAY_REFILL_MS;
    }
    if (pl.sayTokens >= SAY_CAPACITY) pl.sayAt = now;
    if (pl.sayTokens < 1) throw new GameError('SLOW_DOWN', '잠깐, 숨 좀 돌리고');
    pl.sayTokens -= 1;
  }

  /** 자동 조종 대상: 봇, 오프라인 사람, AFK 2회 이상 */
  #isAuto(pl) {
    return !!pl && (pl.isBot || !pl.connected || (pl.afk || 0) >= 2);
  }

  /** 살아 있고 접속 중이며 자동 조종이 아닌 사람이 0명이면 빨리 감기 */
  #fastForward(room) {
    const game = room.game;
    if (!game || game.status !== 'active') return false;
    return !Object.values(game.players).some((gp) => {
      if (!gp.alive) return false;
      const pl = room.players.get(gp.id);
      return pl && !pl.isBot && pl.connected && (pl.afk || 0) < 2;
    });
  }

  #launch(room) {
    const players = [...room.players.values()];
    const firstPlayerId = players.length >= 4 ? room.lastResult?.firstOutId ?? undefined : undefined;
    room.game = createGame(
      players.map((p) => ({ id: p.id, nickname: p.nickname, charId: p.charId, isBot: !!p.isBot })),
      this.rng,
      this.now,
      {
        rules: { ...RULES_V3, events: room.options.chaosEvents, ghost: room.options.ghostMeddle },
        firstPlayerId,
      },
    );
    room.status = 'playing';
    room.rematch = null;
    if (room.rematchTimer) { clearTimeout(room.rematchTimer); room.rematchTimer = null; }
    this.#clearWillTimers(room);
    room.paceMs = 0;
    room.lastPokeAt = 0;
    room.lastAutoActor = null;
    room.lastAutoTurn = -1;
    room.armedPhase = null;
    for (const p of players) { p.ready = !!p.isBot; p.afk = 0; }
    this.onRoomUpdate(room);
    this.#afterGameChange(room);
  }

  /** 한 판 더 조건: 접속 중 사람 전원 투표, 3명 이상, 전원 캐릭터 */
  #rematchReady(room) {
    if (!room.rematch || room.status !== 'lobby') return false;
    const players = [...room.players.values()];
    if (players.length < MIN_PLAYERS || !players.every((p) => p.charId)) return false;
    const humans = players.filter((p) => !p.isBot && p.connected);
    return humans.length > 0 && humans.every((p) => room.rematch.votes.includes(p.id));
  }

  #checkRematch(room, { silent = false } = {}) {
    if (!room.rematch) return;
    room.rematch.votes = room.rematch.votes.filter((id) => room.players.has(id));
    const ready = this.#rematchReady(room);
    if (ready && !room.rematch.startAt) {
      room.rematch.startAt = this.now() + this.rematchDelayMs;
      room.rematchTimer = setTimeout(() => {
        room.rematchTimer = null;
        if (!this.rooms.has(room.code) || !room.rematch) return;
        if (!this.#rematchReady(room)) {
          room.rematch.startAt = null;
          this.onRoomUpdate(room);
          return;
        }
        try { this.#launch(room); } catch (err) { console.error('[rematch]', err); }
      }, this.rematchDelayMs);
      if (room.rematchTimer.unref) room.rematchTimer.unref();
    } else if (!ready && room.rematch.startAt) {
      if (room.rematchTimer) { clearTimeout(room.rematchTimer); room.rematchTimer = null; }
      room.rematch.startAt = null;
    }
    if (!silent) this.onRoomUpdate(room);
  }

  #clearWillTimers(room) {
    for (const t of room.willTimers.values()) clearTimeout(t);
    room.willTimers.clear();
  }

  /** 죽은 봇 유령: 픽/찜 (최대 2번). 생긴 이벤트를 반환 */
  #runBotGhosts(room) {
    const game = room.game;
    const out = [];
    if (!game || game.status !== 'active') return out;
    for (const gp of Object.values(game.players)) {
      if (gp.alive || !gp.ghost) continue;
      const pl = room.players.get(gp.id);
      if (!pl || !pl.isBot) continue;
      for (let k = 0; k < 2 && game.status === 'active'; k++) {
        const ga = chooseBotGhostAction(game, gp.id, this.rng);
        if (!ga) break;
        try { applyAction(game, gp.id, ga, this.rng, this.now); } catch (err) {
          if (!(err instanceof GameError)) throw err;
          break;
        }
      }
    }
    out.push(...drainEvents(game));
    return out;
  }

  /** 유언장: 자동 대상은 즉시 기본값, 사람은 willMs 타이머 */
  #handleWills(room) {
    const game = room.game;
    const out = [];
    for (const [fromId, t] of [...room.willTimers]) {
      if (!game.wills.some((w) => w.fromId === fromId)) { clearTimeout(t); room.willTimers.delete(fromId); }
    }
    for (const w of game.wills.slice()) {
      if (room.willTimers.has(w.fromId) || game.status !== 'active') continue;
      const owner = room.players.get(w.fromId);
      if (!owner || this.#isAuto(owner)) {
        resolveWillDefault(game, w.fromId, this.rng, this.now);
        out.push(...drainEvents(game));
        continue;
      }
      const t = setTimeout(() => {
        room.willTimers.delete(w.fromId);
        if (!this.rooms.has(room.code) || room.game !== game || game.status !== 'active') return;
        try {
          if (resolveWillDefault(game, w.fromId, this.rng, this.now)) this.#afterGameChange(room);
        } catch (err) { console.error('[will]', err); }
      }, this.willMs);
      if (t.unref) t.unref();
      room.willTimers.set(w.fromId, t);
    }
    return out;
  }

  /** 게임 상태 변화 후처리: 페이싱 → 유령 봇 → 유언장 → (종료 | 타이머 재장전 + 브로드캐스트 + 자동 행동) */
  #afterGameChange(room, { skipTimerReset = false } = {}) {
    const game = room.game;
    if (!game) return;

    const events = drainEvents(game);
    events.push(...this.#runBotGhosts(room));
    if (game.status === 'active') events.push(...this.#handleWills(room));
    room.paceMs = this.paceFactor * paceMs(events);

    if (game.status === 'ended') {
      if (room.turnTimer) { clearTimeout(room.turnTimer); room.turnTimer = null; }
      if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
      room.botSeq = (room.botSeq || 0) + 1;
      room.timerSeq = (room.timerSeq || 0) + 1;
      this.#clearWillTimers(room);
      room.deadline = null;
      room.armedPhase = null;
      this.onGameUpdate(room, events);
      // 오늘의 전적
      const s = room.series;
      s.games += 1;
      if (game.winnerId) {
        s.wins.set(game.winnerId, (s.wins.get(game.winnerId) || 0) + 1);
        if (s.streakId === game.winnerId) s.streak += 1;
        else { s.streakId = game.winnerId; s.streak = 1; }
      } else { s.streakId = null; s.streak = 0; }
      let firstOut = null;
      for (const gp of Object.values(game.players)) {
        if (gp.place && (!firstOut || gp.place > firstOut.place) && gp.id !== game.winnerId) firstOut = gp;
      }
      room.lastResult = { winnerId: game.winnerId ?? null, firstOutId: firstOut ? firstOut.id : null };
      // 게임 종료 → 방은 로비로 복귀 (한 판 더 가능). 최종 상태는 클라이언트가 결과 카드로 유지.
      room.status = 'lobby';
      // 게임 중 끊긴 채 복귀하지 못한 플레이어(유령)는 자리에서 제거 — 방 누수/재대결 불가 방지
      for (const [id, pl] of [...room.players]) {
        if (!pl.connected) room.players.delete(id);
      }
      if (!this.#hasHumans(room)) { this.destroyRoom(room); return; }
      if (!room.players.has(room.hostId)) this.#promoteHost(room);
      for (const p of room.players.values()) { p.ready = !!p.isBot; p.afk = 0; }
      room.rematch = { votes: [...room.players.values()].filter((p) => p.isBot).map((p) => p.id), startAt: null };
      this.onRoomUpdate(room);
      return;
    }

    // 행동할 사람이 실제로 바뀌었을 때만 타이머 재장전 (턴 시작, 방어 시작/끝).
    // 아이템/해킹처럼 턴이 이어지는 행동으로 제한 시간이 늘어나지 않게 한다.
    if (!skipTimerReset && room.armedPhase !== game.phaseSeq) this.#armTurnTimer(room);
    this.onGameUpdate(room, events);
    this.#maybeScheduleBot(room);
  }

  /**
   * 지금 행동할 사람이 자동 대상(봇/오프라인/AFK 2회)이면 잠시 뒤 봇 AI 로 대신 행동한다.
   * 지연 = max(템포 표, 연출 길이 + 250), 빨리 감기면 220 고정.
   */
  #maybeScheduleBot(room) {
    const game = room.game;
    if (!game || game.status !== 'active' || room.botTimer) return;
    const actor = actorId(game);
    const pl = room.players.get(actor);
    if (!this.#isAuto(pl)) return;
    let delay;
    if (this.#fastForward(room)) delay = this.tempo.ff;
    else {
      const chain = !game.pending && room.lastAutoActor === actor && room.lastAutoTurn === game.turnCount;
      let tempo;
      if (game.pending) tempo = pl.isBot || !pl.connected ? this.tempo.defense : this.tempo.autopilot;
      else if (chain) tempo = this.tempo.chain;
      else if (pl.isBot) tempo = this.tempo.turn;
      else if (!pl.connected) tempo = this.tempo.offline;
      else tempo = this.tempo.autopilot;
      delay = Math.max(tempo, room.paceMs + 250 * this.paceFactor);
    }
    const seq = room.botSeq = (room.botSeq || 0) + 1;
    room.botActor = actor;
    room.botDelay = delay; // 테스트/디버그용
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (room.botSeq !== seq || !this.rooms.has(room.code)) return; // 방 삭제 등으로 무효
      const g = room.game;
      if (!g || g.status !== 'active') return;
      if (actorId(g) !== actor) { this.#maybeScheduleBot(room); return; } // 그 사이 차례가 바뀜
      if (!this.#isAuto(room.players.get(actor))) return; // 그 사이 복귀함 (턴 타이머는 그대로)
      try {
        room.lastAutoActor = actor;
        room.lastAutoTurn = g.turnCount;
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
    }, delay);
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

  /**
   * 제한 시간: 자기 턴이면 자동 패스, 방어 중이면 방어 없이 맞는다. 사람이면 AFK +1.
   * limit = 방어 15초(AFK 8초) / 턴 45초(첫 라운드 +15초, AFK 15초), 마감은 연출 길이만큼 연장(최대 2.5초).
   */
  #armTurnTimer(room, { limit: forcedLimit } = {}) {
    if (room.turnTimer) clearTimeout(room.turnTimer);
    // 시퀀스 토큰: 늦게 발화한 구(舊) 타이머 콜백은 무효 처리
    const seq = room.timerSeq = (room.timerSeq || 0) + 1;
    const game = room.game;
    room.armedPhase = game.phaseSeq;
    const pl = room.players.get(actorId(game));
    const afk = pl && !pl.isBot ? (pl.afk || 0) : 0;
    let limit;
    if (forcedLimit !== undefined) limit = forcedLimit;
    else if (game.pending) limit = afk >= 1 ? AFK_DEFENSE : this.defenseTimeMs;
    else if (afk >= 1) limit = AFK_TURN;
    else limit = this.turnTimeMs + (game.turnCount <= game.order.length ? this.firstRoundBonusMs : 0);
    const now = this.now();
    const extend = Math.min(room.paceMs, PACE_EXTEND_MAX);
    room.turnTotalMs = limit;
    room.phaseStartedAt = now;
    room.deadline = now + limit + extend;
    room.turnTimer = setTimeout(() => {
      try {
        if (room.timerSeq !== seq) return;
        const g = room.game;
        if (!g || g.status !== 'active') return;
        const actor = actorId(g);
        const ap = room.players.get(actor);
        if (ap && !ap.isBot) ap.afk = (ap.afk || 0) + 1;
        const action = g.pending
          ? { type: 'defend', cardIds: [], timeout: true }
          : { type: 'pass', timeout: true };
        applyAction(g, actor, action, this.rng, this.now);
        this.#afterGameChange(room);
      } catch (err) {
        console.error('[turn-timer]', err);
      }
    }, limit + extend);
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
    const s = room.series;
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
      options: { ...room.options },
      series: {
        games: s.games,
        wins: [...s.wins].map(([id, n]) => ({ id, n })),
        streak: s.streakId && s.streak >= 2 ? { id: s.streakId, n: s.streak } : null,
      },
      rematch: room.rematch ? { votes: room.rematch.votes.slice(), startAt: room.rematch.startAt } : null,
      lastWinnerId: room.lastResult?.winnerId ?? null,
      serverNow: this.now(),
    };
  }

  /** 전투 화면용 게임 상태 (손패는 viewerId 본인 것만) */
  gameView(room, viewerId = null) {
    if (!room.game) return null;
    const view = publicState(room.game, room.deadline, viewerId);
    view.serverNow = this.now();
    view.turnTotalMs = room.turnTotalMs;
    view.phaseStartedAt = room.phaseStartedAt;
    view.fastForward = this.#fastForward(room);
    for (const p of Object.values(view.players)) {
      const pl = room.players.get(p.id);
      p.auto = !!pl && !pl.isBot && room.game.status === 'active' && this.#isAuto(pl);
    }
    return view;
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
