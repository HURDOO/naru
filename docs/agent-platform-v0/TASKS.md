# Agent Platform v0 작업 원장

## 상태

- 목표 명세: [SOURCE_SPEC.md](SOURCE_SPEC.md). 결정: [DECISIONS.md](DECISIONS.md).
- integration branch는 `upgrade/orchestration`이다. 런타임 검증은 `spike/*` branch에서 하고 commit으로
  인계한다(`docs/AGENT_COORDINATION.md`).
- 2026-12-10: 재기획(`upgrade/replan`)과 새 화면·D(`upgrade/replan-ui`, local main 포함)를 이 branch에 합쳤다
  (사용자 결정). 개발은 다시 이 branch에서 하고, 테스트 앱은 naru-v2-ui 하나로 이 branch에서 올린다. naru-next와
  naru-v2는 내려 보관한다. 운영 primary Gateway에 남는 두 경로는 다음 운영 변경 때 뺀다(이번에는 운영을 건드리지
  않는다는 사용자 결정).
- 현재 단계: Phase 6 재기획 MVP(AP-T26~T34, [REPLAN.md](REPLAN.md) §7)와 D(AP-T36·T37).
- 운영 배포, remote push, 운영 instance 변경은 각각 별도 승인이 필요하다.

## 표기

- `[ ]` 대기
- `[-]` 진행 중
- `[>]` 명시적 다음 작업
- `[~]` 보류
- `[x]` 완료·검증

## Phase 0·1: 실사와 기술 검증

### AP-T01. 착수 문서

- [x] 원문 명세를 보존하고, K1~~K5를 결정 기록(AP-D001~~D008)으로 남기고, 이 원장을 만들고, `AGENTS.md`의
      기준 문서에 등록한다.

### AP-T02. 저장소 실사 (Phase 0)

- [x] [AUDIT.md](AUDIT.md)에 기능별 코드 경로를 `implemented / partial / absent / unclear`로 분류하고,
      설계 변경 후보와 위험을 기록한다. 대규모 refactor는 하지 않는다.

### AP-T03. 코드 수준 검증 (V09, V10, V13, V14)

- [x] V09: DurableSession attach, control, stream, lease와 agent caller E2E(격리 Host). Host 계층은 PASS다.
      Naru 계층 E2E는 AP-T12로 넘긴다.
- [x] V10: 사람 입력과 비밀 입력이 observer, 기록, 로그, LLM 컨텍스트에 남는지 경로를 감사하고,
      secure input을 넣을 위치를 정한다(AP-D003). 실제 PTY의 echo-off 경로는 PASS다.
- [x] V13: Gateway 사용자 인증과 agent 인증의 분리, 내부 서비스 노출 여부. 분석까지 했고 구현은 AP-T11이다.
- [x] V14: 기존 Hook, 세션, 워크플로 데이터의 migration 호환성과 이벤트 중복 처리. 분석까지 했고
      migration 실증은 AP-T09다.
- 완료 조건: [VALIDATION.md](VALIDATION.md)에 항목별 상태, 재현 명령, 증거를 기록한다.

### AP-T04. Codex 런타임 검증 (V01, V02, V04, V11, V08 Codex 측)

- [x] 사용자가 `spike/codex-runtime` worktree에서 Sol 또는 Astra로 실행했다. 과제:
      `assignments/codex-runtime/ASSIGNMENT.md`. 2026-10-15에 인수해 병합했다. worker의 decision request(native
      억제)는 AP-D009로 수락했다.
- 완료 조건: `validation/codex-runtime.md`와 `HANDOFF.yaml`을 commit하고 integration이 인수한다.

### AP-T05. Claude 런타임 검증 (V03, V05, V07)

- [x] `spike/claude-runtime`. 완료 조건: `validation/claude-runtime.md`와 `HANDOFF.yaml`을 commit하고
      integration이 인수한다. 2026-10-15에 인수해 `dd723e7`로 병합했다.

### AP-T06. Claude 메시징 검증 (V06, V08 Claude 측)

- [x] `spike/claude-messaging`. 완료 조건: `validation/claude-messaging.md`와 `HANDOFF.yaml`을 commit하고
      integration이 인수한다. 2026-10-15에 인수해 `979ad21`로 병합했다. Codex↔Claude 왕복은 Codex 결과가
      나온 뒤 integration에서 진행한다.

### AP-T07. OpenCode/OmO 검증 (V12)

- [x] `spike/opencode`. 완료 조건: `validation/opencode.md`와 `HANDOFF.yaml`을 commit하고 integration이
      인수한다. 2026-10-15에 인수해 병합했다.

### AP-T08. Gate 1

- [x] V01~V14 결과를 VALIDATION.md에 통합하고, Capability Matrix를 확정한다. `direction-approved`
      결정을 `accepted`로 확정하고 ARCHITECTURE.md를 작성한다. 사용자 결정이 필요한 항목은 한 번에
      모아서 묻는다.
- 선행: AP-T02~T07
- 완료(2026-10-15):
  - VALIDATION.md를 통합했다.
  - Capability Matrix(`apps/server/src/agent-runtime/capabilities.ts`)를 확정했다.
  - AP-D002, D004, D005, D009~D011을 accepted로 바꿨다. AP-D012(SDK 공급)는 사용자 결정 B(사용자가 따로 설치)로 확정했다. ARCHITECTURE.md §6을 작성했다.
  - 사용자 확인 항목은 AP-D013에 기본값과 함께 모았다.
  - 남은 NOT TESTED 항목은 구현 Task로 넘긴다: Codex↔Claude 실제 왕복은 AP-T13·T14, 실제 SSH는 A09다.

## Phase 2: 공통 기반

### AP-T09. 계약과 저장소

- [x] `naru-agent/v1` contract(additive)와 DB migration: instruction, intent contract, plan, agent task,
      run, agent session, handoff, event, artifact, shared process, session holder. 기존 migration 전
      backup 계약을 따른다.
- 진행(2026-10-15):
  - 완료: contract, v20 migration(`apps/server/src/agent-platform/migration.ts`), store, 정책 Core,
    단위 테스트 11개(`apps/server/test/agent-platform-core.test.ts`). 테스트 범위는 원본 지시 연결,
    역할과 scope, 사람 hold, idempotency, revision과 cycle, merge gate, 재시작 뒤 `unknown`,
    이벤트 순서와 cursor, project 삭제, v19→v20 backup 뒤 migration이다.
  - 2026-10-15 완료: terminal Session 바인딩(`agent_sessions.pane_id`), SharedProcess와 hold는 AP-T12·T14,
    worktree 연결(`agent_worktrees`)은 AP-T11에서 v20에 더했다. v20은 아직 어느 운영 instance에도 적용되지
    않았다.

### AP-T10. Event Store와 reconciler

- [x] outbox, idempotency, orchestrator별 lease와 revision check, 재시작 reconcile(`unknown` 상태의
      Run은 런타임에 조회한다).
- 진행(2026-10-15):
  - 완료: AP-T09의 전역 순서 이벤트, cursor, idempotency, 재시작 시 `unknown` 처리.
    `OrchestratorWakeups`와 테스트 5개. 다룬 범위는 오케스트레이터별 in-flight turn 하나, 자기 이벤트
    무시, 사람 hold 중 누적, 빈도 제한, cursor 기반 재전달, main 오케스트레이터 범위, 전달 실패 재시도다.
  - 2026-10-15 추가:
    - 실제 OrchestratorInvoker를 연결했다. supervisor가 orchestrator 대화에 wakeup turn을 넣는다(AP-T16).
    - 재시작 reconciler: Naru가 다시 시작하면 runtime이 스스로 상태를 보고한다. 살아 있는 runner와
      Codex relay는 재접속하며 hello로 진행 중·대기·승인 대기를 알린다. 이것이 probe다.
      - 유예 시간 안에 돌아오지 않은 에이전트는 `unknown`이 된다. 그 에이전트의 진행 중 Run도
        `unknown`이 된다. 다른 에이전트의 Run은 그대로 둔다(A13).
      - Claude TUI 형태는 Pane이 살아 있으면 유지한다.
      - 실행 중에 연결이 끊긴 경우도 같은 규칙을 따른다.
    - 바인딩 없는 Session: 에이전트는 Naru를 거쳐서만 Session을 만든다(AP-D006). 공유 프로세스는
      재시작 때 Host Session과 대조해 없으면 `unknown`으로 둔다.

### AP-T11. Agent identity와 Naru MCP

- [x] Session별 capability, owner-only UDS, stdio MCP bin, L1~L6 도구(AP-D004), 감사 기록.
- 진행(2026-10-15):
  - 완료:
    - capability: 256-bit token을 쓰고 DB에는 digest만 저장한다. revoke할 수 있다.
    - owner-only `AgentSocketServer`. 기존 Codex integration socket과 보안 helper를 공유한다.
    - stdio MCP bin(`agent-mcp-cli`)과 L1 도구 18개. zod 하나로 입력 검증과 MCP schema를 함께 만든다.
    - 테스트: 신원 바인딩, 권한 거부, 위조 인자와 원문 미노출, revoke, MCP stdio 왕복.
    - 실제 Claude Code 2.1.296 왕복(`tests/spikes/agent-platform/claude-mcp-roundtrip.ts`)이 통과했다.
    - browser HTTP API(사람 행위자)는 `agentPlatform` 의존성을 주입할 때만 등록된다. 읽기에는 세션이
      필요하고, 쓰기에는 CSRF와 사람 기기 lease가 필요하다. 테스트 3개.
  - 2026-10-15 L2~L6 완료(세부 범위 AP-D016, proposed):
    - L2: 공유 프로세스 도구(AP-T12)
    - L3: `spawn_agent`, `list_agents`, `get_task_detail`, `interrupt_agent`
    - L4: Handoff 도구, Handoff 요청 시 Web Push. 알림을 열면 Inbox 항목이 열린다.
    - L5: `create_worktree`, `open_pane`
    - L6: `get_merge_gate`, `merge_task`(fast-forward만, push 없음)
    - 테스트:
      - 실제 git 임시 저장소로 worktree 생성, 승인 root 밖 거부, 권한 거부, worktree scope, merge gate,
        더러운 checkout 거부, fast-forward merge, 갈라진 branch 거부, view Pane
      - supervisor interrupt(실제 runner process)
      - Handoff push(service, app 연결, service worker)
    - 이전 "남음"의 native bridge 시작 경로와 Codex MCP 주입은 AP-T13·T14 때 연결했다.
  - 2026-10-15 결함 수정(AP-T18 준비 중 발견):
    - wakeup turn은 orchestrator에게만 갔다. 그래서 위임받은 작업자가 깨어나지 않았다.
      - 이제 모든 관리형 에이전트를 wakeup에 등록한다.
      - 작업 역할은 자기에게 온 일(자기·자기 Task 위임, 배정, 리뷰, 답이 온 Handoff, hold 반환)에만
        깨어난다(`eventConcernsAgent`).
    - 작업자가 읽을 수 있는 지시는 사람 지시뿐이었다. orchestrator의 위임 원문을 읽을 수 없었다.
      - 이제 `get_delegated_work`가 자기·자기 Task에 온 지시 원문과, 그 지시가 따르는 원본 사용자
        지시를 돌려준다(A03).
  - 2026-10-15 추가: AP-D015 native 메시징 bridge를 구현했다. hook 전용 tool, hook bin, settings builder,
    TUI 직접 입력 기록이 들어갔다. MCP bin은 광고한 tool만 전달한다. 테스트 5개와 V06c 실제 세션 검증이
    통과했다.
    - 완료: Naru 시작 경로에 연결했다. Agent Platform은 `NARU_AGENT_PLATFORM=1`일 때만 켜진다.
    - 완료: Codex MCP 주입은 AP-T13에서 thread별 `mcp_servers.naru` 설정으로 했다.

### AP-T12. 쓰기 권리와 Session 확장

- [x] 사람 기기 lease 범위 조정, Session holder와 hold(AP-D005), 에이전트 Session 생성(AP-D006),
      SharedProcess, secure input(AP-D003). 회귀 검증: reconnect, 단일 controller handoff, 권한 거부.
