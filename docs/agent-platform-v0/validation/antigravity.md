# Antigravity CLI ACP 검증 결과 (AP-T37 1단계)

- 일시: 2026-12-09, macOS arm64, Node 24
- 대상: Antigravity CLI `1.5.27`의 `agy acp`(Agent Client Protocol stdio server, protocolVersion 1)
- 모델: real model, 기본값 `gemini-4-neon-high`(계정 tier Google AI Pro). 모델 목록 20개(Gemini 4 계열과 Claude 계열)
- 격리: spike가 `127.0.0.1` 임의 port에 bearer header를 요구하는 최소 streamable-HTTP MCP server를 띄우고, owner-only
  임시 작업 폴더에서 `agy acp`를 세 번 따로 띄웠다. Naru, Host, 사용자 agy 설정(`~/.gemini`)은 바꾸지 않았다. 원문
  ACP 기록은 저장소 밖 owner-only 디렉터리에 두었다.
- 재현: `NARU_SPIKE_REAL_MODEL=1 NARU_SPIKE_AGY=<agy 경로> node --import tsx tests/spikes/agent-platform/antigravity-acp.ts`.
  stdout은 종류, 개수, 참·거짓만 찍는다.

## 요약

| #   | 항목                            | 상태 | 근거                                                                                                                                                       |
| --- | ------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `initialize` 능력               | PASS | `loadSession`, session `resume`·`close`·`load`·`list`·`fork`, `mcpCapabilities.http`, `_meta.antigravity.systemPrompt.append`                              |
| 2   | 세션별 HTTP MCP server와 header | PASS | `session/new`의 `mcpServers: [{type:"http", name, url, headers}]`. tool 호출 1번이 bearer header와 함께 도착, 거절 0                                       |
| 2'  | 세션별 stdio MCP server와 env   | PASS | `mcpServers: [{name, command, args, env:[{name,value}]}]`(Naru의 `agent-mcp-cli`와 같은 꼴). tool 호출 1번, env 도착                                       |
| 3   | 지침 덧붙이기                   | PASS | `session/new`의 `_meta.antigravity.systemPrompt.append`로 준 이름을 첫 답에서 말했다                                                                       |
| 4   | 권한 요청                       | PASS | 파일 쓰기(`kind: edit`)와 MCP tool 호출(`kind: execute`, `rawInput.ServerName`)이 `session/request_permission`으로 온다. 선택지 `allow_once`·`reject_once` |
| 5   | 멈춤                            | PASS | 긴 turn의 첫 출력 뒤 `session/cancel` → 3초 안에 `stopReason: cancelled`                                                                                   |
| 6   | 새 process에서 이어 가기        | PASS | `session/resume`(replay 없음) 뒤 앞 대화에서 만든 파일 이름을 기억했다                                                                                     |
| 7   | 이력 다시 받기                  | PASS | `session/load`가 앞 대화를 `user_message_chunk`, `agent_message_chunk`, `tool_call`로 replay한다                                                           |
| 8   | 모드와 모델 바꾸기              | PASS | 모드 `default`·`accept-edits`·`auto`·`plan`. `session/set_mode`, `session/set_config_option`(model), `session/set_model` 모두 ok                           |
| 9   | 세션 닫기와 목록                | PASS | `session/close`, `session/list` ok                                                                                                                         |

## 관찰

