# Agent Platform v0 기술 아키텍처 (초안)

> 상태: Gate 1(AP-T08) 완료. §1~§5는 Phase 2 공통 기반이고, §6은 검증 결과에 따른 런타임 구성이다. 결정의 근거는 [DECISIONS.md](DECISIONS.md)에 있다.

## 1. 구성

```text
browser ── Gateway(passkey) ── Naru server ── HTTP·WS ─┐
                                                       ├─ AgentPlatformCore ─ SQLite(v20+)
agent runtime ── stdio ── naru-mcp bin ── owner UDS ───┘          │
                                                                  └─ DS Host(UDS, 기존 capability)
```

- **AgentPlatformCore**(`apps/server/src/agent-platform/`)는 Web UI, MCP, CLI가 함께 쓰는 단일
  command와 query 진입점이다. 정책을 우회하는 별도 DB 쓰기 통로를 두지 않는다(SOURCE_SPEC §11).
- browser 경로는 기존 Gateway assertion, CSRF, Origin 검사와 사람 기기 lease를 그대로 사용한다.
- agent 경로는 Naru가 띄운 agent session에만 주입한 MCP bin을 통해 들어온다. 이 bin은 owner-only
  UDS로 연결하고, 세션별 capability로 행위자를 결정한다(AP-D004, V13).
- 계약은 `@naru/contracts/naru-agent/v1`에 둔다. 기존 `naru-app/v1`과 `durable-session/v0`의 wire는
  바꾸지 않는다.

## 2. 데이터 모델

`Task`, `Run`, `AgentSession`, terminal Session은 서로 다른 개념이다. 한 Task는 여러 Run을 가질 수
있고, 한 AgentSession은 자식 AgentSession과 terminal Session을 만들 수 있다.

