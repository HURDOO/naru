# Agent Platform v0 결정 기록

목표 명세 원문은 [SOURCE_SPEC.md](SOURCE_SPEC.md)다. 아래 결정은 원문과 기존 Naru·DurableSession·Workstation
계약 사이의 충돌을 해소한다. 완료된 기존 결정은 소급 수정하지 않는다. 기존 계약을 대체하는 부분은
해당 구현 Task에서 versioning, consumer 호환성, migration과 함께 적용한다.

상태 값은 세 가지다.

- `direction-approved`: 사용자가 방향을 승인했다. 세부 계약은 Gate 1(AP-T08)의 검증 증거로 확정한다. 재기획
  부품(AP-D061~D068)은 사용자가 구현을 보고 확정한다(AP-D072).
- `accepted`: 확정됐다.
- `proposed`: 아직 승인 전이다.

## AP-D001. 프로그램 경계와 원장

- 상태: accepted (2026-10-15)
- 결정: Naru Agent Platform 전환은 `docs/agent-platform-v0/`의 독립 program으로 진행하고 상태는
  [TASKS.md](TASKS.md) 한 곳에서 관리한다.
  - 사용자 원문 명세는 `SOURCE_SPEC.md`에 보존한다. prettier 공백 정리만 했고 문장은 바꾸지 않았다.
  - 원문 명세의 산출물 `docs/naru-vnext/00~06`은 저장소 관례에 맞춰 이 디렉터리의 `AUDIT`,
    `VALIDATION`, `DECISIONS`, `TASKS`, 그리고 이후의 `ARCHITECTURE`, `ACCEPTANCE`, `OPERATIONS`,
    `LIMITATIONS`로 대응시킨다.
- 이유: Gateway, Naru, DurableSession은 하나의 monorepo다. 기존 program(`workstation-v0`,
  `private-ingress-v0`)과 같은 경계를 쓰면 계약 문서와 원장이 한 곳에 모인다.

## AP-D002. 원문 저장 경계: Naru가 원본인 데이터만 저장한다

- 상태: accepted (2026-10-15; 방향은 사용자가 승인했고 세부는 Gate 1 검증으로 확정했다)
- 배경: 기존 Naru는 terminal과 Codex·Claude 원문을 저장하지 않는다. DB에는 Project, Pane, layout,
  activity, 런타임 session ID만 있고, 대화 원문은 런타임(`~/.codex`, Claude JSONL)이 소유한다
  (SPEC "terminal/Codex 원문은 영구 저장하지 않는다", DurableSession v0 비목표).
- 결정: Naru가 원본(source of truth)인 데이터는 저장하고, 런타임이 원본인 데이터는 복제하지 않는다.

  저장하는 것:
  - Naru UI(Chat, Inbox, Project)에서 입력한 사용자 지시. 불변 원문, ID, 범위를 저장하고 수정은
    supersede 관계로 남긴다.
  - Naru가 관리하는 agent session에서 사용자가 TUI에 직접 제출한 prompt. 원문을 저장한다. 사용자가
    만든 기존 Pane에는 적용하지 않는다.
  - Naru MCP를 거친 에이전트 간 위임 메시지 원문
  - Intent Contract, Plan, Task, Handoff, 설계 변경 제안, 리뷰 판정, 사용자 결정, Manual Test 결과.
    idempotency key를 함께 저장한다.

  메타데이터와 참조만 저장하는 것:
  - Event Store: 유형, 행위자, 대상, 상관 ID, idempotency key, 처리 상태. 본문은 위 도메인 테이블을
    참조한다.
  - Artifact: commit, branch, 경로, 테스트 명령, exit code, 요약 수치

  저장하지 않는 것:
  - 에이전트 대화와 도구 출력. 런타임 API로 다시 읽는다.
  - terminal 출력. 지금처럼 메모리에 bounded로만 둔다.
  - 비밀 입력
  - 구조화 로그와 Push의 본문

- 이유:
  - 원본 지시가 재해석으로 대체되지 않으려면 Naru가 원본을 소유해야 한다(INV-01, INV-08).
  - 런타임 대화는 compact되거나 삭제되고 형식도 다르다. 복제하면 동기화 문제와 유출면만 늘어난다.
  - Event에 본문을 복제하면 삭제와 정정이 append-only 로그와 충돌한다. 오케스트레이터 wakeup의
    컨텍스트도 커진다. 자동 신호 출처에 섞인 원문이 저장되는 경로도 생긴다.
- 전제와 검증: "런타임 공식 API만으로 대화 이력 전체를 다시 구성할 수 있는가"를 V02, V03, V12에서
  확인한다. 안 되면 bounded cache를 별도 결정으로 다룬다.
- 결과: DB 백업에 지시 원문이 포함된다. 백업은 지금처럼 owner-only를 유지한다. Project 삭제는
  지시를 cascade 삭제한다. 사용자가 요청하면 개별 지시를 영구 삭제(forget)할 수 있다.

## AP-D003. terminal 입력 기록과 비밀 입력

- 상태: accepted (2026-10-15)
- 결정:
  - 사람이 PTY에 입력한 key는 기록하지 않는다. 기존 경계를 그대로 유지한다.
  - 에이전트가 Naru MCP로 PTY에 보낸 입력은 원문을 기록한다. Activity 표시, 감사, 그리고 재시작
    뒤 같은 명령의 중복 전송을 막는 데 쓴다. 에이전트의 native shell 실행은 런타임 기록에 남으며
    Naru는 저장하지 않는다.
  - Host나 Naru는 echo나 termios 상태로 비밀번호 프롬프트를 감지하지 않는다. 화면에 비밀번호나
    비밀 입력 요구가 나타나면 **에이전트가 스스로 판단해** TERMINAL_CONTROL handoff를 요청한다.
    이 행동 규칙은 Skill과 지침에 둔다. 에이전트에게는 비밀값을 제공하지 않는다.
  - 사람은 필요할 때 Naru UI에서 secure input을 켠다. secure input으로 넣은 bytes는 PTY에만 전달하고
    observer 중계, 기록, 로그, draft 저장 경로를 거치지 않는다.
- 이유: full-screen TUI도 echo를 끄기 때문에 terminal 모드 감지는 오탐이 많다. macOS PTY의 상태를
  믿을 만하게 읽을 수 있는지도 확인되지 않았다. 판단은 LLM에, 강제 경계(비밀값 미제공, 기록 경로
  분리)는 코드에 둔다는 INV-02의 원칙을 따른다.
- 검증: 사람 입력 경로가 어디에도 남지 않는지, secure input을 넣을 수 있는 위치는 V10에서 감사한다.

## AP-D004. Agent-facing Naru MCP

- 상태: accepted (2026-10-15; 방향은 사용자가 승인했고 세부는 Gate 1 검증으로 확정했다)
- 배경: DurableSession v0와 LIMITATIONS는 MCP server를 비목표로 두었지만, Core API를 transport와
  무관하게 설계했고 `readEvents`와 `waitForEvents`를 MCP-ready로 남겨 두었다.
- 결정:
  - Naru가 띄운 agent session에만 stdio MCP server(Naru에 포함된 bin)를 주입한다.
  - MCP server는 owner-only UDS로 Naru Core API를 호출한다. 네트워크 listener는 열지 않는다.
  - Host 접근은 Naru를 경유하고, Host는 기존 capability 검사를 유지한다.
- 범위:

  | 단계 | 내용                                                                                         |
  | ---- | -------------------------------------------------------------------------------------------- |
  | L1   | 오케스트레이션: 상태와 지시 조회, plan, delegate, progress, artifact, review, 설계 변경 제안 |
  | L2   | DurableSession: 목록, 관찰, 생성, controller일 때 입력, 제어 request/release, 자기 세션 stop |
  | L3   | agent와 런타임: managed agent 생성, 메시지, interrupt, Run과 자식 조회                       |
  | L4   | 사람 채널: Handoff와 push, Manual Test 환경                                                  |
  | L5   | Workspace와 UI: 정책 범위의 worktree 생성, Pane 열기(에이전트가 열었음을 표시), project 연결 |
  | L6   | merge gate: 리뷰와 승인 상태 조회, gate 통과 시 merge                                        |

- 노출 금지: Gateway, distribution, 운영(install, upgrade, reconfigure, DNS, TLS), passkey와 인증,
  사용자 제어권 preempt, Naru 설정(root, profile), 다른 project 범위 데이터, terminal 원문 대량 export.
- 결과: L6은 MCP만으로 강제할 수 없다. 에이전트가 native git을 쓸 수 있기 때문이다. main 보호 장치는
  Phase 2에서 별도 결정으로 다루고, project별 설치는 사용자 승인을 받는다. wakeup은 MCP notification이
  아니라 Naru의 turn 트리거로 한다.

## AP-D005. 쓰기 권리의 세 계층과 사람 개입 hold

- 상태: accepted (2026-10-15; 방향은 사용자가 승인했고 세부는 Gate 1 검증으로 확정했다)
- 배경: 지금 Naru `LeaseManager`(`apps/server/src/lease.ts`)는 instance 전체에서 한 browser만
  controller로 둔다. 이 lease가 모든 terminal 입력과 HTTP 변경을 통제한다. Host는 이미 Session별
  controller, generation fencing, preempt를 제공한다.
- 결정: 쓰기 권리를 세 계층으로 나눈다.
  1. **사람 기기 lease**: 사용자의 기기 중 하나만 사람 입력 기기가 된다. 기존과 같다. 범위는 사람
     입력으로 좁힌다. 에이전트의 동작은 이 lease를 거치지 않는다.
  2. **Session holder**: `human` 또는 `agent:<id>`. 기본값은 Session을 만든 쪽이다.
     - 사용자가 만든 기존 Pane에서는 에이전트가 request만 할 수 있고, 승인은 사람이 한다.
     - 사람이 개입(takeover)하면 `human_hold`가 걸린다. hold는 특정 기기가 아니라 사람에게 붙는다.
     - hold는 세 경우에 에이전트에게 자동 반환된다: 명시적 반납, 연결 끊김 뒤 유예 시간 초과,
       입력 없는 idle 시간 초과. 두 시간 값은 운영 설정으로 마지막에 정한다(AP-D007).
     - 에이전트는 새 generation으로 다시 획득하고, 입력 전에 snapshot을 다시 읽는다.
     - 에이전트에게는 preempt를 주지 않는다.
  3. **대화 writer**: agent 대화에 turn을 넣을 주체(Chat, TUI, orchestrator). 세부 protocol은
     V01~V03 결과로 확정한다.
- 개입 방식은 두 가지다.
  - "지시만 보내기": hold 없이 다음 turn에 반영한다.
  - "직접 개입": hold를 건다. hold 중 orchestrator의 send, delegate, interrupt는
    `AGENT_HELD_BY_HUMAN`으로 거부하고 queue에 쌓지 않는다. 읽기와 다른 독립 작업은 허용한다.
- hold가 끝나면 `agent.hold_released` 이벤트(사유, 기간, hold 중 생성된 instruction과 session 참조)로
  orchestrator를 깨운다. 사람이 orchestrator 자체를 hold하면 그동안 이벤트를 쌓았다가 해제 시 한
  묶음으로 전달한다.
- 이유: 쌓아 둔 메시지는 개입 전 상태를 기준으로 작성됐다. 그대로 전달하면 사람이 바꾼 방향을 덮어쓸
  수 있다(INV-08). 거부하면 orchestrator가 최신 상태로 다시 판단하게 된다.
- 결과: SPEC의 "한 active controller"와 LIMITATIONS의 "instance 전체 한 controller surface"는 구현
  Task에서 새 계약과 migration으로 대체한다. 다중 사람 접속(T38)과는 별개다.

## AP-D006. 에이전트의 Session 생성

- 상태: accepted (2026-10-15)
- 결정:
  - 에이전트는 Naru MCP로만 DurableSession을 만든다. 예: dev server, ansible, managed worker.
  - Naru가 project, task, run, agent, 목적, 명령, 포트 바인딩을 먼저 기록한 뒤 같은 idempotency key로
    Host Session을 만든다.
  - cwd는 project `realpath` 안으로 제한한다.
  - 바인딩이 없는 Session은 reconciler가 찾아 표시한다.
  - 에이전트에게 DS CLI credential을 직접 주지 않는다.
- 결과: Host의 `session:create:arbitrary` 정책을 agent principal 범위로 여는 방식은 Phase 2 보안
  검토에서 확정한다.

## AP-D007. 검증 기간의 사용량과 운영 한도

- 상태: accepted (2026-10-15)
- 결정: 검증과 개발 기간에는 Codex, Claude, OmO를 실제 모델로 넉넉히 사용한다. 운영 한도(예산, 동시
  실행, heartbeat, hold 유예와 idle 시간)는 개발과 사람 테스트를 마친 뒤 마지막에 정한다.

## AP-D008. Phase 1 검증 방식과 위임

- 상태: accepted (2026-10-15)
- 결정:
  - 런타임별 검증은 별도 spike branch와 worktree에서 수행한다. Codex 계열은 사용자가 Sol 또는
    Astra로 실행하고, Claude와 OpenCode 계열은 integration이 위임한다.
  - 운영 Host, Naru, Gateway와 전역 daemon은 건드리지 않는다. Host 검증은 격리 Host에서 한다.
  - 원문 로그는 저장소 밖 owner-only 디렉터리에 두고, 저장소에는 redacted 보고서와 재현 스크립트만
    둔다.
  - 판정은 설치 버전에서 재현한 동작만으로 한다.

## AP-D009. Native subagent는 L1·L2 관찰용으로 유지하고 강제 억제를 주장하지 않는다

- 상태: accepted (2026-10-15, Gate 1 근거: V04, V05, V12)
- 근거:
  - Claude는 L1·L2가 PASS이고 L3·L4는 FAIL이다. `--disallowedTools Task Agent`로 subagent tool을 제거할
    수 있다.
  - Codex는 L1·L2가 PASS이고, 실행 중인 child에 직접 입력하거나 steer하는 것은 거부된다. 기능
    플래그를 꺼도 실제 spawn이 성공했다.
  - OmO child는 L1~L3가 PASS이고 독립 PTY가 없다.
- 결정:
  - 일반 작업에는 native subagent를 쓰고 관찰 수준은 `transcript`로 기록한다.
  - 실행 중 사람이 직접 개입해야 하거나(L3) 독립 터미널이 필요한(L4) 작업은 Skill 지침에 따라 Naru
    managed agent로 보낸다.
  - Codex에서는 native 억제를 보안 강제 수단으로 주장하지 않는다. 지침은 강제 수단이 아니라고 명시한다.
    Claude의 tool 제거는 managed 세션 설정에서 선택적으로 쓴다.
  - Agent Teams(Claude)는 interactive 전용이고 실험적이므로 오케스트레이터 기반에 쓰지 않는다.

## AP-D010. 관리형 세션 간 통신은 Naru MCP 경로를 기본으로 한다

- 상태: accepted (2026-10-15, 근거: V06, V08). 일반 Pane 적용 범위는 사용자 확인 대기다.
- 결정:
  - managed 세션 사이의 메시지는 `delegate` 같은 Naru MCP 도구로 보낸다. Naru가 발신자 신원
    (capability), 원문, 원본 지시 ID를 기록한다.
  - managed Claude 세션에서는 native cross-session을 다음과 같이 차단하고 subagent 메시징은 유지한다.
    - inbound는 `crossSessionInbound: "refuse"`로 막는다.
    - 발신은 PreToolUse hook으로 막되, SubagentStart로 수집한 agent ID만 허용한다.
  - 사용자가 만든 일반 Claude Pane은 바꾸지 않는다(권고, 사용자 확인 대기).
- 이유: native 메시징은 발신자가 스스로 정한 이름이고 원본 지시를 담을 필드가 없으며, 기본 설정에서는
  Naru를 거치지 않고 작업을 만들 수 있다.

## AP-D011. 관리형 런타임과 대화 writer

- 상태: accepted (2026-10-15, Gate 1 근거: V01~V03, V11, V12). Claude runner를 DurableSession에서
  실행하는 방식은 V11(Codex)과 같은 구조다. 동작 여부는 AP-T14 구현 테스트에서 확인한다.
- 공통:
  - 런타임의 동시 입력 중재는 믿지 않는다. Claude, OpenCode, Codex 모두 동시 입력이 진행 중인 turn에
    합쳐지거나 유실됐다.
  - 그래서 Naru가 agent 대화마다 single writer를 강제한다.
  - 사람 개입 hold(AP-D005)도 같은 writer gate에서 처리한다.
- Claude:
  - 관리형 세션은 Claude Agent SDK runner로 실행한다. runner는 DurableSession PTY에서 관찰용
    console을 소유한다.
  - protocol은 PTY를 거치지 않고 pipe와 owner-only socket으로 주고받는다.
  - TUI 전환은 stop 후 resume(B안)이다. turn을 끝내거나 interrupt한 뒤 runner를 종료하고, 기존 Claude
    Pane resume(D023)으로 연다. `SessionStart` resume이 같은 ID로 확인된 뒤에만 입력을 연다. 실패하면
    rollback한다.
  - `--bg`와 `claude attach`는 쓰지 않는다.
  - Chat 이력은 SDK의 공식 history API로 다시 읽는다.
- OpenCode:
  - Naru가 별도 `opencode serve`를 띄우고, 같은 세션에 `opencode attach` TUI를 DurableSession PTY로
    붙인다. 이렇게 하면 GUI와 TUI가 live로 공존한다.
  - 쓰기는 Naru proxy의 gate만 통과시킨다. 신원과 이벤트는 Naru plugin(`OPENCODE_CONFIG_CONTENT`)으로
    받는다. 운영 `/omo/` adapter는 바꾸지 않는다.
- Codex:
  - 공유 app-server와 relay의 single-writer proxy(A안)를 기본으로 한다. 기존 Codex Pane의 relay에 GUI
    channel을 추가하면 실제 TUI와 Chat이 같은 thread를 live로 공유한다.
  - proxy의 기본값은 deny다. 분류된 read와 ID만 지정한 resume만 허용한다.
  - 승인 응답은 writer에게만 허용한다. writer 이전은 turn 경계나 명시적 interrupt 뒤에만 한다.
  - B안(app-server 종료 → resume)은 crash와 이전 실패 때의 복구 경로로 둔다.
  - headless 관리형 agent는 Host가 소유한 app-server와 redacted lifecycle console 구조(V11)로 실행한다.
    console은 TUI가 아니라 관찰용 console로 표시한다.
- 역할별 model은 항상 명시한다. Claude는 사용자 settings 없이 실행하면 기본값이 haiku가 된다.

## AP-D012. Claude Agent SDK 공급 방식

- 상태: accepted (2026-10-15, 사용자 결정 B)
- 결정:
  - Claude Agent SDK는 사용자가 Claude CLI처럼 따로 설치하는 runtime 구성요소로 둔다.
  - Naru는 설정된 경로에서 SDK를 동적으로 불러오고, `ClaudeSdkPort` 뒤에서만 쓴다.
  - 저장소, lockfile, 배포물에는 포함하지 않는다. optional platform binary는 설치하지 않고 기존 CLI를
    `pathToClaudeCodeExecutable`로 쓴다.
  - 업데이트는 `update-agent-clis` 흐름에 추가한다.
- 배경: SDK는 독점 라이선스이고 약 230MB 바이너리가 딸려 있다. Chat 이력을 공식 경로로 다시 읽는 기능은
  SDK에만 있다. A(CLI만)와 C(포함)는 채택하지 않았다.

## AP-D013. Gate 1에서 사용자 확인이 필요한 항목

- 상태: accepted (2026-10-16, 사용자 확인). 1~3은 기본값대로 두고, 4는 AP-D020으로 바꿨다.
- 1. OmO child 이력(V12): OmO가 끝난 subagent 세션을 10분 뒤 삭제한다.
  - 기본값: Naru는 저장하지 않는다. 실시간 관찰만 하고, 나중에 검토가 필요한 작업은 Naru managed agent로
    보낸다.
  - 대안: 완료 시 이력을 export한다. 이 경우 AP-D002의 예외가 된다.
- 2. 관리형 OpenCode 세션이 운영 `/omo/` 목록에도 보이는 문제.
  - 기본값: 허용하고 "Naru 관리" 표시를 붙인다.
  - 대안: data dir을 분리한다. 이 경우 provider에 다시 로그인해야 한다.
- 3. native cross-session 차단 범위(V06).
  - 기본값: managed 세션에만 적용한다. 일반 Claude Pane은 그대로 둔다.
- 4. 관리형 Claude 세션이 사용자 global settings와 hook을 불러올지(V03).
  - 기본값: 불러오지 않는다. `--setting-sources project,local`과 Naru 설정만 주입한다.
- 공지: agent 신원은 같은 OS 사용자 권한 아래의 책임 추적 수단이며 격리 장치가 아니다(V13).

## AP-D014. 보조 에이전트는 관찰만 하고, 통제가 필요한 일은 새 관리형 세션으로 보낸다

- 상태: accepted (2026-10-15, 사용자 승인). 재검증 V04b·V05b를 근거로 AP-D009의 L3·L4 판단을 대체한다.
- 근거:
  - Claude는 TUI 안에서 실행 중인 보조 에이전트에 입력할 수 있다(V05b). API 경로로는 할 수 없다(V05).
  - Codex는 TUI에서 보기만 되고, 직접 입력은 Codex가 막아 두었다(V04b).
  - OmO는 API로 직접 입력이 되지만, 끝난 child를 10분 뒤 삭제한다(V12).
- 결정안:
  - Naru는 보조 에이전트를 부모 에이전트 아래에 **관찰 전용**으로 표시한다(L1 lifecycle, L2 transcript).
    Naru Chat에서 보조 에이전트에게 입력하는 기능은 만들지 않는다. 사람의 개입이 꼭 필요하면 각
    런타임의 TUI를 그대로 쓴다(Claude만 가능). 그래서 Claude 관리형 세션을 TUI 모드로 강제하지 않는다.
  - 보조 에이전트가 한 일은 부모 에이전트의 책임으로 기록한다. Naru provenance의 단위는 관리형 세션이다.
  - Skill 지침:
    - 보조 에이전트는 한 Task 안의 짧고 읽기 위주인 하위 작업에 쓴다. 예: 조사, 분석, 초안, 테스트 실행.
    - 다음 경우에는 Naru `delegate`로 새 관리형 세션을 띄운다:
      - 자기 완료 조건이나 review가 필요한 별도 작업
      - 오래 걸리는 작업
      - 공유 코드, branch, worktree를 바꾸는 작업
      - 사람의 결정, 터미널 입력, 수동 테스트가 필요한 작업
      - 다른 런타임이나 model이 필요한 작업
      - 재시작이나 인계를 견뎌야 하는 작업
  - 지침은 강제 수단이 아니다. native 억제를 보안 통제로 주장하지 않는다(AP-D009 유지).
- 남은 일: `skills/naru-orchestration`(AP-T16)에 반영한다.

## AP-D015. Claude끼리의 메시지는 Naru bridge 아래에서 native로 보낸다

- 상태: accepted (2026-10-15, 사용자 방향 승인과 V06b PASS). AP-D010의 "managed 세션에서는 native
  cross-session 차단"을 대체한다. Codex↔Claude 같은 런타임 간 통신은 계속 Naru MCP로 한다.
- 결정: Naru가 띄우는 관리형 Claude 세션에는 세션별 capability를 가진 bridge hook을 넣는다.
  - 보내는 쪽 `PreToolUse(SendMessage)`: 받는 쪽이 관리형 세션인지, hold 중이 아닌지 Naru가 확인한다.
    허가하면 원문, 보낸 쪽, 받는 쪽, 원본 지시를 위임 기록으로 남긴다. 원본 지시는 보낸 쪽이 맡은 Task에서
    정한다.
  - 받는 쪽 `UserPromptSubmit`: 허가 기록과 보낸 쪽 PID(`uds` 소켓, `verifiedPeerPid`)가 맞을 때만
    통과시키고, 전달을 기록한다.
  - Naru에 닿지 못하면 보내기와 받기 모두 거부한다(fail-closed).
  - 관리형 세션의 inbound는 `accept`로 둔다. 쉬고 있는 TUI와 runner 세션을 native 메시지가 바로 깨운다.
  - 보조 에이전트 메시징(`recipient_kind: agent`)은 bridge를 거치지 않는다.
- 구현(2026-10-15):
  - Core의 `authorizeNativeMessage`와 `deliverNativeMessage`
  - hook-only socket tool, `agent-hook-cli` bin, `naruClaudeHookSettings`
  - v20 `agent_native_messages`와 channel `native-message`
  - 관리형 세션의 native 이름은 `naru-<agent session ID 앞 12자>`다.
  - 원본 지시는 보낸 쪽의 진행 중 Task가 있으면 그 Task의 것을, 없으면 그 에이전트에게 적용되는 최신 사용자
    지시를 쓴다. 둘 다 없으면 거부한다.
  - 실제 Claude 세션 3개로 V06c 5단계가 모두 통과했다.

## AP-D016. Naru MCP L2~L6의 세부 범위: worktree, fast-forward merge, 사람 채널

- 상태: accepted (2026-10-16, 사용자 확인). L6 merge 방식은 AP-D019로 바꿨다.
- 배경: AP-D004가 L1~L6을 정했고, 사용자는 L5·L6을 포함하라고 했다(K2). merge 방식과 main 보호는
  아직 정하지 않았다.
- 결정(기본값):
  - L5 worktree(`create_worktree`, project orchestrator):
    - 위치와 이름
      - 위치: project 옆 `<project>-<slug>-<task 앞 8자>`
      - branch: `naru/<slug>-<task 앞 8자>`, project의 현재 HEAD에서 만든다.
    - 경로는 realpath 기준으로 승인된 project root 안이어야 한다.
    - 만든 worktree는 Naru project로 연결한다. 같은 저장소 묶음에 보인다. branch는 Task의 artifact로
      남는다.
    - 그 worktree는 부모 project에 묶인다. 부모 project의 에이전트는 그 안에서 공유 프로세스 등을 쓸 수
      있다. 다른 project의 에이전트는 쓸 수 없다.
  - L5 Pane(`open_pane`, orchestrator·worker·specialist):
    - Files·Docs Pane만 연다. 접힌 채 들어가고 제목에 `· agent`를 붙인다.
    - Docs는 `docs/` 아래 문서만 연다. 경로는 기존 문서·파일 reader로 project 안인지 확인한다.
    - terminal은 기존 `start_process`를 쓴다.
  - L6 merge(`merge_task`, project orchestrator):
    - 조건: merge gate가 열려 있어야 한다(정확성·의도 리뷰 통과, 막는 Handoff 없음). 대상은 Task의
      최신 branch artifact다.
    - 대상 branch는 project 경로에 checkout된 branch다. 그 checkout에 추적 파일 변경이 있으면 거부한다.
    - `git merge --ff-only`만 쓴다.
      - merge commit을 만들지 않고, 사람의 checkout에 충돌을 남기지 않는다.
      - 갈라진 branch는 worktree에서 rebase하고 다시 리뷰받은 뒤 merge한다(A15).
    - push는 하지 않는다. 원격 저장소 변경은 사용자 승인 경계다.
    - 결과 commit을 Task의 artifact로 남긴다.
    - 한계: 에이전트는 native git으로 이 규칙을 우회할 수 있다(AP-D004). Naru는 project에 hook을
      설치하지 않는다. 설치하려면 project별 사용자 승인이 필요하다.
    - git 명령 하나는 8초 안에 끝나야 한다(agent socket idle 시간보다 짧게). 큰 저장소의 worktree 생성은
      이 시간을 넘을 수 있다.
  - L3 agent(project orchestrator):
    - `list_agents`, `get_task_detail`로 상태를 본다.
    - `interrupt_agent`는 작업자·리뷰어·전문가의 turn만 멈춘다. 사람이 hold했거나 대화 writer가 사람이면
      거부한다.
  - L4 사람 채널:
    - Handoff가 요청되면 Naru가 Web Push를 보낸다. 내용은 ID와 종류만 담는다. 사람이 최근 활동 중이면
      보내지 않는다.
    - 알림을 열면 그 project의 Inbox 항목이 열린다. project 없는 전역 Handoff는 아직 push하지 않는다.
  - L2 범위:
    - 에이전트는 자기 project와 묶인 worktree의 공유 프로세스만 목록으로 보고, 관찰하고, 입력하고,
      정지한다.
    - 사람이 직접 연 terminal Pane은 에이전트에게 보이지 않는다. 화면 내용이 민감할 수 있기 때문이다
      (AP-D003).
    - 제어권은 사람이 hold하고 반환한다. 에이전트는 Handoff로 요청한다.
- 대안:
  - Naru 신원으로 `--no-ff` merge commit을 만든다.
  - worktree 위치를 설정으로 지정한다.
  - merge 뒤 push한다. 사용자 승인 없이는 하지 않는다.

## AP-D017. orchestrator가 대화를 쓰는 동안의 도구 승인

- 상태: accepted (2026-10-16, 사용자 확인). 승인 대기 알림은 AP-D021로 더했다.
- 배경:
  - 관리형 에이전트의 도구 승인 요청은 대화 writer만 답할 수 있었다.
  - orchestrator는 승인에 답하는 도구가 없다. 그래서 orchestrator가 writer일 때(자율 진행)는 첫 명령이나
    편집 요청에서 에이전트가 멈췄다. AP-T18 실제 모델 인수를 준비하다가 확인했다.
- 결정(기본값):
  - Naru MCP 도구는 사람의 승인을 묻지 않는다. Core가 역할, scope, hold를 이미 판단한다.
    - Claude: 주입 settings의 `permissions.allow`에 `mcp__naru`를 넣는다.
    - Codex: relay가 `naru` 서버의 MCP 사용 확인에 직접 답한다.
  - 작업자와 전문가는 작업 디렉터리 안의 파일 편집을 묻지 않는다(Claude `acceptEdits`).
    - orchestrator와 리뷰어는 기본 모드다.
    - 범위는 Claude가 정한 작업 디렉터리다. main 반영은 리뷰와 merge gate가 지킨다(AP-D016).
  - 그 밖의 요청(명령 실행, 권한 확대 등)은 사람이 정한다.
    - 요청에는 무엇을 하려는지(도구와 명령 또는 경로, 300자)가 붙는다. 화면에만 보이고 저장하지 않는다.
    - 사람은 대화를 넘겨받지 않아도 Agent Panel과 Inbox에서 답한다(기기 lease 필요). TUI에서 먼저 답하면
      두 번째 답은 무시된다.
    - project의 `.claude/settings*.json` 권한 규칙(사용자가 관리)은 그대로 적용된다. 자주 쓰는 명령은
      거기서 미리 허용할 수 있다.
- 하지 않은 것:
  - 승인 대기 Web Push(Handoff push와 같은 방식으로 추가할 수 있다)
  - Codex의 sandbox·approval policy 변경. Codex는 profile의 기존 설정을 따른다.
- 대안:
  - 명령도 project 단위로 자동 허용한다(사용자가 project별로 켬).
  - 모든 편집을 묻는다(자율성은 낮아진다).

## AP-D018. OpenCode 관리형 어댑터는 v0에서 미룬다

- 상태: accepted (2026-10-16, 사용자 확인). AP-T15("구현 여부와 범위는 V12 결과로 정한다")의 결정이다.
- 근거(V12):
  - OpenCode는 공식 `serve` API와 `attach`로 진짜 live 공유가 되는 유일한 런타임이다.
  - 관리형으로 만들려면 다음이 필요하다.
    - Naru가 띄우는 별도 `opencode serve`
    - 세션별 신원을 위한 plugin(`OPENCODE_CONFIG_CONTENT`)
    - 동시 write를 막을 Naru proxy. TUI(`attach`)도 이 proxy를 거쳐야 하므로 새 local HTTP listener가
      생긴다.
  - 사용자 결정이 남아 있다(AP-D013 1·2): OmO가 10분 뒤 지우는 child 이력, 운영 `/omo/` 목록에 관리형
    세션이 보이는 문제.
  - A01~A16 인수 시나리오는 OpenCode를 요구하지 않는다. Claude와 Codex 관리형 경로로 모두 다룬다.
- 결정안:
  - v0에서는 OpenCode 관리형 어댑터를 만들지 않는다.
  - 운영 `/omo/`는 지금처럼 그대로 쓴다.
  - Naru Agent Platform의 런타임은 Claude와 Codex다. `AgentRuntimeSchema`의 `opencode` 값은 계약에
    남긴다. 이 값으로 등록할 수 있지만 Naru가 실행하지는 않는다.
- 다시 열 조건:
  - 사용자가 AP-D013 1·2를 정한다.
  - OmO 관리형 세션이 필요한 실제 작업이 생긴다.
  - proxy listener의 보안 검토를 마친다.

## AP-D019. merge_task는 merge commit으로 통합한다

- 상태: accepted (2026-10-16, 사용자 결정). AP-D016의 L6 merge 방식(`--ff-only`)을 대체한다. 다른 L6
  조건(merge gate, 깨끗한 checkout, push 없음, 결과 commit artifact)은 그대로다.
- 배경: 사용자는 merge도 에이전트에게 맡기는 것이 보통이라며 merge commit을 자동으로 만들어도 된다고
  했다. fast-forward만 하면 먼저 통합된 작업이 있을 때마다 rebase와 재리뷰가 필요했다.
- 결정:
  - `git merge --no-ff`로 작업마다 merge commit을 하나 만든다. 메시지는 `Merge <branch>: <작업 제목>`과
    `Naru-Task: <task ID>` trailer다.
  - 갈라진 branch도 충돌이 없으면 바로 통합한다. 재리뷰를 요구하지 않는다.
  - 충돌하면 `git merge --abort`로 사람의 checkout을 merge 전 상태로 되돌리고 거부한다. 거부 메시지에
    충돌 파일(최대 20개)을 담는다. 작업자는 task worktree에서 대상 branch를 merge해 충돌을 풀고, 다시
    리뷰받은 뒤 통합한다. 되돌리기가 실패하면 사람에게 확인하라고 거부한다.
  - commit 신원: Naru의 git은 사용자 global·system config 없이 실행한다(기존 경계). 그래서 신원은 project
    local config, 사용자 `~/.gitconfig`, XDG git config 순서로 `user.name`·`user.email`만 읽는다. 셋 다
    없으면 `Naru <naru@localhost>`다.
  - Naru의 merge는 저장소 hook을 실행하지 않는다(`core.hooksPath=/dev/null`). hook은 서버의 최소 환경에서
    실행돼 실패하거나 의도하지 않은 코드를 돌릴 수 있다.
- 검증: workspace 테스트(merge commit, 신원, hook 미실행, 충돌 abort 뒤 깨끗한 checkout), fake 인수
  A15(충돌 거부 → worktree에서 해결 → 재리뷰 → 통합).

## AP-D020. 관리형 Claude 세션은 사용자 설정을 함께 불러온다

