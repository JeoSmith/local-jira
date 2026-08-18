# Local Jira — 에이전트를 위한 안내

파일이 정본(SoT)이고 SQLite는 파생 인덱스인 로컬 이슈 트래커. 의존성 0개, Node 24의
타입 스트리핑으로 `.ts`를 그대로 실행한다.

이 문서는 **여기서 일하다 실제로 사고가 났던 자리**만 적는다. 설계 배경은
`jira-docs/`에, 운영 절차는 `jira-docs/7_operations/`에 있다.

---

## 1. 코드와 보드는 다른 곳에 있다

| 무엇 | 어디 | 브랜치 |
|---|---|---|
| **코드** | `~/orca/workspaces/project-local-jira/https-github.com-JeoSmith-local-jira` | `develop` (최신) |
| 코드 (구) | `~/orca/projects/project-local-jira` | `main` (뒤처져 있음) |
| **보드 데이터** | `~/orca/projects/project-local-jira/.localjira` | `localjira/data` |

`main` 체크아웃에서 `src/`를 읽으면 **낡은 코드를 읽는다.** 한 세션이 실제로 여기서
UI 분석을 끝낸 뒤에야 `develop`에 그 파일이 586줄 더 있다는 걸 알았다. 코드를 읽거나
고치기 전에 `git worktree list`로 어디에 서 있는지 먼저 확인한다.

작업 브랜치는 **`develop` 기준**으로 딴다. PR 대상도 `develop`이다.

## 2. 서버를 띄울 땐 포트를 4173으로

데스크톱 앱(r27)이 **4173**에 붙는다. 그리고 보드는 **단일 writer**(ADR-002)라
서버 하나가 락을 쥐면 다른 서버도, CLI 쓰기 명령도 `E_BOOTSTRAP_BUSY`로 막힌다.

그래서 임의 포트로 서버를 띄우면 **사용자의 앱이 열리지 않는다.** 실제로 그렇게
만들었고, 사용자가 "앱이 안 열린다"고 할 때까지 원인을 몰랐다.

```bash
node src/cli.ts serve --port 4173      # 앱이 이 서버에 붙는다
```

작업이 끝나면 자기가 띄운 서버는 내린다. 앱이 이미 돌고 있으면 새로 띄우지 말고
그 서버를 쓴다 — 앱은 남의 서버를 끄지 않도록 만들어져 있다.

## 3. 보드에 쓰려면 토큰이 필요하다

읽기(`issue list`·`issue show`·`project list`·`index status`·`doctor`)는 토큰 없이 된다.
**쓰기는 전부 토큰을 요구한다**(r13c) — 로컬 실행은 권한이 아니라는 결정(S6-D3)이다.

```bash
export LOCALJIRA_TOKEN="ljp_..."       # 발급 절차: jira-docs/7_operations/cli-token.md
```

토큰은 사람만 만들 수 있다(비밀번호가 필요). 없으면 **사용자에게 요청한다.**
쓰기가 막혔다고 파일을 직접 만들어 우회하지 않는다 — 이슈는 uid(ULID)와
`backlog_rank`(LexoRank)를 서버가 계산해야 해서 손으로 쓰면 깨진다.

`projects/*.yaml` 같은 단순 리소스는 파일로 넣고 `index reconcile` 해도 채택된다(r08b).
그 경로가 필요할 때만 쓰고, 이슈에는 쓰지 않는다.

## 4. 프로젝트가 둘이다 — 어디에 넣을지 먼저 정한다

| 키 | 무엇 |
|---|---|
| `LJ` | Local Jira 자신의 개발 (스토리 r01a~r30) |
| `ORC` | ORCEVOLVES — 별개 제품(Unity 게임). 이 저장소의 코드와 무관 |

ORCEVOLVES 작업을 `LJ`에 넣지 않는다. 한동안 섞여 있었고, 그 때문에 백로그 순서·
스프린트·번다운이 서로 다른 제품의 것을 함께 계산했다.

```bash
node src/cli.ts project list           # 무엇이 있는지
node src/cli.ts issue create --project ORC --type task --title "..."
```

**프로젝트 간 이슈 이관은 지원되지 않는다.** `former_keys`는 한 프로젝트 안의
재키잉(r26)을 전제해서, 프로젝트를 건너뛰면 `allocateKey`가 옛 키의 숫자를 새
프로젝트의 최대 번호로 읽는다(`LJ-65` → 다음이 `ORC-66`). 반대쪽에서는 그 번호가
풀려 재사용되고, 그 순간 alias가 옛 이슈가 아니라 새 이슈를 가리킨다. 꼭 옮겨야
하면 `former_keys`를 비우고, 옛 키가 어디서도 참조되지 않는지 먼저 확인한다.

## 5. 스토리를 추가하면 보드에도 이슈를 만든다

`jira-docs/2_requirements/story/`에 파일을 추가하면 `npm run docs:check`가
**보드에 같은 이슈가 있는지 대조하고 없으면 실패한다.** 문서와 보드가 서로 다른
말을 하던 사고에서 나온 검사다.

## 6. 검증

```bash
npm test              # 전체 (약 3분)
npm run docs:check    # 스프린트 문서·스토리·보드 대조
npm run test:lock     # 락 계약만
```

CI도 이 셋을 돈다. **가드를 새로 만들면 일부러 깨뜨려 확인한다** — 통과가 통과를
뜻하는지 보지 않은 초록은 아무것도 보장하지 않는다. 이 저장소에서 그 확인을
건너뛴 테스트가 여러 번 거짓 초록이었다.

## 7. 보드는 공개된다

`.localjira`는 `origin/localjira/data`로 푸시된다. **보드에 적는 것은 공개 게시다.**
비밀·자격 증명·미공개 정보를 이슈나 코멘트에 쓰지 않는다.

## 8. 커밋 규칙

- 커밋·푸시는 사용자가 요청할 때만.
- `main`/`develop`에서 직접 작업하지 않는다. 브랜치를 먼저 딴다.
- 커밋 메시지는 **왜**를 적는다. 이 저장소의 기존 메시지가 그 형식이다.