| 테이블                                   | 내용                                                                 | 핵심 불변 조건                                                                                                                                       |
| ---------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_instructions`                     | 사람의 지시와 에이전트의 위임 메시지 원문(AP-D002)                   | 원문은 불변이고 수정은 `supersedes_id`로 남긴다. 에이전트가 쓴 행은 `origin_user_instruction_id`가 필수다. forget은 원문을 지우고 tombstone을 남긴다 |
| `agent_intent_contracts`                 | 승인된 원칙, 허용 기술, 승인 필요 항목                               | project별 version이 단조 증가한다. 활성 상태는 project별로 최대 하나다                                                                               |
| `agent_plans`                            | 계획 version, 담당 orchestrator, 요약                                | project별 version이 단조 증가한다                                                                                                                    |
| `agent_tasks`, `agent_task_dependencies` | 목적, 완료 조건, 상태, 우선순위, 담당자, 의존성 DAG                  | `origin_instruction_id`가 필수다(INV-01). `revision`으로 낙관적 동시성을 관리한다. 의존성에 cycle을 허용하지 않는다                                  |
| `agent_runs`                             | Task 실행 시도, 런타임, 모델, 상태, 오류 분류                        | 재시작 뒤 결과를 모르면 `unknown`으로 둔다. 성공이나 실패를 추정해 기록하지 않는다                                                                   |
| `agent_sessions`                         | 런타임 세션 참조, 역할, 부모 관계, 관찰 수준, 대화 writer, 사람 hold | 관찰 수준은 검증된 값만 쓴다(`pty`, `transcript`, `lifecycle`, `none`)                                                                               |
| `agent_handoffs`                         | 사람 개입 요청과 해소 결과                                           | payload 필수 필드(SOURCE_SPEC §9.2)를 schema로 검사한다. 해소는 한 번만 가능하다                                                                     |
| `agent_reviews`                          | correctness와 intent 판정                                            | 의도 위반 판정이 남아 있으면 merge gate를 통과시키지 않는다(A11)                                                                                     |
| `agent_artifacts`                        | commit, branch, 경로, 테스트 결과 참조                               | 파일 내용과 전체 출력은 저장하지 않는다                                                                                                              |
| `agent_events`, `agent_event_cursors`    | 메타데이터 이벤트와 consumer별 cursor                                | 전역 `seq`로 순서를 매긴다. payload는 참조와 열거값만 담는다                                                                                         |
| `agent_commands`                         | 변경 command의 idempotency 기록                                      | 같은 actor와 key로 다른 payload가 오면 거부한다                                                                                                      |

terminal Session 바인딩, SharedProcess, 사람 hold, 에이전트의 PTY 입력 기록은 AP-T12에서 같은 원칙으로
추가한다.

## 3. command, 이벤트, 복구

1. 모든 변경 command는 서버가 정한 `actor`, `idempotencyKey`, 필요할 때 `expectedRevision`을 받는다.
2. 하나의 SQLite transaction 안에서 domain 쓰기, event append, command 기록을 함께 commit한다.
3. commit 뒤에만 구독자(WS 화면, orchestrator wakeup)에게 알린다. 알림이 유실돼도 cursor로 다시
   읽을 수 있다.
4. 같은 key의 재요청은 처음 결과를 그대로 돌려준다. 그래서 재시작이나 재전송으로 위임이나 결정이
   두 번 처리되지 않는다(INV-07).
5. orchestrator wakeup은 자기 cursor 이후의 이벤트를 범위(global 또는 project)로 걸러 한 묶음으로
   전달한다. 사람이 hold 중인 대상은 AP-D005를 따른다.
   - 받는 쪽(AP-D037, `wakeups.ts`의 `relevantTo`): 프로젝트 오케스트레이터는 자기 프로젝트 이벤트만 받고
     지시는 자기와 프로젝트에 온 것만 받는다. 메인은 전체·자기 지시, 자기 질문의 답, 자기 hold, 프로젝트
     오케스트레이터의 실패·멈춤·상태 모름만 받는다. 작업자·리뷰어는 Core `eventConcernsAgent`로 자기 일만 받는다.
     store의 프로젝트 이벤트 조회는 전체 이벤트를 함께 돌려주므로 여기서 거른다.
   - 한 프로젝트에 오케스트레이터가 둘 이상이면(AP-D038) 프로젝트 이벤트와 프로젝트 지시는 Core
     `leadProjectOrchestrator`가 정한 주만 받는다. 주는 지금 계획의 소유자, 없으면 가장 먼저 만든 것이다. 다른
     오케스트레이터는 `eventConcernsAgent`로 이름으로 온 것만 받는다. 지시 받는 쪽과 `get_delegated_work`도 같은
     기준이다.
   - cursor는 차례가 끝난 것을 볼 때 옮긴다(최소 한 번 전달). 보낸 위치는 `orchestrator-sent:<id>` cursor로 따로
     남기고, 그 안의 이벤트를 다시 보내면 `resent`로 표시해 깨우기 메시지에 다시 보냈다고 적는다.

## 4. 행위자와 권한

- 행위자 종류는 `human`, `agent`, `system` 세 가지다. agent의 ID와 역할은 capability가 결정하며,
  도구 인자는 신뢰하지 않는다.
- 역할별 command 허용 범위(초기값)는 contract의 데이터로 둔다.

  | 역할                   | 허용 범위                                                                         |
  | ---------------------- | --------------------------------------------------------------------------------- |
  | `main-orchestrator`    | 전역 조회, project orchestrator에게 위임                                          |
  | `project-orchestrator` | 자기 project의 plan과 task, 위임, review 요청, Handoff, managed agent 생성        |
  | `worker`               | 자기 task 범위의 진행 보고, artifact, Handoff, 설계 변경 제안, 세션 생성(AP-D006) |
  | `reviewer`             | review 제출과 조회                                                                |

- 사람의 browser 변경은 기존처럼 사람 기기 lease를 요구한다. 에이전트 command는 이 lease를 거치지 않는다.

## 5. 저장과 노출 경계

- AP-D002에 따라 원문은 `agent_instructions`(사람 지시와 위임 메시지)와 Handoff 해소 결과에만 둔다.
  이벤트, 구조화 로그, Push에는 넣지 않는다.
- 에이전트가 보내는 자유 텍스트(진행 요약, 설계 변경 제안, review 의견)는 크기 상한을 둔다. 알려진
  token 패턴은 best-effort로 마스킹한다. 1차 방어선은 에이전트에게 비밀값을 주지 않는 것이다.

## 6. 런타임 구성 (Gate 1)

### 6.1 공통 경계

- `apps/server/src/agent-runtime/adapter.ts`의 `AgentRuntimeAdapter`가 런타임별 차이를 흡수한다. 하는 일은
  세션 시작과 resume, turn 전송, interrupt, 승인 응답, 이력 조회, 재시작 probe다.
- 어댑터는 이력을 저장하지 않는다. Chat 화면은 런타임의 공식 history API로 다시 읽는다(AP-D002).
  - runner는 한 쪽을 대화가 보이는 만큼만 보낸다. 이미지 바이트를 빼고 도구 출력은 8,000자까지 남기며, 한 쪽은
    512KB 이하다. 그래도 runner 통로 한 줄(1MB)을 넘으면 `HISTORY_TOO_LARGE`로 답한다(AP-D040).
  - 최신 쪽부터 읽기(AP-D045): Claude runner는 `latest`·`before:<n>` cursor를 받아 끝에서 거꾸로 한 쪽을 채우고
    `nextCursor`에 그 쪽의 시작을 담는다(`history-window.ts`). supervisor `readHistoryWindow`가 이를
    `cursor`·`previousCursor`로 바꾼다. runner가 거부하면(`HISTORY_REFUSED`, 이전 Naru나 Host가 띄운 runner) 첫
    쪽을 앞에서부터 읽는다. 계약은 `@naru/contracts/naru-agent/v1/history`에 둔다(v1 index는 Host가 돌리는 코드가
    import한다).
  - Codex도 최신 쪽부터 읽는다(AP-D046): `thread/turns/list`를 내림차순으로 읽고, 쪽의 가장 오래된 turn을 따로
    다시 읽어 그 turn부터 앞으로 다시 읽는 cursor와 앞 쪽을 읽는 cursor를 얻는다. 둘이 달라 답에
    `previousCursor`를 따로 담는다.
- `writer-gate.ts`의 reducer가 대화 writer를 하나로 강제한다(INV-05). 이유는 세 런타임 모두 동시 입력을
  진행 중인 turn에 합치거나 유실하기 때문이다.
- 사람 hold(AP-D005)는 writer를 `gui`나 `tui`(사람)로 옮기는 것으로 표현한다. hold 중
  orchestrator의 전송은 Core가 거부한다.
- MCP capability는 런타임의 MCP server 설정에만 넣는다. agent process env에 두면 shell에서 보인다.
- 런타임별 실제 지원 범위는 `capabilities.ts`(검증 근거 포함)를 UI에 그대로 보여 준다(A16).

### 6.2 런타임별 구성

| 런타임           | 실행 위치                                                                                              | Chat(GUI)                                | TUI                                                | 전환                                                           | native child                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------ |
| Codex 0.162.1    | Host PTY의 launcher와 guardian가 app-server를 소유한다. 기존 Pane relay를 쓰고, headless는 V11 console | relay의 추가 client(JSON-RPC)            | 실제 `codex --remote` TUI가 같은 thread를 공유한다 | `live`: turn 경계에서 writer만 이전한다. 복구는 B안            | L1·L2(`subAgentActivity`, child thread 구독)     |
| Claude 2.1.296   | Host PTY의 runner(SDK는 `ClaudeSdkPort`로 공급, AP-D012. protocol은 pipe와 UDS, PTY에는 console)       | SDK 구조화 이벤트와 `getSessionMessages` | 기존 Claude Pane(`--resume`)                       | `stop-resume`: runner 종료 → Pane resume → `SessionStart` 확인 | L1·L2(`--forward-subagent-text`, Subagent hooks) |
| OpenCode 1.18.35 | Host PTY의 Naru 전용 `opencode serve`와 Naru plugin                                                    | serve HTTP API와 SSE                     | 같은 세션에 `opencode attach`                      | `live`: Naru proxy write gate                                  | L1~L3(OmO child). 이력은 10분 뒤 삭제된다        |

### 6.3 정책 요약

- native subagent: 관찰은 L2까지만 표시하고, L3·L4가 필요한 작업은 managed agent로 보낸다. 억제를
  강제 수단으로 주장하지 않는다(AP-D009).
- agent 간 통신: managed 세션은 Naru MCP `delegate`를 쓴다. Claude의 native cross-session은 managed
  세션에서만 차단한다(AP-D010).
- TUI 직접 입력 기록: managed 세션에서만 원문을 기록한다(AP-D002).
  - Codex: relay가 보는 주 thread의 `turn/start` 입력
  - Claude: `UserPromptSubmit` hook. cross-session inbound를 거부하고 Naru가 넣은 입력은 대조해 제외한다.
  - OpenCode: plugin `chat.message`
- 재시작: 어댑터의 `probe`가 런타임 상태를 확인하기 전까지 Run은 `unknown`이다. Codex crash는 마지막
  turn을 `interrupted`로 남기고, OpenCode crash는 tool part가 `running`으로 남는다. 둘 다 성공으로
  간주하지 않는다.

### 6.4 관리형 Claude 에이전트 실행 (AP-T14 구현)

- 시작 조건: `NARU_AGENT_PLATFORM=1`, durable Host 소유, `NARU_CLAUDE_PATH`, 사용자가 설치한 SDK
  경로 `NARU_CLAUDE_AGENT_SDK_PATH`(AP-D012)가 모두 있을 때만 켜진다. 하나라도 없으면 Core와 MCP만
  동작하고 runtime API는 등록되지 않는다.
- Pane:
  - 에이전트마다 `claude` Pane 하나(launch profile `claude-agent`)를 만들고 `agent_sessions.pane_id`로
    묶는다. 이 profile은 Pane API로 만들 수 없다.
  - 작업공간에는 접힌 상태로 들어가, 사용자가 배치한 레이아웃은 바뀌지 않으면서 "접은 Pane" 목록에
    보인다(K4). 가장 얕은 Pane을 나눠 넣으므로 깊이 제한(12)에 걸리지 않는다.
  - Host에서는 기존 `claude-code` profile과 integration policy로 실행한다. 무엇을 띄울지(runner 또는
    TUI)는 Naru가 launch 응답으로 정하므로 Host와 배포 설정은 바뀌지 않는다.
- 실행 형태(`agent_sessions.launch_mode`):
  - `runner`: launcher가 Node로 `claude-agent-runner`를 띄운다. launch 응답에는 runtime channel의
    socket과 token만 추가할 수 있다(응답 schema가 다른 키를 거부한다). token은 실행할 때마다 새로
    발급되어 이전 세대 runner는 다시 붙지 못한다.
  - `tui`: 같은 대화를 `claude --resume`으로 연다. Naru MCP 설정, bridge hook(`tui` mode), Pane 활동
    hook, 역할별 model, `--setting-sources user,project,local`을 함께 넣는다(AP-D020).
  - 두 형태 모두 실행할 때마다 agent capability를 새로 발급하고 이전 것을 폐기한다.
- writer gate(`stop-resume`): orchestrator와 Chat(gui)은 같은 runner를 쓰므로 바로 넘긴다. TUI로
  오가는 전환만 Pane process를 끝내고(Host session remove) 다른 형태로 다시 시작한다. TUI 쪽은 활동
  hook의 `SessionStart`가 Pane에 남긴 대화 ID로, runner 쪽은 `conversation-ready`로 확인한다. ID가
  다르거나 시간 안에 오지 않으면 이전 형태로 rollback한다.
- runner는 Naru 재시작을 넘어 살아 있다가 다시 접속한다. 아직 시작 전인 runner가 접속하면 Naru가
  Core 기록으로 plan을 다시 만든다. 접속이 끊긴 채 15초가 지나면 상태를 `unknown`으로 둔다.
- 이전 Naru process가 띄운 Claude runner(재시작 뒤 `started`로 다시 접속한 것)는 그 Naru의 코드와 지침으로
  돈다. orchestrator가 writer이고, 차례 사이이고, 승인 대기와 사람 hold가 없으면 writer gate의
  `request-restart`로 같은 writer의 runner를 끝내고 같은 대화로 다시 띄운다(AP-D042). 접속 때와 차례가 끝날
  때 확인한다. 그사이 온 wakeup turn은 gate가 받지 않아 5초 뒤 다시 보낸다. 시작 직후 확인
  (`reconcileAfterStart`)은 전환·재시작 중인 에이전트를 건너뛴다.
- browser API(사람, device lease 필요):
  - `POST /api/agent/agents`(생성과 실행), `/launch`, `/stop`, `GET /runtime`, `GET /history`
  - `POST /hold`: 개입은 Core hold를 먼저 걸고 writer를 Chat 또는 TUI로 옮긴다. 해제는 writer를
    orchestrator에게 돌려준 뒤 hold를 푼다. 그래서 깨어난 orchestrator가 바로 쓸 수 있다.
  - `POST /turns`, `/interrupt`, `/approvals/:requestId`: 사람이 writer이고 browser가 본 generation이
    현재 것일 때만 받는다. Chat turn은 그 에이전트에 대한 사람의 원문 지시로 기록한다(AP-D002).
- orchestrator 역할의 에이전트는 대화가 준비되면 wakeup 대상에 등록된다.
  - 깨우는 이벤트에서 runtime 상태 보고는 뺀다. 다른 에이전트의 failed·unknown·stopped만 남긴다.
  - 행동 지침(`skills/naru-orchestration`)은 runner의 system prompt와 TUI의 `--append-system-prompt`로
    넣는다.
- main orchestrator는 project가 없는 전역 세션이다. Pane과 작업 디렉터리는 사람이 생성할 때 고른 host
  project의 것을 쓴다.
- runtime 상태(`GET /runtime`)는 writer, generation, 형태, 대기 중인 승인, 실행 중인 보조 에이전트를
  보여 준다. 보조 에이전트는 관찰만 한다(AP-D014).

### 6.4.1 관리형 Codex 에이전트 (AP-T13)

- Codex Pane(`codex-agent`)의 launcher와 relay가 그대로 실행된다. relay는 runtime channel로 Naru에
  붙는 runner 역할도 한다.
  - Naru의 plan으로 thread를 만들거나 resume한다. 이때 Naru MCP를 `config["mcp_servers.naru"]`로,
    역할 지침을 `developerInstructions`로 넣는다.
  - 그다음 실제 TUI를 그 thread에 `resume`으로 붙인다.
- Chat(GUI)과 TUI가 같은 thread를 live로 공유한다(writer gate `live`).
  - relay는 Naru가 알려 준 writer로 TUI의 대화 쓰기와 승인 응답을 거른다.
  - TUI가 다른 thread로 resume하려는 요청은 막는다.
- TUI 직접 입력은 prompt ID와 함께 보고된다. Naru는 그 ID를 idempotency key로 써서 한 번만 기록한다.
- 역할별 model(검증값 `gpt-6-astra`)은 thread에 명시한다. reasoning은 codex-main profile의 xhigh다.

### 6.5 공유 프로세스와 사람 hold (AP-T12)

- `start_process`(MCP)는 Core에 project, task, run, agent, 목적, 명령 원문, port, 유지 정책을 먼저
  기록한다(AP-D006). 그다음 실행기가 terminal Pane(`shell`)을 접힌 채 만들고 Host session에서 명령을
  입력한다.
- Naru는 process마다 controller attachment 하나를 유지한다.
  - 에이전트의 입력(`send_process_input`)은 이 attachment로 보낸다. 원문은
    `agent_shared_process_inputs`에 남긴다(AP-D003).
  - 화면(`read_process_screen`)은 headless terminal로 텍스트화해 에이전트에게만 돌려준다. 저장하지
    않는다.
- 닫기(AP-D041): 띄운 에이전트가 Ctrl+C로 서버를 끝낸 뒤 `close_process`를 부른다. Naru는 남은 shell을 끝내고
  `retiredAt`을 남긴 뒤 Pane을 지운다. 사람이 잡고 있으면 거부한다. 언제 닫을지는 지침을 따라 에이전트가 정한다.
- `PaneControlPolicy`: 에이전트가 운영하는 Pane(공유 프로세스, runner 형태의 관리형 에이전트)에는
  사람 기기도 observer로 붙는다. 그래서 화면을 보기만 해서는 에이전트의 제어권을 빼앗지 않는다.
  - hold하면 에이전트 attachment가 제어권을 놓고 기기가 받는다.
  - 반환하면 기기가 놓고 에이전트가 새 generation으로 다시 받는다.
  - 관리형 에이전트는 TUI 형태로 hold했을 때만 사람이 제어한다.
- `HoldMonitor`는 사람 hold를 세 경우에 반환한다.
  - 명시적 해제
  - controller 기기가 없는 상태가 유예 시간 이상 지속
  - 사람 입력(terminal 입력, Chat turn)이 idle 시간 이상 없음
  - 반환은 명시적 해제와 같은 경로다. 에이전트 대화는 writer를 먼저 돌려준다.
  - 이벤트 `*.hold_released`(사유 포함)가 orchestrator를 깨운다.
- secure input(`terminal.input.secure`)의 bytes는 PTY에만 간다. Naru는 사람이 입력했다는 사실만 hold
  idle 판정에 쓴다.
  - 입력 UI는 shell terminal Pane의 `비밀 입력`(password 입력란)이다. 값은 Enter와 함께 한 번 보내고
    browser 상태나 draft에 남기지 않는다. Claude·Codex Pane에는 두지 않는다(입력이 모델 prompt가 된다).
  - Host의 입력 중복 제거 fingerprint는 process별 key의 HMAC이다.

### 6.5.1 worktree, merge, 사람 채널 (AP-T11, AP-D016)

- `AgentWorkspace`(`agent-runtime/workspace.ts`)가 git과 Naru project 작업을 한다. 권한은 Core가 먼저
  판단한다(`authorizeWorktree`, `authorizeMerge`, `authorizePaneOpen`).
  - git은 Naru의 metadata 조회와 같은 runner를 쓴다: 사용자·system 설정 없음, 승인 root를 ceiling으로,
    명령당 8초.
  - worktree는 `ProjectCatalogService.register`로 연결한다. `agent_worktrees`가 부모 project를 기록한다.
    Core의 scope 검사는 에이전트의 project와 그 project에 묶인 worktree를 같은 범위로 본다.
  - merge는 대상 checkout이 깨끗할 때 `--no-ff` merge commit으로 한다(AP-D019). 충돌하면 `--abort`로
    되돌리고 충돌 파일과 함께 거부한다. 신원은 project, 사용자 git config 순서로 읽고, 저장소 hook은
    실행하지 않는다. 결과 commit을 artifact로 남긴다.
- `interrupt_agent`는 supervisor의 writer gate를 거친다. 대화 writer가 orchestrator일 때만 보낸다.
- 승인 대기 알림(AP-D021): supervisor가 승인 대기 여부가 바뀔 때 `attention`을 부른다.
  `DurableHostSessionFacade.showAgentAttention`이 에이전트 Pane의 활동 상태를
  `interaction-required`와 `idle` 사이에서 바꾼다. 그 뒤는 기존 활동 경로(Pane·project 표시, push,
  clear)다. 웹은 그 알림이 관리형 에이전트 Pane을 가리키면 에이전트 화면에서 그 에이전트를 연다.
- Handoff push: app이 Core 이벤트 `handoff.requested`를 받아 `notifyHandoff`를 부른다.
  - payload(`PushHandoffPayloadSchema`)는 ID와 종류만 담는다. 이유, 선택지, 환경은 서버에만 있다.
  - topic은 Handoff별이다. project의 clear 알림이 아직 전달되지 않은 Handoff 알림을 대체하지 않게 한다.
  - service worker는 `naru:handoff:<id>` tag로 한 번만 보여 준다. 열면 `naruHandoff` 또는
    `NARU_PUSH_HANDOFF`로 앱이 그 Inbox 항목을 연다.

### 6.5.2 도구 승인 (AP-D017)

- runner와 Codex relay는 승인 요청에 요약(도구와 명령 또는 경로)을 붙여 보낸다. supervisor는 이 요약을
  메모리에만 둔다. runtime 상태와 project 응답의 `pendingApprovals`로 화면에 보인다.
- `POST /approvals/:requestId`는 사람이 답하는 경로다(`respondApprovalAsPerson`). 대화 writer와
  무관하게 기기 lease만 요구한다. `generation`은 이전 client를 위해 받기만 하고 쓰지 않는다.
- Naru MCP 도구는 Claude settings의 `mcp__naru` 허용과 Codex relay의 자동 응답으로 묻지 않는다.
- 권한 모드(AP-D023, AP-D024): Naru가 사용자 모드를 읽어(project local, project, 사용자 settings의
  `permissions.defaultMode`, 없으면 auto) runner plan의 `permissionMode`와 TUI의 `--permission-mode`로
  넘긴다. 넘기지 않으면 이어 가는 대화가 이전 모드를 그대로 쓰기 때문이다. 그 모드가 결정하지 못한
  호출만 `canUseTool`로 와서 승인 요청이 된다.
  - SDK가 같이 준 `suggestions`가 있으면 승인 항목에 `sessionAllow`를 붙인다. `approve-session`이면 그
    규칙을 `destination: "session"`으로만 돌려준다. Codex 명령·파일 승인은 `acceptForSession`이다.

### 6.6 웹 화면 (AP-T17)

- 작업공간 옆의 `에이전트` 탭이다. 사람 기기 lease가 있어야 바꿀 수 있다(AP-D005 첫 계층). 읽기는
  polling이다.
  - project 상태·전체 현황·이벤트: 3초
  - 에이전트 runtime 상태: 2초
  - 대화 이력: turn이 끝날 때와 8초마다 runtime에서 다시 읽는다(AP-D002)
- 화면과 근거 API
  - 전체 현황: `GET /api/agent/overview`
  - 프로젝트 개요: `GET /api/agent/projects/:id`. 승인된 계약, 승인 대기 제안(`pendingIntentContract`),
    활성 계획, 작업, 열린 Handoff, 에이전트, 지시, 공유 프로세스를 함께 준다.
    - 작업 그래프는 `dependsOn` 깊이로 단계를 나눈다.
    - 작업 노드는 `GET /api/agent/tasks/:id`(Run, 리뷰, 산출물, 병합 조건)를 연다.
  - Agent Panel 활동 탭: `GET /api/agent/events?projectId&after&latest=1`.
    - 처음에는 최신 page를 읽고, 그 뒤로는 이어서 받는다. 최대 1,000개를 browser 메모리에만 둔다.
    - 그 에이전트가 한 일이나 그 에이전트에 관한 이벤트를 보여 준다. 이벤트에는 metadata만 있다.
  - 쓰기는 기존 command route를 쓴다: 지시, 의도 계약 승인, 에이전트 생성·실행·정지, hold, turn, 중단,
    승인, Handoff 결정, 공유 프로세스 hold·정지.
- 화면에 바로 보이지 않는 경계
  - TUI는 작업공간의 실제 Pane을 연다. 에이전트 화면 안에 terminal을 다시 그리지 않는다.
  - native 보조 에이전트는 관찰만 한다(AP-D014).

### 6.6.1 에이전트 화면 재설계 (AP-T20, AP-D022)

AP-T17의 목록·상세 카드 화면을 Figma 시안 v1 구조로 바꿨다. 위의 API와 쓰기 경로는 그대로 쓰고, 읽기
두 개를 더했다.

- 구성(`AgentApp`): 왼쪽 rail(휴대폰은 아래 탭)에 관제실, 대화, 흐름. 작업공간·에이전트 전환과
  "나를 기다림 N"은 top bar에 있다. 에이전트 화면 코드는 열 때만 불러온다(lazy).
  - 관제실(`ControlRoom`): 메인 오케스트레이터에게 맡기는 입력창(global 지시, 없으면 시작), 지표, project별
    작업 흐름 그래프, 나를 기다리는 것(승인·Handoff·의도 계약), 에이전트 목록, 타임라인.
  - 대화(`AgentChat`): 상태별 목록, 대화, 작업 맥락(맡은 작업, 진행 단계, 산출물, 리뷰, 프로세스, 함께
    일하는 에이전트). 보내면 Chat으로 hold한 뒤 turn을 쓴다. 답하는 중이면 hold의 `interrupt`를 쓴다.
  - 흐름(`FlowView`): 한 project의 단계별 작업 그래프와 선택한 작업의 기록·산출물·병합 조건. 휴대폰은
    단계 목록이다.
- 읽기 API(추가형, 기존 consumer 영향 없음)
  - `GET /api/agent/board`: 에이전트 작업이 있는 모든 project의 project 응답(지시 원문 제외)과 global
    에이전트, 모든 열린 Handoff, global 에이전트의 승인 대기. 3초마다 읽는다. 작업공간 화면은 top bar
    숫자를 위해 15초마다 읽는다.
  - `GET /api/agent/agents/:id/instructions`: 그 에이전트에게 한 말(위임, 사람의 직접 대화, project
    오케스트레이터는 project 지시, 메인은 사용자 global 지시)과 각 위임의 원본 사용자 지시. 원문은 이미
    저장된 지시다(AP-D002). 최신 200개. `decisions`: 그 에이전트가 물은 질문에 사람이 한 답과, 프로젝트
    오케스트레이터면 그 프로젝트의 의도 계약 승인(AP-D035).
  - 이벤트는 project 없이 전체를 읽는다(`GET /api/agent/events?latest=1`, 처음 500개, 이후 이어 받기,
    browser에 최대 3,000개).
- 대화 구성(`agent-conversation.ts`): runtime 이력을 다시 읽어 만든다. Claude session message와 Codex
  turn item을 요청, 답, 도구 묶음, 생각, 알림으로 나눈다.
  - 요청은 기록된 지시 원문과 맞춰 누가 했는지(나, 오케스트레이터 이름)를 붙인다. Naru wakeup turn은
    그 안의 `instruction.created`가 가리키는 지시로 바꾸고, `handoff.resolved`·`intent_contract.approved`가
    `decisions`에 있으면 사람의 말풍선으로 바꾼다(AP-D035). 나머지 이벤트는 한 줄 알림이 된다.
  - 처음에는 최신 한 쪽만 받아 보이고(AP-D045), 보고 있는 곳 위에 늘 두 쪽과 두 화면 높이가 있도록 앞 쪽을
    미리 받아 위에 붙인다(AP-D046). 넣기 직전 화면 맨 위 블록의 위치를 재고, 넣은 직후 같은 commit 안에서 그
    블록이 제자리에 있게 남은 차이만 scroll을 옮긴다. 브라우저의 scroll anchoring이 이미 맞췄으면 옮기지 않는다.
    블록 key는 메시지 id(Claude `uuid`, Codex turn id)라 이미 그린 블록은 다시 만들지 않는다. 받은 대화는 탭
    메모리에 에이전트별로 남겨(최근 8개) 다시 열면 바로 보인다.
  - 이력은 마지막 page부터 다시 읽는다(답하는 중 2.5초, 아니면 8초, turn이 끝날 때).
  - 에이전트의 질문(`request_human_handoff`, `propose_design_change`)은 도구 묶음에서 빼서 카드로 둔다.
    결과의 handoff id로 열린 질문과 이어 "답하기"를 붙인다(AP-D025).
  - 사람의 Chat turn에 붙는 Naru 메모(열린 질문 알림)는 대화에서 지운다.
- 타임라인은 이벤트에서 만든다: runtime turn(`agent_session.updated` active→idle), 사람 hold, 질문
  (`handoff.requested`), 병합(`artifact.published` commit). 불러온 이벤트보다 오래된 것은 그리지 않는다.

### 6.6.2 작업공간 세로 목록과 위쪽 메뉴 (AP-T22 1단계, AP-D027~D031)

- 저장(AP-D031): project의 `workspaces` 행(Pane 목록과 legacy layout)은 그대로 두고, 작업공간은
  `workspace_views`(DB v21)에 둔다. layout은 `pane`, `slot`(아직 없는 Pane 자리), `split` node로 이뤄지고
  Pane 일부만 담는다. 작업공간마다 `version`이 있다. 사람이 바꾼 Pane 이름은 `panes.custom_title`이다.
  - 읽기: `GET /api/projects/:id/workspace`의 `views`(추가형).
  - 쓰기: `POST/PUT/DELETE /api/projects/:id/views[/:viewId]`, 작업공간 안에서 새 Pane을 만드는
    `POST /api/projects/:id/views/:viewId/panes`, 이름 바꾸기 `PATCH /api/panes/:id`. 모두 사람 기기 lease가
    필요하고, 응답은 전체 `Workspace`다.
  - Pane 끄기는 그 Pane을 모든 작업공간에서 뺀다. 작업공간에서 새로 만든 Pane과 에이전트 Pane은 legacy
    layout에 접힌 채 더해져, legacy layout은 계속 모든 Pane을 담는다.
  - 관제실과 흐름의 에이전트 이름: `GET /api/agent/board`의 `paneNames`(사람이 바꾼 이름)가 있으면 그
    이름을 쓴다.
- 맡긴 일 작업공간(AP-D049, DB v24):
  - `workspace_views.kind = job`, `job_goal_id`, `job_members_json`(Naru가 이미 넣은 Pane).
  - 소속은 core의 `jobWorkspaceMembers`가 정한다. 열린 일마다 그 일의 작업자·리뷰어 Pane, 그다음 공유 프로세스 Pane이다.
  - `JobWorkspaceSync`(`agent-runtime/job-workspaces.ts`)는 core 이벤트가 난 프로젝트를 다음 event loop에서 맞춘다.
    project가 없는 이벤트와 30초마다 도는 확인은 에이전트가 있는 모든 프로젝트를 맞춘다.
  - 실제 반영은 `NaruRepository.syncJobWorkspaceViews`가 한다. 작업공간을 만들고, 새 Pane을 넣고(domain
    `addToJobView`), 열려 있지 않은 일의 작업공간을 지운다. Pane은 건드리지 않는다.
  - 작업 위치: `agent_sessions.work_project_id`. `getPaneContext`가 그 에이전트 Pane과 그 에이전트가 띄운 공유
    프로세스 Pane의 `projectPath`를 그 worktree로 준다. Host 명령의 cwd, runner plan, Claude hook의 cwd 확인이
    모두 이 값을 쓴다.
  - Naru가 만든 worktree는 `createProject(..., { panes: false })`로 연결하고 `/api/project-groups`에서 뺀다.
- 확인 요청(AP-D050, DB v25): handoff의 `jobGoalId`·`round`·`updatedAt`과 payload의 `checklist`·`attachments`.
  - core `requestHandoff`가 일을 정하고(`#handoffJob`) 첨부 프로세스를 확인한다. 파일·문서 첨부는 MCP 도구가
    기록 전에 `AgentWorkspace.checkAttachments`로 요청한 에이전트의 작업 위치에서 읽히는지 확인한다.
  - `update_handoff`(core `updateHandoff`)는 요청한 에이전트의 다음 차수다. 이벤트 `handoff.updated`는 사람에게 알림으로
    가고 오케스트레이터를 깨우지 않는다.
  - 화면: `AgentInbox`의 `CheckDetails`(체크리스트·첨부)와 `ProceedButton`([진행] = 답 "진행")을 질문 창과 대화 속
    질문 카드(`AgentChat`의 `AskCard`)가 같이 쓴다. 열린 카드는 지금 내용(차수)을 보인다.