- 상태: accepted (2026-10-16, 사용자 결정). AP-D013 4를 대체한다.
- 배경: 사용자는 개인 설정이 에이전트에도 적용돼야 한다고 했다. AP-D013 4의 기본값은 검증 격리를 위한
  보수적 선택이었고(V03), 운영상 이유는 없었다. 확인 결과 사용자 global hook은 다른 도구의 hook이고 그
  도구의 환경 변수가 없으면 아무것도 하지 않는다.
- 결정:
  - runner와 TUI 모두 `user,project,local` 설정을 불러온다. 개인 skill, plugin, 권한 허용 규칙, hook이
    에이전트에도 적용된다.
  - Naru가 주입하는 flag 설정이 더 높은 우선순위다. 역할별 model, 권한 모드(runner), `mcp__naru` 허용,
    messaging bridge hook은 그대로다. `disableAllHooks: false`를 함께 넣어 개인 설정이 bridge hook을 끄지
    못하게 한다.
  - MCP 서버는 지금처럼 Naru 서버만 쓴다(`strictMcpConfig`). capability가 묶인 `naru` 서버와 이름이
    겹치지 않게 하기 위해서다.
- 영향: 개인 권한 허용 규칙이 있으면 Inbox 승인 요청이 그만큼 줄어든다. 개인 hook이 무거우면 에이전트
  turn도 느려진다.

## AP-D021. 승인 대기는 기존 "입력 필요" 상태와 알림으로 알린다

- 상태: accepted (2026-10-16, 사용자 결정). AP-D017에서 하지 않았던 승인 대기 알림이다.
- 결정:
  - 관리형 에이전트가 사람의 승인을 기다리기 시작하면 그 에이전트 Pane의 활동 상태를
    `interaction-required`로 바꾼다. 승인이 모두 답해지거나 runtime이 끝나면 `idle`로 돌린다.
  - 기존 경로를 그대로 탄다: Pane과 project의 "입력 필요" 표시, Web Push "입력 필요" 알림(사람이 활동
    중이면 생략), 답한 뒤 기기에서 알림 지우기.
  - 알림을 누르면 workspace 대신 에이전트 화면에서 그 에이전트를 연다. Pane의 launch profile이 관리형
    에이전트일 때만 그렇다.
  - 되돌릴 때는 상태가 아직 `interaction-required`일 때만 바꾼다. runtime의 자체 hook이 보고한 다른
    상태는 덮어쓰지 않는다.
- 하지 않은 것: 알림 문구는 기존 일반 문구("N개의 작업에 입력 또는 승인이 필요합니다")다. 무엇을
  승인하는지는 알림에 넣지 않는다(AP-D003, 기존 push 원칙).

## AP-D022. 에이전트 화면을 관제실, 대화, 흐름으로 다시 만든다

- 상태: accepted (2026-10-16, 사용자 결정). AP-T17 화면을 바꾼다.
- 배경: 사용자가 테스트 앱에서 AP-T17 화면을 써 보고 거부했다.
  - 채팅이 카드 목록이라 실제 에이전트와 대화하는 느낌이 없었다.
  - 오케스트레이션을 어디서 시작하는지 보이지 않았다.
  - 전체 작업 상황을 한눈에 보는 시각화가 부족했다.
- 결정: 사용자가 승인한 Figma 시안 v1("Naru 에이전트 UX 재설계 v1")대로 만든다.
  - 관제실: 맡기기 입력창 하나가 시작점이다. 지표, project별 작업 흐름 그래프, 나를 기다리는 것, 에이전트,
    타임라인을 둔다.
  - 대화: 사람과 오케스트레이터의 요청은 말풍선, 에이전트의 답은 글이다. 도구 호출과 생각은 회색 한 줄로
    접는다. 승인은 대화 안에서 답하고, 이어받으면 구분선 한 줄로 보인다. 화면에 writer, hold 같은 설계
    용어를 쓰지 않는다.
  - 흐름: 한 project의 단계별 작업 그래프와 선택한 작업의 기록, 산출물, 병합 조건.
- 계약: 읽기 API 두 개를 더한다(추가형, ARCHITECTURE §6.6.1).
  - `GET /api/agent/board`: 모든 project를 한 번에 읽는다. 지시 원문은 넣지 않는다.
  - `GET /api/agent/agents/:id/instructions`: 대화의 요청에 누가 했는지 붙이는 데 쓴다. 원문은 이미
    저장된 지시다(AP-D002). 새로 저장하는 것은 없다.
- 하지 않은 것: 화면에 없는 기능은 만들지 않았다.
  - 승인의 "이 세션에서는 항상 허용", 첨부, `@` 멘션, 토큰·비용 지표는 런타임이나 Naru에 그 기능이 없다.
  - hold 자동 반환 시간은 설정값이라 화면에는 "한동안"으로 쓴다.

## AP-D023. 관리형 에이전트는 사용자 자신의 권한 모드로 시작한다

- 상태: accepted (2026-10-16, 사용자 결정). AP-D017을 구현하면서 정했던 역할별 권한 모드를 바꾼다.
- 배경: 테스트 앱에서 오케스트레이터가 셸 명령마다 승인을 물었다. Naru가 관리형 Claude를 사용자의 auto
  모드보다 엄격한 모드(작업자 `acceptEdits`, 그 밖 `default`)로 띄웠기 때문이다. 사용자는 이를 예상하지
  않았다. [HUMAN_IN_THE_LOOP.md](HUMAN_IN_THE_LOOP.md) 사례 1.
- 결정:
  - Naru는 Claude의 권한 모드를 정하지 않는다. 사용자 settings의 `defaultMode`, 없으면 auto(쓸 수 있을
    때)로 시작한다. 사용자의 Claude, Naru의 TUI 실행과 같다. Codex는 원래 사용자 config의 승인 정책을
    그대로 쓴다.
  - Naru의 승인 요청은 그 모드가 묻는 것만 받는다. 런타임이 제안하면 "이 세션에서는 항상 허용"을 고를 수
    있다. Claude는 SDK가 제안한 규칙을 session 범위로만 적용하고, Codex는 `acceptForSession`이다. 사용자
    설정 파일은 바꾸지 않는다.
  - 오케스트레이터의 파일 편집을 막지 않는다. 오케스트레이터의 핵심은 다른 에이전트에게 맡기는 것이라고
    역할 지침에 쓴다. 지시 파일, 계획, 결정 근거 문서는 직접 써도 된다.
  - 이 사례를 사람의 개입 원칙에 넣고, 같은 실수를 하지 않도록 에이전트 공통 지침에도 넣는다.
- 계약: `AgentApprovalDecision`에 `approve-session`, 승인 대기 항목에 `sessionAllow`를 더한다(추가형).
- 영향: 승인 요청이 크게 줄어든다. auto 모드의 판단 모델이 위험하다고 본 동작은 에이전트에게 거부로
  돌아가고, 에이전트가 사람에게 넘길지 판단한다.

## AP-D024. 사용자 권한 모드를 Naru가 읽어 명시적으로 넘긴다

- 상태: accepted (2026-10-16). AP-D023의 구현 방법을 바로잡는다. 결정의 내용(사용자 자신의 모드)은 같다.
- 배경: AP-D023은 권한 모드를 넘기지 않으면 Claude가 사용자 설정이나 auto로 시작한다고 보았다. 실제
  SDK로 확인하니 아니었다(`experiments/naru-agent-spikes/auto-mode-probe`, 저장소 밖).
  - 새 세션에 auto를 넘기면 auto로 시작한다. 명령 3개를 묻지 않았다.
  - 이어 가는(resume) 세션에 모드를 넘기지 않으면 그 대화의 이전 모드(default)를 그대로 쓴다.
  - 이어 가는 세션에 auto를 넘기면 auto가 된다.
  - 테스트 앱의 에이전트는 모두 이어 가는 세션이라 계속 default였고, 승인을 계속 물었다.
- 결정:
  - Naru가 사용자 모드를 읽어 runner와 TUI 양쪽에 명시적으로 넘긴다. 읽는 순서는 project의
    `.claude/settings.local.json`, `.claude/settings.json`, 사용자 `~/.claude/settings.json`의
    `permissions.defaultMode`이고, 없으면 auto다. CLI의 `manual`은 SDK의 `default`와 같다.
  - `bypassPermissions`는 Naru가 적용하지 않는다. `dontAsk`는 Host가 실행하는 runner의 plan이 아직
    받지 않는다. 둘 다 알 수 없는 값과 같이 auto로 둔다.
  - 이미 떠 있는 에이전트는 다시 시작할 때 새 모드를 받는다.

## AP-D025. 에이전트의 질문은 대화에 그대로 보이고, 대화로 답하면 에이전트가 스스로 거둔다

- 상태: accepted (2026-10-16, 사용자 결정). 테스트 앱 피드백이다.
- 배경:
  - 대화 화면이 에이전트의 질문(`request_human_handoff`, `propose_design_change`)을 회색 도구 줄
    "사람에게 물음"으로 접어서, 무엇을 묻는지 보이지 않았다.
  - 사용자가 대시보드 대신 대화에서 답하면 질문은 대시보드에 계속 열려 있었다. 사람이 따로 닫는 버튼
    대신, 에이전트가 스스로 거둬야 한다는 것이 사용자 결정이다.
- 결정:
  - 대화에서 질문은 접지 않는 카드다: 종류, 질문, 선택지, 추천. 열려 있으면 "답하기"로 바로 답한다.
  - 사람이 대화에 쓴 turn에, 그 에이전트가 물은 질문이 아직 열려 있으면 Naru가 표시된 메모
    (`[Naru] Your question to the person is still open …`)를 붙여 보낸다. 그 메시지가 답이면 에이전트가 그
    답대로 하고 `cancel_handoff`로 거둔다. 공통 지침에도 같은 규칙을 넣었다.
  - 사람의 말은 그대로 기록한다(AP-D002). 메모는 에이전트에게만 가고 대화 화면에서는 숨긴다.

## AP-D026. 맡긴 일 중심 화면과 기본 개입 지점

- 상태: accepted (2026-10-16, 사용자 결정). 구현 전이다. 화면은 Figma 시안 v2("시안 v2" 페이지)다.
- 배경: 테스트 앱에서 맡긴 일이 끝까지 진행됐지만, 대시보드에는 작업 1개의 진행과 완료만 보였다. 에이전트의
  진행 보고는 한 번뿐이었고, 사람이 개입할 지점이 여러 화면에 흩어져 있었다.
- 결정:
  - 대시보드의 단위는 사람이 맡긴 일(원래 사용자 지시) 하나다. 모든 일은 맡김, 계획, 작업, 검증, 내 확인,
    병합, 완료 단계를 지난다. 사람이 할 일은 그 단계 안에 버튼으로 둔다.
  - 기본으로 멈춰서 기다리는 단계는 병합 전 확인이다. 계획은 바로 시작한다. 의도 계약 승인은 그대로다.
  - 개발 서버 미리보기는 내부망에 여는 것을 기본으로 한다. 공개 인터넷에는 열지 않는다. 어떤 주소와 경로로
    여는지는 구현 때 구체 계획을 만들어 따로 승인받는다(네트워크 노출 경계).
  - "지금 하는 일" 줄은 런타임의 실시간 도구 사용을 받아 도구 이름과 짧은 대상까지 보여 주고, 저장하지
    않는다.

## AP-D027. 계획 먼저, 완료하면 정리, 작업공간 세로 목록

- 상태: accepted (2026-10-16, 사용자 결정). 구현 전이다. 화면은 Figma 시안 v3("시안 v3" 페이지)다.
- 배경: 사용자는 일을 맡길 때 먼저 계획을 받아 여러 번 주고받으며 고친 뒤 시작하고, 써 본 뒤에도 피드백을
  여러 번 주고받는다. 시안 v2에는 이 주고받기가 빠져 있었다. 또 에이전트가 늘면서 사람은 Pane 하나씩만
  조작하게 됐고, 가로 탭으로는 프로젝트에 떠 있는 프로세스를 한눈에 볼 수 없었다.
- 결정:
  - 일을 맡기는 기본 방식은 "계획 먼저"다. AP-D026의 "계획은 바로 시작한다"를 바꾼다. 오케스트레이터가
    계획서를 올리고, 사람이 부분마다 의견을 달거나 대화로 고치면 버전이 쌓인다. 사람이 "이 계획으로 시작"을
    눌러야 작업자가 붙는다. 맡기는 입력창에서 그 일만 "바로 진행"으로 바꿀 수 있다.
  - 써 본 뒤 주는 피드백은 항목으로 나눠 항목마다 확인한다. 끝난 일도 다시 열어 다음 라운드로 이어 간다.
  - 사람이 일을 완료하면(병합 전 확인 뒤 병합, 또는 병합할 것이 없는 일의 완료) Naru가 그 일의 작업자와
    리뷰어 세션을 정리한다. 대화 기록은 남고 나중에 이어 갈 수 있다. 오케스트레이터는 여러 일을 동시에
    맡으므로 세션을 이어 간다.
  - 작업공간 화면의 가로 탭을 세로 목록으로 바꾼다. 위에서부터 작업공간들, "작업공간 추가", 구분선, 개별
    Pane 순서로 두고 두 부분을 따로 나누어 보이지 않는다. 작업공간은 사람이 만들고 고치고 지우는 보기이고,
    이미 있는 Pane을 자유롭게 배치한다. 같은 Pane을 여러 작업공간에 둘 수 있고, 작업공간에서 빼도 Pane은
    꺼지지 않는다.
  - 기본 작업공간은 왼쪽 Claude, 오른쪽 메인 Codex, 아래 터미널이다.
- 구현 전에 확인할 것:
  - 이미 쓰는 프로젝트의 지금 배치를 첫 작업공간으로 남길지, 기본 배치로 바꿀지(사람이 정한 배치를 바꾸는
    일이므로 묻는다). 저장된 배치를 옮기는 일은 데이터 마이그레이션 승인 경계다.
  - 완료한 일의 작업 브랜치와 워크트리를 어떻게 할지는 정하지 않았다. 정할 때까지 남겨 둔다.

## AP-D028. 메뉴 하나, 대화는 Pane, 맡긴 일 작업공간

- 상태: accepted (2026-10-16, 사용자 결정). 구현 전이다. 화면은 Figma 시안 v3의 V3-C·D·G·M2·M4다.
- 배경: AP-D027로 에이전트가 작업공간의 개별 Pane이 되면서, "에이전트 › 대화" 화면과 작업공간이 같은
  에이전트를 두 번 보여 주게 됐다.
- 결정:
  - 위쪽 메뉴는 "관제실 | 작업공간 | 흐름" 하나다. "작업공간 | 에이전트" 전환과 에이전트 화면의 왼쪽
    레일을 없앤다. 처음 여는 화면은 관제실이다.
  - "대화" 화면을 따로 두지 않는다. 에이전트는 작업공간의 개별 Pane이고, Pane 안에서 대화 화면(사람 말풍선,
    접힌 회색 도구 줄)으로 보인다. 에이전트마다 Pane은 하나다.
  - 일을 시작하면 Naru가 그 일의 에이전트를 모은 작업공간을 자동으로 만든다. 일이 완료되면 함께 정리되고,
    다시 열면 다시 생긴다.
  - 세로 목록 순서는 사람이 만든 작업공간, "작업공간 추가", 맡긴 일 작업공간, 구분선, 개별 Pane이다.
    AP-D027의 순서에 맡긴 일 작업공간을 더한 것이다.
  - 휴대폰에서도 세 메뉴를 쓸 수 있어야 한다.
- 시안에서 제안한 것(사용자 확인 전):
  - 휴대폰에서 세 메뉴를 햄버거에 넣지 않고 위쪽에 늘 보이게 둔다. 360px에도 들어가고, 주 메뉴가 한 번에
    보인다. 햄버거에는 프로젝트 전환과 설정을 둔다. 기다리는 일 수는 관제실 메뉴의 숫자로 보인다.
  - 맡긴 일 작업공간에 "내 작업공간으로 저장"을 두어, 일이 끝난 뒤에도 남기고 싶은 배치를 사람이 만든
    작업공간으로 옮긴다.
  - 작업자 Pane의 입력창에 쓰는 것은 사람의 개입이다(AP-D005 사람 개입 hold, AP-D011 대화 writer).

## AP-D029. 기존 배치 보존, Pane 소유 표시와 놓기, Pane 이름 바꾸기

- 상태: accepted (2026-10-16, 사용자 결정). 구현 전이다. 화면은 Figma 시안 v3의 V3-H다.
- 결정:
  - 이미 쓰던 프로젝트는 지금 배치를 "내 배치" 작업공간으로 그대로 두고, 기본 작업공간(왼쪽 Claude,
    오른쪽 메인 Codex, 아래 터미널)을 하나 더한다. 그 프로젝트에 없는 Pane 자리는 비워 두고 "시작"
    버튼만 보인다. Naru가 프로세스를 스스로 띄우지 않는다. 실제 instance의 배치를 옮기는 일은 배포 때
    데이터 마이그레이션 승인을 따로 받는다.
  - 모든 Pane의 머리줄과 세로 목록에 지금 누가 쓰는지 보인다. AP-D005의 Session holder와 사람 개입 hold를
    그대로 보여 주는 것이고, 새 소유 상태를 만들지 않는다.
    - 내가 만든 Pane: 늘 내 것이다. 에이전트는 쓰기를 요청만 하고 내가 허락한다. 놓기 버튼은 없다.
    - 에이전트가 만든 Pane: 그 에이전트가 쓴다. "끼어들기"로 hold를 건다.
    - 내가 끼어든 에이전트 Pane: "놓기"로 hold를 반납한다. 반납하면 오케스트레이터에게 알린다.
  - Pane 이름은 사람이 자유롭게 바꾼다. 바꾼 이름은 세로 목록, 관제실, 흐름에서도 같이 보인다. 에이전트의
    신원과 기록은 바뀌지 않는다.
- 사용자 확인이 필요한 것: 내가 만든 Pane도 놓아서 에이전트가 허락 없이 쓰게 할지. 그렇게 하려면 AP-D005를
  바꾸는 새 결정이 필요하다. 시안은 AP-D005를 따른다.

## AP-D030. Pane 쓰기 규칙, 병합 뒤 정리, 휴대폰 메뉴

- 상태: accepted (2026-10-16, 사용자 결정). 구현 전이다. AP-D029의 확인 항목에 대한 답과 AP-D027에서 남긴
  브랜치·워크트리 문제의 답이다. 화면은 Figma 시안 v3의 V3-H다.
- 결정:
  - 내가 만든 Pane은 나 전용이다. 내가 손을 떼도 에이전트가 가져가지 못한다. 에이전트는 요청만 하고, 내가
    허락하면 그 차례(turn)가 끝날 때까지만 임시로 쓴다. 끝나면 다시 나 전용이 된다.
  - 에이전트가 만든 Pane은 내가 잡고 있지 않으면 에이전트가 사람에게 묻지 않고 바로 쓴다. 내가 잡고 있으면
    에이전트는 나에게 요청한다. AP-D005의 hold 중 거부(`AGENT_HELD_BY_HUMAN`, queue에 쌓지 않음)는
    그대로이고, 거부한 시도를 사람에게 요청으로 보여 준다. 허락하면 놓은 것과 같다. 자동 반환(명시적 반납,
    연결 끊김 유예, idle 시간)도 그대로다.
  - 병합이 끝나면 그 일을 위해 Naru가 만든 작업 브랜치와 워크트리(AP-D016의 `create_worktree`)를 자동으로
    지운다. 지우기 전에 그 워크트리의 Pane과 프로세스를 정리하고 Naru project 연결을 푼다. Task artifact에는
    브랜치 대신 병합된 커밋이 남는다.
  - 휴대폰에서 세 메뉴는 위쪽에 보인다. 화면이 좁아 넘칠 때만 햄버거로 보낸다.
- 안전 조건(구현 기본값): 병합이 성공한 뒤에만 지운다. Naru가 만든 것이 아닌 브랜치·워크트리와, 커밋하지 않은
  변경이나 추적하지 않는 파일이 남은 워크트리는 지우지 않고 사람에게 묻는다. 원격 저장소는 건드리지 않는다.

## AP-D031. 작업공간 저장 형식

- 상태: accepted (2026-10-16, AP-T22 1단계 구현 기준). AP-D027·D029의 작업공간을 서버에 저장하는 계약이다.
- 배경: 지금은 project마다 `workspaces` 행 하나가 모든 Pane을 정확히 한 번씩 담는 layout(접힘 포함)을 가진다.
  Pane 생성·삭제와 에이전트 Pane 추가가 이 layout을 고치고, 기존 API와 여러 테스트가 이 규칙에 기댄다.
  작업공간은 Pane 일부를 골라 배치하는 보기다. 같은 Pane이 여러 작업공간에 있거나 어느 작업공간에도 없을 수 있다.
- 결정:
  - 기존 `workspaces` 행과 `GET/PUT /api/projects/:id/workspace`, Pane 생성·삭제 요청은 그대로 둔다. 이 행은
    project의 Pane 목록과 legacy layout으로 남는다. 새 화면은 legacy layout을 보여 주지 않는다.
  - 작업공간은 새 table `workspace_views`(DB v21)에 저장한다. 열은 `id`, `project_id`, `kind`, `name`(1~60자),
    `position`, `layout_json`, `active_pane_id`, `version`, 생성·수정 시각이다. `kind`는 지금 `user`뿐이고,
    맡긴 일 작업공간(AP-D028)은 2단계에서 `job`으로 더한다.
  - 작업공간 layout(`WorkspaceViewLayoutNode`)은 세 가지 node로 이뤄진다.
    - `pane`: Pane 하나.
    - `slot`: 아직 없는 Pane의 자리. 만들 Pane의 kind와 launch profile을 담는다.
    - `split`: 방향, 비율, 두 자식.
  - 같은 Pane은 한 작업공간에 한 번만 둔다. 작업공간이 Pane을 모두 담을 필요는 없다. 접힘 상태는 없다.
    작업공간에서 뺀 Pane은 개별 Pane 목록에만 남는다. 깊이는 12, 비율은 0.1~0.9, project당 작업공간은 32개까지다.
  - `Workspace` 응답에 `views`를 더한다(추가형). 작업공간 변경은 작업공간별 `version`으로 낙관적 동시성을
    검사하고, 응답으로 전체 `Workspace`를 돌려준다. 사람 기기 lease가 필요하다.
    - `POST /api/projects/:id/views`: 작업공간을 만든다.
    - `PUT /api/projects/:id/views/:viewId`: 이름, 배치, 활성 Pane을 저장한다.
    - `DELETE /api/projects/:id/views/:viewId`: 작업공간만 지운다. Pane은 끄지 않는다.
    - `POST /api/projects/:id/views/:viewId/panes`: 작업공간 안에서 새 Pane을 만들어 나누거나 빈 자리를 채운다.
      새 Pane은 에이전트 Pane처럼 legacy layout에 접힌 채 더해진다.
    - Pane 끄기(`DELETE /api/panes/:id`)는 그 Pane을 모든 작업공간에서도 뺀다.
  - Pane 이름은 `panes.custom_title`과 `Pane.customTitle`(추가형, 없으면 null)에 둔다. `PATCH /api/panes/:id`로
    사람이 바꾸거나 지운다. 화면은 `customTitle`, 에이전트 Pane이면 에이전트 이름, 그다음 `title` 순서로
    이름을 고른다. 관제실과 흐름도 같은 이름을 쓰도록 `GET /api/agent/board`에 사람이 바꾼 이름 `paneNames`를
    더한다(추가형). 에이전트의 신원과 기록은 바꾸지 않는다.
  - 어떤 작업공간이나 Pane을 열어 두었는지는 기기별 보기 상태라 브라우저에 저장한다.
- 마이그레이션(v21): 기존 project마다 작업공간 두 개를 만든다.
  - "내 배치": 지금 legacy layout에서 보이는 배치를 그대로 옮긴다. 접어 둔 Pane은 빼서 개별 Pane 목록에
    남기고, 활성 Pane은 유지한다.
  - "기본": 위는 Claude와 메인 Codex, 아래는 터미널이다. 비율은 지금 기본 배치와 같은 0.64와 0.5다.
    - 넣는 Pane: 사람이 만든 첫 Claude Code Pane, 첫 `codex-main` Pane, 에이전트 공유 프로세스가 아닌 첫 shell
      터미널.
    - 없는 자리는 slot으로 둔다. Naru는 Pane을 만들거나 띄우지 않는다.
  - 새 project는 지금처럼 Pane을 만들고(`NARU_DEFAULT_AGENT_PANE_KIND` 그대로) "기본" 작업공간 하나를 같은
    규칙으로 만든다.
  - 되돌리기: v21 DB는 이전 build가 열지 않는다(기존 규칙). 되돌릴 때는 upgrade 전 자동 백업을 쓴다. 실제
    instance 적용은 배포 때 데이터 마이그레이션 승인을 받는다(AP-D029).
- 호환성: 모두 추가형이다. 기존 browser, 테스트와 harness의 `Workspace`, Pane 생성·삭제, legacy 저장은 그대로
  동작한다. 새 client는 `views`와 `customTitle`이 없는 이전 server 응답을 빈 목록과 null로 받는다.
- 화면 범위: 세로 목록과 새 위쪽 메뉴는 agent API를 제공하는 server(`NARU_AGENT_PLATFORM=1`)에서만 켠다.
  AP-T17·T20 화면과 같은 조건이다. 그렇지 않은 server는 지금 가로 탭 화면을 그대로 쓴다. 가로 탭 화면을
  언제 없앨지는 본선 병합 때 정한다.

## AP-D032. 새 프로젝트는 기본 작업공간대로 Pane을 만들어 실행한다

- 상태: accepted (2026-10-16, 사용자 결정). AP-T22 2단계에서 구현한다.
- 배경: AP-T22 1단계는 새 프로젝트의 Pane을 지금처럼 `NARU_DEFAULT_AGENT_PANE_KIND`대로 만든다(Codex instance는
  Main Codex, Quick Codex, Dev Terminal). 그래서 "기본" 작업공간의 Claude 자리는 비고 Quick Codex는 목록에만
  있었다.
- 결정: 새 프로젝트는 기본 작업공간(왼쪽 Claude, 오른쪽 메인 Codex, 아래 터미널)에 맞춰 세 Pane을 만들고
  실행한다.
- 구현 때 정할 것(제안 기본값): 실행 파일이 설정되지 않은 런타임의 자리는 빈 자리로 남기고 실행하지 않는다.
  이미 있는 프로젝트의 Pane은 바꾸지 않는다(AP-D029).

## AP-D033. 꺼진 에이전트 정리

- 상태: accepted (2026-10-16, 사용자 결정). 테스트 앱에 꺼진 에이전트 5개와 끝난 프로세스 5개가 남아 목록과
  관제실을 채웠다. 사용자는 기록을 남기는 정리 기능을 골랐다(DB에서 지우는 방식은 고르지 않았다).
- 결정:
  - 관제실 에이전트 목록에 "꺼진 에이전트 정리 N"을 둔다. 대상은 실행 중이 아니고(`stopped`, `failed`,
    `unknown`) 사람이 잡고 있지 않은 에이전트와, 끝났고(`exited`, `failed`, `stopped`, `unknown`) 사람이 잡고
    있지 않은 공유 프로세스다. 무엇이 정리되는지 보여 주고, 사람이 항목마다 체크를 빼서 남길 수 있다.
    Host 재시작 직후에는 계속 쓸 에이전트도 `unknown`이므로 이렇게 고른다.
  - 정리하면 `retiredAt`을 남긴다(DB v22 `retired_at`, 추가형 필드). 목록, board, MCP 조회에서 빠지고, 다시
    실행·위임·hold를 거부한다(`AGENT_INVALID_STATE`). 남은 Pane은 닫는다.
  - 지시, 이벤트, 작업, Run, 산출물은 그대로 남는다. 지난 기록에서 이름을 보여 주도록 board가
    `retiredAgents`를 함께 준다. 이름 번호는 정리한 에이전트까지 세어, 남은 에이전트의 이름이 바뀌지 않는다.
  - API: `POST /api/agent/cleanup`(사람 기기 lease 필요). 모든 항목을 먼저 확인하고, 하나라도 실행 중이면
    아무것도 바꾸지 않는다.
- 하지 않은 것: 정리한 세션을 다시 이어 가기(시안 V3-C "정리된 세션 · 다시 이어 가기")와 일을 마칠 때 작업자·
  리뷰어를 자동으로 정리하는 것(AP-D027)은 AP-T21에서 이 상태를 써서 만든다. 정리한 에이전트에게 맡겨 둔
  작업은 그대로 남으므로, 오케스트레이터가 다른 에이전트에게 다시 맡긴다.

## AP-D034. 멈춘 일 알아차리기, 맡긴 일 카드, 사람 말 공유

- 상태: accepted (2026-10-16, 사용자 결정). 테스트 앱 진단의 1~5번을 고치고("그것도 포함이고"), 대시보드를
  맡긴 일 단위로 보여 달라는 요청이다.
- 배경(테스트 앱, 2026-10-16):
  - blog T2의 리뷰가 시작되지 않았다. 오케스트레이터가 `delegate(scope_kind: "task", agent_session_id: 리뷰어)`를
    불렀고, 도구가 `agent_session_id`를 말없이 버려 일이 작업자에게 갔다. 리뷰어는 차례를 받지 못했고 일은 40분
    넘게 말없이 멈췄다. 오전에도 89·14·13·15분씩 멈춰 사람이 "계속해"를 입력해야 했다.
  - 화면 어디에도 일이 멈췄다는 표시가 없었다.
  - Host 재시작 뒤 에이전트가 모두 `unknown`이었다. 사람이 "Pane 끄기"로 끈 오케스트레이터는 되살릴 수 없어
    메인 오케스트레이터가 요약을 넘겨 새로 띄웠다. 사람이 그 대화에 직접 쓴 말은 다른 에이전트가 볼 수 없었다.
  - 프로젝트 오케스트레이터가 영어로 답했고, 작은 이벤트마다 차례를 썼다. Naru worktree에서 뜬 메인
    오케스트레이터가 Naru 소스를 뒤지고 사람의 메모리 파일을 고쳤다.
  - 대시보드는 누가 일하는지를 보여 줬다. 사람이 보고 싶은 것은 맡긴 일이 큰 그림에서 어디에 와 있는지, 어떻게
    나뉘었는지, 지금 누가 몇 번 단계의 무엇을 하는지다.
- 결정:
  - 위임: `delegate`는 scope에 맞지 않는 인자를 거부한다(`agent_session_id`는 `scope_kind: "agent"`, `task_id`는
    `task`에만). task scope는 그 작업의 담당자에게만 간다. 받을 에이전트가 모두 사람이 끈 상태면
    `AGENT_INVALID_STATE`로 거부한다.
  - 지침(`naru-orchestration`): 사람의 언어로 답한다. 리뷰는 리뷰어에게 agent scope로 보낸다. 목표를 사람이
    따라갈 수 있는 작업으로 나눈다. `project.stalled`를 받으면 원인을 보고 움직인다. 메인 오케스트레이터는 자기
    작업 디렉터리의 코드와 메모리를 읽거나 고치지 않는다.
  - 깨우기: 프로젝트 오케스트레이터는 `run.progress`, `artifact.published`, `shared_process.started`, 다른
    에이전트의 등록, 실패·`unknown`이 아닌 `shared_process.updated`로는 깨우지 않는다.
  - 사람 말 공유: 오케스트레이터는 자기 프로젝트 에이전트에게 사람이 직접 한 말(agent scope)도 적용할 지시로
    받는다.
  - 다시 실행: Host 재시작 뒤와, 에이전트가 꺼진 에이전트에게 지시할 때 Naru가 그 에이전트를 다시 실행한다.
    대상은 `unknown`·`failed`이고 사람이 잡고 있지 않으며 정리되지 않은 에이전트다. 같은 에이전트는 10분에 한
    번까지다. 사람이 끈(`stopped`) 에이전트는 다시 실행하지 않는다.
  - 에이전트 Pane: 정리되지 않은 에이전트의 Pane은 "Pane 끄기"로 끄지 않는다(`DELETE /api/panes/:id` 409, 메뉴에서도
    뺀다). 멈추려면 에이전트 정지, 없애려면 꺼진 에이전트 정리(AP-D033)를 쓴다.
  - 멈춤 알아차리기: 열린 작업이 있는 프로젝트가 `NARU_AGENT_STALL_MINUTES`(기본 10분, 0이면 끔) 동안 진행이
    없고, 사람을 기다리는 것(열린 질문, 승인 전 의도 계약, hold, 도구 승인)도 일하는 에이전트도 없으면 Naru가
    `project.stalled`(stage `orchestrator`)와 추정 원인으로 오케스트레이터를 깨운다. 그만큼 더 지나도 그대로면
    stage `person`으로 사람에게 보인다(관제실 "진행 멈춤", 맡긴 일 카드, 기기 알림).
    - 원인: `orchestrator-down`, `no-review`, `assignee-down`, `unassigned`, `assignee-idle`, `blocked`,
      `no-activity`.
    - 진행은 런타임 상태 보고(`agent_session.updated`)와 멈춤 기록을 뺀 이벤트다. 경과 시간은 마지막 진행부터
      센다.
    - 가장 새 기록이 단계를 정한다. 사람의 "오케스트레이터에게 확인시키기"는 stage `orchestrator` 기록이라 다시
      오케스트레이터 차례가 되고, 그래도 그대로면 다시 사람에게 알린다.
  - 맡긴 일 카드: 관제실 입력창 아래(휴대폰은 "나를 기다리는 것" 아래에 짧게) 사람이 맡긴 일마다 카드를 둔다.
    - 목표 원문, 맡긴 시각과 경과, 맡은 오케스트레이터.
    - 맡김→계획→작업→검증→병합→완료 중 지금 단계와 "작업 n개 중 m개 완료".
    - 의존 순서로 번호를 매긴 "나눈 일": 상태, 담당, 작업·검증·병합.
    - 일마다 "지금" 줄: 실행 중인 차례의 도구 이름, 대상, 경과(런타임에서 실시간으로 받고 저장하지 않는다,
      AP-D026). 없으면 Run 진행 요약, 리뷰 x/2, "N번이 끝나면 시작합니다"를 보인다.
    - 멈춤 배너와 [오케스트레이터에게 확인시키기] [대화 보기]. 끝난 일은 접는다.
  - API(추가형): `GET /api/agent/jobs`, `POST /api/agent/projects/:id/nudge`, board의 `working`·`stall`·
    `globalWorking`.
- 하지 않은 것:
  - 메인 오케스트레이터를 중립 디렉터리에서 띄우기: TUI resume은 Host PTY가 승인 root 안에 있어야 하고, 이미
    있는 세션은 그 cwd에 묶여 있다. 지침으로 대신했다. 지금 떠 있는 메인 오케스트레이터는 정리하고 새로
    시작해야 새 지침을 받는다.
  - 계획 먼저와 병합 전 확인(AP-T21)은 아직이다. 카드의 "병합"은 지금 오케스트레이터가 병합하는 단계다.
