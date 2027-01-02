# CHAOS FIELD v3 "판 뒤집기" 업데이트 - 최종 구현 명세 (FUN_SPEC)

이 문서는 두 엔지니어(SERVER 레인: `server/**`, `tests/**` / CLIENT 레인: `public/**`)가 서로 대화 없이 병렬로 구현하기 위한 **유일한 계약서**다.
통합 담당은 이 문서의 7장(수용 기준)으로 검증한다. 문서와 코드가 다르면 **이 문서가 맞다**. 문서에 없는 것은 구현하지 않는다.

> 절대 규칙 (모든 절에 적용)
> - 캐릭터는 **패시브만**. 공격 스킬/궁극기 금지. 새 깊이는 카드, 필드 규칙, 주변 시스템에서만.
> - UI/로그 어디에도 **이모지 금지**. 텍스트, CSS 도형, 이니셜, 색으로만 표현.
> - **오리지널 콘텐츠만**: 기존 게임의 카드 이름/그림/문구/외형을 베끼지 않는다.
> - **서버 권한**: 모든 판정과 난수는 서버의 주입된 `rng` 로만. 클라이언트 난수는 장식(디튠 등)에만 쓰고 게임 정보에 절대 안 쓴다.
> - **손패 비공개**: 다른 사람 손패의 카드 id는 어떤 상태/이벤트로도 새지 않는다 (4.3 `reveal` 규칙).
> - **모바일 우선**: 390x844 터치 전용, hover 의존 금지. 1280x800 데스크톱도 동작.
> - 새 npm 의존성, 외부 에셋/CDN, 영속 저장소 금지. 한국어 UI 문구는 짧고 장난스럽게.

---

## 1. 목표와 원칙

| 목표 | 수단 (기능 번호) | 측정 |
|---|---|---|
| 판을 짧게 | F1 아이템은 덤, F2 과열, F3 겹쳐 치기, F4 풀스윙, F9 혼돈 이벤트 | `npm run sim -- --rules v3`: 5인 중앙값 40~45턴, 4인 32~38, 3인 25~30 |
| 탈락자에게 할 일 | F11 유령 참견 + 유언장 + 우승 픽, F18 말풍선 | 탈락자가 매 바퀴 1번 이상 누를 버튼이 있다 |
| 공격-방어 교환을 극적으로 | F14 격돌 무대, F15 타격감/명장면, F5 받아치기 | 모든 공격이 무대 중앙에서 1초 안팎으로 연출된다 |
| 읽히는 혼돈 | F4, F8, F9, F10, 예고(한 라운드 전), 실효 공격력 항상 표시 | 카드 타일 숫자 = 실제 공격력 |
| 이모지 없는 소셜 | F18 한마디/재촉, F11 유령, F10 원한 | 고정 문구, 레이트 리밋 |
| 스샷각 결과 | F19 시상식, F20 한 판 더 | 결과 카드 1장에 순위/칭호/명장면 |
| 한 손, 390px | F13 한 화면 전투판 | 스크롤 0, 레이아웃 점프 0 |

원칙
1. **룰은 `rules` 객체로 켜고 끈다.** `RULES_CLASSIC`(현행 규칙 완전 재현)과 `RULES_V3`(이 문서) 두 세트. 기존 테스트는 CLASSIC으로 그대로 통과해야 하고, CLASSIC sim 출력은 현재 코드와 **바이트 동일**해야 한다(회귀 기준).
2. **공격력은 단 하나의 함수 `weaponAtk()`** 가 계산한다. 클라이언트는 서버가 준 숫자와 내역(`mods`)만 그린다.
3. **연출은 이벤트 기반, 입력은 상태 기반.** 클라이언트는 입력 UI를 최신 상태로 즉시 그리고, 보드(HP 등)는 비트 큐가 이벤트 순서대로 따라잡는다.
4. **봇은 모든 신규 메커닉을 쓴다.** 자동 조종(AFK/오프라인 사람)도 같은 봇 AI.
5. **오너 부재 규칙**: 불확실한 결정 3개는 "둘 다 만들고 런타임 선택"(아래 표). 그 외는 이 문서가 결정했다.

### 1.1 런타임 선택으로 남긴 결정 (둘 다 구현)

| # | 결정 | 변형 A (기본값) | 변형 B | 선택 방법 |
|---|---|---|---|---|
| D1 | 혼돈 이벤트 | 켜기: 짝수 라운드마다 필드 규칙 변경 | 끄기: 과열만 있음 | 로비 **방 옵션** `options.chaosEvents` (방장 토글). 기본 `true` |
| D2 | 유령 참견 | 켜기: 탈락자가 딱밤/떡고물 복불복 개입 + 우승 픽 + 유언장 | 구경만: 우승 픽 + 유언장만 (참견 버튼 없음) | 로비 **방 옵션** `options.ghostMeddle`. 기본 `true` |
| D3 | 연출 속도 | 보통: 비트 표 그대로 (1.0x) | 빠르게: 0.6x, 비행/플립 생략 | 개인 **설정** `cf_speed` = `'normal'`(기본) / `'fast'` |

이 외의 모든 수치는 아래에 확정값으로 적었다. 밸런스 수치는 5.9의 sim 튜닝 절차로만 바꾼다.

---

## 2. 최종 기능 목록

기능 번호(F)는 병합 결과다. 괄호는 원 제안 id.

### F0. 공통 기반 (모든 기능의 토대, 가장 먼저)

**규칙 세트** (`server/game/rules.js` 신규)

```js
export const RULES_CLASSIC = {
  id: 'classic', maxHp: 30, collapseTurn: 90, collapseEvery: 20,
  itemFree: false, heat: false, stack: false, swing: false, perfect: false,
  deckV3: false, events: false, ghost: false, will: false, grudge: false,
  spreadTargeting: false, presentation: true,
};
export const RULES_V3 = {
  id: 'v3', maxHp: 36, collapseTurn: 60, collapseEvery: 10,
  itemFree: true, heat: true, stack: true, swing: true, perfect: true,
  deckV3: true, events: true, ghost: true, will: true, grudge: true,
  spreadTargeting: true, presentation: true,
};
```
- `createGame(roster, rng, now, opts)` 의 `opts.rules` (기본 `RULES_V3`). `state.rules` 에 복사 저장.
- `presentation: true` 는 두 세트 모두 켬: 새 이벤트 필드/이벤트(`clash`, `roll`, `damage.hp/by/fromId` 등)는 **rng 호출을 추가하지 않으므로** CLASSIC에서도 나간다.
- 방 게임은 항상 `{...RULES_V3, events: room.options.chaosEvents, ghost: room.options.ghostMeddle}`. `ghost:false` 여도 유언장(`will`)과 우승 픽은 동작한다.
- `COLLAPSE_TURN` export 는 90 그대로 둔다(기존 테스트 import). 실제 판정은 `state.rules.collapseTurn`. 붕괴 피해 = `1 + floor((turnCount - collapseTurn - 1) / collapseEvery)`.
- `MAX_HP` export 는 30 그대로(CLASSIC 기본). 플레이어 HP는 `state.rules.maxHp`. 캐릭터 desc 의 "최대 HP 30" 문구는 "최대 HP"로 고친다(5.2).

**피해 출처 / 막타 판정** (last-stand, 시상식, 유령, 원한, 명장면이 공유. 한 번만 구현)
- `applyDamage(state, rng, now, target, amount, {by, fromId = null, card = null, cause})` - `rng` 인자 추가(모든 호출부 수정).
- `by` 값과 막타 귀속(`killerId`):

| by | 언제 | fromId | 막타 귀속 |
|---|---|---|---|
| `weapon` | 무기 피해 | 공격자. 단 자기 공격에 자기가 맞으면(`selfHit`) 마지막으로 떠넘긴 사람 | fromId |
| `reflect` | 거울 방패 반사 | 방어자 | fromId |
| `counter` | 물귀신 작전 | 방어자 | fromId |
| `perfect` | 칼방어 반격 | 방어자 | fromId |
| `bomb` | 폭탄 아이템 | 사용자 | fromId |
| `ticker` | 수상한 도시락 폭발 | 도시락을 마지막으로 넘긴/붙인 사람 (`status.byId`) | fromId, 단 holder 자신이면 null |
| `dot` | 독 틱 | 독을 건 사람 (`status.byId`) | fromId |
| `whiff` | 풀스윙 헛스윙 자해 | null | null |
| `selfHurt` | SETER 가끔 아픔 | null | null |
| `collapse` | 필드 붕괴 | null | null |
| `quake` / `lightning` / `haunt` | 지진 / 벼락 / 유령 딱밤 | null / null / 유령 | 치명 불가 |

- 기존 `cause` 문자열(카드 이름 또는 '독' 등)은 로그/호환용으로 유지.
- `killPlayer(state, rng, now, p, text, {by, killerId, card, forfeit})` 순서 (V3, 각 단계는 해당 rule 이 켜진 경우만):
  1. `p.place = livingPlayers(state).length` (죽기 직전 생존자 수. 5인전 첫 탈락 = 5등).
  2. `p.alive=false; p.hp=0; p.statuses=[]; p.deathTurn=turnCount; p.killerId=killerId`. 모든 플레이어의 `grudgeId === p.id` 를 null로. 모든 `haunt` 표식 중 `p`에 걸린 것 제거.
  3. 생존자가 1명 이하가 되면: 손패 전부 버린 더미, `death` 이벤트, `checkGameEnd` 후 **return** (전리품/유언장/유령 없음).
  4. `death` 이벤트.
  5. `grudge` 켜짐 && killer 생존 && killer != p: **전리품** - `rng.pick` 으로 피해자 손패에서 최대 `GRUDGE.lootCards`(2)장을 한 장씩 뽑아 killer 손패로 (killer 손패가 `HAND_MAX`면 중단). `loot` 이벤트. 그리고 killer가 아직 `wanted`가 아니면 `wanted=true`, `wanted` 이벤트.
  6. `will` 켜짐 && `!forfeit` && 남은 손패 > 0: **유언장** 생성(F11). 아니면 남은 손패를 버린 더미로.
  7. `rules.ghost || rules.will` 이고 `!forfeit` 이면 `ghost` 객체 생성 (`rules.ghost` 꺼진 방도 우승 픽/유언장용으로 생성. CLASSIC 은 둘 다 꺼져 유령 없음).
  8. 정확히 2명 생존 && `!state.finalTwoDone`: `finalTwoDone=true`; `finalTwo` 이벤트; `heat` 켜짐이면 `state.duelHeat = HEAT.duel`, heat 재계산 후 `heatUp{reason:'duel'}`.
  9. `checkGameEnd` (이 시점엔 생존 2명 이상이라 종료되지 않음. 기존 호출 유지).
- **동시 사망 없음 원칙**: 모든 피해는 순차 적용하고 `killPlayer` 마다 종료를 판정한다. 게임이 끝나면 `applyDamage` 가 no-op(기존 동작)이므로 **무승부는 구조적으로 불가능**하다(물귀신/반사/칼방어 모두 대상 피해 뒤에 공격자 피해). `winnerId: null` 분기는 방어 코드로만 남긴다.
- `forfeit()` 은 `killPlayer(..., {by:'forfeit', forfeit:true})`, `p.left = true`.

**`weaponAtk(state, def, {count = 1, swing = false, sauce = false, revenge = false})`** (engine.js export, 유일한 공격력 계산기)
```
base   = def.atk;  if 활성 이벤트 === 'frog': base = 13 - def.atk
atk    = base * count
mult   = (swing || sauce) ? 2 : 1          // 둘은 배타 (검증에서 막음)
atk    = atk * mult
friday = 활성 이벤트 === 'friday' ? 3 : 0
heat   = state.heat (라운드 과열 + 결승전 보너스 합)
rev    = revenge ? GRUDGE.revengeBonus : 0
raw    = atk + friday + heat + rev
final  = clamp(raw, 1, ATK_CAP=20)
return { atk: final, base, count, mult, multBy: swing ? 'swing' : sauce ? 'sauce' : null,
         friday, heat, revenge: rev, capped: raw > ATK_CAP }
```
CLASSIC 에선 이벤트/과열/원한이 없어 `def.atk` 와 같다. 반환 객체가 곧 `mods` (4.2, 4.3).

**이벤트 비공개 필터** (`eventsFor`) - 4.3.4 참고.

**페이싱 표** `server/game/pacing.js` - 4.3.5 참고.

**통계 카운터** `p.stats` (F19가 소비. 플레이에 영향 없음) - F19 참고.

---

### F1. 아이템은 덤 (depth-quick-item + pace-item-plus-attack)

**플레이어 경험**: 내 턴 = "아이템 1장(선택) + 마무리 1번". 수면제 걸고 때리기, 반창고 붙이고 반격, 폭탄 던지고 막타.

**정확한 규칙** (`rules.itemFree`)
- **마무리 행동**(턴 종료): 무기 공격 / 기도 / 이동둘리주(DuLi) / 패스(시간 초과 포함).
- **자유 행동**(턴 유지): 아이템 카드 **턴당 1장** (에너지 드링크 포함, 예외 없음 - "아이템은 1장" 한 문장으로 끝나게), SETER 해킹(기존대로 턴당 1회).
- 두 번째 아이템: `GameError('ITEM_USED', '아이템은 한 턴에 1장만!')`. 카드 소모 없음.
- 플래그 `p.itemUsedTurn`: 턴 시작 드로우 직전에 false 로 리셋(해킹 플래그 옆).
- 아이템 사용은 `phaseSeq` 를 올리지 않는다 → 타이머 재장전 없음(기존 해킹/드링크와 같음). 시간 초과면 자동 패스, 아이템 효과는 유지.
- 폭탄으로 게임이 끝나면 즉시 종료. 누가 죽었지만 게임이 계속되면 사용자는 턴을 유지하고 공격할 수 있다.
- 기존 검증(FULL_HP, EMPTY_HAND, 대상 유효성) 유지. 드로우 1/기도 2/손패 최대 9 불변.
- 에너지 드링크 desc 변경: '카드 2장을 뽑는다.'
- CLASSIC: 현행(드링크만 턴 유지).

**봇**: PREP(아이템 1장) → MAIN(마무리) 2단계 (5.3).

**밸런스 메모**: 단독 sim 5P 73→57~58턴. 회복이 템포를 안 먹으므로 **F2의 분산 타게팅과 반드시 함께**(단독이면 DuLi 31%).

---

### F2. 과열 + 봇 타겟 분산 (pace-heat + chaos-overheat + depth-heat)

**플레이어 경험**: 판이 달아오를수록 모든 무기가 세진다. 둘만 남으면 '결승전!' 한 방 싸움. 헤더 칩 '과열 +N', 무기 타일 숫자가 실제 공격력.

**정확한 규칙** (`rules.heat`)
- **라운드**: `state.round` 1부터. 턴 포인터가 `order` 끝에서 0번 자리로 넘어갈 때(0번이 죽었어도) `state.roundWrapped = true`. 다음 `beginTurnLoop` 맨 앞에서 `startRound()` 실행(2.F9 와 공유, 순서는 5.1.3).
- `HEAT = { startRound: 3, every: 2, max: 3, duel: 2 }` (cards.js).
- 라운드 과열 `roundHeat = round < startRound ? 0 : min(max, floor((round - startRound) / every) + 1)` → 라운드 3,5,7 시작에 +1,+2,+3.
- 결승전: 생존자가 정확히 2명이 되는 순간(게임 계속 시) 1회 `state.duelHeat = 2` (F0 killPlayer 8단계).
- `state.heat = roundHeat + duelHeat` (최대 5). 내려가지 않는다.
- 값이 오를 때마다 `heatUp{heat, reason:'round'|'duel'}` + 로그 '필드 과열! 모든 무기 공격 +N' / '결승전! 과열 +2 - 이제 한 방이다'.
- 적용: 모든 무기 공격(`weaponAtk`). **비적용**: 폭탄, 독, 도시락, 거울 반사 상한, 물귀신/칼방어 피해, 회복, 방어구, 명중률.
- **DuLi 이동둘리주 회복 = `B.duliHeal`(5) + `state.heat`** (패시브 수치 변경일 뿐, 새 스킬 아님). desc: 'HP를 5 회복한다 (과열만큼 추가). 턴 소비'.
- 필드 붕괴: V3 `collapseTurn 60`, 10턴마다 +1. 종료 보장용 백스톱.
- `heatNextRound`: 다음 단계가 오는 라운드 번호, 최대치면 null.

**봇 타겟 분산** (`rules.spreadTargeting`, 무기 공격 대상 선택에만. 해킹/디버프는 같은 함수 사용):
```
score(e) = (me.grudgeId === e.id ? 6 : 0) + (e.wanted ? 4 : 0)
         + (e.hp - 15) * 0.3 + (e.hp <= 12 ? (12 - e.hp) * 1.5 + 6 : 0)
         - e.hand.length * 0.5 + (atk > 0 && e.hp <= atk ? 20 : 0)
         + (!e.connected ? 1 : 0) + rng.int(0, 6)
```
CLASSIC 은 기존 `40 - hp` 식 그대로(바이트 동일 sim).

**밸런스 메모**: F1+F2 묶음 pace 프로토타입 42/34/25턴(HP30). 다른 단축기와 합치면 더 짧아지므로 HP 36에서 출발(5.9 튜닝).

---

### F3. 겹쳐 치기 (depth-stack)

**플레이어 경험**: 쇠파이프 두 장 = 한 번에 8. 막대기를 모아 세 장 한 방.

**정확한 규칙** (`rules.stack`)
- 같은 카드 id 무기를 1~3장 한 번에 낸다. `STACK_MAX = 3`. 공격력 = `weaponAtk(count)` (기본값 x 장수, 이후 배수/가산, 상한 20).
- 명중 판정, 반타블랙, 방어 단계, Jipper 판정은 묶음 전체에 **한 번씩**. 카드 특성(관통/독/흡혈)도 한 번 (흡혈은 실제 피해만큼).
- 액션 `{type:'attack', cardIds:[uid,...], targetId}`. 기존 `cardId` 단일도 계속 허용. 검증: 중복 uid → `DUP_CARD`, 4장 이상 → `STACK_MAX`, 손패에 없음 → `NO_CARD`, 무기 아님 → `NOT_WEAPON`, id 섞임 → `MIXED_STACK` '같은 이름 무기만 겹쳐 낼 수 있어요'.
- 전부 버린 더미로. 로그 '[쇠파이프 x2]'.
- 3장 묶음에는 풀스윙/핫소스 불가(F4/F6 검증). 상한 20이 최종 안전장치.

**봇**: 같은 id 그룹마다 n=1..min(3, 그룹 수) 후보를 만들어 막타는 "죽이는 가장 작은 n", 그 외엔 최대 공격력 후보. n=1이면 `cardId` 로 보낸다(기존 봇 테스트 유지).

**밸런스 메모**: 5P 한 판 페어 약 6.8회. 3인전 DuLi 쏠림 재확인 대상.

---

### F4. 풀스윙 + 운명의 눈금 (chaos-full-swing + feel-fate-roll)

**플레이어 경험**: 공격 직전 [풀스윙] 토글: 공격 2배, 명중 반토막, 빗나가면 내가 -2 ('허리 삐끗'). 다이얼이 돌아가고 모두가 숨죽인다. 실명/해킹 명중 판정과 GAMJA 반타블랙도 같은 다이얼.

**정확한 규칙** (`rules.swing`)
- 액션에 `swing: true`. `SWING = { atkMult: 2, hitMult: 0.5, whiff: 2 }`.
- 금지: 3장 묶음 → `SWING_STACK` '세 장 묶음은 풀스윙 불가'; 핫소스 장전 중 → `SWING_SAUCE` '핫소스랑 풀스윙은 같이 못 써요'; rule 꺼짐 → `SWING_OFF`.
- 공격력: `weaponAtk({swing:true})` (기본값 x 장수 x2, 이후 불금/과열/복수 가산, 상한 20).
- 명중률: `floor(hitChance(p) * 0.5)` → 평소 50, 해킹 30, 실명 25. rng.chance 한 번(평소 명중 판정 대체).
- 빗나감(헛스윙): `miss` → `clash{result:'miss'}` → `applyDamage(p, 2, {by:'whiff'})` (치명 가능; 마지막 둘이면 상대 승리) → 턴 종료. 로그 '헛스윙! OO이(가) 허리를 삐끗했다. (HP -2)'.
- 명중: 일반 공격과 동일하게 반타블랙 → 방어 단계로.
- **판정 공개 이벤트** `roll` (presentation, rng 추가 없음): 명중률이 100 미만인 모든 공격 판정(풀스윙 포함)과 반타블랙 판정(성공/실패 모두) 직후에 push. 연출은 F14 다이얼 하나로 통일.

