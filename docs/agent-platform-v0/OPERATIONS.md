# Agent Platform v0 운영 (초안)

- 상태: 초안(2026-10-15). 운영 한도와 pilot project는 사용자 Manual Test 뒤 함께 정한다(AP-D007,
  AP-T19).
- 운영 배포, service 재시작, data migration은 각각 사용자 승인이 필요하다.

## 켜기와 끄기

Agent Platform은 기본으로 꺼져 있다. 켜려면 Naru 환경에 다음을 둔다.

| 변수                            | 뜻                                                                                                                  | 기본값 |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------ |
| `NARU_AGENT_PLATFORM`           | `1`이면 켠다                                                                                                        | `0`    |
| `NARU_CLAUDE_AGENT_SDK_PATH`    | 사용자가 설치한 Claude Agent SDK의 `sdk.mjs`(AP-D012). 관리형 Claude에 필요                                         | 없음   |
| `NARU_AGENT_HOLD_IDLE_MS`       | 사람 hold를 입력이 없을 때 자동 반환하는 시간                                                                       | 30분   |
| `NARU_AGENT_HOLD_DISCONNECT_MS` | controller 기기가 없을 때 hold를 반환하기까지의 유예                                                                | 5분    |
| `NARU_AGENT_STALL_MINUTES`      | 맡긴 일이 진행 없이 이만큼 서 있으면 오케스트레이터를 깨우고, 그만큼 더 지나면 사람에게 알린다(AP-D034). 0이면 끈다 | 10분   |

- 끄기: `NARU_AGENT_PLATFORM=0`으로 재시작한다.
  - v20 table과 기록은 그대로 남는다. 기존 project, 작업공간, TUI는 영향을 받지 않는다.
  - 관리형 에이전트가 쓰던 접힌 Pane은 작업공간에 남을 수 있다. 끈 상태에서의 동작은 아직 확인하지
    않았다. 필요하면 사람이 닫는다.
- 첫 시작: v20 migration이 자동 backup 뒤 실행된다(기존 migration backup 계약). 운영 DB에서는 data
  migration 승인 경계다.

## 런타임과 모델

- Claude: 역할별 `claude-opus-5-5`. 사용자 로그인(keychain)을 쓴다.
  - 사용자 settings(`~/.claude`)도 불러온다. 개인 skill, plugin, 권한 허용 규칙, hook이 에이전트에도
    적용된다. Naru 주입 설정(model, Naru 도구 허용, bridge hook)이 우선한다(AP-D020). 권한 모드는 Naru가
    정하지 않고 사용자 자신의 모드를 따른다(AP-D023).
- Codex: 역할별 `gpt-6-astra`. reasoning은 Host profile `codex-main`의 설정(xhigh)을 따른다.
- 모델 표는 코드 상수다(`CLAUDE_AGENT_MODELS`, `CODEX_AGENT_MODELS`). 운영 값은 AP-T19에서 정한다.

## 자율 진행과 사람의 개입

- wakeup: 에이전트마다 한 번에 turn 하나다.
  - 최소 간격 5초, 시간당 60 turn
  - 완료 보고가 없으면 30분 뒤 같은 묶음을 다시 보낸다.
  - 사람 hold 중에는 쌓아 두었다가, 반환할 때 한 번에 보낸다.
- 도구 승인(AP-D017, AP-D023): 에이전트는 사용자 자신의 권한 모드(평소 auto)로 일한다. 그 모드가 묻는
  것만 관제실의 "나를 기다리는 것"이나 그 에이전트 대화에 승인 요청으로 온다. 런타임이 제안하면 "이
  세션에서는 항상 허용"을 고를 수 있다. 개인·project `.claude/settings.json`의 허용 규칙도 그대로 쓴다.
- 통합(AP-D019): `merge_task`는 작업마다 merge commit을 만든다. 충돌하면 되돌리고 거부한다. push는 하지
  않는다.
- 사람 채널:
  - Handoff는 "나를 기다리는 것"과 Web Push(ID만)로 알린다.
  - 승인 대기는 "나를 기다리는 것"과 기존 "입력 필요" 알림으로 알린다. 알림을 누르면 그 에이전트
    대화가 열린다(AP-D021).

## 관찰과 기록

- 구조화 로그 event
  - `agent.tool.failed`: 예상하지 못한 tool 실패. tool 이름과 오류 종류만 남긴다.
  - push 관련: `push.delivered`, `push.suppressed`(사유 `active_client`)
- 원문 기록(AP-D002): 사용자 지시, TUI prompt, 위임, Handoff 결정, 에이전트가 공유 프로세스에 보낸 입력.
  대화 transcript와 terminal 출력은 Naru에 저장하지 않는다. 런타임의 이력에서 다시 읽는다.