- 호환: contracts에 이벤트 `project.stalled`, `ProjectStall`, `PushStallPayload`, runtime 채널 `tool-activity`,
  runtime state의 `turnStartedAt`·`activity`(선택)를 더했다. 모두 추가형이고 DB는 바뀌지 않는다. 새 web은 jobs
  API가 없는 server에서 카드를 숨기고, 이전 web은 새 필드를 쓰지 않는다.

## AP-D035. 사람의 결정은 질문한 에이전트의 대화에 내 말로 남는다

- 상태: accepted (2026-10-16, 사용자 요청: "내가 결정 답한것도 채팅 보낸것처럼 말풍선으로 떠야할거 같은데").
- 배경: 사람이 질문(handoff)에 답하거나 의도 계약을 승인하면, 에이전트는 wakeup turn의 `handoff.resolved`·
  `intent_contract.approved`로 알았다. 대화에는 접힌 회색 "Naru 알림 · 사람 확인 완료" 한 줄만 남아 무엇을
  답했는지 보이지 않았다.
- 결정:
  - 질문한 에이전트의 대화에서 그 wakeup 줄을 사람의 말풍선으로 바꾼다. 라벨은 "나 · 질문에 답함"이고, 답 원문을
    보이며, 고른 선택지가 답과 다르면 "선택 · …"을, "답한 질문"을 펼치면 질문을 보인다.
  - 의도 계약 승인은 그 프로젝트 오케스트레이터의 대화에 "나 · 의도 계약 vN 승인"과 "이 계약으로 진행"으로 보인다.
    의도 계약은 프로젝트 오케스트레이터만 제안한다.
  - 다른 에이전트의 질문에 한 답은 지금처럼 Naru 알림 줄이다(메인과 프로젝트 오케스트레이터는 모두 알림을 받는다).
  - 말풍선은 에이전트가 그 소식을 받은 자리에 둔다. 에이전트가 아직 깨어나지 않았으면 깨어난 뒤에 보인다(사람의
    Chat과 같다). 답이 아래에 있으면 질문 카드는 "답했습니다. 내 답은 아래에 있습니다."라고 한다.
  - 답한 말풍선은 직접 대화가 아니므로 "여기부터 내가 직접 대화 중" 줄을 만들지 않는다.
  - API(추가형): `GET /api/agent/agents/:id/instructions`에 `decisions`를 더한다. 그 에이전트가 물은 질문 중
    사람이 답한 것(질문, 답, 고른 선택지, 시각)과, 프로젝트 오케스트레이터면 그 프로젝트의 의도 계약 승인(버전,
    시각)이다. 승인 시각은 `intent_contract.approved` 이벤트에서 읽고 DB는 바꾸지 않는다.
- 하지 않은 것: 도구 승인(명령 실행 승인·거부)은 결정이 아니라 이번 범위에서 뺐다. 승인 뒤 카드가 사라지는
  지금 동작 그대로다.
- 호환: 이전 server는 `decisions`를 주지 않으므로 새 web은 지금처럼 알림 줄로 보인다. 이전 web은 새 필드를
  쓰지 않는다.

## AP-D036. 맡긴 일 완료하기와 다시 열기

- 상태: accepted (2026-10-16, 사용자 결정). 사용자: "완료된 작업을 닫는 개념이 없는거같은데. 이걸 닫아야
  에이전트나 워크플로를 정리할수 있는거 아냐?" 범위는 "완료+정리+다시 열기"를 골랐고, "다시 열기 하면 그때 그
  세션도 resume까지 되는걸로"라고 했다. AP-D027(완료하면 정리, 끝난 일 다시 열기), AP-D028(맡긴 일 작업공간은
  완료와 함께 정리), AP-D030(병합 뒤 브랜치·워크트리 정리)을 구현하는 결정이다.
- 배경: 맡긴 일의 작업이 모두 끝나도 서버에는 "닫혔다"는 기록이 없었다. 작업자와 리뷰어는 쉬는 상태로 계속 떠
  있었고, "꺼진 에이전트 정리"(AP-D033)는 꺼진 에이전트만 다뤘다. 병합한 워크트리도 남았다.
- 결정:
  - 일은 사람이 완료한다. 작업이 모두 끝나면(취소 제외) 관제실 "나를 기다리는 것"에 "완료 확인"이 오고, 카드에
    [완료하기]가 생긴다. 큰 그림의 "완료" 단계는 사람이 완료할 때까지 현재 단계로 보인다. 열린 작업이 있으면
    서버가 거부한다.
  - 완료 확인에서 정리할 것을 보여 준다. 그 일의 작업자와 리뷰어(작업 담당, 리뷰한 에이전트, 그 일로 agent scope
    지시를 받은 에이전트)가 대상이다. 오케스트레이터는 여러 일을 맡으므로 남긴다. 아래 에이전트는 남기고 이유를
    보인다.
    - 사람이 잡고 있는 에이전트
    - 다른 일의 열린 작업을 맡았거나, 리뷰어인데 그 프로젝트에 열린 작업이 남은 에이전트
    - 지금 차례 중이거나 승인을 기다리는 에이전트
    - 사람이 체크를 뺀 에이전트
  - 완료하면 정리를 먼저 기록한다(상태 stopped, `retired_at`, AP-D033과 같은 정리). 그다음 연결된 runner를 멈추고
    Pane을 지운다. 정리한 에이전트와 그 runtime이 보내는 멈춤 보고는 오케스트레이터를 깨우지 않는다.
  - 병합된 작업의 워크트리와 브랜치는 완료할 때 지운다(AP-D030의 정리를 일의 완료에 맞춘다). 아래를 모두 만족할
    때만 지운다. 하나라도 어긋나면 남기고 이유를 보인다. 원격 저장소는 건드리지 않는다.
    - Naru가 만든 워크트리(AP-D016)다.
    - 커밋하지 않은 변경이나 추적하지 않는 파일이 없다.
    - 브랜치 끝이 기록된 병합 커밋 안에 있다.
    - 그 프로젝트에 실행 중인 Pane이나 Naru 기록(에이전트, 프로세스, 지시, 작업, 이벤트)이 없다.
    - git은 `worktree remove`(force 없음)와 `branch -d`만 쓴다.
  - 다시 열기는 이어서 할 일을 받는다. 그 말은 원문 그대로 사람 지시로 남고, `originUserInstructionId`로 원래 목표를
    가리킨다. 같은 일의 다음 라운드이며 따로 맡긴 일이 되지 않는다. 그 라운드의 위임과 작업도 같은 일에 묶인다.
  - 다시 열면 완료할 때 정리한 에이전트와, 다른 일의 완료로 정리된 그 일의 에이전트를 되살리고 실행한다. 실행은
    저장된 대화를 이어 간다(resume). 대화가 저장되지 않은 에이전트는 새 대화로 시작한다. 사람이 직접 정리한
    에이전트는 되살리지 않는다.
  - 다시 연 일은 새 라운드의 작업이 움직이기 전까지 "계획" 단계로 보인다. 오케스트레이터 지침에 "원래 목표를 가리키는
    사람 지시는 그 목표의 다음 라운드"를 더했다.
  - DB v23 `agent_jobs`(목표 지시 id, 라운드, 완료 시각, 완료가 정리한 에이전트)를 더한다. 행이 없는 일은 열린
    일이다.
  - API(추가형): `GET /api/agent/jobs/:id/completion`, `POST /api/agent/jobs/:id/complete`(`keepAgentSessionIds`),
    `POST /api/agent/jobs/:id/reopen`(`verbatim`), 이벤트 `job.completed`·`job.reopened`, jobs의 `followUps`·
    `round`·`completedAt`·`cleanedUpAgentSessionIds`. 쓰기는 사람 기기 lease가 필요하다.
- 하지 않은 것:
  - 병합 전 확인과 피드백 항목·라운드 화면(AP-T21)은 이번에 하지 않았다. 지금은 오케스트레이터가 병합을 마치면
    완료 확인이 온다.
  - 맡긴 일 작업공간(AP-D028)은 아직 없으므로 정리할 것이 없다. AP-T22 2단계에서 완료와 다시 열기에 맞춘다.
  - 사람이 직접 정리한 에이전트를 다시 이어 가는 화면(AP-D033에서 미룬 것)은 이번 범위가 아니다.
- 호환: contracts에 이벤트 둘과 요청 schema 둘을 더했다(추가형). 이전 web은 새 필드를 쓰지 않는다. 새 web은 완료
  기록이 없는 server에서 끝난 일을 지금처럼 접는다. DB v23은 데이터 마이그레이션 승인 경계다(테이블 추가, 업그레이드
  전 자동 백업).

## AP-D037. 이벤트는 그 범위의 에이전트만 깨운다, 프로젝트 오케스트레이터는 하나

- 상태: accepted (2026-10-16, 사용자 요청). 사용자: "왜 naru 이벤트 한번 일어나면 모든 오케스트레이터/에이전트가
  활성화되는거야? 메인이나 관련된 애들만 event 수신되면 되는거 아닌가?", "계속 지시가 이상한 애들한테 가는거같음",
  "이벤트가 두 번씩 온다고 오케스트레이터가 불평하더라", "관제실에 … 실제로 일하는 애랑 다른애가 표시되고 있음".
- 테스트 앱 기록(깨우기 메시지의 이벤트 번호만 셈):
  - 이벤트 145개 가운데 99개가 둘 이상의 에이전트를 깨웠고, 사람이 관제실에 맡긴 전체 목표는 메인과 프로젝트
    오케스트레이터 넷을 함께 깨웠다. 프로젝트 이벤트를 읽는 조회가 전체(global) 이벤트를 함께 돌려주고, 프로젝트
    오케스트레이터는 그 대부분에 깨어났다. 메인은 모든 에이전트의 상태 변화(24번)와 모든 질문에 깨어났다.
  - blog 프로젝트에 오케스트레이터가 둘이었다. 08:09 업그레이드 뒤 기존 오케스트레이터가 "상태 모름"일 때 메인이
    하나를 더 만들었고, 그 뒤 기존 것도 다시 실행됐다. 메인은 같은 지시를 둘에게 보냈다.
  - 같은 에이전트에 같은 이벤트가 다시 간 다섯 번은 모두 Naru 재시작과 겹쳤다. 차례가 끝난 것을 보기 전에
    재시작하면 같은 묶음을 다시 보낸다(최소 한 번 전달).
  - 관제실은 프로젝트의 "첫 번째" 오케스트레이터를 보였고, 그것은 쉬고 있는 예전 오케스트레이터였다. 둘 다
    이름이 같아 구분할 수 없었다.
- 결정:
  - 깨우는 범위: 에이전트는 자기 범위의 이벤트에만 깨어난다.
    - 프로젝트 오케스트레이터: 자기 프로젝트의 이벤트만. 지시는 자기에게 온 것과 프로젝트 지시만이다. 사람의 전체
      목표, 메인 오케스트레이터의 상태, 다른 프로젝트, 사람이 다른 에이전트에게 직접 한 말로는 깨우지 않는다.
      직접 한 말은 지금처럼 읽을 수 있다(AP-D034).
    - 메인 오케스트레이터: 전체 지시와 자기에게 온 지시, 자기 질문의 답, 자기 hold 반환, 프로젝트 오케스트레이터가
      실패·멈춤·상태 모름이 된 것. 프로젝트의 질문, 의도 계약 승인, 작업자 상태로는 깨우지 않는다.
    - 작업자·리뷰어: 지금처럼 자기에게 온 일만.
  - 프로젝트 오케스트레이터는 하나다. 메인 오케스트레이터는 오케스트레이터가 있는 프로젝트에 하나를 더 만들 수 없다
    (`AGENT_INVALID_STATE`). 꺼져 있어도 그 오케스트레이터에게 위임하면 Naru가 다시 실행한다(AP-D034). 사람은
    직접 만들 수 있다.
  - 다시 보낸 묶음은 표시한다. 전달은 지금처럼 최소 한 번이다. Naru가 차례가 끝난 것을 보지 못하고 같은 이벤트를
    다시 보내면(재시작, 아주 긴 차례), 깨우기 메시지에 "전에 보낸 것이 있으니 지금 상태를 보고 이미 한 일을
    되풀이하지 말라"를 붙인다. 보낸 위치는 이벤트 cursor 표에 따로 기록한다(DB 변경 없음).
  - 지침: 프로젝트 오케스트레이터는 위임받은 일만 자기 일로 하고, 전체 지시는 규칙으로 따른다. 다른 에이전트에게
    한 사람의 말은 맥락으로 읽는다. 메인은 꺼진 오케스트레이터에게도 위임하고, 둘째를 만들지 않는다.
  - 화면: 한 프로젝트에 오케스트레이터가 둘 이상이면 이름에 번호를 붙인다("blog 오케스트레이터 2"). 카드, 작업
    흐름, 받은함, 흐름 화면은 지금 일하는 오케스트레이터를, 없으면 가장 최근에 움직인 것을 보인다.
- 하지 않은 것: 이미 둘이 된 테스트 앱의 blog 오케스트레이터는 그대로다. 사람이 하나를 멈추고 정리한다.
- 호환: 이벤트, API, DB는 바뀌지 않는다. `WakeupBatch.resent`는 서버 안의 값이다.

## AP-D038. 오케스트레이터가 둘인 프로젝트는 주 오케스트레이터 하나에게만 보낸다

- 상태: accepted (2026-10-17). AP-D037을 테스트 앱에 올린 뒤 실제 데이터와 sandbox에서 확인한 것을 고친다.
  사용자 요청("계속 지시가 이상한 애들한테 가는거같음", "실제로 일하는 애랑 다른애가 표시되고 있음")의 남은 부분이다.
- 확인한 것:
  - AP-D037만으로는 한 프로젝트의 오케스트레이터 둘이 정리 전까지 그 프로젝트의 모든 이벤트에 함께 깨어나고,
    프로젝트 지시도 함께 받는다. 테스트 앱 blog가 그렇다(예전 것은 쉬는 중, 새 것이 지금 일을 맡음).
  - 카드는 "지금 일하는 것, 없으면 최근에 움직인 것"을 보였다. 예전 오케스트레이터가 잠깐 깨기만 해도 카드가
    그쪽으로 바뀐다.
  - sandbox에서 사람이 둘째를 만들자, 둘째가 첫 차례에 `get_delegated_work`로 프로젝트의 일을 읽고 계획을 다시 세워
    첫째의 일을 가져갔다.
- 결정:
  - 프로젝트마다 주 오케스트레이터(lead)를 하나 정한다. 지금 계획(active plan)의 소유자가 주이고, 소유자가 없거나
    정리됐으면 가장 먼저 만든 것이 주다. 하나를 더 만들어도 일이 넘어가지 않는다. Core
    `leadProjectOrchestrator(projectId)`가 정하고, 정리한 세션은 세지 않는다.
  - 프로젝트의 이벤트와 프로젝트 지시는 주만 받는다. 깨우기(`relevantTo`), 지시를 받는 쪽(`instructionRecipients`,
    꺼진 받는 쪽 다시 실행), `get_delegated_work`가 모두 같은 기준이다.
  - 다른 오케스트레이터는 자기 등록과 이름으로 온 것에만 깨어난다. 자기에게 온 지시, 자기 질문의 답, 자기 hold
    반환이 그것이다.
  - 화면(카드, 작업 흐름, 받은함, 흐름)은 같은 주를 보인다. AP-D037의 "지금 일하는 것, 없으면 최근" 규칙을 대신한다.
    이름의 번호는 그대로다.
  - 대화 기록 화면(`GET /api/agent/agents/:id/instructions`)은 그대로다. 예전 오케스트레이터가 받았던 프로젝트
    지시도 그 대화에 보인다.
- 호환: API 모양, 이벤트, DB는 바뀌지 않는다. 프로젝트 범위 지시의 받는 쪽이 주 하나로 줄어든다.
- 테스트 앱: blog의 지금 계획 소유자는 새 오케스트레이터라 그것이 주다. 예전 것은 이름으로 온 것에만 깨어난다.
  예전 것을 멈추고 정리하라는 권고는 그대로다.

## AP-D039. 에이전트 Pane은 대화로 보이고, 머리줄에서 TUI로 바꾼다

- 상태: accepted (2026-10-17, 사용자 요청). AP-D028의 "대화는 Pane"을 구현하면서 정한 세부다. 사용자: "에이전트가
  실행한 에이전트 pane에서는 사실상 볼수있는게 없는데? 콘솔 로그만 나와서 뭘 읽으라는거야. 차라리 대화 탭에서
  읽는 게 낫겠다. 우리 여기에 chat이랑 tui 유기적으로 왔다갔다 가능하게 만든다 하지 않았어?"
- 배경: AP-T22 1단계까지 Claude 에이전트의 Pane은 runner의 관찰용 콘솔(AP-D011)을 그대로 보였다. 대화는 관제실
  위에 여는 화면에만 있었다. runner와 TUI 사이 전환(stop 후 resume)은 서버에 있었지만, 화면에서는 에이전트 메뉴의
  "TUI에서 직접 이어받기"와 Pane 머리줄의 "끼어들기"로만 닿았다.
- 결정:
  - 작업공간에서 관리형 에이전트의 Pane은 기본으로 대화를 보인다. 말풍선, 접힌 도구 줄, 질문 카드, 입력창은
    관제실의 대화와 같다. 위쪽 한 줄에 상태, 맡은 일, 작업 맥락, 에이전트 메뉴가 있다. 이름은 Pane 머리줄에 있다.
  - Pane 머리줄에 "대화 | TUI"를 둔다.
    - TUI: 사람이 그 에이전트를 TUI로 이어받는다(hold, surface `tui`). Claude는 runner를 멈추고 같은 대화를
      TUI로 resume한다. 지금 차례 중이면 "멈추고 TUI로"를 한 번 더 묻는다. 멈춘 에이전트는 다시 실행한 뒤 고를 수
      있다.
    - 대화: TUI에서 돌아오면 사람이 계속 잡은 채로 대화로 이어 간다(hold, surface `chat`). 오케스트레이터에게
      돌려주는 것은 지금처럼 "놓기"와 "오케스트레이터에게 돌려주기"다.
    - Codex는 대화와 TUI가 한 thread를 함께 쓰므로(AP-D011) 보이는 것만 바꾸고, TUI를 고르면 같은 hold를 건다.
  - runner의 관찰용 콘솔은 에이전트 메뉴의 "실행 콘솔 보기"로 연다. 대화를 누르면 돌아온다.
  - 대화로 보이는 동안 Pane 머리줄의 터미널 표시(runtime 이름, 실행 상태, 제어권, 재시작, 작업 상태 점, 쓰는
    사람 표시)는 숨긴다. 대화의 위쪽 줄이 상태를 보인다. 아래의 터미널은 계속 실행되고 크기도 그대로이며, 입력과
    focus를 받지 않는다(`inert`).
  - 에이전트 Pane의 "끼어들기"는 TUI 버튼이 대신한다. 끼어든 뒤의 "놓기"는 그대로 둔다.
  - 에이전트 Pane에 Naru가 새 runtime을 띄우면(runner와 TUI 사이 전환, 다시 실행) 터미널이 그 runtime에 다시 붙는다.
    전에는 끝난 runtime의 "중지되었습니다" 화면이 새로 고침 전까지 남았다. 다른 Pane은 지금처럼 다시 연결 때 원래
    runtime을 복원한다.
  - 아주 좁은 Pane(머리줄 260px 이하)은 이름과 전환 버튼을 남기고 분할·접기·닫기 버튼을 메뉴로 넘긴다.
- 하지 않은 것: 관제실 위에 여는 대화 화면은 그대로 둔다(작업공간에 Pane이 없는 에이전트, 휴대폰의 받은함에서 여는
  대화). 맡긴 일 작업공간과 새 프로젝트 기본 배치(AP-D028, AP-D032)는 AP-T22 2단계의 남은 일이다.
- 호환: API, 이벤트, DB는 바뀌지 않는다. 작업공간은 agent API가 있는 server에서만 대화를 덮는다. 터미널 Pane의 DOM에
  `.pane-body`가 하나 더 생긴다.

## AP-D040. 대화 기록 한 쪽은 대화가 보이는 만큼만 runner 통로로 보낸다

- 상태: accepted (2026-10-17, 사용자 보고로 찾은 결함). 사용자: "근데 왜 아직 작업자3 채팅은 못읽음?"
- 원인: 테스트 앱 blog의 작업자 3은 브라우저 스크린샷을 도구로 자주 받았다. Claude 대화 기록에 base64 이미지가 그대로
  있어 기록 50개 한 쪽이 최대 3.6MB였다(11쪽 중 5쪽이 1MB 초과). runner 통로는 한 줄을 1MB까지만 받고 넘으면 연결을
  끊는다(AP-D002의 runtime channel). 그래서 대화를 열 때마다 runner 연결이 끊기고, 기록 요청은 15초 뒤
  `AGENT_RUNTIME_UNAVAILABLE`로 끝났다. 대화 화면은 한 쪽이라도 실패하면 대화 전체를 보이지 않는다. 같은 프로젝트의
  리뷰어(최대 7.1MB)도 같았다. Codex도 turn 20개를 한 번에 보내 같은 위험이 있었다.
- 결정:
  - runner(Claude, Codex)가 기록 한 쪽을 보내기 전에 대화가 보이는 만큼만 남긴다. 이미지 블록은 `{type: "image"}`만
    남기고 바이트를 뺀다. 도구 출력(Claude `tool_result`의 content, Codex `commandExecution.aggregatedOutput`,
    `mcpToolCall.result`, `dynamicToolCall.contentItems`)은 8,000자까지 남긴다. 대화 화면은 4,000자를 보인다. 사람과
    에이전트가 한 말, 도구 입력, diff는 그대로 둔다.
  - 한 쪽은 512KB를 넘지 않는다. Claude는 들어가는 만큼 담고 다음 쪽은 마지막으로 보낸 메시지 다음부터다. Codex는
    들어가는 turn 수만큼 다시 요청해 cursor가 그 turn 뒤를 가리키게 한다. 혼자서 512KB를 넘는 항목 하나는 긴 문자열을
    1,000자로 줄인다.
  - 그래도 통로 한도를 넘는 쪽은 보내지 않고 `HISTORY_TOO_LARGE` 오류로 답한다. runner 연결은 끊기지 않는다.
- 하지 않은 것: 통로의 1MB 한도는 그대로 둔다. 대화 화면이 기록 전체를 다 읽은 뒤에 보이는 방식도 그대로다.
- 호환: `GET /api/agent/agents/:id/history`의 형식(`items: unknown[]`, `nextCursor`)은 그대로다. 내용에서 이미지 바이트와
  긴 도구 출력이 빠지고, Claude cursor는 50 단위가 아닐 수 있다. 쓰는 곳은 웹 대화 화면뿐이다. 대화 기록 원본(런타임의
  파일)은 바뀌지 않는다.

## AP-D041. 띄운 프로세스는 띄운 에이전트가 Ctrl+C로 끝내고 터미널을 닫는다

- 상태: accepted (2026-10-17, 사용자 결정). 사용자: "내가 해당 버전에 대한 피드백을 했으면 나한테 보여주기 위한
  개발서버는 닫고 정리해야 할거아냐 근데 그게 자동으로 안되잖아."
- 원인: 테스트 앱 blog에서 사람에게 보여 주려고 띄운 서버가 남았다.
  - 승인용 LAN preview는 프로젝트 오케스트레이터가 `keep`으로 띄운다(9번). 질문의 준비한 환경은 글이라 Naru는 어느
    서버가 어느 질문의 것인지 모른다. 지침에도 답을 받으면 끄라는 말이 없었다. 오케스트레이터는 결정 뒤에 끈 적이
    없고, 다음 차수 preview가 같은 port를 쓸 때만 껐다.
  - 확인·비교용 미리보기는 작업자가 주로 `run`으로 띄운다(12번). 작업자는 대개 스스로 멈췄지만, 멈춰도 터미널
    Pane은 '멈춤'으로 남았다. Pane을 닫는 곳은 사람의 "꺼진 에이전트 정리"(AP-D033)뿐이었다.
  - 리뷰어는 프로세스를 띄울 수 없다(`process.read`만 있다).
