# Private Ingress v0 기술 아키텍처

## 1. 구조

```text
LAN / WireGuard browser
        |
        | exact private HTTPS/WSS
        v
+--------------------------------------+
| Workstation Gateway                  |
| direct-private-tls listener adapter  |
| source IP / TLS / Origin / auth      |
+------------------+-------------------+
                   | exact loopback HTTP
                   v
+--------------------------------------+
| Naru App Server/Web                  |
| GatewayPrincipal verifier            |
+------------------+-------------------+
                   | app credential + scoped caller
                   v
+--------------------------------------+
| DurableSession Host                  |
| private UDS, PTY/runtime/sequence     |
+--------------------------------------+
```

별도 reverse-proxy process를 v0 필수 구성으로 추가하지 않는다. 현재 Gateway의 loopback browser
listener를 discriminated listener adapter로 확장해 direct mode에서는 Gateway가 TLS와 실제 client
socket을 직접 소유한다. 이로써 trusted proxy와 forwarded client identity라는 새 신뢰 경계를 만들지
않는다.

## 2. listener adapter

```ts
type GatewayIngressV0 =
  | {
      readonly kind: "loopback-proxy";
      readonly network: "tailscale-serve" | "trusted-proxy";
      readonly listenHost: "127.0.0.1";
      readonly listenPort: number;
    }
  | PrivateIngressV0;
```

- `loopback-proxy`는 동결된 Tailscale Serve happy path를 보존한다.
- `direct-private-tls`는 WireGuard/trusted LAN의 first-party adapter다.
- 한 instance는 하나의 `canonicalBrowserOrigin`과 하나의 active browser listener를 가진다.
- Inventory에는 두 mode의 profile을 모두 보존할 수 있지만 v0 runtime selection은 정확히 하나다.
- mode별 forbidden field를 strict schema로 거부하고 자동 fallback하지 않는다.
- Gateway private config v2는 `browserIngress: GatewayIngressV0`를 하나만 요구한다. 기존 config v1은
  explicit legacy loopback adapter로 계속 읽지만 direct mode로 추론하거나 변환하지 않는다.
- Direct adapter는 `@naru/tls-material`의 검증을 사용하는 기본 provider에서 initial TLS server options를
  받고, material이 없거나 invalid이면 bind 전에 실패한다. Provider는 exact file reference를 주기적으로
  다시 검증하고 valid candidate만 last-known-good context와 원자 교체한다.

예상 코드 경계:

```text
packages/contracts/src/private-ingress/v0/index.ts
packages/contracts/src/private-ingress/v0/test-vectors.ts
packages/tls-material/src/index.ts
apps/workstation-gateway/src/config.ts
apps/workstation-gateway/src/listeners/loopback-http.ts
apps/workstation-gateway/src/listeners/direct-private-tls.ts
apps/workstation-gateway/src/listeners/tls-material.ts
apps/workstation-gateway/src/listeners/source-policy.ts
apps/workstation-gateway/src/ingress/doctor.ts
```

기존 Naru TLS manager의 검증·last-known-good 상태기계는 production generation pointer와 ACME provider
책임에서 분리해 `@naru/tls-material`로 옮긴다. Naru adapter는 기존 `current.json` generation 형식과
strict no-symlink publication을 유지하고, Gateway adapter는 declared reference의 최종 `realpath`가
approved root 안에 있을 때만 renewal symlink를 허용한다. app-managed Naru와 gateway-managed Naru가
같은 external listener를 동시에 소유하지 않는다.

## 3. ownership

| 자원                                | 소유자                  | package 동작                           |
| ----------------------------------- | ----------------------- | -------------------------------------- |
| private DNS·WireGuard·route         | user                    | inspect/doctor only                    |
| certificate/key material·renewal    | user/external job       | validate/read/hot reload only          |
| TLS termination·listener            | Gateway package         | plan/apply/status/reconfigure/rollback |
| Passkey/session/Origin/CSRF/WS auth | Gateway                 | fail-closed enforcement                |
| Project/Pane/app authorization      | Naru                    | signed principal 검증 후 처리          |
| PTY/runtime/terminal state          | DurableSession Host     | private app credential로 처리          |
| production-specific values          | private instance config | public source/history에 기록 금지      |

`tlsOwner`라는 단일 표현은 termination, material과 renewal ownership을 충분히 설명하지 못하므로
PrivateIngress config에서 세 책임을 분리한다. Workstation v0 envelope 자체는 변경하지 않는다.

## 4. request path

