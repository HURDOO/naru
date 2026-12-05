# Naru 기술 아키텍처

## Runtime 구조

```text
private HTTPS browser
        |
        v
+-------------------------+
| Workstation Gateway     |  passkey, Origin, CSRF, source policy
+------------+------------+
             | exact loopback + signed principal
             v
+-------------------------+
| Naru server/web         |  Project, Pane, layout, app authorization
+------------+------------+
             | private UDS + scoped app capability
             v
+-------------------------+
| DurableSession Host     |  PTY, runtime, event sequence, control
+------------+------------+
             |
         shell / Codex
```

## Ownership

| 영역                                                          | 소유자              |
| ------------------------------------------------------------- | ------------------- |
| browser authentication, exact Origin과 ingress                | Gateway             |
| Project, Workspace, Pane, Files/Docs/Tasks, Codex semantics   | Naru                |
| Session, PTY, runtime generation, terminal sequence와 control | DurableSession Host |
| DNS, VPN, route, certificate material과 renewal               | instance operator   |
| install receipt, immutable release와 package-owned services   | distribution        |

Gateway assertion, Naru app authorization과 Host capability는 서로 대체할 수 없다. Browser network
접근도 authentication으로 취급하지 않는다.

## 상태와 연속성

- Host는 Session metadata와 active runtime을 관리하고 bounded snapshot 뒤 sequence event를 제공한다.
- attach/control generation이 바뀌면 old input·resize·resume token을 거부한다.
- Naru는 Pane과 Host Session mapping, Codex activity/session projection을 담당한다.
- 새 Codex runtime의 Host PTY 안에서는 bundled launcher와 guardian이 TUI 및 app-server를 함께 소유한다.
  같은 PTY에 둔 TUI WebSocket을 private owner-only UDS relay로 app-server에 투명 중계한다. guardian은
  launcher IPC가 끊기면 두 child를 회수하며 Naru/Gateway restart와는 독립적으로 살아 있다.
- Codex app-server endpoint는 직접 owner-only socket 또는 D012의 단일 deterministic alias만
  허용한다. advertised path의 SHA-256으로 계산한 canonical system tmp의 same-user protected
  socket을 검증하고 연결 전후 identity를 재확인한다. 공유 디렉터리의 sibling 생성은 endpoint 교체로
  취급하지 않으며, global daemon이나 다른 Pane의 socket은 정리하지 않는다. 시작 실패는 경로·원문
  대신 고정 `NARU_CODEX_*` 코드만 해당 runtime의 PTY에 표시한다. Host/relay 자체 UDS 정책은 불변이다.
- relay는 주 user thread의 JSON-RPC request ID, `serverRequest/resolved`, turn lifecycle만 메모리에서
  추적한다. `item/autoApprovalReview/started`·`completed`는 사용자 응답을 요구하지 않는 notification이므로
  pending request에 넣지 않는다. 실제 `requestApproval` RPC가 발행되면 별도 미해소 요청으로 센다.
  ephemeral system thread와 이전 user thread의 늦은 이벤트는 현재 Pane을 덮지 않는다.
  서명된 Host runtime bootstrap과 단조 sequence를 포함한 최신 redacted snapshot 한 개만 Naru private
  UDS로 전송하며, Naru restart 뒤 재전송한다. Naru는 현재 pane/runtime binding과 project cwd를 재검증한
  뒤 activity/session을 반영한다. raw prompt·tool argument·terminal content는 TUI↔app-server 사이에만
  투명 중계하고 activity snapshot·DB·구조화 로그에는 담지 않는다.
- 기존 runtime은 자동 재시작하지 않고 hook-only 관측을 유지한다. 새 relay runtime에서는 request 해소
  hook 추론을 사용하지 않으며, Naru 재연결 시 같은 relay snapshot이 권위 상태를 복원한다.
- Standalone Claude Pane은 CLI의 추가 session settings에 관측 전용 command hook을 주입한다.
  hook subprocess는 원문 JSON에서 lifecycle 종류·session ID·cwd만 추출해 owner-only UDS로 보낸다.
  Naru는 Pane/runtime capability·cwd·현재 session을 검증한 뒤 기존 activity DB/WS 경로로 투영한다.
  이 경로는 Codex relay·Durable Host integration과 분리하며, 후자의 Claude 지원은 별도 결정으로 둔다.
- Antigravity Pane은 agy가 실행 인수로 hook을 받지 않으므로 전역 `~/.gemini/config/plugins/naru/`
  plugin의 정적 handler를 쓴다. handler는 Naru runtime capability(standalone token 또는 Host
  bootstrap)가 환경에 있을 때만 `antigravity-hook-cli`를 실행하고, 그 외에는 입력을 버리고 `{}`만
  출력한다. CLI는 대화 ID·cwd·lifecycle 종류만 추출해 Claude와 같은 activity 경로로 보내고, Host에서는
  `naru-antigravity-v0` integration bootstrap으로 Pane/runtime·cwd를 검증한다(D026).
- Naru 또는 Gateway가 재시작되면 같은 Host runtime에 재attach한다.
- Host restart 뒤 process continuity를 주장하지 않고 persisted Session을 stopped로 표시한다.

## 저장 경계

- SQLite: Project/Workspace/Pane, non-secret view state, activity identity와 migration metadata
- Host private state: Session metadata, app registration과 bounded journal
- memory only: PTY handles, terminal buffer, attachment token, challenge와 live file draft
- never persist: terminal/Codex 원문, browser cookie, capability 원문과 private key

## 배포 경계

Standalone artifact는 pinned Node runtime, application build, license와 manifest를 포함한다. plan과 apply를
분리하고 exact digest 승인 뒤 independent maintenance worker가 package-owned 자원만 변경한다. External
network, DNS와 certificate 상태는 inspect/doctor 대상으로만 취급한다.

Private Ingress v0는 Gateway listener를 `loopback-proxy | direct-private-tls`의 strict adapter로 확장한다.
세부 구현 순서와 freeze gate는 `docs/private-ingress-v0/TASKS.md`가 canonical이다.