- 결정: Naru가 답이나 질문 취소를 보고 서버를 끄지 않는다. 띄운 에이전트가 판단해 직접 정리한다(사용자: "하드코딩이
  끄는것보단 llm이 끄는게 나을듯").
  - 순서는 둘이다. 에이전트가 먼저 터미널에 Ctrl+C(`send_process_input`의 `"\u0003"`)를 보내 서버를 끝내고 화면에서
    shell prompt가 돌아온 것을 읽는다. 그다음 MCP `close_process`로 터미널을 닫는다.
  - `close_process`는 터미널에 남은 shell을 끝내고, 기록에 `retiredAt`을 남기고(AP-D033과 같은 정리), 사람
    작업공간에서 Pane을 지운다. 권한은 `stop_process`와 같다. 자기가 띄운 것, 프로젝트 오케스트레이터는 그 프로젝트의
    것을 닫는다. 사람이 잡고 있으면 `AGENT_HELD_BY_HUMAN`으로 거부한다. 다시 불러도 한 번만 적용하고, 지우지 못한
    Pane은 다시 지운다.
  - 지침(모든 역할): 내가 띄운 프로세스는 내가 닫는다. 그 프로세스로 준비한 질문에 사람이 답했거나 질문을
    거둬들였을 때, 새 버전으로 바꿔 띄우기 전, 일을 끝내기 전에 닫는다. 사람이 켜 두라고 했거나 열린 질문이 아직
    가리키면 남긴다.
  - 지침(프로젝트 오케스트레이터): 사람 확인용 서버는 질문의 준비한 환경에 그 프로세스를 적고, 답을 받으면 켜 두라는
    말이 없는 한 닫는다. 다음 버전은 새로 띄운다.
- 하지 않은 것: `stop_process`(바로 멈추고 터미널은 남김)와 run이 끝날 때 `run` 프로세스를 멈추는 동작은 그대로 둔다.
  질문과 프로세스를 잇는 구조화 필드는 만들지 않는다.
- 호환: MCP 도구 추가뿐이다. capability는 기존 `process.stop`을 쓴다. DB 변경 없음(`retired_at`은 v22). 새 지침과
  도구는 에이전트를 다시 띄울 때 들어간다.
- 다음에 볼 것(사용자 제안): 사람이 일을 완료할 때 맡겼던 작업자·리뷰어를 끄는 것(AP-D027의 완료 정리)도 Naru가
  직접 하지 않고 오케스트레이터가 정리하는 방식으로 설계할 수 있다.

## AP-D042. 이전 Naru가 띄운 runner는 쉬는 때 새 Naru로 다시 띄운다

- 상태: accepted (2026-10-17, 사용자 결정 "쉼 때 자동으로 다시 띄움"). 사용자: "뭐야 지금 리뷰어4도 안보이는데."
- 원인: 테스트 앱 blog의 리뷰어 4는 runner가 2026-10-16에 뜬 뒤 다시 뜨지 않아 AP-D040 전 코드(`9b2147c`)로
  돌았다. 대화 기록 한 쪽이 1MB를 넘어 연결이 끊기고, AP-D040을 올린 뒤에도 기록 요청이 15초 뒤 503으로 끝났다.
  runner는 Naru 재시작을 넘어 살아 있으므로(AP-T10) 올린 수정과 지침(AP-D041)은 에이전트를 다시 띄워야 들어간다.
  사람이 에이전트마다 대화↔TUI 전환이나 정지 후 실행으로 다시 띄워야 했다.
- 결정:
  - 이 Naru process가 plan을 보내지 않은 runner, 곧 Naru 재시작 뒤 다시 접속한 runner는 쉬는 때 한 번 다시
    띄운다. 쉬는 때는 차례가 없고, orchestrator가 writer이고, 승인 대기가 없고, 사람이 잡고 있지 않고, runner
    형태일 때다. 접속할 때와 차례가 끝날 때 확인한다.
  - writer gate에 `request-restart`를 둔다. `stop-resume`(Claude)에서 차례 사이에만 받는다. 같은 writer의 runner를
    끝내고 같은 대화로 다시 띄운 뒤 `conversation-ready`로 확인한다. 다른 대화거나 오지 않으면 대화↔TUI 전환과
    같은 rollback을 쓴다. 끝나면 generation이 하나 오른다.
  - 그사이 orchestrator wakeup turn은 gate가 받지 않는다. wakeup은 5초 뒤 다시 보낸다. 차례가 끝났다는 보고는
    다시 띄우기 전에 처리해 같은 묶음을 두 번 보내지 않는다.
  - 시작 직후 확인(`reconcileAfterStart`)은 전환·다시 띄우는 중인 에이전트를 `unknown`으로 두거나 또 띄우지 않는다.
  - 켜는 곳은 `autoRelaunch`(index.ts)와 같다.
- 하지 않은 것: runner가 어느 build인지 통로로 알리지 않는다(통로 형식이 바뀌면 Host의 Codex launcher가 바뀐다).
  그래서 업그레이드 없이 Naru만 재시작해도 한 번 다시 띄운다. Codex(`live`)는 runner 코드가 Host에 있어 Naru만
  올려서는 바뀌지 않으므로 대상이 아니다. TUI 형태와 사람이 잡은 에이전트는 그대로 둔다.
- 호환: 계약·DB 변경 없음. 화면에는 다시 띄우는 동안 상태가 `starting`으로 보인다.

## AP-D043. 프로젝트는 저장소, 맡긴 일은 작업 단위, worktree는 맡긴 일의 작업 위치

- 상태: accepted (2026-10-17, 사용자 결정). AP-T22 2단계에서 구현한다. 사용자: "에이전트들이 작업 자체는 워크트리에서
  잘 하는데 에이전트가 naru에서 소속되어있는 곳은 다 main같음. 이건 좀 컨셉과의 불일치가 있는거같은데", "그 방향으로
  정리해두자".
- 배경(테스트 앱 blog, 2026-10-17):
  - 오케스트레이터, 작업자, 리뷰어와 그 Pane, 미리보기 터미널이 모두 main 프로젝트에 있다.
  - 작업자는 지시로 받은 worktree 경로에서 일하지만 Claude 세션의 cwd는 main 프로젝트 경로다(runner plan의
    `cwd`가 Pane의 프로젝트 경로). 상대 경로와 파일 열기는 main을 가리킨다.
  - `create_worktree`가 만든 worktree는 Naru 프로젝트로 등록돼(AP-D016) 왼쪽 프로젝트 목록에 같은 저장소의 다른
    프로젝트로 보이고, 기본 Pane 셋(Codex 둘, 터미널)이 만들어졌지만 아무도 쓰지 않았다.
- 결정:
  - 프로젝트는 저장소, 맡긴 일은 작업 단위, worktree는 맡긴 일의 작업 위치다. 사람은 프로젝트 하나를 열고 그 안의
    작업공간 목록에서 일마다 나뉜 것을 본다("내 배치", "기본", 맡긴 일 작업공간들).
  - 소속:
    - 프로젝트 오케스트레이터는 프로젝트에 속한다. 여러 일을 동시에 보므로 일 하나에 묶지 않는다.
    - 작업자·리뷰어·전문가는 맡긴 일에 속한다. Pane은 그 일의 맡긴 일 작업공간(AP-D028, `workspace_views.kind =
job`)에 들어가고, 머리줄에 작업 브랜치를 보인다.
    - 그 일의 공유 프로세스(미리보기 등)도 같은 맡긴 일 작업공간에 들어간다.
  - 작업 위치: 작업자·리뷰어는 맡은 일의 worktree를 cwd로 시작한다. Claude 대화 기록은 cwd별로 저장되므로 이미
    진행 중인 대화는 옮기지 않고, 새로 띄우는 에이전트부터 적용한다.
  - 표시: Naru가 맡긴 일을 위해 만든 worktree(`agent_worktrees`)는 왼쪽 프로젝트 목록에 따로 보이지 않고 기본
    Pane을 만들지 않는다. 사람이 그 위치에서 보고 싶으면 맡긴 일 작업공간에서 파일·터미널 Pane을 그 위치로 연다.
    부모 프로젝트에 묶인 권한(AP-D016)은 그대로다. 사람이 직접 등록한 worktree는 지금처럼 목록에 보인다.
  - 일을 완료하면 맡긴 일 작업공간과 작업자·리뷰어가 함께 정리되고(AP-D027, AP-D036), worktree는 병합 뒤
    정리한다(AP-D030).
- 바뀌는 것: AP-D016의 "만든 worktree는 같은 저장소 묶음에 보인다"를 이 결정이 대신한다. worktree를 Naru 프로젝트로
  두는 내부 구조와 권한은 그대로다.
- 구현 때 정할 것:
  - 일 하나에 worktree가 여럿일 때(작업자 여럿이 병렬로 일함) 리뷰어의 cwd. 제안: 리뷰할 task의 worktree, 없으면
    프로젝트.
  - 이미 만들어진 worktree 프로젝트의 기본 Pane(테스트 앱 둘, 모두 꺼짐)을 지울지. 지우는 것은 데이터 변경이라
    배포 때 따로 묻는다.
  - 일을 완료할 때 작업자·리뷰어 정리를 오케스트레이터가 하게 할지(AP-D041 "다음에 볼 것").

## AP-D044. 에이전트가 읽는 사람 지시와 작업은 열린 일 기준으로 자른다

- 상태: accepted (2026-10-17, 사용자 결정 "열린 일 + 최근 말"). 사용자: "지금 사용자 지시가 처음부터 누적해서
  들어가고 있는거 같은데, 이 구조가 맞아? 나중엔 너무 쌓일거같은데. 다른 나루 이벤트도 혹시 이렇게 누적해서
  들어가고 있는지 봐줘."
- 원인(테스트 앱, 내용 없이 개수·크기만 셈):
  - 깨우는 메시지는 cursor 뒤 이벤트 참조만 담아 쌓이지 않는다. 쌓이는 곳은 깨어날 때마다 부르는 읽기 도구였다.
  - `get_applicable_user_instructions`는 사람이 한 말을 처음부터 모두 돌려줬다. 완료한 일의 목표, 작업 없이 끝난 짧은
    대화, 정리된 에이전트에게 한 말까지 들어갔다. 지침이 "깨울 때마다 읽어라"여서 메인 오케스트레이터는 48번 불렀고,
    한 번 결과가 0.4KB에서 3.8KB가 됐다(사람 지시 14개).
  - `get_delegated_work`는 완료한 일을 포함해 최근 50개를 돌려줬다(프로젝트 오케스트레이터 8KB → 18KB).
  - `get_project_state`는 완료한 일의 끝난 작업까지 모두 돌려줬다(0.1KB → 12KB).
  - 쌓이지 않는 것: 에이전트·프로세스 목록(정리된 것 제외), `read_events`(cursor), 시스템 지침(고정), 사람 채팅에
    붙는 열린 질문 메모(열린 것만).
- 결정:
  - 일(AP-D036)은 목표 지시다. 다음 라운드는 목표를, 위임과 작업은 목표나 라운드를 가리킨다. 그래서 지시·작업이 속한
    일은 그 자신, 그 원본, 원본의 원본 가운데 `agent_jobs`에 있는 목표다.
  - `get_applicable_user_instructions`(에이전트용 `getInstructionsInForce`):
    - 완료한 일의 목표·라운드와 정리된 에이전트에게 한 말을 뺀다.
    - 열린 일 가운데 위임이나 작업이 있는 일의 지시는 모두 넣는다.
    - 나머지(아직 맡지 않은 목표, 에이전트 채팅에 직접 한 말)는 최근 20개만 넣고 뺀 개수를 `earlierWordsLeftOut`로
      알린다. 결과는 `{ instructions, earlierWordsLeftOut }`이다.
  - `get_delegated_work`는 완료한 일의 위임을 뺀다. `get_project_state`는 완료한 일의 작업을 목록에서 빼고
    `tasksOfCompletedJobs`로 센다.
  - 일을 다시 열면 그 일의 지시·위임·작업이 다시 들어간다. 되살린 에이전트에게 한 말도 다시 들어간다.
  - 지침: 지시는 첫 차례, wakeup에 `instruction.created`가 있을 때, 새 일을 시작하기 전에 읽는다("깨울 때마다"를
    대신한다).
  - 사람이 보는 화면(프로젝트 화면의 지시, 대화 화면의 말풍선, 작업 흐름)은 그대로 모두 보인다.
- 위험: 작업 없이 준 "항상 ~해" 같은 상시 규칙은 일이 아니라서, 그 뒤 일과 상관없는 말이 20개 넘게 쌓이면 빠진다.
  그런 규칙을 따로 두는 기능은 아직 없다.
- 호환: 도구 결과 모양이 배열에서 객체로 바뀐다. 읽는 쪽은 LLM이라 JSON을 그대로 읽는다. sandbox 대역
  (`ui-sandbox-sdk.mjs`, `acceptance-fake.ts`)은 새 모양에 맞췄다. 계약·DB 변경 없음.

## AP-D045. 대화는 최신 쪽부터 읽고, 받은 대화는 탭에 남긴다

- 상태: accepted (2026-10-17, 사용자 결정 "최신부터 + 브라우저 보관"). 사용자: "에이전트 대화 로드하는게 원래 좀
  걸리는게 맞나? 나루쪽에 캐싱해두고 빠르게 받아올수 없나?"
- 원인(테스트 앱, 개수·크기·시간만 셈):
  - 서버는 느리지 않았다. 한 쪽 약 40ms, SDK가 12.5MB 대화 파일을 읽는 데 약 24ms다.
  - 웹이 대화를 처음부터 50개씩 끝까지 차례로 받은 뒤에야 그렸다. 프로젝트 오케스트레이터는 요청 15번, 1.5MB였고,
    받는 데만 약 1초 걸린 뒤 700개 항목을 한 번에 그렸다. 대화창을 다시 열면 처음부터 다시 받았다. 대화가 길어질수록
    선형으로 느려진다.
  - 그래서 Naru 서버 캐시는 줄일 몫이 작고 AP-D002(Naru는 대화를 저장하지 않는다)와도 맞지 않아 하지 않는다.
- 결정:
  - 처음 열 때 최신 한 쪽만 받아 바로 보인다(`GET /history?latest=1`). 위에 "이전 대화 보기"를 두고, 누르면 그 앞
    한 쪽을 받는다(`?before=<previousCursor>`). 받은 내용이 위에 들어와도 읽던 자리는 움직이지 않고, focus는 버튼에
    남는다. 대화의 처음에 닿으면 버튼이 사라진다.
  - 새로 온 내용은 지금처럼 마지막 쪽부터 앞으로 다시 읽는다(`?cursor=`).
  - 받은 대화는 그 탭의 메모리에 에이전트별로 남긴다(최근 8개). 다시 열면 바로 보이고 마지막 쪽만 다시 읽는다.
    저장소(localStorage 등)에는 두지 않는다.
  - Claude runner는 `latest`와 `before:<n>` cursor를 받는다. 한 쪽은 끝(최신 또는 다음 쪽의 시작)에서 거꾸로 512KB까지
    채우고(AP-D040), 답의 `nextCursor`에 그 쪽의 시작 위치를 담는다. 이 약속은 `history-window.ts`에 둔다.
  - 이전 Naru가 띄운 runner(AP-D042로 다시 띄우기 전)는 이 cursor를 거부한다. 그러면 Naru는 첫 쪽을 앞에서부터 읽고
    웹은 지금처럼 끝까지 이어 읽는다. Codex는 앞에서부터만 읽는다.
- 하지 않은 것:
  - Codex의 최신부터 읽기. Codex runner는 Host의 Codex launcher 안에 있어 바꾸면 Host가 재시작된다. 대기 중인 Codex
    변경(`4a8777d`)과 함께 Host 재시작 업그레이드 때 한다.
  - 위로 스크롤하면 저절로 받기. 지금은 버튼으로 받는다.
- 호환: 새 계약은 `@naru/contracts/naru-agent/v1/history`(`AgentHistoryReadSchema`, `AgentHistoryWindowSchema`)에 두고
  v1의 `AgentHistoryQuerySchema`·`AgentHistoryPageSchema`를 확장한다. Host가 돌리는 코드는 v1 index를 import하므로
  index를 바꾸거나, 서버가 index의 export를 덜 쓰게 되어 묶음 chunk의 export가 줄어도 Host가 재시작된다. 응답에 `cursor`·`previousCursor`가
  더해지고 `?cursor=`와 빈 요청은 그대로다. 같은 release의 웹만 쓴다. runner 통로 메시지 형식은 그대로다
  (cursor는 문자열이고 답의 필드도 같다).

## AP-D046. 위쪽 두 쪽은 미리 받아 그려 두고, Codex도 최신 쪽부터 읽는다

- 상태: accepted (2026-10-18). AP-D045의 "이전 대화 보기" 버튼을 대신한다. 사용자: "이전 대화 보기 누르면이 아니라.
  지금 보고있는 대화의 상위 두 대화를 미리 받아서 그려놔야지. 지금 보는 뷰도 방해하지 않으면서." "코덱스도 포함해서
  배포해도 될듯".
- 결정:
  - 미리 받기: 대화창은 보고 있는 곳 위에 늘 두 쪽과 두 화면 높이가 받아져 그려져 있게 한다. 처음 열면 최신 쪽을
    보인 뒤 그 앞 두 쪽을 이어 받고, 위로 스크롤해 남은 쪽이 둘보다 적어지면 다음 쪽을 받는다. 한 번에 한 쪽씩
    받는다. 버튼은 없다. 맨 위에는 "이전 대화를 불러오는 중…"이 있지만 미리 받으므로 보통 보이지 않는다. 받기가
    실패하면 저절로 다시 받지 않고 "이전 대화를 불러오지 못했습니다 · 다시 시도"를 둔다.
  - 보는 곳 지키기: 쪽을 넣기 직전에 화면 맨 위 블록(요청, 답, 도구 줄 하나)과 그 위치를 재고, 넣은 직후 같은
    블록이 같은 자리에 있게 scroll을 그 차이만큼만 옮긴다. 재기·넣기·옮기기는 한 번의 동기 commit(`flushSync`와
    layout effect) 안에서 해서 그사이 그려지는 프레임이 없다. 브라우저가 스스로 scroll을 고정하면(Chrome·Firefox의
    scroll anchoring) 차이가 0이라 아무것도 하지 않고, 고정 기능이 없는 Safari에서는 그 차이를 옮긴다. 그 블록이
    합쳐져 사라졌으면 높이 차이로 옮긴다.
  - 블록 key: 쪽이 위에 붙어도 이미 그린 블록이 그대로 남도록 key를 런타임의 메시지 id(Claude `uuid`, Codex turn
    id)로 만든다. 순서 번호로 만들던 key는 쪽이 붙을 때마다 바뀌어 모든 블록을 다시 만들었다. id가 없는 항목은
    그 쪽의 시작 cursor와 쪽 안 순번으로 만든다. "몇 쪽 위인가"는 블록마다 처음 나온 쪽 번호로 센다. 긴 작업 하나가
    한 묶음(turn)이어도 그 안의 블록 단위로 센다.
  - 답 본문(markdown)은 글이 바뀔 때만 다시 그린다. 대화창은 이력을 읽을 때마다 다시 그려지고, 미리 받은 쪽만큼
    그릴 것이 늘었다.
  - "여기부터 내가 직접 대화 중" 줄은 직접 대화를 시작한 뒤의 말이 모두 받아졌을 때(그 전 요청이 받아졌거나 대화의
    처음까지 받았을 때)만 그린다. 그 전에는 맨 아래에 잘못 그렸다가 쪽이 들어오면 위로 옮겨 가 보는 곳이 30px
    움직였다(WebKit에서 확인).
  - Codex 최신부터 읽기: Codex app-server `thread/turns/list`를 `sortDirection: "desc"`로 읽는다. Codex의 내림차순
    `nextCursor`는 쪽의 마지막(가장 오래된) turn을 빼고 이어지고, `backwardsCursor`는 쪽의 첫 turn부터 다시 읽는다.
    그래서 한 쪽(최신 turn부터 512KB까지)을 읽은 뒤, 그 쪽의 가장 오래된 turn 하나를 따로 다시 읽어(`notLoaded`)
    그 turn부터 앞으로 다시 읽는 cursor(`backwardsCursor`)와 그 앞 쪽을 읽는 cursor(`nextCursor`)를 얻는다. 그사이 새
    turn이 시작돼 turn id가 어긋나면 다시 읽는다(세 번까지).
  - runner 통로의 `history` 답에 `previousCursor`(선택)를 더한다. Codex의 최신부터 읽기 답에만 담는다. Claude의
    offset은 쪽의 시작이 곧 앞 쪽의 끝이라 지금처럼 `nextCursor` 하나로 둘 다 나타낸다.
- 호환:
  - 이 변경으로 Host의 Codex launcher가 바뀌어 업그레이드 때 Host가 재시작된다. 사용자가 받아들였다(돌고 있는
    Codex가 없다).
  - 이전 Host가 띄운 Codex runner는 `latest`를 자기 cursor로 넘겨 Codex가 거부하고, Naru는 AP-D045처럼 앞에서부터
    읽는다. 이전 Naru는 Codex에 최신부터 읽기를 묻지 않으므로 `previousCursor`가 든 답을 받지 않는다.
  - HTTP 계약(`@naru/contracts/naru-agent/v1/history`)은 그대로다. cursor는 불투명한 문자열이고 Codex cursor도
    1,024자 안이다.

## AP-D047. 오케스트레이터가 차례 중이면 작업이 모두 끝나도 일은 끝나지 않았다

- 상태: accepted (2026-10-22). 사용자: "방금 캘린더 오케스트레이터에서 있었던 일 내지 버그?를 naru next 워크트리쪽에서
  조사하고 수정해야할듯". AP-D036의 "작업이 모두 끝나면 완료 확인이 온다"를 좁힌다. AP-D036은 고치지 않는다.
- 배경: 오케스트레이터는 마지막 작업을 병합해 `done`으로 바꾸고, 같은 차례 안에서 다음 작업을 만들 수 있다. 화면은
  작업이 모두 `done`인 순간 일을 "완료" 단계로 그리고 "모든 작업이 끝났습니다 · 완료하기"와 받은함 "완료 확인"을
  띄웠다가, 다음 작업이 생기면 진행 중으로 되돌렸다. 한 프로젝트에서 조사 작업이 `done`이 된 뒤 20초 만에 같은
  지시의 새 작업이 생겨, 그사이 일이 완료로 보였다. 서버의 `job.completed`는 사람만 기록하므로(완료한 일의 이벤트는
  모두 사람 actor) 서버가 일을 닫은 것은 아니고 화면의 판정이었다.
- 결정:
  - 그 일에 다음 작업을 더할 수 있는 오케스트레이터가 차례 중이면 일은 끝나지 않았다. 대상은 일의 프로젝트(목표의
    프로젝트와 작업·위임의 프로젝트)의 정리되지 않은 프로젝트 오케스트레이터와, 전체 목표면 메인 오케스트레이터다.
    차례 중은 상태 `starting`·`active`이거나 runtime이 차례를 보고하는 것(`working`)이다.
  - 그동안 큰 그림은 "계획"이고, "작업 N개 끝남 · 오케스트레이터가 다음 일이 있는지 보는 중입니다"를 보인다.
    [완료하기]와 받은함 "완료 확인"은 그 차례가 끝난 뒤에 온다. 걸린 시간도 그때까지 늘어난다.
  - 판정은 화면(board의 에이전트 상태)에서 한다. API·DB·이벤트는 바뀌지 않는다. 서버의 완료 거부 조건(열린 작업)도
    그대로다.
- 하지 않은 것과 남은 위험:
  - 사람이 병합해 마지막 작업이 끝나면 오케스트레이터가 깨어나기 전 몇 초(깨우기 간격) 동안 완료 확인이 보일 수
    있다. 작업자는 `done`으로 바꿀 수 없으므로 보통은 오케스트레이터 차례 안에서 끝난다.
  - 오케스트레이터가 다른 일로 차례 중이어도 완료 확인은 그 차례가 끝날 때까지 미뤄진다.
  - 사람이 선택지를 고르지 않고 직접 쓴 답은 `chosenOption=null`로 남는다. 고른 선택지가 없다는 뜻이고 답 원문은
    `decision`에 있으므로 의도한 기록이다(AP-D035의 "선택 · …"은 고른 선택지가 답과 다를 때만 보인다).

## AP-D048. 채팅은 답장이고, 확인은 맡긴 일 작업공간 안에서 한다

- 상태: accepted (2026-10-25, 사용자 결정). 사용자: "에이전트하고 대화가 필요할 때 티키타카할수 있는 공간이 없음",
  "선택지 골라도 에이전트가 자동으로 안깨는거 같은 느낌", "각 확인 작업공간을 만들고 거기에 채팅 pane만 가져오는
  느낌이 더 맞지않나", "작업당 작업자랑 리뷰어가 같이 일할수도 있지 않나". AP-D005의 붙잡기 규칙 중 "채팅에
  쓰면 이어받는다"를 바꾸고, AP-D025의 질문 카드와 AP-D028·AP-D043의 맡긴 일 작업공간을 넓힌다. 앞의 결정은
  고치지 않는다.
- 배경(테스트 앱, 2026-10-21~22, 작업자 1명의 질문 7건):
  - 채팅에 쓰면 그 에이전트를 붙잡는다(`hold`, writer `gui`). 붙잡힌 동안 Naru는 그 에이전트를 깨우지 않는다.
  - 질문 카드의 답은 이벤트만 남기고 깨우기에 맡긴다. 그래서 붙잡힌 에이전트는 답을 받지 못했다. 7건 중 4건이
    그랬고, 사람이 채팅을 한 번 더 보내거나(6초~55초 뒤) 붙잡기가 연결 끊김으로 풀릴 때(15분 뒤) 전해졌다.
  - 대화를 주고받으려면 작업자 화면에 하나씩 들어가 붙잡아야 했다. 확인할 터미널·문서는 따로 찾아 열었다.
- 결정:
  - 채팅 = 답장(모든 에이전트):
    - 에이전트 채팅에 쓰는 것은 붙잡지 않는다. 사람의 지시로 원문 기록하고 바로 그 대화에 보낸다. 에이전트는
      이어서 일하고 오케스트레이터의 위임도 계속 받는다.
    - 차례 중에 보내면 runtime의 방식대로 들어간다(Claude는 그 차례 뒤에 줄 서고, Codex는 진행 중 차례에
      합친다).
    - 사람은 붙잡지 않고도 채팅에서 진행 중 차례를 멈출 수 있다.
    - 깨우기는 진행 중 차례에 보내지 않는다. 차례가 끝나면 다시 시도하고, 미룬 시도는 시간당 횟수에 세지 않는다.
  - 붙잡기는 명시적으로만: "끼어들기" 버튼이나 TUI로 바꾸기. 붙잡은 동안 오케스트레이터를 막고 놓으면 돌려주는
    것(K3, AP-D005)은 그대로다. 붙잡은 에이전트의 질문에 답하면 그 답을 사람 차례로 바로 보낸다.
  - 확인 요청: 질문 카드(handoff)를 넓힌다.
    - 어느 맡긴 일의 요청인지 붙인다. 작업자·리뷰어는 속한 일로 정해지고, 오케스트레이터는 일을 지정한다.
    - 체크리스트(참고용, 체크해도 진행하지 않는다), 첨부(공유 터미널, 파일·문서 경로, 미리보기 URL), 선택지.
    - 피드백은 그 에이전트 채팅에 쓴다. 에이전트는 고친 뒤 같은 요청을 새 차수로 갱신한다.
    - 요청은 사람이 [진행]이나 선택지를 고를 때만 닫힌다.
  - 작업공간은 맡긴 일 단위(AP-D043): 그 일의 작업자·리뷰어 채팅과 그 일의 공유 프로세스가 들어가고, 일을 맡기면
    생기고 완료하면 정리된다. 확인 요청은 별도 작업공간이 아니라 그 일의 작업공간 상태다.
    - 세로 목록에 "확인 필요" 표시. 막힌 작업이 있는 요청 먼저, 그다음 오래된 순.
    - 그 작업공간을 열면 요청한 에이전트 채팅이 앞에, 첨부가 옆에 열린다(확인 배치). 같은 일에서 둘이 요청하면
      두 채팅이 나란히 보인다. [진행] 뒤에는 원래 배치로 돌아간다.
    - 일과 무관한 요청은 그 오케스트레이터 Pane에, 메인 오케스트레이터는 관제실에 보인다.
    - 요청이 와도 보던 화면을 바꾸지 않는다. 알림과 표시만 한다.
  - 미리보기 URL은 이번에 링크(새 탭)로 연다. 브라우저 Pane은 다음 범위다.
- 단계: (1) 채팅 = 답장과 붙잡은 에이전트에게 답 전달, (2) 맡긴 일 작업공간(AP-T22 2단계 중 AP-D043 부분),
  (3) 확인 요청 확장(계약·DB·MCP), (4) 확인 배치·세로 목록·휴대폰 화면. Task는 AP-T23.
- 남은 위험:
  - 사람과 오케스트레이터의 메시지가 한 대화에 섞인다. 막아야 하면 사람이 끼어들기를 누른다.
  - (3)은 naru-agent 계약과 DB를 바꾸므로 테스트 앱 반영 때 데이터 마이그레이션 승인과 Host 재시작이 따른다.

## AP-D049. 맡긴 일 작업공간과 작업 위치의 구현 기준

- 상태: accepted (2026-10-25, AP-T23 2단계 구현 기준). AP-D043의 "구현 때 정할 것"과 AP-D048 (2)의 기준이다.
  앞의 결정은 고치지 않는다.
- 소속:
  - 일의 작업자·리뷰어: 그 일 작업의 담당자와 리뷰어, 그 일을 가리키는 에이전트 위임을 받은 에이전트, `spawn_agent`에
    그 일의 작업을 받은 에이전트. 오케스트레이터와 정리된 에이전트는 빠진다. 한 에이전트가 두 일에 속하면 두 작업공간
    모두에 보인다. 일 완료 정리(AP-D036)도 이 소속을 쓴다.
  - 일의 공유 프로세스: 작업이 그 일의 것인 프로세스, 그리고 작업 없이 그 일의 작업자·리뷰어가 띄운 프로세스.
- 맡긴 일 작업공간:
  - `workspace_views.kind = job`, `job_goal_id`. 프로젝트마다 일 하나에 하나이고 이름은 일의 첫 줄이다.
  - 일에 속한 Pane이 처음 생기면 만들고, 일을 완료하면 지운다. 다시 열어 에이전트가 다시 뜨면 다시 생긴다.
  - Naru는 새로 속한 Pane을 더한다. 에이전트는 옆에, 프로세스는 아래에 놓는다. 한 번 넣은 Pane은 기억하고
    (`job_members_json`), 사람이 빼거나 옮겨도 다시 넣지 않는다.
  - 사람은 이름과 배치를 바꿀 수 있고 지우지는 못한다. 일을 완료하면 정리된다.
  - 사람이 만든 작업공간 32개 한도와 따로 32개까지다.
- 작업 위치:
  - `spawn_agent`에 `task_id`(선택)를 더한다. 주면 그 에이전트는 그 작업의 일에 속하고, 그 작업의 worktree가 있으면
    거기서 시작한다(`agent_sessions.work_project_id`). 리뷰어도 같다. worktree가 없으면 프로젝트에서 시작한다.
  - 오케스트레이터가 Naru가 만든 worktree를 `project_id`로 주면 부모 프로젝트의 에이전트로 만들고 그 worktree에서
    시작한다. Pane은 부모 프로젝트에 있다.
  - 작업 위치는 처음 정한 뒤 바꾸지 않는다(Claude 대화 기록이 cwd별로 저장됨). 그 에이전트가 띄운 공유 프로세스도 같은
    위치에서 시작한다. 이미 있는 에이전트는 그대로다.
- 표시: Naru가 만든 worktree는 프로젝트 목록(`/api/project-groups`)에서 빠진다. 새로 만들 때 기본 Pane과 작업공간을
  만들지 않는다. 이미 있는 worktree 프로젝트의 Pane은 그대로 둔다. 지우는 것은 데이터 변경이라 배포 때 따로 묻는다.
- 계약(모두 추가형):
  - naru-agent v1 `AgentSession.taskId`, `workProjectId`. 없으면 null이다.
  - MCP `spawn_agent.task_id`.
  - `WorkspaceView.kind`에 `job`을 더하고 `jobGoalId`를 둔다. `Workspace.views`는 최대 64개다.
  - 이전 화면은 kind `job`을 읽지 못한다. server와 web은 같은 artifact로 함께 올라간다. 열려 있던 탭은 새로 고치면 된다.
- 마이그레이션 v24: `agent_sessions.task_id`, `agent_sessions.work_project_id`, `workspace_views.job_goal_id`,
  `workspace_views.job_members_json`. 모두 null을 허용하는 추가 열이다.
  - 적용 뒤 Naru가 뜨면 열린 일마다 작업공간을 만든다. 기존 Pane과 사람이 만든 작업공간은 바꾸지 않는다.
  - 되돌릴 때는 업그레이드 전 자동 백업을 쓴다.

## AP-D050. 확인 요청 확장의 구현 기준

- 상태: accepted (2026-10-25, AP-T23 3단계 구현 기준). AP-D048의 "확인 요청"을 질문 카드(handoff) 위에 구현한다.
  새 종류를 만들지 않는다. 확인은 지금의 `manual-test`이고, 다른 종류도 같은 필드를 쓸 수 있다.
- 일 연결(`Handoff.jobGoalId`): Naru가 정한다.
  1. 요청에 `job_goal_id`를 주면 그것이다. 그 프로젝트의 일(사람의 목표)이어야 한다.
  2. 주지 않으면 처음 막힌 작업이 속한 일이다.
  3. 그것도 없으면 요청한 에이전트가 시작될 때 받은 작업의 일이다(AP-D049).
  4. 그것도 없으면 그 에이전트가 속한 열린 일이 하나일 때 그 일이다.
  - 오케스트레이터는 1·2만 쓴다. 정해지지 않으면 null이고, 일과 무관한 요청으로 보인다.
- 체크리스트(`payload.checklist`): 사람이 볼 것의 목록이다. 참고용이고 체크해도 아무것도 진행하지 않는다. 체크
  상태는 화면에만 있다.
- 첨부(`payload.attachments`, 8개까지):
  - `process`(공유 프로세스): 같은 프로젝트의 것이어야 한다.
  - `file`·`doc`(경로): 요청한 에이전트의 작업 위치 안의 상대 경로다. 요청할 때 읽을 수 있는지 확인한다.
  - `url`(미리보기): http·https만 받는다. 이번에는 새 탭 링크다.
  - 각 첨부에 짧은 이름을 붙일 수 있다.
- 차수(`Handoff.round`, 처음 1):
  - 피드백은 그 에이전트 채팅에 쓴다(AP-D048). 에이전트는 고친 뒤 `update_handoff`로 같은 요청을 새 내용으로
    바꾸고, 차수가 1 오른다.
  - 요청한 에이전트만, 열린 요청만 바꿀 수 있고 종류는 바꾸지 못한다. 이벤트는 `handoff.updated`다. 사람에게는 새
    요청처럼 알리고, 오케스트레이터는 깨우지 않는다.
- 닫기: 사람이 [진행]을 누르거나 선택지를 고를 때만 닫힌다. [진행]은 답 "진행"이다(`chosenOption` 없음).
  - 체크리스트가 있는 요청에 채팅으로 피드백을 받으면 에이전트는 거두지 않고 고쳐서 차수를 올린다.
  - 결정 질문에 채팅으로 답을 받은 경우는 지금처럼 그 답대로 하고 거둔다(`cancel_handoff`).
- 화면(3단계 범위): 질문 창과 대화 속 질문 카드에 차수, 체크리스트(체크는 화면에만), 첨부, [진행]을 보인다. 첨부
  열기:
  - 프로세스: 그 Pane을 연다.
  - URL: 새 탭으로 연다.
  - 파일·문서: 경로만 보인다. 작업 위치에서 여는 것은 4단계의 확인 배치에서 한다.
- 계약(모두 추가형):
  - naru-agent v1 `HandoffPayload.checklist`·`attachments`, `Handoff.jobGoalId`·`round`·`updatedAt`.
  - 이벤트 `handoff.updated`.
  - MCP: `request_human_handoff`·`propose_design_change`에 `checklist`·`attachments`·`job_goal_id`, 새 도구
    `update_handoff`.
- 마이그레이션 v25: `agent_handoffs.job_goal_id`, `round`(기본 1), `updated_at`. 기존 요청은 차수 1, 일 연결 없음이다.

## AP-D051. 확인 배치·세로 목록·휴대폰 화면의 구현 기준

- 상태: accepted (2026-10-30, AP-T23 4단계 구현 기준). AP-D048의 "작업공간은 맡긴 일 단위"와 AP-D050의 "파일·문서는 4단계의
  확인 배치에서 연다"를 구현한다. 앞의 결정은 고치지 않는다.
- 세로 목록:
  - "맡긴 일" 작업공간 중 열린 확인 요청이 있는 것이 먼저 온다. 순서는 막힌 작업이 있는 요청, 그다음 오래된 요청이다.
    나머지는 원래 순서다. 사람이 만든 작업공간은 그대로다.
  - 그 작업공간에는 Pane 수 대신 "확인 필요"(여럿이면 수)를 보인다.
  - 일과 무관한 요청, 또는 그 일의 작업공간이 이 프로젝트에 없는 요청은 그 에이전트의 개별 Pane 줄에 "확인 필요"를 보인다.
- 확인 배치: 화면에서만 계산하고 저장하지 않는다. 작업공간 자체의 배치는 바꾸지 않으므로, 요청이 닫히면 원래 배치가 그대로
  돌아온다.
  - 맡긴 일 작업공간을 열 때 그 순간 열려 있는 요청을 보인다.
    - 요청한 에이전트 채팅을 앞(왼쪽)에 나란히 둔다. 순서는 목록과 같고 3개까지다.
    - 첨부는 옆에 둔다. 위에는 첨부 자리, 아래에는 첨부한 공유 프로세스 Pane이 온다.
  - 첨부 자리:
    - 파일·문서는 요청한 에이전트의 작업 위치(AP-D049)에서 읽기 전용으로 읽는다. 차수가 오르면 다시 읽는다. 고치는 것은
      Files Pane에서 한다.
    - 미리보기 URL은 새 탭 링크다.
  - 보던 화면을 바꾸지 않는다(AP-D048). 작업공간을 연 뒤 온 요청은 위쪽 줄의 "확인 필요"와 [새 요청 N개 함께 보기]
    또는 [확인 배치로 보기]로만 알린다. [원래 배치]로 작업공간 배치를 볼 수 있다.
  - 보인 요청이 모두 닫히면([진행]이나 선택지) 원래 배치로 돌아간다. 편집 중에는 원래 배치를 보인다.
  - 확인 배치에서는 Pane을 빼거나 나누지 않는다. 크기와 고른 Pane은 저장하지 않는다.
- 관제실: 맡긴 일의 확인 요청 카드는 "대화 보기" 대신 "작업공간에서 보기"로 그 일의 작업공간을 연다.
- 휴대폰과 집중 보기: 칩 순서는 요청한 채팅, "첨부", 프로세스다. 처음에는 첫 요청 채팅을 고른다. 위쪽 줄은 360px에서 두
  줄로 접힌다.
- 계약·DB 변경 없음. server와 web은 같은 artifact로 올라간다.
- 검증 중 함께 고친 것:
  - runtime 채널의 줄 읽기(`lineReader`)가 받은 조각을 하나씩 문자열로 바꿨다. 한 글자가 두 조각에 걸치면 깨졌다(긴 대화
    쪽에서 "���"). UTF-8 decoder로 이어 읽는다. Naru와 runner 양쪽이 같은 코드를 쓴다.
  - 맡긴 일 작업공간에 Naru가 새 Pane을 넣는 사이(AP-D049) 이 기기에서 바꾼 배치(고른 Pane 등)를 저장하면 409가 나고
    "다시 해 주세요" 알림이 떴다. 이제 이 기기의 변경을 새 저장 위에 한 번 다시 적용해 저장한다. 다시 충돌하면 전처럼
    알린다.
- 남은 위험: 브라우저 Pane은 다음 범위라 미리보기 URL은 새 탭으로 열린다. 확인 배치는 기기마다 화면 상태라 다른 기기에서
  [원래 배치]를 눌러도 이 기기에는 영향이 없다.

## AP-D052. 맡긴 일은 결과 보고로 사람이 확인하고 끝낸다

- 상태: accepted (2026-10-30, 사용자 결정). 사용자: "작업을 지 혼자 해놓고 완료했다고 에이전트 정리를 권유하는 게
  많단말야. 나는 뭐가 바뀌었는지 무슨 과정을 했는지를 읽고 진짜 잘 했는지 확인보고 싶은데", "결과 확인에 내가 그 결과를
  확인할수있는 경로를 줘야지. 내부망에 열어서 주소를 주는게 디폴트고", "그래야 humanintheloop가 될거아냐",
  "에이전트가 권장하는 테스트 흐름, 사용자가 확인해야 할 것을 링크와 함께", "사용자가 결정해야 할 것이 있으면 밑에".
  AP-D036의 완료와 AP-D047의 "끝남" 판단 위에 결과 확인을 더한다. 앞의 결정은 고치지 않는다.
- 배경(테스트 앱, 2026-10-30): 작업 10개에 의존 관계는 1개였다. 커밋·테스트·보고·리뷰 기록은 쌓였지만 작업마다
  흩어져 있었고, 일이 끝나면 "완료 확인" 창이 결과 없이 정리부터 권했다. 흐름 화면은 프로젝트 전체 그래프라 일 하나의
  흐름이 보이지 않았다.
- 결정:
  - 결과 보고(MCP `report_job_result`, core `job.report`): 일의 마지막 작업이 병합되면 프로젝트 오케스트레이터(일이
    프로젝트에 닿지 않으면 메인 오케스트레이터)가 보고한다. Claude가 일을 끝내고 적는 순서와 같다.
    - 요약.
    - 확인할 곳(필수).
    - 권하는 테스트 순서: 단계마다 할 일, 링크, 기대 결과.
    - 결정할 것: 선택지와 추천.
    - 바뀐 것, 에이전트가 확인한 것, 참고·남은 위험.
  - 확인할 곳의 기본은 내부망에 띄운 병합본이다.
    - 오케스트레이터가 공유 프로세스로 0.0.0.0에 띄우고 `process_id`와 `path`를 준다.
    - Naru가 이 컴퓨터의 사설 IPv4(RFC 1918)와 그 프로세스의 포트로 주소를 만들고, 열리는지 확인한 뒤에만 보고를
      기록한다. localhost 주소와 열리지 않는 주소는 거절한다.
    - 공인 주소에 열거나 포트를 포워딩하지 않는다. 브라우저로 볼 것이 아니면 실행할 명령이나 열어 볼 파일을 준다.
  - 보고의 결정할 것은 그 일의 product-decision 질문이 된다. 지금의 답 경로를 그대로 쓰고, 관제실에 따로 쌓이지 않고
    결과 안에서 답한다. 알림도 보고 하나로 간다.
  - 일의 작업이 모두 끝났는데 이번 라운드의 보고가 없으면 Naru가 라운드마다 한 번 `job.report_requested`로
    오케스트레이터를 깨운다. 오케스트레이터의 차례가 끝나고 90초 뒤다. 사람도 결과 화면에서 다시 요청할 수 있다.
  - 결과 확인:
    - 관제실의 "결과 확인"은 보고가 있을 때만 생긴다. 보고 전에는 맡긴 일 카드가 "결과 보고를 기다립니다"와
      [기록 보기]를 보인다.
    - 결과 화면 순서: 결과 보고, 행동, 작업별 기록, 진행 과정.
    - [고칠 점 보내기]: 고른 결정과 함께 그 일을 잇는 사람 지시로 보내고 다음 라운드를 연다. 열린 일에서도 된다.
    - [잘 됐음, 완료]: 고르지 않은 결정은 추천대로 전한다. 그다음 완료 창에서 정리할 에이전트와 미리보기 서버를 고른다.
      정리는 완료 뒤의 선택이다.
  - 흐름 화면은 기본으로 맡긴 일 하나를 위에서 아래로 보인다. 순서는 맡김, 계획, 단계, 결과다. 단계는 의존 관계를
    먼저 따르고, 시간이 겹친 작업을 "동시에"로 묶는다. 작업마다 확인 요청 차수와 내 답, 리뷰, 끝남을 붙인다. 전체
    그래프는 [작업 그래프]로 남는다.
  - 지침: 결과 보고 전에는 일이 끝났다고 하거나 정리를 권하지 않는다. 미리보기는 완료나 새 버전까지 켜 둔다.
- 계약(모두 추가형):
  - naru-agent v1:
    - `JobReport`, `JobReportCheck`, `JobTestStep`.
    - 명령 `job.report`: 메인·프로젝트 오케스트레이터.
    - 이벤트 `job.reported`, `job.report_requested`, `job.follow_up`. 앞의 것과 마지막 것은 오케스트레이터를 깨우지
      않는다.
    - `FollowUpJobRequest`.
  - HTTP:
    - `GET /api/agent/jobs/:id/record`
    - `POST /api/agent/jobs/:id/follow-up`
    - `POST /api/agent/jobs/:id/report-request`
    - `GET /api/agent/jobs`의 일에 `report`, `reportRequestedAt`.
  - 푸시: `PushJobReportPayload`(`type: "job-report"`). 이전 서비스 워커는 모르는 종류를 무시한다. server와 web은 같은
    artifact로 올라간다.
- 마이그레이션 v26: `agent_job_reports` 새 표. 기존 행은 바뀌지 않는다. 되돌릴 때는 업그레이드 전 자동 백업을 쓴다.
- 남은 위험:
  - 사설 IPv4가 여럿이면(유선·Wi-Fi·VM 브리지) 유선·Wi-Fi를 먼저 고른다. 사람 기기와 다른 망이면 주소가 열리지 않을 수
    있다.
  - 실제 Claude가 지침대로 내부망에 띄우고 보고하는지는 테스트 앱에서 확인해야 한다.

## AP-D053. 확인할 곳은 오케스트레이터가 고른다, 기본은 내부망

- 상태: accepted (2026-10-30, 사용자 결정). AP-D052의 "확인할 곳은 내부망만, localhost 주소는 거절"을 대신한다. 다른
  내용은 그대로다.
  - 사용자: "내부망으로 한정지어두면 유동적이지가 못할거같은데. 이건 오케스트레이터가 알아서 판단하게 하는게 낫지 않아?
    기본값은 내부망, 프로젝트 성격에 따라 localhost 전용이나 0.0.0.0 혹은 tailscale 등은 예외적으로 가능하다고."
- 결정:
  - 기본은 그대로 내부망이다. 0.0.0.0에 bind한 공유 프로세스를 띄우면 Naru가 사설 IPv4와 그 포트로 주소를 만든다.
  - 오케스트레이터는 프로젝트 성격에 따라 다른 곳을 고르고, `note`에 이유를 쓴다.
    - `open_on: "localhost"`: 이 컴퓨터에서만 열 것일 때다(관리자 화면, 실제 데이터, localhost에만 bind하는 도구).
      주소는 127.0.0.1이다.
    - `open_on: "tailscale"`: 내부망 밖에서 확인할 때다. 주소는 이 컴퓨터의 tailnet IPv4(100.64.0.0/10)다.
    - `url`: 다른 곳에 띄운 주소다. localhost도 받는다.
    - 0.0.0.0은 bind 주소다. 내부망과 tailnet 양쪽에서 열린다.
  - 어느 경우든 Naru는 주소가 열리는지 확인한 뒤에 기록한다.
  - Naru는 주소를 보고 누가 열 수 있는지(`reach`)를 기록한다. 값은 lan, local, tailnet, other다.
  - 결과 화면은 주소 옆에 "내부망", "이 컴퓨터에서만", "Tailscale 기기에서", "외부 주소" 중 하나와 이유를 보인다.
  - Naru가 공인 주소에 열거나 포트를 포워딩하지는 않는다. 외부 주소는 이미 띄운 것을 가리킬 뿐이다.
- 계약: AP-D052의 `JobReportCheck`에 `reach`(주소가 있는 경우)와 `note`를 더한다. MCP `report_job_result.check`에는
  `open_on`과 `note`를 더한다. 아직 테스트 앱에 올리지 않은 계약이라 같은 v26에 담는다.

## AP-D054. 브라우저 Pane은 Gateway 미리보기 출입구로 이 컴퓨터의 서버만 연다

- 상태: accepted (2026-12-06, 사용자 결정). `docs/TASKS.md` T37의 첫 범위다. Gateway 계약은 Private Ingress PI-D021,
  배포 계약은 Workstation WV0-D017이다.
  - 사용자: "2번 방향이 맞는거같아."(Gateway에 미리보기용 HTTPS 포트를 더 열어 iframe으로 넣는 방식)
  - 사용자: "고려할게 많아지네. 후속 작업으로 두고 일단 localhost 전용으로 먼저 개발하자"(외부 사이트)
  - 사용자: "일단 4개로 시작하고, 실운영때는 프로젝트가 다양하다보니 50개 정도까진 넉넉하게 들려둬야 할듯."(자리 수)
- 배경:
  - Naru 화면은 HTTPS이고 확인할 곳(AP-D053)은 `http://이 컴퓨터의 주소:포트`다. 브라우저는 HTTPS 화면 안의 HTTP
    iframe을 막으므로 지금은 새 탭으로만 연다.
  - Naru의 경로 아래로 중계하면 개발 서버의 루트 기준 주소가 깨지고, 그 페이지가 Naru와 같은 출처가 되어 Pane의
    shell 권한에 닿는다.
  - 이 컴퓨터에서 브라우저를 띄워 화면을 중계하는 방식(1번)도 재 봤다. 사용자는 2번을 골랐다.
- 결정:
  - 방식: Gateway가 같은 주소에 미리보기용 HTTPS 포트를 열고, Naru가 그 포트로 온 요청을 이 컴퓨터의 서버로
    중계한다. 브라우저 Pane은 그 포트를 iframe으로 본다. 중계가 이 컴퓨터에서 나가므로 localhost에만 bind한 서버도
    다른 기기의 Pane에서 열린다.
  - 열 수 있는 대상: `http` 주소이고 host가 `localhost`, `127.0.0.1`, `[::1]` 또는 이 컴퓨터의 network interface에
    지금 붙어 있는 IPv4인 것만이다. Naru 자신의 포트는 거절한다. 그 밖(외부 사이트, 내부망의 다른 기기, HTTPS 로컬
    서버)은 Pane에 넣지 않고 지금처럼 새 탭 링크를 준다.
  - 외부 사이트는 후속 작업이다. 공개 사이트 24곳을 Chromium 151에서 재 보니 10곳만 iframe을 허용했고, 미리 가려
    내려면 Naru가 외부로 요청을 보내야 한다.
  - 자리: 미리보기 포트 하나가 대상 출처(host와 port) 하나를 맡는다. 같은 대상을 여는 Pane은 같은 자리를 쓴다.
    - 화면이 자리를 임대하고 보는 동안 갱신한다. 빈 자리가 없으면 임대가 끝난 자리 중 가장 오래된 것을 쓴다. 모두
      임대 중이면 "미리보기 자리가 모두 사용 중"으로 거절한다.
    - 자리를 다른 대상에 내줄 때마다 binding을 새로 만든다. Gateway가 서명해 전달한 binding이 지금 것과 다르면
      중계하지 않고 다시 열라는 안내를 낸다(generation fencing). Pane이 보이는 주소와 다른 서버를 보여 주지 않는다.
    - 자리 수는 설치가 정한다. 4개로 시작하고, 프로젝트가 많은 운영에서는 50개 안팎까지 연다. 상한은 Naru 하나에
      64개다. Gateway에서 listener 50개를 재 보니 시작에 45ms, 메모리 약 27MB가 더 들었다(개당 0.5MB).
  - 격리: iframe은 `credentialless`와 `sandbox="allow-scripts allow-same-origin allow-forms"`로 연다.
    - 측정(Chromium 151): 같은 host의 다른 포트로 여는 일반 iframe에는 Naru 로그인 cookie가 그대로 전달되고
      미리보기 페이지의 cookie가 Naru 쪽 cookie 통에 섞였다. `credentialless` iframe에서는 둘 다 일어나지 않았다.
      그래서 격리 없는 iframe은 쓰지 않는다. 한계는 사용자에게 설명했다(2026-12-06).
    - `credentialless`를 지원하지 않는 브라우저(Safari, Firefox)에서는 Pane에 넣지 않고 이유와 새 탭 링크를 보인다.
    - popup, download, clipboard, camera·microphone·geolocation, 최상위 화면 이동은 허용하지 않는다.
  - 중계: 요청의 Host·Origin·Referer를 대상 주소로 바꾼다. Gateway assertion과 예약 identity header는 대상에 넘기지
    않는다. 응답에서 대상 출처로 가는 `Location`은 미리보기 출처 기준으로, `Set-Cookie`의 `Domain`은 뺀다. 본문은
    바꾸지 않는다. WebSocket은 subprotocol을 그대로 전달한다(HMR).
  - 화면: 새 Pane kind `browser`. 주소 줄, 새로 고침, 새 탭으로 열기가 있다. 주소 줄에는 `localhost:5173`이나 포트
    번호만 넣어도 된다.
  - 확인하는 자리: 확인 배치의 첨부 자리와 결과 확인의 "확인할 곳"은 `http` 주소에 [여기서 보기]를 두고 같은
    미리보기를 그 자리에 연다. 새 탭 링크는 그대로 둔다. 같은 주소를 여는 곳들은 자리 하나를 같이 쓴다.
  - 쓸 수 없는 설치: gateway-managed가 아니거나 미리보기 출처가 설정되지 않은 Naru는 Pane을 만들 수 있지만 그 안에
    열지 않고 이유와 새 탭 링크를 보인다.
  - 구현 기준:
    - 임대는 120초이고 화면이 보이는 동안 40초마다 갱신한다. 받은 자리나 binding이 달라지면 새 ticket으로 다시 연다.
    - Naru 화면의 CSP에는 설정된 미리보기 출처만 `frame-src`로 더한다. 중계한 응답에는 Naru의 화면 정책 header를
      붙이지 않고, 대상의 `Strict-Transport-Security`는 뺀다(hostname이 Naru의 것이다).
    - 미리보기 principal은 Naru API와 다른 replay 저장소로 검증한다. 개발 서버 페이지 하나가 요청 수백 개를 내도
      Naru API의 인증이 밀리지 않는다. 중계한 요청은 요청 로그에 남기지 않는다.
- 알려진 한계:
  - 주소 줄은 Pane이 연 주소만 안다. 다른 출처라 프레임 안의 이동을 읽을 수 없다. 뒤로·앞으로는 없다.
  - Naru 화면을 새로 고치면 미리보기 안의 로그인과 저장 상태가 초기화된다(격리 저장소가 화면마다 임시다).
  - 미리보기끼리는 같은 host라 cookie를 공유한다. 로컬 개발에서 localhost 포트끼리 공유하는 것과 같다.
  - 페이지가 `http://` 절대 주소를 직접 부르면 그 요청은 브라우저가 막는다.
  - Gateway 상한을 따른다: 요청 본문 512 KiB(기본), header 16 KiB, 응답이 30초 동안 멈추면 끊김, WebSocket 4 MiB.
- 계약:
  - `PaneKind`에 `browser`를 더한다. `PaneViewState`에 선택 필드 `browserUrl`을 더한다. Pane 생성 요청은
    `{ kind: "browser", url? }`다. DB v27이 `panes.kind` CHECK에 `browser`를 더한다.
  - `POST /api/previews` `{ url }`이 대상을 검사하고 자리를 임대해 `{ origin, binding, path, url, leaseSeconds }`를
    준다. 화면은 Gateway에서 ticket을 받아(PI-D021) iframe을 연다. 오류 code는 `PREVIEW_UNAVAILABLE`,
    `PREVIEW_TARGET_INVALID`, `PREVIEW_BUSY`다.
  - `GET /api/session`의 `capabilities.browserPreview`: 미리보기 출처가 설정된 Naru만 `true`를 준다. 없는 Naru의
    응답은 이전과 같다.
  - Naru 환경 `NARU_PREVIEW_ORIGINS`: gateway-managed에서만, Naru의 Origin과 hostname이 같고 port가 다른 exact
    HTTPS Origin 목록(최대 64개). 없으면 미리보기를 쓰지 않는다.
  - 미리보기 요청은 Naru의 `/_gateway/preview/*`로만 들어오고, principal의 `origin`이 설정된 미리보기 출처일 때만
    중계한다. Naru의 다른 경로는 그 principal을 거부한다.

## AP-D055. 2026-12 재기획: 목표 둘, MVP, 사람 차례 묶기

- 상태: accepted (2026-12-06, 사용자 결정). 논의 기록은 [REPLAN.md](REPLAN.md)다. REPLAN §3을 이 결정부터
  AP-D060까지 옮겼다. §4는 AP-D061\~D068, 2단계 구현 기준은 AP-D069다. 2026-12-07의 결정은 이 결정의 새 테스트
  앱과 AP-D070\~D072다.
- 배경: 2026-10-30에 AP-T23 4단계와 AP-T24를 테스트 앱에 올린 뒤 사용자는 테스트 앱을 쓰지 않았다. 다음 세
  가지가 막았다(REPLAN §1).
  - 맡긴 뒤 오케스트레이터가 받았는지 모른다.
  - 일한 에이전트의 보고를 직접 받지 못한다.
  - 위임문에 사족이 붙는다. 사람 지시는 평균 25\~38자, 위임은 평균 1,200\~1,560자였다.
- 결정:
  - 목표는 둘이다. 단기는 제출 범위를 완성하는 것이고, 장기는 원래 구상한 오케스트레이션이다.
  - MVP는 REPLAN §7의 1~4단계다.
    1. 확정과 등록
    2. 테스트를 막던 세 가지
    3. 부품과 제출 범위의 빈칸
    4. 테스트 앱에서 실제 일로 써 보기
  - 날짜 때문에 범위를 줄이지 않는다(REPLAN §3.7).
  - 사람이 해야 하는 일(승인, 직접 써 보기, 평가)은 모아서 한 번에 요청한다(REPLAN §3.7). 테스트 앱 반영은
    4단계에서 한 번 요청한다.
  - MVP는 naru-next가 아니라 새 테스트 앱에 올린다(2026-12-07, 사용자: "naru-next 말고 새 앱에 올리는걸로 하자").
    naru-next와 그 기록은 그대로 둔다.
  - AP-T25 5단계(브라우저 Pane의 운영 반영)는 `upgrade/orchestration`에서 따로 진행한다(2026-12-07).
  - 시안 판을 MVP에 넣는다(REPLAN §3.8). 제출 범위가 요구하는 산출물 버전과 대안 비교를 시안 판 위에서 채운다
    (AP-D067).
- 앞의 결정은 고치지 않는다. 대체하는 부분은 각 결정에 적는다.

## AP-D056. 맡긴 일 하나가 대화 하나다

- 상태: accepted (2026-12-06, 사용자 결정, REPLAN §3.1).
- 배경: 관제실 입력창은 보낸 뒤 "맡겼습니다"만 보인다. 기록했다는 뜻일 뿐이다. 오케스트레이터가 읽었는지, 어떻게
  이해했는지는 대화를 따로 열어야 보인다.
- 결정:
  - 맡긴 일 하나가 대화 하나다.
  - 받았음, 이해한 내용, 계획, 진행, 결과 보고가 모두 그 대화의 메시지로 온다.
  - 확인할 곳과 결정할 것은 그 메시지 안의 버튼이다.
- 앞 결정과의 관계:
  - 확인 요청(AP-D050)과 결과 보고·결과 확인(AP-D052)의 내용은 남는다. 보이는 곳이 양식과 카드에서 그 일의 대화
    메시지로 바뀐다(REPLAN §5 "보고: 양식 대신 메시지").
  - AP-D026의 "이 일의 이야기"를 이 대화가 맡는다.
- 구현 기준: AP-D069(제안).

## AP-D057. 오케스트레이터는 일 전체를, 작업자는 자기 조각을 말한다

- 상태: accepted (2026-12-06, 사용자 결정, REPLAN §3.2·§3.3).
- 배경: 확인 요청과 결과 보고는 오케스트레이터가 다시 요약한 양식으로 왔다. 사용자는 Naru Pane에서 에이전트와 직접
  대화할 때만큼 만족스럽지 않았다.
- 결정:
  - 작업자의 보고와 질문은 원문 그대로 사람에게 간다.
  - 오케스트레이터는 그것을 다시 요약하지 않고 연결만 한다. 일 전체(받았음, 계획, 진행, 결과)는 오케스트레이터가
    말한다.
  - 조각 확인은 리뷰를 통과한 뒤 사람에게 간다.
  - 디자인 시안처럼 취향을 고르는 것은 리뷰 전에 바로 보인다.
- 구현 기준: AP-D069(제안).

## AP-D058. 메인 오케스트레이터를 없앤다

- 상태: accepted (2026-12-06, 사용자 결정, REPLAN §3.4).
- 배경: 실제 작업에서 오케스트레이터는 사람이었다. 프로젝트를 고르고 대화 사이를 오간 것도 사람이다(REPLAN §2.1).
  관제실 입력창이 메인 오케스트레이터를 거치면서 받았는지가 보이지 않았다(AP-D056).
- 결정:
  - 프로젝트는 사람이 고른다.
  - 프로젝트끼리는 각 프로젝트 오케스트레이터가 직접 부탁한다. 받은 쪽도 계획 먼저(AP-D027)를 거친다.
  - 전체 현황은 관제실 화면이 보인다.
- 대체하는 것:
  - AP-D022의 관제실 입력창이 메인 오케스트레이터에게 맡기던 경로.
  - AP-D037의 메인 오케스트레이터 부분. "프로젝트 오케스트레이터는 하나"(AP-D037·D038)는 남는다.
  - AP-D052의 "일이 프로젝트에 닿지 않으면 메인 오케스트레이터가 보고한다". 모든 일은 프로젝트에 닿는다.
  - 지침의 "Role: main orchestrator".
- 호환과 migration(구현 Task에서 확정한다):
  - 계약의 역할 값 `main-orchestrator`는 이전 기록을 읽으려고 남긴다. 새로 만들지는 않는다.
  - 전역 지시(`global`)는 모든 에이전트가 따르는 규칙으로만 남는다. 지금도 메인이 아닌 에이전트에게는 규칙이다.
  - MVP는 새 테스트 앱에 올리므로(AP-D055) naru-next의 메인 오케스트레이터와 기록은 옮기지 않는다. 메인
    오케스트레이터가 있는 이전 DB도 열려야 한다(위의 역할 값).
- 프로젝트끼리 부탁할 때 사람에게 어떻게 보이고 어디서 승인하나(REPLAN §6)는 AP-D071에서 정했다.

## AP-D059. 방향 회의는 사람의 자기 Pane에서 한다

- 상태: accepted (2026-12-06, 사용자 결정, REPLAN §3.5).
- 결정:
  - 방향 회의는 사람의 자기 Pane에서 한다.
  - 거기서 합의한 내용을 "이대로 맡기기"로 넘긴다. 넘긴 일은 AP-D056의 대화 하나가 된다.
  - 결과를 그 Pane으로 읽어 와 이어서 의논한다.
- 다음 두 열린 질문(REPLAN §6)은 AP-D071에서 정했다.
  - 사람의 자기 Pane이 쓸 Naru 도구(맡기기, 결과 읽기, 대화 지도)의 권한과 원문 기록 방식
  - 맡긴 오케스트레이터가 사람이 직접 연 대화의 변경을 어떻게 아나(calendar의 낡은 보고, 학술제 연구 저장소 교체)

## AP-D060. 위임문에는 사람 원문, 프로젝트 규칙, 받는 쪽이 모르는 조율만 담는다

- 상태: accepted (2026-12-06, 사용자 결정, REPLAN §3.6).
- 배경: 테스트 앱의 위임문은 사람 말보다 99~150배 길었다. blog의 위임문은 18자에서 1,778자로 불었다. 작업자가
  프로젝트 규칙과 Naru 지침으로 이미 받는 내용("비밀값을 적지 않는다" 등)이 되풀이됐다.
- 결정:
  - 위임문에는 사람 원문, 프로젝트 규칙, 받는 쪽이 스스로 알 수 없는 조율(역할 나눔, 의존, 받는 쪽이 찾을 수 없는
    조건)만 담는다.
  - 늘 붙이던 안전·절차 문장("사용자 개입 없이 push하지 않는다" 등)은 뺀다.
  - 받는 쪽이 이미 불러오는 규칙(AGENTS.md, CLAUDE.md, Naru 지침)은 되풀이하지 않는다.
  - Naru 지침(`naru-orchestration`)과 MCP 도구 설명도 같은 기준으로 정리한다.
- 지키는 것: 사람 원문은 지금처럼 `origin_user_instruction_id`로 원문 그대로 간다(AP-D002). blog에서 "전환 효과가
  끊기는 버그를 고치라"는 말에 효과 자체를 없앤 결과가 리뷰를 통과했고, 사람의 말을 리뷰 기준에 넣고 나서야
  고쳐졌다(REPLAN §2.2). 사람 원문을 줄이는 것이 아니라 사족을 뺀다.

## AP-D061. 역할 대신 부품

- 상태: direction-approved (2026-12-07, AP-D072). 원문은 REPLAN §4.1이다.
- 배경: 실제 작업에서 역할은 미리 정하지 않고 첫 문장으로 그때그때 줬다("넌 배포 준비 해줘", "너는 전체 총괄",
  REPLAN §2.1). 에이전트가 만능이어도 대화 하나는 한 줄기 주의력이고 한 맥락이다.
- 제안:
  - 에이전트를 나누는 이유는 페르소나가 아니라 다음 여섯 가지다.
    - 동시 진행
    - 서로 모르는 독립 시안
    - 만든 과정을 모르는 새 눈의 리뷰
    - 깨끗한 맥락
    - worktree·포트의 물리적 분리
    - 모델 차이
  - 역할은 무엇을 보고, 결과가 어디로 가느냐로 정의한다. 지침의 페르소나 문장은 걷어 낸다.
  - 일하는 방식(시안, 써 보기, 사람 손, 맡기기의 네 고리, REPLAN §2.2)은 Naru가 정하지 않는다. Naru는 어떤 고리든
    올라탈 수 있는 부품 다섯(AP-D062~D066)을 준다.
  - 원래 구상한 오케스트레이터는 체계의 중심에서 다섯 번째 부품 자리로 옮겨 간다.
- 확정하면: AP-T27 3단계의 지침 정리에 페르소나 제거가 들어간다.

## AP-D062. 부품 1: 늘 켜진 미리보기

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.1 부품 1). 제출 범위 F2, F3.
- 없애는 마찰: 미리보기 주소와 서버를 다시 달라는 요청(20번 넘게), 낡은 것 보기(10번 넘게).
- 제안:
  - 작업 자리마다 이름 붙은 주소 하나
  - 재시작해도 유지한다.
  - 띄운 커밋을 표시한다.
  - 폰과 브라우저 Pane(AP-D054)에서 같은 주소로 연다.