- 진행(2026-10-15):
  - 완료:
    - SharedProcess
      - v20 `agent_shared_processes`와 에이전트 입력 원문 기록 `agent_shared_process_inputs`
      - Core가 먼저 기록한 뒤 실행기가 접힌 terminal Pane을 만들고 명령을 입력한다(AP-D006).
      - `keep: run`인 process는 Run이 끝나면 정지한다.
      - 재시작 뒤에는 살아 있는 Host session에 다시 붙는다.
    - MCP 도구: `start_process`, `send_process_input`(재전송해도 한 번만 입력), `read_process_screen`
      (headless terminal로 텍스트화, 저장하지 않음), `stop_process`, `close_process`(AP-D041), `list_processes`, `spawn_agent`
      (부모 기록, 자기보다 낮은 역할만).
    - holder와 hold
      - 만든 에이전트만 입력할 수 있다. 사람이 hold하면 입력을 queue에 넣지 않고 거부한다.
      - 반환은 명시적 해제, 기기 연결 끊김 유예, 입력 없는 idle 세 경우에 일어난다(`HoldMonitor`,
        `NARU_AGENT_HOLD_IDLE_MS`, `NARU_AGENT_HOLD_DISCONNECT_MS`). 에이전트 대화와 process 모두 같다.
    - 사람 기기 lease의 범위: 에이전트가 운영하는 Pane에는 lease가 있는 기기도 observer로 붙는다.
      hold하면 에이전트가 먼저 제어권을 놓고 기기가 받는다. 반환 시에는 반대 순서다
      (`PaneControlPolicy`). 에이전트 동작은 lease를 거치지 않는다.
    - secure input의 서버 경계: `terminal.input.secure`
      - bytes는 PTY에만 간다. Naru는 사람이 입력했다는 사실만 hold idle 판정에 쓴다.
    - 테스트
      - Core: 기록 순서, 권한 거부, hold 거부, 재전송, spawn, 자동 반환
      - MCP: runtime 없음과 있음
      - WebSocket: observer → controller → observer, secure input
      - 격리 Host: 실제 shell 실행, 화면 읽기, 입력, hold, 재시작 뒤 재접속, 정지
  - 2026-10-15 완료:
    - secure input 입력 UI: shell terminal Pane 도구 모음의 `비밀 입력`. password 입력란에 넣은 값을
      Enter와 함께 `terminal.input`(`secure: true`)으로 한 번만 보낸다. 값은 React state, draft,
      browser 저장소에 두지 않는다. Claude·Codex Pane에는 두지 않는다. 그곳에서는 입력이 모델 prompt가
      되기 때문이다.
    - Host의 입력 중복 제거 fingerprint를 process별 key의 HMAC으로 바꿨다(V10 감사 후속).
    - 검증: [validation/web-ui.md](validation/web-ui.md)의 secure input 항목. 실제 shell `read -s`
      프롬프트에 전달됐고, 격리 sandbox의 Naru DB·Host 상태·로그 어디에도 값이 없었다.
  - 바인딩 없는 Session은 AP-T10 reconciler가 다룬다.

## Phase 3: 런타임 어댑터

### AP-T13. Codex 어댑터

- [x] app-server 기반 Chat channel, GUI↔TUI 전환(V01, V02 결과 방식), native child 추적.
- 2026-10-15: 처음에는 사용자가 실행하는 Sol/Astra worker에게 배정했다(branch
  `feature/ap-t13-codex-adapter`, 과제 `assignments/codex-adapter/ASSIGNMENT.md`). 사용자 요청으로
  integration이 같은 worktree에서 직접 구현했다.
  - 관리형 Codex 에이전트
    - Codex Pane relay가 runner 역할을 맡는다: thread 소유, thread별 MCP 주입, TUI writer gate, 이벤트
      변환, 이력, 재접속.
    - supervisor는 live 전략을 쓴다.
  - 검증: [validation/codex-adapter.md](validation/codex-adapter.md)
    - 가짜 codex 기반 자동 테스트(기본 suite)가 PASS다.
    - 실제 CLI와 `gpt-6-astra` xhigh 인수가 PASS다.
  - probe는 AP-T10에서 한다.

### AP-T14. Claude 어댑터

- [x] SDK 또는 CLI 기반 Chat channel(V03 결과 방식), GUI↔TUI 전환, native child와 메시징 정책.
- 진행(2026-10-15):
  - 완료:
    - `ClaudeSdkPort`: 사용자 설치 SDK를 동적으로 불러오는 loader와 신뢰 검사(AP-D012)
    - `ClaudeRunner`: 이벤트 매핑, 승인 callback, interrupt, 공식 이력 pagination, 원문 미보관. fake port 단위
      테스트 4개.
    - 실제 SDK 0.3.296과 CLI 2.1.296 인수(`tests/spikes/agent-platform/claude-runner-sdk.ts`)가 모두
      통과했다: Naru MCP 호출, tool·파일 승인, 생성 중 interrupt, 이력, 같은 대화 resume.
    - runner 프로세스(`claude-agent-runner`)와 runtime 채널을 만들었다.
      - 실행 token은 agent capability와 분리했고, DB에는 digest만 둔다.
      - runner는 재접속하고, 미확인 이벤트를 bounded로 재전송한다.
      - PTY에는 원문 없는 관찰 console만 출력한다.
    - `ManagedAgentSupervisor`
      - writer gate를 강제하고, Core 상태를 반영하고, 승인과 이력을 다루고, wakeup invoker 역할을 한다.
      - 사람 hold는 Core에서 복원한다.
    - 통합 테스트(실제 runner 프로세스와 fake SDK): Naru 재시작 중 끝난 turn의 결과 전달, 재시작 후 사람
      writer 유지.
    - Host PTY 실행(ARCHITECTURE §6.4)
      - 에이전트 Pane(`claude-agent`)은 작업공간에 접힌 채 들어가고 v20 `pane_id`와 `launch_mode`로
        묶인다.
      - launch 응답은 runner channel env만 더할 수 있다.
    - TUI 전환: stop 후 resume, `SessionStart` 확인, rollback, generation fencing.
    - 시작 경로(`NARU_CLAUDE_AGENT_SDK_PATH`)와 browser API를 연결했다: 생성, 실행, 정지, 상태, 이력,
      Chat turn, interrupt, 승인, 개입과 해제.
    - 검증: [validation/agent-runtime-host.md](validation/agent-runtime-host.md)
      - 격리 Host 통합 테스트와 실제 서버 진입점 boot spike가 모두 PASS다.
      - 이 과정에서 네 결함을 고쳤다: 새 runner 순번, 대기 runner 종료, resume 확인, Node realpath와
        socket stat.
    - 실제 인수 PASS: 실제 SDK runner와 실제 Claude TUI 사이의 Host PTY 전환, 왕복 뒤 대화 기억 유지
    - native child: runner 형태에서 실행 중인 보조 에이전트를 runtime 상태에 관찰 전용(L1/L2, AP-D014)으로
      노출한다. TUI 형태에서는 사람이 TUI에서 직접 다루므로 Naru 관찰은 Pane 화면에 맡긴다.
    - 메시징 정책: bridge hook(AP-D015)을 runner와 TUI 두 형태 모두에 넣는다.
  - 남음(다른 Task에서 처리): main orchestrator 실행 위치(AP-T16), 재시작 probe(AP-T10), 처음 trust하는
    디렉터리의 TUI 전환 확인(사람 테스트)

### AP-T15. OpenCode 어댑터

- [x] 구현 여부와 범위는 V12 결과로 정한다.
- 2026-10-15: v0에서는 미루는 결정안을 AP-D018(proposed)로 남겼다.
- 2026-10-16: 사용자가 AP-D018을 확인했다. 결정은 "v0에서는 만들지 않는다"이다. 이 Task는 결정으로
  끝났고, OpenCode 관리형 어댑터는 구현하지 않았다.

## Phase 4: 오케스트레이션과 UI

### AP-T16. 오케스트레이터 호출과 Skills

- [x] Main과 Project orchestrator의 이벤트 기반 turn 트리거, 비차단 Handoff, review와 intent 검사
      경로, `skills/naru-orchestration`.
- 진행(2026-10-15):
  - wakeup
    - orchestrator 역할의 관리형 에이전트는 대화가 준비되면 wakeup 대상에 등록된다. 이벤트 참조만 담은
      turn을 받는다.
    - 실제 runner process로 확인했다: 사용자의 project 지시, hold 중 누적, 해제 시 한 묶음 전달.
    - 결함 수정: runtime 상태 보고(`agent_session.updated`)가 자기 turn마다 자신을 다시 깨우는
      반복이 있었다. 이제 다른 에이전트의 failed·unknown·stopped만 깨운다.
  - `skills/naru-orchestration`: 공통 규칙과 역할별 규칙
    - 다루는 규칙: 사용자 지시 우선, AP-D014 보조 에이전트, 설계 이탈, handoff 품질, 공유 프로세스와
      비밀(AP-D003), hold
    - 관리형 Claude는 runner의 system prompt와 TUI의 `--append-system-prompt`로 같은 지침을 받는다.
    - `SKILL.md`는 서버 지침과 같은지, 본문의 도구가 실제로 있는지 skill 검증기가 확인한다.
  - main orchestrator: 전역 세션이다. Pane은 사람이 고른 host project의 작업공간에 둔다.
  - 비차단 handoff, review, merge gate 경로는 AP-T09·T11의 Core와 도구를 쓴다.
  - 실제 모델로 하는 오케스트레이터 행동 인수(A02, A03 등)는 AP-T18에서 한다.

### AP-T17. 웹 화면

- [x] Home, Project 그래프, Agent Panel(Chat, TUI, Activity), Inbox, Sessions와 Processes. 모든 조작은
      Core에 연결한다. 1440px, 768px, 360px와 키보드·focus를 확인한다.
- 완료(2026-10-15):
  - 화면: 기존 작업공간 옆의 `에이전트` 탭(`AgentView`, `AgentOverview`).
    - 전체 현황(Home): 프로젝트별 작업 수, 결정 대기, 에이전트와 사람 hold 수, Main Orchestrator
      시작·대화, 전 프로젝트 결정 대기.
    - 프로젝트 개요: Project Orchestrator 시작·대화, 프로젝트 지시 원문 기록과 최근 지시, 의도 계약
      (제안 승인과 현재 계약), 활성 계획, 의존 단계별 작업 그래프. 작업 노드에서 실행, 리뷰, 산출물,
      병합 조건, 기다리는 결정을 연다.
    - Agent Panel: 상태와 writer, 개입(Chat·TUI)과 반환, 지시만 보내기, 승인 대기, 대화(런타임 이력을
      다시 읽음)와 활동(맡은 작업, 상위·하위 에이전트, native 보조 에이전트 관찰, 이벤트) 탭. TUI는
      작업공간의 실제 Pane을 연다.
    - Inbox, 공유 프로세스(개입, 반환, 정지, 터미널 보기).
  - 서버 추가: `GET /api/agent/tasks/:id`(작업과 Run, 리뷰, 산출물, 병합 조건),
    `GET /api/agent/events?latest=1`(최신 page), project 응답의 `pendingIntentContract`. 모두
    추가형이라 기존 consumer는 그대로다.
  - 검증: [validation/web-ui.md](validation/web-ui.md). 격리 sandbox(가짜 runtime)에서 1440px, 768px,
    360px, 키보드·focus, 동적 resize를 확인했다.
  - 남음(AP-T18·AP-T19): Home의 리소스 사용량과 최근 성과 요약은 아직 수집하지 않는다(화면에 그렇게
    표시한다). 실제 Codex 이력이 화면에 그려지는지는 실제 모델 인수에서 확인한다.

## Phase 5: 통합과 실사용 준비

### AP-T18. 인수 테스트 A01~A16

- [x] fake runtime 기반 자동 E2E, 실제 모델 인수, 사용자 Manual Test 절차.
- 결과: [ACCEPTANCE.md](ACCEPTANCE.md)
  - 14개 PASS, 2개 PARTIAL(A01 운영 instance 확인, A09 실제 SSH·ansible)
  - 사용자 절차: [MANUAL_TESTS.md](MANUAL_TESTS.md)
  - 실제 모델(Claude, 사용자 로그인): A02, A04, A08 PASS. A02·A08 run에서는 도구 승인 요청이 한 건도
    없었다. Naru 도구는 묻지 않는다(AP-D017).
