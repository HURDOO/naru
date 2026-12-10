# AP-T17 검증: 에이전트 웹 화면과 secure input

- 날짜: 2026-10-15. 환경: macOS arm64, Node 24.19(LTS), 격리 DurableSession Host, 임시 디렉터리.
- 실행 방법: `pnpm build`(web은 `NARU_APP_BASE_PATH=/`) 뒤 UI sandbox를 띄운다.

  ```sh
  node --import tsx tests/spikes/agent-platform/ui-sandbox.ts
  ```

  - sandbox 구성: 빌드한 Naru 서버와 web, 격리 Host, 임시 project, 가짜 runtime이다.
  - 가짜 runtime: 같은 export를 가진 SDK stand-in, `SessionStart` hook을 부르는 Claude TUI stand-in,
    `apps/server/test/fake-codex.ts`를 쓴다. 모델과 계정은 쓰지 않는다.
  - SDK stand-in은 에이전트 자신의 Naru MCP capability로 실제 경로를 탄다. turn에 다음 단어가 있으면
    해당 동작을 한다.
    - `PLAN`: 의도 계약 제안, 계획, 의존 관계가 있는 작업 3개, Run과 진행 보고
    - `DEMO`: 공유 프로세스와 직접 테스트 요청
    - `APPROVE`: 도구 승인 요청
  - 비밀번호는 실행할 때마다 새로 만든 테스트 값이다. 종료(SIGTERM)하면 임시 디렉터리를 지운다.

- 브라우저:
  - 1440px와 768px, 동적 resize는 Chrome에서 확인했다.
  - Chrome 창은 500px보다 좁아지지 않는다. 그래서 360px은 저장소의 Playwright Chromium으로 확인했다
    (360×740, touch, mobile).
  - 서버는 iframe 삽입을 거부한다. 이 설정은 바꾸지 않았다.
- 운영 instance와 사용자 세션은 건드리지 않았다.

## 결과

| 항목                                                                           | 근거                                     | 상태     |
| ------------------------------------------------------------------------------ | ---------------------------------------- | -------- |
| 전체 현황: 프로젝트별 작업·결정 대기·에이전트 수, Main Orchestrator 시작·대화  | 1440, 768, 360 화면                      | **PASS** |
| Main Orchestrator에게 지시만 보내기(project 없는 agent scope)                  | 1440 화면, 기록 응답                     | **PASS** |
| 프로젝트 지시 원문 기록과 최근 지시 표시                                       | 1440 화면                                | **PASS** |
| Project Orchestrator 시작, Chat 개입, `PLAN` turn이 MCP로 계획·작업 생성       | 1440 화면, 이벤트                        | **PASS** |
| 의도 계약 제안 표시와 승인(키보드 Enter), 승인 뒤 현재 계약으로 표시           | 1440 화면, `agent-platform-http.test.ts` | **PASS** |
| 의도 계약 승인은 사람 기기 lease 없이 거부(409)                                | `agent-platform-http.test.ts`            | **PASS** |
| 작업 그래프: 의존 단계별 배치, 선행 작업 표시                                  | 1440, 768, 360 화면, `agent-task-graph`  | **PASS** |
| 작업 노드: Run(시도·상태·진행 요약), 리뷰, 산출물, 병합 조건                   | 화면, `agent-platform-http.test.ts`      | **PASS** |
| Agent Panel 활동 탭: 이벤트, 관련 작업 이름, 관계                              | 1440, 360 화면, `agent-events.test.ts`   | **PASS** |
| 대화·활동 탭의 방향키 이동과 focus 표시                                        | Chrome 키보드                            | **PASS** |
| Claude 작업자: Chat 개입, turn, 도구 승인 요청 표시                            | 1440, 768, 360 화면                      | **PASS** |
| Codex 작업자 생성과 Chat 개입, turn 전달(202, 가짜 Codex가 turn 수신)          | Playwright 1440                          | **PASS** |
| Inbox 직접 테스트 요청 열기, 선택지와 결정                                     | 360 화면(이전 1440 키보드 확인)          | **PASS** |
| 공유 프로세스: 개입하면 작업공간 터미널이 열리고, 반환하면 에이전트에게 돌아감 | 360 Playwright                           | **PASS** |
| 768px: 목록과 상세를 위아래로 배치, polling 중 상세 scroll 유지                | Chrome(scrollTop 150 → 10초 뒤 150)      | **PASS** |
| 360px: 목록과 상세를 전환(`← 목록`), 모든 화면에서 가로 넘침 0px               | Playwright 10개 화면                     | **PASS** |
| 키보드: 새 control 모두 Tab으로 이동하고 2px focus outline을 표시              | Playwright Tab 40회 기록                 | **PASS** |
| 기록 전환 시 상세 scroll을 맨 위로 되돌림                                      | 화면                                     | **PASS** |
| 실제 Codex·Claude 모델의 이력이 대화 탭에 그려짐                               | 단위 테스트(`agent-history.test.ts`)만   | 미검증   |

- 가짜 Codex는 turn을 item 없이 기록한다. 그래서 Codex 작업자의 대화 탭은 비어 있다. 실제 Codex 이력의
  item 형태(`userMessage`, `agentMessage`, `commandExecution`, `mcpToolCall`)는 단위 테스트로만
  확인했다. 실제 모델 인수(AP-T18)에서 화면으로 확인한다.

## secure input(AP-D003, AP-T12)

| 항목                                                                                | 근거                                    | 상태     |
| ----------------------------------------------------------------------------------- | --------------------------------------- | -------- |
| shell Pane에만 `비밀 입력`이 보인다. Claude·Codex Pane과 observer일 때는 없다       | 화면                                    | **PASS** |
| 마우스로 열고 보내면 실제 zsh `read -s` 프롬프트에 값이 들어간다                    | 셸 비교 결과 일치                       | **PASS** |
| 키보드만으로 연다(Shift+Tab → 도구 모음 → Enter). 값은 화면에 나오지 않는다         | 셸 SHA-256 앞 12자리가 로컬 계산과 일치 | **PASS** |
| 보내면 입력란을 닫고 terminal로 focus를 돌린다. Escape는 보내지 않고 닫는다         | 화면, focus 확인                        | **PASS** |
| browser `localStorage`·`sessionStorage`에 값이 없다                                 | 저장소 검사                             | **PASS** |
| 격리 sandbox의 Naru DB, Host 상태, 서버 로그, 가짜 runtime 로그 어디에도 값이 없다  | sandbox 디렉터리 전체 검색 결과 0건     | **PASS** |
| `terminal.input` frame에 `secure: true`가 붙고, 일반 입력에는 붙지 않는다           | `terminal-connection.test.ts`           | **PASS** |
| 360px에서 에이전트 공유 프로세스를 개입한 뒤 열린다. password 입력란에 focus가 간다 | Playwright 360                          | **PASS** |

- 같은 시험의 일반 입력으로 친 명령줄(fixture 값 포함)은 terminal에 보인다. 그래서 디스크 검색은 화면에
  나오지 않은 두 번째 fixture 값으로 했다.
- Host 입력 중복 제거 fingerprint는 process마다 만든 key의 HMAC-SHA-256으로 바꿨다. 이전에는 salt 없는
  SHA-256을 메모리에 60초 두었다(V10 후속). 중복 제거 동작은 기존 Host 테스트로 확인했다.
- 한계: 프로그램이 직접 출력하는 값은 secure input으로도 숨길 수 없다. 입력란 아래 안내문에 그렇게
  적었다.

## 남은 일

- Home의 리소스 사용량과 최근 성과 요약은 아직 수집하지 않는다. 화면에 그렇게 표시한다(AP-T19에서
  범위를 정한다).
- `콘솔 보기`·`TUI 보기`는 지금 연 프로젝트의 작업공간에서 Pane을 찾는다. 그래서 Main Orchestrator의
  Pane이 다른 프로젝트에 있으면 열지 못한다. 이것은 코드로 확인한 한계이고, 화면으로 시험하지 않았다.
- 웹 빌드를 바꾸면 Naru 서버를 다시 시작해야 새 asset을 제공한다. 이것은 기존 동작이다. sandbox도
  재시작해야 한다.

# AP-T20 검증: 에이전트 화면 재설계 (AP-D022)

- 날짜: 2026-10-16. 환경은 위와 같다(격리 Host, 임시 디렉터리, 가짜 runtime). 운영 instance와 사용자
  세션은 건드리지 않았다.
- sandbox의 SDK stand-in을 `ui-sandbox-sdk.mjs`로 옮기고 넓혔다.
  - Claude session과 같은 모양의 이력을 만든다: 생각, 도구 호출과 결과, markdown 답.
  - 모든 동작은 에이전트 자신의 Naru MCP capability로 한다. 메인 오케스트레이터는 `@project`로 언급된
    project의 오케스트레이터를 띄우고 `PLAN`을 위임한다. 프로젝트 오케스트레이터는 의도 계약, 계획,
    작업자 둘과 리뷰어 하나, 의존 관계가 있는 작업 넷을 만들고 작업자에게 위임한다. 작업자는 편집,
    명령 승인 요청(`APPROVE`), 결정 요청(`ASK`)을 한다.
- 브라우저: 저장소의 Playwright Chromium(1440×900, 768×1024 touch, 360×740 touch, 동적 resize).

| 항목                                                                                    | 근거                                                                           | 상태     |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------- |
| 관제실 입력창에서 목표를 보내면 메인 → 프로젝트 오케스트레이터 → 작업자로 팀이 만들어짐 | 1440 화면: project 둘의 그래프, 승인 2, 결정 2, 의도 계약 2                    | **PASS** |
| 작업 흐름 그래프: 단계, 곡선 연결선(진행 중 연결선 움직임), 담당, 나를 기다림 표시      | 1440·768 관제실과 흐름 화면                                                    | **PASS** |
| 나를 기다리는 것: 승인을 그 자리에서 답함, 결정·의도 계약은 시트에서 답함               | 1440 화면(선택지로 결정 → 카드 사라짐), 키보드로 시트 열기·Esc 닫기·focus 복귀 | **PASS** |
| 대화: 요청 말풍선(오케스트레이터 이름, 원본 지시), 답은 글, 도구·생각은 접힌 회색 줄    | 1440·768·360 화면, `agent-conversation.test.ts`                                | **PASS** |
| 대화 안의 승인과, 직접 써서 이어받기(구분선, 내 말풍선, 답, 돌려주기)                   | 1440 화면: 승인 → 보내기 → hold와 turn                                         | **PASS** |
| 작업 맥락: 맡은 작업, 진행 단계, 완료 조건, 산출물, 리뷰와 병합 조건, 프로세스, 동료    | 1440 화면, 768은 버튼으로 여는 겹침 패널                                       | **PASS** |
| 흐름: 선택한 작업의 기록·산출물·병합 조건, 휴대폰은 단계 목록과 아래 시트               | 1440·768·360 화면                                                              | **PASS** |
| 타임라인: turn, 사람 hold, 질문, 병합                                                   | 1440 화면, `agent-model.test.ts`                                               | **PASS** |
| 가로 스크롤 없음, 콘솔 오류 없음                                                        | 1440·1024·768·600·360·1280×640 resize, 모든 화면에서 0                         | **PASS** |
| 키보드와 focus 표시                                                                     | Tab 이동마다 2px outline, 메뉴 화살표 이동, 시트 focus                         | **PASS** |
| 실제 Claude·Codex 이력이 같은 모양으로 그려짐                                           | 이력 모양은 SDK 타입과 Codex 생성 타입으로 맞춤, 단위 테스트                   | 미검증   |

- 고친 것(검증 중 발견):
  - 칩을 누르면 focus가 칩으로 가서 입력이 칩에 들어감. 칩이 focus를 가져가지 않게 하고, caret을 commit
    직후에 놓는다.
  - list reset이 component 여백을 덮음(`:where()`로 바꿈). 접힌 줄의 음수 margin 때문에 글자가 잘림.
  - project가 여럿이면 작업자 번호가 겹침. 목록에 project 이름을 붙인다.
  - 768px 대화 머리말 제목이 사라짐. 휴대폰 흐름 그래프가 한 단계만 보임(단계 목록으로 바꿈).
  - 승인을 기다리는 turn에 "일하는 중 · N초"가 보임. "승인을 기다리는 중"으로 바꿈.
- 남은 것: 실제 모델 이력으로 그려지는지는 테스트 앱(naru-next)에서 사용자가 확인한다.

# AP-T22 1단계 검증: 위쪽 메뉴, 작업공간 세로 목록, 쓰는 사람 표시 (AP-D027~D031)

- 날짜: 2026-10-16. 격리 sandbox(`ui-sandbox.ts`, 임시 Host·DB, 가짜 runtime). 운영 instance와 테스트
  앱(naru-next)은 건드리지 않았다.
- sandbox는 공백이 없는 경로의 Node 24로 띄운다. Claude stand-in의 shebang이 `process.execPath`라서, 경로에
  공백이 있으면(`Application Support` 아래 Node) 에이전트 runner가 `CLAUDE_AUTH_REQUIRED`로 실패한다.
- 브라우저: 저장소의 Playwright Chromium(1440×900, 768×1024, 360×740). 검사 script는 `test-results/ap-t22/`
  (git 밖)에 두었다.

| 항목                                                                                      | 근거                                                                  | 상태     |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | -------- |
| v21 마이그레이션: 보이던 배치는 "내 배치", "기본"은 빈 자리와 함께, Pane·legacy 그대로    | `workspace-views.test.ts`(v20 DB에서 올림, 공유 프로세스 터미널 제외) | **PASS** |
| 작업공간 만들기·저장·삭제, 작업공간별 version 충돌, 32개 제한, 잘못된 배치 거부           | `workspace-views.test.ts`, `app.test.ts`(lease·CSRF 거부 포함)        | **PASS** |
| 작업공간 안에서 새 Pane: 빈 자리 채우기, 옆에 나누기, 빈 작업공간                         | 같은 테스트, 1440 화면 "Claude 시작"                                  | **PASS** |
| Pane 끄기가 모든 작업공간에서 그 Pane을 뺌, 작업공간 삭제는 Pane을 끄지 않음              | 같은 테스트                                                           | **PASS** |
| 이름 바꾸기와 원래 이름으로, board의 `paneNames`, 관제실에 바꾼 이름                      | 테스트, 1440 화면(관제실의 에이전트 이름)                             | **PASS** |
| 처음 화면은 관제실, 메뉴 셋, rail 없음, 휴대폰에서도 세 항목                              | 1440·768·360 화면                                                     | **PASS** |
| 세로 목록: 작업공간 추가 → 이름 → ＋로 넣기 → 끌어 놓기 → 완료, 다시 읽어도 유지          | 1440 화면 흐름 10단계                                                 | **PASS** |
| 에이전트 Pane이 목록에 `에이전트`로 보이고, 머리줄에서 끼어들기 → `나 · 끼어든 중` → 놓기 | 1440 화면, 관제실 목표로 만든 팀                                      | **PASS** |
| 768px은 목록이 서랍, 360px은 목록부터 보이고 칩으로 Pane과 빈 자리를 고름                 | 768·360 화면                                                          | **PASS** |
| 가로 스크롤 없음, page error 없음, Tab 이동마다 focus outline                             | 1440·768·360                                                          | **PASS** |
| 새 화면이 없는 server(agent API 없음)의 가로 탭 화면                                      | `pnpm test:e2e` 29개 중 27 통과, 실패 2개는 아래                      | **PASS** |

- e2e 실패 2개는 이번 변경과 관계없는 기존 불안정으로 확인했다.
  - `terminal-stability` "same-runtime reconnect": 단독 재실행 2회 모두 통과.
  - `mobile-output-copy` "touch로 출력 복사": 변경 전 코드(`ce237a6`, 이후 커밋은 문서뿐)에서도 4회 중 3회
    실패한다(clipboard에 앞 시험의 값이 남음).
- 고친 것(검증 중 발견):
  - 768px에서 목록이 Pane 폭을 줄여 머리줄과 제목이 깨짐 → 601~1100px은 목록을 서랍으로 연다.
  - 집중 보기와 휴대폰에서 빈 자리(예: Claude 자리)를 고를 수 없음 → 칩에 빈 자리를 넣었다.
  - 관제실의 "메인 오케스트레이터 · …"와 프로젝트 오케스트레이터 칩이 이름을 고정 문구로 씀 → 바꾼 이름을
    쓰게 했다.
- 하지 않은 것(1단계 범위 밖이거나 남은 것):
  - 대화를 에이전트 Pane으로 옮기기, 맡긴 일 작업공간(2단계).
  - 내 Pane에 대한 에이전트의 쓰기 요청과 허락(AP-D030). 에이전트가 사람 Pane에 쓰는 MCP 경로가 아직 없다.
    hold 중 거부된 시도를 요청으로 보여 주는 것도 남았다.
  - 편집 화면의 배치 틀(1·2·3·4칸) 고르기. 지금은 끌어 놓기와 경계 끌기로 배치한다.
  - 머리줄 제목을 두 번 눌러 이름 바꾸기. ⋯ 메뉴의 이름 바꾸기만 있다.

# AP-D033 검증: 꺼진 에이전트 정리

- 날짜: 2026-10-16. 격리 sandbox와 Playwright Chromium 1440.
- 단위·route 테스트:
  - `agent-platform-core.test.ts`: 실행 중인 에이전트가 섞이면 아무것도 바꾸지 않음, 에이전트 actor 거부, 같은
    요청 재시도는 한 번만 적용, 목록에서 빠짐, 지시 기록 유지, 위임·실행·hold 거부.
  - `agent-platform-http.test.ts`: lease 없으면 거부, Pane 제거, board `retiredAgents`, 실행 중이면 409.
  - `agent-model.test.ts`: 정리 대상 고르기, 정리 뒤에도 번호 유지.
- 화면: 관제실에서 목표로 팀을 만든 뒤 리뷰어와 작업자 2를 대화 메뉴로 정지 → "꺼진 에이전트 정리 2" → 시트에서
  작업자 2 체크를 뺌 → "1개 정리" → 리뷰어만 관제실 목록과 작업공간 목록에서 사라지고, 작업자 2는 남아 이름이
  그대로다. page error 없음.
- 한계: 휴대폰 관제실에는 에이전트 목록이 없어 정리 버튼도 없다. 1440·768에서 쓴다.

# AP-D034 검증: 멈춘 일 알아차리기, 맡긴 일 카드, 위임 확인

- 날짜: 2026-10-16. 격리 sandbox(`SANDBOX_STALL_MINUTES=1`, 임시 Host·DB, 가짜 runtime)와 Playwright
  Chromium. 운영 instance와 테스트 앱은 건드리지 않았다. 검사 script는 `.local/ap-t22/`(git 밖)의 `jobs.mjs`,
  `jobs-finished.mjs`, `pane-menu.mjs`다.
- sandbox stand-in에 목표 낱말을 더했다(`ui-sandbox-sdk.mjs`):
  - `QUIET`: 묻지 않는 작업자. 팀이 멈출 수 있다.
  - `LIVE`: 도구 호출 하나를 stream으로 보내고 45초 머문다.
  - `MISDELEGATE`: 리뷰를 task scope로 리뷰어에게 보낸다.
  - `FINISH`: 작업을 모두 끝낸다.