- 지금 Naru: 부분. 공유 프로세스와 확인할 곳(AP-D053)의 새 탭 링크가 있다. 브라우저 Pane은 AP-T25 5단계로 운영에
  올리는 중이다(2026-12-07).

## AP-D063. 부품 2: 시안 판

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.1 부품 2, §4.2). 제출 범위 F1, T2, T4, T6(AP-D067).
- 없애는 마찰: 돌아갈 판이 없었다(5개 중 5개, "첫번째께 젤 나았던거… 되돌려봐"). 비교. 페이지 작업은 5개 중 4개가
  첫 시안을 통째로 버렸다.
- 제안:
  - 미리보기를 여러 개 띄우는 것도, 별도 Pane 종류도 아니다. 미리보기 Pane 하나에 판 줄이 붙는다. 평소에는 최신 판
    하나만 보인다. 그림은 REPLAN §4.2다.
  - 판을 쌓는 때:
    - 에이전트가 그 작업 자리의 파일을 바꾸고 차례를 마치면 판이 하나 쌓인다.
    - 판은 작업 자리 브랜치를 건드리지 않는 숨은 git ref와 화면 사진으로 남긴다.
    - 사람은 판에 별표를 달 수 있다.
  - 사람이 할 수 있는 것:
    - 판 줄의 사진을 보며 앞 판을 고른다.
    - 고른 판을 띄워 본다. 그 판의 임시 checkout에서 미리보기를 잠시 띄운다.
    - 두 판을 골라 나란히 본다.
    - "이 판으로 되돌리기"를 누른다. 고른 판의 내용이 새 판으로 쌓이고, 앞의 판은 지우지 않는다.
- 옛 판을 늘 살아 있는 미리보기로 띄울지, 사진으로 보다가 필요할 때만 띄울지(REPLAN §6)는 AP-D072에서 정했다.
  지금은 사진으로 보인다.

## AP-D064. 부품 3: 대화 지도

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.1 부품 3). 제출 범위 F5.
- 없애는 마찰: 사람이 대화 사이를 전해 줬다("이 세션 이름이 뭐에요", "브랜치가 어디지", 10번 넘게). 작업 자리 충돌,
  낡은 보고.
- 제안:
  - 대화마다 이름, 한 줄 역할, 작업 자리, 미리보기, 상태를 보인다.
  - 사람이 Naru Pane에서 직접 연 대화도 넣는다.
  - 대화끼리 이름으로 말을 건다.
- 지금 Naru: 부분. 관제실은 관리형 에이전트만 보인다.
- 이름: AP-D070(accepted, 2026-12-07). 사람이 직접 연 대화도 같은 규칙으로 이름을 받는다.
- 한 줄 역할(제안): 대화를 만든 쪽이 적는다. 오케스트레이터가 만든 대화는 오케스트레이터가 맡길 때 적는다. 사람이
  연 대화는 그 대화의 에이전트가 첫 지시를 보고 적는다. 사람은 언제든 고칠 수 있다.

## AP-D065. 부품 4: 사람 손 대기열

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.1 부품 4). 제출 범위 F4, T9.
- 없애는 마찰: 사람 손 고리의 기다림과 끊김. 사람 손이 필요한 터미널이 재시작에 끊겼다(4번). 배포 도구 세 대화는
  사람이 순서표를 들고 "이제 누구 차례지?"를 물었다.
- 제안:
  - 비밀번호, 버튼, 실기기 확인처럼 사람만 할 일을 한 줄로 보인다. 다음 차례가 보인다.
  - 재시작해도 남는다.
- 지금 Naru: 부분. 확인 요청과 terminal-control 요청이 있지만 재시작에 약하다.

## AP-D066. 부품 5: 맡기기는 고를 때만

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.1 부품 5). 제출 범위의 대표 시나리오.
- 없애는 마찰: 위임 부풂, 의도 이탈.
- 제안:
  - 대화 하나를 "총괄"로 올리면 오케스트레이터가 된다.
  - 맡기기는 AP-D056(대화 하나), AP-D057(작업자 원문, 조각 확인), AP-D060(위임문)을 따른다.
  - 지금 Naru에 있다. 테스트를 막던 세 가지를 AP-T27에서 고친다.
- 확정할 때 함께 정할 것: 올린 대화와 "프로젝트 오케스트레이터는 하나"(AP-D037)의 관계. 프로젝트에 오케스트레이터가
  이미 있을 때 올린 대화가 그 자리를 넘겨받는지, 그 일 하나만 맡는지.

## AP-D067. 제출 범위를 시안 판 위에서 채운다: 산출물 버전과 대안 비교

- 상태: direction-approved (2026-12-07, AP-D072. REPLAN §4.3). 제출 범위 F1, T2, T4, T6.
- 지금 Naru: 확인 요청에 차수(AP-D050)는 있지만 산출물 버전은 없다. 대안을 나란히 여는 자리도 없다.
- 제안:
  - 산출물 버전(F1, T6):
    - 확인 요청은 사람이 보는 판을 산출물 버전으로 기록한다. 판은 작업 자리의 커밋(숨은 ref)이다.
    - 사람이 본 판과 답할 때의 판이 다르면 답을 바로 적용하지 않고, 바뀐 내용을 다시 확인하게 한다.
  - 대안 비교(T2, T4의 "화면 선택"):
    - 에이전트가 대안 2~4개를 내면 대안마다 판이 되고, 확인 요청에서 처음부터 나란히 열린다.
    - 고른 대안과 추가 요청을 그 확인 요청에 기록하고, 기다리던 에이전트가 고른 판에서 이어서 만든다.

## AP-D068. 부품은 실제 흐름을 다시 돌려 보고 확정한다

- 상태: direction-approved (2026-12-07, AP-D072). 원문은 REPLAN §4.4다.
- 제안:
  - 머리로 정하지 않는다. REPLAN §2.2의 실제 흐름을 부품 위에서 다시 돌려 보고, 꼼수가 필요한 곳은 부품을 더하고
    아무도 안 쓰는 부품은 뺀다.
  - 이 흐름들이 그대로 인수 시나리오(AP-T33)가 된다.
    - 시안 고리: 시안 하나 → 수정 수십 번 → 앞 판으로 되돌리기를 마찰 없이 다시 한다.
    - 써 보기 고리: 폰에서 같은 주소로 계속 확인한다.
    - 사람 손 고리: 재시작이 끼어도 비밀번호 차례가 남고, 다음 차례가 보인다.
    - 맡기기 고리: blog 같은 일을 맡기고 떠났다가, 대화 하나에서 받았음부터 결과까지 읽는다.
    - 병렬: 대화 여러 개가 서로의 이름, 작업 자리, 미리보기를 알고, 사람이 전해 주지 않아도 된다.
  - 인수 기록은 재현 가능한 가상 이벤트(fake runtime), 실제 모델, 테스트 앱의 실제 사용을 나눠 적는다. 제출 범위도
    둘을 구분해 표시하라고 요구한다.

## AP-D069. 맡긴 일 대화의 구현 기준

- 상태: accepted (2026-12-07, 사용자: "안 a로 가자"). REPLAN에는 없다. AP-D056~D058, D060을 구현하는 기준이고
  AP-T27이 따른다.
- 대화의 실체. 두 안을 견줘 안 A를 골랐다.
  - 안 A(고름): Naru가 저장하는 일의 대화.
    - 맡긴 일(`agent_jobs`, AP-D036)마다 메시지 줄 하나를 둔다. 오케스트레이터와 작업자가 Naru MCP로 사람에게 말을
      올린다. 사람의 말은 지금처럼 그 일의 사람 지시로 원문 기록된다(AP-D002).
    - 말하는 이가 여럿인 대화(AP-D057)를 그대로 담는다. 프로젝트 오케스트레이터는 하나(AP-D037)로 남고 일 여러
      개를 맡는다.
    - 각 메시지에서 말한 에이전트의 Pane으로 갈 수 있다. 전체 맥락은 거기서 읽는다.
  - 안 B: 일마다 오케스트레이터 세션을 하나 두고, 그 런타임 대화를 일의 대화로 쓴다.
    - 직접 대화와 가장 비슷하다.
    - 프로젝트에 오케스트레이터가 일 수만큼 생겨 AP-D037·D038과 이벤트 범위를 일 단위로 다시 짜야 한다.
    - 작업자 원문을 런타임이 원본인 대화에 Naru가 넣어야 해 AP-D002와 부딪힌다.
  - 작업자 차례의 마지막 말을 Naru가 자동으로 옮기는 안은 쓰지 않는다. 런타임이 원본인 대화를 복제하는 것이다
    (AP-D002).
- 입구와 받았음(안 A 기준):
  - 관제실 입력창은 프로젝트를 하나 고르고 보낸다. 보내면 그 일의 대화가 열린다.
  - Naru가 관찰한 사실을 대화에 시스템 줄로 보인다.
    - 기록됨: 사람 지시가 저장됐다.
    - 전달됨: 오케스트레이터가 그 지시의 깨우기로 차례를 시작했다.
    - 읽음: 오케스트레이터의 도구 호출이 그 지시를 돌려줬다.
  - 화면 문구가 아니라 이벤트로 판단한다. 제출 범위 T7도 관찰 가능한 수신을 요구한다.
  - 오케스트레이터의 첫 말은 이해한 내용이다. 계획 먼저(AP-D027)면 계획이 이어진다.
  - 읽음이 오지 않으면 그 상태가 대화에 보이고, 멈춘 일 알아차리기(AP-D034)를 탄다.
- 작업자 원문:
  - 작업자는 직접 대화에서 일을 마칠 때 쓰는 보고 그대로 사람에게 말을 올린다. 질문은 지금처럼 확인 요청이고, 그
    일의 대화에 작업자 이름으로 보인다.
  - 조각 확인(`manual-test`)은 그 작업의 리뷰가 통과할 때까지 사람에게 보이지 않고 기다린다. 취향 고르기(대안 비교,
    디자인 시안)는 바로 보인다. Naru가 확인 요청의 종류로 가른다.
  - 결과 보고(AP-D052)는 오케스트레이터의 메시지가 된다. 확인할 곳과 결정할 것은 그 메시지의 버튼이다. "에이전트가
    확인한 것"은 작업자·리뷰어의 원문 메시지를 연결한다.
- 위임문: `delegate` 도구 설명과 지침이 AP-D060을 말한다. 평가는 저장된 위임 원문으로 사람 말 대비 길이를 잰다.
- 계약(AP-T27 1단계, 2026-12-07, 모두 추가형이다):
  - naru-agent v1:
    - `AgentSession.nameWord`(AP-D070). 없던 이전 응답도 받는다.
    - `JobMessage`, `InstructionReceipt`, `JobReplyRequest`.
    - 명령 `job.message`: 프로젝트 오케스트레이터만.
    - 이벤트 `job.message`: 아무도 깨우지 않는다.
    - 멈춘 일 원인 `not-read`: 사람 말을 프로젝트 오케스트레이터가 읽지 않았다.
  - HTTP:
    - `GET /api/agent/jobs/:id/conversation`, `POST /api/agent/jobs/:id/reply`.
    - `GET /api/agent/jobs`의 일에 `replies`. project 범위 목표는 작업이 없어도 보낸 순간부터 나온다.
    - `POST /api/agent/agents`가 `main-orchestrator`를 403 `AGENT_ROLE_DENIED`로 거절한다(AP-D058). 요청 schema는
      이전과 같아 이전 화면은 이유를 받는다.
  - MCP: `post_job_message`. 에이전트를 받는 자리는 id와 이름(AP-D070)을 함께 받는다.
  - 푸시: `PushStallPayload.cause`에 `not-read`. 이전 서비스 워커는 모르는 원인을 무시해 알림이 오지 않는다. server와
    web은 같은 artifact로 올라간다.
  - DB v28: `agent_sessions.name_word`와 부분 unique index, `agent_job_messages`, `agent_instruction_receipts` 새 표.
    기존 값은 바뀌지 않는다. 되돌릴 때는 업그레이드 전 자동 백업을 쓴다.
- 구현에서 정한 것:
  - 읽음은 오케스트레이터가 이해했다는 뜻이 아니다. 도구가 그 말을 돌려줬다는 사실이다. 이해한 내용은 오케스트레이터의
    메시지로 본다.
  - 멈춘 일 알아차리기는 지난 하루 동안의 사람 말만 본다. 수신 기록이 없던 v28 이전의 말이 멈춘 일로 쏟아지지 않게 한다.
  - 오케스트레이터가 읽고도 메시지를 쓰지 않는 것은 지침으로만 막는다. 대화에는 "읽었습니다. 답을 기다리는 중"이
    보인다.