- 진행(2026-10-15):
  - fake runtime 인수: `tests/spikes/agent-platform/acceptance-fake.ts`
    - 빌드한 Naru 서버(운영 진입점), 격리 Host, 실제 git 저장소로 실행한다.
    - 에이전트는 puppet이다. Naru가 전달하는 turn마다 시나리오가 tool 호출을 정한다. 호출은 에이전트
      자신의 capability로 한다.
    - A02, A03, A05, A08, A10, A11, A13, A14, A15와 hold 반환이 PASS다.
  - 인수 준비 중 찾아 고친 결함:
    - 작업 역할 wakeup과 위임 원문 읽기(별도 commit)
    - main orchestrator가 project를 찾을 수 없었다 → `list_projects`
    - project orchestrator가 main의 project 위임을 읽을 수 없었다 → `get_delegated_work`가 자기 project에
      온 지시도 돌려준다.
    - Host 한도 같은 Naru 거절이 에이전트에게 `INTERNAL`로 갔다 → 의미 있는 code로 전달한다.
    - 예상하지 못한 tool 실패가 어디에도 기록되지 않았다 → `agent.tool.failed`(tool 이름과 오류 종류만)
    - 실행하지 못한 에이전트가 `starting`·`unknown`에 머물렀다 → `failed`로 바꿔 orchestrator를 깨운다.
    - orchestrator가 writer일 때 도구 승인에 답할 주체가 없어 자율 진행이 멈췄다 → AP-D017(proposed).
      - Naru MCP 도구는 묻지 않는다. 작업 역할은 편집을 묻지 않는다.
      - 명령 승인은 요약과 함께 Inbox와 Agent Panel에 보인다. 사람이 대화를 넘겨받지 않고 답한다.
      - 화면 확인: UI sandbox, 1440px·360px. 요청 요약 "Bash: pnpm test"가 보였다. Inbox에서 답한 뒤 승인
        대기 0건이었고 writer는 orchestrator로 돌아갔다.
  - `pnpm test:e2e`: 29건 중 27건이 PASS다. 실패 2건(`mobile-output-copy:13`, `terminal-stability:56`)은
    문서에 기록된 기존 전체 실행 flaky다. 둘 다 재실행에서 통과했다. 기준 commit에서도 같은 spec을 돌려
    비교했다.

### AP-T19. 파일럿과 운영 문서

- [-] 사용자가 지정한 project 하나를 실제로 투입하고, OPERATIONS, LIMITATIONS, 운영 한도를 결정한다
  (AP-D007). 운영 배포는 별도 승인을 받는다.
- 2026-10-15: [OPERATIONS.md](OPERATIONS.md) 초안과 [LIMITATIONS.md](LIMITATIONS.md)를 썼다.
  - 남은 사용자 결정: pilot project, 운영 한도(동시 에이전트, 예산, wakeup 빈도)
  - 남은 승인: 운영 배포
- 2026-10-16: 사용자가 AP-D013, AP-D016, AP-D017, AP-D018을 확인했다. 바꾼 것은 새 결정으로 구현했다.
  - AP-D019: merge commit으로 통합, 충돌은 되돌리고 거부
  - AP-D020: 관리형 Claude가 사용자 settings를 함께 불러옴
  - AP-D021: 승인 대기를 기존 "입력 필요" 상태와 알림으로 알림
  - 사용자 요청: 운영에 바로 넣기 전에 별도 테스트 앱(기존 Gateway 아래 별도 route)으로 며칠 쓴 뒤
    main에 합친다. 배포 계획과 승인은 별도다.
  - 테스트 앱 준비(배포 전):
    - distribution이 Agent Platform을 켤 수 있게 했다(WV0-D016).
    - 이 branch로 artifact를 빌드했다. 독립 instance intent(같은 Gateway에 별도 app으로 묶음, 자체 Host와
      DB)와 운영 Gateway reconfigure intent를 만들고 read-only plan을 돌렸다.
    - 운영 reconfigure plan은 Gateway와 Naru만 재시작한다. Host는 재시작하지 않는다.
    - 설치 plan은 Claude Agent SDK가 아직 설치되지 않아 blocked다(사용자 설치, AP-D012).
    - 2026-10-16 사용자 지시로 배포했다.
      - Claude Agent SDK 0.3.300을 사용자 전역 npm에 설치했다(optional binary 없이).
      - 테스트 instance(build `5c0def2`)를 설치했다. doctor는 25/25 healthy이고, Agent Platform이 켜졌으며
        v20 table이 생겼다.
      - 운영 Gateway에 `/naru-next` route를 더했다(reconfigure). Gateway와 Naru만 재시작했고 Host는 그대로
        였다. 운영 doctor는 29/29 healthy다. 인증 없는 요청은 다른 앱처럼 Gateway가 401로 막는다.
    - 남은 것: 사용자가 며칠 쓰며 확인(MANUAL_TESTS), 고칠 것 반영(테스트 instance는 Naru만 upgrade), 그 뒤
      main merge와 운영 반영 승인
  - 2026-10-16 테스트 앱 피드백:
    - 오케스트레이터가 셸 명령마다 승인을 물음 → AP-D023(사용자 자신의 권한 모드, 세션 동안 허용, 오케스트레이터
      지침). 사례를 [HUMAN_IN_THE_LOOP.md](HUMAN_IN_THE_LOOP.md)에 기록했다.
    - project 에이전트의 `read_events`가 project를 지정하지 않으면 항상 범위 밖으로 거부됨 → 자기 project를
      기본 범위로 읽게 고쳤다(회귀 테스트 추가).
    - 사용자 승인으로 테스트 앱을 build `815e978`로 올렸다(receipt 3). Host가 실행하는 runner가 바뀌어 그 instance의
      Host·Gateway·Naru가 모두 재시작했고, 에이전트는 다시 실행해야 한다. doctor 25/25.
    - 재시작 뒤 `확인 필요`(unknown)로 남은 에이전트를 관제실 지시가 다시 실행하지 않아 지시가 전달되지 않음 →
      런타임이 떠 있지 않으면 먼저 다시 실행하게 고쳤다. 멈춘 에이전트의 대화는 기록을 읽지 않고 그렇게 알린다.
      build `1a9c884`로 올렸다(receipt 4, Naru만 재시작, doctor 25/25).
    - 다시 실행한 에이전트도 승인을 계속 물음: 이어 가는 세션은 모드를 넘기지 않으면 이전 모드(default)를
      쓴다. 사용자 모드를 읽어 명시적으로 넘기게 고쳤다(AP-D024). 실제 SDK probe로 확인했다. build `51bca5f`로 올렸다(receipt 5,
      Naru만 재시작, doctor 25/25). 떠 있던 에이전트는 다시 시작할 때 새 모드를 받는다.
    - 대화에서 에이전트의 질문 내용이 보이지 않고, 대화로 답해도 질문이 대시보드에 남음 → AP-D025(질문 카드,
      열린 질문을 사람의 turn에 알려 에이전트가 스스로 거둠). build `ce237a6`로 올렸다(receipt 6, Naru만 재시작, doctor 25/25).
    - 배포에서 본 distribution 약점(고치지 않음, Workstation 쪽 후속):
      - 부하가 클 때(load average ~20) maintenance의 Node 아키텍처 확인(10초 제한)이 실패해 upgrade가
        이전 상태로 돌아갔다. 같은 plan으로 다시 하니 성공했다.
      - 실패하고 이전 상태로 돌아간 뒤 maintenance launchd 파일은 돌아가지 않아 doctor가 blocked였다.
        다음 성공한 변경이 바로잡았다.

### AP-T20. 에이전트 화면 재설계 (Figma 시안 v1)

- [x] 사용자가 테스트 앱을 써 본 뒤 기존 에이전트 화면(카드 목록과 데모 같은 채팅)을 거부했고, 다시 그린
      Figma 시안 v1(관제실, 대화, 흐름, 휴대폰 두 화면)을 승인했다(2026-10-16). 이 시안대로 다시 만든다
      (AP-D022). 1440px, 768px, 360px와 키보드·focus를 확인한다.
- 완료(2026-10-16):
  - 화면: `AgentApp`(관제실 `ControlRoom`, 대화 `AgentChat`, 흐름 `FlowView`). AP-T17의 `AgentView`,
    `AgentOverview`, `agent-history`를 대신한다. 구조와 API는 ARCHITECTURE §6.6.1.
  - 서버: `GET /api/agent/board`, `GET /api/agent/agents/:id/instructions`(읽기, 추가형).
  - 검증: [validation/web-ui.md](validation/web-ui.md)의 AP-T20. 격리 sandbox에서 관제실 입력부터 팀
    구성, 승인, 결정, 이어받기까지 실제 경로로 확인했다. vitest 전체, lint, typecheck, format 통과.
  - 테스트 앱 반영: 2026-10-16 사용자 승인으로 naru-next를 build `6482603`으로 upgrade했다(receipt 2). Naru만
    재시작했고 그 instance의 Host·Gateway와 운영 `/naru`는 그대로다. status healthy, doctor 25/25다.
  - 남음: 실제 모델 이력의 표시는 테스트 앱에서 사용자가 확인한다(MANUAL_TESTS 10).

### AP-T21. 맡긴 일 중심 화면 (Figma 시안 v2)

- [-] 맡긴 일 카드, 이 일의 이야기, 단계 안의 사람 버튼, 실시간 활동 줄, 병합 전 확인, 내부망 미리보기
  (AP-D026). 시안 확인 뒤 시작한다. 미리보기 노출은 구체 계획과 승인이 따로 필요하다.
- [-] 계획 먼저와 입력창의 "바로 진행" 전환, 계획서 버전과 부분별 의견, 피드백 항목과 라운드, 완료하면
  작업자·리뷰어 세션 정리, 병합 뒤 작업 브랜치·워크트리 정리(AP-D027, AP-D030, Figma 시안 v3의
  V3-A·B·E·F·M1).
  - 맡긴 일 완료하기와 다시 열기(AP-D036, 2026-10-16): 완료 확인, 그 일의 작업자·리뷰어
    정리, 병합된 워크트리·브랜치 정리, 다시 열면 같은 일의 다음 라운드와 정리한 세션 resume. DB v23
    `agent_jobs`. 구조는 ARCHITECTURE §6.6.4, 검증은 [validation/web-ui.md](validation/web-ui.md)의 AP-D036.
  - 테스트 앱 반영: 2026-10-16 사용자 승인으로 naru-next를 build `9b2147c`로 올렸다(리뷰어 resume 수정, AP-D035와
    함께). Host·Gateway·Naru 재시작, DB v23 마이그레이션(업그레이드 전 자동 백업), status healthy, doctor 25/25.
    첫 적용은 부하가 높을 때 배포 도구의 재검증 plan이 달라져 변경 전에 멈췄고, 같은 digest로 다시 적용했다.
  - 남음: 계획 먼저와 "바로 진행", 계획서 버전과 부분별 의견, 피드백 항목과 라운드 화면.
- 이벤트 범위와 오케스트레이터 하나(AP-D037, 2026-10-16): 에이전트는 자기 범위의 이벤트에만
  깨어난다. 메인은 오케스트레이터가 있는 프로젝트에 둘째를 만들지 않는다. 다시 보낸 깨우기는 표시한다. 화면은
  일하는 오케스트레이터를 보이고 둘이면 번호를 붙인다. 검증은 [validation/web-ui.md](validation/web-ui.md)의
  AP-D037.
  - 테스트 앱 반영: 2026-10-17 사용자 승인으로 naru-next를 build `3e7c4cc`로 올렸다. Naru만 재시작(Host·Gateway는
    그대로), DB 변경 없음, status healthy, doctor 25/25.
  - 주 오케스트레이터(AP-D038, 2026-10-17): 오케스트레이터가 둘인 프로젝트는 계획 소유자, 없으면
    먼저 만든 것 하나에게만 프로젝트 이벤트와 지시를 보낸다. 화면도 같은 것을 보인다. 검증은 같은 문서의 AP-D038.
    2026-10-17 사용자 승인으로 build `ac85a47`을 테스트 앱에 올렸다. Naru만 재시작, DB 변경 없음, status healthy,
    doctor 25/25.