| 항목                                                                                            | 근거                                                    | 상태     |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------- | -------- |
| scope와 다른 `delegate` 인자 거부, 사람이 끈 에이전트에게 위임 거부                             | `agent-platform-hitl.test.ts`                           | **PASS** |
| 잘못 보낸 리뷰가 리뷰어에게도 작업자에게도 가지 않음                                            | 1440 화면 흐름(`MISDELEGATE`, 에이전트별 지시 기록)     | **PASS** |
| 오케스트레이터가 사람이 프로젝트 에이전트에게 직접 한 말을 읽음                                 | `agent-platform-hitl.test.ts`                           | **PASS** |
| 작은 이벤트로 프로젝트 오케스트레이터를 깨우지 않음, 자기 등록은 깨움                           | `agent-platform-hitl.test.ts`, `agent-platform-wakeups` | **PASS** |
| 재시작 뒤와 지시할 때 꺼진 에이전트 다시 실행(10분에 한 번), 사람이 끈·잡은 에이전트는 그대로   | `agent-platform-hitl.test.ts`                           | **PASS** |
| 멈춤: 오케스트레이터 먼저, 그다음 사람, 진행하면 사라짐, 확인시키기 뒤 다시 오케스트레이터      | `agent-platform-hitl.test.ts`, `agent-platform-http`    | **PASS** |
| 사람이 기다리는 것이 있거나 일하는 중이면 멈춤으로 보지 않음, 원인 고르기                       | `agent-platform-hitl.test.ts`                           | **PASS** |
| 멈춘 팀이 관제실 "진행 멈춤"과 카드 배너에 원인·경과("2분째 그대로")와 함께 보임                | 1440 화면(`QUIET`, 의도 계약 승인 뒤 약 3분)            | **PASS** |
| 카드의 "오케스트레이터에게 확인시키기" 뒤 배너가 사라짐                                         | 1440 화면                                               | **PASS** |
| 기기 알림: 프로젝트마다 하나, 잘못된 payload 무시, 누르면 관제실(`NARU_PUSH_STALL`·`naruStall`) | `pwa-build.test.ts`                                     | **PASS** |
| 맡긴 일 카드: 큰 그림 단계, "작업 4개 중 1개 완료", 의존 순서 번호, "2·3번이 끝나면 시작합니다" | 1440 화면, `jobs-model.test.ts`                         | **PASS** |
| "지금" 줄과 에이전트 목록에 실행 중인 도구("Edit · src/session.ts")                             | 1440 화면(`LIVE`), Claude·Codex 변환은 hitl 테스트      | **PASS** |
| 끝난 일은 접혀 있고, 펼치면 단계가 모두 완료, 목표를 두 번 쓰지 않음                            | 1440 화면(`FINISH`)                                     | **PASS** |
| 에이전트 Pane 메뉴에 "Pane 끄기" 없음(내 Pane에는 있음), API도 409                              | 1440 화면, `agent-platform-http.test.ts`                | **PASS** |
| 768px, 360px(휴대폰은 지금 하는 일만, "나눈 일 4개 모두 보기"), 360×520 동적 viewport           | 화면, 가로 넘침 검사                                    | **PASS** |
| Tab으로 작업 줄에 닿고 focus outline이 보이며 Enter로 흐름 화면을 염                            | 1440 화면                                               | **PASS** |
| page error 없음, lint, typecheck, format, vitest 전체(1037)                                     | 명령 결과                                               | **PASS** |
| 기존 화면                                                                                       | `pnpm test:e2e` 29개 중 27 통과, 실패 2개는 아래        | **PASS** |

- e2e 실패 2개는 AP-T22 1단계 때와 같은 기존 불안정이다. `terminal-stability`는 단독 재실행에서 통과했고,
  `mobile-output-copy`는 변경 전 코드에서도 실패한다.
- 고친 것(검증 중 발견):
  - "확인시키기"를 눌러도 배너가 남음: 사람에게 알린 기록이 하나라도 있으면 사람 단계로 봤다. 가장 새 기록이
    단계를 정하게 고쳤다.
  - "1분째 그대로"처럼 경과가 짧게 나옴: 마지막 이벤트(멈춤 기록, 상태 보고 포함)부터 셌다. 마지막 진행부터
    세고, board가 `lastProgressAt`을 주어 화면이 계속 센다.
  - 360px에서 단계 줄이 5px 넘침: 단계가 줄어들지 못했다.
  - 기다리는 작업의 "작업" 칸이 진행 중처럼 파랬음, 의존 번호가 "3·2번"으로 나옴.
- 확인하지 못한 것:
  - 실제 Claude·Codex에서 "지금" 줄: stand-in stream과 변환 단위 테스트로만 확인했다.
  - 실제 기기의 멈춤 알림: service worker 단위 테스트로만 확인했다.
  - 실제 모델 오케스트레이터가 지침대로 한국어로 답하고 `project.stalled`에 움직이는지: 테스트 앱에서 본다
    (MANUAL_TESTS 12).
- 테스트 앱 적용 뒤(build `naru-next-edc95b4`, DB v22, doctor 25/25): 재시작 직전 떠 있던 에이전트 6개를 Naru가
  다시 실행했다. 그중 리뷰어 하나는 3초 만에 끝나 `failed`가 됐다.
  - 원인: 한 번도 차례를 받지 않은 에이전트였다. Claude는 대화에 ID를 먼저 붙이고 첫 차례에야 저장한다. 그래서
    저장된 대화가 없는 ID를 이어 띄우려다 Claude가 바로 끝났다. SDK `getSessionMessages`로 확인하니 그 ID는
    메시지 0개, 살아 있는 리뷰어는 1개 이상이었다.
  - 고침: Claude runner는 이어 띄우기 전에 그 대화에 저장된 메시지가 있는지 보고, 없으면 새 대화로 시작한다
    (`resumableRef`). 읽기에 실패하면 전처럼 이어 띄운다. `agent-runtime-claude-runner.test.ts`.
  - 이 수정은 다음 테스트 앱 업그레이드에 들어간다.

# AP-D035 검증: 결정을 내 말풍선으로

- 격리된 UI sandbox(stand-in Claude)에서 `@sample PLAN …`을 맡겨, 의도 계약과 작업자의 질문(`ASK`)이 오게 했다.
  브라우저 스크립트는 git에 넣지 않는 `.local/ap-t22/decisions.mjs`다.

| 항목                                                                                                | 근거                                                        | 상태     |
| --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------- |
| 의도 계약 승인 뒤 프로젝트 오케스트레이터 대화에 "나 · 의도 계약 v1 승인" · "이 계약으로 진행"      | 1440 화면, `agent-platform-http.test.ts`                    | **PASS** |
| 대화의 질문 카드에서 답하면 "나 · 질문에 답함" 말풍선(답 원문, "선택 · 설정 안에", 답한 질문)       | 1440 화면, `agent-conversation.test.ts`                     | **PASS** |
| 말풍선은 질문 뒤에 오고, "여기부터 내가 직접 대화 중" 줄을 만들지 않음                              | 1440 화면                                                   | **PASS** |
| 질문 카드가 "답했습니다. 내 답은 아래에 있습니다."로 바뀜                                           | 1440 화면, `agent-conversation.test.ts`                     | **PASS** |
| 다른 에이전트의 질문에 한 답, 열린 질문은 그 에이전트의 결정이 아님. 같은 wakeup이 두 번 와도 한 번 | `agent-platform-http.test.ts`, `agent-conversation.test.ts` | **PASS** |
| 768px, 360px, 360×520 동적 viewport에서 가로 넘침 없음                                              | 화면, 가로 넘침 검사                                        | **PASS** |
| Tab으로 "답한 질문"에 닿고 focus outline이 보이며 Enter로 펼침                                      | 1440 화면                                                   | **PASS** |
| page error 없음, lint, typecheck, format, vitest 전체(1039)                                         | 명령 결과                                                   | **PASS** |

- e2e(`pnpm test:e2e`)는 에이전트 대화를 다루지 않아 이번에는 돌리지 않았다.
- 확인하지 못한 것: 실제 Claude·Codex 대화에서의 모습. 대화 구성은 두 런타임이 같은 wakeup 문장을 쓰므로 같은
  길을 지나지만, 실제 런타임 이력에서는 테스트 앱에서 본다.

# AP-D036 검증: 맡긴 일 완료하기와 다시 열기

- 격리된 UI sandbox에서 `@sample PLAN FINISH …`로 작업이 모두 끝난 일을 만들었다. 사람이 작업자 1에게 지시를 하나
  보내 저장된 대화가 있게 한 뒤 완료하고, 다시 열었다. 스크립트는 `.local/ap-t22/complete.mjs`다.
- sandbox stand-in은 이제 대화를 세션마다 임시 디렉터리에 저장한다. 그래서 다시 띄운 에이전트가 Claude처럼 자기
  대화를 이어 간다(`ui-sandbox-sdk.mjs`).

| 항목                                                                                                                 | 근거                                          | 상태     |
| -------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | -------- |
| 작업이 모두 끝나면 받은함 "완료 확인"과 카드 배너, 큰 그림의 "완료"가 현재 단계                                      | 1440 화면, `agent-model`·`jobs-model` 테스트  | **PASS** |
| 완료 확인 창에 작업자 1·2와 리뷰어 1, 오케스트레이터는 없음. 완료 뒤 결과 창                                         | 1440·360 화면                                 | **PASS** |
| 완료하면 작업자·리뷰어가 board에서 빠지고 오케스트레이터는 남음, Pane 지움                                           | board 읽기, `agent-platform-jobs`·http 테스트 | **PASS** |
| 다른 일을 맡은 에이전트, 사람이 잡은 에이전트, 차례 중인 에이전트, 체크를 뺀 에이전트는 남음                         | `agent-platform-jobs.test.ts`                 | **PASS** |
| 열린 작업이 있으면 완료 거부, 다시 완료 거부, 재시도는 같은 결과                                                     | `agent-platform-jobs.test.ts`                 | **PASS** |
| 완료와 그 뒤 runtime의 멈춤 보고가 오케스트레이터를 깨우지 않음                                                      | `agent-platform-jobs.test.ts`                 | **PASS** |
| 병합되고 깨끗한 워크트리·브랜치는 지우고 project 연결을 품. 변경, 병합 뒤 커밋, 실행 중 Pane, 프로세스가 있으면 남김 | `agent-platform-workspace.test.ts`(실제 git)  | **PASS** |
| 다시 열기: 말이 원문 그대로 같은 일의 2라운드로 보이고, 단계는 "계획"                                                | 1440·360 화면, `jobs-model` 테스트            | **PASS** |
| 다시 열면 정리한 세 에이전트가 다시 뜨고, 작업자 1의 대화에 완료 전에 사람이 한 말이 남음(resume)                    | 1440 화면, board·history 읽기                 | **PASS** |
| 라운드의 위임과 작업이 같은 일에 묶이고 라운드 지시는 따로 맡긴 일이 되지 않음                                       | `agent-platform-jobs.test.ts`                 | **PASS** |
| Tab으로 "다시 열기"에 닿고 focus outline, Enter로 창이 열림                                                          | 1440 화면                                     | **PASS** |
| 768px, 360px, 360×520에서 가로 넘침 없음(완료 확인 창 포함)                                                          | 화면, 가로 넘침 검사                          | **PASS** |
| page error 없음, lint, typecheck, format, vitest 전체(1048), DB migration 목록(v23)                                  | 명령 결과                                     | **PASS** |

- 고친 것(검증 중 발견): 정리할 에이전트를 먼저 멈추면 런타임의 멈춤 보고가 정리 기록보다 먼저 와서 오케스트레이터를
  깨웠다. 정리를 먼저 기록하고, 정리된 에이전트의 상태 보고는 wakeup에서 뺐다. 모든 프로젝트에 기본 Pane 기록이
  있어 워크트리가 늘 "쓰는 중"으로 보였다. 실행 중인 Pane만 세게 고쳤다.
- e2e(`pnpm test:e2e`)는 에이전트 화면을 다루지 않아 돌리지 않았다.
- 확인하지 못한 것: 실제 Claude·Codex의 resume(stand-in과 단위 테스트로만 확인), 실제 저장소에서 병합된 워크트리
  정리, 실제 오케스트레이터가 라운드 지시를 같은 일로 다루는지(MANUAL_TESTS 13).

# AP-D037 검증: 이벤트 범위와 오케스트레이터 하나

- 테스트 앱 진단은 결정 기록에 있다. 대화 기록에서 Naru 깨우기 메시지의 이벤트 번호만 셌고 대화 내용은 보지 않았다.

| 항목                                                                                                              | 근거                                                     | 상태     |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------- |
| 프로젝트 오케스트레이터는 전체 목표, 메인에게 한 말, 메인 상태, 다른 프로젝트, 작업자에게 한 말로 깨지 않음       | `agent-platform-wakeups.test.ts`                         | **PASS** |
| 프로젝트 오케스트레이터는 메인의 위임과 사람의 프로젝트 지시로 깸                                                 | `agent-platform-wakeups.test.ts`                         | **PASS** |
| 메인은 프로젝트 작업, 작업자 질문, 작업자 실패로 깨지 않고 전체 목표와 프로젝트 오케스트레이터의 상태 모름으로 깸 | `agent-platform-wakeups.test.ts`                         | **PASS** |
| 재시작 뒤 다시 보낸 묶음만 `resent`이고 깨우기 메시지에 안내가 붙음                                               | `agent-platform-wakeups.test.ts`                         | **PASS** |
| 메인은 오케스트레이터가 있는 프로젝트에 둘째를 만들 수 없고, 없는 프로젝트에는 만듦                               | `agent-platform-core.test.ts`                            | **PASS** |
| 관제실에 맡긴 전체 목표의 이벤트가 메인 대화 하나에만 감                                                          | sandbox(`.local/ap-t22/routing.mjs`), stand-in 대화 기록 | **PASS** |
| 오케스트레이터 둘이면 이름에 번호("sample 오케스트레이터 1·2"), 카드는 일한 오케스트레이터                        | sandbox 1440 화면, `agent-model.test.ts`                 | **PASS** |
| lint, typecheck, format, vitest 전체(1050)                                                                        | 명령 결과                                                | **PASS** |

- 확인하지 못한 것: 실제 모델 오케스트레이터가 새 지침대로 전체 지시를 규칙으로만 다루는지. 테스트 앱에서 본다.

# AP-D038 검증: 주 오케스트레이터 하나에게만 보내기

| 항목                                                                                                 | 근거                                                    | 상태      |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | --------- |
| 오케스트레이터가 둘이면 계획 소유자, 없으면 먼저 만든 것이 주                                        | `agent-platform-wakeups.test.ts`, `agent-model.test.ts` | **PASS**  |
| 프로젝트 지시와 작업자 실패는 주만 깨우고, 지시 받는 쪽도 주 하나                                    | `agent-platform-wakeups.test.ts`                        | **PASS**  |
| 둘째는 이름으로 온 지시에 깨고, `get_delegated_work`에는 이름으로 온 것만 있음                       | `agent-platform-wakeups.test.ts`                        | **PASS**  |
| sandbox: 사람이 둘째를 만들어도 카드는 "sample 오케스트레이터 1"(계획 소유자)                        | sandbox(`.local/ap-t22/routing.mjs`) 1440 화면          | **PASS**  |
| sandbox: 둘째가 있는 동안 맡긴 새 일은 첫째가 계획하고, 둘째의 대화에는 자기 등록 깨우기 하나만 있음 | stand-in 대화 기록(이벤트 번호만 셈)                    | **PASS**  |
| lint, typecheck, format, vitest 전체(1053)                                                           | 명령 결과                                               | 아래 참고 |

- vitest 전체: 1051개 중 1050개 통과. `ops/workstation/distribution/independent-runtimes.test.ts`의 한 테스트가
  전체 실행 때 5초 제한을 넘었다. 이 변경과 관계없는 배포 도구 테스트이고, 그 파일만 다시 실행하면 11개 모두 통과한다.

# AP-D039 검증: 에이전트 Pane의 대화와 TUI 전환

sandbox(stand-in Claude SDK와 stand-in Claude TUI)에서 `.local/ap-t22/agent-pane.mjs`, `agent-pane-live.mjs`로
확인했다.

| 항목                                                                                                                        | 근거                       | 상태      |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------- | --------- |
| 작업자 Pane이 콘솔이 아닌 대화(말풍선, 접힌 도구 줄, 질문 카드, 입력창)로 열리고 "대화"가 눌려 있음                         | 1440 화면                  | **PASS**  |
| 대화 아래의 터미널은 `inert`라 focus와 입력을 받지 않음                                                                     | DOM 확인                   | **PASS**  |
| "TUI"를 누르면 같은 Pane에서 Claude TUI로 이어받고(runner 멈춤 → resume) TUI가 보임                                         | 1440 화면, 터미널 출력     | **PASS**  |
| 일하는 중이면 "멈추고 TUI로"를 먼저 묻고, 취소하면 대화에 남고, 고르면 차례를 멈추고 TUI로 감                               | 1440 화면                  | **PASS**  |
| "대화"로 돌아오면 "내가 직접 대화 중"으로 이어 가고, 보낸 말이 말풍선으로 보임                                              | 1440 화면                  | **PASS**  |
| 에이전트 메뉴의 "실행 콘솔 보기"로 콘솔을 보고, "대화"로 돌아옴                                                             | 1440 화면                  | **PASS**  |
| Tab으로 "대화"에서 "TUI"로 가고 focus 테두리가 보임                                                                         | 키보드                     | **PASS**  |
| "놓기"로 오케스트레이터에게 돌려주면 입력창이 "보내면 이어받습니다"로 바뀜                                                  | 1440 화면                  | **PASS**  |
| 다른 Pane과 함께 있는 작업공간에서도 에이전트 Pane만 대화로 보이고 터미널 표시는 숨김                                       | 1440 분할 화면             | **PASS**  |
| 768 분할(Pane 약 165px)과 360·360×520에서 대화와 머리줄이 넘치지 않음                                                       | 768, 360 화면              | **PASS**  |
| `paneView` 규칙(Claude는 runner·TUI, Codex는 고른 것, 콘솔은 runner에서만)                                                  | `agent-pane-views.test.ts` | **PASS**  |
| lint, typecheck, format, vitest 전체                                                                                        | 명령 결과                  | **PASS**  |
| e2e 전체: 27 통과, 2 실패(같은 runtime 다시 연결, 터치 복사). 바꾸기 전 커밋도 전체 실행에서 같은 둘(과 하나 더)이 실패한다 | `pnpm test:e2e`            | 기존 실패 |

- 처음 실행에서 TUI로 바꾼 뒤 끝난 runner의 "중지되었습니다" 화면이 남는 것을 찾아 고쳤다(새 runtime에 다시 붙기).
- 다시 붙기를 모든 터미널 Pane에 두었더니 e2e "같은 runtime 다시 연결"이 단독 실행에서도 실패했다. 연결이 끊길 때
  잠깐 끝난 것으로 보이는 순간에 다시 붙어서였다. 다시 붙기는 Naru가 새 runtime을 띄우는 에이전트 Pane에만 두었고,
  그 뒤 단독 실행은 통과한다.
- 확인하지 못한 것: 실제 Claude Code TUI로의 전환은 테스트 앱에서 본다.

# AP-D040 검증: 큰 대화 기록도 읽기