- 결과 보고와 결과 확인(AP-D052, DB v26):
  - 저장: `agent_job_reports`(일의 라운드마다 보고 JSON).
  - core:
    - `reportJob`이 보고를 기록하고 결정을 product-decision handoff(`jobGoalId`)로 만든다.
    - `requestJobReport`가 일이 닿는 프로젝트마다 `job.report_requested`를 남긴다.
    - `followUpJob`은 열린 일을 잇는 사람 지시를 만들고 라운드를 올린다.
    - `getJobRecord`는 결과 화면이 읽는 일의 기록 전부다.
  - MCP `report_job_result`: 공유 프로세스면 `open_on`(기본 lan, AP-D053)에 따라 `lan-address.ts`의 사설 IPv4, 127.0.0.1,
    tailnet IPv4와 포트로 주소를 만든다. `answersHttp`로 열리는지 확인하고, `reachOf`로 누가 열 수 있는지 읽어 core에
    넘긴다. 재시도(같은 idempotency key)는 다시 확인하지 않는다.
  - `JobReportMonitor`(`agent-platform/job-reports.ts`): 30초마다 보고 없는 끝난 일을 찾는다. 오케스트레이터의 차례가
    끝나고 90초가 지나면 라운드마다 한 번 보고를 요청한다.
  - 깨우기: `job.reported`, `job.follow_up`은 정보성이다. `job.report_requested`는 프로젝트의 리드 오케스트레이터를,
    프로젝트가 없으면 메인 오케스트레이터를 깨운다.
  - 알림: `job.reported`는 `PushJobReportPayload`로 간다. 보고의 결정 질문은 따로 알리지 않는다(`report: true`).
  - 화면:
    - `JobResult`(관제실 위의 결과 화면): 보고 카드, 행동, 작업별 기록, 진행 과정. 진행 과정은 `job-record.ts`의
      `jobTimeline`이 만든다.
    - `JobFlow`(흐름 화면의 맡긴 일별 보기): `taskStages`로 단계를 나눈다.
    - 완료 창은 보고의 미리보기 서버를 끌지 함께 묻는다.