**봇** (모두 충족 시 swing): rule 켜짐 && 3장 아님 && 핫소스 없음 && 정전 아님 && 도시락 미보유 && 내 HP > 2 && 관통 무기 아님(관통은 막타일 때만) &&
(a) 일반은 막타 아님 && 스윙은 막타 && 대상 손패 <= 3, 또는
(b) 내 HP가 HP 1등보다 8 이상 낮고 atk >= 4 && round >= 2, 또는
(c) 대상 손패 >= 6 && atk >= 5 && round >= 2.

**밸런스 메모**: 단독 sim 3P 49→39. 판당 스윙 약 20회 → 다이얼은 반드시 짧게(450ms, F14).

---

### F5. 받아치기 카드 3종 (depth-react)

**플레이어 경험**: 맞는 순간이 가장 웃긴 순간. 해머를 친구에게 떠넘기고, 공격자를 물귀신으로 끌고 가고, 무기를 압수한다.

**정확한 규칙** (`rules.deckV3`, 카드 타입 `armor` + `react` 표시)
1. **책임 전가** (`blame`, x2, def 0, `redirect: true`) '공격을 다른 사람에게 떠넘긴다. (혼자만 낼 수 있음)'
   - 방어 시 이 카드 **한 장만** (`REDIRECT_ALONE`). 액션 `{type:'defend', cardIds:[uid], targetId}`.
   - 공격 하나당 최대 2번 (`REDIRECT_MAX = 2`, 3번째 → `REDIRECT_MAX`).
   - 지금 내가 공격자 본인이면 불가 (`REDIRECT_SELF`).
   - 후보 = 살아 있는 사람 중 나와 공격자 제외. 후보가 있으면 `targetId` 필수(`NO_TARGET`), 후보 밖이면 `BAD_TARGET`. 후보가 없으면(둘만 남음) **공격자에게 되돌아가며** `targetId` 무시.
   - 공격 값/특성 그대로. `pend.via.push(나)`, `pend.redirects++`, `pend.targetId = 새 대상`, `phaseSeq++` (새 15초 방어 창).
   - 새 대상: GAMJA 반타블랙(미사용, 공격자 본인 아님)이면 판정 → 순간접착제 확인 → 방어 단계 여부(F0 `proceedAttack`).
   - 공격자가 자기 공격을 맞으면(`selfHit`): 흡혈, KZM 입털기, 물귀신, 고무장갑, 거울 반사, Jipper, 원한, 현상금, 도시락 전달 **없음**. 독은 걸린다. 막타 귀속은 마지막으로 떠넘긴 사람.
2. **물귀신 작전** (`drag`, x2, def 0, `counter: true`) '내가 받는 피해만큼 공격자도 받는다.'
   - 다른 방어구와 함께 가능. `dmg = atk - defSum > 0` 이면 대상이 먼저 dmg, 이어서 공격자가 같은 dmg (`by:'counter'`, 막을 수 없음, 치명 가능). 순차 적용이라 무승부 없음: 둘만 남았을 때 대상이 죽으면 그 즉시 공격자 승리로 끝나고 반격은 무효.
   - dmg 0이면 그냥 소모.
3. **고무장갑** (`gloves`, x2, def 3, `snatch: true`) '방어 3. 맞은 무기 1장을 뺏어 온다.'
   - 방어 3으로 계산. 추가로 공격 무기 카드 1장을 버린 더미에서 꺼내(뒤에서부터 같은 id 하나) 새 uid로 내 손패에. 피해 여부 무관. 내 손패 9장이거나 selfHit이면 없음. 묶음 공격도 1장만.
- 관통/정전/접착제 상태로는 방어 단계가 없으므로 셋 다 쓸 기회가 없다.

**봇**: 5.3 방어 로직.

**밸런스 메모**: 단독 sim 방어 프롬프트 0.22→0.36/턴. 순차 피해로 무승부 0.

---

### F6. 세팅 카드 2종 (depth-setup)

**플레이어 경험**: 손에 쥐고 타이밍을 노리는 카드. 접착제 붙이고 해머가 이번 판 명장면.

**정확한 규칙** (`rules.deckV3`, 둘 다 아이템 = F1의 "턴당 1장")
1. **핫소스** (`sauce`, x2, item, effect `sauce`) '이번 턴 내 다음 무기 공격력 2배.'
   - `p.sauce = true`. 이번 턴 다음 무기 공격에서 `weaponAtk({sauce:true})` 로 소모. 빗나가도 소모. 턴 종료/턴 시작에 false.
   - 장전 중 풀스윙 금지(`SWING_SAUCE`), 3장 묶음 금지(`SAUCE_STACK` '핫소스는 세 장 묶음에 못 뿌려요').
2. **순간접착제** (`glue`, x2, item, effect `seal`, needsTarget) '대상은 다음 무기 공격을 방어할 수 없다. (그 사람 다음 턴 시작까지)'
   - 대상에 `status sealed` (재적용은 갱신). 누구의 공격이든(떠넘겨진 것 포함) 명중 + 반타블랙을 통과해 그 사람에게 도달한 첫 무기 공격에서 **소모**되고, 방어 단계 없이 바로 판정(`direct:'sealed'`). 받아치기 카드도 못 씀.
   - 그 사람의 다음 턴 시작(5.1.3 순서 8)이나 해독제로 제거.

**봇**: PREP 단계 (5.3).

**밸런스 메모**: 상한 20 + 배타 규칙으로 30+ 피해 불가.

---

### F7. 칼방어 (depth-perfect)

**정확한 규칙** (`rules.perfect`): 고른 방어구 def 합이 최종 공격력과 **정확히 같고**(atk>0, def>0 카드 1장 이상, 구르기/책임 전가 없음) 결과가 완전 방어면, 공격자가 `PERFECT_DMG = 2` 피해(`by:'perfect'`, 막을 수 없음, 치명 가능). 고무장갑 def 3 포함. 거울 방패 반사는 별도로 추가 적용. `perfect` 이벤트.
**봇**: 일반 방어구(def>0, 구르기/책임 전가 제외) 부분집합 중 합이 정확히 atk인 것을 최소 장수로 탐색(최대 2^9).
**밸런스 메모**: 묶음 sim 판당 약 2회. CLASSIC은 꺼져 있어 기존 봇 테스트 기대값(`['a2']`) 유지.

---

### F8. 수상한 도시락 (chaos-ticking-bomb, 이름 변경)

**플레이어 경험**: 공개 카운트다운 도시락을 붙인다. 든 사람은 무기로 피해를 줘야 넘길 수 있다. 결국 내게 돌아오면 '자업자득!'.

**정확한 규칙** (`rules.deckV3`)
- 카드 `lunchbox`, x2, item, effect `ticker`, needsTarget, amount 8.
- 사용: 대상이 이미 도시락을 들고 있으면 `HAS_TICKER` '이미 도시락이 있어요' (카드 유지). 대상에 `status ticker {turnsLeft: 생존자 수, byId: 사용자, originId: 사용자}`.
- 째깍: **모든** 턴 시작(잠든 턴 포함, 5.1.3 순서 3)에 모든 도시락 -1. 0이면 들고 있는 사람에게 8 피해(막기 불가, 과열 무관, `by:'ticker'`, fromId = `status.byId`). `tickerBoom{targetId, fromId, self: holder === originId}` 후 상태 제거.
- 넘기기: 든 사람이 무기 공격으로 **1 이상 피해**를 준 대상이 살아 있고 도시락이 없으면 같은 turnsLeft로 이동(`byId` = 넘긴 사람). 빗나감/회피/완전 방어/selfHit은 안 넘어감. 떠넘겨진 공격도 실제로 맞은 사람에게 넘어간다. 반사/폭탄/독/물귀신으로는 안 넘어감.
- 든 사람이 죽으면 사라진다. 해독제로 안 풀린다(해독제가 푸는 목록: blind, hacked, dot, exhaust, sealed).
- 1인 1개. 정전이면 명중 시 사실상 확정 전달.
- 해독제 desc: '실명·해킹·독·수면·접착을 풀고 HP 2 회복.'

**봇**: 쓸 때 - 도시락 없는 적 중 HP 최고에게. 들고 있을 때 - 무기가 있으면 회복보다 공격 우선, 관통 무기 우선, 도시락 없는 적 중 손패 최소를 노림, 스윙 금지. 들고 있는 공격자를 막을 때 - 완전 방어 가능하면 최소 비용 완전 방어, 아니면 치명일 때만 방어구.

---

### F9. 혼돈 이벤트 (chaos-field-events, 6종)

**플레이어 경험**: 짝수 라운드마다 필드 규칙 하나가 바뀌고, 다음 이벤트는 한 라운드 전에 예고된다. "다음 라운드 정전이니까 지금 방어구 버리지 마!"

**정확한 규칙** (`rules.events`, 방 옵션 D1)
- 이벤트 라운드: 4, 6, 8, ... (짝수, 4 이상). 각 이벤트는 그 라운드 전체 동안 유효.
- 예고: 홀수 라운드 3, 5, 7, ... 시작에 다음 라운드 이벤트를 뽑아 `chaos.nextId` 공개 + `chaosForecast{id, round}`.
- 뽑기: `state.chaos.bag` 이 비면 `rng.shuffle(EVENT_IDS)`. 새 가방의 첫 id가 직전 이벤트와 같으면 맨 뒤로. `bag.shift()`.
- 6종 (`server/game/chaos.js`, `EVENT_IDS` 순서 고정):

| id | 이름 | 짧은 설명 (UI 문구) | 규칙 |
|---|---|---|---|
| `blackout` | 정전 | 방어구를 쓸 수 없다 | 무기 공격은 방어 단계 없이 판정(`direct:'blackout'`). 구르기/받아치기 포함 armor 타입 전부 사용 불가. 명중/반타블랙/Jipper 그대로 |
| `friday` | 불금 | 모든 무기 공격 +3 | `weaponAtk` 가산 |
| `frog` | 청개구리의 날 | 무기 공격력이 뒤집힌다 (13 - 공격력) | `weaponAtk` base 반전. 묶음/배수는 반전값에 적용 |
| `lightning` | 벼락 주의보 | 라운드가 끝날 때 HP 1등이 7 피해 | 라운드 종료(다음 `startRound` 첫 단계)에 생존자 중 최고 HP 전원(동점 전원)에게 `min(7, hp-1)` (`by:'lightning'`, 치명 불가) |
| `closed` | 병원 휴진 | 회복 불가 | 반창고/구급상자/이동둘리주 거부 `NO_HEAL` '병원 휴진 중엔 회복 못 해요' (소모 없음). 흡혈/입털기/해독제 회복량 0 (해독제 정화는 됨). 유령 떡고물은 회복 아님(영향 없음) |
| `quake` | 지진 | 모두 3 피해 | 라운드 시작 즉시 생존자 전원 `min(3, hp-1)` (`by:'quake'`, 치명 불가) |

- 이벤트 시작 순간 `chaosStart{id}`, 끝날 때 `chaosEnd{id}`.
- 제외: 손패 돌리기(박탈감, 게임이 길어짐), 두 탕 뛰기(턴 구조 예외 추가) - 8장.

**봇**: 5.3 (정전: 공격 우선 / 휴진: 회복 스킵 / 벼락: 유일한 HP 1등이면 회복 스킵 / 나머지 무처리, 공격력은 `weaponAtk` 로 자동 반영).

---

### F10. 원한 · 복수 · 전리품 · 현상범 (party-grudge-bounty + depth-loot)

**플레이어 경험**: 마지막으로 나를 때린 사람 = 내 원한. 되갚으면 +2 '복수!'. 막타를 치면 피해자 카드 2장을 챙기지만 '현상범'이 되어 모두가 노린다.

**정확한 규칙** (`rules.grudge`)
1. **원한** `p.grudgeId`: 나에게 1 이상 무기 피해를 준 마지막 생존자(selfHit 제외). 그 사람이 죽으면 null. (봇 타게팅의 `lastHitById` 와 같은 필드 하나.)
2. **복수**: 내 원한 대상에게 하는 무기 공격은 `weaponAtk({revenge:true})` = +`GRUDGE.revengeBonus`(2). 선언 시 계산되므로 `pending.atk` 와 방어자 화면에 이미 포함. 1 이상 피해를 주면 내 원한 소멸(그리고 상대의 원한이 나로 설정). 빗나감/회피/완전 방어면 원한 유지.
3. **전리품 (막타 보상)**: F0 killPlayer 5단계. 피해자 손패에서 무작위 최대 2장. 이벤트는 장수만, 카드는 `reveal`(killer에게만).
4. **현상범**: 막타 귀속을 받은 사람은 게임 끝까지 `wanted=true`. 현상범에게 1 이상 무기 피해를 준 공격자(selfHit 아님)는 피해 직후 카드 1장 드로우 + `bountyDraw`.
- depth-loot 의 "한 번 더 행동"은 제외(8장): 아이템+공격, 겹치기, 스윙 위에 추가 턴은 눈덩이가 너무 크다. "막타 보상" 자체는 전리품으로 흡수.
- `GRUDGE = { revengeBonus: 2, lootCards: 2, bountyDraw: 1 }`.

**봇**: 타게팅 점수에 원한 +6, 현상범 +4 (F2 식).

---

### F11. 유령 참견 · 우승 픽 · 유언장 (party-ghost-meddle + chaos-last-will)

**플레이어 경험**: 탈락하면 유령이 된다. (1) 남은 손패를 누구에게 물려줄지 12초 안에 고른다(범인 제외). (2) 우승자를 한 번 찍는다. (3) 한 바퀴에 한 번 산 사람을 '찜'하면 그 사람 턴 시작에 딱밤(HP -1) 또는 떡고물(카드 +1) 복불복.

**정확한 규칙**
- 유령 생성: forfeit 외 모든 사망. `p.ghost = { charge: 1, chargedTurn: turnCount, pick: null, pickAlive: 0, sent: 0 }`.
- **충전**: 최대 1, 저축 불가. `advanceIdx` 가 그 유령의 자리를 밟고 지나갈 때(`!left && charge === 0`) charge=1, chargedTurn=turnCount, `ghostCharge{playerId}`.
- **참견** `{type:'haunt', targetId}` (`rules.ghost` 필요, 아니면 `GHOST_OFF`): 게임 진행 중이면 방어 대기 중에도 가능. 조건: 보낸 사람이 죽은 유령(`NOT_GHOST`), left 아님, charge 1(`NO_CHARGE`), 대상 생존(`BAD_TARGET`), 대상에 표식 없음(`ALREADY_HAUNTED`, 충전 유지). 효과: `target.haunt = {byId}`, charge 0, sent++. **`phaseSeq`/pending/타이머를 건드리지 않는다.**
- 해결: 표식 대상의 다음 턴 시작(5.1.3 순서 7). `rng.chance(GHOST.hexChance=55)` → **딱밤** `min(1, hp-1)` 피해(`by:'haunt'`, HP 1이면 빗나감: amount 0) / 아니면 **떡고물** 카드 1장 드로우(HAND_MAX 준수). 표식 제거. 대상이 먼저 죽으면 표식 소멸(충전 반환 없음). `hauntResult{fromId, targetId, result:'hex'|'boon', amount}`.
- **우승 픽** `{type:'pick', targetId}`: 유령 1회(`PICKED`), 대상 생존, 변경 불가, 공개. `pickAlive` = 픽 당시 생존자 수. `rules.ghost` 꺼져도 가능.
- **유언장** (`rules.will`):
  - 생성(F0 5→6단계): `{fromId, killerId, cards: rng.shuffle(남은 손패 id), eligibleIds: 생존자 중 killer 제외(order 순), deadline: now()+WILL_MS(12000)}`. `willOpen{fromId, count, eligibleIds, deadline}`.
  - eligible 0명 → 손패 버린 더미, 유언장 없음. 1명 → 즉시 자동 해결.
  - `{type:'will', targetId}`: 내 미해결 유언장 필요(`NO_WILL`), targetId ∈ eligible 이고 생존(`BAD_HEIR`). 1회.
  - 해결: 상속자 손패에 순서대로 추가(HAND_MAX까지, 새 uid), 넘치면 버린 더미. 상속자가 그새 죽었으면 기본값 재계산. `willDone{fromId, heirId, count, auto, reveal}`.
  - 기본값(`resolveWillDefault`): eligible 중 생존 + HP 최저, 동점은 order 앞. 없으면 버린 더미.
  - 시간 초과/봇/오프라인/자동 조종: rooms 가 기본값으로 해결(5.4). 게임이 끝나면 미해결 유언장의 카드는 버린 더미.
- `GHOST = { hexChance: 55, hexDamage: 1 }`, `WILL_MS = 12000`.
- 액션 라우팅: `applyAction` 에서 GAME_OVER 검사 다음, DEAD 검사 **앞**에서 `haunt|pick|will` 을 `ghostAction()` 으로. actionId 기록.

**봇 유령**: `chooseBotGhostAction(state, botId, rng)` - 5.3.
**밸런스 메모**: 딱밤은 치명 불가 + 복불복이라 킹메이킹 스트레스 테스트에서 최애 승률 20.7→23.0%로 제한적.

---

### F12. 기다림 줄이기 (pace-dead-time)

**정확한 규칙** (rooms.js, 엔진 무관)
- 타이머: 턴 **45초**(1라운드 `turnCount <= order.length` 는 +15초), 방어 **15초**(떠넘기기마다 새로 15초).
- AFK 사다리(사람만, `pl.afk`): 턴/방어 시간 초과마다 +1, 받아들여진 행동(중복 아님) 또는 `game:wake`/재접속 시 0.
  - afk >= 1: 그 사람 타이머 턴 15초 / 방어 8초.
  - afk >= 2: **자동 조종** - 1.5초 뒤 봇 AI가 턴과 방어를 대신. 패널에 '자동' 배지. `game:wake` 로 복귀(지금 그 사람 차례면 봇 예약 취소 + 15초 새 타이머).
- 오프라인 사람: 즉시 자동 조종. 자기 턴은 3초 유예 후, 방어는 0.65초 후.
- 봇 템포 표: 같은 봇의 같은 턴 두 번째 이후 행동 0.65초, 첫 행동 1.0초, 방어 0.65초.
- **빨리 감기**: 살아 있고 접속 중이며 자동 조종이 아닌 사람이 0명이면 모든 자동 행동 0.22초, `fastForward: true`.
- 실제 지연 = `max(템포 표 값, paceFactor * (room.paceMs + 250))` (빨리 감기는 220 고정). `room.paceMs` = 직전 브로드캐스트 이벤트의 `paceMs()` (F14).
- 마감 연장: `deadline = now + limit + min(paceFactor * paceMs, 2500)` → 연출이 생각 시간을 먹지 않는다.
- 상태에 `serverNow`, `turnTotalMs`, `phaseStartedAt` 포함 → 시계 오차 없는 타이머.

---

### F13. 한 화면 전투판 (feel-rack-layout + pace-hand-dock + pace-now-bar)

**플레이어 경험**: 스크롤 없이 한 화면. 위: 상대 한 줄, 가운데: 무대(연출/프롬프트/할 일), 아래: 내 바 + 정렬된 5x2 카드 랙. 카드를 누르면 무대에 크게 떠서 읽고, 한 번 더 눌러 쓴다. 내 차례가 아닐 때도 카드를 눌러 읽을 수 있다.

규칙(클라이언트 전용): 6.2 레이아웃 명세. 핵심 결정
- 랙 10칸 = 손패 최대 9 + 기도 타일. 능력(해킹/노래)은 내 바의 알약 버튼. 패시브는 내 바의 점(탭하면 설명).
- 정렬: 무기(실효 공격력 내림차순, 같은 id끼리 붙음) → 방어구(def 내림차순, 받아치기 다음, 구르기 맨 끝) → 아이템(고정 순서).
- 2탭 원칙: 비대상 아이템/기도/노래도 "들어올림 → [쓰기]" 2탭(오발 방지). 같은 타일 재탭 = 확인.
- 무대 프롬프트가 now-bar 역할: '내 차례! 아이템 1장 쓰고, 무기로 한 방' 등(6.2.5 표).
- 방어 시 [추천](최소 완전 방어 조합, 칼방어 가능하면 그것), [막기], [그냥 맞기].
- 탈락 시 랙 자리를 유령 패널이 대체(F11).
- 레이아웃 점프 금지: 프롬프트/배너는 무대 안에서만. 상대 줄과 랙 위치는 절대 안 움직임.

---

### F14. 중앙 격돌 무대 + 운명의 눈금 + 중계 (feel-clash-stage + feel-fate-roll + pace-recap-strip)