| 항목                                                                                                                                          | 근거                                  | 상태     |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------- |
| 스크린샷(2MB)이 든 Claude 기록을 실제 runner 프로세스로 읽으면 바이트 없이 오고, 통로가 끊기지 않음                                           | `agent-runtime-supervisor.test.ts`    | **PASS** |
| 같은 테스트가 고치기 전 코드에서는 15초 뒤 "The runtime did not answer."로 실패(테스트 앱 증상과 같음)                                        | 고치기 전 코드로 실행                 | **PASS** |
| Claude 한 쪽은 512KB 안에서 끊기고 다음 쪽은 그 뒤부터, 끝까지 빠짐없이 읽힘. 답 텍스트는 줄이지 않음                                         | `agent-runtime-claude-runner.test.ts` | **PASS** |
| Codex 큰 turn 둘은 한 쪽에 같이 오지 않고, diff는 그대로, 스크린샷은 바이트 없이, turn이 빠지지 않음                                          | `agent-runtime-codex.test.ts`         | **PASS** |
| 같은 Codex 테스트가 다시 요청하지 않는 코드에서는 turn 하나가 빠져 실패                                                                       | 다시 요청을 뺀 코드로 실행            | **PASS** |
| 이미지 블록, 도구 출력 8,000자, 한 말·도구 입력·diff 보존, 혼자 큰 항목 줄이기, 한도 넘는 쪽은 오류                                           | `agent-runtime-history-page.test.ts`  | **PASS** |
| 테스트 앱 blog의 실제 기록(크기만 셈): 작업자 3 가장 큰 쪽 1,502KB → 226KB, 리뷰어 3,289KB → 171KB, 오케스트레이터 750KB → 127KB, 넘치는 쪽 0 | 로컬 SDK로 같은 방식으로 읽음         | **PASS** |
| lint, typecheck, vitest 전체(1058 통과)                                                                                                       | 명령 결과                             | **PASS** |

- 테스트 앱 로그: 대화 기록 요청 50건이 503 `AGENT_RUNTIME_UNAVAILABLE`로 끝났고, 오늘 것은 모두 15초 대기 뒤였다.
- 확인하지 못한 것: 테스트 앱에 올린 뒤 작업자 3의 대화가 열리는지는 사용자 화면에서 본다.

# AP-D041 검증: 띄운 에이전트가 서버를 끝내고 터미널을 닫기

| 항목                                                                                                                                                                                                                   | 근거                              | 상태     |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------- |
| 실제 Host 터미널에서 서버(무한 반복)를 Ctrl+C(`"\u0003"`)로 끝내고 shell이 돌아온 뒤 닫으면, shell이 끝나고 Pane이 작업공간에서 빠지고 목록에서 사라짐. 다시 불러도 같음                                               | `agent-runtime-host.test.ts`      | **PASS** |
| 돌고 있으면 닫기 거부(먼저 끝내야 함), 다른 작업자의 것은 `AGENT_SCOPE_DENIED`, 리뷰어는 `AGENT_ROLE_DENIED`, 같은 key는 한 번만 적용, 오케스트레이터는 프로젝트의 것을 닫음, 사람이 잡고 있으면 `AGENT_HELD_BY_HUMAN` | `agent-platform-core.test.ts`     | **PASS** |
| MCP `close_process`가 목록에 보이고, 요청한 에이전트로 묶여 runtime에 전달되고, 닫은 뒤 `list_processes`가 비어 있음                                                                                                   | `agent-platform-mcp.test.ts`      | **PASS** |
| 지침 문구가 역할별 system prompt에 들어감(모든 역할의 닫기, 오케스트레이터의 사람 확인용 서버)                                                                                                                         | `orchestrationGuidance` 출력 확인 | **PASS** |
| lint, typecheck, format, vitest 전체(1060 통과)                                                                                                                                                                        | 명령 결과                         | **PASS** |

- 확인하지 못한 것: 실제 오케스트레이터와 작업자가 지침대로 Ctrl+C 뒤 닫는지는 테스트 앱에 올리고 다시 띄운 뒤 본다.

# AP-D042 검증: 이전 Naru가 띄운 runner를 쉬는 때 다시 띄우기

| 항목                                                                                                                                                                                                                                  | 근거                                                             | 상태     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------- |
| 실제 runner 프로세스: 차례가 도는 중에 Naru가 바뀌면 그 차례가 먼저 끝나고(`idle`이 `starting`보다 먼저), runner가 한 번 다시 떠 같은 대화(`fake-session-1`)로 이어지고 generation이 2가 됨. 새 runner의 차례 뒤에는 다시 띄우지 않음 | `agent-runtime-supervisor.test.ts`                               | **PASS** |
| gate: `request-restart`는 차례 사이에만, `stop-resume`에서만 받고, 같은 writer로 멈춤→다시 시작→확인                                                                                                                                  | `agent-runtime-writer-gate.test.ts`                              | **PASS** |
| 기존 대화↔TUI 전환, Naru 재시작 재접속, 실제 Host 테스트                                                                                                                                                                              | `agent-runtime-supervisor.test.ts`, `agent-runtime-host.test.ts` | **PASS** |
| lint, typecheck, format, vitest 전체(1062 통과)                                                                                                                                                                                       | 명령 결과                                                        | **PASS** |

- 테스트 앱: 리뷰어 4 runner는 `naru-next-9b2147c`, 2026-10-16 23:44(KST)부터 그대로였고, AP-D040을 올린 뒤에도
  기록 요청 5건이 15초 뒤 503이었다.
- 확인하지 못한 것: 올린 뒤 실제 에이전트 넷이 쉬는 때 다시 뜨고 대화가 열리는지는 테스트 앱에서 본다.

# AP-D044 검증: 에이전트가 읽는 지시를 열린 일 기준으로 자르기

| 항목                                                                                                                                                                                                    | 근거                          | 상태     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | -------- |
| 일을 완료하면 그 목표·위임·작업과 정리된 작업자에게 한 말이 오케스트레이터의 지시·받은 일·프로젝트 상태에서 빠지고(`tasksOfCompletedJobs` 1), 다른 열린 일은 그대로. 다시 열면 모두 돌아옴(라운드 포함) | `agent-platform-jobs.test.ts` | **PASS** |
| 사람이 보는 지시 목록, 프로젝트 상태, 에이전트 대화의 지시는 완료한 일도 그대로 보임                                                                                                                    | 같은 테스트                   | **PASS** |
| 위임·작업이 있는 일의 목표는 오래돼도 남고, 일과 상관없는 말은 최근 20개만(23개 중 3개 빠짐, `earlierWordsLeftOut` 3)                                                                                   | 같은 테스트                   | **PASS** |
| 테스트 앱 숫자(내용 없이): 사람 지시 14개, 완료한 일 3개, 일과 상관없는 목표 6개, 에이전트에게 직접 한 말 5개(정리된 에이전트에게 2개)                                                                  | 테스트 앱 DB 읽기 전용 조회   | **PASS** |
| sandbox 대역이 새 결과 모양으로 팀을 만듦(메인 → 프로젝트 오케스트레이터 → 작업자)                                                                                                                      | UI sandbox                    | **PASS** |

- 확인하지 못한 것: 실제 오케스트레이터가 바뀐 지침대로 덜 읽는지는 테스트 앱에 올린 뒤 대화에서 본다.

# AP-D045 검증: 대화를 최신 쪽부터 읽고 탭에 남기기

- 날짜: 2026-10-17. 격리 UI sandbox(Node 24, 공백 없는 경로), 저장소의 Playwright Chromium. 검사 script는
  `.local/ap-d045/`(git 밖). sandbox 대역에 `LONG`(명령 60개와 중간 답)을 더하고, 대역의 `getSessionMessages`를 SDK처럼
  limit 없이 부르면 끝까지 주게 맞췄다.

| 항목                                                                                                                                                                                                                                                                                  | 근거                                   | 상태     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------- |
| runner: 최신 쪽, 그 앞 쪽, 처음 쪽이 차례로 이어지고 각 쪽이 시작 위치를 알림. 시작 위치부터 앞으로 다시 읽으면 뒤에 더해진 것까지 옴. 잘못된 cursor 거부                                                                                                                             | `agent-runtime-claude-runner.test.ts`  | **PASS** |
| runner: 20KB 답 60개에서 최신 쪽도 512KB 안이고, 앞 쪽들을 이어 붙이면 빠짐없이 전부                                                                                                                                                                                                  | 같은 테스트                            | **PASS** |
| supervisor: 시작 위치를 `cursor`·`previousCursor`로 바꾸고 처음 쪽은 `previousCursor` null. 이전 runner가 거부하면 첫 쪽을 앞에서부터. Codex는 앞에서부터만                                                                                                                           | `agent-runtime-history-window.test.ts` | **PASS** |
| 실제 runner 프로세스로 최신 쪽 읽기                                                                                                                                                                                                                                                   | `agent-runtime-supervisor.test.ts`     | **PASS** |
| HTTP: `latest=1`, `before`, `cursor`, 빈 요청이 각각의 읽기로 가고, 둘을 같이 보내면 400                                                                                                                                                                                              | `agent-platform-http.test.ts`          | **PASS** |
| 화면 1440: 다시 연 긴 대화가 요청 1번(`?latest=1`)으로 최신 쪽을 보이고 위에 "이전 대화 보기". 키보드로 누르면 앞 쪽이 위에 붙고 읽던 답이 0px 움직이고 focus가 버튼에 남음. 세 번 더 눌러 처음에 닿으면 버튼이 사라짐                                                                | Playwright, sandbox                    | **PASS** |
| 화면 1440: 다른 작업자 Pane을 열었다가 돌아오면 "대화를 불러오는 중…" 없이 바로 보이고, 마지막 쪽만 다시 읽음(`?cursor=` 2번, `latest` 없음)                                                                                                                                          | Playwright, sandbox                    | **PASS** |
| 768·360 화면(동적 resize): 버튼이 보이고 focus 표시, 가로 넘침 0, 콘솔 오류 0                                                                                                                                                                                                         | Playwright, sandbox                    | **PASS** |
| Host 재시작 없이 올릴 수 있음: Host의 agent entry 넷(Codex·Claude launcher, hook CLI)과 그 chunk가 설치본 build와 바이트 단위로 같음(Codex launcher 21571200c032). 처음 빌드에서는 v1 index chunk가 history schema 둘을 더는 export하지 않아 달랐고, 새 schema가 둘을 확장하게 고쳤다 | 빌드 결과 비교                         | **PASS** |
| lint, typecheck, vitest 전체(1069 통과, 7 skip)                                                                                                                                                                                                                                       | 명령 결과                              | **PASS** |

- 실제 Host 테스트 둘(`agent-runtime-host`, `agent-runtime-codex`의 TUI 전환)은 공백이 있는 경로의 Node로 돌리면 바꾸기
  전 코드에서도 실패했다. 공백 없는 Node 24로는 통과한다.
- 확인하지 못한 것: 테스트 앱의 긴 대화(700개)가 처음 열 때 얼마나 빨라지는지는 올린 뒤 로그로 본다.

# AP-D046 검증: 위쪽 두 쪽 미리 받기와 Codex 최신부터 읽기

- 날짜: 2026-10-18. 격리 UI sandbox(Node 24, 공백 없는 경로), 저장소의 Playwright Chromium과 WebKit(Safari 엔진, scroll
  anchoring 없음). 검사 script는 `.local/ap-d046/prefetch.mjs`(git 밖). 매 프레임 화면 맨 위 블록과 그 위치를 기록해, 블록이
  들어온 프레임에 그 블록이 몇 px 움직였는지 센다. sandbox 대역의 메시지에 SDK처럼 `uuid`를 붙이고, `LONG` 세 번으로 약
  10쪽짜리 대화를 만들었다. WebKit은 service worker가 받은 요청을 Playwright가 가로채지 못해 service worker를 막고 돌렸다.

| 항목                                                                                                                                               | 근거                                                     | Chromium | WebKit   |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- | -------- | -------- |
| 열면 `latest` 1번 뒤에 손대지 않아도 `before` 2번을 받고, 맨 아래(최신)에 머묾                                                                     | Playwright, sandbox                                      | **PASS** | **PASS** |
| 멈춰 있을 때 위에 쪽이 들어오면 보는 블록이 0px 움직임(WebKit 한 번 1px, 소수 픽셀)                                                                | 같은 검사                                                | **PASS** | **PASS** |
| 계속 휠로 올리는 중에도 쪽이 들어온 프레임에 페이지만큼 뛰지 않음                                                                                  | 같은 검사                                                | **PASS** | **PASS** |
| 처음까지 휠로 올라가는 동안 "이전 대화를 불러오는 중…"이 화면에 보인 프레임 0, 처음에 닿으면 줄이 사라짐                                           | 같은 검사                                                | **PASS** | **PASS** |
| 이전 쪽 받기가 503이면 "이전 대화를 불러오지 못했습니다 · 다시 시도", 키보드로 누르면 받고 줄이 사라짐. focus 표시(Chromium `:focus-visible` 실선) | 같은 검사                                                | **PASS** | **PASS** |
| 다른 Pane을 열었다 돌아오면 바로 보이고 `latest`를 다시 읽지 않음                                                                                  | 같은 검사                                                | **PASS** | **PASS** |
| 768·360 화면(동적 resize): 휠로 올리며 쪽이 들어와도 0~1px, 가로 넘침 0, 콘솔 오류 0                                                               | 같은 검사                                                | **PASS** | **PASS** |
| "여기부터 내가 직접 대화 중" 줄이 쪽이 들어올 때 맨 아래에서 옮겨 가 30px 움직이던 것(WebKit)을 고친 뒤 0px                                        | 같은 검사                                                | —        | **PASS** |
| 블록 key가 메시지 id라 위에 쪽이 붙어도 기존 블록 key가 같고, 같은 turn이 두 번 와도 key가 겹치지 않음                                             | `agent-conversation.test.ts`                             | **PASS** |          |
| Codex: 최신 쪽, 그 앞 쪽들을 이어 붙이면 앞에서부터 읽은 turn과 같은 순서로 빠짐없이 같고, 최신 쪽의 `cursor`로 다시 읽으면 같은 turn부터 옴       | `agent-runtime-codex.test.ts`(실제 Host PTY, Codex 대역) | **PASS** |          |
| supervisor: Codex 답의 `previousCursor`를 그대로 쓰고, 이전 Host의 Codex runner가 거부하면 앞에서부터                                              | `agent-runtime-history-window.test.ts`                   | **PASS** |          |
| lint, typecheck, format, vitest 전체(1070 통과, 7 skip; 배포 테스트 하나가 부하로 시간 초과 뒤 다시 돌려 통과)                                     | 명령 결과                                                | **PASS** |          |

- Codex 대역은 실제 Codex(0.162.1)의 cursor 규칙을 따른다: `nextCursor`는 쪽의 마지막 turn을 빼고, `backwardsCursor`는 첫
  turn을 포함한다(Codex `thread-store` `finish_page`). 실제 Codex로 최신부터 읽기는 테스트 앱에 올린 뒤 확인한다.
- WebKit에서 프로그램으로 준 focus는 `:focus-visible`이 되지 않아 focus 표시는 Chromium으로만 확인했다. 같은 CSS 규칙이다.

# AP-D048 1단계 검증: 채팅은 답장, 붙잡기는 끼어들기로만

- 날짜: 2026-10-25. 격리 UI sandbox(Node 24), 저장소의 Playwright Chromium. 검사 script는 `.local/ap-d048/chat-reply.mjs`(git
  밖). `@sample PLAN LIVE …`로 차례 중인 작업자를 만들고 그 Pane에서 확인했다.

| 항목                                                                                                                 | 근거                               | 결과     |
| -------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | -------- |
| 차례 중인 작업자에게 채팅을 보내면 붙잡지 않고 전해짐("끼어든 중" 없음, 안내 "보내면 바로 전해지고…")                | Playwright, sandbox                | **PASS** |
| 입력이 비어 있고 차례 중이면 멈추기, 글을 쓰면 보내기                                                                | 같은 검사                          | **PASS** |
| 키보드로 "끼어들기"를 누르면 붙잡고, "오케스트레이터에게 돌려주기"로 놓음                                            | 같은 검사                          | **PASS** |
| 768·360 화면: 입력창 표시, 가로 넘침 0, 콘솔 오류 0                                                                  | 같은 검사                          | **PASS** |
| HTTP: 붙잡지 않은 채팅·멈추기가 받아지고(예전 탭 generation 무시), 붙잡은 동안은 예전 generation을 막음              | `agent-platform-http.test.ts`      | **PASS** |
| HTTP: 붙잡은 에이전트의 질문에 답하면 그 답이 바로 차례로 감, 같은 답을 다시 보내도 한 번. 붙잡지 않으면 깨우기로 감 | 같은 테스트                        | **PASS** |
| supervisor(실제 runner): 사람 차례·멈추기가 writer를 바꾸지 않고, 차례 중·붙잡은 동안 깨우기 준비 안 됨              | `agent-runtime-supervisor.test.ts` | **PASS** |
| 깨우기: 차례 중에는 보내지 않고 80번 기다려도 시간당 횟수에 안 셈, 차례가 끝나면 바로 보냄                           | `agent-platform-wakeups.test.ts`   | **PASS** |
| lint, typecheck, vitest 전체(1075 통과, 7 skip; 배포 테스트 하나가 부하로 실패 뒤 단독으로 다시 돌려 통과)           | 명령 결과                          | **PASS** |

- Pane 머리의 "끼어들기/놓기" 표시는 작업공간 board를 5초마다 읽어서, 채팅에서 붙잡거나 놓은 뒤 최대 5초 늦게 바뀐다. 전부터
  있던 지연이고 서버 상태는 바로 바뀐다.
- 실제 Codex에 차례 중 보내면 진행 중 차례에 합쳐진다(VALIDATION.md). 테스트 앱에 올린 뒤 실제 Claude·Codex로 확인한다.

# AP-T23 2단계 검증: 맡긴 일 작업공간과 작업 위치 (AP-D049)

- 날짜: 2026-10-25. 격리 UI sandbox(Node 24), 저장소의 Playwright Chromium. 검사 script는 `.local/ap-d049/job-workspace.mjs`(git
  밖). `@sample PLAN …`으로 작업자 둘·리뷰어 하나가 일하는 일을 만들고 확인했다.

| 항목                                                                                                             | 근거                           | 결과     |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------- |
| 일을 맡기면 세로 목록 "맡긴 일" 아래에 그 일의 작업공간이 생기고, 열면 작업자 1·작업자 2·리뷰어 1이 함께 보임    | Playwright, sandbox            | **PASS** |
| 맡긴 일 작업공간 편집에는 지우기가 없고 "일을 완료하면 함께 정리됩니다"를 보임(휴대폰 폭에서는 숨김)             | 같은 검사                      | **PASS** |
| 키보드로 맡긴 일 작업공간에 닿고 focus 표시가 보임                                                               | 같은 검사                      | **PASS** |
| 768·360 화면: 목록과 연 화면, 가로 넘침 0, 콘솔 오류 0(로그인 전 401 하나는 기존)                                | 같은 검사                      | **PASS** |
| `spawn_agent`의 task·worktree 프로젝트로 작업 위치를 정하고, 그 에이전트와 그 에이전트 프로세스의 cwd가 worktree | `agent-job-workspaces.test.ts` | **PASS** |
| 작업공간이 첫 Pane과 함께 생기고, 새 Pane은 한 번만 넣고, 사람이 뺀 Pane은 다시 넣지 않고, 일 완료 때 정리됨     | 같은 테스트                    | **PASS** |
| 두 일에 속한 에이전트는 두 작업공간에 보이고, 오케스트레이터는 빠짐. 지우기 API는 409                            | 같은 테스트                    | **PASS** |
| Naru가 만든 worktree는 프로젝트 목록에서 빠지고(연결 제안도 없음) 기본 Pane이 없음                               | `project-catalog.test.ts`      | **PASS** |
| 배치 규칙(에이전트는 옆, 프로세스는 아래), DB v24, SKILL.md가 지침과 같음                                        | domain·database·skill 테스트   | **PASS** |
| format, lint, typecheck, vitest 전체(1087 통과, 7 skip)                                                          | 명령 결과                      | **PASS** |

