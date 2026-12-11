/**
 * CHAOS FIELD 서버 진입점.
 * - Express: 정적 파일(public/) + 캐릭터 메타 API
 * - Socket.IO: 실시간 멀티플레이 (방/게임 이벤트)
 *
 * 클라이언트는 "행동 요청"만 보내고, 모든 판정은 서버(engine.js)가 수행한다.
 */
import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import path from 'node:path';
import os from 'node:os';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { RoomManager, FIRST_ROUND_BONUS } from './rooms.js';
import { createSecureRng } from './game/rng.js';
import { CHARACTERS } from './game/characters.js';
import {
  CARDS, HAND_MAX, STACK_MAX, ATK_CAP, SWING, HEAT, GRUDGE, GHOST, PERFECT_DMG, REDIRECT_MAX, TICKER_DMG, WILL_MS,
} from './game/cards.js';
import { GameError, eventsFor, TURN_TIME_MS as ENGINE_TURN_MS, DEFENSE_TIME_MS } from './game/engine.js';
import { BEAT_MS } from './game/pacing.js';
import { CHAOS_EVENTS } from './game/chaos.js';
import { PHRASES } from './game/phrases.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const TURN_TIME_MS = Number(process.env.TURN_TIME_MS) || ENGINE_TURN_MS;

/** /api/cards 페이로드 (FUN_SPEC 4.4) */
export function cardsPayload({ turnTimeMs = TURN_TIME_MS, defenseTimeMs = DEFENSE_TIME_MS, firstRoundBonusMs = FIRST_ROUND_BONUS } = {}) {
  return {
    cards: CARDS,
    handMax: HAND_MAX,
    beatMs: BEAT_MS,
    constants: { STACK_MAX, ATK_CAP, SWING, HEAT, GRUDGE, GHOST, PERFECT_DMG, REDIRECT_MAX, TICKER_DMG, WILL_MS },
    events: CHAOS_EVENTS,
    phrases: PHRASES,
    timers: { turnMs: turnTimeMs, defenseMs: defenseTimeMs, firstRoundBonusMs },
  };
}

/**
 * @param {object} [opts] turnTimeMs, defenseTimeMs, paceFactor, botDelayMs, rematchDelayMs, willMs, firstRoundBonusMs
 */