- 확인 배치(AP-D051): `check-arrangement.ts`가 board의 열린 요청에서 계산한다. 저장하지 않는다.
  - 목록의 순서와 "확인 필요"는 `orderJobViews`·`jobChecks`, 개별 Pane 줄의 표시는 `panesWithLooseChecks`가 정한다.
  - `ViewStage`는 작업공간을 열 때의 요청을 기억한다(`useCheckArrangement`). 그 요청이 열려 있는 동안
    `checkArrangement`의 배치를 그린다. 요청한 채팅, 첨부 자리(slot `check-attachments`), 프로세스 Pane 순서다.
  - 첨부 자리는 `CheckAttachments`가 그린다. 파일·문서는 요청한 에이전트의 `workProjectId`(없으면 프로젝트)로
    `/api/projects/:id/file`·`document`를 읽는다.
  - 관제실 카드는 `openJobWorkspace`로 그 일의 작업공간을 연다.
  - 작업공간 저장(`useWorkspace.changeView`)은 이 기기의 변경 함수를 모아 둔다. 409면 새 저장 위에 한 번 다시
    적용한다.
- 화면 조건: agent API를 제공하는 server(`NARU_AGENT_PLATFORM=1`)에서만 새 화면을 켠다. 그렇지 않으면 가로
  탭 화면 그대로다(e2e가 이 화면을 지킨다).
- 위쪽 메뉴(`MainNav`): `관제실 | 작업공간 | 흐름`, 관제실의 숫자 배지와 "나를 기다림 N". 처음 여는 화면은
  관제실이다. 900px 이하에서는 위쪽 막대 아래 줄로 내려간다. 휴대폰에서도 세 항목이 늘 보인다.
  - `AgentApp`은 메뉴가 고른 화면(관제실, 흐름)을 받고 왼쪽 rail을 그리지 않는다.
  - 대화는 관제실 위에 열리는 화면으로도 남는다. 메뉴를 누르면 닫힌다. 작업공간의 에이전트 Pane은 AP-D039로
    대화를 보인다(아래).
- 작업공간 화면(`WorkspaceScreen`, lazy):
  - 세로 목록: project 이름(누르면 프로젝트 메뉴), 작업공간들(배치 그림, Pane 수), 작업공간 추가, "맡긴 일"
    작업공간들, 구분선, 개별 Pane(이름, `나`/`에이전트`와 상태, 쓰는 사람 표시, ⋯ 메뉴). 맡긴 일 작업공간은
    편집에서 지우기 대신 "일을 완료하면 함께 정리됩니다"를 보인다.
  - 1101px 이상은 목록이 왼쪽에 늘 있다. 601~1100px은 목록을 서랍으로 연다. 600px 이하는 목록과 연
    화면을 번갈아 보여 주고, 위쪽 메뉴로 들어오면 목록부터 보인다.
  - 작업공간 화면: 이름, Pane 넣기(새 Pane 또는 이미 있는 Pane), 편집, 집중·분할 보기. 집중 보기와 휴대폰은
    Pane과 빈 자리를 칩으로 고른다. Pane 머리줄의 `―`는 작업공간에서 빼기다(Pane은 계속 실행).
  - 편집: 이름 입력, 작업공간 삭제(두 번 눌러 확인), 목록의 `＋`/`✓`, 목록에서 Pane을 끌어 Pane의
    오른쪽·아래나 빈 자리에 놓기.
  - Pane 하나만 보기: 목록의 Pane을 누르면 그 Pane만 연다. "작업공간에 넣기"로 작업공간에 둔다.
  - 어떤 작업공간·Pane을 열었는지는 project별로 `localStorage`에 둔다.
- 쓰는 사람 표시(AP-D029): agent board의 에이전트(`paneId`, `humanHoldSince`)와 공유 프로세스로 만든다.
  - 내 Pane: `나 · 내 Pane`.
  - 에이전트 Pane: 이름과 `끼어들기`. 끼어들기는 TUI surface의 hold이고, 답하는 중이면 그 차례를 멈춘다.
  - 끼어든 Pane: `나 · 끼어든 중`과 `놓기`. 기존 hold API(`/api/agent/agents/:id/hold`,
    `/api/agent/processes/:id/hold`)를 쓴다.
- 에이전트 Pane의 대화(AP-D039):
  - `agent-data.ts`의 `useAgentData`가 board, 맡긴 일, 이벤트를 3초마다 읽고 `AgentAppContextValue`를 만든다.
    `AgentApp`과 작업공간의 `WorkspaceAgents`(`AgentPane.tsx`)가 각자 화면 이동만 달리해 같은 값을 준다. 작업공간에서
    다른 에이전트의 대화를 열면 그 Pane으로, 흐름은 위쪽 메뉴로 간다. 질문과 맡긴 일 창은 `WorkspaceAgents`가 띄운다.
  - `TerminalPane`의 `cover`: 터미널 위에 덮는 내용이다. 터미널은 `.pane-body` 안에서 계속 실행되고 크기를
    유지하며 `inert`가 된다. `WorkspaceLayout`의 `paneCover`가 Pane마다 덮을지를 정한다.
  - `agent-pane-views.ts`의 `paneView`: Claude는 `launchMode`(runner면 대화, TUI면 TUI), 그 밖에는 사람이 고른
    것. 콘솔은 사람이 고른 것이다. 전환 중에는 "이어받는 중" 화면을 덮는다.
  - 머리줄 "대화 | TUI"는 기존 hold API를 부른다. TUI는 surface `tui`(차례 중이면 묻고 `interrupt`), TUI에서
    대화는 surface `chat`이다. 서버의 writer 전환(AP-D011 stop 후 resume)이 끝난 뒤 응답한다.
  - `TerminalPane`의 `followRuntime`(에이전트 Pane만): Pane의 `status`·`updatedAt`이 바뀌어 다시 실행 중이 되면 끝난
    runtime에서 새 runtime으로 다시 붙는다. 다른 Pane은 다시 연결 때 원래 runtime을 복원하므로 이것을 쓰지 않는다.
- 새로 고침: 작업공간 화면은 5초마다(창이 보일 때, focus를 받을 때) 작업공간과 agent board를 다시 읽는다.
  이 기기에서 저장하지 않은 변경이 있으면 건너뛴다.
- 꺼진 에이전트 정리(AP-D033): 관제실 에이전트 목록의 "꺼진 에이전트 정리 N"이
  `POST /api/agent/cleanup`을 부른다. Core `cleanup`이 모든 항목을 먼저 확인한 뒤 항목마다 idempotent
  command로 `retired_at`을 남기고(`agent_session.updated`/`shared_process.updated`, `retired: true`), route가
  남은 Pane을 닫는다. store의 목록 조회는 정리된 행을 빼고, board는 이름을 위해 `retiredAgents`를 따로 준다.

### 6.6.3 멈춘 일 알아차리기와 맡긴 일 카드 (AP-D034)

- 위임 확인: `tools.ts`의 `delegate`는 scope와 다른 인자를 받으면 바로 거부한다. Core `instructionRecipients`가
  지시를 받을 에이전트를 정하고, 모두 사람이 끈 상태면 지시를 만들지 않는다.
- 사람 말 공유: store `listApplicableHumanInstructions`의 `agentWords`로 오케스트레이터는 그 프로젝트
  에이전트에게 사람이 직접 한 agent scope 지시도 받는다.
- 다시 실행: `ManagedAgentSupervisor`의 `autoRelaunch`(index.ts에서 켬)가 `reconcileAfterStart` 뒤와 에이전트가 쓴
  `instruction.created`의 받는 쪽이 꺼져 있을 때 다시 실행한다. 에이전트마다 `RELAUNCH_COOLDOWN_MS`(10분)에 한
  번이다. Claude runner는 이어 띄울 대화에 저장된 메시지가 없으면 새 대화로 시작한다(`resumableRef`).
  차례를 한 번도 받지 않은 에이전트는 ID만 있고 저장된 대화가 없다.
- 실시간 활동: runtime 채널 이벤트 `tool-activity {tool, target}`.
  - Claude runner는 stream의 마지막 `tool_use`에서(`toolActivity`), Codex는 `item/started`에서(`codexActivity`)
    보낸다.
  - supervisor는 차례마다 `turnStartedAt`과 `activity`를 메모리에만 두고 차례가 끝나면 지운다.
  - board가 프로젝트별 `working`과 `globalWorking`으로 준다.