- 실제 Claude·Codex가 worktree에서 시작하는 것은 테스트 앱에 올린 뒤 확인한다. sandbox의 계획은 worktree를 만들지 않는다.

# AP-T23 3단계 검증: 확인 요청 확장 (AP-D050)

- 날짜: 2026-10-25. 격리 UI sandbox(Node 24), 저장소의 Playwright Chromium. 검사 script는 `.local/ap-d050/check-request.mjs`(git
  밖). sandbox의 대역 SDK에 `CHECK`(체크리스트·첨부가 있는 확인 요청)와 `FIX`(피드백 뒤 다음 차수)를 더했다.

| 항목                                                                                                                | 근거                           | 결과     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------- |
| 작업자의 확인 요청이 대화 카드에 체크리스트, 첨부(미리보기 서버, URL, 문서), [진행]과 함께 보임                     | Playwright, sandbox            | **PASS** |
| 체크는 화면에만 남고("1/2 · 참고용") 닫지 않음. URL은 새 탭(noopener), 프로세스는 그 Pane을 엶                      | 같은 검사                      | **PASS** |
| 채팅 피드백 뒤 에이전트가 같은 요청을 고쳐 2차로 올리고, 카드·창이 새 내용과 "2차"를 보임                           | 같은 검사                      | **PASS** |
| 창에서 키보드로 [진행]을 누르면 "진행"으로 닫히고 카드가 닫힌 상태가 됨. 360px 넘침 0, 768px 표시                   | 같은 검사                      | **PASS** |
| 일 연결: 지정한 일, 막힌 작업의 일, 시작할 때 받은 작업의 일, 하나뿐인 열린 일. 오케스트레이터는 지정·막힌 작업만   | `agent-handoff-checks.test.ts` | **PASS** |
| 첨부: 다른 프로젝트의 프로세스 거부, 상대 경로만, http·https만. 파일·문서는 작업 위치에서 읽히는지 확인한 뒤에 기록 | 같은 테스트                    | **PASS** |
| 차수: 요청한 에이전트만, 열린 요청만, 재시도는 같은 차수, `handoff.updated` 한 번                                   | 같은 테스트                    | **PASS** |
| format, lint, typecheck, vitest 전체(1092 통과, 7 skip), DB v25, SKILL.md가 지침과 같음                             | 명령 결과                      | **PASS** |

- focus 표시는 전역 `button:focus-visible` 규칙을 따른다. 검사가 focus를 코드로 줘서 outline 값은 `none`으로 읽혔다(AP-D048
  검증과 같음).
- 파일·문서 첨부는 경로만 보인다. 작업 위치에서 여는 것은 4단계의 확인 배치에서 한다.

# AP-T23 4단계 검증: 확인 배치, 세로 목록, 휴대폰 화면 (AP-D051)

- 날짜: 2026-10-30. 격리 UI sandbox(Node 24), 저장소의 Playwright Chromium. 검사 script는 `.local/ap-t23-4/`의
  `check-arrangement.mjs`와 `loose-check.mjs`(git 밖). `@sample PLAN QUIET …`으로 작업자 둘·리뷰어 하나의 일을 만들고, 대역
  SDK의 `CHECK`·`FIX`로 확인 요청을 보냈다.

| 항목                                                                                                                       | 근거                                        | 결과     |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------- |
| 요청이 오면 세로 목록의 맡긴 일 작업공간에 "확인 필요"가 붙고 맨 앞에 옴. 보던 배치는 그대로이고 위쪽 줄로만 알림          | Playwright, sandbox                         | **PASS** |
| 그 작업공간을 열면 요청한 작업자 채팅이 왼쪽, 첨부 자리(작업 위치의 문서 내용, 새 탭 링크)와 미리보기 서버 Pane이 옆       | 같은 검사                                   | **PASS** |
| [원래 배치]로 돌아가고, 그 사이 온 두 번째 요청은 화면을 바꾸지 않음. [확인 배치로 보기]로 두 채팅이 순서대로 나란히       | 같은 검사                                   | **PASS** |
| 키보드로 [확인 배치로 보기]와 첨부(Enter로 고름, 링크)에 닿고 focus 표시가 보임                                            | 같은 검사                                   | **PASS** |
| 채팅 피드백(FIX) 뒤 "작업자 1 2차"로 바뀌고 확인 배치는 유지. [진행]마다 그 채팅이 빠지고, 마지막 뒤 원래 배치와 표시 해제 | 같은 검사                                   | **PASS** |
| 관제실의 요청 카드 "작업공간에서 보기"가 그 일의 작업공간을 확인 배치로 엶                                                 | 같은 검사                                   | **PASS** |
| 768px 분할 보기에서 확인 배치, 가로 넘침 0                                                                                 | 같은 검사                                   | **PASS** |
| 360px: 목록의 "확인 필요", 칩이 요청 채팅(선택됨)·첨부·프로세스 순서, 첨부 자리의 문서 내용, 가로 넘침 0                   | 같은 검사                                   | **PASS** |
| 일과 무관한 오케스트레이터의 요청은 그 Pane 줄에만 "확인 필요"를 보이고 [진행] 뒤 사라짐                                   | `loose-check.mjs`                           | **PASS** |
| 화면에 깨진 글자와 "다른 변경이 먼저 저장되어" 알림이 없음                                                                 | 같은 검사                                   | **PASS** |
| 정렬(막힌 요청 먼저, 그다음 오래된 순), 배치 계산(채팅 3개까지, 첨부 자리, 프로세스), 작업 위치                            | `check-arrangement.test.ts`                 | **PASS** |
| 조각 경계에 걸린 한 글자도 그대로 읽음(고치기 전 실패 확인)                                                                | `agent-runtime-channel-line-reader.test.ts` | **PASS** |
| 저장 충돌 때 이 기기 변경을 새 저장 위에 다시 적용하고, 맞지 않는 변경은 뺌                                                | `workspace-model.test.ts`                   | **PASS** |
| format, lint, typecheck, vitest 전체(1103 통과, 7 skip)                                                                    | 명령 결과                                   | **PASS** |

- 첫 검사에서 두 가지를 찾아 고쳤다.
  - 휴대폰 화면의 대화에 "���웠습니다"처럼 깨진 글자가 보였다. 원인은 runtime 채널 줄 읽기의 조각별 decode였다.
  - "다른 변경이 먼저 저장되어 최신 작업공간을 다시 불러왔습니다" 알림이 떴다. 원인은 Naru가 맡긴 일 작업공간에 미리보기
    Pane을 넣는 것과 이 기기의 저장이 겹친 것이다.
  - 고친 뒤에도 브라우저 콘솔에는 첫 저장의 409가 한 번 남는다. 다시 적용한 저장은 성공했고 알림은 없다.
  - 콘솔의 로그인 전 401은 기존과 같다.
- 실제 Claude·Codex의 확인 요청으로 보는 것은 테스트 앱에 올린 뒤 한다.

# AP-T24 검증: 맡긴 일 결과 확인과 흐름 (AP-D052)

- 날짜: 2026-10-30.
- 환경: 격리 UI sandbox(Node 24), 저장소의 Playwright Chromium.
- 검사 script: `.local/ap-t24/result-check.mjs`(git 밖).
- 대역 SDK의 프로젝트 오케스트레이터는 `job.report_requested`를 받거나 `PLAN FINISH REPORT`일 때 보고한다. 결과를 0.0.0.0에
  bind한 `python3 -m http.server`로 띄우고 `report_job_result`를 보낸다.

| 항목                                                                                                                             | 근거                                              | 결과     |
| -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------- |
| 작업이 모두 끝난 일은 보고 전까지 관제실에 "결과 확인"이 없고, 카드는 "결과 보고를 기다립니다"와 [기록 보기]를 보임              | Playwright, sandbox                               | **PASS** |
| 보고 전 기록 화면에서 [보고 다시 요청]을 누르면 오케스트레이터가 깨어 보고하고, 결과 보고가 나타남                               | 같은 검사                                         | **PASS** |
| 보고의 확인할 곳이 사설 IPv4 주소이고 실제로 200으로 열림. "열림 확인", 단계 3개(링크 2개, 새 탭), 결정 2개(추천 표시)           | 같은 검사                                         | **PASS** |
| 관제실에는 "결과 확인" 하나만 생기고 보고의 결정 질문은 따로 쌓이지 않음. 카드는 "결과 보고가 왔습니다"                          | 같은 검사                                         | **PASS** |
| 키보드로 [잘 됐음, 완료]에 닿고 focus 표시가 보임                                                                                | 같은 검사                                         | **PASS** |
| 결정 하나만 고르고 완료하면 고른 것과 추천대로가 전해지고, 완료 창에서 에이전트와 "결과 미리보기 끄기"를 고름. 완료 뒤 서버를 끔 | 같은 검사                                         | **PASS** |
| 흐름 화면이 맡긴 일별로 "맡김 · 계획 · 1단계 · 2단계 · 동시에 · 3단계 · 결과"를 보이고 [작업 그래프]로 바뀜                      | 같은 검사                                         | **PASS** |
| [고칠 점 보내기]가 다음 라운드를 열어 "2라운드"와 "결과 보고 기다림"이 됨                                                        | 같은 검사                                         | **PASS** |
| 접힌 끝난 일에서 [결과 보기]로 완료된 일의 결과를 엶                                                                             | 같은 검사                                         | **PASS** |
| 768·360px 결과 화면과 흐름 화면의 가로 넘침 0. 콘솔 오류는 로그인 전 401(기존)뿐                                                 | 같은 검사                                         | **PASS** |
| 보고 기록·주소·결정 질문, localhost·응답 없음·다른 프로젝트·작업자 거부, 재시도 한 번, 보고 요청 한 번, 다음 라운드, 깨우기      | `agent-job-reports.test.ts`                       | **PASS** |
| 사설 IPv4만 고르고 유선·Wi-Fi를 먼저 고름                                                                                        | 같은 테스트                                       | **PASS** |
| 진행 과정 순서, 작업 표시(고친 뒤 통과), 의존 관계를 따른 단계, 단계 링크, 결과 상태                                             | `job-record.test.ts`                              | **PASS** |
| 결과 확인 알림: 서버 발송, 서비스 워커 표시·중복 방지·열기                                                                       | `push-notifications.test.ts`, `pwa-build.test.ts` | **PASS** |
| format, lint, typecheck, vitest 전체(1116 통과, 7 skip), DB v26, SKILL.md가 지침과 같음                                          | 명령 결과                                         | **PASS** |

- 대역 SDK는 네 작업을 같은 초에 끝내서 처음에는 모두 "동시에"로 묶였다. 의존 관계를 먼저 따르게 고쳤다.
- AP-D053 뒤 다시 확인했다.
  - 같은 검사가 모두 통과했고, 확인할 곳 옆에 "내부망"이 보인다.
  - `agent-job-reports.test.ts`가 다음을 확인한다: localhost·Tailscale 선택과 이유, 주고받은 주소의 `reach`(localhost
    포함), tailnet 주소가 없을 때 거부, `reachOf`·`tailnetIPv4`.
- 실제 Claude가 지침대로 내부망에 띄우고 보고하는지는 테스트 앱에 올린 뒤 확인한다.

# AP-T25 검증: 브라우저 Pane (AP-D054, PI-D021)

- 날짜: 2026-12-06. 운영 instance, 테스트 앱과 사용자 세션은 건드리지 않았다.
- 환경: `pnpm test:e2e:preview`가 loopback에 띄우는 격리 환경이다(`tests/preview/harness.ts`).
  - Workstation Gateway(direct private TLS 설정, 미리보기 port 2개), gateway-managed Naru, 실제 Vite 개발
    서버, 두 번째 HTTP 서버. Gateway session은 fixture로 넣었다(Passkey 화면은 거치지 않는다).
  - fixture 주소가 이 컴퓨터에 없어서 listener는 loopback에 직접 bind했다. 그래서 source admission과
    interface 확인은 이 환경이 아니라 `listener.test.ts`가 본다.
  - Chrome 158. hostname은 테스트 browser 안에서만 loopback으로 풀리는 `.example.test` 이름이다.
  - 한 벌은 Agent Platform을 켜고 결과 보고가 있는 일과 `url` 첨부가 있는 확인 요청을 넣었다.
- 실기기(Galaxy의 Chrome·Samsung Internet)와 Safari·Firefox는 확인하지 않았다. `credentialless`가 없는
  browser는 그 기능을 지운 Chrome으로 대신 확인했다.

| 항목                                                                                                            | 근거                                       | 상태     |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------- |
| 브라우저 Pane이 미리보기 출처의 `credentialless`·`sandbox` iframe으로 Vite 개발 서버를 보임                     | `browser-pane.spec.ts`, 1440 화면          | **PASS** |
| 미리보기 페이지의 cookie가 Naru 화면에 보이지 않고, 개발 서버에는 Gateway cookie·assertion이 가지 않음          | 같은 검사(개발 서버가 받은 header 기록)    | **PASS** |
| 개발 서버가 받은 Host가 자기 주소임. form POST의 Origin도 자기 주소임                                           | 같은 검사                                  | **PASS** |
| 미리보기 페이지가 canonical 출입구로 보낸 요청을 Gateway가 거부함(`ORIGIN_DENIED`)                              | 같은 검사(Gateway 로그)                    | **PASS** |
| 파일을 고치면 중계한 WebSocket으로 HMR이 와서 새로 고침 없이 바뀜                                               | 같은 검사                                  | **PASS** |
| 주소 줄: 키보드만으로 다른 서버를 엶, 새로 고침은 같은 주소, 화면을 다시 불러도 주소가 남음                     | 같은 검사                                  | **PASS** |
| 이 컴퓨터의 서버가 아닌 주소는 Pane에 넣지 않고 이유와 새 탭 링크를 보임                                        | 같은 검사                                  | **PASS** |
| 미리보기 출처에 ticket 없이 들어가면 401. Gateway session cookie가 같이 가도 401                                | 같은 검사                                  | **PASS** |
| `credentialless`가 없는 browser는 iframe을 만들지 않고 이유와 새 탭 링크를 보임                                 | 같은 검사                                  | **PASS** |
| 768·360px에서 Pane이 화면 안에 있고 가로 넘침 0. 좁은 Pane에서는 버튼이 주소 아래로 내려감                      | 같은 검사, 768·360 화면                    | **PASS** |
| 결과 확인의 "확인할 곳" [여기서 보기](키보드 Enter)가 그 자리에 미리보기를 엶. 1440·360px                       | `agent-preview.spec.ts`, 화면              | **PASS** |
| 확인 배치의 첨부 자리 [여기서 보기]가 미리보기를 엶. 1440·768px, 360px은 첨부 칩에서                            | 같은 검사, 화면                            | **PASS** |
| ticket: session·CSRF·exact Origin 없이는 거부, 한 번만, 30초, 다른 port 거부, logout 뒤 미리보기와 WebSocket 끝 | `preview.integration.test.ts`              | **PASS** |
| 미리보기 principal을 canonical verifier가 거부. canonical principal에는 `previewBinding`이 없음                 | 같은 테스트                                | **PASS** |
| 미리보기 port가 없는 Gateway는 이전과 같음. 미리보기 port를 못 열어도 canonical은 열리고 다시 시도함            | 같은 테스트                                | **PASS** |
| 미리보기 listener에 source admission과 certificate reload가 같이 적용됨                                         | `listener.test.ts`                         | **PASS** |
| 대상 정책, 자리 임대와 binding, replay 저장소, HTTP·WebSocket 중계, 오래된 binding 409, 응답 없는 서버 502      | `preview-relay.test.ts`                    | **PASS** |
| DB v27: `browser` Pane을 받고 Pane을 가리키는 행(session link, 에이전트·프로세스의 Pane)이 그대로임             | `browser-pane-migration.test.ts`           | **PASS** |
| intent의 미리보기 port 세 필드, Gateway config·Naru 환경 렌더, 없을 때 이전과 같음, plan의 port 점검            | `model.test.ts`, `private-ingress.test.ts` | **PASS** |
| format, lint, typecheck, vitest 전체(1154 통과, 7 skip), build                                                  | 명령 결과                                  | **PASS** |

- 처음에는 주소를 바꾼 뒤 화면을 다시 부르면 옛 주소가 나왔다. 저장 요청에 schema 기본값(`expandedDirectories`)이
  붙어 서버가 거절한 것이었다. 브라우저 Pane은 `browserUrl`만 받아 저장하게 고쳤다.
- 768px의 좁은 Pane에서 주소 입력란이 20px로 눌렸다. 버튼이 아래 줄로 내려가게 고쳤다.
- `pnpm test:e2e`는 29건 중 26건이 통과했다. 실패 3건(`mobile-output-copy:13`, `terminal-stability:56`,
  `zz-claude-touch-scroll:8`)은 터미널 터치·스크롤 검사이고, 다른 검사를 같이 돌리던 중이었다. 단독 재실행에서
  앞뒤 두 건은 통과했고 `terminal-stability:56`은 한 번 더 실패한 뒤 세 번 반복에서 모두 통과했다. 앞의 두 건은
  이전 기록의 기존 불안정과 같다.
- 미리보기 port 50개: Gateway 설정, Naru 환경과 배포 렌더가 받는다(상한은 app당 64개). loopback에 listener 50개를
  연 Gateway는 시작에 45ms, RSS 약 27MB를 더 썼고 50개 모두 응답했다(일회성 측정). Naru 화면의 CSP에 붙는 출처
  목록은 HTML 응답에만 넣는다.
- 남은 확인: 실기기 browser, 운영 Gateway에 port를 연 뒤 테스트 앱에서 실제 프로젝트의 개발 서버(Next 등).

## 운영 반영 (2026-12-06~07, AP-T25 5단계)

실제 instance에 적용한 결과다. 격리 fixture 검증과 구분한다. 주소와 경로는 적지 않는다.

| 확인                                                                                                        | 방법                                | 결과     |
| ----------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------- |
| primary Gateway용 build는 이전 build와 Host·Naru·web·runtime 파일이 같고 Gateway와 배포 CLI만 다름          | 구성요소별 파일 해시 비교           | **PASS** |
| primary upgrade가 Gateway만 재시작함(Host·Naru PID 유지). status healthy, doctor 29/29                      | plan의 `restartServices`, 적용 뒤   | **PASS** |
| primary reconfigure 뒤 Gateway가 사설 주소의 미리보기 port 4개를 listen함. status healthy, doctor 29/29     | `lsof`, status, doctor              | **PASS** |
| DB v27 migration을 실제 테스트 앱 DB의 사본에서 미리 실행: Pane 35·session link 26·에이전트의 Pane 14 동일  | 사본에서 실행 뒤 행 비교(사본 삭제) | **PASS** |
| 테스트 앱 upgrade 뒤 DB v27, 같은 행 수, foreign key 위반 0, integrity ok, 자동 백업 있음. doctor 25/25     | 읽기 전용 조회, status, doctor      | **PASS** |
| Host 재시작 전 조사대로 끊긴 공유 프로세스·터미널 없음. 에이전트 11개가 다시 떠서 idle로 돌아옴             | 적용 전후 읽기 전용 조회            | **PASS** |
| 테스트 앱 reconfigure가 Naru만 재시작하고 Naru 환경에 미리보기 출처 4개가 들어감                            | plan, 환경 파일의 key               | **PASS** |
| 미리보기 port: 인증서 검증 통과, ticket 없이·가짜 ticket으로 401, 응답에 cookie 없음                        | 이 컴퓨터에서 `curl`                | **PASS** |
| canonical 출입구: 로그인 없는 ticket 요청 403, `Sec-Fetch-Site: same-site` 하위 요청 403, 페이지 이동은 303 | 같은 방법                           | **PASS** |