export function createApp({
  turnTimeMs = TURN_TIME_MS, defenseTimeMs, paceFactor, botDelayMs, rematchDelayMs, willMs, firstRoundBonusMs,
} = {}) {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    // 같은 출처에서 서빙되므로 CORS 불필요. 페이로드 크기 제한.
    maxHttpBufferSize: 1e4,
  });

  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/api/characters', (_req, res) => res.json(CHARACTERS));
  const cardsInfo = cardsPayload({
    turnTimeMs, defenseTimeMs: defenseTimeMs ?? DEFENSE_TIME_MS, firstRoundBonusMs: firstRoundBonusMs ?? FIRST_ROUND_BONUS,
  });
  app.get('/api/cards', (_req, res) => res.json(cardsInfo));
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  // 같은 와이파이 친구가 접속할 주소 (로비의 '초대 링크'에서 사용)
  app.get('/api/server-info', (_req, res) => res.json({
    port: httpServer.address()?.port ?? PORT,
    lanUrls: lanAddresses().map((ip) => `http://${ip}:${httpServer.address()?.port ?? PORT}`),
  }));

  const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const manager = new RoomManager({
    rng: createSecureRng(),
    turnTimeMs,
    ...defined({ defenseTimeMs, paceFactor, botDelayMs, rematchDelayMs, willMs, firstRoundBonusMs }),
    onRoomUpdate: (room) => io.to(room.code).emit('room:update', manager.roomView(room)),
    onSay: (room, msg) => io.to(room.code).emit('room:said', msg),
    // 손패가 사람마다 달라서 소켓별로 따로 보낸다
    onGameUpdate: (room, events) => {
      const ids = io.sockets.adapter.rooms.get(room.code);
      if (!ids) return;
      for (const sid of ids) {
        const sock = io.sockets.sockets.get(sid);
        if (sock) {
          sock.emit('game:update', {
            state: manager.gameView(room, sock.data.playerId),
            events: eventsFor(events, sock.data.playerId), // 숨은 카드는 당사자에게만
          });
        }
      }
    },
  });

  io.on('connection', (socket) => {
    /** socket.data: { code, playerId, token } */

    const withRoom = (fn) => (payload, ack) => {
      try {
        const room = manager.rooms.get(socket.data.code);
        if (!room || !socket.data.playerId) throw new GameError('NO_ROOM', '참가 중인 방이 없습니다.');
        const result = fn(room, payload || {});
        if (typeof ack === 'function') ack({ ok: true, ...(result || {}) });
      } catch (err) {
        respondError(ack, err);
      }
    };

    socket.on('room:create', (payload, ack) => {
      try {
        leaveCurrentRoom(socket);
        const { room, player, token } = manager.createRoom(payload?.nickname);
        bindSocket(socket, room, player, token);
        if (typeof ack === 'function') {
          ack({ ok: true, code: room.code, playerId: player.id, token, room: manager.roomView(room) });
        }
        manager.onRoomUpdate(room);
      } catch (err) {
        respondError(ack, err);
      }
    });

    socket.on('room:join', (payload, ack) => {
      try {
        leaveCurrentRoom(socket);
        const { room, player, token } = manager.joinRoom(payload?.code, payload?.nickname);
        bindSocket(socket, room, player, token);
        if (typeof ack === 'function') {
          ack({ ok: true, code: room.code, playerId: player.id, token, room: manager.roomView(room) });
        }
        manager.onRoomUpdate(room);
      } catch (err) {
        respondError(ack, err);
      }
    });

    socket.on('session:resume', (payload, ack) => {
      try {
        const resumed = manager.resume(payload?.token);
        if (!resumed) {
          if (typeof ack === 'function') ack({ ok: false, error: { code: 'EXPIRED', message: '세션이 만료되었습니다.' } });
          return;
        }
        const { room, player } = resumed;
        // 이 소켓이 이미 다른 방/플레이어에 바인딩돼 있었다면 먼저 정리
        // (정리하지 않으면 영구 '접속 중' 좀비 플레이어와 방 누수가 발생)
        if (socket.data.code && (socket.data.code !== room.code || socket.data.playerId !== player.id)) {
          const oldRoom = manager.rooms.get(socket.data.code);
          if (oldRoom) {
            manager.handleDisconnect(oldRoom, socket.data.playerId); // 탈락이 아닌 오프라인 처리
            socket.leave(oldRoom.code);
          }
        }
        bindSocket(socket, room, player, payload.token);
        if (typeof ack === 'function') {
          ack({
            ok: true,
            code: room.code,
            playerId: player.id,
            token: payload.token,
            room: manager.roomView(room),
            game: manager.gameView(room, player.id),
          });
        }
        manager.onRoomUpdate(room);
      } catch (err) {
        respondError(ack, err);
      }
    });

    socket.on('room:selectChar', withRoom((room, payload) => {
      manager.selectCharacter(room, socket.data.playerId, payload.charId);
    }));

    socket.on('room:ready', withRoom((room, payload) => {
      manager.setReady(room, socket.data.playerId, payload.ready);
    }));

    socket.on('room:addBot', withRoom((room) => {
      manager.addBot(room, socket.data.playerId);
    }));

    socket.on('room:removeBot', withRoom((room, payload) => {
      manager.removeBot(room, socket.data.playerId, typeof payload.botId === 'string' ? payload.botId : '');
    }));

    socket.on('room:start', withRoom((room) => {
      manager.startGame(room, socket.data.playerId);
    }));

    socket.on('room:leave', withRoom((room) => {
      manager.leave(room, socket.data.playerId, socket.data.token);
      socket.leave(room.code);
      socket.data.code = null;
      socket.data.playerId = null;
      socket.data.token = null;
    }));

    socket.on('game:action', withRoom((room, payload) => {
      const action = {
        actionId: typeof payload.actionId === 'string' ? payload.actionId.slice(0, 64) : undefined,
        type: payload.type,
        targetId: typeof payload.targetId === 'string' ? payload.targetId : undefined,
        cardId: typeof payload.cardId === 'string' ? payload.cardId.slice(0, 16) : undefined,
        cardIds: Array.isArray(payload.cardIds)
          ? payload.cardIds.filter((x) => typeof x === 'string').slice(0, 12).map((x) => x.slice(0, 16))
          : undefined,
        swing: payload.swing === true,
      };
      return manager.handleAction(room, socket.data.playerId, action);
    }));

    socket.on('room:options', withRoom((room, payload) => {
      manager.setOptions(room, socket.data.playerId, payload);
    }));

    socket.on('room:say', withRoom((room, payload) => {
      manager.say(room, socket.data.playerId, payload.phraseId);
    }));

    socket.on('room:poke', withRoom((room) => {
      manager.poke(room, socket.data.playerId);
    }));

    socket.on('room:rematch', withRoom((room, payload) => {
      manager.voteRematch(room, socket.data.playerId, payload.yes === true);
    }));

    socket.on('game:wake', withRoom((room) => {
      manager.wake(room, socket.data.playerId);
    }));

    socket.on('disconnect', () => {
      const room = manager.rooms.get(socket.data.code);
      if (room && socket.data.playerId) {
        // 재접속 레이스 가드: 이 소켓이 그 플레이어의 '현재' 소켓일 때만 처리.
        // (재접속이 끝난 뒤 늦게 도착한 구 소켓의 disconnect 가 접속 중인
        //  플레이어를 오프라인 처리/삭제하는 것을 방지)
        const player = room.players.get(socket.data.playerId);
        if (player && player.socketId === socket.id) {
          manager.handleDisconnect(room, socket.data.playerId);
        }
      }
    });

    function leaveCurrentRoom(sock) {
      const room = manager.rooms.get(sock.data.code);
      if (room && sock.data.playerId) {
        manager.leave(room, sock.data.playerId, sock.data.token);
        sock.leave(room.code);
      }
      sock.data.code = null;
      sock.data.playerId = null;
      sock.data.token = null;
    }

    function bindSocket(sock, room, player, token) {
      sock.data.code = room.code;
      sock.data.playerId = player.id;
      sock.data.token = token;
      player.socketId = sock.id; // 현재 소켓 기록 (stale disconnect 판별용)
      sock.join(room.code);
    }
  });

  function respondError(ack, err) {
    const payload = err instanceof GameError
      ? { code: err.code, message: err.message }
      : { code: 'INTERNAL', message: '서버 오류가 발생했습니다.' };
    if (!(err instanceof GameError)) console.error('[server]', err);
    if (typeof ack === 'function') ack({ ok: false, error: payload });
  }

  return { app, httpServer, io, manager };
}