- 멈춤: `agent-platform/stalls.ts`의 `StallMonitor`가 60초마다 열린 작업이 있는 프로젝트를 본다.
  - Core `projectProgress`는 최근 이벤트를 거꾸로 읽는다. 런타임 상태 보고와 멈춤 기록을 건너뛰고 처음 만난
    이벤트가 마지막 진행(`lastProgressAt`)이다. 그 뒤의 `project.stalled` 기록이 지금의 멈춤이다. 단계는 가장 새
    기록, `since`는 가장 오래된 기록에서 온다.
  - 사람을 기다리는 것(열린 handoff, 승인 전 의도 계약, hold, 도구 승인)이나 일하는 에이전트가 있으면 건너뛴다.
  - 진행 없이 `minutes`가 지나면 stage `orchestrator`를 기록한다(오케스트레이터 wakeup). 마지막 기록부터 다시
    `minutes`가 지나면 `person`을 기록한다. `stallCause`가 작업 상태와 에이전트 상태로 원인을 고른다.
  - board의 `stall`은 stage `person`일 때만 준다. `POST /api/agent/projects/:id/nudge`는 사람 actor의
    `orchestrator` 기록이다.
  - `person` 기록은 `WebPushNotificationService.notifyStall`로 기기에 간다. payload는 ID와 원인뿐이다
    (`PushStallPayload`). service worker는 프로젝트마다 알림 하나(`naru:stall:<projectId>`)를 두고, 누르면
    `NARU_PUSH_STALL` 메시지나 `naruStall` 주소로 관제실을 연다.
- 맡긴 일: `GET /api/agent/jobs`는 Core `listJobs`다. 사람의 최근 목표 40개 가운데 작업이 있거나, 30분 안에
  오케스트레이터가 받은 목표를 12개까지 준다. 작업마다 리뷰 종류별 최신 결과와 최신 Run을 붙인다.
  - web: `AgentApp`이 board와 함께 3초마다 읽어 context의 `jobs`와 `working`으로 준다.
  - `jobs-model.ts`(순수 함수)가 큰 그림 단계, 작업 번호(의존 순서), 작업별 작업·검증·병합, "지금" 줄을
    정한다. `JobCards.tsx`가 그린다.
  - 받은함 항목 `stall`은 승인 다음, 결정 앞에 둔다. 에이전트 목록 줄에는 실행 중인 도구가 한 줄 더 붙는다.

### 6.6.4 맡긴 일 완료하기와 다시 열기 (AP-D036)

- 저장: DB v23 `agent_jobs`(`goal_instruction_id`, `round`, `completed_at`, `retired_json`). 다음 라운드의 말은
  사람 지시이고 `origin_user_instruction_id`가 목표를 가리킨다. store `listHumanGoals`는 이런 지시를 목표에서 빼고
  최근 라운드 순으로 정렬한다. `listGoalWork`는 라운드 지시와 그것을 인용한 위임·작업을 같은 목표로 묶는다.
- Core:
  - `jobCompletionPlan`: 그 일의 작업자·리뷰어와 남길 이유(`held`, `other-work`), Naru가 만든 워크트리와 병합 커밋.
  - `completeJob`: 열린 작업이 없을 때만 받는다. 넘겨받은 에이전트를 stopped·retired로 기록하고 `job.completed`를
    남긴다. 재시도는 목표 id만으로 같은 명령이 된다.
  - `reopenJob`: 라운드 지시를 만들고 에이전트를 되살린다. 되살린 기록은 라운드 지시 id를 `correlationId`로 가져,
    재시도해도 누구를 되살렸는지 다시 찾는다.
- `agent-runtime/jobs.ts`의 `JobLifecycle`이 실행 쪽을 맡는다.
  - 완료: 계획을 읽고 runtime에서 지금 차례 중이거나 승인을 기다리는 에이전트를 남긴다(`working`). Core에 먼저
    기록하고, 연결된 runner에 stop을 보내 10초까지 연결이 끊기길 기다린 뒤 Pane을 지운다. 끝나지 않은 TUI나 runner는
    Pane과 함께 끝난다.
  - 워크트리: `AgentWorkspace.removeMergedWorktree`가 안전 조건(AP-D036)을 확인하고 `worktree remove`·`branch -d`
    뒤 Naru project 연결을 푼다. 실행 중인 Pane은 Host의 `isRunning`으로 본다.
  - 다시 열기: 되살린 에이전트 가운데 꺼진 것을 `launch`한다. 계획의 `resumeRef`로 대화를 이어 가고, Claude
    runner는 저장된 대화가 없으면 새로 시작한다(`resumableRef`).
- wakeup: `job.completed`·`job.reopened`는 알림만이다. 정리하거나 되살린 기록(`retired`), 정리된 에이전트의
  상태 보고는 오케스트레이터를 깨우지 않는다. 라운드 지시의 `instruction.created`는 평소처럼 깨운다.
- 에이전트가 읽는 것(AP-D044): store의 `inCompletedJob`이 지시·작업이 완료한 일에 속하는지 본다(자신, 원본, 원본의
  원본이 완료한 목표인지). `get_applicable_user_instructions`는 Core `getInstructionsInForce`로 완료한 일과 정리된
  에이전트에게 한 말을 빼고, 위임·작업이 있는 열린 일의 지시는 모두, 나머지는 최근 20개만 준다.
  `get_delegated_work`는 완료한 일의 위임을, `get_project_state`(`getProjectWork`)는 완료한 일의 작업을 뺀다. 사람의
  화면이 읽는 `getApplicableInstructions`, `getAgentInstructions`, `getProjectState`는 그대로다.
- web:
  - `jobs-model.ts`의 `awaitingCompletion`·`jobCompleted`, `stageStates(stage, completed)`. 다시 연 일은 라운드
    지시 뒤에 움직인 작업이 없으면 "계획"이다.
  - 작업이 모두 끝나도 그 일의 오케스트레이터가 차례 중이면(AP-D047) `agent-model.ts`의 `orchestratorDeciding`이
    참이고, 일은 "계획"이며 완료 확인이 오지 않는다. 카드는 "오케스트레이터가 다음 일이 있는지 보는 중"을 보인다.
  - 받은함 항목 `job`("완료 확인")은 의도 계약 다음, 맨 뒤다.
  - 완료 확인·결과·다시 열기 창은 `JobSheets.tsx`다. `AgentApp`이 열 때의 일을 붙잡아 두므로, 완료해 받은함에서
    빠져도 결과 창이 남는다.

### 6.6.5 맡긴 일의 대화와 대화 이름 (AP-T27 1단계, AP-D058, AP-D069, AP-D070)

- 입구: 관제실 입력창(`ControlRoom.tsx`의 `Ask`)은 프로젝트를 하나 고르고 project 범위 사람 지시를 만든다. 그
  프로젝트에 오케스트레이터가 없으면 먼저 만들고, 꺼져 있으면 다시 실행한다. 보내면 그 일의 대화가 열린다.
  `POST /api/agent/agents`는 `main-orchestrator`를 403 `AGENT_ROLE_DENIED`로 거절한다.
- 일과 말:
  - 일은 지금처럼 사람의 목표 지시다(`agent_jobs`, AP-D036). project 범위 목표는 보낸 순간부터 `listJobs`에 나온다.
  - 그 일의 사람 말은 목표, 라운드를 연 지시(`job.reopened`·`job.follow_up`의 `correlationId`), 그 밖의 답장이다.
    store `listGoalWork`가 셋째를 `replies`로 나누고, `AgentJob.replies`로 보인다.
  - 답장: Core `replyInJob`(`POST /api/agent/jobs/:id/reply`)이 `originUserInstructionId`가 목표인 사람 지시를
    만든다. 라운드는 그대로다. 완료한 일에는 거절한다(다시 열기를 쓴다).
- 에이전트의 말: DB v28 `agent_job_messages`. MCP `post_job_message`(`job_id`는 목표나 그 일의 사람 말)가 Core
  `postJobMessage`를 부른다. 명령 `job.message`는 프로젝트 오케스트레이터에게만 있고, 그 일이 닿는 프로젝트의
  오케스트레이터만 쓴다. 이벤트 `job.message`는 아무도 깨우지 않는다.
- 받았음: DB v28 `agent_instruction_receipts`(지시, 에이전트, `delivered_at`, `read_at`). 둘 다 처음 시각만 남는다.
  - 전달됨: `OrchestratorWakeups`가 `instruction.created`가 든 깨우기를 runtime이 받아들인 뒤 기록한다.
  - 읽음: `getInstructionsInForce`(`get_applicable_user_instructions`)와 `getDelegatedWork`가 에이전트에게
    돌려준 지시를 기록한다.
  - 멈춘 일: `StallMonitor`가 열린 작업이 있는 프로젝트에 더해, 지난 하루 동안의 사람 말을 프로젝트 오케스트레이터가
    읽지 않은 프로젝트를 본다(`listProjectsWithUnreadWords`). 원인은 `not-read`이고 작업 원인보다 앞선다.
- 대화 보기: `GET /api/agent/jobs/:id/conversation`(Core `getJobConversation`)이 일, 사람 말, 메시지, 그 일의
  질문·확인과 결과 보고, 수신 기록, 지금 받는 오케스트레이터, 나온 에이전트(정리된 것 포함)를 준다.
- 작업자의 말(2단계): `postJobMessage`는 오케스트레이터에게는 그 일이 닿는 프로젝트를, 다른 역할에는 그 일의
  작업·위임에 묶였는지(`#jobAgentIds`)를 본다. `#jobGoalOf`는 위임도 그 목표로 바꾼다. `requestHandoff`의
  `#requireReviewedPiece`가 작업자·전문가의 `manual-test`를 자기 작업의 두 리뷰가 통과할 때까지 거절한다.
  - web: `conversationItems`가 질문·확인(`handoff`)과 보고(`report`)를 끼워 넣는다. 열린 질문은 받은함의
    `InboxCard`를 그대로 쓰고, 보고의 결정은 선택지 버튼으로 바로 답한다.
  - web: `JobConversation.tsx`(관제실 위의 화면 `job`, 3초마다 다시 읽음). 순서와 수신 표시는 `job-conversation.ts`의
    `conversationItems`·`awaiting`이 정한다. 맡긴 일 카드의 [대화]와 관제실 입력창이 연다. 에이전트 Pane 안의 관제실
    context에는 `openConversation`이 없다.
- 대화 이름(AP-D070):
  - `agent_sessions.name_word`. 정리되지 않은 에이전트끼리 unique(부분 index `agent_sessions_live_name_word`).
  - 목록과 고르기는 `agent-names.ts`다. 등록할 때 store `freeNameWord`가 정하고, 다시 연 일로 돌아온 에이전트는 그
    사이 단어를 다른 에이전트가 쓰면 새 단어를 받는다(`unretireAgentSession`). v28이 기존 에이전트에 단어를 준다.
  - MCP는 `delegate`·`create_task`·`update_task`·`start_run`·`interrupt_agent`의 에이전트 자리에 id, 단어, 전체
    이름을 받는다(Core `resolveAgentReference`, 자기 프로젝트 안에서만). 지침 첫 줄이 에이전트에게 자기 단어를
    알린다(`managedAgentIdentity`).
  - web `agentIdentity`: 이름은 `프로젝트-단어`, 역할은 `role`로 따로 보인다. 단어가 없는 이전 에이전트는 역할과
    번호다.
- 사람이 바꾼 것(AP-T28, AP-D071): `agent-runtime/outside-changes.ts`의 `OutsideChangeWatch`.
  - 보는 곳: Core `listOpenJobProjectIds`의 프로젝트마다 같은 project group의 checkout(`agent_worktrees`에 있는 것은
    뺀다). git은 `SystemGitCommandRunner`로 승인된 root 안에서 HEAD, 브랜치, `status --porcelain`만 읽는다.
  - 알리기: 처음 본 것은 기준이다. 달라진 것이 다음 번에도 같으면 Core `recordOutsideChange`(Naru만)가
    `project.changed_outside`를 남긴다. 그 checkout의 에이전트(작업 위치가 그 checkout인 것)가 차례 중이거나 1분
    안에 상태를 보고했으면 기준만 바꾼다.
  - 대화: `getJobConversation`의 `outsideChanges`(그 일의 프로젝트, 목표 이후). web은 `outside` 항목으로 보인다.

### 6.6.6 작업 자리의 미리보기 (AP-T29, AP-D062, AP-D073)