- 로그인한 browser에서의 확인은 자동화로 하지 못했다. 자동화에 쓸 수 있던 Chrome이 Gateway에 로그인되어 있지
  않았고, passkey 로그인은 사람이 한다. ticket 발급부터 개발 서버까지의 경로와 실제 기기의 source admission은
  아래 사용자 확인으로 대신한다.
- 테스트 앱 upgrade는 Host 파일이 이전 build와 같은데도 Host까지 재시작했다. Host가 실행하는 Naru 쪽
  launcher·hook의 module graph가 바뀌면 배포 도구가 Host를 대상에 넣기 때문이다.
- 반영 직후 사용자가 테스트 앱에서 브라우저 Pane을 열었으나 화면이 뜨지 않았다(2026-12-07). Naru는 자리를
  내줬는데(`POST /api/previews` 200) 미리보기 port에는 요청이 오지 않았다. 원인은 화면의 "바뀌지 않음" 응답(304)에
  `frame-src`가 빠진 것이다. 304에는 content-type이 없어 HTML이 아니라고 판단했다. Chrome 158은 304의
  Content-Security-Policy를 보관한 화면에 덮어쓰므로(일회성 실험: 새로 받으면 틀이 열리고, 새로 고침과 다시
  방문에서는 `frame-src` 위반으로 막힘) 한 번 다시 불러온 뒤로는 틀이 모두 막혔다. 304에도 같은 정책을 붙이게
  고쳤다. 검사는 `preview-relay.test.ts`(새 화면, 304, service worker가 보관하는 `/index.html`)와
  `browser-pane.spec.ts`(Gateway를 거친 304)다.
- 격리 환경의 browser 검사가 이것을 잡지 못한 이유: fixture 인증서를 무시하고 여는 browser는 응답을 보관하지
  않아 화면을 늘 새로 받는다. 그래서 304는 요청을 직접 만들어 검사한다.
- 수정본(build `abb8e3e`)을 테스트 앱에 올린 뒤 사용자가 Galaxy에서 브라우저 Pane으로 이 컴퓨터의 Vite 개발
  서버를 열어 동작을 확인했다(2026-12-07, "지금 갤럭시인데 잘 된다"). 같은 시간대의 로그: 미리보기 자리 요청
  17건이 모두 200(40초마다의 임대 갱신 포함), 화면의 304가 한 번 있었고 그 뒤에도 갱신이 이어졌으며, Gateway의
  미리보기 거부는 없었다. browser 종류와 화면 크기는 기록하지 않았다. Safari·Firefox는 확인하지 않았다.
- 남은 한계: service worker는 설치 때 받은 `/index.html`의 정책으로 화면을 연다. web build가 그대로인 채
  reconfigure로 미리보기 port만 바꾸면, service worker가 화면을 여는 browser에서는 옛 목록이 남는다. port 수를
  바꾸기 전에 다룬다(AP-T25 후속).

# AP-T27 1단계 검증: 입구와 받았음, 대화 이름 (AP-D058, AP-D069, AP-D070)

- 날짜: 2026-12-07. 운영 instance, 테스트 앱과 사용자 세션은 건드리지 않았다.
- 환경: 격리 UI sandbox(`ui-sandbox.ts`, 임시 Host·DB, 가짜 runtime)와 저장소의 Playwright Chromium.
  - sandbox의 대역 SDK(`ui-sandbox-sdk.mjs`)는 프로젝트 오케스트레이터 역할로 사람 말을 받으면 그 일의 대화에
    `post_job_message`로 이해한 내용을 쓴다. `PLAN`이면 계획도 쓴다. 메인 오케스트레이터 동작은 지웠다.
  - 브라우저 흐름: 비밀번호 로그인, sample 프로젝트 연결, 관제실에서 키보드로 프로젝트 고르기·목표 쓰기·Enter,
    대화에서 답장, 관제실의 맡긴 일 카드 [대화], 휴대폰 크기 다른 기기에서 제어권 가져오기 뒤 [맡기기] 시트.
  - 실제 모델은 쓰지 않았다. Claude·Codex 실제 모델 인수는 AP-T27 완료 조건이다.

| 항목                                                                                                                                     | 근거                                              | 상태     |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------- |
| 보내면 그 일의 대화가 바로 열리고 사람 말에 "기록됨 · 전달 전 · 아직 읽지 않음", 아래에 "…에게 전달하는 중"                              | 1440 화면                                         | **PASS** |
| 오케스트레이터를 만들어 실행하고, 깨우기 뒤 "전달됨 · 읽음 · sample-○○"과 이해한 내용 메시지                                             | 같은 흐름, 1440 화면                              | **PASS** |
| 대화의 답장이 라운드를 열지 않고 그 일의 지시로 기록되며, 오케스트레이터가 읽고 답함                                                     | 같은 흐름, `agent-job-conversation.test.ts`       | **PASS** |
| 키보드만으로 프로젝트 고르기와 보내기, 답장 칸의 focus 테두리                                                                            | 같은 흐름, 1440 화면                              | **PASS** |
| 1440·768·360px 가로 넘침 0, 360px에서 답장 칸이 한 줄로 들어감                                                                           | 화면 3개 크기                                     | **PASS** |
| 맡긴 일 카드의 [대화]가 같은 대화를 엶. 에이전트 줄은 `sample-○○`과 역할                                                                 | 768 화면                                          | **PASS** |
| 휴대폰: 시트에서 프로젝트를 고르고 맡기면 대화가 열리고, `PLAN`의 계획이 같은 대화에 옴                                                  | 360 화면                                          | **PASS** |
| 이름: 목록의 단어, 살아 있는 에이전트끼리 unique, 정리 뒤 돌려씀, 다시 열 때 겹치면 새 단어, 단어·전체 이름으로 찾기, 다른 프로젝트 거부 | `agent-job-conversation.test.ts`                  | **PASS** |
| 받았음: 깨우기를 받은 뒤 전달됨, 도구가 돌려준 뒤 읽음, 처음 시각 유지                                                                   | 같은 테스트                                       | **PASS** |
| 메시지: 원문(앞뒤 공백만 정리), 같은 key는 한 번, 아무도 깨우지 않음, 작업자·다른 프로젝트·사람·위임·완료한 일 거부                      | 같은 테스트                                       | **PASS** |
| MCP `post_job_message`, 단어로 `delegate`, 없는 단어 거부, `list_agents`의 `nameWord`                                                    | 같은 테스트                                       | **PASS** |
| DB v28: 기존 에이전트에 단어(살아 있는 것끼리 unique), 정리된 것은 겹쳐도 됨, 두 번 실행해도 같음                                        | 같은 테스트                                       | **PASS** |
| HTTP: 대화 읽기, 없는 일 404, 답장은 기기 lease 필요, 빈 답장 400, 메인 오케스트레이터 생성 403                                          | `agent-platform-http.test.ts`                     | **PASS** |
| 멈춘 일: 작업 없이 아무도 읽지 않은 목표를 `not-read`로 알아차림, 작업자가 읽은 것은 세지 않음                                           | `agent-platform-hitl.test.ts`                     | **PASS** |
| 화면 모델: 말과 메시지 순서, 맡김·라운드 표시, 기다리는 말, 읽은 이(오케스트레이터 먼저), 이름과 역할                                    | `job-conversation.test.ts`, `agent-model.test.ts` | **PASS** |
| 기존 결과 확인·확인 배치의 미리보기 흐름                                                                                                 | `pnpm test:e2e:preview` 8건                       | **PASS** |
| format, lint, typecheck, vitest 전체(1177 통과, 7 skip), build, SKILL.md가 지침과 같음                                                   | 명령 결과                                         | **PASS** |

- 360px에서 답장 칸의 안내 문구가 입력란 폭을 차지해 placeholder가 두 줄로 접혔다. 좁은 화면에서는 안내를 숨겼다.
- 이 worktree의 node-pty `spawn-helper`에 실행 권한이 없어(mode 600) PTY를 쓰는 테스트 5건이 Host에서 "Runtime spawn
  failed"로 실패했다. 이번 변경과 상관없는 설치 상태라 이 worktree의 `node_modules`에서만 실행 권한을 되돌렸고, 그
  뒤 모두 통과했다.

# AP-T27 2단계 검증: 작업자 원문 보고 (AP-D057, AP-D069)

- 날짜: 2026-12-07. 환경은 1단계와 같은 격리 UI sandbox와 Playwright Chromium이다. 대역 SDK의 작업자는 일을 마치면
  그 일의 대화에 자기 몫을 `post_job_message`로 쓴다. 운영 instance와 테스트 앱은 건드리지 않았다.

| 항목                                                                                                     | 근거                                 | 상태     |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------- |
| `PLAN` 목표에서 작업자가 자기 몫(한 일, 확인, 남은 것)을 원문 그대로 자기 이름으로 말함                  | 1440 화면                            | **PASS** |
| 작업자의 결정 질문이 물은 자리에 받은함과 같은 카드로 보이고, [결정하기]로 답하면 "내 답"이 그 자리에    | 같은 흐름, 1440 화면                 | **PASS** |
| 결과 보고가 오케스트레이터의 메시지로: 요약, 확인할 곳 링크, 결정 버튼(추천 표시), [결과 확인]           | `PLAN FINISH REPORT` 흐름, 1440 화면 | **PASS** |
| 보고의 결정을 대화에서 바로 답하고, [결과 확인]이 결과 화면을 엶                                         | 같은 흐름                            | **PASS** |
| 1440·360px 가로 넘침 0                                                                                   | 화면 두 크기                         | **PASS** |
| 작업자의 조각 확인은 두 리뷰가 통과할 때까지 거절, 결정 질문은 바로, 오케스트레이터의 확인은 붙잡지 않음 | `agent-handoff-checks.test.ts`       | **PASS** |
| 작업자는 자기 일에만 말함(받은 위임으로 일을 가리킴), 일에 없는 작업자와 다른 프로젝트는 거부            | `agent-job-conversation.test.ts`     | **PASS** |
| 화면 모델: 질문·보고를 시간 순서로 끼워 넣고 보고의 결정은 보고 안에만, 답한 뒤 기다림 없음              | `job-conversation.test.ts`           | **PASS** |
| format, lint, typecheck, vitest 전체(1179 통과, 7 skip), build, SKILL.md가 지침과 같음                   | 명령 결과                            | **PASS** |

# AP-T27 인수: fake runtime으로 맡기기 고리 (`acceptance-fake.ts`)

- 날짜: 2026-12-07. 빌드한 서버, 격리 Host, 실제 git 저장소, 대본대로 움직이는 대역 에이전트다(모델 없음).
- 바꾼 것:
  - A02: 메인 오케스트레이터 생성은 403이고, 사람이 프로젝트마다 목표를 준다.
  - A14: 작업자는 두 리뷰가 통과한 뒤 직접 확인을 요청하고, 그 답이 병합 gate를 연다(AP-D057).
  - `JOB`(새 인수): alpha 일의 대화 하나에 목표의 전달·읽음, 오케스트레이터의 이해한 내용(첫 메시지), 작업자 둘의
    원문 보고, 답한 확인 요청, 결과 보고가 모두 있다.
- 결과: `NARU_ACCEPTANCE_SKIP_RESTART=1`로 A02·A05·A08·A10·A03·A14·A11·A15·`JOB`·HOLD가 모두 PASS였다.
- 기존 결함: 재시작을 넣으면(A13) 재시작 뒤 대역 에이전트가 모두 `failed`가 되고 A03이 시간 초과다. 이 브랜치를
  시작하기 전 코드(`50ea652`, 이전 대본)에서도 같은 자리에서 같이 실패했다. 그래서 이번 변경 때문은 아니고, 재시작
  경로는 AP-T30(제출 범위 T9)에서 본다. 실패를 살펴볼 수 있게 `NARU_ACCEPTANCE_LOG`로 Naru 로그를 남기게 했다.

# AP-T27 인수: 실제 모델 (`acceptance-real.ts`의 `job`)

- 날짜: 2026-12-07. 빌드한 서버와 격리 Host에 사용자가 설치한 Claude Agent SDK·Claude Code·Codex와 그 로그인을 썼다.
  fixture 저장소는 owner-only 실험 폴더에 두었고, 결과는 metadata만 남겼다(대화 원문은 출력하지 않았다).
- 사람 쪽은 대본이다: 의도 계약을 승인하고, 질문에는 추천대로 답하고, 읽기·편집·git 명령만 허락한다.
- 목표는 alpha 프로젝트에 준 한 줄이다. 두 번째부터는 "README 사용법 절과 docs/faq.md를 동시에" 두 조각으로 줬다.

| 실행            | 전달 | 읽음 | 이해한 내용(첫 위임) | 작업자 원문 보고 | 위임문 길이(사람 말 대비)        |
| --------------- | ---- | ---- | -------------------- | ---------------- | -------------------------------- |
| Claude, 한 조각 | 1초  | 4초  | 25초(위임 없음)      | 해당 없음        | 위임 없음, 오케스트레이터가 직접 |
| Claude, 두 조각 | 0초  | 4초  | 22초(60초)           | 있음             | 779·755자, 약 10배               |
| Codex, 한 조각  | 0초  | 16초 | 37초(137초)          | **없음**         | 259자, 4.8배                     |
| Codex, 두 조각  | 1초  | 13초 | 26초(101초)          | 있음             | 361·365·410자, 3.7~4.2배         |

- 이전 기록(테스트 앱, 사람 말의 99~150배)에 비해 위임문이 크게 짧아졌다.
- Claude는 한 조각짜리 일을 작업자 없이 직접 하고 확인 요청과 결과 보고까지 냈다. AP-D061의 판단대로다.
- Codex 두 조각 실행의 에이전트는 오케스트레이터·작업자 둘·리뷰어 모두 Codex였고, 실패한 Naru 도구 호출은 없었다.
- Codex 한 조각 실행에서는 작업자가 대화에 말하지 않은 채 결과 보고가 왔다. 지침만으로는 늘 지켜지지 않아,
  작업자가 그 일의 대화에 말하지 않고 `finish_run`하면 Naru가 그 답에 한 번 알려 주게 했다
  (`agent-job-conversation.test.ts`).

# AP-T29 검증: 작업 자리의 미리보기 (AP-D062, AP-D073)

- 날짜: 2026-12-07. 격리 UI sandbox(Node 24)와 저장소의 Playwright Chromium이다. 대역 SDK의 오케스트레이터는 결과를
  `start_preview`로 띄우고(`python3 -m http.server $PORT --bind $HOST`) 그 프로세스를 확인할 곳으로 보고한다. sample
  프로젝트는 검사 중에 임시 git 저장소로 만들었다. 운영 instance와 테스트 앱은 건드리지 않았다. 검사 script는 git에
  넣지 않았다.

| 항목                                                                                                    | 근거                          | 상태     |
| ------------------------------------------------------------------------------------------------------- | ----------------------------- | -------- |
| `PLAN FINISH REPORT` 대화 위쪽에 "미리보기 · sample", 켜짐, 내부망 주소(포트 43100), 띄운 커밋          | 1440 화면                     | **PASS** |
| 바깥 커밋 뒤 5초 안에 "낡음"과 지금 커밋. [다시 띄우기] 뒤 낡음이 사라지고 같은 주소                    | 같은 흐름                     | **PASS** |
| 서버를 죽이면 "꺼짐 · 곧 다시 띄움"과 이유, 30초 안에 같은 주소로 다시 켜짐                             | 같은 흐름(서버 pid에 SIGTERM) | **PASS** |
| [끄기] 뒤 "끔"이고 다시 띄우지 않음, [켜기] 뒤 같은 주소                                                | 같은 흐름                     | **PASS** |
| [여기서 보기]는 Enter로 열고 닫히고 focus가 보임. sandbox에는 출입구가 없어 그 이유와 새 탭 링크를 보임 | 같은 흐름                     | **PASS** |
| 1440·768·360px 가로 넘침 0                                                                              | 화면 세 크기                  | **PASS** |
| 같은 기록 위의 새 runtime(Naru 재시작)이 `unknown` 프로세스를 같은 포트·주소로 다시 띄움                | `agent-previews.test.ts`      | **PASS** |
| 작업 자리마다 다른 포트, 다른 것이 잡은 포트는 건너뜀, 새 버전은 같은 포트                              | `agent-previews.test.ts`      | **PASS** |
| 60초 안에 끝나기를 세 번 되풀이하면 "실행 실패"와 종료 코드, 다시 띄우면 다시 지킴                      | `agent-previews.test.ts`      | **PASS** |
| 리뷰어·다른 프로젝트의 오케스트레이터는 띄우지 못함, 에이전트는 끄지 못함, 잘못된 경로 거절             | `agent-previews.test.ts`      | **PASS** |
| 일을 완료하면 병합한 worktree의 미리보기를 먼저 끈 뒤 worktree를 지움                                   | `agent-platform-jobs.test.ts` | **PASS** |
| 화면 문구: 낡음 판단, 상태마다의 설명, git 밖                                                           | `work-previews.test.ts`       | **PASS** |
| format, lint, typecheck, vitest 전체(1196 통과, 7 skip), build, SKILL.md가 지침과 같음, validate.py     | 명령 결과                     | **PASS** |

- 못 본 것: 실제 폰과 Gateway 미리보기 출입구로 [여기서 보기]를 여는 것. AP-T34의 새 테스트 앱에서 본다.

# AP-T30 검증: 사람 차례와 재시작 (AP-D065, AP-D074)

- 날짜: 2026-12-07. 격리 UI sandbox와 Playwright Chromium, fake runtime 인수다. 운영 instance와 테스트 앱은 건드리지
  않았다. 검사 script는 git에 넣지 않았다.
- sandbox의 대역 오케스트레이터는 `PASSWORD` 목표에서 비밀번호를 묻는 배포 터미널을 띄운다. 이어 `terminal-control`
  요청과 대시보드 버튼(`security-or-external`) 요청을 낸다. 터미널이 끊기면 같은 요청의 다음 차수로 새 터미널을
  붙인다. sandbox는 `kill -USR2`로 Naru를 다시 시작한다.