- 사람이 terminal에 친 키와 secure input은 어디에도 기록하지 않는다(AP-D003).

## 브라우저 Pane의 미리보기 (AP-D054)

브라우저 Pane과 [여기서 보기]는 Gateway가 미리보기 port를 열고 Naru가 그 출처를 알아야 동작한다. 없으면 Pane은
이유와 새 탭 링크만 보인다. 켜는 것은 운영 변경이고 각 단계가 plan digest 승인 대상이다.

1. Gateway를 `previewPorts`를 아는 artifact로 올린다(Gateway만 재시작, WV0-D014). 먼저 하지 않으면 이전
   Gateway가 새 config를 거부한다.
2. Gateway가 있는 instance의 private intent에 port를 넣고 reconfigure한다(Gateway만 재시작).
   - 그 instance의 Naru: 최상위 `previewPorts`. 이때는 Naru도 재시작한다.
   - 다른 instance의 Naru(테스트 앱): `additionalGatewayApps[]`의 `previewPorts`.
3. 다른 instance의 Naru는 그 instance의 `externalGateway.previewPorts`에 같은 port를 넣고 reconfigure한다
   (Naru만 재시작). Naru 코드가 이전이면 upgrade도 필요하고, DB v27 migration이 자동 backup 뒤 적용된다.

- port 수가 동시에 열 수 있는 서로 다른 주소의 수다. 테스트 앱은 4개로 시작한다. 프로젝트가 많은 운영에서는 50개
  안팎까지 연다(Naru 하나에 64개까지). listener 50개는 Gateway 메모리를 약 27MB 더 쓴다.
- port는 canonical listener와 같은 사설 주소에 열린다. DNS, certificate, VPN과 source policy는 바꾸지 않는다.
- 끄려면 필드를 지우고 같은 순서로 reconfigure한다. 브라우저 Pane은 남고 새 탭 링크만 보인다.
- 다른 프로세스가 미리보기 port를 잡고 있으면 Gateway는 Naru로 들어오는 길은 유지한 채 not ready로 답하고
  15초마다 다시 연다. doctor가 Gateway readiness 실패로 보고한다.

## 장애 대응

| 증상                            | 확인                                                          | 조치                                                                 |
| ------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------- |
| 에이전트가 `확인 필요`(unknown) | Naru 재시작 뒤 유예 안에 runner가 돌아오지 않음(AP-T10)       | 대화 `⋯` 메뉴에서 `다시 실행`. 대화는 런타임 ID로 이어진다           |
| 에이전트가 `실패`               | 실행하지 못함(Host 한도, 실행 파일). `agent.tool.failed` 로그 | 원인을 고친 뒤 `다시 실행`                                           |
| 진행이 멈춤                     | "나를 기다리는 것"의 승인, Handoff, 사람 hold                 | 답하거나 반환한다. hold는 idle·연결 끊김 시간이 지나면 자동 반환된다 |
| `돌려주기`가 끝나지 않음        | 진행 중 turn이 승인 등을 기다림(writer 전환은 turn 경계에서)  | 승인에 답하면 turn이 끝나고 반환된다                                 |
| 공유 프로세스가 `확인 필요`     | 재시작 때 Host session을 찾지 못함                            | 필요하면 에이전트가 다시 시작한다                                    |
| 웹 빌드 뒤 화면이 옛 버전       | 서버가 시작할 때 asset 목록을 읽음                            | Naru 재시작. PWA는 `지금 업데이트`                                   |
| 미리보기에 "연결이 끝났습니다"  | Gateway 재시작이나 로그아웃으로 미리보기 session이 끝남       | Pane의 새로 고침. 새 ticket으로 다시 들어간다                        |
| 미리보기에 "다른 주소로 바뀜"   | 자리가 다른 주소로 넘어갔거나 Naru가 재시작함                 | Pane의 새로 고침. 40초 안에 화면이 스스로 다시 열기도 한다           |
| "미리보기 자리가 모두 사용 중"  | 서로 다른 주소를 port 수만큼 보고 있음                        | 안 보는 브라우저 Pane을 닫는다. 2분 뒤 그 자리가 빈다                |
| 미리보기에 "응답하지 않습니다"  | 대상 서버가 꺼졌거나 다른 port로 뜸                           | 서버를 켜고 새로 고침                                                |

## 정리할 것

- 실제 모델 검증이 남긴 것(사용자 확인 뒤 정리):
  - Claude transcript: `~/.claude/projects/`의 검증 workspace 경로들
  - 검증 run 디렉터리: `~/coding/experiments/naru-agent-spikes/`