- 2단계에서 정한 것(AP-T27 2단계, 2026-12-07):
  - 작업자·리뷰어·전문가도 `job.message`를 쓴다. 그 일의 작업을 맡았거나 위임을 받은 에이전트만 그 일에 말한다.
    `job_id`로 받은 위임도 받는다.
  - 조각 확인은 숨겨 두지 않고 거절한다. 작업자·전문가의 `manual-test` 요청은 자기 작업의 correctness와 intent
    리뷰가 모두 통과한 뒤에만 받는다. 그 전에는 이유와 함께 `AGENT_INVALID_STATE`를 돌려준다. 숨겼다가 나중에
    보이면 알림과 받은함 경로가 둘이 되기 때문이다.
  - 취향 고르기는 `product-decision`이다. 시안 몇 개를 선택지로 묻고, 리뷰 전에도 받는다. 오케스트레이터의 확인
    요청은 일 전체를 보는 것이라 붙잡지 않는다.
  - 대화는 그 일의 질문·확인(열린 것은 받은함과 같은 카드와 버튼)과 결과 보고(요약, 확인할 곳, 결정 버튼,
    [결과 확인])를 시간 순서로 함께 보인다. 보고의 결정 질문은 보고 안에만 보인다.
  - 계약(추가형): `GET /api/agent/jobs/:id/conversation`에 `handoffs`, `reports`. 명령 권한 표에 작업자·리뷰어·
    전문가의 `job.message`.

## AP-D070. 대화 이름은 `프로젝트-영단어`이고, 영단어는 목록에서 돌려쓴다

- 상태: accepted (2026-12-07, 사용자 결정). AP-D064의 열린 질문 가운데 이름을 정한다.
  - 사용자: "대화 이름은 목록 만들어두고 거기서 돌려쓰는걸로 하자. 프로젝트-영단어 로 하고, 영단어는 세션마다
    겹치지 않게끔. 그러면 내가 이름에서 프로젝트 바로 알수있고 영단어만 말해도 서로 인식할수 있으니까."
- 배경:
  - 지금 이름은 화면이 그때그때 만든다("blog 오케스트레이터", "작업자 3"). 저장되지 않아 에이전트끼리 이름으로 부를
    수 없고, 번호는 프로젝트마다 겹친다.
  - 실제 작업에서 사람은 "이 세션 이름이 뭐에요"를 물으며 대화 사이를 전해 줬다(REPLAN §2.3).
- 결정:
  - 대화 이름은 `프로젝트-영단어`다(예: `blog-maple`). 이름만 보고 프로젝트를 안다.
  - 영단어는 Naru가 가진 목록에서 고른다. 지금 쓰는 대화끼리는 프로젝트가 달라도 영단어가 겹치지 않는다. 그래서
    영단어만 말해도 사람과 에이전트가 같은 대화를 가리킨다.
  - 대화를 정리하면(AP-D033) 그 영단어는 목록으로 돌아가 다시 쓴다.
- 구현 기준(AP-T27 1단계):
  - Naru가 대화를 만들 때 이름을 정해 저장한다. 화면과 MCP가 같은 이름을 쓴다. MCP는 영단어나 전체 이름으로 대화를
    찾는다.
  - 목록은 말하기 쉽고 서로 헷갈리지 않는 짧은 영단어로, 동시에 쓰는 대화 수보다 넉넉하게 둔다.
  - 역할은 이름에 넣지 않고 이름 옆에 따로 보인다.
  - 이미 있는 대화는 DB migration에서 이름을 받는다.
- 남은 위험: 돌려쓰므로 정리된 대화의 옛 기록과 새 대화가 같은 이름일 수 있다. 기록은 대화 id로 구별하고, 정리된
  대화의 이름에는 정리됐다는 표시를 붙인다.

## AP-D071. 내 Pane의 Naru 도구, 프로젝트끼리 부탁, 사람이 바꾼 것 알기

- 상태: accepted (2026-12-07, 사용자 결정). AP-D058·D059에 남은 REPLAN §6의 열린 질문 셋을 정한다. 사용자는 세 권하는
  안에 모두 "ㅇㅇ"라고 했고, 셋째에 다음을 더했다.
  - 사용자: "커밋뿐만 아니라 깃 status 같은것도 바뀌면 알아내야 하는거 아닌가? 뭔가 새 파일이 생겼거나 하는...?"
- 내 Pane의 Naru 도구:
  - 사람이 직접 연 Pane의 에이전트에게는 맡기기, 결과 읽기, 이름으로 말 걸기 셋만 준다. 병합, 에이전트 멈추기,
    계획·작업 바꾸기 같은 오케스트레이터 도구는 주지 않는다.
  - 기록은 넘기는 글만 한다. Pane의 에이전트가 넘길 글을 먼저 보여 주고, 사람이 확인하면 그 글이 사람 지시로 원문
    저장된다(AP-D002). Pane의 나머지 대화는 저장하지 않는다.
- 프로젝트끼리 부탁:
  - 부탁은 받는 프로젝트에 새 맡긴 일(대화)로 생긴다. 부탁한 일의 대화에는 받은 일로 가는 링크 메시지가 남는다.
  - 따로 승인하지 않는다. 받은 쪽이 계획 먼저(AP-D027)로 낸 계획을 사람이 승인하는 것이 승인이다.
- 사람이 바꾼 것 알기:
  - 열린 일이 있는 프로젝트에서 그 일 밖의 변경을 Naru가 알아챈다. 커밋과 브랜치 이동뿐 아니라 git status의 변화
    (고친 파일, 새 파일, 지운 파일)도 본다. git이 무시하는 파일은 보지 않는다.
  - 보는 곳은 프로젝트 checkout과 사람이 만든 worktree다. Naru가 맡긴 일을 위해 만든 worktree의 변경은 그 일의
    것으로 본다.
  - 변경이 잠잠해진 뒤 한 번 묶어서 그 일의 오케스트레이터를 깨우고, 그 일의 대화에 무엇이 바뀌었는지(커밋, 파일
    수와 경로) 남긴다. 파일 내용은 옮기지 않는다.
  - 배포나 DB처럼 저장소 밖의 변경은 사람 Pane의 에이전트가 이름으로 그 일의 대화에 알린다.
- 남은 위험: 그 일의 에이전트가 프로젝트 checkout에서 직접 일하는 동안에는 누가 바꿨는지 가를 수 없다. 그 checkout은
  그 일의 에이전트가 쓰는 동안 알리지 않는다. 같은 파일을 보는 에이전트가 직접 알게 된다.
- 구현: AP-T28.

## AP-D072. 재기획 부품은 일단 수용하고 구현을 보고 확정한다, 옛 판은 사진으로 보인다

- 상태: accepted (2026-12-07, 사용자 결정).
  - 사용자: "제안 일단 수용할게. 확정은 아니고 일단 구현된걸 봐야할거같음."
  - 사용자: "옛판 질문은 일단 지금은 사진으로 보여주고, 나중에 궁극적으로는 뭐 정적 html로 바꿔서 저장한다던지 할수
    있겠지만 일단은 그건 후속 작업으로 두고 지금은 사진으로 보여주자."
- 결정:
  - AP-D061~D068은 `direction-approved`다. 구현을 따라 만들고, 사용자가 구현을 보고 확정하거나 고친다. 이것은
    AP-D068(실제 흐름을 다시 돌려 보고 확정한다)과 같은 방법이다.
  - AP-D069는 안 A로 확정한다.
  - 시안 판의 옛 판은 사진으로 보인다. 고른 판을 띄워 보는 것(AP-D063)은 그대로다.
- 후속 작업: 옛 판을 정적 HTML 같은 형태로 저장해 서버 없이 띄우기.

## AP-D073. 늘 켜진 미리보기의 구현 기준

- 상태: proposed (2026-12-07). AP-D062(부품 1)를 구현하는 기준이고 AP-T29가 따른다. AP-D072대로 사용자가 구현을 보고
  확정하거나 고친다.
- 배경: 실제 작업에서 미리보기 주소와 서버를 다시 달라는 요청이 20번 넘게 나왔다. 에이전트가 띄울 때마다 포트가 달랐고,
  재시작이나 정리로 서버가 사라졌고, 무엇을 띄웠는지(어느 커밋인지)가 보이지 않았다.
- 기준:
  - 작업 자리는 Naru 프로젝트 하나다(프로젝트 checkout이나 Naru가 만든 worktree). 작업 자리마다 미리보기는 하나다.
  - 포트: Naru가 작업 자리마다 고정 포트를 하나 정한다(기본 43100\~43299에서 비어 있는 것). 새 버전을 띄워도, Naru나
    Host가 재시작해도 같은 포트라서 주소가 그대로다. 그 작업 자리가 Naru에서 빠질 때 포트도 놓는다.
  - 띄우기: MCP `start_preview`에 명령을 주면 Naru가 그 작업 자리의 공유 프로세스로 띄운다. 명령은 `PORT`와
    `HOST=0.0.0.0` 환경을 받아 그 포트에 bind해야 한다. 앞의 미리보기가 떠 있으면 끝내고 새로 띄운다.
  - 이름 붙은 주소: 내부망 주소(AP-D053의 기본)와 고정 포트다. 화면은 `프로젝트-작업자리` 이름과 함께 보이고,
    [여기서 보기]는 브라우저 Pane(AP-D054)으로 연다.
  - 띄운 커밋: 띄울 때의 HEAD를 남긴다. 작업 자리의 지금 HEAD와 다르면 "낡음"으로 보인다.
  - 계속 켜 두기: 그 작업 자리의 프로젝트에 열린 일이 있는 동안, 미리보기 프로세스가 끝나 있으면 Naru가 같은 명령으로
    다시 띄운다(30초마다 확인). 사람이 [끄기]로 끈 미리보기와 일이 모두 완료된 프로젝트의 미리보기는 다시 띄우지
    않는다.
  - 결과 보고(AP-D052)의 확인할 곳은 미리보기의 프로세스를 그대로 가리킨다.
- 구현에서 정한 것(AP-T29):
  - 미리보기 프로세스는 에이전트의 공유 프로세스처럼 프로젝트에 기록하고, worktree이면 그 자리로 `cd`한 뒤 띄운다.
    worktree에 기록하면 일을 완료할 때 worktree가 "쓰는 중"으로 남는다.
  - 셸은 서버와 함께 끝난다(`…; exit`). 그래서 서버가 죽으면 프로세스가 끝난 것으로 보인다.
  - 상태: 켜짐(주소가 응답), 켜는 중(띄운 지 90초 안), 응답 없음, 꺼짐·곧 다시 띄움, 실행 실패, 끔.
  - 띄운 지 60초 안에 끝나기를 세 번 되풀이하면 다시 띄우지 않고 "실행 실패"로 둔다(T10). 마지막 출력은 서버 로그
    터미널에 남고, [다시 띄우기]나 `start_preview`가 다시 시작한다.
  - 깨우기: Naru가 띄운 프로세스(미리보기)가 끝나거나 재시작에 `unknown`이 되어도 오케스트레이터를 깨우지 않는다. Naru가
    스스로 다시 띄우기 때문이다. 다시 띄우기를 멈출 때 한 번 `preview.failed`로 깨운다.
  - 일을 완료하면 병합한 worktree의 미리보기를 먼저 끄고 worktree를 지운다.
  - 화면은 맡긴 일의 대화 위쪽에 그 일의 프로젝트 미리보기를 보인다. 대화 지도(AP-T32)에서도 같은 줄을 쓴다.
- 계약(추가형 예정): DB `agent_previews`, MCP `start_preview`, HTTP `GET /api/agent/previews`,
  `POST /api/agent/previews/:projectId/restart`·`/stop`, 이벤트 `preview.started`·`preview.stopped`.
- 열린 것: 내부망 밖(폰의 셀룰러)에서는 Tailscale 주소나 Gateway 미리보기 출입구가 필요하다. 이번에는 내부망과
  Tailscale 주소(AP-D053)만 보인다.

## AP-D074. 사람 손 대기열의 구현 기준

- 상태: proposed (2026-12-07). AP-D065(부품 4)를 구현하는 기준이고 AP-T30이 따른다. AP-D072대로 사용자가 구현을 보고
  확정하거나 고친다.
- 배경: 배포 도구 세 대화에서 사람이 순서표를 들고 "이제 누구 차례지?"를 물었다. 사람 손이 필요한 터미널이 재시작에
  끊긴 것이 4번이었다.
- 사람 손 일: 열린 요청 중 사람만 할 수 있는 것이다.
  - `terminal-control`(비밀번호, 터미널 입력), `security-or-external`(승인, 대시보드 누르기 같은 바깥 일),
    `manual-test`(실기기, 직접 확인), 에이전트가 멈춰 기다리는 도구 승인.
  - 결정(`product-decision`, `design-deviation`)은 사람 손이 아니라 판단이라 받은함에 그대로 둔다.
- 보이는 곳: 관제실 맨 위 "사람 차례"와, 맡긴 일의 대화 위쪽(그 일의 것만).
- 한 줄:
  - 할 일(요청의 첫 줄), 기다리는 에이전트의 이름, 기다린 시간, [열기].
  - 터미널 요청은 [터미널 열기]로 그 프로세스를 바로 연다.
  - 그 아래 "다음:" 줄은 요청의 재개 조건(`resumeCondition`)이다. 사람이 이것을 하면 누가 무엇을 하는지다.
  - 여럿이면 오래 기다린 것부터 번호를 붙인다.
- 재시작:
  - 요청과 답은 DB에 있어 Naru·Host 재시작에도 남는다.
  - 끊긴 터미널: 요청이 가리키는 프로세스가 끝났거나 상태를 잃었으면 그 줄에 "터미널이 끊겼습니다"와 다시 준비하는
    에이전트를 보인다. 프로세스를 띄운 에이전트는 그 프로세스가 `failed`·`unknown`이 되면 깨어난다(지금은
    오케스트레이터만 깬다). 지침은 열린 요청이 가리키는 프로세스가 끊기면 다시 준비해 같은 요청의 다음 차수
    (`update_handoff`)로 보내게 한다.
  - 답 저장 직후·전달 직후의 재시작(T9): 답은 저장되는 순간 `handoff.resolved`가 되고, 깨우기 cursor는 runtime이 받은
    뒤에만 넘어간다. 그래서 전달 전에 재시작하면 재시작 뒤에 전달되고, 전달 뒤에 재시작하면 다시 보낼 때 앞서
    보냈다(`resent`)가 붙는다. 같은 요청에 두 번 답하면 거절한다.
- 답의 수신 기록(T7): 요청한 에이전트에게 답이 전달된 때와, 그 에이전트가 `get_handoff_status`로 읽은 때를 남긴다.
  사람 말의 수신 기록(AP-D069)과 같은 방식이고, 대화의 그 요청 아래 "내 답" 줄에 보인다.
- 계약(추가형 예정): DB `agent_handoff_receipts`, `JobConversation.handoffReceipts`.
- 구현에서 정한 것(AP-T30):
  - 오케스트레이터가 일을 밝히지 않은 요청은, 그 프로젝트에 열린 일이 하나뿐이면 그 일의 것이다. 둘 이상이면
    지금처럼 어느 일에도 속하지 않는다. 그래야 배포 비밀번호 같은 오케스트레이터의 요청이 그 일의 대화에 보인다.
  - 사람 차례는 받은함과 같은 기록을 읽는다. 따로 저장하지 않아 재시작해도 같다.
  - 끊긴 터미널을 사람이 그 사이에 볼 수도 있고 못 볼 수도 있다. 에이전트가 바로 다시 준비하면 줄은 새 터미널로
    바뀌어 있다.

## AP-D075. 사람이 직접 연 Claude·Codex Pane의 실행에 Naru 도구 셋을 붙인다

- 상태: accepted (2026-12-07, 사용자 결정). AP-D071의 "내 Pane의 Naru 도구"를 실제로 붙일지 물었다. 사람이 이미 쓰는
  방식(자기 Pane의 실행)을 바꾸는 일이라 따로 물었고, 사용자는 "ㅇㅇ"라고 했다.
- 사람이 직접 연 Claude·Codex Pane을 띄울 때 Naru MCP를 붙이고, 도구는 맡기기, 결과 읽기, 이름으로 말 걸기 셋만
  준다.
- 쓰는 도구(맡기기, 이름으로 말 걸기)는 바로 기록하지 않는다. Pane 위에 "넘길 글: … [맡기기] [고치기] [버리기]" 확인
  줄이 뜨고, 사람이 [맡기기]를 눌러야 그 글이 사람 지시로 원문 저장된다(AP-D002).
- 구현: AP-T28 첫째 항목.
- 구현에서 정한 것(2026-12-07):
  - 도구 이름은 `ask_project`(맡기기), `talk_to_agent`(이름으로 말 걸기), `read_results`(결과 읽기)다.
  - 자격은 Pane에 묶이고 Pane이 실행될 때마다 새로 만든다(실행 전 점검에서는 만들지 않는다). Pane이 지워지면 함께
    지워진다.
  - Claude에는 `--mcp-config`로 더하고 `--strict-mcp-config`는 쓰지 않아 사람의 MCP 서버가 남는다. 이 세션에서만
    `mcp__naru` 호출을 묻지 않게 한다. 도구는 제안만 하므로 확인은 Pane 위의 줄에서 한 번이다.
  - Codex에는 `--config mcp_servers.naru.*`로 더한다.
  - 보낸 맡기기에 오케스트레이터가 없으면 그 Pane과 같은 runtime으로 만들어 띄운다. 꺼진 에이전트에게 보낸 말은 그
    에이전트를 다시 띄운다(관제실 맡기기·대화와 같다).

## AP-D076. 시안 판에서 Naru는 판을 기록하고, 되돌리기는 에이전트가 한다

- 상태: accepted (2026-12-07, 사용자 결정). AP-D063의 사람이 할 수 있는 것 중 띄워 보기와 되돌리기를 바꾼다. 사진을
  찍는 방법도 정한다.
  - 사용자: "a. 근데 이거 시안 되돌리기는 naru 가 아니라 에이전트가 할 범위인거 같은데. naru 는 스냅샷이나 기록만
    하고."
- Naru가 하는 것:
  - 판 쌓기: 숨은 git ref와 화면 사진.
  - 별표, 판 줄(사진), 두 판 나란히 보기(사진).
  - 에이전트에게 판 목록과 각 판의 ref를 읽게 한다.
- 에이전트가 하는 것: 앞 판으로 되돌리기와 옛 판을 다시 띄워 보기다.
  - 사람이 대화에서 판을 가리켜 말한다(예: "3번 판으로 돌아가").
  - 에이전트가 그 판의 ref로 작업 자리를 바꾸고, 미리보기를 다시 띄운다.
  - 그 결과가 다음 판으로 쌓이고, 앞 판은 남는다.
  - Naru는 임시 checkout을 만들지 않고 [이 판으로 되돌리기] 버튼도 두지 않는다.
- 사진은 Naru가 찍는다(안 A).
  - 이 Mac에 있는 Chrome을 `playwright-core`로 띄워, 판을 쌓을 때 그 작업 자리의 미리보기 주소를 찍는다.
  - `playwright-core`는 새 운영 의존성이다.
  - Chrome이 없거나 찍지 못하면 그 판은 "사진 없음"으로 보인다.
- 구현: AP-T31. 2단계의 "띄워 보기(임시 checkout)"와 "되돌리기"는 에이전트 지침과 판 목록 도구로 바뀐다.

## AP-D077. 다른 프로젝트에 한 부탁은 원래 일의 일부다

- 상태: accepted (2026-12-07, 사용자 결정). AP-D071의 "프로젝트끼리 부탁"을 바꾼다. 부탁이 받는 프로젝트에 새 맡긴
  일과 링크로 생기던 것을 버린다.
  - 사용자: "2번 방식 괜찮다. 그렇게 한번 해 보자."
- 일의 단위는 그대로 맡긴 일(사람의 목표 하나, AP-D036)이다. 한 일은 여러 프로젝트에 닿을 수 있다.
- 부탁:
  - 프로젝트 오케스트레이터는 다른 프로젝트에 그 일의 목표를 원문으로 인용해 부탁한다(`delegate`, 받는 프로젝트
    범위).
  - 부탁은 그 일의 일부가 된다. 받는 프로젝트가 그 일에 닿은 프로젝트로 붙는다.
  - 받는 프로젝트에 오케스트레이터가 없으면 Naru가 만들어 띄운다. 부탁한 오케스트레이터와 같은 runtime이다.
- 대화:
  - 받은 오케스트레이터는 같은 대화에서 받았음, 이해한 내용, 계획, 자기 몫의 결과를 말한다. 그래서 한 대화에 두
    오케스트레이터가 이름으로 나뉘어 말한다.
  - 부탁 자체도 그 대화에 "누가 어느 프로젝트에 무엇을 부탁했다"로 보인다.
  - 사람의 말은 원래 프로젝트의 오케스트레이터에게 간다. 그 대화에 붙은 다른 프로젝트 오케스트레이터의 이름(단어나
    전체 이름)을 부르면 그쪽으로 간다.
- 결과 보고와 완료는 한 번이다. 원래 프로젝트의 오케스트레이터가 묶어서 보고하고, 사람이 그 일을 완료한다.
- 승인: 받은 쪽도 계획 먼저(AP-D027)를 거친다. 사람이 그 계획을 승인하는 것이 승인이다(AP-D071과 같다).
- 보기: 프로젝트 오케스트레이터는 다른 프로젝트의 이름과 id를 읽을 수 있다(`list_projects`). 내용은 읽지 않는다.
- 구현: AP-T28 둘째 항목.

## AP-D078. 시안 판을 쌓는 구현 기준

- 상태: proposed (2026-12-07). AP-D063과 AP-D076을 구현하는 기준이고 AP-T31이 따른다. AP-D072대로 사용자가 구현을
  보고 확정하거나 고친다.
- 판을 쌓는 곳: 미리보기(AP-D073)가 있는 작업 자리다. 판 줄은 그 미리보기 줄에 붙는다.
- 판을 쌓는 때:
  - 그 작업 자리에서 일하는 에이전트가 차례를 마치면 Naru가 작업 자리를 본다.
  - 마지막 판과 내용(git tree)이 같으면 쌓지 않는다.
  - 다르면 판을 하나 쌓고 번호(1, 2, 3…)를 붙인다.
- 판의 내용은 숨은 git ref다.
  - Naru 전용 임시 index에 작업 자리의 파일을 담는다(추적 파일과 새 파일, `.gitignore`가 빼는 것은 뺀다).
  - 그 tree로 commit을 만들어 `refs/naru/drafts/<작업 자리 id>/<번호>`에 둔다. 부모는 그때의 HEAD다.
  - 작업 자리의 브랜치, index, 파일은 건드리지 않는다. 이 ref는 브랜치가 아니어서 병합과 기본 push에 섞이지 않는다.
- 판의 사진:
  - 판을 쌓을 때 그 작업 자리의 미리보기 주소를 이 Mac의 Chrome으로 찍는다(`playwright-core`, AP-D076).
  - Naru 데이터 디렉터리에 owner-only 파일로 둔다.
  - 미리보기가 응답하지 않거나 Chrome이 없으면 "사진 없음"으로 남긴다.
- 별표: 사람이 판에 별표를 달고 뗀다.
- 에이전트: MCP `list_drafts`가 작업 자리의 판 번호, ref, 별표, 사진 여부를 준다. 사람이 대화에서 판을 가리키면
  에이전트가 그 ref로 되돌리거나 다시 띄운다(AP-D076).
- 계약(추가형 예정): DB `agent_drafts`, MCP `list_drafts`, HTTP `GET /api/agent/drafts`,
  `GET /api/agent/drafts/:id/picture`, `POST /api/agent/drafts/:id/star`, 이벤트 `draft.created`(아무도 깨우지 않는다).

## AP-D079. 산출물 버전과 대안 비교의 구현 기준

- 상태: proposed (2026-12-07). AP-D067(제출 범위 F1, T2, T4, T6)을 구현하는 기준이고 AP-T31 3단계가 따른다. 사용자는
  남은 부품을 계속 만들라고 했다. 만든 시안이 사용자의 판단 근거가 된다("너가 만드는 시안도 나의 판단 근거가 된다").
- 산출물 버전(F1, T6):
  - 에이전트가 요청을 만들거나 다음 차수로 고칠 때, Naru가 그 에이전트의 작업 자리를 판으로 하나 쌓는다. 미리보기가
    없어도 쌓는다. 파일이 같으면 마지막 판을 그대로 쓴다. 그 판이 요청의 버전이다.
  - 화면은 요청에 "확인할 판: N번"과 사진을 보인다. 사람이 답할 때 화면은 사람이 본 판을 함께 보낸다.
  - 사람이 본 판보다 그 요청의 판이나 그 작업 자리의 마지막 판이 새것이면, 답을 적용하지 않고 `AGENT_REVISION_STALE`로
    돌려준다. 화면은 "판이 바뀌었습니다"와 새 판을 보이고 다시 답하게 한다.
  - 판이 없는 요청(git이 아닌 곳, 판 이전의 요청)은 지금처럼 바로 답한다.
- 대안 비교(T2, T4):
  - 에이전트는 대안을 하나씩 만들 때마다 MCP `stack_draft`로 판을 쌓고, 이름을 붙인다(예: "A: 목록형").
  - 결정 요청(`product-decision`)의 선택지에 판 번호를 붙인다(`draft_seq`). 화면은 판이 붙은 선택지를 처음부터 사진으로
    나란히 연다(2~4개).
  - 사람은 하나를 고르고 추가 요청을 적을 수 있다. 고른 선택지, 추가 요청, 본 판이 요청의 답으로 남는다.
  - 기다리던 에이전트는 고른 선택지의 판에서 이어서 만든다(AP-D076처럼 ref로 되살린다).
- 계약(추가형): `Handoff.draftId`, 선택지의 `draftId`, 답의 `seenDraftId`, 판의 `label`, MCP `stack_draft`와 선택지의
  `draft_seq`, 답 요청의 `seenDraftId`. DB v33은 열만 더한다.
- 구현에서 정한 것(AP-T31 3단계, 2026-12-07):
  - 요청의 판과 대안의 판은 요청한 에이전트의 작업 자리 판만 된다. 다른 자리의 판이나 없는 번호는 거절한다.
  - 같은 호출을 다시 보내면(idempotency) 판을 새로 쌓지 않는다.
  - 다음 차수에 판을 쌓지 못하면(git이 아닌 곳) 앞 차수의 판이 그대로 요청의 판이다.
  - 판을 모르는 화면이나 `seenDraftId` 없이 오는 답은 지금처럼 바로 적용한다. 대화 카드의 [진행]과 결과 화면의
    선택지 버튼은 요청의 판을 본 판으로 보내므로, 판이 바뀌었으면 거절되고 결정 창에서 다시 답한다.
  - 거절된 답은 화면에서 지우지 않는다. 같은 창에 새 판의 사진과 "판이 바뀌었습니다"가 뜨고, 같은 답을 다시 보내면 된다.
  - 거절 문구는 서버의 영어 오류 대신 화면이 한국어로 보인다(`AGENT_REVISION_STALE`).

## AP-D080. 대화 지도의 구현 기준

- 상태: proposed (2026-12-07). AP-D064(부품 3, 제출 범위 F5)를 구현하는 기준이고 AP-T32가 따른다. AP-D072대로
  사용자가 구현을 보고 확정한다.
- 자리: 관제실의 "에이전트" 목록을 "대화" 목록으로 바꾼다. 새 화면을 더하지 않는다.
- 대화는 둘이다. Naru 관리형 에이전트와, 사람이 Naru Pane에서 직접 연 Claude·Codex Pane이다.
- 줄마다 보이는 것: 이름(`프로젝트-영단어`), 한 줄 역할, 작업 자리(프로젝트나 worktree와 브랜치), 미리보기 주소, 상태.
- 사람이 연 대화의 이름: AP-D070과 같은 목록에서 고르고, 관리형 에이전트와도 영단어가 겹치지 않는다. Pane이 지워지면
  영단어가 목록으로 돌아간다.
- 한 줄 역할:
  - 관리형: 오케스트레이터가 `spawn_agent`의 `role_line`으로 적는다. 없으면 맡은 작업 제목을 보인다.
  - 사람이 연 대화: 그 대화의 에이전트가 첫 지시를 보고 Pane 도구 `set_my_role`로 적는다.
  - 사람은 지도에서 언제든 고친다.
- 이름으로 말 걸기:
  - 사람이 연 대화에서 관리형으로: 지금처럼 `talk_to_agent`로 보내고, 사람이 Pane 위 줄에서 확인한다(AP-D075).
  - 사람이 연 대화로: 관리형은 MCP `talk_to_pane`으로, 사람이 연 대화는 `talk_to_agent`로 보낸다. 받는 Pane 위에
    "보낸 말" 줄이 뜬다.
  - [입력칸에 넣기]는 `[보낸 이름] 글`을 그 Pane의 입력칸에 붙여 넣기만 하고 Enter는 누르지 않는다. [버리기]도 있다.
    사람의 Pane에 Naru가 스스로 입력하지 않는다.
  - 지도는 받을 말이 있는 대화에 표시한다.
- 에이전트가 보는 지도: 관리형은 MCP `list_conversations`(자기 프로젝트), 사람이 연 대화는 Pane 도구
  `list_conversations`(모든 프로젝트)로 이름, 역할, 작업 자리, 상태를 읽는다.
- AP-D071과 달라지는 것: 사람이 연 Pane의 도구가 셋에서 다섯이 된다. 자기 역할 적기와 지도 읽기를 더한다. 둘 다
  REPLAN §6에서 Pane 도구로 꼽았던 "대화 지도"에 속한다.
- 계약(추가형): `AgentSession.roleLine`, 사람이 연 대화(`PaneConversation`), 보낸 말(`PaneMessage`), MCP
  `spawn_agent.role_line`, `list_conversations`, `talk_to_pane`, Pane 도구 `set_my_role`, `list_conversations`.
  `talk_to_agent`는 사람이 연 대화의 이름도 받는다. DB v34는 표 둘과 열 하나를 더한다.
- 구현에서 정한 것(AP-T32, 2026-12-07):
  - Claude·Codex Pane은 한 번이라도 돈 뒤에야 대화다. 지금 돌고 있거나 이어 갈 대화(session id)가 있어야 한다.
    프로젝트마다 처음 생기는 Codex Pane처럼 시작한 적 없는 Pane은 지도에 없다. 이름은 Naru가 지도를 처음 읽을 때 붙는다.
  - 지도는 사람이 연 대화의 이름 옆에 그 Pane의 제목(작업공간에 보이는 이름, 예: "Main Codex")을 보인다.
  - 사람이 연 대화끼리는 보내는 쪽 확인 없이 받는 Pane 위에 뜬다. 사람의 확인은 받는 쪽 [입력칸에 넣기] 한 번이다.
    관리형에게 가는 말은 지금처럼 보내는 Pane 위에서 확인한다.
  - 넣는 글은 `[보낸 이름] 글`이다. Pane 도구의 MCP 안내가 이 모양과, 그 이름으로 답하라는 것을 알린다.
  - 관리형의 `list_conversations`는 자기 프로젝트(그 worktree 포함)만, 사람이 연 대화의 `list_conversations`는 모든
    프로젝트를 본다. `talk_to_pane`은 같은 프로젝트의 대화에만 간다.
  - 폰 관제실에는 전처럼 이 목록이 없다. 폰에서도 받는 Pane 위의 줄은 보인다.

## AP-D081. 새 화면을 기기마다 고르는 실험으로 붙인다 (시안 C)

- 상태: proposed (2026-12-07). AP-D072처럼 사용자가 실제로 써 보고 확정한다. 확정하기 전에는 옛 화면을 지우지 않는다.
- 왜: 2026-12-07 사용자가 naru-v2를 5분 쓰고 멈췄다. 화면 진단에서 같은 것이 여러 곳에 다른 이름으로 있었다.
  나를 기다리는 것 8곳, 일을 맡기는 입구 6곳, 맡긴 일의 모양 5가지, 에이전트 대화 화면 3가지였다. 시안 A·B·C를 보고
  사용자는 "실시간이 보이니 좋고 말풍선도 만족스럽다", 말투와 섞임을 고친 C는 "이정도면 충분"이라고 했다.
- 고르는 법: 기기마다 고른다(localStorage `naru.screen`). 주소의 `?ui=next`·`?ui=old`가 고르고 기억한다. 옛 화면 위
  [새 화면]과 새 화면 왼쪽 아래 [옛 화면으로]가 오간다. 기본은 옛 화면이다.
- 질문 하나에 자리 하나:
  - 할 게 있나: 왼쪽 목록 맨 위 "나를 기다림" 하나. 각 건을 그 자리에서 끝낸다(허용, 선택지, 직접 답, 계획 시작,
    다시 깨우기). 같은 건은 맡긴 일 대화 안에서도 같은 모양과 같은 버튼이다.
  - 그 일 어떻게 돼 가나: 맡긴 일 하나가 대화 하나다(AP-D056). 사람과 총괄(오케스트레이터)은 말풍선으로 말한다.
    작업자의 말은 말한 자리에 한 줄 기록으로 남고(누르면 전문과 [스레드 열기]), 답한 질문도 "<이름>의 질문에 답함 · …"
    한 줄로 남는다. 아래쪽 작업자 자리는 지금 하는 일, 그 작업자의 질문과 허용, 다른 작업만 보인다. 작업자의 긴
    이야기는 옆의 스레드에서 실시간으로 본다. 총괄이 일하는 동안에는 대화 끝에 총괄의 지금 하는 일 한 줄이 뜬다.
    - 2026-12-07 바꿈: 처음에는 작업자의 말을 대화 줄기에서 빼고 자리에 마지막 말만 두었다(새 말이 오면 그 자리에서
      바뀜). 실제로 써 보니 앞선 말이 사라져 작업 기록이 없어지는 것처럼 보였고, 사용자가 "대화는 작업 기록처럼
      남아야 한다"고 해서 기록 한 줄 + 아래쪽은 지금만으로 바꿨다.
  - 결과는 어디서 보나: 결과 보고는 대화의 말이다. 일의 작업 자리 미리보기가 있으면 머리글에 [미리보기]가 있고,
    대화 옆(폰은 화면 전체, 뒤로 가기)에 열린다. Gateway 미리보기 출입구로 보여서(AP-D054) 폰에서도 열리고, 상태·커밋,
    새로고침·다시 띄우기·서버 로그·끄기와 시안 판이 함께 있다. 결과가 이 컴퓨터의 서버를 가리키면 [미리보기에서 보기]가
    그 자리를 열고, 아니면 [열기]가 주소를 새 탭으로 연다.
    - 2026-12-07 바꿈: 처음에는 [열기]만 있었다. 에이전트가 적은 주소(`127.0.0.1`·내부망 IP)를 그대로 열어 폰과 밖에서는
      열리지 않았고, 사용자가 "미리보기 보여주는 기능은 어디 갔냐"고 물었다. 옛 화면의 미리보기(AP-D073)를 2단계의
      작업 자리로 옮겼다. 터미널과 사람이 연 Pane 대화는 아직 옛 작업공간에서 열린다.
  - 일 끝내기: 사람이 끝낸다(AP-D036, 에이전트는 끝내지 못한다). 이번 라운드에 무언가 돌아왔고(결과 보고, 움직인 작업,
    또는 사람에게 묻는 것이 없을 때 총괄의 답) 열린 작업이 없고 총괄이 다음을 정하는 중이 아니면 대화 끝에 [끝내기]가
    뜬다. 확인 창에서 정리할 에이전트, 결과가 가리키던 미리보기 끄기, 지울 작업 브랜치를 고르고, 끝낸 뒤 정리한 것과
    남긴 것을 보인다. 답하지 않은 질문은 끝내도 남는다고 알린다. 끝난 일의 입력창은 "…에게 말하면 이 일이 다시
    열려요"이고, 쓰면 그 말로 일을 다시 연다(서버는 끝난 일의 보통 답을 거절한다).
    - 2026-12-07 바꿈: 처음에는 새 화면에 끝내기가 없었다. 사용자가 transfer 일에 "굳. 작업 완료"라고 썼지만 총괄에게
      간 말일 뿐이라 일은 열린 채였고, 끝내려면 옛 화면의 [완료하기]로 가야 했다.