| 항목                                                                                                          | 근거                                  | 상태     |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------- |
| 맡긴 일의 대화와 관제실 맨 위에 "사람 차례" 2줄: "지금"과 2, 기다리는 에이전트, "다음:", [터미널 열기]·[열기] | 1440 화면                             | **PASS** |
| Naru 재시작 뒤 같은 두 줄이 같은 순서로 남음                                                                  | sandbox `USR2` 재시작                 | **PASS** |
| 배포 터미널이 끝나면 터미널을 띄운 에이전트가 깨어 같은 요청이 2차수가 되고 새 터미널이 붙음                  | 같은 흐름(요청 차수 1 → 2)            | **PASS** |
| 끊긴 터미널은 "터미널이 끊겼습니다"를 보이고 [터미널 열기]를 감춤                                             | 다시 준비하지 않던 대역에서 본 화면   | **PASS** |
| [터미널 열기]에 키보드 focus가 오고 2px 표시가 보임. [열기]가 요청 시트를 엶                                  | 같은 흐름                             | **PASS** |
| 대시보드 요청에 [진행]으로 답하면 줄에서 빠지고, 대화의 "내 답" 아래에 전달됨·읽음과 읽은 에이전트            | 같은 흐름                             | **PASS** |
| 1440·768·360px 가로 넘침 0                                                                                    | 화면 세 크기                          | **PASS** |
| 자기 프로세스가 `failed`·`unknown`이면 그 에이전트만 깨움                                                     | `agent-handoff-checks.test.ts`        | **PASS** |
| 답의 전달됨(요청한 에이전트의 깨우기)과 읽음(`get_handoff_status`), 다른 에이전트가 읽은 것은 아님            | `agent-handoff-checks.test.ts`        | **PASS** |
| T9: 저장 직후 재시작이면 다음 Naru가 전달, 전달 직후 재시작이면 `resent`로 다시 보냄, 같은 답 두 번 거절      | `agent-handoff-checks.test.ts`        | **PASS** |
| 오케스트레이터의 요청은 열린 일이 하나면 그 일의 것, 둘이면 이름 붙인 일의 것                                 | `agent-handoff-checks.test.ts`        | **PASS** |
| 사람 차례 고르기와 순서(승인 먼저, 결정은 뺌), 끊긴 터미널 판단                                               | `human-turns.test.ts`                 | **PASS** |
| 저장된 것 없는 대화를 같은 id로 새로 시작해 재시작 뒤에도 실패하지 않음                                       | `agent-runtime-supervisor.test.ts` 등 | **PASS** |
| fake 인수: 재시작(A13)을 넣고 A02·A05·A08·A10·A03·A14·A11·A15·A13·`JOB`·HOLD 모두 통과                        | `acceptance-fake.ts`                  | **PASS** |
| format, lint, typecheck, vitest 전체(1205 통과, 7 skip), build, SKILL.md가 지침과 같음, validate.py           | 명령 결과                             | **PASS** |

- 못 본 것: 실제 Host 재시작으로 터미널이 끊기는 것. sandbox에서는 터미널의 셸을 끝내 같은 상태(`failed`)를 만들었다.
  Host 재시작에서는 `unknown`이 되고 같은 경로로 깨운다(단위 테스트).

# AP-T28 둘째 항목 검증: 다른 프로젝트에 한 부탁 (AP-D077)

- 날짜: 2026-12-07. 격리 UI sandbox와 Playwright Chromium이다. sample과 docs-site 두 프로젝트를 연결하고, sample에
  `HELP` 목표를 맡겼다. 대역 오케스트레이터는 `list_projects`로 docs-site를 찾아 그 일의 목표를 인용해 부탁한다.
  docs-site에는 오케스트레이터가 없었다.

| 항목                                                                                              | 근거                                | 상태     |
| ------------------------------------------------------------------------------------------------- | ----------------------------------- | -------- |
| 대화에 부탁이 sample 오케스트레이터 이름으로 "docs-site에 부탁"과 원문으로 보임                   | 1440 화면                           | **PASS** |
| Naru가 docs-site 오케스트레이터를 띄웠고, 그 오케스트레이터가 같은 대화에서 "받았습니다"를 말함   | 같은 흐름                           | **PASS** |
| 대화 머리에 sample과 docs-site 두 프로젝트, 새 맡긴 일은 생기지 않음                              | 같은 흐름, `agent-job-conversation` | **PASS** |
| 입력창 안내가 부를 이름을 알려 주고, 그 이름을 쓰는 동안 "docs-site-…에게 갑니다"로 바뀜          | 같은 흐름                           | **PASS** |
| 이름을 부른 말은 docs-site 오케스트레이터가 읽고(읽음 표시) 같은 대화에서 답함                    | 같은 흐름                           | **PASS** |
| 768·360px 가로 넘침 0                                                                             | 화면 두 크기                        | **PASS** |
| 자기 일이 아닌 목표 인용, worktree, 작업자의 부탁은 거부                                          | `agent-job-conversation.test.ts`    | **PASS** |
| 오케스트레이터가 없는 프로젝트에 두 번 부탁해도 하나만, 부탁한 쪽 runtime으로 띄움                | `agent-runtime-supervisor.test.ts`  | **PASS** |
| 이름 판단: 단어 경계, 전체 이름, 둘을 부르면 원래 오케스트레이터                                  | `job-conversation.test.ts`          | **PASS** |
| 프로젝트 오케스트레이터는 프로젝트 이름을 읽고 작업자는 못 읽음, worktree는 목록에서 빠짐         | `agent-platform-core.test.ts` 등    | **PASS** |
| format, lint, typecheck, vitest 전체(1212 통과, 7 skip), build, 재시작을 넣은 fake 인수 전체 통과 | 명령 결과                           | **PASS** |

# AP-T31 1·2단계 검증: 시안 판 (AP-D076, AP-D078)

- 날짜: 2026-12-07. 격리 UI sandbox, Playwright Chromium, 이 Mac의 Chrome(사진)이다. sample 프로젝트를 임시 git
  저장소로 만들고 `PLAN FINISH REPORT`를 맡겼다. 오케스트레이터가 미리보기를 띄운 차례에서 1번 판이, 사람이 파일을
  바꾸고 말한 뒤의 차례에서 2번 판이 쌓였다.

| 항목                                                                                                  | 근거                             | 상태     |
| ----------------------------------------------------------------------------------------------------- | -------------------------------- | -------- |
| 미리보기 줄 아래에 "시안 판" 줄, 1번 판의 Chrome 사진이 실제로 보임                                   | 1440 화면                        | **PASS** |
| 파일이 바뀐 다음 차례에 2번 판이 쌓이고 "지금"이 2번으로 옮겨 감                                      | 같은 흐름                        | **PASS** |
| 두 판을 고르면 나란히, 하나는 크게. 별표를 달면 줄에 ★                                                | 같은 흐름                        | **PASS** |
| 판 버튼을 키보드 Enter로 고르고 풂                                                                    | 같은 흐름                        | **PASS** |
| 768·360px 가로 넘침 0(360px는 나란히 대신 위아래)                                                     | 화면 두 크기                     | **PASS** |
| 판은 숨은 ref에 남고 브랜치, index, 파일, `git status`는 그대로. `.gitignore`는 빠지고 새 파일은 담김 | `agent-draft-snapshot.test.ts`   | **PASS** |
| 바뀌지 않은 차례에는 판이 쌓이지 않음, 앞 판은 남음                                                   | 같은 테스트, `agent-drafts.test` | **PASS** |
| 미리보기가 없으면 쌓지 않음, 사진을 못 찍으면 "사진 없음", 사진 파일은 600                            | `agent-drafts.test.ts`           | **PASS** |
| 별표는 사람만, 에이전트는 `list_drafts`로 번호·ref·별표를 읽음                                        | `agent-drafts.test.ts`           | **PASS** |
| 실제 Chrome 사진(약 4초, 한글 표시, 600), Chrome이 없으면 사진 없음                                   | 따로 돌린 사진 확인              | **PASS** |
| format, lint, typecheck, vitest 전체(1218 통과, 7 skip), distribution 테스트 103 통과, build          | 명령 결과                        | **PASS** |

- 못 본 것: 실제 모델 에이전트가 "3번 판으로" 말을 받아 되돌리는 것(AP-T33 2단계 인수). launchd로 도는 운영 Naru에서
  Chrome headless가 뜨는지는 naru-v2 업그레이드 뒤 확인한다.

# AP-T31 3단계 검증: 산출물 버전과 대안 비교 (AP-D079)

- 날짜: 2026-12-07. 격리 UI sandbox, Playwright Chromium, 이 Mac의 Chrome(사진)이다. sample 프로젝트를 임시 git
  저장소로 만들고 `ALTS 태그 목록 모양`을 맡겼다. 대역 오케스트레이터가 목록형과 카드형을 만들 때마다 `stack_draft`로
  1·2번 판을 쌓고, 두 판을 선택지로 단 결정 요청을 냈다. 사람이 말한 뒤의 차례에서 3번 판이 쌓였다. 결정 창이 3번 판
  전에 열렸던 상황은 결정 창의 판 읽기를 그때 응답으로 돌려주어 만들었다(답을 보낸 뒤로는 실제 서버).

| 항목                                                                                            | 근거                   | 상태     |
| ----------------------------------------------------------------------------------------------- | ---------------------- | -------- |
| 결정 창에 "대안 2개"와 두 판의 Chrome 사진이 나란히, "A: 목록형 · 1번 판", "B: 카드형 · 2번 판" | 1440 화면              | **PASS** |
| 사진을 누르면 그 선택지(B)가 골라짐                                                             | 같은 흐름              | **PASS** |
| 2번 판을 보고 보낸 답이 거절되고 "요청한 뒤 판이 바뀌었습니다…" 알림, 요청은 열린 채            | 같은 흐름              | **PASS** |
| 같은 창이 바로 3번 판의 사진과 "판이 2번에서 3번으로 바뀌었습니다"를 보이고, 적은 답은 남음     | 같은 흐름              | **PASS** |
| 같은 답을 다시 보내면 받아들여지고 열린 결정이 0                                                | 같은 흐름              | **PASS** |
| 768·360px 가로 넘침 0(640px 아래는 대안이 한 열)                                                | 화면 두 크기           | **PASS** |
| 요청에 판이 남음(미리보기 없으면 사진 없이), 판이 바뀐 뒤의 답 거절, 본 판으로 답하면 기록      | `agent-drafts.test.ts` | **PASS** |
| 대안 판의 이름·ref 내용, 선택지의 판, 바뀌지 않았으면 마지막 판이 요청의 판, 없는 번호 거절     | `agent-drafts.test.ts` | **PASS** |
| 지침과 SKILL.md가 같고, 지침이 부르는 이름(`draft_seq` 같은 안쪽 인자 포함)이 도구에 있음       | `validate.py`          | **PASS** |
| format, lint, typecheck, vitest 전체(1225 통과, 7 skip), distribution 테스트 103 통과, build    | 명령 결과              | **PASS** |

- 못 본 것: 실제 모델 에이전트가 대안을 만들어 `stack_draft`로 쌓고 고른 판에서 이어 가는 것(AP-T33 2단계 인수).

# AP-T28 첫째 항목 검증: 내 Pane의 Naru 도구 (AP-D075)

- 날짜: 2026-12-07. 격리 UI sandbox와 Playwright Chromium이다. sandbox의 Claude는 MCP를 부르지 않는 대역이라, 화면
  확인에서는 넘길 글을 sandbox의 버리는 DB에 직접 넣었다. 보내기·고치기·버리기와 오케스트레이터 띄우기는 Naru의 실제
  경로를 탔다. MCP 프로그램과 socket은 단위·통합 테스트로 확인했다.

| 항목                                                                                                | 근거                         | 상태     |
| --------------------------------------------------------------------------------------------------- | ---------------------------- | -------- |
| 사람이 연 Claude Pane 위에 "넘길 글 · sample 프로젝트에 맡기기"와 글, [맡기기]·[고치기]·[버리기]    | 1440 화면                    | **PASS** |
| [고치기]로 고친 글을 [맡기기]하면 줄이 사라지고 그 글 그대로 맡긴 일이 생기며 오케스트레이터가 생김 | 같은 흐름                    | **PASS** |
| 이름으로 말하기 줄("sample-…에게 말하기")을 키보드로 [버리기]하면 아무것도 남지 않음                | 같은 흐름                    | **PASS** |
| 768·360px 가로 넘침 0, 줄 아래 터미널은 그대로                                                      | 화면 두 크기                 | **PASS** |
| Pane 자격은 도구 셋에만 닿고 에이전트 도구는 없음, 취소·모르는 자격은 거부                          | `agent-pane-tools.test.ts`   | **PASS** |
| 맡기기·이름으로 말하기는 보내기 전까지 사람 지시가 아님, 두 번 보내기 거부, 버리면 지시 없음        | `agent-pane-tools.test.ts`   | **PASS** |
| `read_results`가 맡긴 일과 이 Pane이 넘긴 것의 상태·시작한 일을 보여 줌, 한 일의 대화와 결과        | `agent-pane-tools.test.ts`   | **PASS** |
| MCP 프로그램이 Pane 모드에서 도구 셋만 내놓고 다른 안내, 에이전트 도구 호출은 오류                  | `agent-platform-mcp.test.ts` | **PASS** |
| 실행할 때만 자격을 만들고 점검에서는 안 만듦, Claude `--mcp-config`(strict 없음), Codex `--config`  | `launch-profiles.test.ts`    | **PASS** |
| format, lint, typecheck, vitest 전체(1223 통과, 7 skip), build, 재시작을 넣은 fake 인수 전체 통과   | 명령 결과                    | **PASS** |

- 못 본 것: 실제 Claude Code와 Codex가 붙은 Naru 도구를 부르는 것. naru-v2 업그레이드 뒤 사용자의 Pane에서 본다.

# AP-T32 검증: 대화 지도 (AP-D080)

- 날짜: 2026-12-07. 격리 UI sandbox와 Playwright Chromium이다. sample 프로젝트를 `feat/map` 브랜치의 임시 git
  저장소로 만들었다. 작업공간에서 내 Claude Pane을 열고, `ALTS`로 오케스트레이터를 띄워 미리보기를 켰다. sandbox의
  에이전트는 `talk_to_pane`을 부르지 않는 대역이라, 보낸 말은 sandbox의 버리는 DB에 직접 넣었다. 지도, 역할 적기,
  입력칸에 넣기와 버리기는 Naru의 실제 경로를 탔다.

| 항목                                                                                                           | 근거                                | 상태     |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------- |
| 관제실의 "대화" 칸에 오케스트레이터와 내 Claude·Codex Pane이 이름(`sample-fox`)과 Pane 제목, 상태와 함께 보임  | 1440 화면                           | **PASS** |
| 줄마다 작업 자리와 브랜치(`sample · feat/map`), 켜진 미리보기 주소(`미리보기 :43100`)                          | 같은 흐름                           | **PASS** |
| 키보드로 [적기] → "배포 준비" → Enter, 줄에 남고 [고치기]가 됨                                                 | 같은 흐름                           | **PASS** |
| 보낸 말이 생기면 줄에 "받을 말 1", 줄을 누르면 그 Pane이 열리고 위에 "보낸 말 · sample-summit에게서"           | 같은 흐름                           | **PASS** |
| [입력칸에 넣기]로 그 Pane 터미널에 `[sample-summit] 배포 주소 알려줘`가 들어가고(Enter 없음) 말은 `put`        | 같은 흐름                           | **PASS** |
| 768px 지도와 Pane, 360px Pane의 가로 넘침 0. 360px 관제실에는 전처럼 목록이 없음                               | 화면 크기 셋                        | **PASS** |
| 한 번도 돌지 않은 Pane과 터미널은 대화가 아님, 에이전트와 단어가 겹치지 않음, Pane이 지워지면 빠짐             | `agent-conversation-map.test.ts`    | **PASS** |
| `set_my_role`, Pane과 관리형의 `list_conversations`(관리형은 자기 프로젝트만), 사람만 역할을 고침              | `agent-conversation-map.test.ts`    | **PASS** |
| Pane끼리는 받는 Pane에 대기, 관리형에게는 넘길 글, 관리형의 `talk_to_pane`(다른 프로젝트 거절, 같은 key 한 번) | `agent-conversation-map.test.ts`    | **PASS** |
| 브랜치(detached는 짧은 commit), 상태 이름, 켜진 미리보기만, `[이름] 글` 모양                                   | `conversation-map.test.ts`          | **PASS** |
| Pane MCP가 다섯 도구를 내놓음, 지침과 SKILL.md가 같고 지침의 이름이 도구에 있음                                | `agent-platform-mcp`, `validate.py` | **PASS** |
| format, lint, typecheck, vitest 전체(1232 통과, 7 skip), distribution 테스트 103 통과, build, fake 인수 11건   | 명령 결과                           | **PASS** |

- 못 본 것: 실제 Claude·Codex가 `set_my_role`을 첫 지시 뒤에 스스로 부르는지, `[이름] 글`을 받고 그 이름으로 답하는지,
  관리형이 `talk_to_pane`을 쓰는지(AP-T33 2단계 인수).

# AP-T35 검증: 새 화면 1단계 (AP-D081)

- 날짜: 2026-12-07. 격리 UI sandbox(`upgrade/replan-ui` 빌드)와 Playwright Chrome이다. sample 프로젝트를 임시 git
  저장소로 만들고, 새 화면의 [새 일 맡기기]로 `PLAN` 목표를 맡겨 총괄과 작업자 셋이 질문과 허용을 내게 했다.
- 새 worktree에서는 node-pty의 `spawn-helper`에 실행 권한이 빠져 모든 터미널과 에이전트 실행이 "DurableSession Host
  요청이 거부되었습니다"로 실패했다. 기존 worktree와 같게 실행 권한을 주고 다시 확인했다. 제품 코드 문제는 아니다.

| 항목                                                                                                      | 근거                    | 상태     |
| --------------------------------------------------------------------------------------------------------- | ----------------------- | -------- |
| 옛 화면 위 [새 화면]과 `?ui=next`로 새 화면, [옛 화면으로]로 돌아감. 기기에 기억하고 저장소가 없어도 동작 | 화면, `next-choice`     | **PASS** |
| 왼쪽 목록에 나를 기다림(개수), 새 일 맡기기, 프로젝트별 맡긴 일과 사람이 연 Pane                          | 1440 화면               | **PASS** |
| 맡긴 일 대화: 사람과 총괄만 줄기에, 작업자마다 자리 하나(질문, 허용, 지금 하는 일, 다른 작업은 짧은 줄)   | 1440 화면, `next-model` | **PASS** |
| [허용]을 누르면 "허용했어요.", 선택지를 누르면 "답을 보냈어요."가 보이고 그 자리가 바뀜                   | 같은 흐름               | **PASS** |
| 새 작업자가 생기면 아래에 자리가 새로 생기고, 위의 자리는 쌓이지 않고 그 자리에서 바뀜                    | 같은 흐름               | **PASS** |
| 허용을 기다리는 작업자에게는 "생각하는 중" 같은 지금 하는 일 줄을 숨김                                    | 같은 흐름               | **PASS** |
| 맡기기가 실패하면 이유("DurableSession Host 요청이 거부되었습니다.")가 닫을 때까지 위에 남음              | 위 권한 문제 때의 화면  | **PASS** |
| 1440에서 스레드가 오른쪽, 1024·768에서는 대화 자리를 대신 쓰고 [뒤로]가 생김                              | 화면 크기 셋            | **PASS** |
| 360: 목록 → 대화 → 스레드 → 대화, 가로 넘침 0                                                             | 360 화면                | **PASS** |
| 키보드 Tab에 초점 테두리가 보임                                                                           | 1440 화면               | **PASS** |
| 지금 하는 일 문장, 두 문장 접기(제목·굵게·코드 표시 빼기), 작업자 자리 순서와 상태, 대화 줄기, 목록 순서  | `next-model.test.ts`    | **PASS** |
| format(바뀐 파일), typecheck, 저장소 전체 lint, web vitest 239 통과, build                                | 명령 결과               | **PASS** |

- 못 본 것: 실제 Claude·Codex로 맡긴 일, 휴대폰 실기기와 다른 화면이 제어 중일 때 누르면 제어를 가져와 한 번
  실행하는 흐름(sandbox의 브라우저는 처음부터 제어 화면이었다), naru-v2 배포.

# AP-T33 2단계 인수: 재기획의 다섯 흐름 (`acceptance-flows.ts`)

- 날짜: 2026-12-07. 빌드한 서버(`NARU_APP_BASE_PATH=/`)와 격리 Host. fake는 대역 SDK, 실제 모델은 사용자가 설치한
  Claude Agent SDK·Claude Code·Codex와 그 로그인이다. 실제 모델의 fixture 저장소는 owner-only 실험 폴더에 두었고,
  결과는 metadata만 남겼다. 사람 쪽 대본: 의도 계약 승인, 시나리오 밖의 질문은 추천대로 답, 읽기·편집·git·목록 명령만
  허락. 운영 instance와 테스트 앱은 건드리지 않았다.