**플레이어 경험**: 모든 공격이 화면 중앙에서 펼쳐진다. 무기 카드가 날아오고, 방어구가 뒤집히고, 숫자끼리 부딪치고, 남은 피해가 꽂힌다. 확률 판정은 다이얼 하나. 무대 아래 한 줄 중계, 내 턴이 오면 '그동안' 요약.

**서버**: 구조화 이벤트 `clash`(모든 무기 공격의 결과 1개), `roll`, 확장된 `attack`/`damage`/`heal`/`dodge` (4.3), `pacing.js`.
**클라이언트**: 비트 큐(`stage.js`), 무대 연출, 다이얼, 중계 티커, 그동안 요약 (6.3).
- pace-recap-strip 의 별도 `recap` 이벤트는 만들지 않는다: `clash` + 기존 이벤트가 같은 정보를 준다. 공격선도 무대가 유일한 주인.

---

### F15. 타격감 4단계 + 명장면 콜아웃 + 탈락/결승/승리 연출 (feel-impact-tiers + chaos-highlight-callouts + feel-last-stand)

- 타격 단계(실제 HP 손실 기준): T1 1~2, T2 3~6, T3 7~11, T4 12+. 숫자 크기/흔들림/히트스톱/섬광/소리/진동이 단계별(6.4).
- 콜아웃(스탬프 1개, 우선순위 큐): 6.4.3 트리거 표. 임계값은 과열 상대값.
- 탈락 비트(700ms, 원인별 캡션), '마지막 둘!' 비트(900ms), 승리 비트(1600ms) 후 결과 카드.
- 제외: 결승 드론 루프(같은 방에서 거슬림). 심장박동은 **치명 위기의 방어자 폰에서만**.

---

### F16. 아이템 시그니처 (feel-item-signatures, 축소판)

구현 대상: 폭탄, 섬광탄(대상 폰 화이트아웃), 소매치기(본인/피해자에게만 카드 공개), 회복(반창고/구급상자), 그리고 신규 카드(책임 전가/물귀신/고무장갑/핫소스/순간접착제/수상한 도시락). 나머지(드링크, 해독제, 수면제 Zzz, 독 물방울)는 공통 `useItem` 비트 + 상태 클래스만. 6.5.

---

### F17. 사운드 킷 + 알림 + 도화선 타이머 (feel-synth-kit + 알림 통합)

- 사운드: 마스터 게인 + 컴프레서 + 노이즈 버퍼, 큐 26개(6.6). `Sound.play(name)` API 유지.
- **알림은 여기 하나만**: '내 차례!' 리본 + 진동 + 탭 제목 플래그, '막아!' 리본, 도화선 타이머 바, 생각 중 점 3개. 진동 설정 `cf_vibe` 하나.

---

### F18. 한마디 말풍선 + 재촉 (party-quick-talk)

- 고정 문구 0~12(12는 재촉 전용). 봇 전용 문구 13~15와 봇 입담은 제외(봇 성격 컷).
- 소켓 `room:say` / `room:poke` / `room:said` (4.5). 토큰 버킷 3개, 4초에 1개 충전. 재촉: 행동자 차례 10초 경과, 방 전체 6초 쿨다운, 대상은 접속 중인 사람.
- 반응 칩: 이벤트 직후 4초간 원탭 칩 최대 2개(6.7).
- 설정 '말풍선 보기'(`cf_bubble`).

---

### F19. 시상식 결과 카드 (party-awards-recap + last-stand 순위 + 콜아웃 요약)

- 서버 `state.recap` (게임 종료 시에만 publicState에 포함): 순위(place), 1인 1칭호, 상세 수치, 명장면 최대 3줄, 한 줄 요약.
- 칭호 표/순서는 5.1.9. 결과 카드 한 장에 순위 → 칭호 → 명장면 → 한 판 더.

---

### F20. 한 판 더 + 오늘의 전적 (party-rematch-series)

- 결과 화면 [한 판 더]: 접속 중인 사람 전원이 누르면(봇은 자동 찬성) 3초 카운트다운 후 같은 캐릭터로 시작. 방장/준비 검사 생략(만장일치가 대체).
- '오늘의 전적': 판 수, 사람별 승수, 2연승 이상 표시. 방 객체에만(인메모리).
- 광탈 보상: 4인 이상일 때만, 직전 판 첫 탈락자가 선공(`createGame opts.firstPlayerId`). 일반 시작에도 적용.
- 버그 수정 포함: 새 게임 시작 시 결과 오버레이가 남는 문제, 취소 안 되는 `showGameOver` 타이머(비트 큐의 gameOver 비트가 대체).

---

### F21. 첫 판 꿀팁 (pace-first-match)

클라이언트 전용. 상황별 한 줄 팁(처음 1회), 첫 판 브리핑 카드, 설정 '도움말 풍선' + '도움말 다시 보기'. 신규 규칙(겹치기, 풀스윙, 받아치기, 혼돈 이벤트, 과열, 유령, 도시락, 원한/현상범) 팁 포함. 6.8.

---

## 3. 카드 변경표 (cards.js 를 이대로 작성)

### 3.1 상수

```js
export const START_HAND = 6;
export const HAND_MAX = 9;
export const DRAW_PER_TURN = 1;
export const PRAY_DRAW = 2;
export const POISON = { damage: 2, turns: 3 };
export const STACK_MAX = 3;
export const ATK_CAP = 20;
export const SWING = { atkMult: 2, hitMult: 0.5, whiff: 2 };
export const HEAT = { startRound: 3, every: 2, max: 3, duel: 2 };
export const GRUDGE = { revengeBonus: 2, lootCards: 2, bountyDraw: 1 };
export const GHOST = { hexChance: 55, hexDamage: 1 };
export const PERFECT_DMG = 2;
export const REDIRECT_MAX = 2;
export const TICKER_DMG = 8;
export const WILL_MS = 12_000;
```
`buildDeck(rules = RULES_V3)`: `v3: true` 카드는 `rules.deckV3` 일 때만 포함. CLASSIC 71장, V3 83장 (무기 37 / armor 타입 20 / 아이템 26).

### 3.2 카드 정의 (새 필드: `face` 타일 큰 글자, `tag` 타일 작은 태그, `sort` 아이템 정렬 순서, `react`, `v3`)

| id | type | name | 수치 | count | 특수 플래그 | face | tag | sort | desc |
|---|---|---|---|---|---|---|---|---|---|
| stick | weapon | 나무 막대기 | atk 3 | 8 | | (실효 atk) | | | 공격 3. |
| pipe | weapon | 쇠파이프 | atk 4 | 8 | | (실효 atk) | | | 공격 4. |
| keyboard | weapon | 기계식 키보드 | atk 5 | 5 | | (실효 atk) | | | 공격 5. 청축이라 시끄럽다. |
| guitar | weapon | 일렉 기타 | atk 6 | 5 | | (실효 atk) | | | 공격 6. |
| sword | weapon | 대검 | atk 8 | 3 | | (실효 atk) | | | 공격 8. |
| hammer | weapon | 해머 | atk 10 | 2 | | (실효 atk) | | | 공격 10. |
| laser | weapon | 레이저 포인터 | atk 4 | 2 | pierce | (실효 atk) | 관통 | | 공격 4. 관통: 방어구로 막을 수 없다. |
| dagger | weapon | 독 바른 단검 | atk 3 | 2 | poison | (실효 atk) | 독 | | 공격 3. 피해를 주면 독 (매 턴 2 피해, 3턴). |
| scythe | weapon | 흡혈 낫 | atk 5 | 2 | drain | (실효 atk) | 흡혈 | | 공격 5. 준 피해만큼 HP 회복. |
| lid | armor | 냄비 뚜껑 | def 2 | 3 | | 2 | | | 방어 2. |
| cardboard | armor | 골판지 갑옷 | def 3 | 3 | | 3 | | | 방어 3. |
| vest | armor | 방탄 조끼 | def 4 | 3 | | 4 | | | 방어 4. |
| shield | armor | 기사의 방패 | def 6 | 2 | | 6 | | | 방어 6. |
| mirror | armor | 거울 방패 | def 2 | 2 | reflect | 2 | 반사 | | 방어 2. 막아낸 피해만큼 공격자에게 되돌려준다. |
| roll | armor | 구르기 | def 0 | 1 | evade | 회피 | | | 공격을 완전히 피한다. (관통 공격은 못 피함) |
| blame | armor | 책임 전가 | def 0 | 2 | redirect, react, v3 | 넘김 | 받아치기 | | 공격을 다른 사람에게 떠넘긴다. (혼자만 낼 수 있음, 한 공격에 2번까지) |
| drag | armor | 물귀신 작전 | def 0 | 2 | counter, react, v3 | 같이 | 받아치기 | | 내가 받는 피해만큼 공격자도 피해를 받는다. 다른 방어구와 같이 낼 수 있다. |
| gloves | armor | 고무장갑 | def 3 | 2 | snatch, react, v3 | 3 | 압수 | | 방어 3. 맞은 무기 1장을 뺏어 온다. |
| bandage | item | 반창고 | heal 4 | 3 | effect heal | +4 | | 1 | HP 4 회복. |
| firstaid | item | 구급상자 | heal 9 | 2 | effect heal | +9 | | 2 | HP 9 회복. |
| energy | item | 에너지 드링크 | draw 2 | 3 | effect draw | +2장 | | 3 | 카드 2장을 뽑는다. |
| antidote | item | 해독제 | heal 2 | 2 | effect cleanse | 해독 | | 4 | 실명·해킹·독·수면·접착을 풀고 HP 2 회복. |
| sauce | item | 핫소스 | x2 | 2 | effect sauce, v3 | x2 | | 5 | 이번 턴 내 다음 무기 공격력 2배. (풀스윙·세 장 묶음과 같이 못 씀) |
| glue | item | 순간접착제 | - | 2 | effect seal, needsTarget, v3 | 접착 | | 6 | 대상은 다음 무기 공격을 방어할 수 없다. (그 사람 다음 턴 시작까지) |
| flash | item | 섬광탄 | - | 2 | effect blind, needsTarget | 실명 | | 7 | 지정한 적을 실명시킨다. (다음 턴까지 명중률 50%) |
| pill | item | 수면제 | - | 2 | effect sleep, needsTarget | 재움 | | 8 | 지정한 적이 다음 자기 턴 1턴을 쉰다. |
| milk | item | 상한 우유 | - | 2 | effect poison, needsTarget | 독 | | 9 | 지정한 적에게 독 (매 턴 2 피해, 3턴). |
| pickpocket | item | 소매치기 | - | 2 | effect steal, needsTarget | 훔침 | | 10 | 지정한 적의 손패에서 카드 1장을 무작위로 훔친다. |
| bomb | item | 폭탄 | 3 | 2 | effect bomb | 전체3 | | 11 | 나를 뺀 모든 플레이어에게 3 피해. 방어구로 막을 수 없다. |
| lunchbox | item | 수상한 도시락 | 8 | 2 | effect ticker, needsTarget, v3 | 째깍 | 8 | 12 | 적에게 붙인다. 든 사람이 무기로 피해를 주면 맞은 사람에게 넘어간다. 한 바퀴 뒤 든 사람이 8 피해. 나한테 돌아오면 못 넘긴다. |

- `face` 가 "(실효 atk)" 인 무기는 클라이언트가 4.2.1 `me.atk[id].plain[0]` 로 그린다.
- 덱 합계 확인: 무기 8+8+5+5+3+2+2+2+2 = 37, armor 3+3+3+2+2+1+2+2+2 = 20, 아이템 3+2+3+2+2+2+2+2+2+2+2+2 = 26, 총 83.
- 이름 톤: 모두 생활 물건/생활 표현 (책임 전가, 물귀신 작전, 고무장갑, 핫소스, 순간접착제, 수상한 도시락). 기존 게임 카드명 차용 없음.

### 3.3 상태(status) 목록

| type | 필드 | 붙는 곳 | 해제 | UI 라벨 |
|---|---|---|---|---|
| blind | turnsLeft | 섬광탄, Jipper | 기존 | 실명 |
| hacked | turnsLeft | 해킹 | 기존 | 해킹 |
| dot | damage, remaining, **byId** | 독 단검, 상한 우유 | 기존, 해독제 | 독 |
| exhaust | - | 수면제 | 기존, 해독제 | 잠 |
| sealed | byId | 순간접착제 | 소모 / 본인 턴 시작 / 해독제 | 접착 |
| ticker | turnsLeft, byId, originId | 수상한 도시락 | 폭발 / 사망 (해독제 불가) | 도시락 N |

---

## 4. 서버-클라이언트 계약

### 4.1 client -> server 행동 (`game:action`)

전송: `socket.emit('game:action', payload, ack)`. ack 는 `{ok:true}` 또는 `{ok:false, error:{code, message}}`. 모든 payload 에 `actionId` (string, <=64, 중복 방지, 기존과 같음).

`server/index.js` 정화기는 아래 필드만 통과시킨다 (기존 + `swing`):
```js
{ actionId, type, targetId: string|undefined, cardId: string(<=16)|undefined,
  cardIds: string[] (<=12개, 각 <=16)|undefined, swing: payload.swing === true }
```

| type | payload | 누가/언제 | 검증 순서와 에러 코드 | 턴 |
|---|---|---|---|---|
| `attack` | `{cardId}` 또는 `{cardIds:[1~3]}`, `targetId`, `swing?` | 내 턴, pending 없음 | 공통(아래) → ids 비었음 `NO_CARD` → 중복 `DUP_CARD` → `cardIds.length > 1 && !rules.stack` `STACK_OFF` → >3 `STACK_MAX` → 손패 없음 `NO_CARD` → 무기 아님 `NOT_WEAPON` → id 섞임 `MIXED_STACK` → 대상 `NO_TARGET`/`SELF_TARGET`/`BAD_TARGET` → swing 시 `SWING_OFF`/`SWING_STACK`(3장)/`SWING_SAUCE` → 핫소스 장전 && 3장 `SAUCE_STACK` | 종료 (방어 대기가 생기면 응답 후 종료) |
| `use` | `{cardId, targetId?}` | 내 턴, pending 없음 | 공통 → `NO_CARD` → `NOT_ITEM` → `rules.itemFree && itemUsedTurn` `ITEM_USED` → needsTarget 이면 대상 검증 → heal: `NO_HEAL`(휴진) 다음 `FULL_HP` → steal: `EMPTY_HAND` → ticker: `HAS_TICKER` | V3: 유지 / CLASSIC: 드링크만 유지 |
| `ability` | `{targetId?}` | 내 턴 | 기존(`NO_ABILITY`, `HACK_USED`, `HACK_REPEAT`, `FULL_HP`) + 노래: `NO_HEAL`(휴진) | 해킹 유지, 노래 종료 |
| `pray` | `{}` | 내 턴 | 공통 | 종료 |
| `pass` | `{}` (서버 타이머는 `timeout:true`) | 내 턴 | 공통 | 종료 |
| `defend` | `{cardIds:[], targetId?}` | 내가 pending.targetId | `NOT_DEFENDING` → `DUP_CARD` → `NO_CARD` → armor 타입 아님 `NOT_ARMOR` → 정전 중 카드 있음 `BLACKOUT` → redirect 카드 포함 시: 2장 이상 `REDIRECT_ALONE` → `pend.redirects >= 2` `REDIRECT_MAX` → 내가 공격자 `REDIRECT_SELF` → 후보 있는데 targetId 없음 `NO_TARGET` / 후보 밖 `BAD_TARGET` | 방어 판정 후 공격자 턴 종료, 떠넘기면 새 방어 대기 |
| `haunt` | `{targetId}` | 죽은 유령 | `GAME_OVER` → 살아 있음 `NOT_GHOST` → `!rules.ghost` `GHOST_OFF` → left `NOT_GHOST` → charge 0 `NO_CHARGE` → 대상 죽음/없음 `BAD_TARGET` → 표식 있음 `ALREADY_HAUNTED` | 영향 없음 (phaseSeq 불변) |
| `pick` | `{targetId}` | 죽은 유령 | `NOT_GHOST` → 이미 픽 `PICKED` → `BAD_TARGET` | 영향 없음 |
| `will` | `{targetId}` | 미해결 유언장 주인 | `NOT_GHOST`(살아 있음) → 유언장 없음 `NO_WILL` → eligible 밖 또는 죽음 `BAD_HEIR` | 영향 없음 |

"공통" = 기존 순서: `NO_PLAYER` → 중복 actionId 무시 → `GAME_OVER` → (`haunt|pick|will` 분기) → `DEAD` → `WAIT_DEFENSE` → `NOT_YOUR_TURN` → `BAD_ACTION`.

**에러 메시지 문구** (GameError message, 토스트로 그대로 표시):

| code | message |
|---|---|
| ITEM_USED | 아이템은 한 턴에 1장만! |
| NO_HEAL | 병원 휴진 중엔 회복 못 해요 |
| STACK_OFF / STACK_MAX | 겹쳐 치기는 같은 무기 3장까지! |
| MIXED_STACK | 같은 이름 무기만 겹쳐 낼 수 있어요 |
| SWING_OFF | 풀스윙을 쓸 수 없는 판이에요 |
| SWING_STACK | 세 장 묶음은 풀스윙 불가 |
| SWING_SAUCE | 핫소스랑 풀스윙은 같이 못 써요 |
| SAUCE_STACK | 핫소스는 세 장 묶음에 못 뿌려요 |
| BLACKOUT | 정전이라 방어구를 못 써요 |
| REDIRECT_ALONE | 책임 전가는 혼자만 낼 수 있어요 |
| REDIRECT_MAX | 이 공격은 더 못 떠넘겨요 |
| REDIRECT_SELF | 내 공격은 못 떠넘겨요 |
| HAS_TICKER | 이미 도시락이 있어요 |
| NOT_GHOST | 유령만 할 수 있어요 |
| GHOST_OFF | 이 방은 유령 참견이 꺼져 있어요 |
| NO_CHARGE | 혼이 아직 충전 중이에요 |
| ALREADY_HAUNTED | 이미 누가 찜했어요 |
| PICKED | 우승 픽은 한 번만! |
| NO_WILL | 남길 유언장이 없어요 |
| BAD_HEIR | 그 사람에게는 못 남겨요 |

### 4.2 publicState (`game:update.state`, `session:resume.game`)

`publicState(state, turnDeadline, viewerId)` + rooms 가 덧붙이는 필드. 기존 필드는 그대로, 아래는 **신규/변경**만. "공개" = 모두에게 같은 값, "본인" = viewerId 에게만.

#### 4.2.1 최상위

| 필드 | 타입 | 공개 | 설명 |
|---|---|---|---|
| `rules` | `{id, itemFree, heat, stack, swing, perfect, deckV3, events, ghost, will, grudge, maxHp}` | 공개 | 현재 판 규칙 |
| `round` | int | 공개 | 1부터 |
| `heat` | int | 공개 | 과열 합계 (`weaponAtk` 가산값) |
| `heatParts` | `{round:int, duel:int}` | 공개 | 표시용 분해 |
| `heatNextRound` | int \| null | 공개 | 다음 과열 단계 라운드 |
| `chaos` | `{id: string\|null, nextId: string\|null, nextRound: int\|null}` | 공개 | 현재/예고 이벤트 |
| `pending` | 아래 | 공개 | 방어 대기 공격 (변경) |
| `wills` | `[{fromId, count, eligibleIds, deadline}]` | 공개 (카드 id 없음) | 미해결 유언장 |
| `me` | `{atk: {[cardId]: {plain:[int], swing:[int\|null], mods:[object], hitChance:int, swingChance:int\|null}}}` \| null | **본인** | 내 손패 무기 id별 실효 공격력 미리보기. 배열 인덱스 i = (i+1)장 묶음, 길이 = min(보유 장수, 3). `plain[i]` = `weaponAtk({count:i+1, sauce: me.sauce})`.atk, `mods[i]` = 그 반환 객체, `swing[i]` = 스윙 공격력 (3장 / 핫소스 장전 / rule 꺼짐이면 null). `hitChance` = 현재 명중률, `swingChance` = floor(hitChance/2). 복수 +2 는 대상마다 다르므로 제외 (대상 패널의 `revengeFor` 로 '+2' 표시) |
| `recap` | 4.2.4 \| null | 공개 | `status === 'ended'` 일 때만 |
| `serverNow` | epoch ms | 공개 | rooms 추가. 시계 오차 보정 |
| `turnTotalMs` | int | 공개 | rooms 추가. 이번 마감의 전체 길이 (도화선 비율) |
| `phaseStartedAt` | epoch ms | 공개 | rooms 추가. 재촉 버튼 판단 |
| `fastForward` | bool | 공개 | rooms 추가 |

