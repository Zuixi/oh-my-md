<div align="center">
  <img src="docs/images/logo.png" width="110" alt="oh-my-md 앱 아이콘" />

# oh-my-md — 빠른 오픈소스 Markdown 편집기

**무료, 로컬 우선, 원본 충실 실시간 미리보기 Markdown 편집기 — Tauri 2와 CodeMirror 6으로 만들어 75만 줄 대용량 문서에서도 빠르게 동작합니다.**

[**최신 릴리스 다운로드 →**](https://github.com/Zuixi/oh-my-md/releases/latest) · [기능](#기능) · [성능](#성능) · [단축키](#키보드-단축키) · [문서](#문서) · [로드맵](#로드맵)

[English](./README.md) · [简体中文](./README-zh.md) · [日本語](./README-ja.md) · 한국어

[![CI](https://github.com/Zuixi/oh-my-md/actions/workflows/ci.yml/badge.svg)](https://github.com/Zuixi/oh-my-md/actions/workflows/ci.yml)
[![Latest Release](https://img.shields.io/github/v/release/Zuixi/oh-my-md)](https://github.com/Zuixi/oh-my-md/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Zuixi/oh-my-md/total)](https://github.com/Zuixi/oh-my-md/releases)
[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
![Platform](https://img.shields.io/badge/platform-macOS%20·%20Windows%20·%20Linux-black)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](./CONTRIBUTING.md)

</div>

![oh-my-md 실시간 데모: 실시간 Markdown 접기, ⌘E 즉시 실시간⇄원본 전환, 표 셀 내 직접 편집 및 실시간 KaTeX 수식 팝업](docs/images/demo.gif)

<table>
  <tr>
    <td align="center"><strong>다크 테마 (기본)</strong></td>
    <td align="center"><strong>라이트 테마</strong></td>
  </tr>
  <tr>
    <td><img src="docs/images/hero-dark.png" alt="oh-my-md 다크 테마: 파일 트리, 개요, 표, KaTeX 수식 및 Mermaid 다이어그램" /></td>
    <td><img src="docs/images/hero-light.png" alt="oh-my-md 라이트 테마: 파일 트리, 개요, 표, KaTeX 수식 및 Mermaid 다이어그램" /></td>
  </tr>
</table>

## 왜 oh-my-md인가요?

대부분의 Markdown 편집기는 두 가지 타협 중 하나를 택합니다. 원본과 결과를 나란히 띄우는 분할 창이거나, 보기 좋게 렌더링하지만 저장할 때 원본 바이트를 조용히 다시 써 버리는 리치 텍스트 방식입니다. 프로토타입은 주말에도 쉽게 만들 수 있지만, 실제 5만 줄 문서, 복잡한 표, CJK IME, 외부 동시 편집을 만나면 허술한 구현의 한계가 곧바로 드러납니다.

**oh-my-md는 두 가지 타협을 모두 거부합니다.** 무료, Apache-2.0 오픈소스, 가벼운 Tauri 2 셸 위에 첫날부터 원본 충실성, 데이터 안전성, 초대용량 문서 성능을 목표로 설계했습니다.

- **순수한 원본 충실성 (깔끔한 Git diff)** — 실시간 미리보기는 원본 `.md` 바이트 위의 투영(projection)이며, 저장 시 목록·이스케이프·표를 임의로 재포맷하는 리치 텍스트 AST가 아닙니다. 표 셀 내 직접 편집조차 바이트 최소 구문 범위 패치만 적용합니다.
- **아키텍처 수준의 데이터 안전성** — Rust 이중 검증 원자적 저장, 외부 변경 및 심볼릭 링크 충돌 감지, 다중 초안 충돌 복구, 창별 세션 복원, 로컬 버전 기록 스냅샷을 제공합니다.
- **검증된 대용량 문서 속도** — 뷰포트 윈도우 기반 실시간 렌더링, 스트리밍 열기, 핫패스 O(doc) 작업 제거로 **20 MB / 75만 줄 파일(원본 모드)에서도 키 입력 p95 2 ms**를 유지하며, 내장 벤치마크로 직접 검증할 수 있습니다.
- **까다로운 UX 디테일까지 해결** — 렌더링된 표 셀을 직접 클릭해 편집, 정밀한 선택 영역 기하 구조(렌더링된 블록을 넘나들어도 정확한 Markdown 복사), Notion/Word/웹에서의 스마트 붙여넣기(`rowspan`/`colspan` 표 포함), 실시간 KaTeX 팝업 편집, 완성도 높은 CJK IME 처리를 지원합니다.
- **모든 OS에서 인쇄 품질 내보내기** — 자체 완결형 HTML(로컬 이미지 및 스타일 인라인 포함, 원격 이미지는 URL 유지), **페이지 분할 네이티브 PDF**, **1x/2x/3x 고해상도 PNG**를 macOS, Windows, Linux 모두에서 지원하며 실시간 미리보기와 1:1로 일치합니다.
- **가벼운 설치 크기** — Tauri 2는 브라우저 엔진을 내장하지 않고 시스템 WebView에서 실행되므로 Windows 설치 파일 크기가 약 7 MB입니다.

## 기능

**작성 및 실시간 미리보기**
- **진정한 실시간 미리보기** — 입력하는 즉시 Markdown 기호가 렌더링된 결과로 자연스럽게 전환됩니다. `⌘E`로 원본 모드로 전환할 때 일반 문서에서는 1 ms 미만(커서 중심 시드 빌드, 20 MB에서도 p95 약 6 ms)이며 원본 바이트는 전혀 건드리지 않습니다
- **완전한 CommonMark + GFM 지원** — 표, 작업 목록, 각주(클릭하여 이동/복귀), 취소선, `==하이라이트==`, `<mark>`, `<u>`, `:gemoji:` 자동 완성
- **셀 내 표 편집 및 스마트 붙여넣기** — 렌더링된 표 셀을 직접 클릭해 바이트 최소 범위 패치로 편집하거나, 브라우저/Notion/Feishu/Word에서 복사한 리치 HTML(`rowspan`/`colspan` 병합 표 포함)을 깔끔한 Markdown으로 붙여넣을 수 있습니다
- **리치 블록** — 인라인 CodeMirror LaTeX 팝업 편집기를 갖춘 실시간 **KaTeX 수식**, **Mermaid 다이어그램**, **Shiki** 구문 강조
- **세심한 작성 경험** — 설정 가능한 자동 닫기(괄호, 따옴표, Markdown 구문), 타자기 모드 및 집중 모드, 완성도 높은 **CJK IME** 및 밑줄 강조(`__粗体__`) 지원

**파일, 작업 영역 및 데이터 안전성**
- **단일 파일 우선, 작업 영역 완비** — 아무 `.md` 파일이나 더블 클릭해 바로 열 수 있습니다. 폴더를 열면 가상화 파일 트리, 인라인 생성/이름 바꾸기, 빠른 열기(`⌘P`), 정규식 찾기/바꾸기(`⌘F` / `⌘H`), 폴더에서 검색(`⇧⌘F`), 개요 패널, 탭 기능을 사용할 수 있습니다
- **로컬 이미지 관리** — 붙여넣기, 드래그 앤 드롭 또는 파일 선택으로 이미지를 삽입하면 문서 옆의 로컬 `assets/` 폴더에 자동 저장됩니다
- **초안 손실 방지** — 충돌 안전한 원자적 저장, 외부 변경 감지, 다중 초안 충돌 복구, 창별 세션 복원, 로컬 버전 기록 스냅샷
- **개인정보 보호 및 선택적 진단** — 계정 없음, 원격 측정 없음. 진단 로그는 기본적으로 꺼져 있으며 필요할 때만 민감 정보가 가려진 진단 정보 번들을 내보낼 수 있습니다([문제 해결 가이드(영문)](./docs/guides/troubleshooting-en.md) 및 [SECURITY.md](./SECURITY.md) 참고)

**내보내기 (macOS · Windows · Linux)**
- **HTML, 페이지 분할 네이티브 PDF, PNG** 모두 macOS, Windows, Linux에서 지원되며 실시간 미리보기의 KaTeX 수식, Shiki 코드 강조, 표(복잡한 HTML 표 포함), Mermaid 다이어그램을 그대로 보존합니다
- **PDF 페이지 설정** — A4/Letter 용지 크기, 세로/가로 방향, 사용자 지정 여백, 제목 페이지 나누기, 선택적 머리글 및 페이지 번호 지원
- **고해상도 PNG** — 환경설정에서 내보내기 너비(640–1920 CSS px)와 1x/2x/3x 배율 선택 가능

**모양 및 다국어 지원**
- 라이트, 다크, 시스템 설정 따르기 테마(네이티브 창 프레임 및 코드 테마 연동)와 English, 简体中文, 日本語, 한국어 UI 지원
- 공개 CSS 토큰으로 사용자 지정 CSS 테마 적용 가능 — `html[data-theme="dark"|"light"]`에서 `--omd-bg`, `--omd-fg`, `--omd-link`, `--omd-cursor`, `--omd-selection-bg`, `--omd-selection-bg-unfocused` 및 `--omd-syn-*` 구문 팔레트를 재정의할 수 있습니다

## 성능

약속은 하나입니다. **편집기 때문에 문서를 쪼갤 일은 없어야 합니다.**

- 키 입력 지연 시간은 실시간 미리보기와 원본 모드 모두에서 16 ms 프레임 예산 이내를 유지합니다 — **350 KB 서식 문서(4,800문단)에서 실시간 p95 약 2.5 ms, 1.3 MB(13,600문단)에서도 실시간 p95 약 2.5 ms를 유지합니다**
- 실시간 렌더링은 **2,000줄 또는 100 KB 이상에서 뷰포트 윈도우 방식**으로 동작하므로 두 구간 모두 파일 크기와 무관하게 동일한 키 입력 비용을 유지합니다
- `⌘E` 모드 전환은 전체 문서가 아닌 커서 중심 시드만 빌드합니다 — **일반 문서에서 1 ms 미만**, **20 MB 문서에서 p95 약 6 ms**로, 크기 무관 상수가 아닌 정직한 상한치입니다
- 초대용량 구간에서는 안전성을 우선합니다. 10 MB / 38만 줄까지는 윈도우 기반 실시간 편집을 유지하며, 20 MB / 75만 줄은 **원본 모드·읽기 전용 규모 구간**으로 실시간 미리보기를 의도적으로 보장하지 않습니다

| 문서 | 키 입력 p95 (실시간 / 원본) | 메인 스레드 열기 (실시간) |
| --- | --- | --- |
| 350 KB · 4,800문단 서식 문서 | ~2.5 / 2 ms | ~10 ms |
| 1.3 MB · 13,600문단 서식 문서 | ~2.5 / 2 ms¹ | ~8 ms |
| 10 MB · 38만 줄 | ~2.5 / 2 ms¹ | ~15 ms |
| 20 MB · 75만 줄 | — / 2 ms² | ~30 ms |

¹ 뷰포트 윈도우 기반 실시간 렌더링: 화면에 보이는 영역과 정리 여백만 데코레이션을 유지하므로 비용이 문서 전체가 아니라 뷰포트 크기에 비례합니다.
² 원본 / 읽기 전용 규모 구간 — 편집 응답성은 유지되지만 이 크기에서는 실시간 미리보기를 보장하지 않습니다.

수치는 M 시리즈 머신에서 내장 advisory 벤치마크로 측정한 결과입니다(윈도우 구간 실행별 p95는 2.5–3.2 ms). `pnpm --filter @omd/engine bench`로 직접 확인할 수 있으며, 차단형 회귀 게이트는 `pnpm check:perf`입니다.

## 1.0 범위 및 비목표

1.0은 의도적으로 **단일 머신용 데스크톱 Markdown 편집기**에 집중합니다.

- **포함 범위** — 원본 Markdown 위의 진정한 실시간 편집, 충돌 안전한 로컬 파일 처리(원자적 저장, 외부 변경 및 심볼릭 링크 감지, 충돌 복구, 버전 기록 스냅샷), macOS·Windows·Linux 네이티브 HTML / 페이지 분할 PDF / PNG 내보내기, 초대용량 문서에서도 쾌적한 작업 영역.
- **1.0 명시적 비목표** — 플러그인 런타임, 클라우드 동기화 및 실시간 협업, 모바일 앱, AI 작성 도우미. 어설프게 넣지 않고 의도적으로 미뤘습니다. 숨겨진 동기화, 백그라운드 업로드, 셸 내 AI 도우미 화면이 전혀 없습니다.

이 범위 선택의 이유는 분명합니다. 로컬에서 원본에 충실한 편집 경험이야말로 최고로 만들 가치가 있기 때문입니다. 지금 당장 플러그인, 동기화, AI 도우미가 필요하다면 범용 편집기가 더 적합한 도구입니다.

## 다운로드

[**GitHub Releases에서 최신 oh-my-md 다운로드 →**](https://github.com/Zuixi/oh-my-md/releases/latest)

| 플랫폼 | 다운로드 | 참고 |
| --- | --- | --- |
| macOS | Universal `.dmg` | Apple Silicon과 Intel Mac 모두 지원하는 단일 패키지 |
| Windows x64 | `-setup.exe` | 배포되는 유일한 Windows 패키지는 NSIS 설치 파일입니다. 관리형 환경은 아래 참고를 확인하세요 |
| Linux x64 | `.AppImage` 또는 `.deb` | AppImage는 포터블 실행 파일이며, deb는 Debian/Ubuntu 계열용입니다 |

> **이전에 MSI 버전을 설치하셨나요?** `-setup.exe` 설치 마법사를 한 번 실행하면 기존 MSI 설치 제거 과정을 안내합니다. 설치 후 바탕화면에 바로 가기가 두 개 보이면 오래된 쪽을 삭제하세요. MSI 패키지는 더 이상 릴리스에 포함되지 않으며, 관리형 환경에서는 소스에서 직접 빌드할 수 있습니다(`pnpm --filter @omd/desktop tauri build --bundles msi`). 자세한 내용은 [docs/guides/windows-installer.md](./docs/guides/windows-installer.md)를 참고하세요.

### 서명되지 않은 패키지 안내

현재 릴리스는 **코드 서명이 되어 있지 않습니다**. 반드시 이 저장소의 GitHub Releases 페이지에서만 다운로드하고, 가능하면 함께 제공되는 `SHA256SUMS.txt`로 검증하세요. Gatekeeper나 SmartScreen을 시스템 전체에서 비활성화하지 마세요.

**macOS (Gatekeeper):** `.dmg`를 열어 oh-my-md를 응용 프로그램 폴더로 드래그한 뒤 실행을 시도합니다. macOS가 차단하면 **시스템 설정 → 개인정보 보호 및 보안**을 열어 차단된 앱이 oh-my-md인지 확인한 후 **확인 없이 열기**를 선택하세요. 또는 Finder에서 앱을 Control-클릭하고 **열기**를 선택할 수도 있습니다. Gatekeeper를 전역으로 끄는 명령은 사용하지 마세요.

**Windows (SmartScreen):** Microsoft Defender SmartScreen이 표시되면 앱 이름과 설치 파일이 이 GitHub 저장소에서 받은 것인지 확인한 뒤 **추가 정보** → **실행**을 선택하세요. SmartScreen을 시스템 전체에서 끄지 마세요.

### Linux

AppImage 실행:

```sh
chmod +x oh-my-md_*.AppImage
./oh-my-md_*.AppImage
```

Debian/Ubuntu 설치:

```sh
sudo apt install ./oh-my-md_*.deb
```

WebKit이나 데스크톱 라이브러리가 부족하다고 표시되면 [Tauri Linux 사전 요구 사항](https://v2.tauri.app/start/prerequisites/#linux)에 안내된 배포판 패키지를 설치하세요.

### 자동 업데이트

업데이터 지원 릴리스(`0.1.0` 이상)는 Tauri 업데이터로 인플레이스 업데이트가 가능합니다. 앱은 안정 채널을 확인하고 내장된 minisign 공개 키로 모든 다운로드를 검증하며, 사용자의 두 차례 별도 확인(다운로드 확인 후 재시작 확인)을 거쳐야만 설치합니다. 업데이트를 몰래 다운로드하는 일은 없습니다.

| 패키지 | 앱 내 자동 설치 |
| --- | --- |
| macOS 앱 (DMG 설치) | ✅ |
| Windows NSIS (`-setup.exe`) | ✅ |
| Linux AppImage | ✅ |
| Linux deb | — ¹ |

¹ deb 패키지는 업데이트를 확인한 뒤 수동 설치를 위해 공식 GitHub Release 페이지를 엽니다. deb 설치는 업데이터가 직접 덮어쓰지 않습니다. 기존 MSI 설치도 동일하게 동작하며, 다운로드 버튼이 해당 버전의 `-setup.exe`로 바로 연결되므로 한 번 실행해 마이그레이션할 수 있습니다(위 참고 확인).

- **`0.0.1`에서 시작하는 경우:** 최초 릴리스 빌드는 자체 업데이트를 지원하지 않습니다. 업데이터 지원 릴리스(`0.1.0` 이상)를 한 번 수동으로 설치하면 이후 버전부터는 앱 내에서 업데이트할 수 있습니다.
- **업데이터 신뢰와 패키지 서명의 차이:** 위 설치 패키지는 서명되어 있지 않지만(위 안내 참고), 업데이터 자체는 신뢰할 수 있습니다. 모든 업데이트 번들은 프로젝트의 minisign 키로 서명되며 앱이 내장 공개 키로 서명을 검증합니다. 서명 검증에 실패하면 설치를 중단하고 공식 GitHub Release로 안내하며, 검증되지 않은 URL로 대체하지 않습니다.

## 소스에서 빌드

[pnpm](https://pnpm.io/)(또는 Corepack), [Rust 도구 모음](https://rustup.rs/), 운영체제별 [Tauri 사전 요구 사항](https://v2.tauri.app/start/prerequisites/)이 필요합니다. macOS는 Xcode Command Line Tools, Linux는 WebKitGTK 개발 라이브러리, Windows는 Microsoft Visual Studio C++ Build Tools가 필요합니다.

```sh
git clone https://github.com/Zuixi/oh-my-md.git
cd oh-my-md
pnpm install
pnpm dev        # 앱 실행
```

현재 호스트용 네이티브 패키지를 빌드하려면 `pnpm --filter @omd/desktop tauri build`를 실행하세요.

## 키보드 단축키

서식 지정은 익숙한 키(`⌘B`, `⌘I`, `⌘1`–`⌘6` 등)에 배치되어 있으며, 모든 명령은 명령 팔레트(`⇧⌘P`)에서 바로 찾을 수 있어 외울 필요가 없습니다. 전체 목록은 [키보드 단축키 안내(영문)](./docs/guides/keyboard-shortcuts-en.md)를 참고하세요. Windows와 Linux에서는 해당하는 Ctrl 기반 단축키를 사용합니다.

## 문서

- [키보드 단축키 가이드(영문)](./docs/guides/keyboard-shortcuts-en.md) ([简体中文](./docs/guides/keyboard-shortcuts.md))
- [로그 및 문제 해결(영문)](./docs/guides/troubleshooting-en.md) ([简体中文](./docs/guides/troubleshooting.md))
- [Windows 설치 파일 정책 (NSIS / MSI)](./docs/guides/windows-installer.md)
- [보안 및 개인정보 보호 정책](./SECURITY.md)
- [기여 가이드](./CONTRIBUTING.md) · [행동 강령](./CODE_OF_CONDUCT.md) · [아키텍처 / 에이전트 가이드 (`AGENTS.md`)](./AGENTS.md)

## 로드맵

- [ ] macOS 및 Windows 코드 서명 패키지 (Apple Developer / Windows Authenticode 계정 준비 중)
- [x] 자동 업데이트 — minisign 검증 Tauri 업데이터로 지원 릴리스(`0.1.0+`)에 출시 완료
- [ ] 블록 단위 AI 작업 (다듬기 / 이어 쓰기 / 번역) — OpenAI 호환 API 및 로컬 Ollama 지원
- [ ] 플러그인 아키텍처 — 설계에 기반 구조 이미 반영됨

## 자주 묻는 질문

- **정말 무료인가요?** 네. Apache-2.0 라이선스이며 계정이나 기능 제한이 없습니다.
- **내 데이터는 어디에 저장되나요?** 디스크의 일반 `.md` 파일로 저장되며 어디에도 업로드되지 않습니다.
- **Windows와 Linux도 지원하나요?** 세 플랫폼 모두 지원합니다. 위 다운로드 표를 참고하세요.
- **기존 노트를 열 수 있나요?** Markdown이라면 열 수 있습니다. CommonMark + GFM과 함께 `==하이라이트==`, 각주, KaTeX 수식, Mermaid 같은 일반적인 확장 문법을 지원합니다.
- **AI 기능은 어떻게 되나요?** 설계는 완료되었으나 아직 출시되지 않았습니다. [로드맵](#로드맵)을 참고하세요.

## 기여하기

이슈와 풀 리퀘스트를 환영합니다! 개발 환경 설정, 도메인별 테스트 매트릭스, 커밋 규칙은 [CONTRIBUTING.md](./CONTRIBUTING.md)에서 확인하세요. PR을 열기 전에 `pnpm verify`가 통과해야 합니다. 버그 제보는 전용 [이슈 양식](./.github/ISSUE_TEMPLATE/bug_report.yml)을 사용해 주시고, 모든 참여에는 [행동 강령](./CODE_OF_CONDUCT.md)이 적용됩니다.

## 감사의 말

훌륭한 오픈소스 프로젝트 위에 세워졌습니다: [CodeMirror 6](https://codemirror.net/) 및 [Lezer](https://lezer.codemirror.net/), [Tauri](https://tauri.app/), [KaTeX](https://katex.org/), [Mermaid](https://mermaid.js.org/), [Shiki](https://shiki.style/), [React](https://react.dev/), [Vite](https://vite.dev/). Typora의 인터랙션 디자인 또한 지속적인 영감이 되고 있습니다.

## 라이선스

[Apache-2.0](./LICENSE) © 2026 [Qing Zee](https://github.com/Zuixi) and the oh-my-md contributors