- 멈춘 일 알아차리기와 맡긴 일 카드(AP-D034, 2026-10-16):
  - 테스트 앱 진단의 1~5번: 위임 scope 확인, 사람 말 공유, 깨우기 줄이기, 꺼진 에이전트 다시 실행, 에이전트
    Pane 끄기 막기, 멈춤 알아차리기(오케스트레이터 → 사람, 기기 알림), 오케스트레이터 지침. 구조는
    ARCHITECTURE §6.6.3.
  - 첫 항목 가운데 맡긴 일 카드와 실시간 활동 줄을 했다. 사람이 고른 카드 모양(큰 그림 단계, 나눈 일, 지금
    누가 몇 번의 무엇을)이다.
  - 검증: [validation/web-ui.md](validation/web-ui.md)의 AP-D034. lint, typecheck, vitest 전체 통과.
  - 테스트 앱 반영: 2026-10-16 사용자 승인으로 naru-next를 build `edc95b4`로 올렸다(AP-D033과 함께). Host·
    Gateway·Naru가 재시작했고, DB는 v22로 마이그레이션했다(업그레이드 전 자동 백업). status healthy, doctor
    25/25. 재시작 직전 떠 있던 에이전트는 Naru가 다시 실행했고, 지침은 실행할 때마다 붙으므로 메인
    오케스트레이터도 새 지침으로 떴다. 차례를 받은 적 없는 리뷰어 하나는 저장된 대화가 없어 실패했다.
    `29672b0`에서 새 대화로 시작하게 고쳤고, 다음 업그레이드에 들어간다.
  - 결정을 내 말풍선으로(AP-D035): 질문에 한 답과 의도 계약 승인이 질문한 에이전트의
    대화에 사람의 말풍선으로 보인다. 검증은 [validation/web-ui.md](validation/web-ui.md)의 AP-D035.
  - 남음:
    - 첫 항목의 이 일의 이야기, 단계 안의 사람 버튼, 병합 전 확인, 내부망 미리보기.
    - 메인 오케스트레이터를 중립 디렉터리에서 띄우기는 하지 않았다(AP-D034). 지침으로 대신했다.

### AP-T22. 작업공간 세로 목록 (Figma 시안 v3)

- [-] 가로 탭을 세로 목록(작업공간, 작업공간 추가, 구분선, 개별 Pane)으로 바꾸고, 작업공간을 만들고 고치고
  지우며 Pane을 배치한다. 기본 작업공간은 Claude, 메인 Codex, 터미널이다(AP-D027, V3-C·D·M2·M3).
- [-] 위쪽 메뉴를 "관제실 | 작업공간 | 흐름"으로 합치고(휴대폰 포함), 대화 화면을 에이전트 Pane으로 옮기고,
  맡긴 일 작업공간을 자동으로 만들고 정리한다(AP-D028, V3-G·M2·M4).
- [-] 기존 배치를 "내 배치"로 보존하고 기본 작업공간을 더한다. Pane 소유 표시, 놓기, 이름 바꾸기를
  더한다(AP-D029, AP-D030, V3-H). 실제 instance의 배치 이전은 배포 때 마이그레이션 승인을 받는다.
- 1단계 완료(2026-10-16, 테스트 앱 반영 전):
  - 저장 형식: AP-D031. DB v21 `workspace_views`, `panes.custom_title`, 작업공간 API, board `paneNames`.
  - 화면: 위쪽 메뉴와 휴대폰 메뉴, 세로 목록, 작업공간 만들기·고치기·지우기·끌어 놓기, 기본 작업공간과 빈
    자리, "내 배치", Pane 하나만 보기, 쓰는 사람 표시와 끼어들기·놓기, 이름 바꾸기. 구조는 ARCHITECTURE
    §6.6.2. agent API가 있는 server에서만 켠다.
  - 검증: [validation/web-ui.md](validation/web-ui.md)의 AP-T22 1단계. lint, typecheck, vitest 전체 통과.
  - 남음:
    - 2단계: 맡긴 일 작업공간, 새 프로젝트를 기본 작업공간대로 만들어 실행(AP-D032). 맡긴 일 작업공간은 AP-D043의
      소속을 따른다: 작업자·리뷰어와 그 일의 프로세스는 그 일의 작업공간에, 작업자·리뷰어 cwd는 맡은 worktree,
      Naru가 만든 worktree는 왼쪽 프로젝트 목록에서 빼고 기본 Pane을 만들지 않는다. 대화를 에이전트 Pane으로
      옮기는 것은 AP-D039로 했다(2026-10-17, 검증은 validation/web-ui.md의 AP-D039). 2026-10-17 사용자 승인으로
      build `9cd2de8`을 테스트 앱에 올렸다. Naru만 재시작, DB 변경 없음, status healthy, doctor 25/25. 실제 Claude
      Code TUI로 바꾸는 것은 테스트 앱에서 아직 확인하지 않았다.
    - 큰 대화 기록(AP-D040, 2026-10-17): 스크린샷이 많은 작업자 3과 리뷰어의 대화가 열리지 않던 결함을 고쳤다.
      검증은 validation/web-ui.md의 AP-D040. Claude 쪽(`50e30ec`)은 Naru만 재시작해 올릴 수 있다. Codex
      쪽(`4a8777d`)은 Host가 실행하는 Codex launcher를 바꾸므로 그 업그레이드는 Host까지 재시작한다. 이미 떠 있는
      runner는 예전 코드로 돌므로, 올린 뒤 한 번 다시 띄워야 고친 것이 적용된다. 2026-10-17 사용자 승인으로 build
      `50e30ec`을 테스트 앱에 올렸다. Naru만 재시작, DB 변경 없음, status healthy, doctor 25/25. Codex 쪽은 아직
      올리지 않았다.
    - 띄운 서버 정리(AP-D041, 2026-10-17): 사람에게 보여 준 preview가 결정 뒤에도 남던 것을
      고쳤다. 띄운 에이전트가 Ctrl+C로 끝내고 `close_process`로 터미널을 닫는다. 검증은 validation/web-ui.md의
      AP-D041. 지침과 도구는 에이전트를 다시 띄울 때 들어가며, AP-D042로 Naru가 쉬는 때 다시 띄운다.
    - 올린 수정이 떠 있는 runner에 들어가기(AP-D042, 2026-10-17): 리뷰어 4의 대화가 열리지
      않던 것은 runner가 AP-D040 전 코드로 돌았기 때문이다. 이전 Naru가 띄운 Claude runner는 쉬는 때 한 번 새
      코드로 다시 띄운다. 검증은 validation/web-ui.md의 AP-D042.
    - AP-D041·D042 테스트 앱 반영: 2026-10-17 사용자 승인으로 build `7ca007f`(브랜치에서 Codex 쪽 `4a8777d`만 뺀
      것)를 올렸다. Naru만 재시작, DB 변경 없음, status healthy, doctor 25/25. 오케스트레이터 둘의 runner가 약 2초
      만에 새 release로 다시 떴다.
    - 쌓이는 지시 읽기(AP-D044, 2026-10-17): 에이전트가 읽는 사람 지시·위임·작업에서 완료한 일을 빼고, 일과
      상관없는 말은 최근 20개만 준다. 지침은 지시를 새 지시가 왔을 때와 새 일을 시작할 때 읽게 바꿨다.
    - 대화 최신부터 읽기(AP-D045, 2026-10-17): 처음에 최신 한 쪽만 받고 "이전 대화 보기"로 앞 쪽을 받는다. 받은
      대화는 탭에 남긴다. Claude만이고 Codex는 Host 재시작 업그레이드 때 한다. 검증은 validation/web-ui.md의
      AP-D044·D045.
    - 상시 규칙(AP-D044의 남은 위험): 일 없이 준 "항상 ~해"가 최근 20개 밖으로 밀리는 것은 따로 기능을 두지
      않는다. 사용자 판단(2026-10-18): Claude·Codex의 자체 메모리(CLAUDE.md·AGENTS.md 등)가 맡는다.
    - 위쪽 미리 받기와 Codex 최신부터 읽기(AP-D046, 2026-10-18): 버튼 대신 보고 있는 곳 위에 두 쪽·두 화면을 미리
      받아 그려 두고, 넣을 때 보는 곳을 움직이지 않는다. Codex도 최신 쪽부터 읽는다(Host 재시작 업그레이드, 사용자
      승인). 검증은 validation/web-ui.md의 AP-D046.
    - 차례 중 완료 오판 수정(AP-D047, 2026-10-22): 작업이 모두 끝나도 일의 오케스트레이터가 차례 중이면 "계획"으로
      보이고 완료 확인은 차례가 끝난 뒤 온다. 화면만 바뀌고 API·DB는 그대로다.
    - 다음에 볼 것: 일을 완료할 때 작업자·리뷰어 정리도 오케스트레이터가 하도록(AP-D041 "다음에 볼 것").
    - 내 Pane에 대한 쓰기 요청과 허락(AP-D030): 새 MCP 경로가 필요하다.
    - 편집의 배치 틀 고르기.
  - 꺼진 에이전트 정리(AP-D033, 2026-10-16): 관제실 "꺼진 에이전트 정리", DB v22 `retired_at`. 완료 때 정리와
    다시 열 때 이어 가기는 AP-D036에서 했다. 사람이 직접 정리한 세션을 다시 이어 가는 화면은 아직이다.
  - 테스트 앱 반영: 2026-10-16 사용자 승인으로 naru-next를 build `41be1ad`로 올렸다(receipt 7). contracts·domain이
    바뀌어 그 instance의 Host·Gateway·Naru가 모두 재시작했고, 에이전트는 다시 실행해야 한다. DB는 v21로
    마이그레이션했고(업그레이드 전 자동 백업), 프로젝트 넷 모두 "내 배치"와 "기본"이 생겼다. status healthy,
    doctor 25/25. 운영 `/naru`는 그대로다.

### AP-T23. 채팅 답장과 맡긴 일 안의 확인 (AP-D048)

- [x] 1단계: 채팅은 붙잡지 않는 답장, 붙잡기는 끼어들기·TUI로만. 깨우기는 진행 중 차례를 기다린다. 붙잡은
      에이전트의 질문에 답하면 바로 보낸다. 2026-10-25, 검증은 validation/web-ui.md의 AP-D048 1단계. 계약·DB 변경
      없음. 2026-10-25 사용자 승인으로 build `7d6bbcd`을 테스트 앱에 올렸다(Naru만 재시작, doctor 25/25).
- [x] 2단계: 맡긴 일 작업공간(AP-D043). 자동 생성·정리, 작업자·리뷰어·프로세스 소속, 새 작업자의 cwd, Naru가 만든
      worktree를 프로젝트 목록에서 숨기기. 2026-10-25, 구현 기준은 AP-D049, 검증은 validation/web-ui.md의 AP-T23 2단계.
      계약은 추가형, DB v24. 2026-10-25 사용자 승인으로 build `047230c`을 테스트 앱에 올렸다(Host까지 재시작,
      DB v24, doctor 25/25, 맡긴 일 작업공간 3개 생성).
- [x] 3단계: 확인 요청 확장. 일 연결, 체크리스트, 첨부, 차수, [진행]. 계약·DB·MCP·지침. 2026-10-25, 구현 기준은
      AP-D050, 검증은 validation/web-ui.md의 AP-T23 3단계. 계약은 추가형, DB v25. 2026-10-30 사용자 승인으로
      build `7d2da9a`을 테스트 앱에 올렸다(Host까지 재시작, DB v25, doctor 25/25).
- [x] 4단계: 확인 배치, 세로 목록 "확인 필요", 휴대폰 화면. 1440·768·360px 확인. 2026-10-30, 구현 기준은 AP-D051, 검증은
      validation/web-ui.md의 AP-T23 4단계. 계약·DB 변경 없음. 검증 중 runtime 채널의 한글 깨짐과 맡긴 일 작업공간 저장
      충돌을 함께 고쳤다. 2026-10-30 AP-T24와 함께 테스트 앱에 올렸다(build `21de549`).
