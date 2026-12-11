/**
 * Socket.IO 통신 래퍼.
 * 클라이언트는 서버에 "행동 요청"만 보내고, 판정 결과는 서버 브로드캐스트로 받는다.
 */
/* global io */

export class Net {
  constructor() {
    this.socket = io({
      reconnection: true,
      reconnectionDelay: 700,
      reconnectionDelayMax: 4000,
    });
  }

  on(event, fn) {
    this.socket.on(event, fn);
  }

  get connected() {
    return this.socket.connected;
  }

  /** ack 기반 요청. 항상 {ok, ...} 또는 {ok:false, error} 형태로 resolve. */
  request(event, payload = {}) {
    return new Promise((resolve) => {
      this.socket.timeout(8000).emit(event, payload, (err, res) => {
        if (err) {
          resolve({ ok: false, error: { code: 'TIMEOUT', message: '서버 응답이 없습니다. 네트워크를 확인하세요.' } });
        } else {
          resolve(res || { ok: false, error: { code: 'EMPTY', message: '서버 응답 오류' } });
        }
      });
    });
  }
}
