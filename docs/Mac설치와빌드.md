# Mac 설치와 빌드

현재 소스 **0.6.0** 기준 · 2026-11-07 갱신. [전체 사용 순서](../README.md)와 [현재 화면](화면캡처.md)을 함께 확인하세요.

## 앱을 받은 사용자

1. 받은 ZIP의 **앱 버전과 CPU**를 확인합니다. `darwin-arm64`는 Apple Silicon(M 시리즈)용이고 Intel은 별도 `x64`용이 필요합니다. Apple 메뉴 → **이 Mac에 관하여**에서 칩을 확인할 수 있습니다.
2. ZIP을 풀고 **WorkPack.app 전체**를 응용 프로그램 폴더에 복사합니다. 앱 안의 파일을 따로 꺼내지 않습니다.
3. Finder → 응용 프로그램 → **WorkPack**을 엽니다.
4. **구성요소 확인 → AI 연결 설정 → 검색 방식 선택 → 업무 시작**을 진행합니다. 연결을 나중에 하려면 **AI 없이 계속하기**를 선택합니다.
5. 업무 홈의 **원격협진 예시 불러오기**로 합성 자료를 연습하거나 새 업무에 자신의 파일을 넣습니다.

사용자 PC에 Node.js·npm·Python·DB 서버·검색/OCR 모델을 별도로 설치하지 않습니다. Codex·Claude Code 구독용 공식 CLI는 별도이며, AI 없이도 문서 정리·기본 HWPX·수동 폴더 ZIP을 사용할 수 있습니다.

![현재 Mac 앱의 업무 홈 · 합성 자료](images/workpack-home-0.6.png)

GitHub에 게시된 Windows 설치본과 Mac 앱의 버전은 다를 수 있습니다. 새 화면은 0.6.0 소스로 만든 앱 기준이므로 받은 앱 버전을 확인하세요.

## 실행이 차단될 때

현재 소스의 Mac 포장은 **로컬 ad-hoc 서명**입니다. Developer ID 서명·Apple 공증 완료를 뜻하지 않으며 다른 Mac의 Gatekeeper가 차단할 수 있습니다. 배포 담당자에게 출처·버전·CPU·서명·공증 상태를 확인하고 조직의 실행 정책을 따르세요. OS 보안 기능이나 격리 속성을 임의로 해제하는 절차는 제공하지 않습니다.

OS 암호화 저장소 오류는 키체인·사용자 환경을 확인해야 합니다. 실제 업무 폴더를 삭제해 해결하려 하지 말고 승인된 전체 앱으로 확인하세요. 새 PC에는 DB 폴더 대신 암호화 `.workpack`으로 업무를 옮깁니다.

## 개발 Mac에서 만들기

**Node.js 24 이상과 npm**, 인터넷 연결을 준비하고 `package.json`이 있는 프로젝트 폴더에서 실행합니다.

```sh
node -v
node -p "process.platform + ' / ' + process.arch"
npm ci
npm run make:macos
```

현재 Mac과 같은 CPU용 네이티브 구성요소로 빌드합니다. Apple Silicon의 결과는 다음과 같습니다.

```text
out/WorkPack-darwin-arm64/WorkPack.app
out/WorkPack-darwin-arm64/런타임검증.json
out/make/zip/darwin/arm64/WorkPack-darwin-arm64-0.6.0.zip
```

Intel은 별도 x64 Mac에서 빌드·검증하며 경로의 `arm64`가 `x64`가 됩니다. 다른 CPU에서 가져온 `node_modules`는 사용하지 않습니다. Apple Silicon 시험 결과를 Intel 검증 결과로 간주하지 않습니다.

포장 시 모델·OCR·고지 파일을 준비하고 해시, 앱 로컬 서명, 동봉 런타임의 SQLite·Sharp·PDFium·Kordoc HWPX 왕복·검색 워커·임베딩을 검사합니다. OCR 모델 로드가 모든 문서의 인식 품질을 보증하지는 않으므로 실제 추출문과 원본을 대조하세요.

## 코드를 수정하며 실행하기

```sh
npm ci
npm run ensure:build
npm run ensure:models
npm run verify:bundle
npm run build
npm start
```

`npm start`는 실제 Electron 앱입니다. 화면 코드 수정 후에는 `npm run build`를 다시 실행합니다. `npm run dev`의 브라우저 디자인 미리보기는 합성 데이터용이며 실제 파일 저장·이관을 대신하지 않습니다.

## 검증 범위

현재 화면은 macOS의 실제 Electron 렌더러를 임시 프로필·합성 자료로 촬영했습니다. 촬영 도구는 그 임시 프로필에서만 모의 키체인을 사용하며 실제 계정 로그인·키체인 승인·다른 Mac 설치 성공을 증명하지 않습니다.

Windows와 Mac 사이는 **업무 이관 → 가져오기**로 `.workpack`을 엽니다. 개인 AI 키·구독 로그인은 각 PC에서 설정합니다. Finder 더블클릭 연결, 대상 한글에서의 HWPX 편집·재저장·페이지 나눔·인쇄는 해당 환경에서 별도로 확인하세요.