클라이언트는 공격력을 **절대 직접 계산하지 않는다**: 타일 숫자 = `me.atk[id].plain[0]`, 묶음 n장 = `plain[n-1]`, 스윙 = `swing[n-1]`, 내역 문구 = `mods[n-1]`.

#### 4.2.2 `pending` (변경)

```js
pending: {
  attackerId, targetId, card,            // 기존
  cardIds: ['c12','c15'], count: 2,      // 묶음
  atk: 14,                               // 최종 공격력 (mods 반영, 상한 포함)
  mods: {atk:14, base:4, count:2, mult:1, multBy:null, friday:3, heat:2, revenge:0, capped:false},
  pierce, poison, drain,                 // pierce 기존, 나머지 공개로 추가
  swing: false, sauced: false,
  via: ['P1'],                           // 떠넘긴 사람들 (순서)
  redirects: 1, canRedirect: true,       // redirects < REDIRECT_MAX && targetId !== attackerId
  redirectTargets: ['P3'],               // 지금 대상이 책임 전가로 보낼 수 있는 id들 (빈 배열이면 공격자에게 되돌아감)
  lethal: true,                          // atk >= 대상 hp (공개 정보로 계산, 경고 연출용)
}
```

#### 4.2.3 `players[id]` (추가 필드)

| 필드 | 타입 | 공개 | 설명 |
|---|---|---|---|
| `maxHp` | int | 공개 | V3 36 (기존 필드, 값 변경) |
| `statuses[]` | `{type, turnsLeft?, remaining?, byId?}` | 공개 | `byId` 추가 (ticker/sealed/dot) |
| `itemUsedTurn` | bool | 공개 | |
| `sauce` | bool | 공개 | 핫소스 장전 (공개: 공격자가 뿌리는 걸 모두 봤다) |
| `grudgeId` | id \| null | 공개 | |
| `revengeFor` | bool | **본인 기준** | viewer 의 grudgeId === 이 플레이어면 true ('복수 +2' 칩). viewer 없으면 false |
| `wanted` | bool | 공개 | 현상범 |
| `kills` | int | 공개 | |
| `place` | int \| null | 공개 | 탈락 순위 (생존 중 null, 우승자는 종료 시 1) |
| `killerId` | id \| null | 공개 | |
| `deathCause` | string \| null | 공개 | death.cause 와 같음 |
| `left` | bool | 공개 | 방을 떠남 |
| `ghost` | `{charge:0\|1, pick: id\|null, sent:int}` \| null | 공개 | |
| `hauntBy` | id \| null | 공개 | 이 사람에게 걸린 찜 |
| `auto` | bool | 공개 | rooms 추가. 자동 조종 중 (봇은 false) |

`hand` 는 여전히 viewer 본인 것만. 죽은 viewer 는 빈 배열.

#### 4.2.4 `recap` (종료 시)

```js
recap: {
  turns: 41, rounds: 10, durationMs: 512000,
  ranking: [ // 1위부터
    { id:'P2', place:1, title:'한 방 인생', detail:'한 방에 14',
      dealt:34, taken:20, blocked:12, healed:9, kills:2, killerId:null, deathTurn:null },
    { id:'P0', place:2, title:'아까운 2등', detail:'끝까지 버팀', ..., killerId:'P2', deathTurn:41 },
  ],
  highlights: [ // 최대 3
    { kind:'bigHit', text:'최고의 한 방: 김철수 -> 봇 알파 [해머 x2] 14' },
    { kind:'feud', text:'김철수 와 봇 베타, 서로 7대' },
    { kind:'firstBlood', text:'9턴, 봇 감마이(가) 영희를 보냄' },
  ],
  summary: '승자는 HP 2까지 몰렸었다',
  picks: [{ ghostId:'P4', pickId:'P2', correct:true }],
}
```

#### 4.2.5 예시 (5인 중반, viewer = P0)

```json
{
  "status":"active","winnerId":null,"turnCount":23,"round":5,
  "order":["P0","P1","P2","P3","P4"],"currentPlayerId":"P1","actorId":"P3",
  "turnDeadline":1700000045000,"serverNow":1700000031200,"turnTotalMs":15000,
  "phaseStartedAt":1700000030000,"fastForward":false,
  "aliveCount":4,"deckCount":31,"heat":2,"heatParts":{"round":2,"duel":0},"heatNextRound":7,
  "chaos":{"id":null,"nextId":"friday","nextRound":6},
  "rules":{"id":"v3","itemFree":true,"heat":true,"stack":true,"swing":true,"perfect":true,
           "deckV3":true,"events":true,"ghost":true,"will":true,"grudge":true,"maxHp":36},
  "pending":{"attackerId":"P1","targetId":"P3","card":"pipe","cardIds":["c40","c41"],"count":2,
             "atk":10,"mods":{"atk":10,"base":4,"count":2,"mult":1,"multBy":null,"friday":0,"heat":2,"revenge":0,"capped":false},
             "pierce":false,"poison":false,"drain":false,"swing":false,"sauced":false,
             "via":[],"redirects":0,"canRedirect":true,"redirectTargets":["P0","P2"],"lethal":false},
  "hand":[{"uid":"c7","id":"guitar"},{"uid":"c9","id":"blame"}],
  "me":{"atk":{"guitar":{"plain":[8],"swing":[14],"hitChance":100,"swingChance":50,
        "mods":[{"atk":8,"base":6,"count":1,"mult":1,"multBy":null,"friday":0,"heat":2,"revenge":0,"capped":false}]}}},
  "players":{"P3":{"id":"P3","nickname":"봇 베타","charId":"GAMJA","isBot":true,"hp":19,"maxHp":36,
     "alive":true,"connected":true,"handCount":5,
     "statuses":[{"type":"ticker","turnsLeft":2,"byId":"P0"}],
     "vantaUsed":true,"itemUsedTurn":false,"sauce":false,"grudgeId":"P1","revengeFor":false,
     "wanted":false,"kills":0,"place":null,"killerId":null,"deathCause":null,"left":false,
     "ghost":null,"hauntBy":"P4","auto":false}},
  "wills":[],"recap":null,"log":[]
}
```

### 4.3 이벤트 (`game:update.events`)

#### 4.3.1 순서 보장
- 한 브로드캐스트의 `events` 는 엔진이 push 한 순서 그대로이며, 그 순서가 곧 연출 순서다.
- 무기 공격 하나의 순서: `attack` → (`roll` hit) → [`miss` → `clash{miss}` → (헛스윙 `damage{whiff}`)] 또는 [(`roll` vanta) → `dodge{vanta}` → `clash{vanta}`] 또는 [`defendStart` (여기서 브로드캐스트가 끊김)] ... 방어 응답 후 다음 브로드캐스트: (`redirect` → (`roll` vanta) → `defendStart`) 또는 `clash` → `damage{weapon}` → (`status dot`) → (`bountyDraw`, `draw`) → (`tickerPass`) → (`heal 흡혈`) → (`heal 입털기`) → (`counter` → `damage{counter}`) 또는 (`block` → `perfect` → `damage{perfect}`) → (`damage{reflect}`) → (`snatch`) → (`status blind` Jipper) → 사망이 있으면 그 자리에 `death` → `loot` → `wanted` → `willOpen` → `finalTwo` → `heatUp` → `gameOver`.
- **`clash` 는 해당 공격의 `damage{by:'weapon'}` 보다 항상 먼저** 온다. 직후 `damage{by:'weapon'}` 는 clash 비트가 흡수한다.
- 턴 넘김 순서: (`chaosEnd`/`damage{lightning}`) → `roundStart` → (`heatUp{round}`) → (`chaosStart` → `damage{quake}` x N) 또는 (`chaosForecast`) → `turnStart` → (`tickerBoom`→`damage{ticker}`) → (독 `damage{dot}`) → (가끔 아픔) → (붕괴) → (`hauntResult`(+`damage{haunt}` 또는 `draw`)) → (`exhaustSkip` 이면 다음 플레이어 `turnStart` 로 반복) → `draw`.
- 유령 행동(`haunt`, `ghostPick`, `willDone`)은 즉시 별도 브로드캐스트.

#### 4.3.2 변경되는 기존 이벤트 (필드 추가만, 기존 필드 유지)

| type | 최종 payload |
|---|---|
| `turnStart` | `{playerId, turn, round}` |
| `draw` | `{playerId, count, reason?: 'turn'\|'pray'\|'item'\|'bounty'\|'haunt'}` |
| `attack` | `{fromId, targetId, card, cardIds, count, atk, mods, swing, sauced, pierce, poison, drain, hitChance}` (`hitChance` = 실제 판정 확률) |
| `miss` | `{fromId, targetId, swing}` |
| `dodge` | `{targetId, fromId, by:'vanta'\|'roll'}` |
| `defendStart` | `{fromId, targetId, atk, redirected: bool}` |
| `block` | `{targetId, swing}` |
| `damage` | `{targetId, amount, hp (적용 후), cause, by, fromId}` (by 값은 F0 표) |
| `heal` | `{targetId, amount, hp, cause}` |
| `status` | `{targetId, status, byId?}` (status 에 `sealed`, `ticker` 추가) |
| `useItem` | `{playerId, card, targetId?, continues: bool}` |
| `useAbility` | 기존 + 노래는 `amount` |
| `steal` | `{playerId, targetId, reveal:{to:[playerId,targetId], cards:[id]}}` |
| `pray` | `{playerId, count}` |
| `pass` | `{playerId, timeout}` |
| `death` | `{targetId, killerId, cause, card?, place, forfeit?}` (cause = F0 by 값 또는 `'forfeit'`) |
| `gameOver` | `{winnerId, lastDeath:{targetId, killerId, cause, card}}` |

#### 4.3.3 신규 이벤트

| type | payload | 클라이언트 연출 (6.3~6.5) | BEAT_MS |
|---|---|---|---|
| `roll` | `{kind:'hit'\|'vanta', playerId, chance, success, reason:'blind'\|'hacked'\|'swing'\|'vanta'}` | 다이얼 (호가 정확히 chance%) | 450 |
| `clash` | `{fromId, targetId, card, count, atk, result:'hit'\|'partial'\|'block'\|'roll'\|'miss'\|'vanta', armors:[cardId], defSum, blocked, dmg, reflected, perfect, counter, snatch, direct:bool, directReason:'pierce'\|'noArmor'\|'blackout'\|'sealed'\|null, timedOut, selfHit}` | 격돌 본편 | 620 + 110/armor(최대 3) ; miss/vanta 는 0 (miss/dodge 비트가 담당) |
| `redirect` | `{fromId, targetId, attackerId, card, n}` | 무기 카드가 새 대상 쪽으로 튕김, 캡션 '떠넘김!' | 450 |
| `counter` | `{fromId, targetId, amount}` | 두 번째 숫자가 공격자에게, '같이 가자!' | 350 |
| `perfect` | `{targetId, fromId}` | 금색 섬광 '칼방어!' | 350 |
| `snatch` | `{playerId, fromId, card}` | 무기 미니카드가 방어자 패널로, '압수!' | 300 |
| `tickerPass` | `{fromId, targetId, turnsLeft}` | 도시락 원형이 날아감 '넘겼다!' | 350 |
| `tickerBoom` | `{targetId, fromId, self}` | 폭발 + self 면 '자업자득!' | 600 |
| `loot` | `{playerId, fromId, count, reveal:{to:[playerId], cards:[...]}}` | 카드 뒷면 N장 이동 '전리품 +N' | 350 |
| `wanted` | `{playerId}` | 패널에 '현상범' 도장 | 300 |
| `bountyDraw` | `{playerId, targetId}` | '+1장 현상금' | 0 (병렬) |
| `finalTwo` | `{ids:[a,b]}` | '마지막 둘!' 리본 | 900 |
| `heatUp` | `{heat, reason:'round'\|'duel'}` | 스탬프 '과열 +N' / '결승전!' | 800 |
| `roundStart` | `{round}` | 헤더 R칩 갱신 | 0 |
| `chaosForecast` | `{id, round}` | 혼돈 칩 '다음: 불금' 펄스 | 0 |
| `chaosStart` | `{id}` | 스탬프 이름+설명 | 1100 |
| `chaosEnd` | `{id}` | 칩 원복 | 0 |
| `ghostCharge` | `{playerId}` | 내 것이면 참견 버튼 펄스 + 진동 30 | 0 |
| `haunt` | `{fromId, targetId}` | 대상 패널 '찜' + 보라 점 | 0 |
| `hauntResult` | `{fromId, targetId, result, amount}` | '딱밤 -1' / '떡고물 +1장' / '딱밤 빗나감' | 400 |
| `ghostPick` | `{playerId, targetId}` | 죽은 패널에 '픽: 닉' | 0 |
| `willOpen` | `{fromId, count, eligibleIds, deadline}` | 본인이면 유언장 시트 | 0 |
| `willDone` | `{fromId, heirId, count, auto, reveal:{to:[fromId, heirId], cards:[...]}}` | 카드 뒷면이 상속자에게 '유산 N장' | 450 |

#### 4.3.4 비공개 필터 (`eventsFor`)
- 숨은 카드 정보는 **오직** `reveal: {to: [playerId...], cards: [cardId...]}` 필드로만 이벤트에 싣는다.
- `server/game/engine.js` export `eventsFor(events, viewerId)`: 각 이벤트를 얕은 복사해 `reveal` 을 지우고, viewerId 가 `reveal.to` 에 있으면 `cards` 필드를 채워 준다 (`steal` 은 `card = cards[0]` 도 같이). viewerId null 이면 항상 제거.
- `server/index.js` `onGameUpdate`: 소켓마다 `events: eventsFor(events, sock.data.playerId)`.
- 앞으로 손패 카드 id가 필요한 이벤트는 반드시 이 경로. 테스트로 고정(5.7).

#### 4.3.5 페이싱 표 (`server/game/pacing.js`, 서버/클라이언트 공통 단일 출처)

```js
export const BEAT_MS = {
  attack: 300, roll: 450, miss: 380, dodge: 420, defendStart: 0,
  clash: 620, clashPerArmor: 110, clashArmorMax: 3, reflect: 300,
  damage: 260, heal: 240, status: 260, useItem: 420, bombItem: 700, useAbility: 350,
  steal: 300, pray: 300, pass: 150, exhaustSkip: 450, death: 700, gameOver: 1600,
  redirect: 450, counter: 350, perfect: 350, snatch: 300, tickerPass: 350, tickerBoom: 600,
  loot: 350, wanted: 300, finalTwo: 900, heatUp: 800, chaosStart: 1100, hauntResult: 400,
  willDone: 450,
  // 0 = 병렬(큐를 막지 않음)
  turnStart: 0, draw: 0, roundStart: 0, chaosForecast: 0, chaosEnd: 0, ghostCharge: 0,
  haunt: 0, ghostPick: 0, willOpen: 0, bountyDraw: 0, block: 0,
};
export function paceMs(events) // 합계, 상한 4000.
```
규칙: `clash` = 620 + 110 * min(armors.length, 3) + (reflected > 0 ? 300 : 0), result miss/vanta 면 0. clash 직후의 `damage{weapon}` 은 0. `useItem` 이 bomb 이면 700. 그 외 표에 없는 type 은 0.

### 4.4 HTTP

`GET /api/cards` (변경):
```js
{
  cards: CARDS,                 // 3.2 표 전체 (face/tag/sort/react/v3 포함)
  handMax: 9,
  beatMs: BEAT_MS,
  constants: { STACK_MAX, ATK_CAP, SWING, HEAT, GRUDGE, GHOST, PERFECT_DMG, REDIRECT_MAX, TICKER_DMG, WILL_MS },
  events: { blackout:{id,name,text}, friday:{...}, frog:{...}, lightning:{...}, closed:{...}, quake:{...} },
  phrases: ['ㅋㅋㅋㅋㅋ', ... 13개],   // 4.5
  timers: { turnMs: 45000, defenseMs: 15000, firstRoundBonusMs: 15000 },
}
```
`GET /api/characters`: 구조 동일, DuLi desc 와 "최대 HP" 문구만 변경.

### 4.5 소켓 이벤트 (신규/변경)

| 이벤트 | 방향 | payload | 검증 / 레이트 리밋 | 응답/브로드캐스트 |
|---|---|---|---|---|
| `room:options` | C->S | `{chaosEvents?: bool, ghostMeddle?: bool}` | 방장만 `NOT_HOST`, 로비에서만 `IN_GAME`, 불리언 아닌 값 무시 | `room:update` |
| `room:say` | C->S | `{phraseId: int}` | 방에 있음, `Number.isInteger` && 0..11 (`BAD_PHRASE`), 토큰 버킷: 용량 3, 4000ms 마다 1 충전 (`SLOW_DOWN` '잠깐, 숨 좀 돌리고') | `room:said {playerId, phraseId}` 를 방 전체에 |
| `room:poke` | C->S | `{}` | 게임 active (`NO_GAME`), 대상 = actorId, 대상은 접속 중인 사람이고 자동 조종 아님 && 보낸 사람 아님 (`POKE_TARGET` '재촉할 사람이 없어요'), `now - phaseStartedAt >= 10000` (`POKE_EARLY` '조금만 기다려 줘요'), 방 전체 `now - lastPokeAt >= 6000` (`POKE_COOLDOWN` '방금 재촉했어요'), 말 토큰 1개 소모 | `room:said {playerId, phraseId:12, targetId, poke:true}` |
| `room:said` | S->C | `{playerId, phraseId, targetId?, poke?}` | - | 로그에 남기지 않음, 상태에 저장 안 함 |
| `room:rematch` | C->S | `{yes: bool}` | `room.status==='lobby'` && `room.rematch` 존재 (`NO_REMATCH`), 플레이어가 방에 있고 charId 있음 | `room:update` |
| `game:wake` | C->S | `{}` | 게임 중, 방에 있음 | afk=0, 필요하면 타이머 재장전, `game:update` |

문구 표 `server/game/phrases.js` (`PHRASES`, 인덱스 고정):
`0 ㅋㅋㅋㅋㅋ / 1 아 왜 나만 때려 / 2 두고 보자 / 3 살려줘... / 4 어림없지 / 5 동맹 구함 / 6 1등부터 잡자 / 7 나이스 / 8 손이 미끄러졌어 / 9 한 대만 맞아줘 / 10 기도나 해야지 / 11 잘 가 / 12 빨리빨리 (재촉 전용)`

`roomView` 추가 필드:
```js
options: { chaosEvents: true, ghostMeddle: true },
series: { games: 2, wins: [{id, n}], streak: {id, n} | null },
rematch: { votes: [playerId...], startAt: epoch|null } | null,
lastWinnerId: id | null,
serverNow: epoch
```
---

## 5. 서버 작업 목록 (SERVER 레인: `server/**`, `tests/**`, 그리고 README/BALANCE 문서)

### 5.0 마일스톤 (이 순서로 커밋, 각 단계마다 `npm test` 통과)
- **S0 기반**: rules.js, `presentation` 이벤트 필드(`clash`, `roll`, damage.hp/by/fromId, heal.hp, dodge.by, attack 확장), 막타 귀속, `eventsFor`, pacing.js, rooms 페이싱/serverNow. **검증: `npm run sim -- --rules classic` 출력이 현재 `npm run sim` 출력과 바이트 동일** (S0 직전에 기존 출력을 `tests/fixtures/sim-classic.txt` 로 저장해 둔다).
- **S1 코어 규칙**: F1, F2(과열+분산 타게팅), F3, F4, 타이머/AFK/자동 조종/빨리 감기(F12), HP 36, 붕괴 60.
- **S2 카드**: F5, F6, F7, F8, 덱 83.
- **S3 소셜**: F10, F11, F18, F19, F20.
- **S4 이벤트**: F9 + 방 옵션.
- **S5 밸런스**: 5.9 sim 튜닝, README/BALANCE 갱신.

### 5.1 `server/game/engine.js`