- 한 turn은 `session/prompt` 요청 하나이고 응답의 `stopReason`(`end_turn`, `cancelled` 등)으로 끝난다. 진행은
  `session/update` 알림(`agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `usage_update`,
  `session_info_update`, `available_commands_update`)으로 온다.
- `tool_call`에는 `name`(예: `read_file`, `write_file`, `call_mcp_tool`), `kind`(`read`, `edit`, `execute`), `title`,
  `locations[].path`, `args`가 있다. "지금 하는 일" 한 줄은 이것으로 만든다.
- agy는 MCP tool의 schema를 자기 데이터 폴더 아래 server 이름별 파일로 써 두고 `read_file`로 읽는다(권한 요청 없음).
  server 이름이 같은 여러 instance가 동시에 쓰면 schema 파일을 나눠 쓴다. tool 목록이 같은 build끼리는 문제가 없다.
- MCP tool 호출도 권한 요청으로 온다. Naru 도구는 Naru가 capability로 막으므로 runner가 바로 허락한다(AP-D089의
  Codex 총괄과 같은 이유).
- `stderr`는 세 번 모두 0바이트였다. agent 쪽에서 client에게 보내는 다른 요청(`fs/*`, `terminal/*`)은 client 능력을
  꺼 두면 오지 않았다.

## 방 인수 (AP-T37 4단계, `acceptance-rooms.ts`, `NARU_REAL_RUNTIME=antigravity`)

격리 Host 위의 build된 Naru에서, 방을 Antigravity로 연다(총괄은 Claude). 사람 쪽은 HTTP API다.

| 실행                 | 결과    | 근거                                                                                                                                                                        |
| -------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 가짜 agy(`fake-agy`) | 3/3     | D1 작업자가 Naru `say`로 사람에게 답함(Host `antigravity` 프로필 → 실행기 → runner → agy → `agent-mcp-cli`), D1b 쓰기 승인 뒤 파일 씀, D5 멈춤. D2~D4는 가짜가 못 해서 뺐다 |
| 실제 agy 1회차       | D1 실패 | 작업자가 방 읽기, 이름 짓기, 작업·worktree 만들기, beta 작업자 부르기, 파일 고치기까지 했지만 사람에게는 12분 동안 말하지 않았다                                            |
| 실제 agy 2회차       | D1 실패 | 같은 모양(차례의 항목 종류와 Naru 도구 이름만 찍어 확인). 도구 실패 0                                                                                                       |
| 실제 agy 3회차       | **5/5** | 지침(먼저 한두 줄로 답하기, 방에는 `say`만 보임)과 `auto` 모드, 사람의 모델 설정을 넣은 뒤. 아래                                                                            |

3회차(372초): D1 작업자(Antigravity)가 버튼 뒤 28초에 사람에게 답하고 방 이름을 지음. D2 beta 작업자도 Antigravity로
불러 말을 건넴, 총괄 둘이 지켜봄. D3 합치기 요청 둘, 사람 승인 둘, 총괄이 스스로 허락 둘, 둘 다 합쳐짐(리뷰어 셋은
Claude), alpha·beta main에 내용이 들어감. D4 Claude 총괄은 읽기 전용(파일 그대로). D5 멈춤이 에이전트 다섯에 닿음.
사람의 승인 0건(`auto`), 실패한 Naru 도구 호출 0.

찾은 것과 고친 것:

- 사람에게 먼저 답하지 않음 → 모든 runtime의 방 지침에 더했다(AP-D094 지침).
- ACP의 agy는 `default` 모드로 떠 쓰기·명령마다 묻는데 D는 승인을 방에 보여 주지 않음 → `auto`(사용자 결정).
- 모드별 확인(파일 하나, `ls`, `git init`): `default`는 쓰기와 명령 모두, `accept-edits`는 명령만 묻고, `auto`는 묻지
  않았다.
- ACP는 사람의 agy 설정 모델(Gemini 4 Neon (Medium))을 적용하지 않음 → runner가 이름으로 찾아 맞춘다(사용자 결정).
- 인수 도우미가 승인 답에 `idempotencyKey`를 붙여 서버가 형식 오류로 거절하던 오래된 결함(그동안 승인이 뜨지 않아
  드러나지 않았다)과, 시험용 runner launcher가 재시작한 runner를 잊어 프로세스가 남던 결함을 고쳤다.

## 보지 않은 것

- 동시에 둘 이상의 `session/prompt`(Naru가 writer gate로 하나씩 보낸다).
- `--process-per-session`, `--sandbox`, remote agent.
- 로그인이 풀린 상태의 오류 모양(`authMethods`는 응답에 있다).