- 다음 범위: 브라우저 Pane(미리보기 URL을 Pane으로), 새 프로젝트 기본 작업공간(AP-D032).

### AP-T24. 맡긴 일 결과 확인과 흐름 (AP-D052)

- [x] 결과 보고와 결과 확인. 오케스트레이터의 결과 보고(요약, 확인할 곳, 권하는 테스트 순서, 결정할 것, 바뀐 것,
      에이전트가 확인한 것, 참고), 보고 없을 때 Naru의 보고 요청, 결과 확인 화면([고칠 점 보내기], [잘 됐음, 완료] 뒤 정리
      선택), 맡긴 일 단위 흐름, 결과 확인 알림, 지침. 확인할 곳의 기본은 내부망에 띄운 병합본. 1440·768·360px 확인.
      2026-10-30, 결정은 AP-D052, 검증은 validation/web-ui.md의 AP-T24. 계약은 추가형, DB v26. 같은 날 AP-D053으로
      확인할 곳을 오케스트레이터가 고르게 했다(기본 내부망, 이유와 함께 localhost·Tailscale·주소). 2026-10-30 사용자
      승인으로 AP-T23 4단계와 함께 build `21de549`을 테스트 앱에 올렸다(Host까지 재시작, DB v26, doctor 25/25).

### AP-T25. 브라우저 Pane (AP-D054)

확인할 곳과 `url` 첨부를 새 탭 대신 작업공간의 Pane에서 연다. 대상은 이 컴퓨터의 서버만이다. 결정은 AP-D054,
Gateway 계약은 PI-D021(PI-14), 배포 계약은 WV0-D017이다. `docs/TASKS.md` T37의 첫 범위다.

- [x] 1단계: Gateway 미리보기 출입구(PI-14). 미리보기 listener, ticket, 미리보기 session, 미리보기 principal,
      canonical 출입구의 `Sec-Fetch-Site` 검사, 거부 test. 2026-12-06. 미리보기 port가 없는 Gateway는 이전과 같다.
- [x] 2단계: Naru 중계. `NARU_PREVIEW_ORIGINS`, 자리 임대와 binding, 대상 정책, HTTP·WebSocket 중계,
      `POST /api/previews`. 2026-12-06. 계약은 추가형이다.
- [x] 3단계: 브라우저 Pane 화면. Pane kind `browser`(DB v27), 주소 줄·새로 고침·새 탭, 확인 배치와 결과 확인의
      [여기서 보기], 쓸 수 없는 브라우저·설치의 안내. 1440·768·360px, 키보드·focus 확인. 2026-12-06.
- [x] 4단계: 배포 도구(WV0-D017)와 격리 환경의 전체 경로 검증. Gateway에서 Vite 개발 서버까지 HTTP와 HMR
      WebSocket을 실제 browser로 확인했다(`pnpm test:e2e:preview`). 2026-12-06, 검증은 validation/web-ui.md의
      AP-T25.
- [x] 5단계: 운영 Gateway 반영과 테스트 앱 사용. 사용자 승인 경계다. 순서는 primary Gateway upgrade, primary
      reconfigure(테스트 앱의 `additionalGatewayApps[].previewPorts`), 테스트 앱 reconfigure
      (`externalGateway.previewPorts`)와 upgrade(DB v27 migration)다. 실기기 browser 확인도 여기서 한다.
  - 반영(2026-12-06~07, 단계마다 plan digest로 사용자 승인): primary Gateway를 build `gateway-preview-6ac6221`로
    올렸다(receipt 41, Gateway만 재시작. Host·Naru는 이전 build 그대로). 이 build는 main에서 딴 branch
    `feat/gateway-preview`의 것으로, Gateway와 배포 도구의 미리보기 변경만 담는다. 2026-12-07 사용자 승인으로
    local main에 합쳤다(`00b5f26`, 결정 문서 포함, push하지 않음). primary reconfigure로 테스트 앱에 미리보기 port 4개를 열었다(receipt 42, Gateway만 재시작).
    테스트 앱은 build `3065e25`로 올리고(receipt 20, Host·Gateway·Naru 재시작, DB v27) reconfigure로 미리보기
    출처를 알렸다(receipt 21, Naru만 재시작). 네 번 모두 status healthy, doctor 통과(primary 29/29, 테스트 앱 25/25).
  - 반영 직후 사용자의 첫 사용에서 화면이 뜨지 않았다. 화면의 304 응답에 `frame-src`가 빠져 있었고, 고쳤다
    (원인과 검사는 validation/web-ui.md의 AP-T25). 2026-12-07 사용자 승인으로 테스트 앱을 build `abb8e3e`로
    올렸다(receipt 22, Naru만 재시작, doctor 25/25).
  - 실기기 확인(2026-12-07): 사용자가 Galaxy에서 테스트 앱의 브라우저 Pane으로 이 컴퓨터의 개발 서버를 열어
    확인했다("지금 갤럭시인데 잘 된다"). 기록은 validation/web-ui.md의 AP-T25. Safari·Firefox와 운영 `/naru`
    반영은 이 단계의 범위가 아니다.
- 후속: 외부 사이트를 Pane에서 열기(AP-D054 "외부 사이트는 후속 작업").
- 후속: 미리보기 port를 바꾸는 reconfigure 뒤에도 service worker가 보관한 화면이 새 목록을 쓰게 하기. port 수를
  늘리기 전에 한다.
- 후속: 운영 `/naru` 반영. 브라우저 Pane만 main으로 따로 옮기지 않고, 이 branch를 main에 합칠 때 같이 간다
  (2026-12-07 사용자 결정 "걍 B로 하자 급한거 아님"). 그때 운영 DB migration, Host 재시작 시점과 위의 service
  worker 항목을 함께 다룬다.

## Phase 6: 재기획 MVP (2026-12)

- 범위: [REPLAN.md](REPLAN.md) §7의 1~4단계
- 결정: AP-D055~D072
- 사람 차례(승인, 직접 써 보기, 평가)는 모아서 한 번에 요청한다. MVP는 naru-next가 아니라 새 테스트 앱에 한 번
  올린다(AP-T34, AP-D055).
- 부품(AP-D061~D068)은 `direction-approved`다. 사용자가 구현을 보고 확정하거나 고친다(AP-D072).

### AP-T26. 재기획 확정과 등록 (REPLAN §7 1단계)

- [x] REPLAN을 결정과 Task로 옮겼다. 2026-12-07.
  - §3: AP-D055~D060(accepted)
  - §4: AP-D061~D068(direction-approved, AP-D072)
  - 2단계 구현 기준: AP-D069(accepted, 안 A)
  - 2026-12-07 사용자 결정: 새 테스트 앱(AP-D055), 대화 이름(AP-D070), REPLAN §6의 세 질문(AP-D071), 옛 판은
    사진(AP-D072)
  - Task: AP-T26~T34

### AP-T27. 맡긴 일은 대화 하나: 테스트를 막던 세 가지 (REPLAN §7 2단계)

결정은 AP-D056~D058, D060, D070이고 구현 기준은 AP-D069다.

- [x] 1단계: 입구와 받았음. 관제실 입력은 프로젝트를 고르고 그 프로젝트 오케스트레이터에게 간다. 보내면 그 일의
      대화가 열리고, 기록됨·전달됨·읽음과 오케스트레이터의 이해한 내용·계획이 메시지로 온다. 메인 오케스트레이터를
      새로 만들지 않고 지침에서 뺀다(호환은 AP-D058). 일의 대화에 말하는 이가 여럿이므로 대화 이름(AP-D070)도
      여기서 한다. 2026-12-07, 계약은 AP-D069(추가형, DB v28), 구조는 ARCHITECTURE §6.6.5, 검증은
      validation/web-ui.md의 AP-T27 1단계. 읽지 않은 사람 말도 멈춘 일로 알아차린다(원인 `not-read`).
- [x] 2단계: 작업자 원문 보고. 작업자의 보고와 질문이 원문 그대로 그 일의 대화에 온다. 조각 확인은 리뷰를 통과한
      뒤, 취향 고르기는 리뷰 전에 보인다. 결과 보고와 확인 요청은 메시지 안의 버튼으로 보인다. 2026-12-07, 정한 것은
      AP-D069의 2단계, 검증은 validation/web-ui.md의 AP-T27 2단계. 리뷰 전의 조각 확인은 숨기지 않고 거절한다.
- [x] 3단계: 짧은 위임문과 지침 정리. `naru-orchestration` 지침과 MCP 도구 설명에서 늘 붙이던 안전·절차 문장과 받는
      쪽이 이미 불러오는 규칙을 걷어 낸다. AP-D061에 따라 페르소나 문장도 걷어 낸다. 2026-12-07.
  - 지침: 역할마다 무엇을 보고 결과가 어디로 가는지만 적고, 에이전트를 나누는 여섯 이유와 위임문 기준(AP-D060)을
    더했다. 늘 붙이던 문장("Complexity alone is not a reason to stop", "Naru never pushes", 비밀값 금지 문구 등)을
    뺐다. SKILL.md는 12,787바이트에서 8,601바이트가 됐다(오케스트레이터 지침 10,593자 → 7,144자).
  - `delegate` 도구 설명에 위임문 기준을 넣었다. 입력이 원문 그대로 기록된다는 Naru의 사실에서 나온 비밀값 문구
    (`send_process_input` 등)는 남겼다.
  - `skills/naru-orchestration/scripts/validate.py`가 도구 이름만 알아 이전부터 실패하던 것(`process_id` 등)을 도구
    인자 이름도 받게 고쳤다.
- 완료 조건:
  - 오류·빈 상태: 오케스트레이터가 꺼져 있을 때 맡기기, 읽음이 오지 않을 때, 재시작 뒤 대화 복원, 같은 맡기기의
    재시도(idempotency), 리뷰 전에 낸 조각 확인.
  - lint, typecheck, vitest 전체, build, 관련 e2e. 1440·768·360px와 키보드·focus.
  - fake runtime 인수에 맡기기 고리 하나(받았음부터 결과까지 대화 하나에서 읽기)를 더한다. 실제 모델 인수는 Claude와
    Codex로 한 번씩 돌린다(Codex는 데모 준비). 위임문의 사람 말 대비 길이를 이전(99~150배)과 비교해 기록한다.
- 완료(2026-12-07): 세 단계와 완료 조건을 모두 채웠다.
  - 오류·빈 상태, 전체 검사, 화면 크기와 키보드: validation/web-ui.md의 AP-T27 1·2단계.
  - fake runtime 인수: `JOB`과 바뀐 A02·A14 통과(validation/web-ui.md의 AP-T27 인수).
  - 실제 모델 인수: Claude와 Codex(모든 에이전트) 모두 받았음·읽음·이해한 내용이 첫 위임보다 먼저 왔다. 위임문은
    사람 말의 약 10배(Claude), 3.7\~4.8배(Codex)로 이전 99\~150배에서 줄었다(validation/web-ui.md의 AP-T27 실제 모델).
  - 실제 Codex 작업자가 한 번은 자기 몫을 말하지 않았다. 말하지 않고 실행을 끝내면 `finish_run`의 답에 한 번
    알려 준다.
- 찾은 기존 결함: fake runtime 인수의 A13(재시작)에서 대역 에이전트가 모두 `failed`가 되고 A03이 시간 초과다. 이
  브랜치를 시작하기 전 코드(`50ea652`)에서도 같다. 재시작은 제출 범위 T9와 닿으므로 AP-T30에서 함께 본다.

### AP-T28. 내 Pane에서 맡기기, 프로젝트끼리 부탁, 사람이 바꾼 것 알기

결정은 AP-D058(프로젝트끼리), AP-D059, AP-D071, AP-D075다.

- [x] 사람의 자기 Pane에 맡기기, 결과 읽기, 이름으로 말 걸기를 준다. 넘길 글을 사람이 확인하면 사람 지시로 원문
      저장한다(AP-D075: 사람 Pane의 실행에 붙이는 것을 사용자가 승인했다). 2026-12-07.
  - 사람이 직접 연 Claude·Codex Pane이 실행될 때 Naru MCP(도구 `ask_project`, `talk_to_agent`, `read_results`)가
    붙는다. 그 Pane에만 묶인 자격이고 에이전트 도구에는 닿지 않는다. 사람의 MCP 서버는 그대로 남는다.
  - 넘길 글은 Pane 위의 줄에서 [맡기기]·[보내기], [고치기], [버리기]로 정한다. 보낸 글만 사람 지시가 된다
    (validation/web-ui.md의 AP-T28 첫째 항목). 실제 Claude·Codex가 도구를 부르는 것은 naru-v2에서 본다.