1. Gateway가 exact local private address에서 TLS handshake를 수행한다.
2. handshake 전에 유효한 current secure context가 없으면 연결을 수락하지 않는다.
3. 실제 socket source가 명시적 exact IPv4 또는 canonical private IPv4 CIDR allowlist에 없으면
   TLS `secureConnection`에서 socket을 응답 없이 닫아 정적 asset을 포함한 모든 request와 upgrade를
   거부한다. IPv4-mapped IPv6를 IPv4로 추론하지 않는다.
4. 모든 request의 exact Host와 제공된 Origin을 검사하고, unsafe HTTP와 WebSocket에는 Origin을
   요구한다. Direct mode의 inbound proxy·identity header는 인증 전에 거부하며 loopback mode와
   upstream에는 기존 sanitizer를 방어 심층화로 유지한다.
5. Gateway Passkey/session/CSRF 또는 WebSocket upgrade auth를 검증한다.
6. Gateway cookie를 제거하고 short-lived app-scoped signed principal을 만든다.
7. exact loopback Naru upstream으로 HTTP 또는 WebSocket을 전달한다.
8. Naru verifier와 app authorization을 통과한 요청만 Host caller context를 얻는다.

IP/CIDR allowlist는 user identity가 아니며 Passkey를 생략하거나 Gateway principal capability가 되지
않는다. CIDR membership도 inbound forwarding header가 아닌 actual socket remote address로만 판정한다.

Browser listener는 header 16 KiB·64 fields, header receipt 5초, request receipt 30초, keep-alive 5초와
socket당 100 request 상한을 고정한다. 기존 configured HTTP body limit, WebSocket 4 MiB payload와
1 MiB/64-message pending queue도 유지한다. Passkey/bootstrap endpoint는 실제 socket source당 분당
20회, 전체 분당 100회로 제한하고 source bucket을 bounded memory에만 둔다. 제한 결과는 기존 generic
browser failure code를 사용하며 source나 header 값을 log하지 않는다.

## 5. lifecycle과 health

- browser listener와 admin UDS를 분리한다.
- admin status/receipt는 owner-only local 경계에만 둔다.
- liveness는 process 생존, readiness는 config/listener/TLS/upstream/profile 일치를 판정한다.
- TLS reload는 candidate를 별도 parse·verify한 뒤 secure context를 원자 교체한다.
- invalid reload는 current context와 connection을 유지하고 redacted degraded state를 남긴다.
- last-known-good context가 만료되면 browser와 owner-only admin readiness의 TLS check를 내리고 raw
  connection gate에서 새 TLS handshake를 거부한다. 이미 upgrade된 WSS와 Host PTY는 종료하지 않는다.
- Direct material은 10초 주기로 다시 읽되 같은 byte digest는 unchanged로 처리한다. 연속된 같은 failure는
  한 번만 구조화 log에 남기며 raw path, Origin, provider error와 material byte를 기록하지 않는다.
- Gateway/Naru restart는 Host-owned PTY를 종료하지 않는다.
- Host restart 뒤 process continuity를 주장하지 않고 Session을 honest stopped로 복구한다.

## 6. transaction과 rollback

```text
private intent
  -> read-only plan + digest
  -> user approval
  -> immutable candidate/config
  -> ownership/port/cert/upstream preflight
  -> launch
  -> local readiness
  -> private HTTPS/WSS doctor
  -> immutable receipt
```

Distribution v1 intent·receipt와 Tailscale Gateway config v1은 역호환 경계로 계속 읽고
rollback한다. Direct mode는 owner-only `PrivateIngressV0` file에서 distribution v2 intent를 만들고
Gateway config v2를 render한다. 두 version을 혼합하거나 invalid direct intent를 loopback으로
fallback하지 않는다.

Plan fingerprint는 operation, normalized private-ingress digest, artifact source commit/manifest/payload,
rendered config, current receipt·service·managed file, active interface, normalized DNS answer, TLS material
revision/expiry와 exact listener availability를 결합한다. Release-local maintenance worker가 같은
preflight를 다시 실행해 하나라도 달라지면 stale approval을 거부한다.

apply 실패는 package-owned candidate만 정리하거나 이전 receipt로 복귀한다. DNS, WireGuard,
certificate generation과 legacy service를 자동 수정하거나 제거하지 않는다. canonical port cutover는
기존 service backup·active PTY 확인·독립 rollback 경로가 준비된 별도 production 승인 작업이다.

`status`는 current receipt, maintenance와 service state를 read-only로 보고한다. `doctor`는 Host UDS,
Naru loopback, Gateway admin, private ingress preflight와 direct HTTPS readiness를 검사한다. Server listener
address가 source policy에 없으면 그 경계를 우회하지 않고 approved external browser source의
PI-07 검증이 필요하다고 보고한다.

