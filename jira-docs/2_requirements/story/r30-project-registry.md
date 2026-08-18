---
title: "신규 프로젝트 등록과 프로젝트 선택 화면"
status: done
owner: 이성훈
created: 2026-08-18
updated: 2026-08-18
related_prd: ../prd/backlog-sprint.md
requirement: R30
milestone: M5
priority: P1
---

# 신규 프로젝트 등록과 프로젝트 선택 화면

> 프로젝트를 만드는 길이 **부트스트랩 한 번뿐**이었다. `localjira init`이 첫 프로젝트를 쓰고,
> 그다음부터는 거절한다 — 그 거절 문구가 이 스토리의 출처다:
>
> > `E_PROJECT_NOT_FOUND` — "Adding a project to an existing board is an M1 API feature,
> > not part of init." (`src/bootstrap/execute.ts`)
>
> 그 M1 API는 만들어지지 않았다. `POST /projects`도, `localjira project create`도 없었고,
> 웹에는 프로젝트라는 개념이 **필터 드롭다운 하나**로만 존재했다.
>
> 그래서 실제로 벌어진 일: 별개 제품인 ORCEVOLVES의 작업이 Local Jira 보드(`LJ`)에
> 섞여 들어왔다. 라벨로 구분하고 있었지만 라벨은 프로젝트가 아니다 — 백로그 순서도, 스프린트도,
> 번다운도 전부 한 프로젝트의 것으로 계산된다.
>
> **저장 계층은 이미 다중 프로젝트를 지원한다.** `projects/*.yaml`을 손으로 넣고 재조정하면
> 그 프로젝트로 이슈가 만들어진다(확인함). 없는 것은 **진입점**이다. 그래서 이 스토리는 저장
> 구조를 바꾸지 않고 API·CLI·화면만 얹는다.

## 사용자 스토리 (User Story)

> **As a** 한 저장소에서 여러 갈래의 일을 굴리는 사람,
> **I want** 보드를 새로 부트스트랩하지 않고 프로젝트를 등록하고, 들어갈 프로젝트를 먼저 고르기를,
> **so that** 서로 다른 일이 한 백로그에 섞여 순서·스프린트·번다운을 함께 흔들지 않는다.

## 인수 조건 (Acceptance Criteria)

### 등록 (API)

- [x] Given 이미 초기화된 보드, When `POST /projects`에 `{key:"ORC", name:"ORCEVOLVES"}`를 보내면, Then **201**과 함께 `projects/ORC.yaml` **1개**가 생성되고, 재시작이나 리인덱스 없이 `POST /issues {project:"ORC"}`가 **`ORC-1`**을 만든다.
- [x] Given `timezone`을 생략, When 등록하면, Then **보드의 기본 프로젝트 타임존을 상속**한다. 1인 보드에서 두 번째 프로젝트가 다른 타임존인 경우는 드물고, 물으면 매번 답해야 한다.
- [x] Given 등록된 프로젝트, When `GET /projects`를 부르면, Then 키·이름·타임존과 함께 **이슈 수·미완료 수·ACTIVE 스프린트**가 온다. 키만 나열하면 "어느 것을 열지"에 답하지 못한다.
- [x] Given ACTIVE 스프린트가 **둘 이상**인 프로젝트, When 목록을 보면, Then `activeSprint`는 **null**이다. 둘 중 하나를 고르면 보드가 지키지 않을 답을 말하게 된다(§5.2).

### 거절 (영구적인 것은 쓰기 전에 막는다)

- [x] Given `orc`(소문자)·`1ORC`(숫자 시작)·`O`(1자)·`ABCDEFGHIJK`(11자), When 등록하면, Then **400 `E_INVALID_PROJECT_KEY`**다. 규칙은 `init`과 **같은 검증기**(`bootstrap/input.ts`)를 쓴다 — 두 경로가 다른 키를 허용하면 보드마다 규칙이 달라진다.
- [x] Given 공백뿐인 이름, When 등록하면, Then **400 `E_INVALID_PROJECT_NAME`**이다.
- [x] Given tzdb에 없는 타임존, When 등록하면, Then **400 `E_INVALID_TIMEZONE`**이다.
- [x] Given 이미 있는 키, When 등록하면, Then **409 `E_KEY_COLLISION`**이고 기존 파일은 **한 바이트도 바뀌지 않는다.**
- [x] Given 위 거절 중 무엇이든, When 이후 목록을 보면, Then **아무것도 남지 않았다.** 절반만 쓰인 프로젝트는 없다.