- [x] 프로젝트 오케스트레이터가 다른 프로젝트에 부탁하면 그 부탁은 원래 일의 일부가 된다. 받은 오케스트레이터가 같은
      대화에서 말하고, 사람은 이름으로 부를 수 있다. 받은 쪽도 계획 먼저를 거친다(AP-D077, AP-D071을 바꿈).
      2026-12-07.
  - `delegate`의 프로젝트 범위로 다른 프로젝트에 부탁한다. 자기 프로젝트에 닿은 열린 일의 목표만 인용할 수 있다.
    worktree와 작업자는 거부한다. 받는 프로젝트에 오케스트레이터가 없으면 Naru가 같은 runtime으로 띄운다.
  - 대화에 부탁이 "○○에 부탁"으로 보이고, 받은 오케스트레이터가 같은 대화에서 말한다. 사람의 말은 그 이름을 부르면
    그쪽으로 간다(validation/web-ui.md의 AP-T28 둘째 항목).
- [x] 열린 일이 있는 프로젝트에서 그 일 밖의 커밋, 브랜치 이동, git status 변화를 알아채 그 일의 오케스트레이터와
      대화에 알린다. 2026-12-07.
  - `OutsideChangeWatch`가 20초마다 열린 일이 닿는 프로젝트의 checkout과 사람이 만든 worktree(Naru가 만든 것은 뺀다)를
    본다. 한 번 더 봐서 그대로일 때 한 번만 알린다. 그 checkout의 에이전트가 차례 중이거나 1분 안에 움직였으면 그
    에이전트의 일로 본다.
  - 이벤트 `project.changed_outside`(브랜치, 커밋 수, 파일 수, 200자 안의 경로)가 오케스트레이터를 깨우고, 그 일의
    대화에 조용한 한 줄로 보인다. 파일 내용은 옮기지 않는다.
  - 검증: `agent-outside-changes.test.ts`(실제 git 저장소), `job-conversation.test.ts`.
- 선행: AP-T27 1단계.
- 완료 조건: 권한 거부(허락하지 않은 도구, 다른 프로젝트 범위), reconnect, 변경이 잦을 때 한 번만 알리기, 그 일의
  worktree 변경은 알리지 않기.

### AP-T29. 부품 1: 늘 켜진 미리보기 (AP-D062)

- [x] 작업 자리마다 이름 붙은 주소 하나. 재시작해도 유지하고, 띄운 커밋을 표시하고, 폰과 브라우저 Pane에서 같은
      주소로 연다. AP-T25의 미리보기 자리와 AP-D053의 확인할 곳 위에 쌓는다.
- 제출 범위: F2, F3, T10(미리보기 실행 실패).
- 완료 조건: 재시작 뒤 같은 주소, 서버가 죽었을 때의 표시와 다시 띄우기, 낡은 커밋 표시. 1440·768·360px.
- 구현 기준은 AP-D073이다(proposed. 사용자가 구현을 보고 확정한다).
- 완료(2026-12-07): 완료 조건을 로컬 fixture로 채웠다(validation/web-ui.md의 AP-T29).
  - 재시작 뒤 같은 주소: 같은 기록 위의 새 runtime이 `unknown` 프로세스를 같은 포트로 다시 띄운다(단위 테스트).
    화면의 [다시 띄우기], 죽은 서버의 자동 복구, 끄고 켜기도 sandbox에서 같은 주소였다.
  - 서버가 죽었을 때: "꺼짐 · 곧 다시 띄움"을 보이고 30초 안에 다시 떴다. 바로 끝나기를 되풀이하면 "실행 실패"와
    종료 코드, 서버 로그를 보인다.
  - 낡은 커밋: 바깥 커밋 뒤 "낡음"과 지금 커밋을 보이고, 다시 띄우면 사라졌다.
  - 일을 완료할 때 병합한 worktree의 미리보기를 먼저 끈다(이 변경이 worktree 정리를 막지 않게).
- 남은 것: 실제 폰과 Gateway의 미리보기 출입구로 [여기서 보기]를 여는 것은 sandbox에 출입구가 없어 보지 못했다.
  AP-T34의 새 테스트 앱에서 확인한다.

### AP-T30. 부품 4: 사람 손 대기열 (AP-D065)

- [x] 비밀번호, 버튼, 실기기 확인처럼 사람만 할 일을 한 줄로 보이고 다음 차례를 보인다. 재시작해도 남는다.
- 제출 범위: F4, T9(응답 저장 직후와 전달 직후의 재시작).
- 완료 조건: Host·Naru 재시작 사이에 사람 차례가 남고, 이미 전달한 응답을 다시 적용하지 않는다.
- 구현 기준은 AP-D074다(proposed. 사용자가 구현을 보고 확정한다).
- 완료(2026-12-07): validation/web-ui.md의 AP-T30.
  - 사람 차례: 관제실 맨 위와 맡긴 일의 대화에 순서, 기다리는 에이전트, "다음:"을 보인다. Naru 재시작 뒤에도 같은
    순서로 남았다.
  - 끊긴 터미널: 끊기면 그 줄이 그렇게 말하고, 터미널을 띄운 에이전트가 깨어 같은 요청의 다음 차수로 새 터미널을
    붙였다.
  - T9: 저장 직후 재시작이면 다음 Naru가 전달하고, 전달 직후 재시작이면 "앞서 보냄"으로 다시 보낸다. 같은 답은 두 번
    받지 않는다(단위 테스트). 재시작을 넣은 fake 인수가 모두 통과했다.
  - T7의 답 수신: 대화의 "내 답" 아래에 전달됨·읽음과 읽은 에이전트를 보인다.
- 함께 고친 것: A13 재시작 결함. 저장된 것이 없는 대화를 다시 열 때 같은 id로 새로 시작한다(`080ddc6`). 원인은 fake
  인수의 대역 SDK가 대화를 메모리에만 둔 것이었고, 실제로도 차례가 없던 에이전트에게 같은 일이 생길 수 있었다.

### AP-T31. 부품 2: 시안 판과 산출물 버전·대안 비교 (AP-D063, AP-D067)

- [x] 1단계: 판 쌓기. 숨은 git ref와 화면 사진, 별표. 작업 자리 브랜치를 건드리지 않는다. 2026-12-07.
- [x] 2단계: 판 줄. 옛 판은 사진으로 보인다(AP-D072). 앞 판 고르기, 나란히 보기. 되돌리기와 옛 판 다시 띄우기는
      에이전트가 판 목록 도구와 ref로 한다(AP-D076). 사진은 Naru가 `playwright-core`와 이 Mac의 Chrome으로 찍는다.
      2026-12-07. 구현 기준은 AP-D078(proposed)이고, 확인은 validation/web-ui.md의 AP-T31 1·2단계다. 에이전트가 판으로
      되돌리는 것은 지침과 `list_drafts`까지이고, 실제 모델로는 AP-T33 2단계 인수에서 본다.
- [x] 3단계: 산출물 버전과 대안 비교. 확인 요청에 판을 기록하고 판이 바뀌었으면 다시 확인하게 한다(T6). 대안 2~4개를
      판으로 나란히 열고, 고른 대안과 추가 요청을 기록한다(T2, T4). 2026-12-07. 구현 기준은 AP-D079(proposed)이고,
      확인은 validation/web-ui.md의 AP-T31 3단계다. 에이전트가 대안을 쌓고 고른 판에서 이어 가는 것은 지침과
      `stack_draft`까지이고, 실제 모델로는 AP-T33 2단계 인수에서 본다.
- 제출 범위: F1, T2, T4, T6.
- 선행: AP-T29(미리보기).
- 완료 조건: 판 ref가 작업 브랜치와 병합에 섞이지 않는다. 사진을 못 찍으면 그렇게 보인다. 에이전트가 되돌린 뒤에도 앞
  판이 남는다.
- 후속: 옛 판을 정적 HTML 같은 형태로 저장해 서버 없이 띄우기(AP-D072).

### AP-T32. 부품 3: 대화 지도 (AP-D064)

- [x] 대화마다 이름, 한 줄 역할, 작업 자리, 미리보기, 상태를 보인다. 사람이 직접 연 대화도 넣는다. 대화끼리 이름으로
      말을 건다. 2026-12-07. 구현 기준은 AP-D080(proposed)이고, 확인은 validation/web-ui.md의 AP-T32다. 실제
      Claude·Codex가 `set_my_role`·`talk_to_agent`·`talk_to_pane`을 부르는 것은 AP-T33 2단계 인수에서 본다.
- 제출 범위: F5.
- 이름은 AP-D070으로 정했고 AP-T27 1단계에서 만든다.

### AP-T33. 제출 범위 대조와 인수 시나리오 (AP-D068)

- [x] 1단계: 제출 범위의 F1\~F5, T1\~T10을 지금 구현과 대조한다. 이미 되는 것, 위 Task가 채우는 것, 빈칸을 ACCEPTANCE.md에
      적는다. AP-T29를 시작하기 전에 한다. 2026-12-07, ACCEPTANCE.md의 "제출 범위 대조". 됨 4(F3, T3, T5, T8), 부분
      9, 빈칸 2(T6, T9).
- [x] 2단계: REPLAN §4.4의 다섯 흐름을 인수 시나리오로 만든다. fake runtime 인수와 실제 모델 인수를 나눠 기록한다.
      2026-12-07. `tests/spikes/agent-platform/acceptance-flows.ts`(R1 시안, R2 써 보기, R3 사람 손, R4 맡기기, R5 병렬).
      fake, 실제 Claude, 실제 Codex(모든 에이전트) 모두 9/9 통과. T1\~T10을 무엇으로 확인했는지는 ACCEPTANCE.md의
      "재기획 흐름 인수". 찾은 결함: 미리보기 포트가 Gateway의 Browser Pane 중계 포트에 가려졌다(고침).
- 완료(2026-12-07): 두 단계와 완료 조건을 채웠다. F1\~F5, T1\~T10이 모두 됨이다.
- 완료 조건: T1~T10이 모두 실제 연결 테스트나 재현 가능한 가상 이벤트 테스트로 통과하고, 어느 쪽인지 표시한다.

### AP-T34. 새 테스트 앱 반영과 실제 사용 (REPLAN §7 4단계)

- [ ] naru-next가 아니라 새 테스트 앱 instance에 올린다(AP-D055). 사용자 승인을 한 번에 요청한다: 새 instance
      설치, primary Gateway의 경로와 미리보기 포트 추가(primary reconfigure), 실기기 확인. naru-next는 그대로 둔다.
- [ ] 사용자가 실제 일로 써 본다(네 고리와 병렬). 그 기록이 평가 자료가 된다.
- 선행: AP-T27~T33.
- 2026-12-07: 사용자가 바뀐 컨셉을 빨리 보고 싶어 해서 AP-T30 뒤에 먼저 올린다. 새 앱은 `naru-v2`(`/naru-v2`)이고,
  AP-T31~T33은 그 위에 업데이트로 올린다.
  - 같은 날 사용자 승인으로 올렸다. build `naru-v2-beb19dd`(naru-v2 receipt 1). primary reconfigure(receipt 43)는
    `/naru-v2` 경로와 미리보기 포트 43100~43103만 더했고 Gateway만 재시작했다. naru-next와 운영 `/naru`는 그대로다.
  - 같은 날 업그레이드 `naru-v2-3adacb5`(naru-v2 receipt 2, DB v30→v32): 다른 프로젝트 부탁(AP-D077), 시안
    판(AP-T31 1·2단계), 내 Pane의 Naru 도구(AP-D075). naru-v2의 Host까지 재시작했다.
  - 같은 날 업그레이드 `naru-v2-0680d95`(naru-v2 receipt 3, DB v32→v34): 확인할 판과 대안 비교(AP-T31 3단계),
    대화 지도(AP-T32), 미리보기 포트 수정(AP-T33 2단계, 새 미리보기는 43104부터). naru-v2의 Host까지
    재시작했다. healthy, doctor 25/25.
  - 남은 것: 사용자의 로그인 뒤 화면 확인과 실기기 확인, 실제 사용. 사람 Pane의 Claude·Codex가 `set_my_role`을
    부르거나 `[이름] 글`에 답하는 것은 실제 사용에서 본다.
