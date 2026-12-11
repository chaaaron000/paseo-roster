[English](README.md) | 한국어 | [简体中文](README.zh-CN.md) | [日本語](README.ja.md)

# Roster (로스터)

Roster는 호스트의 Paseo 에이전트 프로필을 프로젝트 단위로 재정의하거나 프로젝트 전용 프로필을 추가할 수 있는 Paseo 플러그인입니다. 사용자가 정한 작업 위임 규칙을 프로젝트의 `WORKFLOW.md`에 기록하고, 하나의 요청을 여러 하네스와 모델에 동시에 보내 `compare`(비교), `harvest`(장점 추출), `synthesize`(종합), `council`(카운슬) 모드로 처리하는 앙상블 기능을 제공합니다.

## 주요 기능

- **프로젝트별 에이전트 프로필**: 호스트의 에이전트 프로필(`설정 → 에이전트`)에서 일부 항목만 바꾸거나, 이 프로젝트에서만 쓰는 프로필을 `.paseo/roster/profiles.toml`에 정의합니다. 적지 않은 항목은 계속 호스트 프로필을 따릅니다. 이름으로 매칭되므로 파일을 커밋해 다른 기기와 공유할 수 있습니다.
- **워크플로 규칙**: 앞으로 적용할 위임 규칙을 `.paseo/roster/WORKFLOW.md`에 저장합니다. 이 프로젝트에서 열린 에이전트는 해당 규칙을 지침으로 받으며, 사용자가 새 규칙을 말하면 파일에 추가합니다.
- **앙상블**: 하네스, 모델, 권한 모드, 사고 수준, 멤버별 관점을 조합해 여러 독립 에이전트에 같은 요청을 한 번에 보냅니다. 실행은 백그라운드에서 진행되며 끝나면 실행을 시작한 에이전트에게 결과를 알립니다.
  - `compare` (비교): 초안을 합치지 않고 나란히 둡니다.
  - `harvest` (장점 추출): 초안을 합치지 않고 항목별로 어느 초안이 가장 나은지 표로 정리합니다.
  - `synthesize` (종합, 기본값): 각 초안의 가장 좋은 부분을 출처와 함께 결과 하나로 합칩니다.
  - `council` (카운슬): 모든 멤버가 이름을 가린 채 전체 초안을 평가하고 순위를 매긴 뒤, 그 평가를 반영해 종합합니다.
- **로스터 패널**: 커맨드 센터에서 **에이전트 로스터 열기**로 열 수 있습니다. **글로벌 프로필**, **프로젝트 프로필**, **워크플로**, **앙상블**을 관리하고, 호스트의 프로바이더 카탈로그를 기준으로 설정을 검증하며, 호스트 따르기로 되돌리거나 글로벌과 프로젝트 사이에서 프로필을 옮길 수 있습니다. 앱 언어 설정에 따라 한국어, 영어, 중국어(간체), 일본어를 지원합니다.
- **서식을 유지하는 TOML 편집**: `profiles.toml`과 `ensembles.toml`을 수정할 때 가능하면 변경된 항목의 줄만 고쳐 주석과 레이아웃을 유지합니다.

## 프로젝트 파일

로스터는 Paseo 데몬을 통해 호스트 프로필과 프로바이더 카탈로그를 읽고, 프로젝트 루트의 `.paseo/roster/` 아래에만 파일을 씁니다.

- `.paseo/roster/profiles.toml` — 호스트 프로필의 프로젝트별 변경 사항과 프로젝트 프로필(`[[profiles]]`). 지원 필드: `name`, `provider`, `model`, `modeId`, `thinkingOptionId`, `featureValues`, `options`, `notes`.
- `.paseo/roster/WORKFLOW.md` — 이 프로젝트의 에이전트가 따르는 위임 규칙.
- `.paseo/roster/ensembles.toml` — 저장된 앙상블(`[[ensembles]]`). 지원 필드: `name`, `mode`, `members`(`provider`, `model`, `modeId`, `thinkingOptionId`, `lens`, `label`), `synthesizer`, `notes`.
- `.paseo/roster/runs/` — 앙상블 실행 결과 폴더(git에서 제외). `prompt.md`, 멤버별 폴더와 `result.md`, `review/`(`council` 모드), `synthesis.md`, `run.json`이 저장됩니다.

### `profiles.toml` 예시