// 직접 실행 시 서버 기동 (테스트에서는 createApp 을 가져다 사용)
/** 이 컴퓨터의 사설망(와이파이/유선) IPv4 주소 — 사설 대역을 앞에 정렬 */
export function lanAddresses() {
  const ips = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if ((a.family === 'IPv4' || a.family === 4) && !a.internal) ips.push(a.address);
    }
  }
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return [...new Set(ips)].sort((a, b) => rank(a) - rank(b));
}

function openBrowser(url) {
  const cmd = process.platform === 'win32' ? `start "" "${url}"`
    : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {}); // 실패해도 무시 (주소는 콘솔에 안내됨)
}

// 직접 실행 시 서버 기동 (테스트에서는 createApp 을 가져다 사용)
// 호스트를 지정하지 않으므로 모든 네트워크 주소에서 접속을 받는다 → 같은 와이파이 기기에서 접속 가능
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { httpServer } = createApp();
  httpServer.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n[오류] ${PORT}번 포트가 이미 사용 중입니다. 이미 켜진 CHAOS FIELD 창이 있는지 확인하세요.\n`);
      process.exit(1);
    }
    throw err;
  });
  httpServer.listen(PORT, () => {
    const lan = lanAddresses();
    const line = '═'.repeat(56);
    console.log(`\n${line}`);
    console.log('  CHAOS FIELD 서버가 켜졌습니다!');
    console.log(`\n  내 컴퓨터에서:      http://localhost:${PORT}`);
    if (lan.length) {
      console.log('  같은 와이파이 친구: ' + lan.map((ip) => `http://${ip}:${PORT}`).join('\n                     '));
    } else {
      console.log('  (네트워크 주소를 찾지 못했습니다. 와이파이 연결을 확인하세요.)');
    }
    console.log('\n  친구는 위 주소를 휴대폰/PC 브라우저에 입력하거나,');
    console.log('  로비의 [초대 링크] 를 받아서 열면 됩니다.');
    console.log('  이 창을 닫으면 서버가 꺼집니다.');
    console.log(`${line}\n`);
    if (process.env.OPEN_BROWSER) openBrowser(`http://localhost:${PORT}`);
  });
}