- 열린 질문(REPLAN §6): 제출 범위의 평가 6건을 어떤 비교로 할지. 데모 방식은 별도 논의에서 정한다.

### AP-T35. 새 화면 실험 (AP-D081, 시안 C)

- [x] 1단계: 기기마다 고르는 새 화면. 대화 목록, 나를 기다림, 맡긴 일 대화(말풍선, 작업자마다 그 자리에서 바뀌는
      자리, 지금 하는 일 한 줄, 그 자리에서 답하기), 작업자 스레드, 새 일 맡기기. 2026-12-07, 브랜치
      `upgrade/replan-ui`. 확인은 validation/web-ui.md의 AP-T35다.
- [ ] 2단계: 대화 옆 작업 자리. 미리보기와 시안 판(AP-T31), 필요할 때 터미널. 사람이 연 Pane 대화를 새 화면에서 연다.
  - 미리보기와 시안 판은 넣었다(2026-12-07, 사용자가 "미리보기 보여주는 기능은 어디 갔냐"고 물음). 머리글
    [미리보기]와 결과의 [미리보기에서 보기]가 대화 옆에 연다. 남은 것: 터미널, 사람이 연 Pane 대화, 확인 요청의 첨부.
    확인은 validation/web-ui.md의 "일 끝내기와 대화 옆 미리보기"다.
- [x] 3단계: 에이전트 말투 규칙을 지침(`skills/naru-orchestration/SKILL.md`, 관리형 지침 같은 글)에 넣는다.
      "Talking to the person": 첫 문단은 결론 한두 문장, 빈 줄 다음 자세한 것, 대화체, 한국어는 해요체. 화면은 앞 두
      문장을 고르는 대신 첫 문단을 쓴 그대로 보인다. 총괄의 지금 하는 일 한 줄, 토스트 자리, `upgrade/replan`(미리보기
      포트 수정) 합침도 함께. 2026-12-07, 사용자가 지침도 이 브랜치에서 하라고 했다. 확인은 validation/web-ui.md의
      AP-T35 3단계다. 실제 Claude·Codex가 지침대로 쓰는지는 naru-v2-ui에서 본다.
- 곁가지(AP-D082): naru-v2-ui의 미리보기가 운영 Gateway 중계의 포트(43100)에 남아 내부망 주소로 열리지 않았다. 다시
  띄울 때 그 포트가 막혀 있으면 한 번 옮긴다. 회귀 테스트는 `agent-previews.test.ts`. naru-v2-ui에서 43100 → 43108로
  옮겨져 내부망 주소가 열리는 것을 확인했다.
- 곁가지(AP-D083): naru-v2-ui에서 담당자 없는 작업 앞으로 맡긴 일이 아무에게도 가지 않아 작업자 둘이 한 번도 일을
  시작하지 않았다. 그런 `delegate`를 거절하고(자동 지정은 하지 않는다), 새 화면에 "시작 전"·"막힘"을 보인다. 회귀
  테스트는 `agent-platform-core.test.ts`.
- 곁가지(AP-D060 지침 보강): naru-v2-ui에서 사람 말 59자가 위임 1,848자가 됐다(AP-D060 배경의 18자 → 1,778자와 같은
  꼴). 지침과 `delegate` 도구 설명에 "보통 몇 줄"과 뺄 것(읽으면 아는 파일·구조, 받는 쪽이 고를 설계, 끝내는 절차,
  상시 규칙)을 이름으로 적고 평가 사례를 더했다. 서버가 길이를 재거나 알리지는 않는다(사용자 결정, 2026-12-07).
- 곁가지(AP-D084): naru-v2-ui의 transfer 일이 "고칠 것 있음" 리뷰 뒤 작업이 `review`에 남아 총괄이 깨지 않고 한 시간
  넘게 멈췄고, 합친 뒤에도 "0개 끝남"이었다. 통과하지 못한 리뷰는 작업을 `running`으로, 합치기는 `done`으로 옮긴다.
  회귀 테스트는 `agent-platform-core.test.ts`.
- 곁가지(AP-D081 여는 일): 다시 열린 새 화면이 보던 transfer 일 대신 가장 오래 말하지 않은 cheers 일을 띄워 사람의
  말이 다른 총괄에게 갔다. 보던 일을 기억하고, 없으면 마지막으로 말한 열린 일을 열고, 입력창에 받는 총괄을 보인다.
  회귀 테스트는 `next-model.test.ts`·`next-choice.test.ts`.
- 곁가지(AP-D081 일 끝내기): 사용자가 transfer 일에 "굳. 작업 완료"라고 썼지만 총괄에게 간 말일 뿐이라 일이 열린 채였다.
  새 화면에 [끝내기]와 확인 창(정리할 것을 고르고, 끝낸 뒤 정리한 것·남긴 것)을 넣고, 끝난 일에 쓰면 다시 연다. 회귀
  테스트는 `next-model.test.ts`.
- 곁가지(AP-D085, 2026-12-08 1차): naru-v2-ui에서 transfer 일이 production에 배포를 부탁한 날 나온 것. 다른 총괄
  이름, 받는 쪽 칩(`JobReplyToRequest.to`), 터미널 요청 카드와 돌려주면 닫히는 요청·자동 첨부, 틀에 못 넣는 미리보기의
  안내와 Gateway 새 탭(`OpenPreviewResult.framing`), 사람 말의 원본 지시 줄 없애기, 사람 손 일은 요청도 여는 지침,
  다른 일의 새 말 표시와 한 줄 알림, 스레드의 `post_job_message` 말, 말풍선 글 색. 회귀 테스트는 `next-model.test.ts`,
  `next-choice.test.ts`, `agent-conversation.test.ts`, `agent-job-conversation.test.ts`, `agent-platform-core.test.ts`,
  `preview-relay.test.ts`, 실제 브라우저와 Gateway는 `tests/preview/browser-pane.spec.ts`. 확인은 validation/web-ui.md의
  AP-D085다.
- 곁가지(AP-D086, 2026-12-08 2차): 에이전트 Pane을 잡는 길을 "끼어들기" 하나로 합쳤다. 끼어들면 hold와 그 기기의
  Pane 제어가 함께 오고, 놓으면 둘 다 돌아간다. hold 없는 Pane 제어 가져오기와, 화면 제어를 옮기며 에이전트 Pane을
  가져가는 것은 서버가 막는다. 회귀 테스트는 `agent-pane-control.test.ts`, `agent-runtime-host.test.ts`,
  `workspace-model.test.ts`. 확인은 validation/web-ui.md의 AP-D086이다.
- [ ] 4단계: 사용자가 naru-v2에서 써 보고 확정하면 옛 화면의 겹치는 곳을 걷어 낸다. 확정 전에는 지우지 않는다.
- 진단과 시안: 화면 진단 artifact, 시안 canvas(A 덜어내기, B 말풍선과 실시간, C 스레드와 말투). 둘 다 비공개다.

### AP-T36. D: 방과 줄기 (AP-D087~D092)

- [x] 1단계: 컨셉 보고(D_CONCEPT.md)와 결정(proposed). 2026-12-08, 사용자가 "일단 만들어보고 확인"으로 승인.
- [x] 2단계: 오늘(2026-12-08) 생긴 일을 인수 시험으로 쓴다. 방에서 다른 프로젝트 작업자에게 바로 말하기, 카드의 답은 그
      카드의 작업자에게만, 총괄은 읽기 전용, 비밀번호 요청은 방의 터미널, 사람 손 요청은 줄기 카드, 다른 방의 차례는
      방에 있어도 보임, 총괄의 지금 하는 일은 방에 없음.
  - 2026-12-08: Core·도구·깨우기 수준은 `agent-rooms.test.ts`(17), 화면 규칙은 `stream-model.test.ts`, stand-in runtime으로
    실제 Host 위의 흐름은 UI sandbox의 방 장면이다.
  - 2026-12-09: `tests/spikes/agent-platform/acceptance-rooms.ts`(D1 방, D2 부르기, D3 합치기, D4 읽기 전용, D5 멈추기).
    가짜, 실제 Claude, 실제 Codex(모든 에이전트) 모두 5/5(가짜의 D3는 부탁과 허락까지). 찾은 결함: Codex 총괄의 Naru
    도구가 `approval never`에 모두 거절됨(고침, AP-D089). 터미널·사람 손 요청은 가짜 runtime(sandbox 장면과
    `agent-rooms.test.ts`)으로만 봤다. 기록은 validation/web-ui.md의 "AP-T36 실제 모델 인수".
- [x] 3단계: 서버. 방과 방의 말(AP-D088), 방의 작업자 권한과 읽기 전용 총괄(AP-D089), 합치기 조건과 줄
      세우기(AP-D090), 멈춤 장치와 한도(AP-D091), 지침. 2026-12-08, DB v35, 계약 `naru-agent/v1/room`.
- [-] 4단계: 화면(AP-D092). 줄기, 방(작업 칸 포함), 프로젝트 자리, 휴대폰. 1440·768·360px와 키보드.
  - 2026-12-08: 줄기·방·작업 칸(문서, 터미널, 미리보기, 변경)·프로젝트 자리·휴대폰을 `?ui=d`로 붙였다. sandbox에서 시안과
    나란히 봤다(validation/web-ui.md의 AP-T36). 키보드만으로 다니기도 확인했다. 남은 것: 실기기, 휴대폰 시안
    시트(6번)를 시안이 있는 요청으로 확인.
  - 2026-12-10: 제출 범위를 D 화면에 다시 대조해 고쳤다. 앞의 대안을 고르면 거절되던 것(T4), 본 판 없이 바로 적용되던
    답(T6), 카드에 없던 근거(F3, [자세히]). 확인은 validation/web-ui.md의 "D의 요청: 본 판, 판이 바뀐 뒤, 자세히". F2(요청에
    맞춘 화면 배치)는 D에서 필요한지 사용자가 더 생각하기로 했다.
- [-] 5단계: naru-v2-ui에 올려 새 일부터 D로 써 본다. 배포는 매번 사용자 승인을 받는다.
  - 2026-12-09: 사용자 승인("배포부터 하자")으로 build `naru-v2-ui-0a09f76`을 올렸다(naru-v2-ui receipt 9, Naru만
    재시작, DB v34→v35, 적용 직전 DB 백업). 남은 것: 사용자가 실제 일로 써 보기, 실기기 휴대폰 확인.
  - 2026-12-09: 사용자 승인("배포 ㄱㄱ")으로 main을 합친 build `naru-v2-ui-0b99e8b`(Antigravity Pane, AP-D093)를
    올렸다. receipt 10(upgrade, Host·Gateway·Naru 재시작, DB v35→v36, 적용 직전 DB 백업)과 receipt 11(reconfigure,
    Antigravity 실행 파일 설정). 재시작 뒤 총괄 넷이 방 지침·읽기 전용으로 다시 떴다.
  - 2026-12-10: 사용자 승인("ㄱㄱ")으로 받기 전의 말 표시와 입력 저장(AP-D095) build `naru-v2-ui-19538a8`을
    올렸다(receipt 13, Naru만 재시작, DB v37→v38, 적용 직전 DB 백업). 회색으로 기다리는 말은 sandbox에서 받은 시각을
    비워 봤고, 실제로 바쁜 작업자에게 보낸 말로는 아직 보지 않았다.
  - 2026-12-10: 사용자 승인("ㅇㅇ 올리자")으로 D의 답이 보이는 판을 보내고 요청의 [자세히]를 더한 build
    `naru-v2-ui-9fa833d`를 올렸다(receipt 15, Naru만 재시작, DB 변경 없음, doctor 25/25).
- 선행: AP-T35 3단계까지. 열린 일은 지금 방식으로 끝낸다.
- 완료 조건: 2단계의 인수 시험이 모두 통과하고(가짜 runtime, 그리고 실제 모델은 어느 쪽인지 표시), 시안 캔버스의
  화면과 실제 화면을 나란히 확인한다.