#### 5.1.1 상태 필드 (createGame)
```js
state += { rules, round: 1, roundWrapped: false, heat: 0, roundHeat: 0, duelHeat: 0,
  finalTwoDone: false, chaos: { id: null, nextId: null, nextRound: null, bag: [] },
  wills: [], deathSeq: 0, startedAt: now(), endedAt: null, recap: null,
  stats: { leadChanges: 0, leaderId: null, firstBlood: null, maxHit: null } }
player += { hp/maxHp: rules.maxHp, itemUsedTurn: false, sauce: false, grudgeId: null,
  wanted: false, kills: 0, place: null, killerId: null, deathCause: null, deathTurn: null,
  left: false, ghost: null, haunt: null,
  stats: { dealt:0, taken:0, blocked:0, healed:0, kills:0, attacks:0, misses:0, targeted:0,
    prays:0, items:0, stolen:0, swings:0, whiffs:0, redirects:0, perfects:0, tickerPasses:0,
    hauntsSent:0, bigHit:0, bigHitCard:null, bigHitCount:1, bigHitTargetId:null,
    lowHpTurns:0, turns:0, deathOrder:null, hitsOn:{} } }
```
- `opts.firstPlayerId`: `rng.shuffle` 후 그 id가 order 에 있으면 회전해 맨 앞으로 (rng 호출 수 불변).
- `opts.deck` 기존 유지. 없으면 `rng.shuffle(buildDeck(rules))`.

#### 5.1.2 함수 시그니처 변경
- `applyDamage(state, rng, now, target, amount, opts)`, `killPlayer(state, rng, now, p, text, opts)`, `heal(state, p, amount, label)` (휴진이면 0 반환, 단 `force` 없음).
- 신규 export: `weaponAtk`, `heatLevel(state)`(= state.heat), `activeEvent(state)`, `eventsFor`, `resolveWillDefault(state, fromId, rng, now)`, `RULES_CLASSIC`, `RULES_V3` 재export.
- 내부 신규: `startRound`, `proceedAttack`, `finishAttack`, `ghostAction`, `tickTickers`, `resolveHaunt`, `buildRecap`(recap.js 호출), `trackLeader`.

#### 5.1.3 턴 시작 순서 (`beginTurnLoop`) - 이 순서가 정답
```
loop:
  0. if roundWrapped: roundWrapped=false; startRound(); if ended return
       startRound: (a) 끝나는 라운드 이벤트가 lightning 이면 벼락 처리; chaos.id 있으면 chaosEnd, chaos.id=null
                   (b) round += 1; roundStart 이벤트
                   (c) rules.heat: roundHeat 재계산, 오르면 heat 갱신 + heatUp{round}
                   (d) rules.events: 짝수 round >= 4 이고 chaos.nextId 있으면 chaos.id=nextId, nextId=null, chaosStart; quake 면 즉시 피해
                       홀수 round >= 3 이면 nextId = drawEvent(), nextRound = round+1, chaosForecast
  1. p = currentPlayer; 죽었으면 advanceIdx; continue
  2. turnCount += 1; phaseSeq += 1; 로그; turnStart{playerId, turn, round}
  3. tickTickers: 생존자 전원의 ticker turnsLeft -= 1, 0 이면 폭발 (order 순)
  4. 독 (기존) 5. SETER 가끔 아픔 (기존) 6. 필드 붕괴 (rules.collapseTurn / collapseEvery)
  7. p.haunt 있으면 resolveHaunt
  8. p 의 sealed 제거
  9. 수면(exhaust) 이면 기존처럼 스킵
  10. hackUsedTurn=false; itemUsedTurn=false; sauce=false; stats.turns++; hp<=5 면 lowHpTurns++; 드로우 1
  (3~7 각 단계 뒤: ended 면 return, p 죽었으면 advanceIdx; continue - 기존 패턴)
```
- `advanceIdx`: 매 스텝에서 `currentIdx` 가 0이 되면 `roundWrapped=true`; 밟은 자리가 죽은 유령(`ghost && !left && charge===0`)이면 충전 + `ghostCharge`.
- CLASSIC 은 0, 3, 7, 8 단계가 아무 일도 하지 않고 rng 도 쓰지 않는다 (bag 은 events 꺼짐이면 섞지 않음).

#### 5.1.4 무기 공격 흐름
```
attack(p, action):
  ids 검증 (4.1) → 대상 검증 → swing 검증
  takeCard x n → discard
  revenge = rules.grudge && p.grudgeId === target.id
  sauce = p.sauce; p.sauce = false
  m = weaponAtk(state, def, {count:n, swing, sauce, revenge})
  stats: attacks++, swings++ (swing), target.targeted++, hitsOn
  attack 이벤트, 로그 "[쇠파이프 x2] 공격 10 (4x2 +과열2)"
  chance = swing ? floor(hitChance(p) * 0.5) : hitChance(p)
  hit = rng.chance(chance)                       // 100 이면 rng 소비 없음 (기존과 동일)
  if chance < 100: roll{kind:'hit', playerId:p.id, chance, success:hit, reason}
  if !hit: miss, clash{result:'miss'}, swing 이면 whiff 피해(stats.whiffs++), finishAttack; return
  pend = {attackerId, targetId, card, cardIds, count:n, atk:m.atk, mods:m, pierce, poison, drain,
          swing, sauced:sauce, revenge, via:[], redirects:0}
  if vantaDodges(target, pend): finishAttack; return   // roll{vanta} → 성공이면 dodge{vanta}, clash{vanta}, jipper
  proceedAttack(pend)

proceedAttack(pend):
  t = target; reason = pend.pierce ? 'pierce'
                     : event==='blackout' ? 'blackout'
                     : (consume sealed on t) ? 'sealed'
                     : !t.hand.some(armor 타입) ? 'noArmor' : null
  (sealed 는 pierce/blackout 여부와 무관하게, 이 단계에 도달하면 항상 소모)
  if reason: resolveHit(pend, [], {directReason: reason}); finishAttack()
  else: state.pending = pend; phaseSeq++; defendStart{fromId, targetId, atk, redirected: via.length>0}

defend(p, action):
  검증 (4.1). redirect 카드면:
    newTarget = candidates.length ? players[targetId] : attacker
    pend.via.push(p.id); pend.redirects++; pend.targetId = newTarget.id; p.stats.redirects++
    카드 discard; redirect 이벤트; state.pending = null
    if newTarget !== attacker && vantaDodges(newTarget, pend): finishAttack; return
    proceedAttack(pend); return
  armors = 카드 discard; resolveHit(pend, armors, {timedOut}); finishAttack()

finishAttack(): state.pending = null; endTurn()
```
`vantaDodges(t, pend)`: `t.charId==='GAMJA' && !t.vantaUsed` 이면 vantaUsed=true, `ok = rng.chance(B.gamjaDodge)`, `roll{kind:'vanta', playerId:t.id, chance, success:ok, reason:'vanta'}`, 성공이면 로그 + `dodge{by:'vanta'}` + `clash{result:'vanta'}` + jipper(공격자≠t) 후 true. (CLASSIC 의 rng 호출 순서와 동일)

#### 5.1.5 `resolveHit(pend, armors, {timedOut, directReason})`
```
A = attacker, T = target, selfHit = A.id === T.id
credit = selfHit ? last(pend.via) : A.id
if !A.alive || !T.alive return
evade = armors.some(evade)
defSum = Σ def;  blocked = evade ? 0 : min(atk, defSum);  dmg = evade ? 0 : atk - blocked
perfect = rules.perfect && !evade && dmg===0 && defSum===atk && armors.some(def>0) && !armors.some(redirect)
counter = !selfHit && armors.some(counter) && dmg > 0
snatchOk = !selfHit && armors.some(snatch) && T.hand.length < HAND_MAX && discard 에 pend.card 있음
reflected = selfHit ? 0 : min(Σ mirror def, blocked)
result = evade ? 'roll' : dmg===0 ? 'block' : blocked>0 ? 'partial' : 'hit'
clash 이벤트 (모든 필드)            ← 반드시 damage 보다 먼저
stats: T.blocked += blocked
if evade: dodge{by:'roll'}; jipper(!selfHit); return
if dmg > 0:
  applyDamage(T, dmg, {by:'weapon', fromId: credit, card})
  stats: A.dealt += 실제, bigHit 갱신 (count 포함), state.stats.maxHit, firstBlood
  if T.alive && pend.poison: dot{byId: A.id}
  if !selfHit && rules.grudge: if T.alive: T.grudgeId = A.id;  if pend.revenge: A.grudgeId = null
  if !selfHit && T.alive && T.wanted && A.alive: bountyDraw 이벤트 → draw 1 (reason 'bounty')
  if !selfHit && A 가 ticker 보유 && T.alive && T 에 ticker 없음: 이동 + tickerPass, A.stats.tickerPasses++
  if !selfHit && pend.drain: heal(A, dmg)          (휴진이면 0)
  if !selfHit && A.charId==='KZM' && rng.chance(kzmLeechChance): heal(A, kzmLeech)   ← 기존 rng 위치 유지
  if counter && A.alive: counter 이벤트; applyDamage(A, dmg, {by:'counter', fromId: T.id})
else:
  block{targetId, swing}
  if perfect && A.alive: perfect 이벤트; applyDamage(A, PERFECT_DMG, {by:'perfect', fromId:T.id}); T.stats.perfects++
if reflected > 0 && A.alive: applyDamage(A, reflected, {by:'reflect', fromId:T.id})  ← 기존 위치
if snatchOk: discard 에서 pend.card 하나 제거 → T 손패(새 uid) + snatch 이벤트
jipper(A, T) (!selfHit)
```

#### 5.1.6 아이템 (`useItem`)
- 검증 순서 4.1. 사용 후 `p.stats.items++`.
- 효과: `heal`, `draw`(reason 'item'), `cleanse`(blind/hacked/dot/exhaust/sealed 제거, ticker 유지), `blind`, `sleep`, `poison`(dot.byId = p.id), `steal`(reveal), `bomb`(fromId p, 과열 무관), `sauce`(p.sauce=true), `seal`(sealed{byId}), `ticker`(ticker{turnsLeft: 생존자 수, byId: p.id, originId: p.id}).
- 끝: `rules.itemFree` → `p.itemUsedTurn = true`, `useItem.continues = true`, endTurn 호출 안 함. CLASSIC → 기존(드링크만 유지).
- 노래(`useAbility` song): `heal(p, B.duliHeal + state.heat)`, 휴진이면 `NO_HEAL`.

#### 5.1.7 유령 / 유언장
- `ghostAction(state, rng, now, p, action)`: 4.1 검증 → haunt: `target.haunt={byId}`, ghost.charge=0, sent++, `haunt` 이벤트 / pick: ghost.pick, pickAlive, `ghostPick` / will: `resolveWill(state, rng, now, fromId, heirId, {auto:false})`.
- `resolveHaunt(p)`: F11 규칙. hex 피해가 0이면 `hauntResult{amount:0}` 만 (damage 이벤트 없음).
- `resolveWill`: F11 규칙. `checkGameEnd` 에서 `state.wills` 의 카드 전부 discard 후 비움.

#### 5.1.8 종료
- `checkGameEnd`: 승자 `place = 1`, `state.endedAt = now()`, `state.recap = buildRecap(state)`, `gameOver{winnerId, lastDeath}`.

#### 5.1.9 `server/game/recap.js` (신규, 순수 함수)
- `buildRecap(state)` 는 4.2.4 형식. ranking 은 winner, 그다음 `deathOrder` 내림차순.
- 칭호: 1인 1칭호, 칭호당 1명. 아래 순서로 순회하며 **아직 칭호 없는 사람들 중** 최고값 보유자가 단독이고 최소값 이상이면 수여(동점이면 그 칭호 건너뜀).

| 순서 | 칭호 | 값 | 최소 | detail |
|---|---|---|---|---|
| 1 | 손버릇 | stolen | 2 | 훔친 카드 N장 |
| 2 | 떠넘기기 장인 | redirects | 2 | N번 떠넘김 |
| 3 | 도시락 배달부 | tickerPasses | 2 | 도시락 N번 배달 |
| 4 | 좀비 | lowHpTurns | 3 | HP 5 이하로 N턴 버팀 |
| 5 | 도박사 | swings | 3 | 풀스윙 N번 |
| 6 | 허리 조심 | whiffs | 2 | 헛스윙 N번 |
| 7 | 칼각 | perfects | 2 | 칼방어 N번 |
| 8 | 기도 메타 | prays | 3 | 기도 N번 |
| 9 | 허공 가르기 | misses | 3 | 빗나감 N번 |
| 10 | 한 방 인생 | bigHit | 10 | 한 방에 N |
| 11 | 막타 장인 | kills | 2 | N킬 |
| 12 | 반창고 부자 | healed | 14 | 회복 N |
| 13 | 아이템 중독 | items | 6 | 아이템 N개 |
| 14 | 인간 방파제 | blocked | 14 | 막은 피해 N |
| 15 | 동네북 | targeted | 8 | N번 지목당함 |
| 16 | 딜 깡패 | dealt | 24 | 준 피해 N |
| 17 | 참견왕 (유령) | hauntsSent | 3 | 참견 N번 |

  그다음: 평화주의자(칭호 없고 turns>=4 && dealt<=6 인 사람이 단독, '평화를 사랑함') → 족집게(칭호 없는 유령 중 pick 적중 && pickAlive>=3, '우승자를 맞힘') → 광탈(첫 탈락자, 'N턴 만에 퇴장') → 아까운 2등(마지막 탈락자, '끝까지 버팀') → 기본 '무난한 시민'('딱히 한 게 없다').
- highlights: (1) bigHit 최대 1개 '최고의 한 방: A -> B [카드 xN] N' (2) 앙숙: hitsOn[a][b]+hitsOn[b][a] 최대 쌍, 최소 6 'A 와 B, 서로 N대' (3) 첫 피 'N턴, A이(가) B을(를) 보냄' (막타 귀속 없으면 'N턴, B 첫 탈락').
- summary (첫 번째로 맞는 것): 승자 최저 HP <= 3 → '승자는 HP N까지 몰렸었다' / maxHit >= 15 → '최고의 한 방은 무려 N' / 기본 '선두가 N번 바뀐 판'. (`leadChanges`: 매 damage/heal 후 단독 HP 1등이 바뀌면 +1)

#### 5.1.10 `publicState(state, deadline, viewerId)`
4.2 의 모든 필드. `me` 는 viewer 가 살아 있고 손패가 있을 때만. `revengeFor` 는 viewer 기준. `recap` 은 ended 일 때만.

### 5.2 기타 `server/game/*`
- `rules.js` (신규): F0 의 두 세트.
- `cards.js`: 3장 그대로. `buildDeck(rules)`.
- `characters.js`: DuLi desc 'HP를 5 회복한다 (과열만큼 추가). 턴 소비', KZM desc '최대 HP 초과 불가', DuLi desc 의 '최대 HP 30.' 삭제. `MAX_HP` 30 유지(CLASSIC 기본값으로만 사용). BALANCE 수치는 5.9 결과로만 변경.
- `chaos.js` (신규): `CHAOS_EVENTS` (F9 표의 id/name/text), `EVENT_IDS = ['blackout','friday','frog','lightning','closed','quake']`, `drawEvent(state, rng)`.
- `pacing.js` (신규): 4.3.5.
- `phrases.js` (신규): 4.5.
- `recap.js` (신규): 5.1.9.

### 5.3 `server/game/bot.js`

`chooseBotAction(state, botId, rng)` - `state.rules.id === 'classic'` 이면 **기존 함수 본문 그대로** (`chooseBotActionClassic`). V3:
```
if pending.targetId === me: return chooseBotDefense(state, me, rng)
0) 해킹: 기존 (bestTarget 은 V3 점수식)
PREP (rules.itemFree && !me.itemUsedTurn): 첫 번째 해당 하나 return
  plan = bestPlay()  // 아래 MAIN 3)의 후보 (공격 계획)
  a) 회복: 기존 조건(fitHeal) && 휴진 아님 && !(벼락 && 내가 유일한 HP 1등)
  b) 해독제: dot/blind/hacked/sealed 중 하나
  c) 도시락: 도시락 없는 적 중 HP 최고
  d) 폭탄: 적 hp <= 3 있음 || 적 >= 2
  e) 순간접착제: plan.atk >= 6 && !plan.pierce && 정전 아님 && plan.target.handCount >= 3 → plan.target
  f) 핫소스: plan 이 있고 plan.count < 3 && 실명 아님 && plan.baseAtk(배수 전) >= 5
  g) 에너지 드링크: 손패 <= 7
  h) 디버프(섬광/수면/독/소매치기): 유효 대상 풀 있으면 하나 (25% 게이트 없음)
  i) 남은 회복: missing >= amount && 휴진 아님
MAIN:
  1) 막타: 같은 id 그룹 n=1..min(3,보유) 후보 중 (atk >= 적 hp) && (관통 || 적 손패 <= 2 || 정전 || 적 sealed)
     && !(GAMJA 반타 미사용) 인 (후보, 적) → 가장 작은 n. 일반으로 안 되고 스윙으로 되면 F4 (a) 조건으로 swing
  2) DuLi 노래: hp <= 16 && missing >= 5+heat && 휴진 아님 && heat < 3 && !(무기 있음 && rng.chance(30))
  3) 공격: 최대 atk 후보 (동률이면 적은 장수), 대상 bestTarget(V3 점수식, atk) — 도시락 보유 시: 관통 우선,
     도시락 없는 적 중 손패 최소. 실명이면 50% 참기(기존). swing 은 F4 조건
  4) 노래 (조건 2에서 30%로 참았던 경우)
  5) 기도
```
- 방어 V3 `chooseBotDefense(state, botId, rng)` (rng 인자 추가, CLASSIC 은 무시):
  1. 정전/관통/방어구 없음 → `[]` (원래 호출 안 됨, 방어 코드).
  2. 책임 전가 (봇은 내부 state 를 읽으므로 직접 계산): `pend.redirects < REDIRECT_MAX && pend.targetId !== pend.attackerId` && (atk >= 5 || atk >= hp) → 후보(생존, 나/공격자 제외) 중 HP 최고, 후보가 없으면 targetId 생략(공격자에게 되돌림).
  3. 공격자가 도시락 보유: 최소 비용 완전 방어 가능하면 그것, 아니면 치명일 때만 아래 로직, 아니면 `[]`.
  4. 구르기: 기존 조건.
  5. 칼방어 (rules.perfect): def>0 일반 방어구(고무장갑 포함, 구르기/책임 전가/물귀신 제외) 부분집합 합 === atk, 최소 장수.
  6. 기존 "한 장으로 막는 최소" (고무장갑 def 3 은 동률이면 우선) → 기존 탐욕 쌓기.
  7. 물귀신 추가: 선택 후에도 남는 피해가 내 hp 이상(어차피 죽음)이거나 (atk >= 6 && 내 hp > 공격자 hp && 남는 피해 < 내 hp) 이면 물귀신 1장 추가.
- `chooseBotGhostAction(state, botId, rng)`: 죽은 유령 아니면 null. pick 없으면 `{type:'pick', targetId: HP 최고 생존자}`. `rules.ghost` && charge 1 && `chargedTurn < turnCount`: 후보 = 표식 없는 생존자; 내 killer 가 후보에 있고 `rng.chance(70)` → killer, 아니면 HP 최고. 그 외 null.
- 봇은 실명 판정 등 모든 확률을 rng 로만.

### 5.4 `server/rooms.js`
- 상수: `BOT_TURN 1000, BOT_CHAIN 650, BOT_DEFENSE 650, BOT_FF 220, AUTOPILOT 1500, OFFLINE_GRACE 3000, AFK_TURN 15000, AFK_DEFENSE 8000, FIRST_ROUND_BONUS 15000, PACE_EXTEND_MAX 2500, REMATCH_DELAY 3000`. 엔진 `TURN_TIME_MS = 45_000`, `DEFENSE_TIME_MS = 15_000`.
- 생성자 옵션 추가: `paceFactor = 1`, `rematchDelayMs = 3000`, `willMs = WILL_MS`. `botDelayMs` 가 주어지면 모든 템포 값(BOT_*, AUTOPILOT, OFFLINE_GRACE)을 그 값으로 덮는다 (기존 테스트 결정성).
- room 필드: `options {chaosEvents:true, ghostMeddle:true}`, `paceMs`, `turnTotalMs`, `phaseStartedAt`, `lastPokeAt`, `lastAutoActor`, `lastAutoTurn`, `willTimers: Map`, `series {games, wins: Map, streakId, streak}`, `lastResult {winnerId, firstOutId}`, `rematch`, `rematchTimer`. player: `afk`, `sayTokens`, `sayAt`.
- `#afterGameChange`:
  1. `events = drainEvents(game)`; `room.paceMs = paceFactor * paceMs(events)`.
  2. 유령 봇: `#runBotGhosts(room)` - 죽은 봇마다 `chooseBotGhostAction` 최대 2번 `applyAction`(GameError 무시), 생긴 이벤트는 events 뒤에 이어 붙인다.
  3. 유언장: `game.wills` 중 타이머 없는 것 - 주인이 봇/오프라인/afk>=2 이면 즉시 `resolveWillDefault` (이벤트 이어 붙임), 아니면 `setTimeout(willMs)` → 기본값 해결 + `#afterGameChange`. 해결/종료 시 타이머 정리.
  4. ended 분기: 기존 + series/lastResult/rematch 세팅, 모든 타이머(will 포함) 정리.
  5. active: 타이머 재장전(phaseSeq 바뀐 경우만, 기존), 브로드캐스트, `#maybeScheduleBot`.