```toml
# 기존 호스트 프로필의 일부 필드만 변경합니다. 나머지는 호스트 프로필을 따릅니다.
[[profiles]]
name = "Architect"
thinkingOptionId = "high"

# 이 프로젝트에만 존재하는 프로젝트 프로필을 정의합니다.
[[profiles]]
name = "Unity Builder"
provider = "codex"
model = "gpt-6.2-sol"
modeId = "auto"
notes = "이 저장소의 C# 스크립트 빌드 및 테스트"
```

### `ensembles.toml` 예시

```toml
[[ensembles]]
name = "design"
mode = "harvest"
members = [
  { provider = "claude", model = "claude-opus-5-5" },
  { provider = "codex", model = "gpt-6.2-sol", thinkingOptionId = "high" },
  { provider = "antigravity", model = "gemini-4-neon", thinkingOptionId = "high", lens = "과감하고 실험적으로" },
]
# synthesizer를 생략하면 실행을 시작한 에이전트가 종합을 맡습니다.
synthesizer = { provider = "claude", model = "claude-opus-5-5" }
notes = "UI 초안"
```

## 에이전트 도구

백그라운드 헬퍼가 아닌 모든 에이전트에 다음 도구가 제공됩니다.

- `roster_list`: 이 프로젝트의 병합된 에이전트 프로필, 워크플로 규칙, 저장된 앙상블 목록을 반환합니다.
- `roster_get`: 특정 프로필의 최종 설정과 `create_agent`에 그대로 넘길 `provider` 및 `settings` 값을 반환합니다.
- `roster_set`: `profiles.toml`에서 프로젝트별 프로필 필드를 설정하거나 해제합니다(호스트 프로바이더 카탈로그 기준으로 검증).
- `roster_remove`: `profiles.toml`에서 프로필 항목을 제거해 호스트 변경을 되돌리거나 프로젝트 프로필을 삭제합니다.
- `roster_workflow_add`: `WORKFLOW.md`에 앞으로 적용할 워크플로 규칙을 추가합니다.
- `roster_ensemble_run`: 저장된 앙상블이나 일회성 멤버 목록으로 백그라운드 앙상블 실행을 시작합니다.
- `roster_ensemble_status`: 특정 앙상블 실행 상태나 최근 실행 목록을 확인하고, 중단된 실행이 있으면 이어서 진행합니다.
- `roster_ensemble_set`: `ensembles.toml`에 앙상블을 생성하거나 수정합니다(호스트 프로바이더 카탈로그 기준으로 검증).
- `roster_ensemble_remove`: `ensembles.toml`에서 저장된 앙상블을 삭제합니다(지난 실행 결과는 `runs/`에 남습니다).

## 요구 사항 및 설치

- **Paseo** `>= 0.17.4`. 데몬에서 플러그인이 켜져 있어야 합니다. 앱의 **설정 → 플러그인 → 플러그인 활성화**에서 켜거나, 데몬의 `config.json` 최상위에 `"pluginsEnabled": true`를 넣고 `paseo reload`를 실행합니다.
- 데몬의 실행 경로에 **npm**이 있어야 합니다. 설치할 때 Paseo가 `paseo-plugin.json`에 선언된 `build` 단계(`npm ci --omit=dev --ignore-scripts`)를 실행해, 플러그인의 유일한 런타임 의존성인 `smol-toml`을 설치합니다.

GitHub에서 설치합니다.

```bash
paseo plugin install git:chaaaron000/paseo-roster
```

특정 버전을 쓰려면 `--ref <브랜치, 태그 또는 커밋>`을 붙입니다. 설치한 뒤 `paseo plugin ls`에서 `paseo-roster`가 `running`인지 확인합니다.

Paseo 플러그인은 샌드박스 없이 데몬 컴퓨터에서 신뢰된 코드로 실행됩니다. 설치하기 전에 소스를 확인하세요.

## 개발

로컬에 클론한 폴더를 경로로 설치하면 Paseo가 그 폴더에서 플러그인을 실행합니다.

```bash
git clone https://github.com/chaaaron000/paseo-roster.git
cd paseo-roster
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-roster
```

이미 GitHub에서 설치했다면 먼저 그 설치본을 제거합니다(`paseo plugin remove paseo-roster`). 코드를 고칠 때마다 플러그인을 다시 불러옵니다.

```bash
paseo plugin reload paseo-roster
```

## 라이선스

MIT. 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.