- 말투(AP-D057을 지킨다): Naru는 에이전트의 말을 고쳐 쓰거나 골라 자르지 않는다. 에이전트가 첫 문단을 먼저 읽힐
  말로 쓰고(지침 `naru-orchestration`의 "Talking to the person": 첫 문단은 결론 한두 문장, 빈 줄 다음에 자세한 것,
  보고서 말고 대화체, 한국어는 해요체), 화면은 그 첫 문단을 쓴 그대로 보이고 나머지를 [자세히]로 접는다. 첫 문단은
  빈 줄이나 목록·제목·표·코드가 시작하는 곳에서 끝나고, 그 앞의 제목은 빠진다. 첫 문단이 길면 네 줄쯤만 보이고
  흐려진다.
  - 2026-12-07 바꿈: 처음에는 화면이 앞 두 문장을 골라 보였다. 파일 이름의 점(`TeamPage.tsx`)에서 문장 앞을 버리는
    버그가 실제 사용에서 나왔고, 사용자가 "함수로 접는 것"보다 에이전트가 직접 첫 문단을 쓰는 쪽을 골랐다. 작은
    모델의 요약은 에이전트의 말이 아니게 되어(AP-D057) 고르지 않았다.
- 이름: 대화 안에서 오케스트레이터는 "총괄", 다른 프로젝트의 것은 "<프로젝트> 총괄", 작업자는 영단어만 쓴다
  (AP-D070의 이름은 그대로).
- 실패와 성공: 실패는 사람이 닫을 때까지 위에 남는다(3초 board 읽기가 지우지 않는다). 성공은 머리글 아래에
  잠깐 뜬다(아래에 두면 입력창의 안내와 질문을 가렸다). 누른 버튼은 보내는 동안 "보내는 중…"이다.
- 제어권(AP-D005는 그대로): 다른 화면이 Naru를 제어하는 중에 새 화면에서 누르면, 이 기기로 제어를 가져오고 그 동작을
  한 번 실행한다. 8초 안에 못 가져오면 다시 누르라고 알린다. 휴대폰 위의 "제어권 가져오기" 띠는 새 화면에 없다.
- 여는 일: 이 기기가 보던 일을 기억하고(localStorage `naru.next.job:<app base path>`, 같은 origin의 Naru 앱끼리 섞이지
  않게) 새로 열어도 그 일로 돌아온다. 기억한 일이 목록에 없으면 사람이 마지막으로 말한 열린 일을 연다. 한 번 연 일은
  목록 순서가 바뀌어도 바뀌지 않는다. 입력창은 "<프로젝트> 총괄에게 말하기"로 받는 쪽을 보인다.
  - 2026-12-07 바꿈: 처음에는 보던 일을 기억하지 않았고, 처음 여는 일을 목록 반대쪽(가장 오래 말하지 않은 일)에서
    골랐다. 실제로 transfer 일을 보던 창이 다시 열리며 cheers 일이 떴고, 2초 뒤 보낸 말("한번 써보자 <옮기기 코드>")이
    cheers 총괄에게 가서 transfer 화면에는 아무것도 보이지 않았다.
- 지금 새 화면에 없는 것: 작업공간 배치, 흐름 화면, 관제실 통계·타임라인, 결과 화면, 확인 요청의 첨부와 체크리스트.
  사람이 연 Pane과 미리보기의 서버 로그는 옛 화면의 작업공간에서 열린다.
- 계약: 바뀌지 않는다. 지금 있는 board, 맡긴 일 대화, 대화 지도, 에이전트 대화 API만 읽고 쓴다.

## AP-D082. 미리보기 포트를 다른 것이 잡으면 한 번 옮긴다 (AP-D073 보완)

- 상태: accepted (2026-12-07).
- 왜: AP-T33 2단계에서 고친 포트 고르기(내부망 주소에도 bind되는지 본다)는 새로 고르는 포트에만 적용됐다. 그 전에
  고른 미리보기는 AP-D073대로 같은 포트를 계속 썼다. naru-v2-ui에서 실제로 미리보기가 43100에 남았고, 운영 Gateway의
  Browser Pane 중계가 내부망 주소의 43100을 잡고 있어 `http://<내부망 주소>:43100`이 열리지 않았다(이 Mac의
  localhost에서만 열렸다).
- 결정: 미리보기를 다시 띄울 때(새 버전, 재시작, 자동 재시작) 앞의 프로세스를 끝낸 뒤 그 포트가 모든 주소와 내부망
  주소에서 bind되는지 본다. 되면 그대로 쓴다(AP-D073). 안 되면 비어 있는 포트를 새로 골라 옮기고, 화면과 도구의
  주소는 새 포트로 바뀐다. `preview.started` 사건의 data에 `movedFrom`(떠난 포트)이 남는다.
- 지키는 것: 코어는 여전히 작업 자리의 포트를 함부로 바꾸지 않는다. 포트를 바꾸는 기록은 떠난 포트를 `movedFrom`으로
  밝혀야 하고, 그렇지 않으면 `AGENT_INVALID_STATE`로 거절한다. 사람이 잡고 있어 앞의 프로세스가 끝나지 않은 경우도
  새 포트로 옮긴다(전에는 같은 포트로 띄워 bind에 실패했다).
- migration 없음: 표는 같고, 저장할 때 port도 고쳐 쓴다(포트의 UNIQUE는 그대로, 새 포트는 다른 미리보기가 쓰지 않는
  것만 고른다).

## AP-D083. 담당자 없는 작업 앞으로 맡기면 거절한다 (AP-D034 보완)

- 상태: accepted (2026-12-07).
- 왜: naru-v2-ui에서 총괄이 작업을 만들고 그 작업용으로 작업자 둘(garden, falcon)을 띄운 뒤 작업 범위(`task`)로
  맡겼다. 작업 범위는 작업의 담당자에게만 가는데(AP-D034) 두 작업 모두 담당자가 비어 있었다. 작업용으로 띄워도
  담당자는 채워지지 않는다. 맡긴 일은 아무에게도 가지 않았고 오류도 없어서, 작업자들은 떠 있기만 하고 한 번도 일을
  시작하지 않았다. 사람은 새 화면에서 작업자가 무엇을 하는지 볼 수 없었다.
- 결정: 작업 범위의 `delegate`는 그 작업에 받을 담당자가 없으면 `AGENT_INVALID_STATE`로 거절한다. 거절 문장은
  `update_task`로 담당자를 정하거나 에이전트 범위로 맡기라고 알린다.
- 하지 않는 것: 작업용으로 띄운 작업자를 담당자로 자동 지정하지 않는다(사용자 결정, 2026-12-07). 누가 맡을지는 총괄이
  정한다.
- 지침: 오케스트레이터 역할 지침과 `delegate` 도구 설명에 "먼저 담당자를 정한다(`create_task`나 `update_task`, 작업용으로
  띄우는 것만으로는 안 된다)"를 넣었다.
- 새 화면: 작업이 시작되지 않은 작업자의 상태는 "대기" 대신 "시작 전", 막힌 작업은 "막힘"으로 보인다. 지금 하는 일
  줄은 작업자가 실제로 돌 때만 뜬다.
- 사람의 말(`createHumanInstruction`)은 그대로 받는다. 이 거절은 에이전트의 `delegate`에만 적용된다.

## AP-D084. 리뷰와 합치기가 작업 상태를 움직인다 (AP-D019·AP-D037 보완)

- 상태: accepted (2026-12-07).
- 왜: naru-v2-ui의 transfer 일이 한 시간 넘게 멈췄다. 리뷰어가 "고칠 것 있음"을 냈는데 작업은 계속 `review`였다.
  작업자는 고친 뒤 옮길 상태가 없어 대화에 "고쳤어요"만 남겼다. 그 말(`job.message`)은 총괄을 깨우지 않아(AP-D069)
  다시 리뷰가 열리지 않았다. 총괄도 작업자에게 "다시 review로 올리기 전에"라고 해서 없는 단계를 기다렸다. 사람의
  화면에는 이전 리뷰의 "고칠 것 있음"과 작업자의 "고쳤어요"가 함께 남아 서로 부딪히는 것처럼 보였다. 리뷰를 통과해
  합친 뒤에도 작업은 `review`로 남아 "작업 1개 중 0개 끝남"이 됐다.
- 결정:
  - `pass`가 아닌 리뷰(`needs-changes`, `fail`)가 오면 `review` 상태의 작업을 `running`으로 되돌린다. 고친 뒤 작업자가
    `review`로 옮기는 것이 실제 상태 변화(`task.updated`)가 되어 총괄이 깨고 다음 리뷰를 맡긴다. 작업자가 고치고도
    옮기지 않으면 `running`과 쉬는 담당자로 멈춤(AP-D037의 `assignee-idle`)이 보인다.
  - 합치기(`merge_task`)가 성공하면 작업을 `done`으로 한다(`done`·`cancelled`는 그대로 둔다).
  - 이 두 변화의 `task.updated`는 `by`에 `review`·`merge`를 남긴다. 끝난 작업(`done`)의 변화는 담당 작업자를 깨우지
    않는다. 할 일이 없기 때문이다.
- 지침: 작업자 지침에 "통과하지 못한 리뷰가 작업을 `running`으로 돌린다. 고치고 다시 `review`로 옮긴다", 총괄 지침에
  "`merge_task`가 작업을 끝냄으로 한다, 고친 작업자의 `review`가 다음 리뷰의 신호다"를 넣었다. `submit_review`와
  `merge_task` 도구 설명도 같다.
- 하지 않는 것: 리뷰가 통과해도 상태를 바꾸지 않는다(합칠지는 총괄이 정한다). 사람이 `review`에서 고친 상태는
  Naru가 되돌리지 않는다. 이미 `review`인 작업이 아니면 리뷰가 상태를 바꾸지 않는다.
- migration 없음: 이미 리뷰를 통과하고 합친 채 `review`에 남은 작업은 총괄이 `update_task`로 끝낸다.

## AP-D085. 누구에게 가는지 보이고, 사람 손 일은 그 자리에서 끝난다 (AP-D074·AP-D077·AP-D081 보완)

- 상태: accepted (2026-12-08, 사용자 "1차 먼저 진행 ㄱㄱ", 미리보기는 "안1", 사람 손 일은 "ㅇㅇ"). 새 화면
  실험(AP-D081)에서 나온 1차 수정이다. 일 대화의 구조를 바꾸는 큰 변경은 따로 정한다.
- 왜: 2026-12-08 naru-v2-ui에서 transfer 일이 production에 배포를 부탁한 하루 동안 나온 것들이다.
  - 다른 프로젝트 총괄이 그냥 "총괄"로 보였다. 이름은 옛 화면에서 마지막으로 고른 프로젝트로 갈랐는데, production
    터미널을 옛 화면에서 열자 production이 "우리" 프로젝트가 됐다.
  - "production 너가 ansible 만들어서…"가 transfer 총괄에게 갔다. 서버는 다른 총괄의 영단어만 알아들었다(AP-D077).
    transfer 총괄이 9초 뒤 원문을 그대로 넘겼다.
  - 비밀번호 요청에 터미널로 가는 길이 없었다. 처음 요청 둘은 프로세스를 붙이지 않았고, 새 화면 카드는 선택지를
    누르면 바로 답이 됐다. 사람이 "비밀번호 입력"을 누르자 그것이 답이 되었고, 총괄이 같은 요청을 첨부와 함께 다시
    보냈다.
  - transfer 앱의 미리보기가 "이 콘텐츠는 차단되었습니다"였다. 앱이 운영용으로 맞게 `frame-ancestors 'none'`을 보낸다.
  - 총괄 스레드에서 사람의 이어지는 말마다 "원본 지시"가 접혀 붙어, 다른 지시가 함께 간 것처럼 보였다.
  - 총괄이 "급해요 … 대시보드에서 롤백해 주세요"를 일의 대화(PWA 일)에만 썼다. 사람은 다른 일(coturn)을 보고 있었고,
    받은함·일 목록·푸시 어디에도 뜨지 않아 스레드의 접힌 도구 호출을 펼쳐 보고서야 알았다.
  - 에이전트의 말(마크다운)이 문서용 회색으로 보였다.
- 이름: 일 안에서는 그 일의 프로젝트 총괄만 "총괄"이고 다른 프로젝트의 것은 "<프로젝트> 총괄"이다. 일 밖(나를
  기다림, 스레드 머리글)에서는 늘 "<프로젝트> 총괄"이다. 옛 화면에서 고른 프로젝트는 쓰지 않는다.
- 받는 쪽:
  - 계약(추가형): `JobReplyToRequest.to`(선택, project id). 그 일의 프로젝트이거나, 그 일이 부탁해 닿은 다른 프로젝트
    중 총괄이 정리되지 않은 곳이어야 한다. 아니면 `AGENT_INVALID_REFERENCE`로 거절한다. `to`가 있으면 영단어 찾기를
    하지 않는다. `to`가 없으면 전과 같다(옛 화면).
  - 새 화면: 일에 다른 프로젝트 총괄이 있으면 입력창 위에 받는 쪽 칩([transfer 총괄] [production 총괄])이 뜨고,
    자리표시와 보낸 뒤 알림이 고른 쪽을 따른다. 쓰는 중 다른 프로젝트의 이름이나 그 총괄의 영단어가 낱말로 나오면
    칩이 그쪽으로 옮겨 보이고 "쓴 말에 이름이 있어 골랐어요"가 붙는다. 자기 프로젝트 이름(또는 자기 총괄의 영단어)이
    함께 나오거나, 둘 이상이 나오거나, 사람이 칩을 직접 골랐으면 옮기지 않는다. 고른 칩은 바꿀 때까지 남는다.
  - 서버는 프로젝트 이름으로 조용히 보내지 않는다("production 결과 나오면 반영해"는 transfer에게 한 말일 수 있다).
    추측은 보내기 전에 화면에 보이는 칩에서만 한다.
  - 다른 총괄에게 간 말은 대화의 그 말 아래에 "production 총괄에게"가 붙고, 읽음 표시도 그 총괄의 것이다. 끝난 일에
    쓰면 칩 없이 다시 열려 자기 총괄에게 간다(AP-D036).
- 터미널 요청(AP-D074 보완):
  - 새 화면의 `terminal-control` 카드는 선택지 버튼이 없다. 주 버튼은 [터미널 열기]로, 끼어들기(공유 프로세스 hold)를 한
    뒤 그 Pane을 옛 작업공간에서 연다. 잡고 있는 동안에는 [돌려주기]가 함께 있다. 다른 답은 "다르게 답하기"로 글로 쓴다.
    터미널이 끝났으면 "터미널이 끝났어요"와 다시 준비할 에이전트를 보인다.
  - 사람이 터미널을 놓으면(`release`) 그 프로세스를 붙인 열린 `terminal-control` 요청이 같은 명령 안에서 닫힌다. 답은
    "터미널을 돌려줬어요.", `chosenOption`은 null, `handoff.resolved` 사건 data에 `by: "hold-release"`가 남는다. 에이전트는
    놓기와 답을 한 번에 받는다. Naru가 시간 초과로 돌려준 것(`idle-timeout`, `disconnect-timeout`)은 닫지 않는다. 사람이
    아직 입력하지 않았을 수 있다. 같은 프로세스를 보여 주기만 하는 다른 종류의 요청도 닫지 않는다.
  - 프로세스를 붙이지 않은 `terminal-control` 요청(새 요청과 `update_handoff` 다음 차수)은, 요청한 에이전트의 살아 있는
    공유 프로세스가 그 프로젝트에 하나뿐이면 Naru가 붙인다. 둘 이상이면 고르지 않는다. Naru의 미리보기 프로세스는
    에이전트의 것이 아니다.
  - 지침과 도구 설명: "naming the process" 대신 "attaches the process", 선택지를 주지 않고 돌려주기가 답이라고 적었다.
- 화면 안에 못 넣는 미리보기(안 1, Naru만):
  - Gateway는 미리보기 응답의 `X-Frame-Options`를 지우고 `frame-ancestors <canonical Origin>`을 더한다(PI-D021). 그래서
    막는 것은 서버 자신의 CSP `frame-ancestors`뿐이다. 모든 정책이 Naru 화면을 허용해야 하는데, 다른 port의 미리보기
    출처에서 보면 `*`, scheme(`https:`), `https://*`만 허용이다. `'self'`는 미리보기 출처이고, 서버가 적은 host는
    Naru가 아니라고 본다(서버가 Naru 주소를 직접 허용해 두면 틀 대신 새 탭이 뜬다).
  - 미리보기를 열 때(`POST /api/previews`, 화면이 보이는 동안 40초마다 다시) Naru가 그 주소를 한 번 GET해 머리글만
    읽는다(3초, 응답이 없으면 모르는 것으로 두고 전처럼 틀을 연다). 막으면 `OpenPreviewResult.framing: "refused"`(추가형).
  - 화면(옛 브라우저 Pane과 새 화면의 미리보기가 같이 쓰는 `PreviewFrame`)은 틀 대신 이유와 [새 탭으로 열기]를 보인다.
    새 탭은 같은 슬롯에 새 일회용 ticket을 받아 Gateway 미리보기 출입구로 최상위에서 연다. 그래서 폰과 밖에서도 열린다.
    탭은 누르는 순간 열고 `opener`를 끊은 뒤 출입구로 보낸다. 브라우저가 탭을 막으면 원래 주소 링크를 보인다(이
    컴퓨터와 같은 망에서만 열린다). 서버가 정책을 바꾸면 다음 갱신에서 틀로 돌아온다.
  - 최상위 탭은 PI-D021의 격리에 기댄다. 미리보기 출처는 Gateway session cookie를 인증으로 받지 않고, canonical
    출입구는 같은 site의 문서 navigation이 아닌 요청을 거부한다. Gateway와 그 설정은 바꾸지 않는다.
  - 한계: 새 탭은 슬롯의 lease를 갱신하지 않는다. Naru 화면을 닫고 2분 넘게 지나 다른 주소가 그 슬롯을 가져가면 그
    탭은 "다른 주소로 바뀌었습니다"가 된다. 미리보기 서버는 열 때와 갱신 때마다 요청을 하나 더 받는다.
  - 하지 않는 것(안 2): Gateway가 미리보기 응답의 `frame-ancestors`를 바꾸는 것. 보안 정책 변경이고, 운영 Naru와 같이
    쓰는 Gateway를 올려야 한다.
- 원본 지시: 스레드의 요청 줄에 "원본 지시"를 접어 붙이는 것은 에이전트의 위임뿐이다. 사람이 쓴 말(author human)은 그
  일의 첫 말을 가리켜도 함께 간 지시가 아니라서 붙이지 않는다.
- 사람 손 일과 새 말:
  - 지침: 메시지는 막지 않는다. 사람만 할 수 있는 일(롤백, 대시보드에서 배포 누르기, JSON 붙여넣기, 실기기 확인)이
    있으면 요청도 연다(`security-or-external`, 터미널이면 `terminal-control`). 요청은 나를 기다림, 일 목록의 기다림
    표시와 푸시에 뜨고 닫을 때까지 남는다. 메시지는 그 어느 것도 하지 않는다. 급하면 요청의 첫 줄에 할 일과 지금인
    이유를 적는다. 평가 사례 `person-only-step-is-a-request`를 더했다.
  - 새 화면: 이 기기가 본 뒤 에이전트의 새 말(`job.message`, `job.reported` 사건)이 온 일은 목록에 "새 말"이 붙는다(자리는
    그대로). 다른 일을 보고 있으면 화면 위에 한 줄 "다른 일에 새 말 · <일> · <누가> · <첫 줄>"과 [열기]·닫기가 뜬다.
    본 것은 기기마다 앱 base path별로 기억한다(localStorage `naru.next.seen:<base path>`, 최근 일 200개). 처음에는 지금부터
    센다. 폰에서 목록을 보는 동안에는 열어 둔 일도 본 것이 아니다.
  - 스레드: `post_job_message` 호출은 도구 묶음에 접지 않고 그 에이전트의 말로 보인다("일의 대화에 말함", 실패하면
    "일의 대화에 쓰지 못함").
  - 하지 않는 것: Naru가 "급해요" 같은 낱말로 급한지 판단하기, 메시지를 요청으로 바꾸기. Naru는 말을 해석하지 않는다
    (AP-D057).
- 말풍선: 에이전트의 말(마크다운)은 말풍선의 글 색을 따른다. 문서 화면의 회색(`.document-markdown`)이 덮지 않는다.
- 리뷰어의 지금 하는 일(2026-12-08 배포 뒤 추가, 사용자 "리뷰어도 볼수있게 해봐"):
  - 일 대화 아래의 자리는 작업 담당자, 대화에 말한 에이전트, 질문한 에이전트만 골랐다. 실제 팀의 리뷰어는 담당 작업
    없이 이름으로 일을 받고 대화에 말하지 않아서, 일하는 동안 아무 데도 보이지 않았다.
  - 일 대화(`JobConversation`)에 `memberAgentSessionIds`를 더한다(서버 타입, 추가형). 그 일의 작업 담당자, 작업용으로 띄운
    에이전트, 이름으로 일을 받은 에이전트, 리뷰를 낸 에이전트다. 일을 끝낼 때 정리할 에이전트를 고르는 목록과 같다.
  - 화면은 담당자 다음에 이들(총괄 제외)에게도 자리를 준다. 리뷰어 자리는 "리뷰", 작업용으로 띄웠으면 "리뷰 · <작업>"
    이고, 일하는 동안 지금 하는 일 한 줄이 뜬다. 쉬면 한 줄로 접힌다. 묶음 제목은 "작업 N개" 대신 "지금 하는 일 · N명"이다.
  - 목록의 "일하는 중" 점도 그 일의 작업용으로 띄운 에이전트(리뷰어)가 일하면 켜진다.
- 계약과 호환:
  - 둘 다 선택 필드를 더한 새 module이다. `@naru/contracts/naru-agent/v1/reply`의 `JobReplyToRequestSchema`는
    `JobReplyRequestSchema`에 `to`를, `@naru/contracts/previews/v1`의 `OpenPreviewResultSchema`는
    `OpenPreviewResponseSchema`에 `framing`을 더한다. 기존 v1 index와 루트 index는 바꾸지 않는다.
  - 처음에는 두 필드를 기존 schema에 바로 넣었다. 그러자 Host가 띄우는 Naru 런처(Codex·Claude integration launcher와
    hook CLI)의 공용 chunk가 바뀌어, upgrade plan이 naru-v2-ui의 Host와 Gateway까지 재시작했다. Host를 재시작하면 그
    설치의 Pane, 터미널과 미리보기 서버가 끊긴다. AP-D045(`history`)와 PI-D021처럼 새 module로 옮기자 런처 모듈
    그래프가 이전 build와 byte 단위로 같아지고 Naru만 재시작한다.
  - 서버와 화면이 같은 build로 나가고, 옛 화면은 `to`를 보내지 않아 전과 같다. DB migration은 없다. 이미 열린 요청은
    그대로이고, 붙임과 닫힘은 이 build 뒤의 요청과 놓기부터다.

## AP-D086. 끼어들기 하나로 잡고, 놓기 하나로 돌려준다 (AP-D005·AP-D029 보완)

- 상태: accepted (2026-12-08, 사용자 "2차 진행하자"). 새 화면 실험(AP-D081)의 2차 수정(A5)이다.
- 왜: 에이전트의 공유 프로세스 Pane 머리줄에 버튼이 둘 있었다. "끼어들기"(Naru hold, AP-D005)와 "Pane 제어권
  가져오기"(DurableSession의 Pane 제어 임대 preempt)다. 뒤의 것은 hold 없이 Host 제어를 에이전트에게서 바로 가져왔다.
  - 2026-12-08 naru-v2-ui의 첫 비밀번호 터미널에서 hold는 1초(04:47:33→34)뿐이었고, 비밀번호는 hold 밖에서
    입력됐다. 에이전트는 사람이 잡은 줄 몰랐고, 놓기가 없으니 깨어날 신호도 받지 못했다.
  - 다른 기기에서 "제어권 가져오기"(화면 전체 제어)를 누를 때 열린 Pane이 에이전트의 것이면, 그 Pane의 Host 제어까지
    가져왔다. 에이전트의 다음 입력이 실패한다.
- 결정:
  - 에이전트가 돌리는 Pane(돌고 있는 공유 프로세스, 에이전트 Pane)을 사람이 잡는 길은 "끼어들기" 하나다. 머리줄에
    "Pane 제어권 가져오기"와 "외부 제어 중"을 보이지 않는다. 누가 쓰는지는 이미 소유 표시("배포 · 에이전트")가 말한다.
    사람의 Pane(내가 만든 Pane, 끝난 프로세스의 Pane)은 전과 같다. 외부 CLI가 가져간 제어를 되찾는 데 쓴다.
  - 끼어들기 = hold + 이 기기의 Pane 제어. hold가 걸리면 에이전트가 Host 제어를 놓고, 화면 제어를 가진 기기(끼어들기를
    누른 기기다. HTTP 변경은 그 기기에서만 받는다)가 그 Pane을 preempt로 가져온다. 전에는 비어 있을 때만
    가져왔다(`setControlDesired`). 그래서 다른 것이 아직 잡고 있어도(예: hold 직전에 시작된 에이전트 입력, 외부 attachment)
    누른 기기로 온다. 제어가 오면 커서가 터미널로 들어가 바로 입력할 수 있다.
  - 놓기 = hold 해제 + Pane 제어 반납. 기기가 놓고 에이전트가 새 generation으로 다시 잡는다(전과 같다). 시간 초과로
    Naru가 돌려줄 때도 같다.
  - 서버가 막는다: 사람이 지금 잡을 수 없는 Pane(`humanMayControl` 거짓, 곧 hold 없는 에이전트 Pane)에 대한
    `pane.control.preempt`는 `AGENT_INVALID_STATE`("에이전트가 쓰는 터미널입니다. 끼어들기로 잡은 뒤 입력하세요.")로
    거절한다. `surface.takeover`의 target이 그런 Pane이면 화면 제어만 옮기고 그 Pane은 preempt하지 않는다. 잡혀 있는
    Pane이면 전처럼 제어가 함께 간다. 한 번에 제어하는 기기는 하나다.
- 바뀌지 않는 것: 사람 기기 lease(화면 제어)와 그 "제어권 가져오기" 띠, hold의 기록과 깨우기(`shared_process.hold_*`),
  hold 시간 초과, 사람 입력이 PTY에만 가고 Naru는 입력이 있었다는 사실만 적는 것(AP-D003), 에이전트에게 preempt가
  없는 것.
- 계약과 호환: WebSocket과 HTTP 계약은 그대로다. 서버 안의 `PaneControlPolicy.onChange` 알림에 선택 인자
  `takenOver`를 더했다. 옛 화면 build가 "Pane 제어권 가져오기"를 에이전트 Pane에 보내면 거절 문구가 연결 상태에 뜬다.
  DB migration은 없다.
- 검증: 서버 테스트(hold 뒤 preempt, hold 없는 preempt 거절과 사람 Pane의 preempt, 화면 제어를 다른 기기로 옮길 때
  에이전트 Pane은 그대로, 실제 Host의 공유 프로세스에서 끼어들기만 `takenOver`), 화면 모델 테스트, UI sandbox(실제
  DurableSession Host)에서 두 기기로 끼어들기·기기 사이 넘기기·재연결·입력·놓기. 기록은 `validation/web-ui.md`.

## AP-D087. 사람은 일하는 쪽과 바로, 총괄은 옆에서 (D, AP-D069·AP-D057·AP-D077 대체)

- 상태: proposed (2026-12-08, 사용자 "ㅇㅇ 이렇게 가면 될듯", "일단 만들어보고 확인해도 될듯"). 컨셉 보고는
  [D_CONCEPT.md](D_CONCEPT.md), 화면 시안은 D 시안 캔버스(비공개 artifact)다. 열린 일은 지금 방식으로 끝내고, 새 방부터
  D로 한다. 데이터를 옮기지 않는다.
- 왜: 2026-12-08 하루 동안 생긴 일이 모두 "총괄이 입구"와 "지금 열린 일"에서 나왔다. production에게 한 말이 transfer
  총괄을 거쳐 원문 그대로 갔고, 총괄은 한 차례씩만 일해 다른 일의 말이 줄을 섰다. 급한 롤백 부탁을 다른 일을 보다가
  놓칠 뻔했고, 다른 일에 할 말을 엉뚱한 일에 썼다. production 총괄이 작업자 없이 본 checkout을 고쳤다.