- `#armTurnTimer`: `limit = pending ? (afk>=1 ? AFK_DEFENSE : defenseTimeMs) : (afk>=1 ? AFK_TURN : turnTimeMs + (turnCount <= order.length ? FIRST_ROUND_BONUS : 0))`; `room.turnTotalMs = limit`; `room.phaseStartedAt = now`; `deadline = now + limit + min(room.paceMs, PACE_EXTEND_MAX)`. 콜백에서 행동자가 사람이면 `afk++` 후 기존 pass/defend.
- `#isAuto(pl)` = `pl.isBot || !pl.connected || pl.afk >= 2`. `#maybeScheduleBot` 는 pending 여부와 무관하게 `#isAuto` 면 예약. 지연은 F12 식. 사람(자동 조종)에게도 `chooseBotAction` 사용.
- `handleAction` 성공(중복 아님) → `player.afk = 0`. `wake(room, playerId)`: afk=0, 이 사람이 actor 이고 봇 예약이 있으면 `botSeq++` + clearTimeout, `#armTurnTimer` 를 AFK 아닌 값으로 강제(15초 = AFK_TURN 사용), 브로드캐스트. `resume()` 도 afk=0.
- `gameView`: `{...publicState(...), serverNow, turnTotalMs, phaseStartedAt, fastForward}` + `players[id].auto`. `eventsFor` 는 index.js 에서.
- `say(room, playerId, phraseId)`, `poke(room, playerId)`: 4.5. `onSay` 의존성 추가.
- `setOptions(room, playerId, opts)`, `voteRematch(room, playerId, yes)`, `#checkRematch(room)` (조건: 접속 중 사람 전원 투표, 인원 >= 3, 전원 charId; 충족 시 `startAt = now + rematchDelayMs` 타이머, 만료 시 재검증 후 `#launch`), `#launch(room)` (startGame 에서 추출: `createGame(roster, rng, now, {rules: {...RULES_V3, events: options.chaosEvents, ghost: options.ghostMeddle}, firstPlayerId: players.length >= 4 ? lastResult?.firstOutId : undefined})`, rematch=null). leave/disconnect/join 시 `#checkRematch` 또는 카운트다운 취소.
- ended 처리: `series.games++`, `wins[winnerId]++`, 연승 갱신, `lastResult.firstOutId` = place 가 최대인 사람.
- `destroyRoom`: 모든 타이머(will, rematch 포함) 정리.

### 5.5 `server/index.js`
- 정화기에 `swing`. `onGameUpdate` 에서 `eventsFor`. `/api/cards` 4.4. `createApp({turnTimeMs, defenseTimeMs, paceFactor, botDelayMs, rematchDelayMs, willMs})` 를 RoomManager 로 전달. `TURN_TIME_MS` env 기본 45000.
- 소켓: `room:options`, `room:say`, `room:poke`, `room:rematch`, `game:wake` (모두 `withRoom`). `onSay: (room, msg) => io.to(room.code).emit('room:said', msg)`.

### 5.6 종료 보장 (불변식)
- 치명 불가 피해: 지진, 벼락, 유령 딱밤. 나머지는 모두 HP를 줄이기만 하거나 순차 사망.
- 필드 붕괴 60턴부터 10턴마다 +1 → 무한 루프 불가. `beginTurnLoop` guard 50 유지.
- 떠넘기기 최대 2회 → 공격 하나의 방어 창 최대 3개.
- sim 에서 미종료(stall) 0, 무승부 0 이 수용 기준.

### 5.7 테스트 (추가/수정)
`tests/engine.test.js`
- `makeGame` 기본 `rules: RULES_CLASSIC` → 기존 테스트 전부 무수정 통과 (CLASSIC 동작 보존 확인). 신규 테스트는 `makeV3()` 헬퍼(V3 규칙, 고정 덱, scriptedRng).
- 신규 (각 1개 이상): 아이템 후 공격 가능 / 두 번째 아이템 ITEM_USED / 드링크도 1장 취급 / 아이템 후 시간 초과 패스 / 폭탄 킬 후 턴 유지 / 폭탄으로 게임 종료; 과열 스케줄(라운드 3/5/7, 죽은 0번 자리 포함), 결승전 +2 1회, 노래 5+heat, 붕괴 60; 묶음 합산, MIXED_STACK, DUP_CARD, STACK_MAX, 특성 1회; 스윙 2배/명중 25(실명)/30(해킹)/50, 헛스윙 -2, 헛스윙 자멸 시 상대 승리, SWING_STACK, SWING_SAUCE; 책임 전가 재지정/되돌림(2인)/REDIRECT_ALONE/MAX/SELF, selfHit 시 흡혈·원한 없음 + 막타 귀속 = 떠넘긴 사람; 물귀신 순차(2인에서 대상 사망 시 공격자 승리, 무승부 없음); 고무장갑 압수/손패 꽉 참; 핫소스 2배·빗나감 소모·턴 종료 소멸; 접착제 방어 생략 1회·턴 시작 해제·해독제; 칼방어 정확/초과/미만; 도시락 째깍(잠든 턴 포함)/피해 시 전달/완전 방어 미전달/자업자득/사망 시 소멸/해독제 유지; 이벤트 6종 각각, 예고 순서, 가방 재충전 중복 방지; 원한 설정/복수 +2/빗나감 유지; 전리품 HAND_MAX; 독 막타 귀속; 현상금 드로우; 유령 충전 비축 불가/찜 1개 제한/HP 1 빗나감/55-45/forfeit 유령 없음/haunt 가 phaseSeq 불변; 우승 픽 1회; 유언장 eligible(범인 제외)/넘침/기본값/상속자 선사망/종료 시 폐기; place 할당(단독, 폭탄 2킬 순서, forfeit); finalTwo 1회; recap 칭호 1인 1개·중복 없음; `clash` 페이로드(직접/중첩/거울/구르기/시간초과/떠넘김); `roll` 은 chance<100 일 때만, 반타 성공/실패 모두; **eventsFor: 제3자 steal/loot/will 이벤트에 cards/card 없음, 당사자에게는 있음**.
`tests/rooms.test.js`, `tests/bot.test.js`: `RoomManager` 에 `paceFactor: 0` 전달. 추가: 아이템이 타이머 재장전 안 함, 유령 haunt 가 deadline 불변, AFK 사다리(2회 → 자동 조종), 오프라인 자기 턴 자동 진행, wake, 빨리 감기 지연 선택, 첫 라운드 보너스, 페이싱 지연 = max(템포, paceMs+250) 및 마감 연장 2500 상한, say 4번째 SLOW_DOWN, poke 10초 전/쿨다운/봇 대상 거부, rematch 만장일치 3초(주입 지연), 카운트다운 중 이탈 취소, 봇 자동 찬성, firstPlayerId(4인 이상만), series 승수, will 타이머 기본 해결, 방 옵션이 rules 로 전달.
`tests/bot.test.js`: 기존 테스트는 CLASSIC 상태로 동일 결과. 추가: V3 PREP→MAIN(아이템 쓰고 같은 턴 공격), 묶음 막타 최소 n, 정전 시 공격 우선, 휴진 시 회복 안 씀, 책임 전가 선택, 칼방어 부분집합, 유령 봇 픽/찜, **합법성 퍼즈: V3 + 이벤트 + 유령 켠 봇 게임 300판(3/4/5인) 동안 봇 행동이 GameError 로 대체(fallback)된 횟수 0, 미종료 0**.
`tests/e2e.js`: `paceFactor: 0` 전달, 새 턴 구조(아이템 후 공격), 타이머 45/15, 끊김 시나리오는 "자동 조종으로 진행" 기대.
`tests/sim.js`: 5.9.

### 5.8 문서
README "전투 규칙 (카드 방식)" 을 V3 규칙으로 재작성 (아이템 1장 + 마무리, 겹치기, 풀스윙, 받아치기, 세팅 카드, 칼방어, 도시락, 과열, 혼돈 이벤트, 원한/전리품/현상범, 유령/유언장, 타이머 45/15, 붕괴 60). `docs/BALANCE.md` 에 v3 절 (덱 83장, 최종 수치, sim 표).

### 5.9 밸런스 sim 과 튜닝 절차
`tests/sim.js` 확장:
- 인자: `npm run sim -- [n5] [nSmall] [--rules classic|v3] [--no-events] [--no-ghost] [--seed N]`. 기본 `v3`, 이벤트/유령 켬.
- 루프마다: 죽은 봇 전원 `chooseBotGhostAction`(최대 2번), 미해결 유언장 즉시 `resolveWillDefault`, 그다음 actor 행동. 봇 행동이 GameError 면 fallback 하고 `fallbacks++`.
- 출력(크기별): 캐릭터별 승률, 무승부, 미종료, fallbacks, 턴 중앙값/p90/최대, 첫 탈락 턴 중앙값, 결승(2인) 구간 길이 중앙값, 판당 평균(스윙, 떠넘기기, 칼방어, 찜, 도시락 폭발, 10+ 피해, 15+ 피해), 추정 무인 진행 시간(초) 중앙값 = Σ(각 행동 뒤 `max(BOT_TURN or BOT_CHAIN or BOT_DEFENSE, paceMs+250)`)/1000.
- `--rules classic` 출력의 승률/턴 줄은 현재 `npm run sim` 과 바이트 동일해야 한다 (추가 줄은 classic 일 때 출력하지 않음).

**목표 (기본 옵션, 5인 4000판 / 3·4인 3000판)**: 5인 중앙값 40~45턴, 4인 32~38, 3인 25~30; 5인 캐릭터별 승률 15~25%; 3인 각 25~42%; 무승부 0; 미종료 0; fallbacks 0; 첫 탈락 5인 중앙값 >= 12턴; 결승 구간 5인 중앙값 <= 12턴. `--no-events` 에서도 5인 중앙값 38~50, 승률 15~25% 유지.

**튜닝 손잡이 (이 순서로만, 한 번에 하나)**:
1. 전체 길이: `RULES_V3.maxHp` 32~40 (2씩). 3인만 짧/길면 `maxHpByCount: {3: x, 4: y, 5: z}` 를 rules 에 추가해 플레이어 수별 HP (전원 동일 HP 원칙은 유지).
2. 3인 길이 추가 조정: `HEAT.startRound` 3→4, 또는 `HEAT.every` 2→3.
3. DuLi: `BALANCE.duliHeal` 5→6 (노래는 계속 +heat).
4. SETER: `hackHitChance` 60→55 / `seterSelfHurtChance` 3→2.
5. GAMJA: `gamjaDodge` 50→45. KZM: `kzmLeechChance` 50→40. Jipper: `jipperBlindChance` 30→35.
6. 소셜 수치: `GRUDGE.revengeBonus` 2→1, `SWING.whiff` 2→3.
최종 값과 sim 표를 BALANCE.md 에 기록. 패시브 문구의 숫자도 같이 고친다.
---

## 6. 클라이언트 작업 목록 (CLIENT 레인: `public/**`)

### 6.0 마일스톤
- **C0**: 한 화면 레이아웃 + 키 기반 제자리 갱신(패널/타일) + 무대 프롬프트 + 2탭 흐름 (F13). 서버가 아직 구 상태를 보내도 동작(신규 필드는 `?? 기본값`).
- **C1**: 비트 큐 + 격돌 무대 + 다이얼 + 티커 + 타격 단계 + 스탬프 큐 (F14, F15).
- **C2**: 신규 조작: 겹치기, 풀스윙 토글, 책임 전가 대상 지정, 추천 방어, 과열/혼돈 칩, 상태 칩 (F2~F9).
- **C3**: 유령 패널(참견/픽/유언장), 말풍선/재촉, 결과 카드(시상식/한 판 더/전적), 로비 방 옵션, 자동 조종 배지/복귀 (F11, F12, F18~F20).
- **C4**: 사운드 킷, 진동, 아이템 시그니처, 꿀팁, 도움말 재작성 (F16, F17, F21).

### 6.1 파일 구성
- `public/js/main.js`: 상태 캐시, 소켓, 클릭 흐름(입력 상태 `app.sel`), 설정. 렌더는 ui.js, 연출은 stage.js 호출만.
- `public/js/ui.js`: 렌더링 전용. `renderInput(app)` (랙, 프롬프트, 타이머 텍스트, 내 바 버튼; `app.state` 기준 즉시) 와 `renderBoard(app, shown)` (상대 줄, 내 바 HP/상태, 헤더 칩; 비트가 호출) 로 분리. 로비/결과/도움말 기존 함수 유지·확장.
- `public/js/stage.js` (신규): 비트 큐, 이벤트→비트 빌더, 무대 연출, 다이얼, 스탬프 우선순위 큐, 타격 단계, 그동안 요약.
- `public/js/sound.js`: 사운드 킷 재작성 + `Haptic` + `Alert`(탭 제목) export.
- `public/js/tips.js` (신규): 꿀팁 표와 트리거.
- `public/js/net.js`: 변경 없음 (필요하면 `on` 이벤트 이름만 추가 사용).
- 모든 사용자 텍스트는 `textContent` (닉네임 XSS 방지). 이모지 금지: 아이콘은 CSS 도형/이니셜/글자.

### 6.2 한 화면 전투판 (F13)

#### 6.2.1 DOM (`#screen-battle`, 유지 id: `#turn-indicator #alive-count #turn-timer #opponents #my-panel #hand #battle-log #btn-defend #btn-take-hit #btn-cancel-target #gameover-overlay #gameover-title #gameover-sub #btn-back-lobby`)
```html
<section id="screen-battle" class="screen battle">
  <header class="battle-head">
    <div id="turn-ribbon" class="turn-ribbon"></div>          <!-- 순서 원형 칩들 -->
    <div id="turn-indicator" class="turn-indicator"></div>   <!-- '나의 턴!' / '봇 알파 차례 · 나까지 2명' -->
    <div class="battle-head-right">
      <span id="round-chip" class="chip">R1</span>
      <button id="heat-chip" class="chip heat hidden">과열 +0</button>
      <span id="alive-count" class="chip">생존 0 · 덱 0</span>
      <span id="turn-timer" class="chip timer">-</span>
      <span id="ff-chip" class="chip ff hidden">빨리 감기</span>
      <button id="btn-poke" class="btn btn-small hidden">재촉</button>
      <button id="btn-menu" class="btn btn-small">메뉴</button>  <!-- 설정/도움말/나가기 시트 -->
    </div>
  </header>
  <div id="opponents" class="opponents"></div>
  <div id="stage" class="stage">
    <div id="fuse" class="fuse"><i></i></div>
    <button id="chaos-chip" class="chaos-chip hidden"></button>
    <div id="stage-duel" class="stage-duel" aria-hidden="true"></div>
    <div id="stage-focus" class="stage-focus hidden"></div>
    <div id="stage-prompt" class="stage-prompt">
      <div id="prompt-text" class="prompt-text"></div>
      <div id="prompt-sub" class="prompt-sub"></div>
      <div id="prompt-btns" class="prompt-btns">
        <button id="btn-swing" class="btn swing-toggle hidden">풀스윙</button>
        <button id="btn-confirm-card" class="btn btn-primary hidden">쓰기</button>
        <button id="btn-suggest" class="btn hidden">추천</button>
        <button id="btn-defend" class="btn btn-primary hidden">막기</button>
        <button id="btn-take-hit" class="btn hidden">그냥 맞기</button>
        <button id="btn-cancel-target" class="btn hidden">취소</button>
      </div>
    </div>
    <div id="stage-stamp" class="stage-stamp hidden"></div>
    <button id="stage-ticker" class="stage-ticker"></button>
  </div>
  <div id="tip-bubble" class="tip-bubble hidden"><span></span><button class="btn btn-small">확인</button></div>
  <div id="react-chips" class="react-chips"></div>
  <div class="my-row">
    <div id="my-panel" class="my-panel"></div>
    <button id="btn-ability" class="pill hidden"></button>
    <button id="btn-talk" class="talk-btn">말</button>
  </div>
  <div id="hand" class="rack"></div>
  <div id="ghost-panel" class="ghost-panel hidden"></div>
  <div id="log-sheet" class="sheet hidden"><div class="sheet-head">기록<button class="btn btn-small sheet-close">닫기</button></div><div id="battle-log" class="battle-log"></div></div>
  <div id="talk-tray" class="talk-tray hidden"></div>
  <div id="gameover-overlay" class="overlay hidden"> ... 6.9 ... </div>
</section>
```
삭제: `#targeting-banner`, `#defense-bar`, `#defense-text`, `#defense-btns`, `#battle-log-wrap`(데스크톱은 `#log-sheet` 를 오른쪽 상시 패널로).

#### 6.2.2 그리드 (<= 760px)
- `#screen-battle`: `display:grid; grid-template-rows: 32px 76px minmax(150px,1fr) 52px 142px; gap:8px; height:100dvh; padding: 6px 8px calc(6px + env(safe-area-inset-bottom)); overflow:hidden`. 유령 모드에선 랙 행이 유령 패널(같은 142px).
- 상대 줄: 항상 한 줄 `grid-template-columns: repeat(var(--opp-n), minmax(0,1fr)); gap:6px`. 패널(높이 76px): 1줄 닉네임(.68rem, ellipsis, 봇은 배지 모서리 '봇' 태그) / 2줄 배지 24px(이니셜, 캐릭터 색) + HP 바 12px + '24/36' / 3줄 '패 N' + 상태 점 최대 2개(16px 원 안에 한 글자: 독/실/해/잠/접/도 + 숫자는 도시락만) + 표식(현상범 '현', 원한 대상이면 '복', 나를 노림 '노', 찜 '찜'), 넘치면 '+N'. 패널 탭(대상 지정 중 아님) → 무대 정보 카드(4초 또는 다음 탭까지): 닉네임, 캐릭터, 패시브 전문, 상태별 남은 턴 문장, 원한/현상범/유령 픽.
- 내 바 52px: 배지 34px, 닉네임, HP 바 14px(+ '빈사' 칩 HP<=5), 상태 칩 전체 라벨('독 2', '도시락 3'), 칩 '핫소스 장전', 패시브 점(탭 → 정보 카드). 오른쪽 `#btn-ability` 알약(SETER '해킹', DuLi '노래 +N', 44x40 이상, 사용 가능 시 금색 테두리, 불가 시 38% 투명) 과 `#btn-talk`(52px). 정적 패시브 문단 삭제.
- 랙 142px: 5열 x 2행, 타일 약 69x68(390px), gap 6px. 칸 = 정렬된 손패(<=9) + 마지막 '기도' 타일. 항목 > 10 이면 6열.
- 타일: 큰 값 좌상단(1.45rem/900, 타입 색) = 무기는 `me.atk[id].plain[0]`(없으면 def.atk), 방어구 def / `face`, 아이템 `face`. 우상단 `tag`. 하단 이름 .62rem 최대 2줄. 왼쪽 3px 테두리 + 타입 색 틴트(무기 빨강, 방어 파랑, 받아치기 청록, 아이템 금색). 실효 공격력이 기본값보다 크면 작은 '+N' 아래첨자와 `.boosted`(금색), 작으면 `.nerfed`(청개구리). 실명/해킹/스윙 중이면 '명중 50%' 칩.
- 정렬(클라이언트만): 무기(실효 atk 내림차순, 같은 id 인접, 동률 uid) → armor 일반(def 내림차순) → 받아치기(blame, drag, gloves) → 구르기 → 아이템 `sort` 오름차순.
- 타일 상태 클래스: `.off`(38% 투명, `aria-disabled="true"`, 탭은 읽기 전용 포커스) / `.sel`(8px 들림 + 강조 링) / `.pick`(방어 중 고를 수 있음, 파란 펄스) / `.stack`(겹치기 후보, 점선 + '+겹치기') / `.new`(직전 업데이트에 새로 들어온 uid, 금색 600ms 글로우 + 'NEW' 모서리, 내 다음 행동까지).
- 키 기반 갱신: 상대 패널 `Map(playerId→el)`, 타일 `Map(uid→el)` 로 제자리 갱신(이것으로 HP 바 transition 이 동작). FLIP: 이동 180ms, 신규 scale .6→1 200ms, 제거 fade 150ms. **항상 `state.hand` 에서 재조정, 이벤트에서 파생하지 않음**(재접속 안전).