- 기록: DB v29 `agent_previews`(작업 자리 하나에 한 줄. 포트는 unique, 프로젝트가 지워지면 함께 지워진다). Core
  `recordPreviewStarted`(포트를 바꾸지 못한다, 이벤트 `preview.started`)와 `recordPreviewStopped`(사람이나 Naru만,
  `preview.stopped`). 두 이벤트는 아무도 깨우지 않는다. 권한은 그 프로젝트의 `process.start`다.
- 실행: `agent-runtime/previews.ts`의 `WorkPreviews`.
  - 포트는 처음 띄울 때 43100\~43299에서 기록에 없고 bind할 수 있는 것을 정한다. 다시 띄울 때는 앞의 것을 끄고
    포트가 풀리기를 잠깐 기다린 뒤 같은 포트로 띄운다.
  - bind할 수 있다는 것은 모든 주소(`0.0.0.0`)와 내부망 주소에 각각 bind된다는 뜻이다(`portFree(port, 내부망 주소)`).
    Gateway의 Browser Pane 중계(AP-D054, `NARU_PREVIEW_ORIGINS`)가 내부망 주소의 같은 포트를 잡고 있으면 와일드카드
    bind는 되지만, 폰은 미리보기 대신 그 중계에 닿는다(AP-T33 2단계에서 찾음).
  - 프로세스는 `SharedProcessRuntime.start`로 Naru(system)가 `keep: "keep"`로 띄운다. 프로젝트에 기록하고, worktree면
    `cd '<자리>' || exit 1; `를 앞에 붙인다. 명령은 `export PORT=… HOST=0.0.0.0; <명령>; exit`다.
  - 띄울 때 그 자리의 HEAD(`git rev-parse --verify HEAD`)를 남긴다. 보일 때마다 지금 HEAD와 함께 준다.
  - 상태는 공유 프로세스 상태와 `http://127.0.0.1:<포트><경로>`의 응답(1.5초)으로 정한다.
  - `keep()`이 30초마다 열린 일이 있는 프로젝트의 끝난 미리보기를 다시 띄운다. 띄운 지 60초 안에 끝나기를 세 번
    되풀이하면 멈춘다(메모리에만 센다. 재시작하면 다시 센다). 멈출 때 Core `recordPreviewFailed`(Naru만)가
    `preview.failed`를 남겨 오케스트레이터를 깨운다. Naru가 띄운 프로세스(`agentSessionId`가 없는 것,
    `isNaruProcess`)의 `shared_process.updated`는 깨우지 않는다.
  - Naru가 다시 시작하면 Host session이 없는 프로세스는 `unknown`이 되고, 다음 `keep()`이 같은 포트로 띄운다.
  - `JobLifecycle.complete`는 병합한 worktree를 지우기 전에 `endWorkPlace`로 그 미리보기를 끄고 끔으로 남긴다.
- MCP: `start_preview`(`project_id`가 없으면 에이전트의 작업 자리, `command`, `path`)와 `list_previews`(자기
  프로젝트). 지침은 사람이 확인할 것과 결과 보고의 확인할 곳을 `start_preview`로 띄우게 한다.
- HTTP: `GET /api/agent/previews`, `POST /api/agent/previews/:id/restart`·`/stop`(사람, 제어권 필요).
- web: `WorkPreviews.tsx`의 `WorkPreviewList`가 맡긴 일의 대화 위쪽에 그 일의 프로젝트 미리보기를 보인다(5초마다 다시
  읽음). 문구와 낡음 판단은 `work-previews.ts`다. [여기서 보기]는 결과 화면과 같은 `PreviewFrame`(AP-D054)이다.

### 6.6.7 사람 차례 (AP-T30, AP-D065, AP-D074)

- 무엇: 받은함 항목 중 도구 승인과 `terminal-control`·`security-or-external`·`manual-test` 요청이다. web
  `human-turns.ts`의 `humanTurns`가 고르고 순서를 정한다(승인 먼저, 그다음 오래된 요청). 따로 저장하지 않는다.
- 보이는 곳: `HumanTurns.tsx`의 `HumanTurnList`. 관제실 맨 위(전체)와 맡긴 일의 대화(그 일의 `jobGoalId`만).
  한 줄은 할 일(요청의 첫 줄), 기다리는 에이전트, 기다린 시간, "다음:"(`resumeCondition`), [터미널 열기]·[열기]다.
- 끊긴 터미널: 요청의 `process` 첨부가 `starting`·`running`이 아니면 그 줄이 "터미널이 끊겼습니다"를 보인다. Core
  `eventConcernsAgent`는 자기 프로세스의 `shared_process.updated`가 `failed`·`unknown`일 때 그 에이전트를 깨운다.
  지침은 다시 준비해 `update_handoff`로 같은 요청의 다음 차수를 보내게 한다.
- 오케스트레이터의 요청: `#handoffJob`은 `job_goal_id`가 없으면 그 프로젝트에 열린 일이 하나뿐일 때 그 일을 준다.
- 답의 수신(T7): DB v30 `agent_handoff_receipts`. 전달됨은 `OrchestratorWakeups`가 `handoff.resolved`가 든 깨우기를
  runtime이 받은 뒤 Core `recordHandoffDeliveries`(Naru만, 요청한 에이전트의 것만)로 남긴다. 읽음은 요청한 에이전트의
  `getHandoff`(`get_handoff_status`)가 답한 요청에 남긴다. 둘 다 처음 시각만 남는다. `getJobConversation`의
  `handoffReceipts`로 보이고, web은 대화의 "내 답" 아래에 보인다.
- 재시작(T9): 요청·답은 DB에 있다. 깨우기는 runtime이 받은 뒤에만 `sent` cursor를, 차례가 끝난 뒤에만 cursor를
  넘긴다. 그래서 저장 직후 재시작이면 다음 Naru가 전달하고, 전달 직후 재시작이면 `resent`로 다시 보낸다. 닫힌 요청에
  다시 답하면 `AGENT_INVALID_STATE`다.
- 재시작 뒤 runner: AP-D042로 다시 띄운 Claude runner는, 다시 열 대화에 저장된 것이 없으면(`resumableRef`) SDK
  `sessionId`로 같은 id의 새 대화를 시작하고 곧바로 `conversation-ready`를 보낸다. 다른 id는 여전히 실패로 본다.

### 6.6.8 다른 프로젝트에 한 부탁 (AP-T28, AP-D077)

- 부탁: Core `delegate`에서 프로젝트 오케스트레이터가 자기 프로젝트가 아닌 프로젝트 범위를 주면 부탁이다
  (`#askingAnotherProject`). 권한은 자기 프로젝트로 본다.
  - 인용한 사람 지시의 일(`#jobGoalOf`)이 자기 프로젝트에 닿아야 한다(`#jobTouches`). 닿지 않으면
    `AGENT_SCOPE_DENIED`, 완료한 일이면 `AGENT_INVALID_STATE`다.
  - Naru가 만든 worktree는 거부한다(`AGENT_INVALID_REFERENCE`).
  - 부탁은 받는 프로젝트 범위의 에이전트 지시라서 그 프로젝트의 lead 오케스트레이터가 받는다. 일의 위임 목록에
    들어가 그 프로젝트가 그 일에 닿는다. 그래서 받은 오케스트레이터는 `postJobMessage`로 그 일의 대화에 말할 수 있다.
- 오케스트레이터 띄우기: `ManagedAgentSupervisor`가 에이전트의 `instruction.created`마다 Core
  `orchestratorNeededFor`(Naru만)를 묻는다. 받는 프로젝트에 정리되지 않은 오케스트레이터가 없으면 부탁한 에이전트의
  runtime으로 하나 등록하고 띄운다. 같은 프로젝트를 동시에 두 번 띄우지 않는다.
- 사람의 말: `replyInJob`은 그 일에 닿은 다른 프로젝트의 lead 오케스트레이터 중 이름 단어(전체 이름 포함)를 정확히
  하나 부르면 그 프로젝트 범위로 남긴다(`#namedJobOrchestrator`). 그 밖에는 일의 프로젝트 범위다. web
  `namedOrchestrator`가 같은 규칙으로 입력창 안내와 깨울 에이전트를 정한다.
- 대화: `getJobConversation`의 `requests`(다른 프로젝트 범위의 에이전트 위임)와 `joinedAgentSessionIds`(그 프로젝트들의
  lead 오케스트레이터). web은 `request` 항목("○○에 부탁")으로 보이고, 기다림 표시를 끝내지 않는다.
- `list_projects`: 프로젝트 오케스트레이터도 읽는다(이름, id, 개수, 오케스트레이터 여부). Naru의 worktree는 뺀다.

### 6.6.9 시안 판 (AP-T31 1·2단계, AP-D063, AP-D076, AP-D078)

- 기록: DB v31 `agent_drafts`(작업 자리마다 번호 unique, tree는 바뀌지 않은 판을 거르는 데만 쓴다). Core
  `recordDraft`(Naru만, 이벤트 `draft.created`는 아무도 깨우지 않는다), `listDrafts`·`getDraft`(그 프로젝트의
  `state.read`), `setDraftStar`(사람만).
- 쌓기: `agent-runtime/drafts.ts`의 `WorkDrafts`가 Core 이벤트를 듣는다. `agent_session.updated`가 `active`에서
  `idle`로 바뀌면(차례 끝) 그 에이전트의 작업 자리(`workProjectId ?? projectId`)에 켜진 미리보기가 있을 때 판을
  쌓는다. 작업 자리마다 한 번에 하나씩 차례로 쌓는다.
- 스냅샷: `draft-snapshot.ts`의 `snapshotDraft`.
  - 임시 index(`GIT_INDEX_FILE`, 판 디렉터리 안)에서 `read-tree HEAD`, `add --all`, `write-tree`를 한다.
  - 마지막 판의 tree와 같으면 멈춘다.
  - `commit-tree`(Naru 이름, 부모 HEAD)로 commit을 만들고 `update-ref refs/naru/drafts/<자리>/<번호>`에 둔다.
  - `SystemGitCommandRunner.run`은 덧붙일 환경으로 `GIT_INDEX_FILE`과 작성자·커밋자 이름·주소만 받는다.
- 사진: `ChromeDraftCamera`가 `playwright-core`로 `/Applications/Google Chrome.app`을 headless로 띄운다(자기 profile).
  - 3초 뒤 `http://127.0.0.1:<미리보기 포트><경로>`를 1280×800 JPEG로 찍는다.
  - 파일은 `<dataDir>/drafts/<판 id>.jpg`(600)다.
  - 찍지 못하면 판의 `picture`가 `none`이다.
- 경로: `GET /api/agent/drafts?workProjectId=`, `GET /api/agent/drafts/:id/picture`(세션 필요, private cache),
  `POST /api/agent/drafts/:id/star`(사람, 제어권 필요). MCP `list_drafts`는 번호, ref, commit, 별표, 사진 여부를 준다.
- web: `DraftStrip.tsx`가 미리보기 줄 아래에 판 사진 줄을 보인다(5초마다 다시 읽음). 하나를 고르면 크게, 둘이면
  나란히 보이고, 별표를 단다. 맨 끝(최신)에 있을 때만 새 판으로 따라간다. 되돌리기 버튼은 없다(AP-D076).
- 지침: 에이전트는 사람이 판을 가리키면 그 ref에서 작업 자리 파일을 되살리고 미리보기를 다시 띄운다.

### 6.6.10 사람이 직접 연 Pane의 Naru 도구 (AP-T28 첫째 항목, AP-D071, AP-D075)