- 방: 일 하나(보통 기능 하나)가 방 하나다. 방은 사람이 일을 나누는 단위다.
  - 방은 사람의 버튼으로만 열린다(`POST /api/agent/rooms`). 열면 그 프로젝트의 작업자 하나가 떠서 사람의 첫 말을 받는다.
    작업자와 총괄은 "새 일로 열까요?"를 권하기만 한다. 총괄의 권함에 붙은 [새 일로 열기]는 사람의 그 말을 그대로 방의 첫
    말로 옮겨 담는다(전달하지 않는다).
  - 방은 일의 목표(사람의 첫 말, project 범위의 human instruction)로 식별한다. 그래서 작업, worktree, 리뷰, 끝내기
    (AP-D036)는 지금의 일과 같다. `agent_rooms`에 방인 일을 적는다.
  - 방은 이야기 → 문서 → 만들기 순서로 간다. 작은 일은 문서를 건너뛴다. 계획은 그 방의 작업자와 세우고, 세운 작업자가
    그대로 만든다. 단계는 Naru가 기록으로 정한다: 작업에 worktree가 있으면 만들기, 방에 공유한 문서가 있으면 문서, 아니면
    이야기다.
  - 일이 커지면 그 방에 작업자를 더 부른다. 다른 프로젝트의 작업자도 같은 방에 들어온다(AP-D077의 "총괄이 총괄에게
    부탁"을 대체한다). 방을 쪼개는 것은 사람이 말할 때만 한다.
- 총괄: 프로젝트의 "지금"만 맡는다. 무엇이 도는지, 순서, 겹침, 합치기 허락이다. 프로젝트의 모든 사건을 묶어서
  지켜보다가 필요할 때만 방에 끼어든다(작업자끼리 충돌, Pi와 배포 같은 공유 자원, 일 사이 전달, 막힘, worktree 문제).
  계획을 세우지 않고 파일을 고치지 않고 중계하지 않는다. 사람은 프로젝트 자리에서 총괄에게 "지금"을 묻는다.
- 말하는 쪽(AP-D057 대체): 작업자가 방에서 일 전체를 사람에게 말한다. 총괄은 끼어든 말만 남긴다. Naru는 말을 고쳐
  쓰거나 해석하지 않는다(그대로다).
- 판단 기준: 에이전트가 틀렸을 때도 지켜져야 하는 것만 Naru에 둔다. 되돌릴 수 없는 실행(합치기, AP-D090)과 멈춤 장치·한도
  (AP-D091)다. 나머지 판단은 에이전트가 한다.
- 처음 기본값(사용자가 "일단 만들어보고 확인"이라 해서 컨셉 보고의 "아직 정할 것"을 시안대로 정했다. 써 보고 바꾼다):
  - 줄기는 일마다 카드 하나다. 사람이 직접 연 Pane은 줄기에 넣지 않는다.
  - 시안은 카드에서 고르고, 여러 번 주고받을 때는 방으로 간다.
  - 차례 규칙은 AP-D092를 따른다.
  - 계획 문서는 그 프로젝트 저장소(작업자의 worktree, 보통 `docs/plans/`)에 두고, 작업자가 방에 공유한다(AP-D088).
  - 충돌을 푼 뒤에는 사람 승인을 다시 받는다. 승인은 커밋 하나에 대한 것이다(AP-D090).
  - 안전장치의 숫자는 AP-D091이다.

## AP-D088. 방의 말: 받는 쪽, 깨우기, 문서 (AP-D069·AP-D037·AP-D038 대체)

- 상태: proposed (2026-12-08). AP-D087의 구현 기준이다.
- 방의 말(`agent_talk`): 방과 프로젝트 자리의 모든 말을 한 줄씩 원문 그대로 적는다. 말한 쪽(사람 또는 에이전트), 받는
  쪽(`person`, `all`, 에이전트 id 목록), 종류(`say` 보통 말, `watch` 총괄이 끼어든 말, `joined` 들어옴, `note` Naru의
  기록)다. 방의 첫 말은 목표 instruction이고, 그 뒤 사람의 말은 instruction이 아니라 방의 말이다. 그래서 방의 말은 총괄의
  할 일(`get_delegated_work`)이 되지 않는다.
- 받는 쪽:
  - 사람은 받는 쪽을 골라 말한다(작업자 하나 또는 `all`). 카드의 입력칸은 그 카드에서 말한 작업자에게만 간다.
  - 에이전트는 `say` 도구로 말하고 받는 쪽을 꼭 밝힌다. 사람에게 하는 말은 `person`이다.
  - 받는 쪽 에이전트가 멈춰 있으면, 사람의 말은 그 에이전트를 다시 띄운다(사람이 직접 말한 것이 다시 시작하라는 뜻이다).
    에이전트의 말은 띄우지 않는다.
- 깨우기:
  - 방의 말은 받는 쪽만 깨운다(`job.message` 사건, data에 `room`, `to`). `all`은 그 방의 작업자 모두다. 깨어난 에이전트는
    받은 말을 깨우는 글에서 원문 그대로 읽고, 그동안 쌓인 방의 말은 `read_room`으로 읽는다.
  - 사건은 받는 쪽과 방의 프로젝트마다 하나씩 남는다. 에이전트는 자기 프로젝트의 사건만 읽기 때문이다(다른 프로젝트
    작업자가 방에 있을 때).
  - 총괄(그 프로젝트의 lead)은 그 프로젝트의 사건을 모두 받되, 방에서 일어난 일은 묶어서 받는다(AP-D091의 간격과
    시간당 상한). 총괄을 부른 말(받는 쪽에 총괄), 합치기 허락 요청, 사람이 프로젝트 자리에서 한 말은 바로 깨운다.
  - 방의 목표는 lead의 할 일이 아니다. project 범위라도 방의 목표는 lead에게 가지 않고 방의 작업자에게 간다. 읽지 않은
    말(`not-read`, AP-D069) 멈춤에도 세지 않는다.
- 문서: 작업자는 쓴 문서를 `share_document`로 방에 공유한다(그 작업의 worktree 또는 프로젝트 안의 상대 경로). 화면은 그
  자리에서 파일을 읽어 보인다. 프로젝트 자리에는 그 프로젝트 방들의 문서가 모인다.
- 방 이름: 작업자가 `set_room`으로 짧은 이름을 붙인다. 없으면 목표의 첫 줄이다.
- 하지 않는 것: Naru가 말의 내용으로 받는 쪽을 고르기(AP-D085처럼 화면의 칩만 추측한다), 말을 요약하기.

## AP-D089. 작업자가 방에서 일을 꾸리고, 총괄은 읽기 전용이다 (AP-D023·AP-D024 보완)

- 상태: proposed (2026-12-08). AP-D087의 구현 기준이다.
- 작업자(worker, specialist)는 자기 방 안에서 작업 만들기·고치기, worktree 만들기, 작업자 부르기(다른 프로젝트 작업자와
  리뷰어도), 합치기를 한다. 역할 표(`AGENT_ROLE_COMMANDS`, 계약)는 바꾸지 않는다. Core가 방의 작업자에게만 이 명령을
  더 허락한다(`ROOM_WORKER_COMMANDS`). 방 밖의 작업자는 전과 같다.
- 작업자 부르기(`call_worker`): 방의 작업자가 같은 프로젝트나 다른 프로젝트에 작업자(또는 리뷰어)를 띄워 그 방에
  들인다. 부른 쪽이 첫 말을 `say`로 건넨다. 일을 넘길 때 사람의 원래 지시를 인용하라는 것(AP-D060 `delegate`)은 방에는
  없다. 방의 말이 그대로 보이기 때문이다.
- 다른 프로젝트 작업자는 자기 프로젝트에 작업을 만들고(목표는 방의 목표를 인용한다) 그 프로젝트의 worktree에서 한다.
- 총괄(project-orchestrator, main-orchestrator)은 읽기 전용으로 뜬다. 승인 창이 뜨지 않도록(AP-D023이 나온 이유)
  쓰기 도구를 빼는 방식이다.
  - Claude: SDK와 TUI 모두 `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`를 뺀다. 권한 모드는 사람의 것 그대로다.
  - Codex: `sandbox read-only`, `approval never`. 쓰려는 명령은 묻지 않고 실패한다. `never`에서는 승인이 필요한 MCP
    호출도 거절되므로, 총괄 thread의 Naru MCP 서버에만 `default_tools_approval_mode = "approve"`를 준다. Naru 도구는
    Naru가 capability로 막으므로 Claude처럼 묻지 않는다. 작업자는 사람의 승인 흐름 그대로다. 2026-12-09 실제 Codex
    인수에서 총괄의 Naru 도구 호출이 모두 "requires approval, but approval policy is never"로 거절되어 합치기 허락이
    오지 않은 것을 보고 더했다.
  - 총괄은 읽기 도구(Read, Grep, Glob)와 Naru 도구로 본다. 방마다 바뀐 파일은 `get_changes`로 본다.
- 하지 않는 것: 작업자의 권한 모드를 좁히기(AP-D023 그대로).

## AP-D090. 합치기: 작업자가, 사람 승인과 총괄 허락을 받아, 프로젝트마다 한 줄로 (AP-D019 보완)

- 상태: proposed (2026-12-08). AP-D087의 구현 기준이다.
- 순서:
  1. 작업자가 바뀐 것, 거친 과정, 확인한 것을 방에 말하고 `request_merge`를 부른다. Naru는 그 작업 branch의 지금
     커밋을 적는다(`agent_merge_requests`).
  2. 줄기에 "합칠까요?" 카드가 온다. 사람이 카드에서 승인하거나 미룬다.
  3. 총괄이 다른 방과 겹치는지, 순서가 맞는지 보고 `answer_merge`로 허락하거나 기다리라고 한다. 동시에 온 요청은 한
     차례에서 함께 본다. 총괄이 꺼져 있거나 답이 없으면 사람이 카드에서 총괄 대신 허락한다.
  4. 작업자가 `merge_task`를 부른다.
  5. Naru가 실행 직전에 조건을 다시 본다. 조건은 사람 승인, 총괄 허락, 두 리뷰 통과(AP-D019), 열린 요청 없음, 그리고
     branch의 커밋이 승인한 커밋과 같은 것이다. 프로젝트마다 한 번에 하나씩 합친다(줄 세우기). 본 checkout에 커밋 안 한
     변경이 있으면 거절하고, push는 하지 않는다(그대로다).
  6. 충돌이 나면 되돌리고 거절한다(그대로다). 작업자는 자기 worktree에서 기준 branch를 받아 풀고, 다시 1번부터 한다.
     커밋이 바뀌었으므로 사람 승인도 다시 받는다.
- 방 밖의 작업(옛 방식의 일)은 지금 조건 그대로다. 총괄이 합친다.
- 작업자가 셸에서 `git merge`를 하지 않는 이유: 본 checkout에 쓸 권한이 필요하다. 지침에 적는다.

## AP-D091. 멈춤 장치와 한도

- 상태: proposed (2026-12-08). 숫자는 처음에 보수적으로 잡고, 총괄이 끼어든 기록과 멈춘 기록을 보며 조정한다.
- 방 전체 멈추기(`POST /api/agent/rooms/:id/stop`)와 프로젝트 전체 멈추기(`POST /api/agent/projects/:id/stop`): 사람만
  한다. 그 범위의 에이전트를 모두 멈추고, 그 에이전트들의 공유 프로세스를 멈춘다. Naru의 미리보기는 그대로 둔다. 방에는
  "사람이 멈췄어요" 기록이 남는다. 다시 말하면 받는 쪽이 다시 뜬다(AP-D088).
- 작업자끼리 주고받기: 방에서 사람의 마지막 말 뒤 에이전트끼리 한 말이 12번이 되면, 그다음 에이전트끼리의 말은
  거절된다. 사람에게 하는 말은 막지 않는다. 줄기에 "작업자끼리 12번 주고받았어요" 카드가 온다. 사람이 한마디 하면
  다시 센다.
- 한 방의 작업자 수: 작업자와 specialist는 3명까지 알아서 부른다(리뷰어는 세지 않는다). 넘으면 Naru가 거절하고 그
  부탁을 적어 둔다. 줄기에 "작업자를 하나 더 부르려 해요" 카드가 오고, 사람이 허락하면 한도가 하나 늘고 부탁한 작업자가
  깬다.
- 총괄 깨우기: 방에서 일어난 일만 있는 묶음은 앞 차례에서 90초가 지나야 깨우고, 그런 차례는 시간당 12번까지다. 넘으면
  다음 시간까지 쌓인다. 바로 깨우는 것(AP-D088)은 지금 한도(5초, 시간당 60번)를 따른다.
- 그대로: 에이전트 하나 멈추기(AP-D034), 끼어들기와 놓기(AP-D086), 프로세스와 미리보기 멈추기, 멈춘 일 알아채기.

## AP-D092. 줄기와 방 화면 (AP-D081 방식의 실험, AP-D048·AP-D065·AP-D074 보완)

- 상태: proposed (2026-12-08). 시안 캔버스의 1~7번 화면이 기준이다.
- 고르는 법: AP-D081과 같다. 기기마다 `naru.screen`에 `d`를 적는다. 주소의 `?ui=d`가 고르고 기억한다. 옛 화면 위
  [줄기 화면]과 새 화면의 [옛 화면으로]가 오간다. 기본은 옛 화면이다.
- 자리: 왼쪽 레일(줄기, 프로젝트들), 줄기, 방, 프로젝트 자리. 휴대폰은 줄기가 첫 화면이다.
- 줄기:
  - 내 차례가 된 방마다 카드 하나가 온다. 차례는 기록으로 정한다. 열린 요청(AP-D065), 사람의 승인을 기다리는 합치기,
    작업자 수 한도 부탁, 주고받기 한도, 그리고 그 방의 에이전트가 모두 쉬는데 사람에게 한 말이 사람의 마지막 말보다
    나중인 것이다. 앞의 것이 먼저다. 한 방에 둘 이상이면 카드에 "그 밖에 N건"이 붙는다.
  - 카드는 "카드에서 끝나요"(결정, 승인, 짧은 답, 시안 고르기, 바깥 일 확인, 합치기 승인)와 "방에서 해야 해요"(터미널
    요청)를 단다. 카드의 입력칸은 그 카드에서 말한 작업자에게만 간다.
  - 답한 방은 "<누구>에게 보냈어요" 한 줄로 접힌다. 새 카드는 아래에 붙고 줄기는 아래에 붙어 있어 보던 자리가 밀리지
    않는다(메모리 원칙 "보던 자리를 밀지 않는다").
  - 돌고 있는 방은 위 상자에 한 줄씩 보인다. 아래 입력칸은 새 방을 연다(프로젝트를 고르고 첫 말을 쓴다).
  - 옛 방식의 일의 요청도 카드로 오고, 그 일은 새 화면 C에서 연다.
- 방: 머리줄(이름, 사람들, 단계, "총괄 N 지켜봄", 끝내기, 더 보기[방 멈추기]), 대화, 받는 쪽, 오른쪽 작업 칸(문서,
  터미널, 미리보기, 변경). 왼쪽 줄기 칸은 접고 편다. 1100px보다 좁으면 작업 칸은 머리줄의 버튼으로 연다. 760px보다
  좁으면 휴대폰 방이다(위에 "다른 일에 내 차례" 한 줄).
  - 말: "누가 → 누구" 머리줄. 나에게 온 말은 밝게, 에이전트끼리의 말은 어둡게, 총괄이 끼어든 말은 점선 상자, 들어옴과
    Naru 기록은 가운데 알약이다. 도구를 쓴 기록(에이전트의 바뀐 파일과 미리 돌려 보기)은 회색 한 줄이다.
  - 터미널: 방의 에이전트의 공유 프로세스를 끼어들기로 잡고(AP-D086) 그 자리에서 입력하고 놓는다.
  - 변경: 방 작업의 worktree마다 기준 branch와 다른 파일과 줄 수, 눌러서 diff.
- 프로젝트 자리: 총괄과의 대화(총괄에게 하는 말은 바로 깨운다), [새 일로 열기], 오른쪽에 문서, 일(방), 총괄이 끼어든
  기록.
- 계약: 새 module `@naru/contracts/naru-agent/v1/room`(추가형)이다. 기존 v1 index는 바꾸지 않는다(AP-D085의 이유).
  DB는 v35(`agent_rooms`, `agent_room_members`, `agent_talk`, `agent_room_documents`, `agent_merge_requests`, 새 표뿐).

## AP-D093. main의 Antigravity Pane을 이 줄기에 합치고, 그 migration은 v36이다

- 상태: proposed (2026-12-09). 사용자 "안티그래비티 왜 통합 안되어있음?"
- 배경: 재기획 줄기(`upgrade/replan`, `upgrade/replan-ui`)는 main에서 2026-10-15(`4eb5433`)에 갈라졌다. main에는 그 뒤
  Antigravity Pane(T76, D026), Node 24.22.1 고정, Gateway 미리보기 출입구가 들어갔고, 재기획 줄기로 합친 적이 없어
  naru-v2·naru-v2-ui에 Antigravity Pane이 없었다. 미리보기 출입구는 이 줄기에도 이미 있다(코드 차이는 시험 한 줄).
- 결정: main을 `upgrade/replan-ui`에 merge한다.
  - DB: main의 v20(panes 다시 만들기: `antigravity` 종류, `antigravity_session_id`)은 이 줄기에서 Agent Platform
    v20과 번호가 겹친다. 이 줄기에서는 같은 변경을 v36(`ANTIGRAVITY_PANE_MIGRATION`)으로 둔다. `browser` 종류와
    `custom_title`을 그대로 두고, Pane을 가리키는 표(`pane_session_links`, `agent_pane_*` 넷)의 줄은 v27처럼 따로
    두었다가 되돌린다. 에이전트 세션과 공유 프로세스의 Pane도 다시 잇는다.
  - 화면: 작업 화면의 새 Pane 목록과 view Pane 요청에도 Antigravity를 넣는다. 옛 화면의 나누기 메뉴는 main 그대로다.
  - 충돌한 문서(PI-D021, WV0-D016·D017)는 이 줄기의 내용(미리보기 계약은 별도 module)에 main의 운영 반영 날짜만 더한다.
- 남는 문제: 운영 DB(main, v20 = Antigravity)를 이 줄기 build로 옮기면 v20이 이미 있다고 보고 Agent Platform v20을
  건너뛴다. 운영을 재기획 줄기로 옮기기 전에 번호 갈림을 푸는 migration을 따로 정한다(그때의 결정). naru-v2·naru-v2-ui
  DB는 처음부터 이 줄기라 문제가 없다.
- Antigravity를 실제로 띄우려면 instance intent에 `antigravityExecutable`이 있어야 하고(`docs/DECISIONS.md` D026), 그
  변경은 Host 재시작이다. 대화 재개용 전역 agy plugin은 primary 때 이미 설치되어 있다. intent에 없으면 Pane을 만들 때 `ANTIGRAVITY_EXECUTABLE_MISSING`으로 거절한다.

## AP-D094. Antigravity를 방의 작업자 runtime으로 붙인다 (ACP, AP-D011 보완)

- 상태: proposed (2026-12-09). 사용자 "아직 D에는 안 들어갔나보네? 얘가 agy를 터미널로 띄우고 있음" 뒤 "방 작업자로"를
  골랐다. 근거는 validation/antigravity.md(Antigravity CLI 1.5.27의 `agy acp`).
- 배경: AP-D093은 사람이 여는 Antigravity Pane만 들였다. 방의 작업자와 에이전트 대화 목록은 Claude·Codex만 알아서, 방에서
  "neon(agy)에게 맡겨봐"를 받은 Claude 작업자가 공유 프로세스 터미널에 agy를 직접 띄우고 폴더 신뢰 화면을 키 입력으로
  넘겼다. Naru는 그것을 참가자로 보지 못한다(이름, 말, 멈춤, 권한 요청이 없다).
- 결정:
  - runtime 값 `antigravity`를 더한다(`AgentRuntimeSchema`, 추가형). 맡는 역할은 worker, specialist, reviewer다. 총괄
    (project-orchestrator, main-orchestrator)은 Claude·Codex 그대로다. 읽기 전용(AP-D089)을 agy에서 아직 정하지 않았다.
    다른 프로젝트에 작업자를 부를 때 그 프로젝트에 총괄이 없으면 총괄은 Claude로 뜬다.
  - 실행: Claude runner(AP-D011)와 같은 꼴이다. 에이전트마다 접힌 Pane(종류 `antigravity`, 실행 프로필
    `antigravity-agent`)이 Host의 `antigravity` 프로필에서 Node runner(`antigravity-agent-runner`)를 띄우고, runner가
    `agy acp`를 자식으로 두고 ACP(JSON-RPC, stdio)로 몬다. Pane은 상태 console이다(대화 원문 없음). 쓰기 차례는
    stop-resume이다. TUI로 열기는 이번에 하지 않는다.
  - Host 쪽: `antigravity` 프로필의 실행기가 runner 채널(`NARU_RUNTIME_SOCKET`, `NARU_RUNTIME_TOKEN`)을 넘기도록
    `antigravity-launch` 응답에 `environment`를 더한다(Claude와 같은 추가형). runner는 그 값과 전역 agy plugin의 hook
    bootstrap을 자기 환경에서 지우고 agy에 넘기지 않는다. 그래서 agy plugin hook은 에이전트의 agy에서 움직이지 않는다.
  - 대화: `session/new`(새로) 또는 `session/load`(이어 가기, 이력을 다시 받는다). 실패하면 `session/resume`, 그것도
    실패하면 새 대화로 시작하고 `conversation-ready`로 새 번호를 알린다. 역할 지침은
    `_meta.antigravity.systemPrompt.append`로 준다. 한 차례는 `session/prompt` 하나이고 `stopReason`으로 끝을 안다.
    멈춤은 `session/cancel`이다.
  - Naru 도구: Claude·Codex와 같은 stdio `agent-mcp-cli`(socket과 capability는 env)를 `mcpServers`로 준다. MCP 도구
    호출도 권한 요청으로 오는데, 서버 이름이 `naru`이면 runner가 바로 허락한다(Naru가 capability로 막는다, AP-D089와
    같은 이유). 나머지 권한 요청(파일 쓰기, 명령)은 사람의 승인 흐름(AP-D017)으로 간다.
  - 모드: `auto`(사용자 결정, 2026-12-09). ACP로 띄운 agy는 사람이 따로 정한 모드가 없어 `default`로 뜨고, 쓰기와
    명령마다 승인을 묻는다. D는 승인 요청을 방에 보여 주지 않아서(옛 화면 C에만 나온다) 작업자가 멈춘다. 확인해 보니
    `accept-edits`는 명령만, `auto`는 파일 쓰기·`ls`·`git init`을 묻지 않았다. Claude 작업자(사람의 auto 모드)와 Codex
    작업자(사람의 `auto_review`)가 지금 도는 방식과 같다. runner가 대화를 연 뒤 `session/set_mode`로 바꾼다.
  - 모델: 사람의 agy 설정(`~/.gemini/antigravity-cli/settings.json`의 `model`, 모델 이름)을 따른다(사용자 결정).
    ACP는 그 설정을 스스로 적용하지 않아 기본(Gemini 4 Neon High)으로 뜬다. runner가 이름으로 모델 목록에서 찾아
    `session/set_model`로 맞춘다. 못 읽거나 못 찾으면 agy 기본 그대로다.
  - 지침(모든 runtime): 방에는 `say`로 한 말만 보이고 그냥 답한 글은 아무도 못 본다. 사람의 말로 깨면 먼저 한두 줄로
    무엇을 알아들었고 무엇을 할지 말한 뒤 일한다. 실제 agy 첫 인수에서 작업자가 사람에게 한마디도 없이 작업 만들기,
    작업자 부르기, 파일 고치기까지 한 것을 보고 더했다.
  - 이력: ACP에는 쪽 단위 이력 읽기가 없다. runner가 `session/load`의 replay와 그 뒤의 진행을 메모리에만 들고, Codex의
    차례 모양(`items`)으로 돌려준다. 화면은 그대로 그린다. Naru는 저장하지 않는다(AP-D002).
  - DB v37: `agent_sessions`와 `agent_runs`의 `runtime` CHECK에 `antigravity`를 더한다. 두 표를 다시 만들면 이 표를
    가리키는 외래 키 27개를 모두 따로 두었다가 되돌려야 한다. 허용 값을 넓히는 것은 저장된 줄을 바꾸지 않으므로, SQLite가
    그런 변경에 안내하는 대로 `writable_schema`로 표 정의의 CHECK 문구만 바꾸고 `schema_version`을 올린다. 그 순간에만
    better-sqlite3의 defensive를 끈다. 시험은 v36 DB에서 줄과 외래 키가 그대로인지와 `integrity_check`를 본다.
- 계약: v1 index(`AgentRuntimeSchema`), room module(방 열기 요청의 `runtime`), Naru 도구 `call_worker`의 `runtime`,
  runner 채널의 plan(`runtime: "antigravity"`), `antigravity-launch` 응답의 `environment`. 모두 추가형이다. v1 index가
  바뀌므로 배포는 Host 재시작이다. 옛 화면의 관리 에이전트 만들기 요청은 그대로 Claude·Codex다.
- 화면: 줄기 화면의 새 일 입력칸(넓은 화면)에 작업자 고르기(기본 작업자, Claude, Codex, Antigravity)를 둔다. 좁은
  칸과 휴대폰에서는 입력칸의 자리를 위해 두지 않는다. 그때는 방에서 "Antigravity로 불러 줘"라고 하면 작업자가
  `call_worker`로 부른다. 이름표는 "Antigravity"다. 옛 화면의 "TUI에서 직접 이어받기"는 Antigravity에 없다.
- 하지 않는 것: Antigravity 총괄, TUI로 열기, 사람이 연 Antigravity Pane을 에이전트 대화 상대로 넣기, agy plugin
  hook으로 관찰하기.

## AP-D095. 사람의 말은 받는 쪽이 받을 때까지 회색으로 기다리고, 받은 자리에 선다 (AP-D088 보완)

- 상태: accepted (2026-12-10, 사용자 "ㄱㄱ"로 커밋·배포 승인). 2026-12-09 사용자 "내가 말하는게 pearl에게 좀
  느리게 전해지나? 내가 보낸거 다음 답장이 딴소리여서" 뒤 "내 답이 전해지기 전에 나온 출력이 내 말 위로
  올라가야지. 내 말이 회색으로 있다가 읽으면 그때 보내지는 느낌".
- 배경: pearl이 6분 넘게 한 차례를 도는 중에 사람이 말했다. Naru는 도는 차례에 말을 끼워 넣지 않으므로(AP-D011)
  말은 그 차례가 끝난 뒤 다음 차례로 갔다(약 1분 35초 뒤). 그 사이 pearl이 앞 일의 진행을 한 번 더 말했고, 그 말이
  사람의 말 아래에 있어 그 말에 대한 딴소리로 읽혔다.
- 결정:
  - 사람이 방이나 프로젝트 자리에서 말하면, 받는 에이전트마다 "받음" 줄을 남긴다(`agent_talk_receipts`, 받은 시각은
    비움). `all`은 방 사람 모두다. 치운 에이전트와 native는 빼다.
  - 깨우기가 그 말을 담은 차례를 넘기면(런타임이 받아들인 때) 그 에이전트의 받은 시각을 적는다. 지시·인계 받은
    기록(AP-D069, AP-D074)과 같은 자리다.
  - 사람의 화면(방, 프로젝트 자리)에서만 사람의 말에 받은 기록(`receipts`)을 붙인다. 에이전트가 읽는 `read_room`은
    그대로다.
  - 화면: 아무도 받지 않은 말은 맨 아래에 회색(점선)으로 두고 "<이름>에게는 하던 일을 마치면 전해져요"(받는 쪽이 일하는
    중) 또는 "<이름>에게 전하는 중이에요"를 붙인다. 누가 받으면 처음 받은 시각의 자리에 보통 말로 선다. 그래서 그 사이
    에이전트가 한 말은 사람의 말 위에 있다. 기다리는 말은 늘 끝에 있으므로 받는 순간 자리가 옮겨지지 않는다(보던 자리를
    밀지 않는다).
  - 도는 차례에 말을 끼워 넣기(도구 호출 사이)는 하지 않는다(AP-D011 그대로). 급하면 [끼어들기]다.
- DB v38: 새 표 `agent_talk_receipts`만 만든다. v38 이전의 말에는 줄이 없어 지금처럼 말한 자리에 선다.
- 계약: room module의 `Talk.receipts`(선택, 추가형). v1 index는 그대로라 배포는 Naru만 다시 시작한다.
- 함께(사용자 요청): 입력하던 글을 이 기기에 저장한다(방, 카드 답, 질문 답, 프로젝트 자리, 새 일). 보내면 지우고, 2주
  지난 글은 버린다.

## AP-D101. 질문과 진척은 방 안의 구체적인 일에 연결한다

- 2026-12-12, AP-T39 독립 실험. AP-D034, AP-D087, AP-D091을 보완한다. 다른 실험의
  AP-D096~~100과 DB v39~~40은 사용하지 않는다.
- 한 방에서 답을 기다리거나 일하는 동안에도 다른 방과 같은 방의 독립 작업을 살핀다.
  열린 요청의 `blockingTaskIds`와 끝나지 않은 선행 작업, 사람이 잡은 일과 실행 승인 대기는
  재촉하지 않는다. 방에서 낸 요청과 가로막는 작업은 같은 방에 속해야 한다. 작업을 만들기 전에는
  아직 전달하지 못한 사람의 말이 있을 때만 확인한다. 대화가 조용한 시간만으로 판단하지 않는다.
- 처음에는 쉬는 담당자에게 한 번 확인시킨다. 검토 누락, 담당자 부재 등 조율이 필요하면 총괄에게
  알린다. 한 주기 더 움직이지 않으면 사람에게 한 번 알린다. 기존 writer·hold와 교환 한도를 지키며
  외부 작업을 재실행하지 않는다. 재시작 뒤에도 같은 정지 구간에는 추가로 보내지 않는다.
- 일반 방 이벤트마다 총괄을 깨우는 기본 동작을 끈다. 명시적으로 부른 말, 합치기 요청, 조율이 필요한
  멈춤과 장애는 계속 전달한다. 기존 관찰 실험은 양의 시간당 한도를 지정해서 비교할 수 있다.

## AP-D102. 답한 질문, 본 판, 고른 판을 따로 보존한다

- AP-D050, AP-D079, AP-D085를 보완한다. 같은 선택지 이름이라도 차수가 달라지면 답을 받지 않는다.
  본 판은 요청한 작업 자리의 현재 판과 같아야 하고, 고른 판은 해당 차수의 선택지에서 서버가 구한다.
  오래된 대안을 명시적으로 고를 수 있다. 선택에 덧붙인 말은 함께 전달한다. 같은 이름의 선택지 두 개는
  금지한다. 변경된 요청은 대조 후 다시 답한다. 이전에 쓰던 글은 새 차수로 옮기지 않는다.
- 작업자가 요청을 보낼 때 확인한 결과와 긴급 사유를 따로 보낼 수 있다. 각각 작업자가 보고한 근거다.
  기한이나 피해가 적힌 긴급 요청을 먼저 보이고 한 방의 나머지 요청도 각각 답할 수 있게 한다.
  사람이 터미널을 돌려주면 판이 없고 한 번도 고치지 않은 첫 질문만 함께 닫는다.
- `get_handoff_status`와 `list_drafts`로 실제 선택을 ref와 연결한다. 파일을 자동으로 덮어쓰지 않는다.
  작업자가 선택한 판과 이후 변경을 확인하고 이어간다.

## AP-D103. 사람이 정한 기준과 검토한 커밋을 합치기에 반영한다

- 프로젝트 기준은 사람이 프로젝트 자리에서 직접 쓰고 고치고 철회한다. 다음 차례와 `read_room`에
  자기 프로젝트의 현재 기준만 전달한다. 일회성 선택, 읽음, 질문, 답변에서 설정이나 승인 권한을
  추론하지 않는다. 총괄에게 사람의 답을 작성하는 권한을 추가하지 않는다.
- 방 작업에서 정확성·의도 검토는 모두 필요하다. 통과 판정은 검토한 전체 커밋과 현재 지시 버전을
  함께 제출한다. 지시 버전은 목표와 작업, 승인한 계약, 프로젝트 기준의 개정 번호, 방에서 사람이
  새로 한 말과 결정에 결합한다. 일반 대화인지 요구 변경인지 자동 분류하지 않고 새 지시로 취급한다.
  수정 요구, 미해결 질문, 달라진 커밋·지시가 있으면 승인과 합치기를 보류한다. 합치기 직전 다시 검사하고
  그 커밋을 Git에 지정한다. 사람 승인과 총괄 허락이 각각 필요하다.
- 같은 프로젝트의 서로 다른 방에서 열린 합치기 요청이 같은 파일을 고치면 총괄이 한 번에 한 쪽만
  허락한다. 먼저 허락받은 작업이 끝나거나 허락이 풀리면 남은 건을 다시 살핀다. 동일 파일은 조율
  신호다. 줄 단위 충돌 여부는 Git이 최종 판단한다. 외부에서 수행하는 Git 명령까지 통제하지 않는다.

## AP-D104. 돌아온 사람이 확인할 내용과 결정할 내용을 구분한다

- AP-D092를 보완한다. 별도 경로의 새 앱은 줄기에서 시작한다. 첫 방문에는 최근 하루, 그 뒤에는
  이 기기에서 명시적으로 읽은 시점 이후의 작업 결과, 시험 보고, 답변 전달과 확인, 멈춤과 미리보기
  복구를 보여 준다. 미해결 경고는 읽어도 남는다. 단순 소식은 결정 건수에서 뺀다. 첫 화면에서
  원래 부탁, 어긋난 결과, 영향을 받는 일, 따로 할 일과 선택을 함께 본다.
- 재촉을 보냈다는 사실만으로 재개를 표시하지 않는다. 해당 작업의 후속 활동이나 미수신 지시 전달을
  확인한다. 미리보기는 자동 재시작한 프로세스가 응답할 때만 복구로 표시한다. 포트 재사용과 새로운
  포트를 구별한다. 커밋과 화면 캡처의 판은 서로 다른 정보다.
- 단일 제어권과 기존 인증 경계를 유지한다. 새 앱은 별도 Host와 빈 DB를 쓴다. 기존 앱의 DB나
  브라우저 화면 선택을 이사하지 않는다. 호환성은 [아키텍처](ARCHITECTURE.md#ap-t39-다녀온-사이)에 기록한다.

## AP-D105. 돌아온 사람에게 지금 필요한 일부터 보여 준다

- AP-D081·087·092·104를 보완한다. 방의 기본 작업 탭은 **지금**이다. 내 차례, 맡긴 일과 내가 마지막으로
  한 말, 실제 진행 기록, 최근 보고를 보여 준다. 휴대폰에서는 방 위의 **지금**을 누른다.
- 계획은 필요할 때 공유한다. 문서를 읽어야 다음 작업을 시작하는 절차를 두지 않는다. 사람이 먼저 검토해
  달라고 한 경우와 기존 권한·안전·합치기 승인 절차는 그대로 지킨다.
- 합치기에는 바뀌는 내용과 검토·허락 상태를, 질문에는 선택과 문제가 된 결과를 먼저 둔다. 지시 변경,
  검토 실패, 충돌, 보류와 시험 실패는 펼치기 전에 알린다. 지금 승인할 수 없는 합치기는 대기로
  표시하고 내 차례에서 뺀다. 보류는 계속 가능하다. 긴급 조치와 보안·외부 작업, 터미널 요청은
  원문과 위험을 줄이지 않는다. 원문을 열거나 질문으로 이동하는 동작으로는 답하거나 승인할 수 없다.
- 에이전트는 사람에게 미치는 영향을 첫 문단에 쓴다. 지난 글에는 원문 앞부분이나 작업 제목을 쓰고
  전체 근거는 열어 본다. 문서 탭은 선택한 문서와 연결된 질문만 보여 준다. 변경 탭에서는 작업과 시험
  결과를 먼저 읽고 필요한 파일의 차이만 연다.

## AP-D106. 총괄 보류와 내부 메시지 한도는 진행 상황에 둔다

- AP-D090·091·092·105를 보완한다. 총괄이 허락한 뒤에만 사람에게 합칠지 묻는다. 총괄 확인 중,
  총괄 보류, 다른 방이 먼저일 때는 줄기와 내 차례에서 뺀다. 방에서 상태와 근거를 볼 수 있다.
  총괄의 답이 없을 때만 대리 허락을 따로 열 수 있다. 보류는 해당 프로젝트 총괄이 같은 요청에서
  해제한다. 해제해도 사람의 승인이 필요하다.
- 마지막 사용자 발언 이후 작업자 간 메시지 12개는 반복 대화를 막는 한도다. 한도에 닿은 사실만으로
  일이 멈췄다고 판단하지 않는다. **지금**에서 한도와 새 메시지의 영향을 확인할 수 있다. 사용자에게
  한도 초기화용 답변을 요구하지 않는다. 새 지시는 여전히 재검토 대상이다.

## AP-D107. 방별로 마지막으로 읽은 자리에서 이어 간다

- 2026-12-13. AP-D092·095·104·105를 보완한다. 줄기의 **다녀온 사이**에는 마지막 방문 이후
  달라진 결과와 사용자가 확인할 일을 방마다 한 줄씩 먼저 보여 준다. 막힘, 시험 실패와 검토 지적을
  먼저 알린다. 작업자가 보낸 결론과 실제 상태 변화를 쓰고, 추정한 진척이나 별도 모델 호출은 없다.
- 방을 열면 첫 미확인 발언에 구분선을 놓는다. 그 자리에서 시험 결과, 작업 분기와 질문을 열 수 있다.
  위에서 읽는 동안 새 대화가 와도 위치를 유지한다. 마지막 위치로 바로 갈 수도 있다. 프로젝트 총괄
  대화도 별도의 읽음 위치를 가진다.
- 위치는 브라우저와 앱 경로별로 관리한다. 첫 방문은 최근 하루와 마지막 내 발언을 기준으로 삼는다.
  방 목록이나 가려진 대화, 비활성 탭은 읽음 처리하지 않는다. 방별 읽음, 최근 기록 읽음, 에이전트의
  수신 확인, 질문에 대한 답과 실행 승인은 각각 독립적이다.

## AP-D108. 작업은 워크트리에서 끝나고, 합치기는 사람이 지도에서 고른다

- 2026-12-13. v4 방에 대해 AP-D090·092·103·105·106의 실행 주체와 시점을 변경한다. 같은 커밋과
  현재 지시에 대한 정확성·의도 검토가 통과하고 차단 질문이 없으면 워크트리의 검토 중 작업은 완료다.
  다음 작업이 이 결과를 쓸 때는 해당 워크트리에 있다는 점을 고려한다. 합치기 요청이나 사람의
  차례를 만들지 않는다. 방을 끝내도 합치지 않은 워크트리를 보관한다.
- 프로젝트별 지도에서 실제 분기점, 작업과 기준의 커밋 차이, 양쪽 및 다른 작업과 겹친 파일,
  함께 들어갈 다른 분기의 커밋을 확인한다. 파일 겹침만으로 Git 충돌을 단정하지 않는다.
  사용자가 고른 분기의 **합치기 준비**가 총괄에게 순서를 묻는다. 총괄의 허락만으로는 실행되지
  않는다. 같은 지시와 커밋에 대한 총괄 보류는 유지하며, 답이 없을 때만 기존 대리 허락을 지원한다.
- 제어권을 가진 사람이 지도에서 대상 브랜치까지 확인해야 로컬에서 합친다. 검토·지시·차단 질문·
  겹친 작업의 순서·출발 및 대상 커밋을 다시 확인한다. 충돌한 요청은 새로 준비해야 한다. 원격에
  보내지 않는다. 워크트리 정리는 해당 작업 자리의 병합 영수증과 기존 정리 조건을 모두 요구한다.
- 종료 뒤 다시 고르려면 그 종료 시점을 담아 준비한다. 검토가 유효하면 작업자를 다시 시작할 필요가
  없다. 새 지시로 다시 열면 이전 검토와 승인은 만료된다. 중지한 방은 재개 전까지 합칠 수 없다.
  예전 요청의 승인을 새 지도에 이전하지 않는다. 방 밖의 작업 흐름은 기존 계약을 따른다.