#### 6.2.3 데스크톱 (>= 761px)
같은 DOM. 2열: 보드 | 320px `#log-sheet` 상시 표시(닫기 숨김). 상대 패널 168px 기존 느낌, 랙 한 줄 `repeat(10, minmax(0,112px))` x 132px, 타일에 desc 3줄. 클릭 로직 동일. hover 는 장식만.

#### 6.2.4 입력 상태 `app.sel`
```js
app.sel = null
  | { kind:'card', uid }                                   // 들어올림(읽기/확인 대기)
  | { kind:'attack', cardIds:[uid,...], swing:false }       // 무기 대상 지정
  | { kind:'use', uid }                                     // 대상 아이템
  | { kind:'ability' }                                      // 해킹
  | { kind:'defend', cardIds:[uid,...] }                    // 방어 선택
  | { kind:'redirect', uid }                                // 책임 전가 대상 지정
  | { kind:'haunt' }                                        // 유령 찜 대상
```
- 상태 업데이트 시: 턴/actor/pending 이 바뀌면 `attack/use/ability/defend/redirect` 는 해제. `card`(읽기)는 uid 가 손패에 남아 있으면 유지(차례 전 미리 고르기). 손패에서 사라진 uid 는 모든 선택에서 제거.

#### 6.2.5 탭 규칙과 프롬프트 표 (`#prompt-text` / `#prompt-sub` / 버튼)
| 상황 | 탭 | 프롬프트 텍스트 | 버튼 |
|---|---|---|---|
| 내 차례, 아이템 미사용, 선택 없음 | - | '내 차례! 아이템 1장 쓰고, 무기로 한 방' | - |
| 내 차례, 아이템 사용함 | - | '아이템 끝! 이제 무기 아니면 기도' | - |
| 무기 탭 | `sel=attack[uid]`, 상대 패널 펄스 | '{무기} {atk} - 누구에게?' 서브: 내역 '4x2 +과열2' / 명중률 | 풀스윙(가능 시), 취소 |
| 대상 지정 중 같은 id 무기 탭 | cardIds 토글(최대 3; 비면 취소) | '쇠파이프 x2 · 공격 10 - 누구에게?' | 같음 |
| 다른 무기 탭 | 선택 교체 | | |
| 풀스윙 토글 | `sel.swing` 토글. 3장이거나 핫소스 장전이면 버튼 숨김 | ON: '풀스윙! 공격 {swing[n-1]} · 명중 {swingChance}% · 빗나가면 내가 -2'. 대상이 `revengeFor` 면 '+2 복수' 를 덧붙임 | |
| 상대 패널 탭 (대상 지정 중) | `attack` 전송 `{cardIds or cardId, targetId, swing}` | | |
| 대상 아이템 / 해킹 탭 | `sel=use/ability` | '{카드} - 누구에게?' | 취소 |
| 비대상 아이템 / 기도 / 노래 탭 | `sel=card` 들어올림 + 포커스 카드 | 카드 설명 | '쓰기' / '기도하기' / '노래하기' (같은 타일 재탭도 전송) |
| 쓸 수 없는 타일 탭 | 읽기 포커스 | 이유: '내 차례가 아니에요' / 'HP가 가득!' / '이번 턴 아이템은 이미 썼어요' / '방어구는 맞을 때 써요' / '병원 휴진 중' / '정전이라 못 써요' | - |
| 방어 차례 | armor 타일 `.pick`, 탭 토글 | '{공격자}의 [{무기} x2] {atk}!' + 실시간 '10 - 6 = 4 피해' / '완전 방어' / '딱 맞음! 칼방어 -> 반격 2' (금색) / 물귀신 포함 시 '받을 피해 4 · 공격자도 4' / `lethal` 이면 빨간 '못 막으면 탈락!' | 추천, 막기(1장 이상), 그냥 맞기 |
| 방어 중 책임 전가 탭 | `sel=redirect`, 다른 선택 해제, 후보 패널 펄스 | '떠넘길 사람을 누르세요' (redirectTargets 빈 배열이면 '되돌려 보내기' 버튼) | 되돌려 보내기 / 취소 |
| 남이 방어 중 | - | '{A}가 {B}를 공격! {B}가 막는 중...' | - |
| 남의 차례 | - | '{닉} 차례 · 나까지 N명' (N=0 이면 '다음이 나!') | - |
| 잠듦 스킵(내 것) | - | '쿨쿨... 이번 턴은 쉬었어요' 2초 | - |
| 자동 조종 중(나) | - | '자동 조종 중' | '내가 할게요' (`game:wake`) |
| 탈락 | 유령 패널 | 6.9.1 | - |

- 추천: 클라이언트 `suggestDefense(hand, atk, perfectOn)` = 칼방어 부분집합(최소 장수) → 한 장 최소 완전 방어 → 큰 것부터 쌓기. 구르기/받아치기는 자동 선택하지 않음.
- 전송 중(`app.acting`) 버튼/타일 비활성. 에러는 토스트.
- 무대 하단 `#stage-ticker`: 최신 로그 한 줄(또는 중계 문장 6.3.4). 탭 → `#log-sheet`(70dvh, 배경 탭 닫힘).
- 헤더 `#turn-ribbon`: order 순 24px 원(이니셜, 캐릭터 색), 현재 30px + 금색 링, 나 아래 점, 죽음 40% + 사선. `#turn-indicator` 에 '나까지 N명'.
- 과열 칩 탭 → 토스트 '2바퀴마다 모든 무기 +1 (최대 +3), 둘 남으면 +2. 다음 단계: N라운드'. 혼돈 칩: '혼돈: 정전 · 방어구를 쓸 수 없다' 또는 '다음 라운드: 불금' (탭 → 전문 토스트). 칩은 무대 상단 오버레이(새 행 추가 금지).

### 6.3 비트 큐 / 격돌 무대 (F14)

#### 6.3.1 큐 규칙
- `game:update` 처리: `app.state = state` → `UI.renderInput(app)` 즉시 → `Stage.enqueue({state, events})`. 기존 `UI.playEvents` 직접 호출과 `setTimeout(showGameOver)` 삭제.
- 보드(상대 줄, 내 HP/상태, 헤더 칩, 과열 비네트)는 `app.shown` 으로만 그린다. 각 업데이트의 **마지막 비트가 `app.shown = 그 state`** 로 맞춘다(수렴 보장). 입력은 절대 `app.shown` 을 보지 않는다.
- 비트 길이 = `/api/cards.beatMs` (4.3.5) x 속도 배율. 배율: 기본 1.0, 설정 '빠르게' 0.6, 큐 적체 > 2500ms 면 x0.5(2배속), `fastForward` 면 0.4, `prefers-reduced-motion` 또는 흔들림 끔이면 0.5 + 비행/플립/흔들림/섬광 생략(무대에 정적 결과 줄 '대검 8 vs 방어 6 -> 2 피해').
- 적체 > 6000ms 또는 `document.hidden` 복귀 시 `Stage.flush()`: 남은 비트 폐기, `app.shown = app.state`, 무대 비움.
- 0ms 이벤트(turnStart, draw 등)는 병렬 연출(150~180ms)만 하고 큐를 막지 않는다.

#### 6.3.2 무대 연출 (`#stage-duel`, pointer-events none, transform/opacity 만)
- 왼쪽: 공격자 배지+닉, 무기 미니카드 84x108(이름 + 큰 atk, 묶음이면 카드 겹침 + 'x2', 태그 관통/독/흡혈/풀스윙/핫소스). 오른쪽: 대상 배지+닉, 방어 미니카드 62x84(겹침 18px, 숫자만, 이름은 아래 한 줄, 최대 3 + '+N'). 가운데 숫자 무대.
1. **attack (300ms)**: 공격자 패널(내 공격이면 내 들린 타일)에서 클론이 왼쪽 슬롯으로 날아와 150ms 에 앞면, 240ms 에 숫자 펀치 1.6→1. 대상 패널에 공격자 색 조준 링. 캡션 '{A} -> {B}'. 복수면 '복수 +2' 태그, 현상범 대상이면 '현상금!' 태그.
2. **roll (450ms)**: 96px 다이얼, 성공 호 = `chance`% (conic-gradient), 바늘 2바퀴 후 결과 각에 정지. 정지 각(결정적): `pos = (turnCount*37 + chance) % 100`, 성공이면 성공 호 안 8~92% 지점, 실패면 실패 호 안. `pos < 25` 면 경계 3~8% 지점 + '아슬아슬!'. 라벨 '실명! 명중 50%' / '해킹! 명중 60%' / '풀스윙! 명중 50%' / '반타블랙 50%'. 착지 후 '명중!'/'빗나감!'/'회피!'/'실패...'. 틱 7회(40,50,60,80,100,130,170ms 간격; 0.6배속이면 앞 4개만).
3. **hold (defendStart, 큐 시간 0)**: 무기 카드 ±2deg 흔들림, 대상 쪽 '?' 방패 펄스, 캡션 '{B} 방어 고르는 중...', 대상 배지 링이 마감까지 줄어듦. `pending.lethal` 이면 빨간 '위험!' 태그. 재접속(이벤트 없음) 시 `state.pending` 으로 hold 재구성.
4. **redirect (450ms)**: 무기 카드가 튕겨 새 대상 쪽으로, 오른쪽 슬롯 교체, 캡션 '{떠넘긴 사람}: 떠넘김!'.
5. **clash (620 + 110/장 + 반사 300)**: 방어 미니카드가 110ms 간격으로 뒤집혀 들어오며 파란 숫자가 defSum 까지 카운트업. 방어구 없으면 '맨몸' / '시간 초과' / '관통!' / '정전!' / '접착!'(directReason). 빨강 atk 와 파랑 def 가 220ms 동안 돌진해 충돌. 결과 380ms: dmg>0 → 빨강 숫자가 atk→dmg 로 줄고 파랑은 깨지며, 숫자가 피해자 배지로 날아가 착지(6.4 착지 숫자). block → 빨강 튕겨 사라짐 + 파랑 링 폭발 '완벽 방어!' (perfect 면 금색 '칼방어!' + 공격자에게 '-2' 비행). roll → 대상 배지 옆으로 구름 '구르기!'. reflected → 두 번째 숫자가 공격자에게 '-N 반사'. counter → '같이 가자!' + 같은 숫자가 공격자에게. snatch → 무기 미니카드가 방어자 패널로 '압수!'.
6. **miss (380)**: 무기가 허공을 스치고 떨어짐 '빗나감!'(스윙이면 '헛스윙!' 후 공격자에게 '-2 삐끗'). **dodge vanta (420)**: 대상 배지 200ms 검게 깜빡 '반타블랙!'.
7. 퇴장: 무대 180ms 페이드, 프롬프트/티커 복귀. hold 가 clash 없이 끝나면(종료, 이탈) 페이드아웃.

#### 6.3.3 비트 빌더 (이벤트 → 비트)
`attack`→1, `roll`→2, `defendStart`→3, `redirect`→4, `clash`(+직후 weapon damage 흡수)→5, `miss`/`dodge`→6, `damage`(그 외)→착지 숫자 260, `heal`→240, `status`→260(6.5 상태 연출), `useItem`→420/폭탄 700(6.5), `useAbility`→350, `steal`→300, `pray`→300, `pass`→150, `exhaustSkip`→450, `death`→700(6.4.4), `finalTwo`→900, `heatUp`→800 스탬프, `chaosStart`→1100 스탬프, `tickerPass`/`tickerBoom`/`loot`/`wanted`/`counter`/`perfect`/`snatch`/`hauntResult`/`willDone` → 4.3.3 표, `gameOver`→1600(6.4.4 후 결과 카드).

#### 6.3.4 중계 문장 (`#stage-ticker`) 과 그동안 요약
- clash 마다 한 줄: hit '{A} [{무기}{ xN} {atk}] -> {B} 피해 {dmg}', partial '... 방어 {defSum} · 피해 {dmg}', block '... 전부 막음!', roll '... 구르기 회피!', miss '... 빗나감!', vanta '... 반타블랙!'. 접미: '· 독!' '· 흡혈 +N' '· 반사 N' '· 같이 -N' '· 칼방어!' '· 압수!' '· 탈락!'. 아이템 '{A} [반창고] HP +4', '{A} [수면제] -> {B} 다음 턴 쉼', '{A} [폭탄] 전원 -3', '{A} [소매치기] -> {B} 한 장 슬쩍'. 기타 '{A} 기도 +2장', '{A} 시간 초과'. 닉네임 6자 초과는 말줄임.
- 그동안: `app.away` 에 내 턴 종료 후 나를 대상으로 한 damage/heal/status 를 누적. 내 `turnStart` 에서 금색 한 줄 2.2초: '그동안: 봇알파 -4 · 독 -2 · 회복 +4 -> HP 22'. 아무 일 없으면 생략.

### 6.4 타격감 · 스탬프 · 탈락/승리 (F15)

#### 6.4.1 타격 단계 (damage.amount 기준, 모든 원인)
| 단계 | 피해 | 숫자 | 흔들림 | 히트스톱 | 섬광 | 소리 | 진동(피해자 폰만) |
|---|---|---|---|---|---|---|---|
| T1 | 1-2 | 1.5rem | 패널 3px/160ms | 0 | - | hitS | - |
| T2 | 3-6 | 2.0rem | 6px/240ms | 60ms | - | hitM | 20 |
| T3 | 7-11 | 2.6rem | 9px/300ms + 보드 3px | 90ms | 패널 빨강 120ms | hitL | [40,30,40] |
| T4 | 12+ | 3.2rem 금테 | 12px/380ms + 보드 6px | 140ms | 전체 흰색 .35 80ms (500ms 내 반복 금지) | hitL+thump | [50,40,80] |
- 착지 숫자: 피해자 **배지** 위, scale 2.2→0.9→1 180ms, 유지 450ms, 24px 상승 페이드 300ms, 같은 패널 여러 개면 28px 간격으로 쌓음. 색: 무기 빨강, 독 초록, 반사/칼방어/물귀신 파랑, 폭탄/도시락 주황, 붕괴/지진/벼락 보라, 유령 라벤더, 헛스윙 회색. 회복 초록 '+N'.
- HP 바: 채움 80ms 즉시, 옅은 잔상 레이어가 220ms 머문 뒤 450ms 감소, 숫자 300ms 카운트다운(rAF). 회복은 350ms 증가 + 반짝임. HP <= 30% 1Hz 펄스 + 배지 빨간 테두리, HP <= 5 '빈사' 칩.
- 히트스톱: `#screen-battle.hitstop` (애니메이션 일시정지) + 큐도 같은 ms 대기. 보드 흔들림은 `#opponents`, `#stage` 만(랙/버튼 절대 안 흔듦).
- 흔들림 끔 / reduced-motion: 흔들림·섬광·히트스톱 없음, 숫자/잔상 바는 유지.

#### 6.4.2 스탬프 우선순위 큐 (`#stage-stamp`, 한 번에 하나, 입력 차단 안 함)
우선순위: gameOver 100 > death 90 > finalTwo 80 > chaosStart 70 > heatUp 60 > 콜아웃 50. 같거나 높은 우선순위가 오면 교체, 낮으면 대기(최대 2개, 1.5초 지나면 폐기). '내 차례!' 리본과 꿀팁은 스탬프 큐와 별개(리본은 무대 상단 띠, 팁은 랙 위).

#### 6.4.3 콜아웃 트리거 (업데이트 한 묶음에서 우선순위 순으로 최대 1개, 900ms, 회전 -4deg)
1. 한 묶음에 death 2개 이상 → '동반 탈락!'
2. 막타 귀속자의 당시 HP <= 5 → '역전타!'
3. `tickerBoom.self` → '자업자득!'
4. `damage{by:'whiff'}` 로 사망 → '삐끗사...'
5. `damage{by:'counter'}` 로 공격자 사망 → '물귀신 성공!'
6. weapon 피해 >= max(15, 12+heat) → '초대박! -N'; >= max(10, 8+heat) → '대박! -N'
7. `block` 이고 swing → '철벽!'
8. `perfect` → '칼방어!'
9. dodge(반타/구르기) 이고 atk >= 8 → '슉!'
10. `redirect` 로 HP 1등에게 넘어감 → '폭탄 돌리기!'

#### 6.4.4 탈락 / 마지막 둘 / 승리
- **death (700ms)**: 히트스톱 220ms + 보드 saturate .3 400ms, 피해자 패널 -4deg 기울고 6px 내려앉아 어두워짐, '탈락' 도장 slam(scale 2.4→1, -8deg, 220ms), '생존 N' 칩 범프. 캡션 900ms (by 별): weapon '{킬러}의 [{무기}]에 {대상} 탈락!', reflect '{대상}, 거울 방패에 자폭 탈락!', counter '{대상}, 물귀신에 끌려감!', perfect '{대상}, 칼방어에 탈락!', bomb '{킬러}의 폭탄에 {대상} 탈락!', ticker '{대상}, 도시락이 터졌다!', dot '{대상}, 독에 쓰러짐...', whiff '{대상}, 허리 삐끗 탈락...', selfHurt '{대상}, 가끔 아파서 탈락...', collapse '{대상}, 무너지는 필드에 탈락', forfeit '{대상} 도망!'. 나라면: 랙 타일이 떨어져 나감(translateY 140%, ±8deg, 30ms 간격, 400ms) → 리본 '{place}등으로 탈락 - 이제 유령!' → 유령 패널.
- **finalTwo (900ms)**: 금색 리본 '마지막 둘!' 무대 횡단, 두 결승자 금테 유지, finalTwo 소리. (드론 없음)
- **치명 경고**: 내가 방어자이고 `pending.lethal` → 프롬프트 빨간 테두리 펄스 + '못 막으면 탈락!' + 진동 80 + 심장박동 루프(70bpm→140bpm, 마감까지 선형, hold 종료 시 정지). 내 폰에서만.
- **gameOver (1600ms)**: 마지막 타격 히트스톱 350ms + 흰 섬광 .5(흔들림 끔이면 생략), 승자 배지가 무대 중앙 2.2배 + 승자 색 회전 광선(conic-gradient 6s), 제목 '승리!'(나) / '{닉네임} 승리!' / '전원 탈락 - 무승부'(방어 코드), 색종이 36개(6x10, 다섯 캐릭터 색, 1.6~2.2s 낙하, 2.5s 후 제거), fanfare. 1600ms 뒤 결과 카드(6.9).

### 6.5 아이템/카드 시그니처 (F16)
- 공통(useItem 420ms): 카드가 사용자 패널/타일에서 무대 중앙으로 날아와 뒤집힘, 이름표 '[폭탄]'.
- 폭탄(700): 착지 → 도화선 3비프 250ms → 주황 방사 섬광 + 보드 T3 흔들림 → 상대마다 '-3' 70ms 간격(order 순).
- 섬광탄: 대상 패널 흰 폭발 300ms. **대상 본인 폰**: 전체 화이트아웃(최대 .7, 120ms in / 500ms out; 흔들림 끔이면 흰 테두리만). 프롬프트 버튼을 600ms 이상 가리지 않는다. 내가 실명이면 무대 어두운 비네트.
- 소매치기: 카드 뒷면이 피해자 → 도둑 패널로 300ms, '슬쩍!'. 도둑 폰: 랙에 그 타일이 '훔침!' 금색 글로우로 등장. 피해자 폰: 토스트 '[{카드명}] 도둑맞음!' (`steal.cards` 가 있을 때만). 제3자는 카드 모름.
- 회복(반창고/구급상자): 사용자 배지에서 십자 CSS 파티클(직사각형 2개 교차, 4/9개) 상승 + '+N'.
- 핫소스: 사용자 패널에 빨간 물결 + 칩 '핫소스 장전'. 순간접착제: 대상 패널에 하늘색 끈적 테두리 '접착!' (sealed 유지 동안 `.sealed` 클래스). 수상한 도시락: 22px 원(테두리 + 숫자) 이 대상 패널에 붙음 '째깍', 유지 동안 `.has-ticker`(빨간 점선, turnsLeft <= 2 면 빠른 펄스); tickerPass 원이 날아감(350ms) '넘겼다!'; tickerBoom 방사 섬광 + '-8' + self 면 '자업자득!' 스탬프. 매 turnStart 마다 도시락이 있으면 tick 소리(남은 턴이 적을수록 높게, <=2 이중 틱).
- 책임 전가/물귀신/고무장갑: 격돌 무대 내부 연출(6.3.2).
- 기도: 사용자 패널 금빛 + 카드 뒷면 2장(300ms). 해킹: 대상 패널 초록 스캔라인 + clip-path 글리치 200ms. 노래: '랄 라 라' 글자가 DuLi 배지 위에서 통통. 이펙트 지옥: Jipper 배지 → 공격자 스파크 + '이펙트 지옥!'. 입털기: '+1 입털기'.
- 상시 상태 클래스(렌더 때 statuses 에서 파생, JS 루프 없음): `.asleep`(밝기 .7 + 'Z z z' 글자 3개 CSS 애니), `.poisoned`(HP 바 초록 사선), `.sealed`, `.has-ticker`, `.wanted`(금색 점선), `.finalist`(금테), `.dead`, `.offline`, `.auto`.
- 과열: `#screen-battle[data-heat="0".."5"]` 로 가장자리 주황 inset 비네트 단계.
- 정전 중: 무대 어두운 톤 + 방어 타일 '정전' 도장. 휴진 중: 회복 타일/노래 알약 '휴진' 도장. 청개구리: 무기 타일 숫자 `.nerfed/.boosted`.