- 자격: DB v32 `agent_pane_capabilities`(digest만, Pane이 지워지면 함께 지워짐). Core `issuePaneCapability`(사람·Naru),
  `authenticatePane`, `revokePaneCapabilities`(Naru). 토큰 모양은 에이전트 자격과 같고 다른 표에 있다.
- 실행: `LaunchProfileRegistry.resolve(context, "launch")`일 때만 `personPaneTools(paneId)`로 자격을 만든다.
  `"launch"`는 Claude·Codex 통합 port의 `launch()`와 legacy PTY 실행만 넘기고, 점검(`preflight`)은 넘기지 않는다.
  - Claude(`claude-code`): `--settings`(Naru 활동 hook + `permissions.allow: ["mcp__naru"]`)와 `--mcp-config`
    (`naru` stdio 서버)를 더한다. `--strict-mcp-config`는 쓰지 않는다.
  - Codex(`codex-main`·`codex-quick`): `--config mcp_servers.naru.command/args/env`를 `resume` 앞에 더한다.
  - MCP 서버의 환경은 `NARU_AGENT_SOCKET`, `NARU_AGENT_CAPABILITY`, `NARU_AGENT_TOOLSET=pane`이다. Claude·Codex 자신의
    환경에는 자격이 없다.
- MCP와 socket: `agent-mcp-cli`는 `NARU_AGENT_TOOLSET=pane`이면 `paneToolDefinitions()`만 내놓고 다른 안내를 준다.
  `AgentSocketServer.handle`은 에이전트 자격이 아니면 Pane 자격을 보고, Pane에는 `PANE_TOOLS`만 실행한다.
- 도구(`pane-tools.ts`): `ask_project`(프로젝트 이름 또는 id, 글), `talk_to_agent`(이름 단어 또는 전체 이름, 글),
  `read_results`(맡긴 일 목록과 이 Pane이 넘긴 것, 또는 한 일의 대화와 마지막 결과 보고). 앞의 둘은 Core
  `proposeHandover`로 넘길 글(DB v32 `agent_pane_handovers`, `pending`)만 만든다.
- 사람의 결정: `GET /api/agent/handovers`(받는 곳 이름을 붙임), `POST /api/agent/handovers/:id/send`(고친 글,
  idempotency), `POST /api/agent/handovers/:id/drop`. 보내면 Core `sendHandover`가 원문 사람 지시를 만든다(ask는
  프로젝트 범위, say는 그 에이전트 범위). route는 ask에 오케스트레이터가 없으면 그 Pane의 runtime으로 등록해 띄우고,
  꺼진 대상은 다시 띄운다.
- web: `pane-handovers.tsx`가 3초마다 읽고, `WorkspaceLayout`의 `paneBanner`가 Claude·Codex Pane의 터미널 위에
  `HandoverBar`를 보인다. 터미널은 그 아래에서 그대로 쓴다.

### 6.6.11 산출물 버전과 대안 비교 (AP-T31 3단계, AP-D067, AP-D079)

- 기록: DB v33이 `agent_handoffs.draft_id`(판이 지워지면 null)와 `agent_drafts.label`을 더한다. 스토어
  `latestDraft(자리)`, `findDraft(자리, 번호)`.
- 쌓기: `WorkDrafts`는 세 길로 판을 쌓고, 작업 자리마다 한 줄로 차례를 지킨다.
  - `take`: 차례 끝. 켜진 미리보기가 있어야 하고, 바뀌지 않았으면 쌓지 않는다(6.6.9).
  - `version`: 요청의 판. 미리보기가 없어도 쌓고(사진 없음), 바뀌지 않았으면 마지막 판을 준다.
  - `stack`: 에이전트가 붙인 이름(`label`)으로 쌓는다. 바뀌지 않았으면 마지막 판을 준다.
- 도구: `request_human_handoff`·`update_handoff`가 Core를 부르기 전에 선택지의 `draft_seq`를 판 id로 바꾸고
  (`draftIdBySeq`), 요청한 에이전트의 작업 자리를 `version`으로 쌓아 요청의 판으로 넘긴다. 같은 호출이 이미
  기록됐으면 쌓지 않는다. MCP `stack_draft {label, project_id?}`는 판 번호, ref, 이름, 사진 여부를 준다.
- Core: `requestHandoff`·`updateHandoff`는 `draftId`와 선택지의 `draftId`가 요청한 에이전트 작업 자리의 판인지
  본다(`AGENT_INVALID_REFERENCE`). `updateHandoff`에 판이 없으면 앞 차수의 판을 둔다. `resolveHandoff`는
  `seenDraftId`가 있으면 요청의 판과 그 자리의 마지막 판 중 새것보다 오래된 판인지 보고 `AGENT_REVISION_STALE`(409)로
  거절한다. 받으면 답에 `seenDraftId`를 남긴다. `handoffDrafts`(사람)는 물은 판, 지금 판, 선택지별 판을 준다.
- 경로: `GET /api/agent/handoffs/:id/drafts`, `POST /api/agent/handoffs/:id/resolve`의 `seenDraftId`.
- web: `HandoffDrafts.tsx`의 `HandoffDraftView`가 결정 창에 대안 사진을 나란히(2·3열, 640px 아래는 한 열) 놓는다.
  사진을 누르면 그 선택지를 고른다. 아래에 "확인할 판: N번"과, 대안으로 보이지 않는 판이면 그 사진을 둔다. 물은
  판보다 새 판이 있으면 "판이 바뀌었습니다"를 보인다. `handoff-drafts.ts`의 `useHandoffDrafts`가 창이 열린 동안 5초마다
  다시 읽고, 지금 판을 답과 함께 보낸다. 거절되면 바로 다시 읽는다. `api.resolveHandoff`는 `AGENT_REVISION_STALE`을
  한국어 문구로 바꾼다.
- 지침: 요청과 다음 차수에 Naru가 판을 남긴다. 대안은 하나씩 만들어 `stack_draft`로 이름을 붙여 쌓고,
  `product-decision`의 선택지에 `draft_seq`를 붙인다. 고른 판에서 이어서 만든다.

### 6.6.12 대화 지도 (AP-T32, AP-D064, AP-D080)

- 기록: DB v34.
  - `agent_sessions.role_line`.
  - `agent_pane_conversations`(Pane마다 이름 단어 unique, 한 줄 역할, Pane이 지워지면 함께 지워짐).
  - `agent_pane_messages`(받는 Pane, 보낸 이름과 보낸 쪽, 글, `pending`·`put`·`dropped`).
- 이름: 스토어 `nameNewPaneConversations`가 관리형 세션이 없는 Claude·Codex Pane 가운데 돈 적 있는 것(running,
  또는 codex·claude session id)에 이름을 붙인다. `#liveNameWords`는 살아 있는 에이전트와 사람이 연 대화의 단어를
  함께 본다. 그래서 둘 사이에도 단어가 겹치지 않는다.
- Core:
  - `listPaneConversations`(사람)는 이름을 붙인 뒤, Pane의 run 상태·활동·제목과 받을 말 수를 준다.
  - `listConversations(actor, projectId?)`는 에이전트가 읽는 지도다(이름, 종류, 역할, 한 줄 역할, 작업 자리 이름,
    상태). `conversationMapForPane`은 Pane 도구용이고 자기 이름을 함께 준다.
  - `setRoleLine`(사람), `setOwnPaneRoleLine`(Pane 도구).
  - `talkToPane`(관리형, `message.send`, 받는 Pane의 프로젝트 안, idempotent).
  - `talkFromPane`(Pane 도구): 단어가 살아 있는 에이전트면 `proposeHandover`, 사람이 연 대화면 Pane 말을 만든다.
  - `listPendingPaneMessages`, `decidePaneMessage`(사람, 한 번만).
- 도구: MCP `spawn_agent.role_line`, `list_conversations`, `talk_to_pane`. Pane 도구 `set_my_role`,
  `list_conversations`, 그리고 사람이 연 대화의 이름도 받는 `talk_to_agent`. Pane 모드 MCP 안내는 `[이름] 글` 모양을
  알린다.
- 경로:
  - `GET /api/agent/conversations`
  - `PUT /api/agent/sessions/:id/role-line`
  - `PUT /api/agent/conversations/:paneId/role-line`
  - `GET /api/agent/pane-messages`
  - `POST /api/agent/pane-messages/:id/put`, `POST /api/agent/pane-messages/:id/drop`
  - 쓰기는 모두 제어권이 필요하다.
- web:
  - `ConversationMap.tsx`가 관제실의 "대화" 칸이다. 에이전트 줄(`AgentRow`)과 사람이 연 대화 줄(누르면 그 Pane을 연다)
    아래에, 한 줄 역할(적기·고치기), 작업 자리와 브랜치, 미리보기 주소, 받을 말 수를 둔다.
  - `conversation-map.ts`가 `/api/agent/conversations`·`/api/agent/previews`를 5초마다,
    `/api/project-groups`(브랜치)를 30초마다 읽는다.
  - `HandoverBar.tsx`의 `PaneMessageBar`가 받는 Pane 위에 뜬다. `TerminalPane`의 `banner`는 함수일 수 있고,
    `PaneInput.put`을 받는다. `put`은 붙여넣기와 같은 제어권 검사 뒤 `terminal.paste`만 하고 Enter는 보내지 않는다.

## AP-T39 다녀온 사이