## 7. Public source와 private instance state

```text
public Naru repository
  - clean allowlisted source and history
  - DurableSession/Gateway/Naru source and tests
  - generic contract/security/self-hosting docs
  - no real instance values or production evidence

operator-private state
  - runtime intent/config, credentials and database
  - certificate, receipt, logs and release evidence
  - optional pre-existing deployment rollback inventory
```

Feature development와 release candidate는 public repository의 worktree에서 수행한다. Runtime config와
acceptance evidence는 source 밖 operator-owned 경계에 둔다. Source commit을 준비하거나 공개하는 행위는
production operator가 그 commit을 허용하거나 service를 변경한다는 뜻이 아니다.

PI-05는 generic distribution·maintenance 계약과 source transition 검증 절차를 제공한다. Production
tooling은 exact repository, commit과 artifact를 별도로 승인해야 하며 admission이 맞지 않으면 manual
stop/deploy로 우회하지 않는다.

## 8. 병렬 개발 구조

`PI-00`은 기준선 이동 작업이므로 단독으로 끝낸다. 완료 뒤 새 public repository에서 다음 lane을
병렬로 운용할 수 있다.

| lane        | primary scope                                  | 시작 gate                             |
| ----------- | ---------------------------------------------- | ------------------------------------- |
| Ingress     | contracts, Gateway, distribution               | PI-00 완료 후 PI-01                   |
| Mobile UI   | `apps/web` terminal/input UI                   | PI-00 완료 후 T52 또는 선택한 한 작업 |
| Activity    | Naru server/web Codex lifecycle                | PI-00 완료 후 T53                     |
| Integration | root config, lockfile, shared docs, merge gate | 항상 단일 owner                       |

Mobile UI lane의 T29/T44/T46/T48/T52는 같은 terminal surface와 E2E를 많이 공유하므로 lane 안에서는
한 번에 하나만 구현한다. Activity lane은 T53 계약을 먼저 고정한 뒤 T54를 합친다. T55는 T53뿐
아니라 PI-05의 새 distribution/maintenance 경계까지 완료된 뒤 시작한다.

PI-07 actual staging이 시작되면 pinned release branch를 freeze한다. 다른 worktree 개발은 계속할 수
있지만 PI-08 cutover가 끝날 때까지 release branch에 merge하거나 production에 배포하지 않는다.

## 9. 미리보기 출입구 (PI-D021)

`previewPorts`가 있는 app마다 Gateway가 canonical listener와 같은 exact 주소의 다른 port에 listener를
하나씩 더 연다. v0 request path(4절)는 그대로이고, 미리보기 listener는 아래만 다르다.

1. TLS handshake, source admission과 header·timeout 상한은 canonical listener와 같다. certificate
   reload는 canonical listener와 함께 적용한다.
2. exact Host는 그 미리보기 출처의 host다. 제공된 Origin은 그 미리보기 출처여야 하고, unsafe HTTP와
   WebSocket에는 Origin을 요구한다. CSRF header는 요구하지 않는다.
3. `/_gateway/preview/enter`만 ticket을 받는다. 다른 요청은 그 port의 미리보기 cookie로만 인증하고,
   매번 ticket을 만든 Gateway session이 유효한지 다시 확인한다. 이 확인은 session의 idle 시간을
   늘리지 않는다.
4. Gateway가 소유한 cookie를 지우고, `origin`이 미리보기 출처이며 `previewBinding`을 담은 미리보기 principal을
   만든다.
5. app의 exact loopback upstream에 `/_gateway/preview` 뒤에 원래 경로를 붙여 전달한다. WebSocket은
   browser가 낸 subprotocol을 upstream에도 내고, 두 쪽이 고른 값이 다르면 닫는다.
6. 응답에서 upstream의 `X-Frame-Options`와 Gateway 소유 이름의 `Set-Cookie`를 빼고
   `frame-ancestors <canonical Origin>` policy를 더한다.

미리보기 listener를 열지 못해도 canonical listener는 계속 받는다. Gateway는 readiness의 `preview`를
false로 답하고 15초마다 다시 연다. ticket과 미리보기 session은 memory에만 두므로 Gateway를 다시
시작하면 끝난다. canonical Origin의 화면이 새 ticket으로 다시 들어온다.

검증: `apps/workstation-gateway/test/preview.integration.test.ts`, `listener.test.ts`, 그리고 실제
browser로 Gateway에서 개발 서버까지 가는 `pnpm test:e2e:preview`.