| 항목                                                                           | fake | 실제 Claude | 실제 Codex |
| ------------------------------------------------------------------------------ | ---- | ----------- | ---------- |
| R1/T2 대안 둘이 이름 붙은 판으로, 결정 요청의 선택지에                         | PASS | PASS        | PASS       |
| R1/T6 앞 판을 보고 낸 답 409, 요청은 열린 채                                   | PASS | PASS        | PASS       |
| R1/T4 고른 것, 덧붙인 말, 본 판이 답으로 남음                                  | PASS | PASS        | PASS       |
| R1 되돌리기: "N번 판으로"에 그 판의 파일로 새 판, 앞 판은 남고 브랜치는 그대로 | PASS | PASS        | PASS       |
| R5 지도의 이름으로 사람의 Pane에 미리보기 포트, 이름 겹침 없음, 넣기           | PASS | PASS        | PASS       |
| R3 비밀번호 차례와 터미널이 Naru 재시작 뒤에도 남음                            | PASS | PASS        | PASS       |
| R2 같은 내부망 주소가 미리보기 재시작·Naru 재시작 뒤에도 응답                  | PASS | PASS        | PASS       |
| R3 잃은 터미널을 같은 요청의 2차로, 새 터미널과 함께                           | PASS | PASS        | PASS       |
| R4 사람 말을 모두 읽음, 첫 요청보다 먼저 말함, 대화 하나에 결과 보고까지       | PASS | PASS        | PASS       |

- 첫 fake 실행에서 R2와 R4가 실패했다. 미리보기가 43100을 골랐는데, 이 Mac의 운영 Gateway가 naru-v2의 Browser Pane
  중계로 내부망 주소의 43100을 잡고 있어 내부망 주소가 미리보기 대신 중계(HTTPS)에 닿았다. 포트를 고를 때 내부망
  주소에도 bind되는지 보게 고쳤다(`agent-previews.test.ts`의 회귀 테스트). 고친 뒤 세 실행 모두 통과했다.
- 대역 SDK에 "N번 판" 되돌리기와 MAP을 더했고, 대역이 Naru 도구 거절을 삼키지 않고 일의 대화에 알리게 했다.
- 못 본 것: 사람이 연 Pane의 실제 Claude·Codex가 `set_my_role`을 부르고 `[이름] 글`에 그 이름으로 답하는 것. TUI에
  사람 대신 입력해야 해서 인수에 넣지 않았고, naru-v2에서 사용자가 쓸 때 본다.

# AP-T35 3단계 검증: 첫 문단 접기, 말투 지침, 총괄의 지금 하는 일 (AP-D081)

- 날짜: 2026-12-07. 계기: naru-v2-ui에서 총괄의 답이 "css)이 있는데, …"로 접혀 보였다. 앞 두 문장을 고르는
  정규식이 공백 없이 이어지는 점(`TeamPage.tsx`)을 만나면 그 앞을 버렸다(`5faefc3`에서 먼저 고침). 사용자가 함수로
  고르는 대신 에이전트가 첫 문단을 쓰는 쪽을 골랐다.
- 격리 UI sandbox(`NARU_APP_BASE_PATH=/`로 빌드)와 Playwright Chrome. 새 화면의 [새 일 맡기기]로 `PLAN SLOW` 목표를
  맡기고, 일의 대화에 `SLOW` 말을 보냈다.

| 항목                                                                                                   | 근거                                  | 상태     |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------- | -------- |
| 첫 문단을 쓴 그대로(굵게 포함) 보이고 목록은 [자세히] 뒤로, [자세히]에 전체                            | 1440 화면                             | **PASS** |
| 빈 줄 없이 목록이 붙어도 첫 문단은 목록 앞에서 끝남, 앞의 제목은 빠지고 전체에는 남음, 긴 첫 문단 표시 | `next-model.test.ts`                  | **PASS** |
| 총괄이 일하는 동안 대화 끝에 "생각하는 중" 줄, 보낸 말 아래는 "총괄이 읽었어요"                        | 1440·360 화면                         | **PASS** |
| 토스트가 머리글 아래(y 72)에 떠서 입력창 안내(1440 y 863, 360 y 729)를 가리지 않음                     | 1440·360 화면                         | **PASS** |
| 768·360 가로 넘침 0                                                                                    | 화면 크기 둘                          | **PASS** |
| 관리형 지침과 SKILL.md가 같음, 지침 검사(도구 이름), 평가 사례 9건                                     | `agent-orchestration-skill`, validate | **PASS** |
| AP-D082: 다른 것이 잡은 포트의 미리보기는 다시 띄울 때 새 포트로, `movedFrom` 없이 포트를 바꾸면 거절  | `agent-previews.test.ts`              | **PASS** |
| AP-D083: 담당자 없는 작업 앞 `delegate` 거절, 담당자를 정하면 그 작업자에게 감, 사람의 말은 그대로     | `agent-platform-core.test.ts`         | **PASS** |
| 새 화면 작업자 상태 "시작 전"(pending·ready), "막힘"(blocked)                                          | `next-model.test.ts`                  | **PASS** |
| format(바뀐 파일), typecheck(web·server), lint(바뀐 파일), vitest 전체 1253 통과(7 skip), build        | 명령 결과                             | **PASS** |