AP-D101~104는 별도 앱에서 검증한다. 상태와 완료 기준은 [TASKS](TASKS.md#ap-t39-다녀온-사이-독립-앱-v4-ap-d101104),
시험 절차는 [복귀 시험](validation/return.md)에 둔다.

### 감지와 호출

- `StallMonitor.tick`은 `monitoredRoomIds`로 완료하거나 정지하지 않은 방을 읽는다. 화면의 대화 수 제한은
  여기에 적용하지 않는다. `roomChecks`가 작업과 선행 조건, 연결된 질문, 검토, hold, 실행 승인과 담당자
  상태를 대조한다. 작업 배정 전에는 사람의 말에 대한 미전달 영수증이 근거다. 기존 방 밖의 일은
  프로젝트 단위 경로에 남는다.
- `project.stalled`의 상관 ID는 방이다. 작업이나 미전달 메시지·수신자와 마지막 진척 시각으로
  같은 정지 구간을 식별한다. 첫 감지와 한 주기 뒤 재확인은 같은 구간에 속한다. 재기동 시 DB의
  이벤트로 복원한다. 첫 후속 활동은 작업 상태, 실행 시작·진행·종료, 검토, 산출물에서 찾는다.
  미전달 메시지는 실제 턴이 받은 시각을 쓴다. 전달·읽음은 동의로 간주하지 않는다.
- `OrchestratorWakeups`는 기존 커서와 writer를 사용한다. 방의 일상 활동으로 인한 기본 관찰 턴은 0회다.
  쉬는 담당자의 첫 알림은 담당자에게만 보낸다. 조율 요청과 승인 요청, 사람의 직접 호명은 즉시 전달한다.
  사람이 잡은 채널, 횟수 제한, 중복 전달 시 재확인 규칙을 유지한다. 처리 성공을 모델의 응답으로 추정하지 않는다.

### 사람이 결정한 내용과 검토

- 기존 v1 handoff에 선택적 `urgentReason`, `observations`를 더했다. 쓰기 도구에서는 `urgent_reason`과
  `observations`다. 답변 POST는 클릭할 때의 `seenRound`와 판이 있으면 `seenDraftId`를 전송한다.
  생략된 차수는 레거시 첫 질문에서만 허용한다. 서버는 `chosenOption`과 같은 라벨의 대안에서
  `chosenDraftId`를 찾는다. 브라우저가 답한 작업 자리와 판을 다시 확인하고 원자적으로 닫는다.
  `stack_draft`와 `list_drafts`의 `id`가 그 판의 Git ref와 연결된다. 실제 복원은 작업자가 담당한다.
- 사람만 쓸 수 있는 `POST /api/agent/projects/:id/guidance`는 기존 쓰기 가드와 `expectedRevision`,
  `idempotencyKey`를 사용한다. 없으면 0판, `text: null`은 새 철회 판이다. 1,200자 이내의 현재 기준이
  프로젝트 자리와 다음 턴에 보인다. 철회는 과거 대화나 DB의 기록을 지우지 않는다. `read_room`은
  현재 작업자의 프로젝트 기준과 그 방 안의 해당 프로젝트 결정 최근 12건을 돌려준다.
- 방의 `submit_review` 통과에는 `git rev-parse HEAD`로 확인한 전체 `reviewed_commit`과 해당 작업의
  `read_room.tasks[].intentVersion`을 `intent_version`으로 제출한다. 검토자의 실제 수행 내용까지
  증명하지는 않는다. 최신 두 검토와 요청의 커밋·지시가 일치하고 가로막는 질문이 없어야 승인할 수 있다.
  방 밖의 기존 검토 계약은 유지한다.
- `AgentWorkspace.requestMerge`가 프로젝트 HEAD와 요청한 커밋의 공통 조상 이후 변경 경로를 구한다.
  이름 변경 양쪽을 포함한다. 경로 자체를 새 테이블에 적지 않고 각 경로의 SHA-256만 같은 요청에 묶는다.
  같은 프로젝트, 다른 방의 유효한 요청을 비교해 파일 수만 보여 준다. 겹친 한 쪽이 총괄 허락을 얻었으면
  다른 쪽은 기다린다. 허락 해제와 합치기 뒤 총괄에게 다시 알린다. 실행 시 프로젝트별 순서를 지키고
  직전까지 브랜치와 승인을 대조한 뒤 확인한 객체를 Git에 넘긴다.

### DB와 웹 호환성

- v41은 기존 v38까지의 기록을 유지하며 `agent_project_guidance`, `agent_merge_paths`와 검토·합치기
  요청의 근거 열, 조회 인덱스를 추가한다. 기존 근거는 NULL로 두어 방의 재검토와 새 요청이 필요하다.
  다른 실험의 v39와 v40은 거부한다. 이 실험은 빈 설치로만 배포한다. 기존 DB에 대한 역방향 변경은 없다.
  v41 DB를 이전 앱에 전달하지 않는다.
- `RoomView`의 추가 필드는 선택적이다. 요청 차수와 검토 증거 요구가 강화되어 새로운 웹·서버·런타임 지침을
  한 설치에서 함께 배포한다. 구형 클라이언트가 보낸 오래된 답변은 409로 거절한다. 웹의 기본 화면 선택과
  읽은 시점은 앱 경로별로, 새 일 입력은 경로와 프로젝트별로, 답안은 요청·차수·본 판별로 나뉜다.
  `ReturnSummary`는 열린 요청을 읽음으로 지우지 않는다. `WorkPreviews.keep`이 시작한 현재 프로세스만
  복구 이력에 포함하며 응답 상태를 별도로 확인한다. 새 프로세스는 미리보기 프레임을 다시 연결한다.

## AP-T40 방의 지금 탭

- `roomNow`는 `RoomView`와 현재 작업 신호에서 사람의 차례, 진행·대기·완료, 마지막 대화와 시험
  결과를 계산한다. 앞에 이미 나온 대기 항목은 진행 목록에서 한 번 더 나열하지 않는다. 활동 신호가
  없으면 진행 기록과 현재 작업을 구별한다. 한 작업의 통과가 다른 작업의 최근 실패를 가리지 않는다.
- `reading-model`은 작성한 첫 문단을 글자 단위로 줄인다. 시험 결과는 종료 코드, 검토는 최신 판정과
  서버의 합치기 조건을 사용한다. 긴 원문은 요청·보고·문서·변경별로 펼친다. 같은 경로의 문서가
  여러 작업 자리에 있으면 요청자의 작업 자리를 식별할 때만 연결한다.
- 방의 탭 선택과 펼침은 화면 안에서만 관리한다. 문서 본문과 파일별 차이는 해당 항목을 열 때
  가져온다. 새 요약용 모델 호출이나 저장소가 없다. v1 API, 도구 입력 형식과 DB v41은 그대로 쓰며
  이전 질문과 문서도 다시 작성할 필요가 없다.

### 합치기 순서와 메시지 한도 (AP-D106)

- `mergeDecision`은 현재 총괄 답변, 겹치는 방과 서버의 승인 조건을 함께 확인한다. 총괄의 허락이
  없으면 방에 상태만 남긴다. 다녀온 사이에는 검토 요청 대신 현재 대기 사유가 나온다. 다른 작업의
  질문은 유지한다. 총괄 허락 후에도 검토·지시가 달라졌으면 기존 재검토 절차를 거친다.
- v1의 요청 형식과 DB v41은 그대로다. 구형 화면이 총괄 보류 중 보낸 사람 승인 및 대리 허락과,
  다른 방에 우선권이 있을 때 보낸 허락은 서버가 `409 AGENT_INVALID_STATE`로 거절한다. 기존 승인은
  덮어쓰지 않는다. 구형 클라이언트의 총괄 응답 전 사람 승인은 계속 지원하며 실행 직전 두 허락을
  모두 확인한다. 승인 순서나 채팅 기록을 변환할 필요가 없다.
- `RoomView.exchanges`는 마지막 사용자 발언 뒤 내부 발언 수다. 메시지 한도는 `roomTurns`에 넣지
  않는다. 별도의 메시지나 승인 요청을 보내지 않으며 사용자에게 하는 보고와 독립 작업은 가능하다.

### 방별 복귀와 읽음 위치 (AP-D107)

- `catch-up`은 방마다 지난 작업 상태, 시험 시간과 종료 코드, 검토 ID, 합치기 결과 ID를 현재
  `RoomView`와 비교한다. 실패·막힘을 앞에 두고 작업자가 사람에게 보낸 첫 문단을 짧게 붙인다.
  줄기에는 우선 세 방을 보여 준다. 최근 기록과 대화의 읽음 위치를 따로 관리한다.
- `conversation-reading`은 앱 경로와 방 ID 또는 프로젝트 ID로 구분한 브라우저 저장소에 마지막
  대화 ID와 시각, 작업별 비교 값만 남긴다. 같은 앱의 탭은 저장소 변경을 반영한다. 저장소를 쓸 수
  없으면 그 탭의 메모리에 유지한다. 원문·경로·작업명은 저장하지 않는다. 새 브라우저에서는 최근
  24시간 내의 변화와 마지막 사용자 발언 뒤의 대화로 시작한다.
- 발언의 수신 시각에 따라 말풍선을 배치하기 전에 서버 순서에서 첫 미확인 발언을 고른다.
  목록 미리보기로 위치를 갱신하지 않는다. 화면에 보이고 포커스가 있는 대화에서 끝에 머물거나,
  아래로 읽다가 멈추면 표시된 발언까지만 갱신한다. 사용자가 명시적으로 읽음이나 최신 이동을
  선택할 수도 있다. 위를 읽을 때는 새 메시지를 따라 스크롤하지 않는다. 열린 질문은 계속 남는다.
- 저장한 위치가 현재 대화 범위보다 오래되면 인증한 사람이 `GET /api/agent/talk/:id/next`로
  그 위치부터 읽는다. `roomId`와 `projectId` 중 정확히 하나로 범위를 지정한다. 다른 방이나
  프로젝트의 대화는 반환하지 않는다. 첫 항목은 기준 발언이며 다음 100개까지 수신 기록을 붙인다.
  `(created_at, rowid)` 순서다. 최신 창과 겹친 ID는 최신 쪽을 쓰고, 사이에 빈 부분은 이어 읽기와
  재시도를 제공한다. 이전 대화가 더 있으면 수를 하한으로 표시한다.

### 워크트리와 합치기 (AP-D108)

- 방의 워크트리에서 검토 중인 작업은 최신 검토 둘이 같은 커밋과 현재 지시를 통과하고 차단 질문이
  없을 때 완료된다. 검토만으로 파일 순서를 예약하거나 작업자에게 합치기를 맡기지 않는다. 예전
  작업이 이 조건을 만족한 채 검토에 남았다면 끝내기 미리보기에서 제외하고, 실제로 방을 끝낼 때
  완료 처리한다. 작업자가 올린 커밋만으로는 워크트리를 정리하지 않는다.
- 인증된 `GET /api/agent/room-worktrees`는 종료한 방까지 등록된 작업 자리를 반환한다.
  `GET /api/agent/projects/:id/branches`는 해당 프로젝트의 실제 체크아웃과 각 작업 자리의 경로,
  Git 공용 디렉터리와 브랜치를 확인한다. 읽지 못한 분기는 따로 표시한다. 지도에서 비교할 때만
  Git을 읽는다. 분기점과 양쪽에만 있는 커밋 수, 파일 겹침, 기준에 없지만 선택한 이력에 포함된
  다른 작업의 현재 커밋을 구분한다. 파일별 차이는 기존 방의 diff 요청에 `workProjectId`를 더해
  같은 작업의 여러 자리를 구분한다.
- `POST /api/agent/room-worktrees/:id/prepare`와 `/merge`는 작업 자리 ID, 작업 커밋과 대상
  브랜치·커밋, 직전 요청 ID 또는 null, 중복 방지 키를 받는다. 종료 후 선택한 경우 그 종료 시각도
  보낸다. 세션·Origin·CSRF·제어권 검사를 거친다. 서버는 프로젝트별로 직렬화하며 비동기 검사 뒤
  제어권을 재확인한다. 준비하면 총괄에게 순서를 묻는다. 겹친 파일의 우선권은 같은 프로젝트의
  다른 방에서 유효한 요청만 검사하며 경로 비교에는 해시를 쓴다.
- 최종 확인 시 양쪽의 현재 브랜치와 커밋, 미커밋·미추적 변경, 기존 병합 진행 여부, 현재 작업 자리와
  검토·질문·순서를 재확인한다. 사람의 승인을 기록하고 확인한 커밋으로만 로컬 병합 커밋을 만든다.
  실패 시 이번 병합을 중단하고 요청을 닫는다. 방을 끝낼 때는 그 작업 자리의 실제 병합 영수증과
  기존 Git 정리 검사를 모두 통과해야 정리 대상이다. 보관한 분기를 나중에 합쳐도 방을 자동으로
  열거나 정리를 다시 실행하지 않는다. 재개할 때는 사용자가 쓴 지시를 소속 작업자에게 전달한다.
- v1에 선택·비교 API와 요청의 선택 필드를 추가했다. v41에서 v42로 올릴 때
  `agent_merge_requests`에 `work_project_id`, `target_branch`, `target_commit`, `merge_commit`,
  `room_completed_at`을 nullable로 더한다. 과거 행에 현재 Git 값을 추정해서 넣지 않는다.
  누락된 요청에는 합칠 권한이나 파일 우선권이 없다. 명시한 보류는 같은 작업 커밋과 지시로 다시
  준비해도 유지한다. 기존 v39·40 거절 조건도 유지한다.
- 예전 사람 승인 API는 보류와 아직 답하지 않은 총괄의 대리 허락만 받는다. 사람의 실행 승인은
  409로 거절한다. 기존 MCP `request_merge`는 제거하지 않고 지도 사용을 안내하며 거절한다.
  `merge_task`는 방 밖에서만 동작한다. 서버와 웹을 함께 업데이트하고 기존 탭을 새로 연다.
  운영 전환은 별도 승인과 사전 백업이 필요하다. 구버전 복귀 시 업그레이드 전 백업과 해당 버전의
  앱을 함께 사용한다.