### AP-T37. Antigravity 작업자 runtime (AP-D094)

- [x] 1단계: `agy acp` 확인(validation/antigravity.md). 2026-12-09, 실제 agy 1.5.27로 세션, HTTP·stdio MCP와 env, 지침
      덧붙이기, 권한 요청, 멈춤, 새 process에서 이어 가기, 이력 replay, 모드·모델 바꾸기가 모두 PASS.
- [x] 2단계: 서버. 계약과 DB v37, ACP client와 runner, runner Pane과 Host 실행기, 방 열기·작업자 부르기, 지침.
  - 2026-12-09: `agent-runtime/antigravity/`(ACP client, runner, Pane host), `antigravity-agent-runner`, DB v37
    (`writable_schema`로 CHECK만 넓힘), `antigravity-launch` 응답의 runner 채널, 모드 `auto`와 사람의 agy 모델(사용자
    결정), 방 지침. 시험: `agent-runtime-antigravity*.test.ts`(가짜 agy, 실제 runner 진입점), v37 migration 시험.
- [-] 3단계: 화면. 이름표, 방을 열 때 runtime 고르기.
  - 2026-12-09: 이름표 "Antigravity", 줄기의 넓은 새 일 입력칸에 작업자 고르기(좁은 칸·휴대폰에는 두지 않음), 옛 화면의
    TUI 이어받기는 Antigravity에 없음. sandbox에서 1440px로 확인하고 그 자리에서 Antigravity 방을 열어 봤다. 남은 것:
    768·360px를 브라우저로 확인(창을 줄여도 폭이 바뀌지 않아 못 봤다. 코드상 좁은 칸에는 그리지 않는다).
- [x] 4단계: 인수. 가짜 agy로 runner·supervisor 시험, 실제 agy로 `acceptance-rooms.ts`(작업자 Antigravity, 총괄 Claude).
  - 2026-12-09: 가짜 agy 3/3(D1, 승인 쓰기, D5), 실제 agy 5/5(3회차, 372초). 기록은 validation/antigravity.md.
- [-] 5단계: naru-v2-ui에 올린다(사용자 승인, Host 재시작, DB v36→v37).
  - 2026-12-09: 사용자 승인("ㄱㄱ")으로 build `naru-v2-ui-5a48770`을 올렸다(receipt 12, Host·Gateway·Naru 재시작,
    DB v36→v37, 적용 직전 DB 백업, doctor 25/25). 남은 것: 사용자가 방에서 Antigravity 작업자로 실제 일을 해 보기.
- 완료 조건: 방에서 Antigravity 작업자를 부르거나 방을 Antigravity로 열어, 그 작업자가 방에 말하고 파일을 고쳐 사람
  승인으로 합치고, 멈추고 이어 가는 것을 실제 agy로 확인한다. 모드가 `auto`(사용자 결정)라 파일 쓰기 승인은 묻지 않고,
  묻는 경우의 승인 흐름은 가짜 agy로 본다. 이어 가기는 ACP 확인(실제)과 runner 시험(가짜)으로 본다.

### AP-T39. 다녀온 사이 (독립 앱 v4, AP-D101~104)

- 선행은 AP-T36의 방·줄기와 AP-D095다. v3의 AP-T38·DB v39~40은 다른 실험에 남겨 둔다.
- [x] 1단계. 방과 작업별 멈춤, 재촉과 이력, 요청 차수·본 판·선택한 판, 커밋과 검토의 일치, 명시한
      프로젝트 기준과 필요할 때만 부르는 총괄을 구현한다.
- [x] 2단계. 줄기의 복귀 요약과 판단 카드, 시안 비교와 미리보기, 프로젝트 기준 편집을 연결한다.
- [x] 3단계. 격리한 회귀·브라우저·배포 시험을 하고 확인한 범위와 한계를 기록한다.
  - 2026-12-12. [복귀 시험](validation/return.md)과 격리 검증을 마쳤다. 기본 검사 통과, 기존 E2E
    첫 실행 27/30·실패 건 별도 실행 3/3. 실물 휴대폰과 실제 모델의 사용성은 별도다.
- [x] 4단계. 별도 앱 설치와 기존 Gateway의 경로 추가를 준비한다. 승인된 plan만 실행하고 결과를 확인한다.
  - 2026-12-12. 사용자가 두 계획과 이번 Gateway의 소스·구성 기록 추가를 승인했다. 독립 유지보수
    작업 두 건 모두 완료됐다. 요청과 영수증의 빌드·계획 해시가 일치했다. 새 앱 `naru-v4-976ab94`는
    영수증 1, doctor 25/25다. 기존 Gateway는 영수증 46, doctor 29/29다. 이 Gateway만 다시 시작했고
    기존 Host와 Naru는 이전 빌드를 유지했다. 앱 경로와 미리보기 포트 네 개를 대조했다.
  - 배포 패키지의 웹 파일을 격리한 Gateway에 연결해 시험 계정으로 프로젝트 연결, 기본 줄기,
    하위 경로의 API·앱 매니페스트, 360px 새로고침과 다른 앱의 화면 설정 보존을 확인했다.
  - 운영에서는 로그인 전 네 앱의 세션 API가 모두 401, 미등록 경로는 404였다. 새 앱은 303으로
    로그인 뒤 돌아올 경로를 보존했다. 별도 Chrome 프로필로 TLS와 로그인 화면 응답 200, 패스키
    버튼, 360px 너비를 확인했다. 사용자의 패스키 인증과 실제 모델 작업, 실물 휴대폰은 확인하지 않았다.
    Codex 후크 신뢰 설정은 사용자에게 남겨 뒀다.
- 완료 조건은 방·의존 관계·권한 격리, 바뀐 질문과 커밋의 거부, 독립 작업의 진척과 긴급 요청 표시,
  1440·768·360px와 키보드 조작, 별도 앱의 상태 확인이다. fixture·실제 모델·실기기는 구분한다.

### AP-T40. 방으로 돌아오면 지금 필요한 일부터 보기 (AP-D105)

- 선행은 AP-T39다. 대상은 독립 앱 v4다.
- [x] 방의 **지금** 탭에 내 차례·부탁·진행·마지막 보고를 모은다. 계획을 읽어야 작업을 시작하는
      흐름을 없애고, 합치기·질문·문서·변경에서 반복되는 설명과 상세 근거를 접는다.
- [x] 원문과 경고, 질문 이동, 답변·보류·재확인, 키보드와 1440·768·360px 및 높이 변화를 검증한다.
  - Node 24에서 형식·린트·타입·빌드 통과. 세션의 Codex 후크를 테스트 프로세스에서 분리한 뒤
    전체 1,393개 통과, 7개 건너뜀. 미리보기 10개와 운영 빌드 로컬 시험 1개도 통과했다.
  - 격리한 Host·서버·Git·Chrome과 모의 에이전트로 `acceptance-return.ts --now`와 `--recovery`를
    실행했다. 별도 작업의 진척과 시험 실패, 승인 불가 건수 제외, 원문·파일별 차이 열기, 문서 연결과
    읽기 실패 복구, 이전 시안 선택, 제어권 전환과 재연결을 확인했다. 읽기만 할 때 답변 요청은 0건이었다.
  - 같은 긴 합치기 요청으로 976ab94와 비교했다. 카드 높이는 360px에서 671→217px, 1440px에서
    517→191px였다. 360×530에서도 내 차례·부탁·진행 상황을 스크롤 없이 확인했다.
- 2026-12-12. 사용자가 승인한 v4 업데이트를 독립 유지보수 작업으로 완료했다. 새 영수증 2의 계획
  해시와 빌드 `naru-v4-78329d1`, 웹 파일과 **지금** 화면을 대조했다. v4 앱 서버만 다시 시작했다.
  Host와 Gateway는 이전 빌드를 유지했다. v4는 doctor 25/25, 공용 Gateway(영수증 46)는 29/29를 통과했다.
  - 운영에서 네 앱의 비로그인 세션 요청은 모두 401이었다. Chrome에서 v4로 이동해 로그인 화면과
    복귀 경로, 360px 표시를 확인했다. 로그인 뒤 질문 이동과 원문 열기는 배포 패키지와 격리한
    Gateway에서 모의 작업으로 확인했다. 사용자 패스키와 실제 모델, 실물 휴대폰은 사용하지 않았다.

#### AP-T40 후속 수정 (AP-D106)

- 2026-12-12. 총괄 보류와 작업자 간 메시지 한도를 내 차례에서 뺐다. 뒤늦게 도착한 승인과
  보류 중 대리 허락을 거부한다. 격리한 Host·서버·Chrome에서 `acceptance-return.ts --holds`와
  `--now`를 통과했다. 모의 작업자가 메시지 12개 뒤에도 보고했고, 총괄 확인·보류 중에는 별개 질문
  한 건만 남았다. 허락 뒤 같은 요청이 한 번 나타났고 방에 새 지시를 보내자 재검토가 필요해졌다.
  1440·768·360px와 높이 변경, 키보드, 원문 열기 및 자동 응답이 없음을 확인했다.
- Node 24에서 형식·린트·타입·빌드 통과, 전체 1,397개 통과와 7개 건너뜀. 운영 빌드의 로컬 시험은
  첫 임시 환경의 VAPID 키가 31바이트여서 시작에 실패했으며 새 임시 환경에서 통과했다.
- 배포 패키지와 격리한 Gateway에서 클릭 직후 보류가 들어오면 서버가 409로 거절하고 승인을
  저장하지 않음을 확인했다. 새로고침해도 보류가 유지됐다. 사용자 승인 후 v4 앱 서버만
  `naru-v4-5cefa3a`로 교체했다. 유지보수 완료, 영수증 3과 승인 해시·웹 파일 일치, v4 25/25,
  공용 Gateway 29/29다. 운영에서는 네 앱의 인증 거절과 v4 로그인 경로·360px 표시를 확인했다.
  로그인 뒤 동작은 모의 작업으로 검증했다.

### AP-T41. 방별로 이어 읽고 워크트리에서 선택해 합치기 (AP-D107·108)

- 선행은 AP-T40과 AP-D106이다. 범위는 독립 앱 v4의 방과 프로젝트 자리다.
- [x] 자리를 비운 사이 바뀐 결과와 확인할 일을 짧게 보여 주고, 채팅에서 안 읽은 위치와 최신 위치를 오간다.
      검토를 마친 방의 작업은 별도 워크트리에 두고, 프로젝트별 분기에서 사람이 선택한 경우만 합친다.
- 완료 조건은 읽음과 응답 분리, 긴 대화·재접속과 창 전환, 검토 완료 뒤 보존과 재선택, 권한·검토·
  지시·충돌·대상 변경의 거절, 로컬 Git 병합, 1440·768·360px와 높이 변경 및 키보드 확인이다.
- 2026-12-13. [복귀와 워크트리 지도 검증](validation/branches.md) 완료. 검토를 마친 뒤에는
  분기에 남기고 종료 후에도 지도에서 다시 선택한다. v41의 승인은 v42의 실행 권한으로 쓰지 않는다.
  격리된 환경에서 1,407개 통과, 7개 건너뜀. E2E 첫 실행 28/30, 실패 두 건 재실행 2/2 통과.
  미리보기 10/10과 로컬 운영 빌드 시험 1/1 통과.
- 2026-12-13. 사용자 승인 후 독립 유지보수로 v4 앱 서버만 `naru-v4-c6549a8`로 교체했다.
  완료 결과와 영수증 4의 계획 해시가 승인값과 일치했고 웹 파일 22개가 배포 패키지와 일치했다.
  v41 자동 백업의 크기와 SHA-256, 백업과 새 v42 DB의 무결성, 외래 키를 확인했다.
  v4 상태 검사 25/25, 공용 Gateway 29/29 통과. Host와 내부 Gateway는 기존 빌드를 유지했고
  다른 세 앱의 영수증은 그대로였다. 운영에서는 네 앱의 비로그인 요청 거절과 v4 로그인 복귀 경로,
  360·768·1440px 표시를 확인했다. 로그인 뒤 동작은 배포 패키지를 쓴 격리 환경에서 검증했다.