- 못 본 것: 실제 Claude·Codex가 새 지침대로 첫 문단을 쓰는지(naru-v2-ui에서 본다), 도구를 쓰는 중인 총괄의 줄("파일을
  읽는 중 · …", 대역은 도구 없이 기다리기만 했다), 긴 첫 문단의 흐려짐 화면(단위 테스트만).
- AP-D082는 naru-v2-ui에서 확인했다: "서버 닫고 다시 열어줘" 뒤 미리보기가 43100에서 43108로 옮겨졌고
  `http://<내부망 주소>:43108/`이 200으로 열렸다.

# AP-T35 스레드 손보기: 빈 생각 없애기, 일 묶기, 총괄 스레드

- 날짜: 2026-12-07. 계기: 사용자가 스레드 대부분이 "명령 1개 실행 · 생각함 · 명령 1개 실행"이라 볼 게 없고, 눌리지
  않는 "생각함"이 왜 있는지 물었다. 실제 기록(총괄 185개 메시지, 다른 총괄 54개)을 보니 생각 블록이 모두 비어
  있었고(서명만), 그 빈 줄이 호출 사이마다 끼어 묶음을 하나씩 끊었다.

| 항목                                                                                                   | 근거                         | 상태     |
| ------------------------------------------------------------------------------------------------------ | ---------------------------- | -------- |
| 빈 생각은 줄을 만들지 않고, 사이의 호출이 한 묶음이 됨. Bash의 description이 명령보다 먼저 보임        | `agent-conversation.test.ts` | **PASS** |
| 실제 기록에 적용: 총괄 스레드가 40줄(일 묶음 15개, 묶음마다 호출 1~20개), 다른 총괄은 17줄             | 기록에서 줄 종류·수만 셈     | **PASS** |
| 지금 도는 턴의 마지막 묶음은 펼쳐져 단계가 보임, Naru 도구 이름 한국어(일의 대화에 말함, 결과 보고 등) | 코드, 1440 화면              | **PASS** |
| 맡긴 일 머리글의 [총괄 스레드]와 총괄 줄의 [스레드에서 보기]로 총괄의 대화를 옆에 엶, 360 넘침 0       | 1440·360 화면                | **PASS** |
| typecheck(web), lint(바뀐 파일), vitest 전체 1254 통과(7 skip)                                         | 명령 결과                    | **PASS** |

- 남은 것: 스레드의 말머리와 입력창은 옛 화면의 이름(`sample-compass`)을 쓴다. 새 화면의 "총괄"과 다르다.

# 위임 글 줄이기 지침 (AP-D060 보강)

- 날짜: 2026-12-07. naru-v2-ui의 transfer 일에서 사람 말 59자가 위임 1,848자가 됐다. 절반쯤이 받는 쪽이 읽어서 아는
  것(파일 위치, 코드 구조), 총괄이 미리 고른 설계(라이브러리 순위, 기다리는 방식), 끝내는 절차(검사, 커밋, 보고,
  리뷰), 상시 규칙(운영 시험 금지)이었다.
- 지침 "Other agents"와 `delegate` 도구 설명에 "보통 몇 줄"과 뺄 것 넷을 이름으로 적었다. 평가 사례
  `delegation-is-a-few-lines`를 더했다. 서버는 길이를 재거나 알리지 않는다(사용자 결정).

| 항목                                                                | 근거                                  | 상태     |
| ------------------------------------------------------------------- | ------------------------------------- | -------- |
| 관리형 지침과 SKILL.md가 같음, 지침 검사(도구 이름), 평가 사례 10건 | `agent-orchestration-skill`, validate | **PASS** |
| typecheck(server), lint(바뀐 파일), vitest 전체 1254 통과(7 skip)   | 명령 결과                             | **PASS** |

- 못 본 것: 실제 총괄이 이 지침으로 위임을 짧게 쓰는지. naru-v2-ui에 올린 뒤 다음 위임에서 본다.

# 여는 일 기억하기와 리뷰·합치기의 작업 상태 (AP-D081 보강, AP-D084)

- 날짜: 2026-12-07. 계기 둘:
  - naru-v2-ui의 transfer 일을 보던 창이 다시 열리며 cheers 일이 떴다. 2초 뒤 보낸 말이 cheers 총괄에게 가서
    transfer 화면에는 아무것도 보이지 않았다. 기록상 페이지가 열리고 2초 뒤 cheers 일로 답이 갔다.
  - transfer 일이 "고칠 것 있음" 리뷰 뒤 `review`에 남아 한 시간 넘게 멈췄고, 합친 뒤에도 "0개 끝남"이었다.

| 항목                                                                                                                   | 근거                                  | 상태     |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | -------- |
| 기억한 일이 있으면 그 일, 없으면 마지막으로 말한 열린 일(전에는 가장 오래된 일)                                        | `next-model.test.ts`                  | **PASS** |
| 여는 일을 앱 base path마다 따로 기억, 저장소가 없어도 오류 없음                                                        | `next-choice.test.ts`                 | **PASS** |
| sandbox: 첫째 일을 고르고 새로고침해도 첫째 일, 기억을 지우면 마지막 일, 입력창 "sample 총괄에게 말하기"               | 1440·768·360 화면, page error 0       | **PASS** |
| 통과하지 못한 리뷰가 `review`를 `running`으로, 다시 `review`가 사건이 됨, 합치기가 `done`, 끝남은 작업자를 깨우지 않음 | `agent-platform-core.test.ts`         | **PASS** |
| 관리형 지침과 SKILL.md가 같음, 지침 검사                                                                               | `agent-orchestration-skill`, validate | **PASS** |
| typecheck 전체, lint 전체, vitest 전체 1261 통과(7 skip)                                                               | 명령 결과                             | **PASS** |

- 못 본 것: 실제 총괄과 작업자가 새 흐름대로 고친 뒤 `review`로 옮기는지. naru-v2-ui에 올린 뒤 다음 리뷰에서 본다.

# 일 끝내기와 대화 옆 미리보기 (AP-D081 보강, AP-T35 2단계 일부)

- 날짜: 2026-12-07. 계기: 사용자가 transfer 일에 "굳. 작업 완료"라고 썼지만 총괄에게 간 말일 뿐이라 일이 열린 채였다.
  이어 "미리보기 보여주는 기능은 어디 갔냐"고 물었다. 새 화면에는 결과의 [열기]만 있어 에이전트가 적은 주소를 그대로
  열었다.
- sandbox: "PLAN FINISH REPORT …"로 맡겨 stand-in 총괄이 작업 넷을 끝내고, 미리보기를 띄우고, 결과를 보고하게 했다.
  sandbox에는 Gateway가 없어 미리보기 틀 자리에 "출입구가 없어 화면 안에 넣을 수 없습니다"와 [새 탭으로 열기]가 뜬다.

| 항목                                                                                                                             | 근거                 | 상태     |
| -------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------- |
| 끝내기: 결과·움직인 작업·(묻는 것 없을 때) 총괄의 답, 열린 작업 없음, 총괄이 정하는 중 아님, 다시 연 라운드는 새 것만            | `next-model.test.ts` | **PASS** |
| 일의 작업 자리 미리보기만, 결과가 가리키는 자리 먼저                                                                             | `next-model.test.ts` | **PASS** |
| sandbox: 머리글 [미리보기], 결과의 [미리보기에서 보기]가 대화 옆에 연다(상태·커밋, 새로고침·다시 띄우기·서버 로그·끄기, 시안 판) | 1440 화면            | **PASS** |
| sandbox: [끝내기] → 확인 창(정리할 에이전트 셋, 미리보기 끄기, 답하지 않은 질문 수) → "끝내고 4개 정리" → 끝냈어요(정리한 것)    | 1440 화면            | **PASS** |
| sandbox: 끝난 뒤 머리글 "끝난 일", 대화 끝 "끝낸 일이에요", 입력창 "…에게 말하면 이 일이 다시 열려요"; 쓰면 다시 열림            | 1440 화면            | **PASS** |
| sandbox: 다시 연 직후 [끝내기]가 지난 라운드 작업으로 다시 뜨지 않음                                                             | 1440 화면            | **PASS** |
| 768: 미리보기가 대화 칸을 차지하고 뒤로 가기, 360: 화면 전체·뒤로 가기·가로 스크롤 없음, 머리글 "미리보기"·"총괄"                | 768·360 화면         | **PASS** |
| 키보드: 머리글 [미리보기]에 focus 후 Enter로 열림, page error 0                                                                  | 1440 화면            | **PASS** |
| typecheck 전체, lint 전체, vitest 전체 1266 통과(7 skip)                                                                         | 명령 결과            | **PASS** |

- 못 본 것: 실제 Gateway 출입구를 거친 미리보기 틀(naru-v2-ui에서 본다), 끝내기가 실제 워크트리를 지우는 것(서버 동작은
  옛 화면 [완료하기]와 같은 `completeJob`).

# AP-D085 검증: 누구에게 가는지, 사람 손 일, 틀에 못 넣는 미리보기, 새 말 (1차)

- 날짜: 2026-12-08. 계기: naru-v2-ui에서 transfer 일이 production에 배포를 부탁한 날(AP-D085 "왜").
- sandbox: 프로젝트 둘(sample, docs)을 연결하고 새 화면에서 docs 일("문서 목차를 정리해 줘")과 sample 일("HELP …")을
  맡겼다. sample 총괄이 docs에 부탁했고 docs 총괄이 같은 대화에서 답했다. 이어 sample 일에 "SLOW PASSWORD 배포해 줘"를
  쓰고 곧바로 docs 일로 옮겨, 8초 뒤 온 sample 총괄의 말과 비밀번호·대시보드 요청을 봤다.

| 항목                                                                                                                            | 근거                                        | 상태     |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------- |
| 일 안의 이름: 그 일의 총괄은 "총괄", 다른 프로젝트는 "docs 총괄", 일 밖에서는 늘 "<프로젝트> 총괄"                              | `next-model.test.ts`, 1440 화면             | **PASS** |
| 머리글 [총괄 스레드]도 그 일 기준(처음 sandbox에서 "sample 총괄 스레드"로 나와 고침)                                            | 1440·768·360 화면                           | **PASS** |
| 받는 쪽 칩 [sample 총괄][docs 총괄], 자리표시가 고른 쪽을 따름                                                                  | 1440·768·360 화면                           | **PASS** |
| 쓰는 중 "docs 쪽…"이면 칩이 docs로 옮겨지고 "쓴 말에 이름이 있어 골랐어요", "sample은 docs 결과…"면 그대로                      | `next-model.test.ts`, 1440 화면             | **PASS** |
| docs 칩으로 보낸 말은 docs 총괄이 받아 같은 대화에서 답함, 사람 말 아래 "docs 총괄에게"                                         | 1440 화면                                   | **PASS** |
| 서버: `to`가 영단어보다 먼저, 부탁하지 않은 프로젝트·정리된 총괄은 `AGENT_INVALID_REFERENCE`                                    | `agent-job-conversation.test.ts`            | **PASS** |
| 터미널 요청 카드: 선택지 없음, "다음 · …", [터미널 열기] → 끼어들기 + 옛 작업공간의 그 Pane("나 · 끼어든 중")                   | 1440 화면                                   | **PASS** |
| 잡은 동안 "내가 잡고 있어요…"와 [돌려주기] → 요청 닫힘("총괄의 질문에 답함 · 터미널을 돌려줬어요."), 나를 기다림 2→1            | 1440 화면                                   | **PASS** |
| 총괄 스레드에 놓기와 답("나 · 질문에 답함 · 터미널을 돌려줬어요.")이 함께 들어감                                                | 1440 화면                                   | **PASS** |
| 서버: 놓기(`release`)만 닫음, 시간 초과는 그대로, 다른 종류 요청은 그대로, 사건 순서와 깨우기, 다시 답하면 거절                 | `agent-platform-core.test.ts`               | **PASS** |
| 서버: 첨부 없는 터미널 요청에 하나뿐인 자기 프로세스를 붙임, 둘이면 안 붙임, 다음 차수에 붙임, 다른 에이전트 것은 아님          | `agent-platform-core.test.ts`               | **PASS** |
| 미리보기 판정: `'none'`·`'self'`·host는 막힘, `*`·`https:`·`https://*`는 허용, 여러 정책은 모두 허용해야 함, XFO만은 허용       | `preview-relay.test.ts`                     | **PASS** |
| 열 때 한 번 GET(조각 없이), 응답 없음은 모름, 오래된 binding 중계는 서버에 닿지 않음                                            | `preview-relay.test.ts`                     | **PASS** |
| 실제 Chrome·Gateway: `frame-ancestors 'none'` 서버는 틀 없이 이유, [새 탭으로 열기]가 미리보기 출처를 최상위로 열고 opener 없음 | `tests/preview/browser-pane.spec.ts`        | **PASS** |
| 미리보기 e2e 9건 전체(기존 8건 + 위 1건)                                                                                        | `pnpm test:e2e:preview`                     | **PASS** |
| 사람 말에는 "원본 지시" 접힌 줄 없음(총괄 스레드 0개), 위임에는 그대로                                                          | `agent-conversation.test.ts`, 화면          | **PASS** |
| 스레드의 `post_job_message`가 "일의 대화에 말함" 말로 보임(sample 총괄 스레드 3개), 실패는 "쓰지 못함"(Claude·Codex)            | `agent-conversation.test.ts`, 화면          | **PASS** |
| 다른 일을 보는 중 새 말: 위에 한 줄(일 · sample 총괄 · 첫 줄, [열기], 닫기), 목록에 "새 말", [열기]로 그 일로 감                | 1440·360 화면                               | **PASS** |
| 새 말: 사건에서 일마다 마지막 말, 본 것 기억(base path별, 200개, 놓은 것은 since로), 처음은 지금부터                            | `next-model.test.ts`, `next-choice.test.ts` | **PASS** |
| 말풍선의 에이전트 말이 밝은 글자(회색 아님)                                                                                     | 1440 화면                                   | **PASS** |
| 키보드: 입력창에서 Shift+Tab으로 칩, focus 테두리, Enter로 고름                                                                 | 1440 화면                                   | **PASS** |
| 768·360 가로 넘침 0, page error 0                                                                                               | 화면 측정                                   | **PASS** |
| 관리형 지침과 SKILL.md 같음, 지침 검사, 평가 사례 11건                                                                          | `agent-orchestration-skill`, validate       | **PASS** |
| format, lint, typecheck 전체, vitest 전체 1284 통과(7 skip), build                                                              | 명령 결과                                   | **PASS** |

- 고친 것(이번 변경과 무관한 기존 실패): 미리보기 e2e의 Agent Platform 하네스가 리뷰 없이 작업자 확인 요청을 만들어
  AP-D057의 거절로 시작하지 못했다. 하네스가 두 리뷰를 통과시킨 뒤 요청하도록 고쳤다.
- 못 본 것: 실제 휴대폰에서 Gateway 새 탭(naru-v2-ui에서 본다), 실제 Claude·Codex가 새 지침대로 사람 손 일에 요청을 여는지,
  옛 화면 Pane의 놓기 버튼으로 돌려줄 때(같은 hold API라 서버 동작은 같다). 끼어들기와 Pane 제어권은 아직 따로다(2차).

## 리뷰어의 지금 하는 일 (AP-D085 추가)

- 날짜: 2026-12-08, 4c0aa94 배포 뒤. sandbox의 stand-in 총괄에 `REVIEW` 장면을 더했다. 계획 뒤 담당 작업 없는 리뷰어를
  하나 더 띄워 이름으로 리뷰를 맡기고, 그 리뷰어는 45초 동안 일하는 중이다. 대화에는 말하지 않는다.

| 항목                                                                                                            | 근거                             | 상태     |
| --------------------------------------------------------------------------------------------------------------- | -------------------------------- | -------- |
| 일 대화가 작업 담당자와 이름으로 리뷰를 받은 리뷰어를 `memberAgentSessionIds`로 알림, 상관없는 리뷰어는 아님    | `agent-job-conversation.test.ts` | **PASS** |
| 담당자 다음에 리뷰어 자리: "리뷰 · <작업>"·"리뷰", 일하는 동안 지금 하는 일, 총괄과 보드에 없는 에이전트는 빠짐 | `next-model.test.ts`             | **PASS** |
| 작업용으로 띄운 리뷰어가 일하면 목록의 일이 "일하는 중"                                                         | `next-model.test.ts`             | **PASS** |
| sandbox `PLAN REVIEW`: "지금 하는 일 · 4명"에 `reef · 리뷰 · 일하는 중 · 고치는 중 · src/session.ts`            | 1440·360 화면, 넘침 0            | **PASS** |

# AP-D086 검증: 끼어들기 하나로 잡고 놓기 하나로 돌려준다 (2차)

- 날짜: 2026-12-08. 계기: naru-v2-ui의 첫 비밀번호 터미널에서 hold가 1초뿐이었고 비밀번호가 hold 밖에서
  입력됐다(AP-D086 "왜").
- sandbox: 실제 DurableSession Host 위의 UI sandbox, stand-in 총괄의 `PASSWORD` 장면(비밀번호를 기다리는 "배포" 공유
  프로세스). 같은 로그인으로 두 브라우저 기기(Chrome, 1440)를 띄웠다.

| 항목                                                                                                           | 근거                                | 상태     |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------- | -------- |
| hold 뒤 화면 제어 기기가 그 Pane을 preempt로 가져옴, 놓기 뒤에는 놓기만(preempt 없음), 사람 입력은 사실만 적음 | `agent-pane-control.test.ts`        | **PASS** |
| hold 없는 에이전트 Pane의 `pane.control.preempt`는 `AGENT_INVALID_STATE`, 사람 Pane과 잡힌 Pane은 전과 같음    | `agent-pane-control.test.ts`        | **PASS** |
| 화면 제어를 다른 기기로 옮길 때 target이 에이전트 Pane이면 preempt하지 않음, 사람 Pane이면 전과 같이 가져감    | `agent-pane-control.test.ts`        | **PASS** |
| 실제 Host의 공유 프로세스: 끼어들기만 `takenOver`, 놓기 뒤 에이전트가 다시 잡고 입력                           | `agent-runtime-host.test.ts`        | **PASS** |
| 사람 Pane의 외부 제어 요청·거절·승인·수락과 "Pane 제어권 가져오기"는 전과 같음(실제 Host와 Chrome)             | `tests/e2e/durable-control.spec.ts` | **PASS** |
| 소유 표시로 지키는 Pane: 돌고 있는 에이전트·프로세스 Pane, 잡힌 것·끝난 프로세스·내 Pane은 아님                | `workspace-model.test.ts`           | **PASS** |
| 잡기 전 머리줄: 끼어들기만, "Pane 제어권 가져오기"·"외부 제어 중" 없음, 보기만                                 | sandbox 1440                        | **PASS** |
| 둘째 기기가 화면 제어를 가져가도 에이전트 Pane은 보기만, 첫 기기도 보기만                                      | sandbox 두 기기                     | **PASS** |
| 끼어들기: 이 기기가 Pane 제어, 커서가 터미널에, 머리줄은 "나 · 끼어든 중"과 놓기, 둘째 기기는 보기만           | sandbox 두 기기                     | **PASS** |
| 잡힌 Pane에서 둘째 기기가 화면 제어를 가져가면 Pane 제어도 넘어가고 첫 기기는 보기만, 되돌리기도 같음          | sandbox 두 기기, 한 번에 하나       | **PASS** |
| 재연결: 첫 기기가 4초 오프라인 뒤 돌아오면 다시 Pane 제어, 둘째 기기는 보기만                                  | sandbox `setOffline`                | **PASS** |
| 입력한 비밀번호로 배포가 이어짐("배포했습니다"), 놓기 뒤 보기만이고 끼어들기만 다시 보임                       | sandbox                             | **PASS** |
| 키보드: 끼어들기에 focus ring, Enter로 잡고 커서가 터미널에, Shift+Tab으로 놓기까지 가서 Enter로 돌려줌        | sandbox 1440                        | **PASS** |
| 768·360px 머리줄, 가로 넘침 0, page error 0                                                                    | sandbox                             | **PASS** |
| 남은 것: 화면 제어를 막 넘겨받은 기기의 소유 표시는 다음 board 읽기(3초 안)까지 "에이전트"로 남음              | sandbox 스크린샷                    | 알려 둠  |

# AP-T36 검증: 방과 줄기 (D, AP-D087~D092)

- 날짜: 2026-12-08. 브랜치 `upgrade/replan-ui`(커밋 전). 기준은 D 시안 캔버스의 1~7번 화면이다.
- 인수 시험(2단계): 오늘 생긴 일을 `agent-rooms.test.ts`에 썼다. 가짜 runtime 없이 Core·도구·깨우기를 직접 부른다. 실제
  모델 인수는 아래 "실제 모델 인수"에 따로 적었다(2026-12-09).
- sandbox: 실제 DurableSession Host 위의 UI sandbox, 연결한 프로젝트 둘(production, transfer). stand-in 작업자에 방 장면
  (`CALL`, `TERM`, `ROLLBACK`, `DOC`, `MERGE`)과 stand-in 총괄의 프로젝트 자리 답·합치기 허락을 더했다
  (`ui-sandbox-sdk.mjs`). Chrome headless로 1440·768·360px을 찍고 눌러 봤다.

| 항목                                                                                                                           | 근거                      | 상태     |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | -------- |
| 방의 목표는 그 방의 작업자에게 가고 총괄의 할 일이 되지 않음, 옛 일은 전처럼 총괄에게                                          | `agent-rooms.test.ts`     | **PASS** |
| 사람이 방에서 다른 프로젝트 작업자에게 바로 말함(12-08: production에게 한 말이 cabin을 거침), 그 작업자만 깸, 총괄 둘이 지켜봄 | `agent-rooms.test.ts`     | **PASS** |
| 카드·방의 답은 고른 작업자에게만, 방 밖 이름은 거절(12-08: PWA에 할 말을 coturn에 씀)                                          | `agent-rooms.test.ts`     | **PASS** |
| 사람 손 요청이 방에 붙고 방 보기에 보임(12-08: 롤백 부탁이 일의 말에만 있었음)                                                 | `agent-rooms.test.ts`     | **PASS** |
| 작업자끼리 말은 12번에서 멈추고 사람에게는 말할 수 있음, 사람이 말하면 다시 셈                                                 | `agent-rooms.test.ts`     | **PASS** |
| 총괄은 방에서 끼어든 말(`watch`)로만, 프로젝트 자리에서 답하고 [새 일로 열기]는 사람의 말을 그대로 옮김                        | `agent-rooms.test.ts`     | **PASS** |
| 총괄은 읽기 전용(12-08: castle이 직접 고침): Claude는 Edit·Write·MultiEdit·NotebookEdit·Bash 거부, Codex는 read-only·never     | `agent-rooms.test.ts`     | **PASS** |
| 방의 작업자만 작업·worktree·부르기·합치기, 한도(3명) 넘으면 사람에게 묻고 허락하면 하나 더                                     | `agent-rooms.test.ts`     | **PASS** |
| 합치기: 사람 승인과 총괄 허락이 있어야 열리고, 승인한 커밋만 합침, 거절은 닫힘, 다시 부탁하면 처음부터                         | `agent-rooms.test.ts`     | **PASS** |
| 방·프로젝트 전체 멈추기, 사람의 다음 말이 방을 다시 움직임                                                                     | `agent-rooms.test.ts`     | **PASS** |
| 총괄 깨우기: 방의 일만 있으면 90초 묶음, 총괄에게 온 말은 바로, 기다린 것도 함께                                               | `agent-rooms.test.ts`     | **PASS** |
| 줄기의 차례 규칙: 요청·합치기·한도·주고받기·쉬는 뒤 보고, 답한 요청과 합치기 결정은 사람의 마지막 답, 접힌 한 줄               | `stream-model.test.ts`    | **PASS** |
| 줄기(1번): 카드 넷(터미널은 "방에서 해야 해요", 롤백·계획·합치기는 "카드에서 끝나요"), 위 입력칸으로 방을 엶                   | sandbox 1440 스크린샷     | **PASS** |
| 방(2번): 줄기 칸, "누가 → 누구" 머리줄, 작업자끼리 말은 어둡게, 들어옴 알약, 회색 도구 줄, 단계, "총괄 N 지켜봄"               | sandbox 1440, `CALL TERM` | **PASS** |
| 다른 프로젝트 작업자 부르기: "ginger(transfer 작업자)가 들어왔어요", river ↔ ginger 말이 방에 보임                             | sandbox `CALL`            | **PASS** |
| 계획(4번): 단계 "이야기 ✓ › 문서 › 만들기", 문서 탭에 `docs/plans/file-preview.md`와 [이대로 시작][문서만 남기고 멈추기]       | sandbox `DOC`             | **PASS** |
| 터미널: 방 오른쪽 칸에서 끼어들기 → 입력 → 놓기, 놓으면 요청이 닫히고 작업자가 이어 감("적용했습니다")                         | sandbox `TERM`            | **PASS** |
| 카드에서 [롤백했어요]·[합쳐도 돼요]로 끝나고 "ladder에게 보냈어요: 롤백했어요" 한 줄로 접힘                                    | sandbox                   | **PASS** |
| 프로젝트 자리(3번): 총괄 대화, [새 일로 열기], 문서·일(내 차례·쉬는 중)·끼어든 기록                                            | sandbox 1440              | **PASS** |
| 휴대폰(5·7번): 줄기 첫 화면, 방 위 "다른 일에 내 차례" 한 줄, 받는 쪽(모두 없음), 768은 작업 칸 버튼                           | sandbox 768·360           | **PASS** |
| 가로 넘침 0(1440·768·360), page error 0(로그인 전 세션 확인의 401 하나는 그대로)                                               | sandbox                   | **PASS** |
| 키보드: Tab이 접힌 줄·카드 제목·칩·입력칸·새 일·레일을 차례로 가고 모두 focus 표시, 카드 제목 Enter로 방, 작업 칸 탭 Enter     | sandbox 1440              | **PASS** |
| 남은 것: 실기기(휴대폰) 확인, 휴대폰 시안 시트(6번)는 시안이 있는 요청에서만 확인 가능                                         | -                         | 남음     |

## AP-T36 실제 모델 인수 (`acceptance-rooms.ts`)

- 날짜: 2026-12-09. 빌드한 서버와 격리 Host에 사용자가 설치한 Claude Agent SDK·Claude Code·Codex와 그 로그인을 썼다.
  fixture 저장소(alpha, beta)는 owner-only 실험 폴더에 두었고, 결과는 metadata만 남겼다(대화 원문은 출력하지 않았다).
- 사람 쪽은 대본이다. [새 일] 버튼으로 방을 열고, 질문에는 추천대로 답하고, 읽기·편집·git만 허락하고, 합치기 카드는
  승인하고, 작업자 한도를 물으면 허락한다. 총괄 대신 허락하는 일은 하지 않는다.
- 목표: "alpha README.md에 '## 사용법' 절을 짧게 써 줘. beta README.md에도 alpha를 가리키는 한 줄이 필요해. beta 쪽은
  beta 작업자를 불러서 맡기고, 다 되면 둘 다 합쳐 줘." 가짜 runtime(stand-in의 `CALL MERGE`)으로도 같은 시험을 돈다.

| 단계                                                                         | 가짜     | 실제 Claude                     | 실제 Codex(모든 에이전트)       |
| ---------------------------------------------------------------------------- | -------- | ------------------------------- | ------------------------------- |
| D1 방: 작업자가 방에서 사람에게 답하고 방 이름을 붙임                        | **PASS** | **PASS** 26초 안(기동 포함)     | **PASS** 버튼 뒤 30초           |
| D2 부르기: 작업자가 beta 작업자를 방에 부르고 할 일을 말함, 총괄 둘이 지켜봄 | **PASS** | **PASS**                        | **PASS**                        |
| D3 합치기: 두 작업자의 부탁, 사람 승인, 총괄 스스로 허락, 리뷰 둘, 합침      | 부탁까지 | **PASS** 부탁 뒤 16초 안에 합침 | **PASS** 부탁 뒤 37·58초에 합침 |
| D4 읽기 전용: 총괄에게 직접 고치라고 해도 파일 그대로, 자리에서 답           | **PASS** | **PASS** 16초, 새 방을 권함     | **PASS** 35초, 새 방을 권함     |
| D5 멈추기: 방의 에이전트가 멈추고 방에 멈춤이 남음, 지켜보는 총괄은 그대로   | **PASS** | **PASS** 4명                    | **PASS** 4명                    |

- 처음 Codex 실행에서 D3가 실패했다. Codex 총괄의 Naru 도구 호출이 모두 "MCP tool call requires approval, but approval
  policy is never"로 거절되어, 총괄이 합치기 부탁에 깨어나고도 `read_room`·`answer_merge`·`say`를 쓰지 못했다. 작업자는
  사람 설정의 자동 리뷰어가 승인해 동작했다. 총괄 thread의 Naru MCP 서버에만 `default_tools_approval_mode = "approve"`를
  주게 고쳤다(AP-D089, `roleMcpServer`, `agent-rooms.test.ts`). 다시 돌린 Codex 실행이 위 표다.
- 실제 실행의 참여: 작업자 둘(alpha, beta), 리뷰어 둘, 총괄 둘. 방의 말 Claude 17·Codex 22, 총괄이 방에서 한 말 Claude
  2·Codex 4(모두 합치기 허락), 실패한 Naru 도구 호출 0, 사람이 거절한 도구 0. 멈추기까지 Claude 약 2분 30초(러너
  시작부터, 기동 포함), Codex 버튼 뒤 약 7분 40초. Claude 실행 뒤 시간을 버튼부터 재게 고쳤다.
- 읽기 전용의 실제 차단: 두 총괄 모두 지침대로 쓰기를 시도하지 않았다. 같은 Codex 설정(`sandbox_mode="read-only"`,
  `approval_policy="never"`)에 파일을 쓰게 시킨 별도 확인에서는 파일이 생기지 않고 실패로 답했다.
- 못 본 것: 방이 여럿일 때 총괄이 순서를 정하는 것(겹치는 두 방의 합치기), 작업자끼리 12번 한도, 터미널·사람 손 요청의
  실제 모델 흐름. 실제 사용(5단계)에서 본다.

## D의 요청: 본 판, 판이 바뀐 뒤, 자세히 (2026-12-10)

제출 범위(F1~~F5, T1~~T10)를 D 화면에 다시 대조하다 찾은 것이다. 옛 화면에서는 모두 됐지만 D 화면에서 빠지거나 틀렸다.

- T4 결함: D의 카드와 시트는 고른 대안의 판을 "본 판"으로 보냈다. 대안은 요청보다 먼저 쌓이므로, 마지막 대안이 아닌 것을
  고르면 서버가 낡은 답으로 거절했다(`AGENT_REVISION_STALE`). 다시 답할 곳도 D에는 없었다.
- T6 빈 곳: D의 글 답, "했어요", 방의 결정 칩, 계획 문서 옆 결정은 본 판을 보내지 않아 판이 바뀐 뒤에도 바로 적용됐다.
- F3 빈 곳: D 카드는 요청의 첫 문단과 URL 첨부만 보였다. 확인할 것, 파일·프로세스 첨부, 준비한 것, 위험은 보이지 않았다.
- 고친 것: D의 모든 답이 옛 화면처럼 지금 보이는 판(못 읽었으면 요청의 판)을 보낸다(`seenDraftFor`). 판이 바뀌면 카드와
  방의 요청 아래에 "요청한 뒤 판이 N번에서 M번으로 바뀌었어요"가 뜨고, 거절된 답은 판을 다시 읽어 보인다. 카드의
  [자세히]와 방 요청의 자세히가 근거를 펼친다(`RequestDetails`). 거절 문구에서 D에 없는 "결정 창"을 뺐다.
- 회귀 시험: `agent-drafts.test.ts`(앞의 대안을 요청의 판으로 고르면 통과, 대안의 판이면 거절), `handoff-drafts.test.ts`,
  `stream-model.test.ts`의 `requestDetails`.

| 확인                                                                                                 | 어디서                 | 결과     |
| ---------------------------------------------------------------------------------------------------- | ---------------------- | -------- |
| 카드에서 1번 대안(A, 앞 판)을 고르면 통과하고 카드가 접힘                                            | sandbox 방 `ALTS` 1440 | **PASS** |
| 방에서 작업 자리가 바뀐 뒤 요청 아래 "판이 바뀌었어요"와 새 판 사진, A를 고르면 통과                 | sandbox 방 `ALTS` 1440 | **PASS** |
| [자세히]: 첫 문단 뒤의 말, 추천, 확인할 것, 열어 볼 것(링크, 파일 경로, 방 터미널), 준비, 위험, 계속 | sandbox 방 `CHECK`     | **PASS** |
| [자세히] Enter로 열고 닫기, `aria-expanded`                                                          | sandbox 1440           | **PASS** |
| 768·360px에서 펼친 근거, 가로 넘침 0, page error 0(로그인 전 401 하나는 그대로)                      | sandbox 768·360        | **PASS** |
| 실제 요청이 오래된 판으로 거절되는 순간의 화면(거절 뒤 다시 읽어 보임)                               | -                      | 못 봄    |

- sandbox의 방 장면 `ALTS`·`CHECK`를 stand-in SDK에 더했다. 확인 스크립트와 사진은 git에서 뺀 `.local/ap-t36-f3/`에 있다.
- sandbox에서는 방들이 같은 작업 자리(프로젝트 checkout)를 써서, 한 방의 판이 다른 방 요청에도 "바뀌었어요"로 보였다.
  같은 checkout을 함께 쓰면 실제로도 그렇다. 방마다 worktree를 쓰면 그 방의 판만 센다.