### 인가

- [x] Given `member` 역할, When `POST /projects`를 부르면, Then **403 `E_FORBIDDEN`**이고 파일은 생기지 않는다. 프로젝트 키는 디렉터리 이름이자 모든 이슈 키의 접두어이고 **공유 브랜치로 나간다** — 스프린트처럼 자유롭게 지웠다 만들 수 있는 것이 아니다.
- [x] Given `member` 역할, When `GET /projects`를 부르면, Then **200**이다. 일하려면 프로젝트를 고를 수 있어야 한다.
- [x] Given PAT, When `POST /projects`를 부르면, Then 거절된다. §6.4의 일곱 scope 중 이것을 덮는 것이 **없다** — 보드를 *쓰는* 권한이지 *빚는* 권한이 아니다.

### CLI

- [x] Given `localjira project list`, When 실행하면, Then 프로젝트별 미완료/전체 수가 표로 나온다.
- [x] Given `localjira project create --key ORC --name ORCEVOLVES`, When **admin 토큰**으로 실행하면, Then 생성되고, **member 토큰**이면 역할을 이유로 거절된다.
- [x] Given 토큰 없이, When 실행하면, Then `E_TOKEN_REQUIRED`로 거절된다(r13c).

### 선택 화면 (웹)

- [x] Given 로그인 직후, When 화면을 보면, Then **프로젝트 목록**이 먼저 나온다. 이전에는 인덱스의 첫 이슈가 속한 프로젝트가 열렸는데, 그것은 아무도 내린 적 없는 선택이다.
- [x] Given 프로젝트 카드, When 누르면, Then **그 프로젝트의 칸반보드**가 열리고 필터가 그 프로젝트로 고정된다. 보드에서 `← 프로젝트`로 되돌아온다.
- [x] Given 카드, When 보면, Then 미완료/전체 수와 ACTIVE 스프린트 이름이 보인다. 카드는 `<button>`이라 **키보드로 도달·활성화**된다.
- [x] Given admin, When 보면, Then `[새 프로젝트]`가 있고 폼에서 `orc`를 입력하면 **`ORC`로 대문자화**되어 전송된다. member에게는 버튼이 **보이지 않는다** — 서버가 거절할 동작을 권하지 않는다.
- [x] Given 프로젝트 생성 성공, When 폼이 닫히면, Then **곧장 그 보드로 들어간다.** 프로젝트를 만드는 이유는 거기에 일을 넣기 위해서다.

### 같이 고친 것 — 이슈에서 역산하던 프로젝트 목록

- [x] Given **이슈가 0건인** 프로젝트, When 그 보드에서 `[신규]`를 누르면, Then 드롭다운에 그 프로젝트가 **있고** 기본 선택된다. 종전에는 목록을 `state.issues`에서 역산해서, 새 프로젝트는 자기 폼에 나타나지 않았고 **첫 이슈를 영영 만들 수 없었다**(닭-달걀).
- [x] Given 보드 상단 프로젝트 필터, When 채우면, Then **레지스트리**(`GET /projects`)에서 온다. 같은 역산이 여기에도 있었다.
- [x] Given 번다운, When 호출하면, Then **보고 있는 프로젝트**의 스프린트를 부른다. `/projects/LJ/sprints`로 **키가 하드코딩**돼 있어서 다른 프로젝트에서는 남의 번다운이 그려졌다.

> **만들다 나온 것(2026-08-18).** **검증이 조용히 거짓말할 뻔했다.** 카운트 테스트에서 이슈를
> `DONE`으로 보내 미완료 수를 확인하려 했는데, `BACKLOG → DONE` 직접 전이는 전이표에 없어서
> 요청이 실패했다. 그런데 응답 상태를 **assert하지 않아서** 테스트는 초록이었다 — 아무것도
> 세지 않은 채로. 전이를 실제 경로대로 네 단계 밟고 **단계마다 상태를 확인**하도록 고쳤다.
> 그다음엔 428이 났다. 전이도 쓰기라 `If-Match`가 필요한데(r10) 헬퍼가 ETag를 나르지 않았다.
>
> **가드는 일부러 깨뜨려 확인했다.** `member`에게 `project:write`를 몰래 주자 인가 테스트
> **하나만** 실패했고, 원복하니 다시 통과했다. 통과가 통과를 뜻하는지 확인하지 않으면 그 초록은
> 아무것도 보장하지 않는다.