### 6.6 사운드 킷 / 진동 / 알림 (F17)
- 그래프: 모든 voice → master gain 0.8 → DynamicsCompressor(threshold -18, ratio 6, attack .003, release .12) → destination. 1초 화이트노이즈 버퍼 공유(BiquadFilter). voice 최대 8(오래된 것 정지). cue 별 gain <= 0.1. cue 마다 ±4% 디튠(장식 난수 허용).
- `document` 첫 `pointerdown` 에서 `Sound.unlock()` (새로고침 후 바로 전투여도 소리).
- cue 26개 (이름 = `Sound.play` 인자): `click, cardLift, cardPlay, draw, hitS, hitM, hitL, block, perfect, mirror, whiff, evade, rollTick, rollWin, rollFail, heal, status, bomb, tick, boom, steal, myTurn, defendAlert, heartbeat, death, finalTwo, win, lose, chaos, heat, stamp, ghost, poke, award`. (정확한 합성: 원 제안 표 그대로; 신규 chaos = 톱니 220→660→220 2회, heat = 톱니 110→440 .4s + 사각 55→220, stamp = 삼각 300→150 .08s, ghost = 디튠 사인 700→350 .25s 2개, poke = 880Hz 사각 2번, award = 삼각 짧은 1음, tick = 사인 900Hz 25ms, boom = 톱니 120→30 .45s + 사각 60→20)
- `Haptic.pulse(pattern)`: `navigator.vibrate` 존재 + 설정 `cf_vibe` 켜짐일 때만. 사용처: 내 차례 40, 내가 방어 [60,40,60], 재촉 받음 [60,40,60], 치명 경고 80, 내 탈락 200, 타격 단계(6.4.1), 유령 충전 30.
- `Alert`: 내 차례/내 방어일 때 `document.hidden` 이면 `document.title = '[내 차례] CHAOS FIELD'` / `'[막아!] CHAOS FIELD'`, visible 되면 복구.
- 차례 리본: 내 turnStart → 금색 '내 차례!' 띠가 무대를 700ms 가로지름(pointer-events none, 입력 지연 없음) + 내 바 1초 글로우 + myTurn + 진동. 내가 방어자 → 빨강 '막아!' 500ms + defendAlert.
- 생각 중 점: `state.actorId` 패널에 점 3개 통통.
- **도화선** `#fuse` (무대 상단 4px): 새 `turnDeadline` 마다 `width = remaining/turnTotalMs` 설정 후 남은 ms 동안 0% 로 linear transition (스타일 1회 쓰기). remaining = `turnDeadline - (Date.now() + clockOffset)`, `clockOffset = serverNow - Date.now()` (업데이트마다 갱신). 10초 초과 금색, 이하 빨강 펄스. 5초 이하 && 내 결정이면 초당 tick + 내 바 2px 넛지, 0에 timeUp(= whiff cue 재사용). `#turn-timer` 숫자는 내 결정일 때만 표시, 250ms 마다 갱신.

### 6.7 한마디 / 재촉 (F18)
- `#btn-talk` → `#talk-tray`(하단 고정, max-height 46dvh, 2열 44px 버튼, 문구 0~11). 탭 → `room:say`, `SLOW_DOWN` 이면 토스트. 트레이는 선택 즉시/바깥 탭 시 닫힘, 내 차례에 랙을 가리지 않도록 열려 있어도 랙 탭은 통과(트레이 닫기 후 처리).
- 로비 하단과 결과 카드에도 '말' 버튼.
- `room:said` → 말풍선: 화자 패널(전투)/로비 목록 항목(`data-player-id`)/결과 행 위에 `position:fixed`, 화면 안으로 클램프, 화자당 1개(교체), 2.4초, 흰 바탕 검은 글씨 + CSS 꼬리. 설정 '말풍선 보기' 끔이면 남의 말풍선/재촉 무시.
- 재촉: `#btn-poke` 는 actor 가 나 아닌 접속 중 사람(auto 아님)이고 `Date.now()+offset - phaseStartedAt >= 10000` 일 때 표시. 받으면(targetId===나) 진동 + poke 소리 + 내 바 흔들림 + 말풍선 '빨리빨리'.
- 반응 칩 `#react-chips` (내 바 위, 4초, 최대 2개, 탭 → say): 내가 무기 피해 → [2 두고 보자, 1 아 왜 나만 때려]; 내가 완전 방어 → [4 어림없지]; 내 공격 빗나감 → [8 손이 미끄러졌어]; 내가 막타 → [11 잘 가].

### 6.8 첫 판 꿀팁 (F21, `tips.js`)
- localStorage: `cf_tips`(본 id 배열), `cf_games`(끝난 판 수), `cf_tips_on`(기본 '1').
- 첫 판 브리핑(cf_games == 0, 첫 active 업데이트): 비차단 카드 5초 '1 무기로 때린다  2 방어구로 막는다  3 끝까지 살아남는다'.
- 팁: 랙 위 금테 알약, [확인], 6초 자동 숨김, 한 번에 1개, 대기 최대 2, 빨리 감기/정보 카드 열림 중 보류.

| id | 트리거 | 문구 |
|---|---|---|
| turn | 내 첫 turnStart | 무기를 누르고, 때릴 상대를 누르면 공격! |
| item | 아이템 든 첫 내 턴 (turn 이후) | 아이템은 한 턴에 1장. 쓰고 나서 공격도 돼요 |
| stack | 같은 무기 2장 이상 든 첫 내 턴 | 같은 무기는 겹쳐 낼 수 있어요. 두 장 = 두 배! |
| swing | 무기 대상 지정 첫 진입 | 풀스윙: 2배로 세게, 대신 반은 빗나가요 |
| defend | 첫 방어 차례 | 방어구를 골라 [막기]. 숫자만큼 덜 아파요 |
| react | 받아치기 카드 든 첫 방어 | 책임 전가로 남에게 떠넘길 수 있어요 |
| noarmor | defendStart 없이 첫 피격 | 방어구가 없으면 그대로 맞아요 |
| pray | 무기 없는 첫 내 턴 | 무기가 없으면 [기도]로 카드 2장! |
| heat | 첫 heatUp | 필드 과열! 이제 모든 무기가 더 아파요 |
| chaos | 첫 chaosForecast | 다음 라운드에 필드 규칙이 바뀌어요. 위 칩을 눌러 보세요 |
| ticker | 내가 도시락을 처음 받음 | 도시락은 무기로 피해를 주면 넘어가요. 서둘러요! |
| grudge | 처음 '복수' 표식 생김 | 나를 때린 사람에게 되갚으면 +2! |
| wanted | 처음 현상범 등장 | 현상범을 때리면 카드 1장 보너스 |
| status-blind/hacked/dot/exhaust/sealed | 각 첫 부여(나) | 실명: 내 공격이 절반은 빗나가요 / 해킹: 내 공격 명중률 60% / 독: 내 턴마다 HP -2. 해독제로 풀어요 / 수면: 다음 내 턴을 쉬어요 / 접착: 다음 공격은 못 막아요 |
| dead | 내 사망 | 탈락해도 끝이 아니에요! 유산을 남기고 유령으로 참견해요 |
- 설정: '도움말 풍선' 체크, '도움말 다시 보기' 버튼(cf_tips 비움). `gameOver` 에 `cf_games++`.

### 6.9 유령 패널 / 결과 카드 / 로비 (F11, F19, F20)

#### 6.9.1 `#ghost-panel` (내가 죽고 게임 진행 중, 랙 자리 142px)
- 유언장이 내 것이면 최우선: 제목 '유언장 - 남은 손패 N장을 누구에게?', 남은 시간 바(deadline), eligible 생존자마다 56px 전체 폭 버튼(배지 + 닉 + HP). 범인은 비활성 + '범인'. 탭 → `will`. 끝나면(willDone/종료) 아래 화면으로.
- 기본: 제목 '유령 모드' + 칩 '혼 충전됨' / '혼 충전 중 - 내 자리 차례가 지나가면 충전'. 버튼 `#btn-haunt` '참견하기 · 딱밤 55% / 떡고물 45%' (충전 없음/전원 표식이면 비활성, `rules.ghost` 끔이면 숨김) → `sel=haunt`, 표식 없는 생존 패널 펄스 → 탭 → `haunt`. 줄 '우승 픽': 생존자 버튼들 → `pick`, 고른 뒤 '픽: 닉네임 (변경 불가)'.
- 다른 사람 화면: 죽은 패널에 '픽: 닉', 유언장 작성 중이면 '유언장 쓰는 중...' 칩, 찜 대상 패널에 '찜' 점.

#### 6.9.2 결과 카드 (`#gameover-overlay .overlay-card`, max-height 88dvh, 내부 스크롤)
```html
<div id="gameover-title"></div><div id="gameover-sub"></div>   <!-- sub = recap.summary -->
<div id="recap" class="recap"></div>                            <!-- 순위 행 -->
<div id="recap-hl" class="recap-hl"></div>                      <!-- 명장면 최대 3줄 -->
<div id="rematch-row" class="rematch-row"></div>
<div id="series-line" class="series-line"></div>
<div class="gameover-btns"><button id="btn-rematch" class="btn btn-primary">한 판 더</button>
  <button id="btn-go-talk" class="btn">말</button><button id="btn-back-lobby" class="btn btn-ghost">로비로</button></div>
```
- 순위 행(`.recap-row`, 약 52px, grid `30px 34px 1fr auto`, `data-player-id`): '1위', 이니셜 배지(캐릭터 색), 닉네임, 칭호 금색 알약 + detail, 작은 수치 '딜 34 · 막음 12 · 2킬', 죽은 사람은 '막타: 닉'. 꼴찌부터 우승자 순으로 180ms 간격 등장(award 소리), reduced-motion 이면 즉시. 390x700 에서 5행 + 버튼이 보이게.
- 한 판 더: `room:rematch {yes:!voted}`, 투표 후 라벨 '취소'. `#rematch-row` = 방 플레이어 배지(투표/봇이면 캐릭터 색 링 점등) + '한 판 더 2/3', `startAt` 이면 '3초 뒤 시작!' 카운트다운. 로비로 = `{yes:false}` 후 로비.
- 전적 줄: '오늘의 전적 · 철수 2승 · 영희 1승 · 철수 2연승 중'.
- 새 게임 `game:update(active)` 수신 시 결과 카드 즉시 닫고 `app.sel`/큐 초기화 (기존 버그 수정).

#### 6.9.3 로비
- 방 옵션 패널(로비 오른쪽 캐릭터 상세 위): '혼돈 이벤트' / '유령 참견' 토글. 방장만 조작(`room:options`), 나머지는 상태 텍스트('혼돈 이벤트 켜짐').
- 플레이어 항목 `data-player-id`, 승수 배지 'N승', 패널 제목 '오늘 N판째'.
- 설정 모달 행: 사운드 / 화면 흔들림 / 진동(`cf_vibe`) / 말풍선 보기(`cf_bubble`) / 연출 속도(보통·빠르게, `cf_speed`) / 도움말 풍선(`cf_tips_on`) + 도움말 다시 보기.
- 도움말 모달 규칙 목록을 V3 로 재작성(서버 README 와 같은 내용, 짧게), 혼돈 이벤트 목록은 `/api/cards.events` 로 생성.

### 6.10 CSS 요점 (`style.css`)
- 삭제: `.hand` 가로 스크롤, `.defense-bar`, `.targeting-banner`, 모바일 `.card` 덮어쓰기.
- 추가: `.battle` 그리드, `.opponents/.pp` 컴팩트, `.my-row/.my-panel/.pill/.talk-btn`, `.rack/.tile(.off .sel .pick .stack .new .boosted .nerfed)`, `.stage/.stage-duel/.mini-card/.duel-num.atk/.def/.stage-focus/.stage-prompt/.stage-stamp/.stage-ticker/.fuse/.chaos-chip`, `.dial/.needle(--end-deg)`, `.sheet`, `.ghost-panel`, `.talk-tray/.bubble/.react-chips`, `.tip-bubble/.brief-card`, `.recap/.recap-row/.recap-title/.recap-hl/.rematch-row/.series-line`, 상태 클래스(6.5), `[data-heat]` 비네트, `.hitstop`, 키프레임(fly-in, flip, punch, collide-l/r, shatter, bounce-off, aim-ring, wobble, shake-var(--shake-px), ring-burst, stamp-slam, ko-tilt, confetti, rays, ribbon-sweep, zzz, scan, glitch, whiteout, ticker-pulse, recap-in).
- transform/opacity 만 애니메이션, 무대 내 동시 애니 노드 약 12개 이하, 무대 안 backdrop-filter 금지.
- 터치 목표 최소 44x40. hover 는 데스크톱 장식만.
- `@media (prefers-reduced-motion: reduce)`: 모든 키프레임 duration 0.01ms, 비트 배율 0.5(6.3.1).
- `@media (max-height: 600px)`: 상대 줄 64px, 무대 min 120px, 랙 행 62px.

---

## 7. 수용 기준 (통합 담당 체크리스트)

### 7.1 자동 테스트
- [ ] `npm test` 전부 통과 (기존 테스트는 CLASSIC 으로 무수정 통과 + 5.7 신규).
- [ ] `npm run test:e2e` 통과 (paceFactor 0).
- [ ] `npm run sim -- --rules classic` 의 승률/턴 줄 = `tests/fixtures/sim-classic.txt` (현재 코드 출력) 바이트 동일.
- [ ] `npm run sim` (V3 기본): 5인 중앙값 40~45, 4인 32~38, 3인 25~30; 5인 전 캐릭터 15~25%; 3인 각 25~42%; 무승부 0; 미종료 0; fallbacks 0; 첫 탈락 5인 중앙값 >= 12; 결승 구간 5인 중앙값 <= 12.
- [ ] `npm run sim -- --no-events` 5인 중앙값 38~50, 승률 15~25%. `--no-ghost` 도 미종료 0.
- [ ] 봇 합법성 퍼즈(5.7) fallbacks 0.
- [ ] `eventsFor` 테스트: 제3자에게 steal/loot/willDone 카드 정보 없음.
- [ ] 이모지 검사 결과 0줄 (이모지 금지): `node -e "const fs=require('fs'),path=require('path');const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);for(const f of [...walk('public'),...walk('server')])fs.readFileSync(f,'utf8').split('\\n').forEach((l,i)=>{if(/\\p{Extended_Pictographic}/u.test(l))console.log(f+':'+(i+1))})"`
- [ ] `package.json` dependencies 변경 없음, 외부 URL 로드 없음.

### 7.2 브라우저 (헤드리스 또는 실기기, 390x844 와 1280x800, 봇전 5인)
- [ ] 390x844: 스크롤 없음(`document.scrollingElement.scrollHeight <= innerHeight`), 랙 10칸 전부 보임, 상대 4명이 한 줄. 390x664 에서도 랙 하단이 화면 안.
- [ ] 무기 탭 → 대상 탭으로 공격, 같은 이름 무기 2장 탭 시 'x2' 와 합산 공격력 표시, 풀스윙 토글 시 명중률/공격력 문구.
- [ ] 아이템 사용 후 같은 턴에 공격 가능, 두 번째 아이템 타일은 이유 문구와 함께 비활성.
- [ ] 방어 차례: 프롬프트가 무대 안에 뜨고 상대 줄/랙 위치가 1px 도 안 움직임(전후 `getBoundingClientRect` 비교). 추천/막기/그냥 맞기 동작, 책임 전가 → 대상 지정 동작.
- [ ] 공격마다 무대에 격돌 연출, HP 바가 숫자 착지 후 감소(먼저 줄지 않음), 잔상 바 보임.
- [ ] 확률 판정 다이얼의 성공 호 크기 = 서버 chance.
- [ ] 과열 칩/혼돈 칩 표시와 예고, 무기 타일 숫자 = `me.atk[id].plain[0]`.
- [ ] 내가 죽으면 유언장 시트 → 유령 패널, 찜/픽 동작, 다른 화면에 '찜'/'픽' 표시.
- [ ] 말 버튼 → 말풍선이 화자 패널 위에 표시, 4번 연타 시 '잠깐, 숨 좀 돌리고'.
- [ ] 결과 카드: 순위/칭호/명장면/전적, 한 판 더 → 3초 후 새 게임, 결과 카드가 남지 않음.
- [ ] 1280x800: 2열(보드 | 기록), 랙 한 줄 10칸, 모든 조작 클릭으로 가능, hover 없이도 정보 확인 가능.
- [ ] `prefers-reduced-motion` 에뮬레이션: 흔들림/섬광/비행 없음, 게임 진행 정상.
- [ ] 탭을 숨겼다가 복귀하면 즉시 최신 상태(flush), 재접속(새로고침) 시 방어 대기 hold 가 복원.
- [ ] 연결 끊긴 사람의 턴은 약 3초 후 자동 진행, 다시 붙으면 '자동' 배지 사라짐. 2번 시간 초과 시 '자동 조종 중' + '내가 할게요'.
- [ ] 사람이 모두 죽은 봇전: '빨리 감기' 칩, 몇 초 안에 결과.
- [ ] 콘솔 에러 0.

---

## 8. 제외한 것

| 대상 | 이유 |
|---|---|
| party-bot-personas (봇 성격 4종, 봇 입담, 봇 전용 문구 13~15, 봇 재촉) | 오너가 명시적으로 제외. 몰매(dogpile) 문제는 F2 분산 타게팅이 대신 해결 |
| chaos-legend-cards (N빵 계산서, 인생역전 복권, 밥상 뒤엎기, 랜덤박스) | 오너가 명시적으로 제외. 의존하던 swap 상태, 주사위 연출, '인생역전!' 콜아웃도 만들지 않음 |
| 혼돈 이벤트 '손패 돌리기' | 쌓아 둔 손패를 잃는 박탈감, 단독으로 게임을 늘림 (심사 2/3 제외 권고) |
| 혼돈 이벤트 '두 탕 뛰기' | 아이템+마무리 구조 위에 세 번째 턴 예외 + 타이머 경로 추가 |
| depth-loot 의 '막타 후 한 번 더 행동' | 아이템+공격, 겹치기, 스윙 위에 추가 턴은 눈덩이(KZM 25% 상한). 막타 보상은 전리품으로 흡수 |
| depth-loot 의 '덱에서 2장 드로우' | 전리품(피해자 손패 2장)과 중복 보상 |
| feel-last-stand 결승 드론 루프 | 같은 방 친구들에게 거슬림. 결승 스탬프/금테만 |
| feel-synth-kit 의 40여 개 cue 중 나머지 | 폰 스피커로 구분 불가. 26개로 축소 |
| feel-item-signatures 의 드링크 연사/해독제 팝/독 물방울/수면제 개별 연출 | 우선순위 낮은 폴리시. 공통 비트 + 상태 클래스로 대체 |
| pace-recap-strip 의 별도 `recap` 이벤트, 2줄 스트립, 공격선 | `clash` 이벤트와 무대가 같은 정보를 이미 전달 (연출 주인 1개 원칙). 그동안 요약만 유지 |
| pace-now-bar 의 별도 44px 행, 별도 시간 바 | 무대 프롬프트와 도화선이 대체 (390px 공간) |
| pace-hand-dock 의 별도 레이아웃 | F13 랙에 병합 (추천, NEW, 미리 고르기, 패시브 칩 흡수) |
| depth-heat / chaos-overheat 의 독자 과열 일정 | F2 하나로 병합 (결승전 +2 와 노래 +heat 흡수) |
| feel-fate-roll 의 650ms 다이얼, chaos 스윙 미터 | 450ms 공용 다이얼 하나로 |
| 물귀신 동시 사망/무승부 처리(settleDeaths) | 순차 피해 원칙으로 무승부 자체가 불가능 |
| 맞춤 자유 채팅 | 괴롭힘/XSS 표면. 고정 문구만 |
