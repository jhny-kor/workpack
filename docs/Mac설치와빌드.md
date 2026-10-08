# Mac 설치와 빌드

WorkPack 0.3.4 · 2026-10-08

## 만들어진 배포본

Apple Silicon(M 시리즈)용 `WorkPack-darwin-arm64-0.3.4.zip` 안에 `WorkPack.app`이 있습니다. ZIP을 풀어 앱을 응용 프로그램 폴더에 복사하는 방식입니다. Node.js·npm·Python·DB 서버를 사용자 PC에 따로 설치하지 않습니다. 문서 변환, SQLite, 검색 모델, 한국어 OCR 모델을 함께 포장합니다. Codex·Claude Code 구독 기능은 공식 CLI를 별도로 설치해야 합니다.

이번 배포본은 로컬 검증용 ad-hoc 서명입니다. Developer ID 서명과 Apple 공증을 완료한 일반 배포본은 아닙니다. 인터넷에서 받은 다른 Mac에서는 Gatekeeper가 실행을 차단할 수 있습니다. 보안 설정이나 격리 속성을 임의로 해제하지 말고, 일반 배포에는 적절한 서명 인증서와 공증 절차를 준비하세요.

Intel Mac용은 별도 x64 Mac에서 빌드·검증해야 합니다. Apple Silicon 검증 성공을 Intel 검증 성공으로 해석하지 않습니다.

## 개발 Mac에서 만들기

프로젝트 폴더에서 다음 명령을 실행합니다.

```sh
npm ci
npm run make:macos
```

현재 Mac과 같은 CPU용으로 빌드합니다. 결과 앱은 `out/WorkPack-darwin-arm64/WorkPack.app`, ZIP은 `out/make/zip/darwin/arm64/`에 생성됩니다. Intel에서는 경로의 `arm64`가 `x64`가 됩니다. 다른 CPU의 네이티브 모듈이 잘못 들어가지 않도록 다른 CPU로 교차 포장하는 요청은 거부합니다.

포장 시 모델·라이선스 해시, Mac 앱 로컬 서명, 동봉 Electron의 SQLite·한국어 OCR 모델 로드·Sharp·PDFium·Kordoc HWPX 왕복·검색 워커·384차원 임베딩을 검사합니다. 결과는 앱 폴더 바깥의 `런타임검증.json`에 기록합니다. OCR 모델 로드 성공이 모든 문서의 인식 품질을 보증하지는 않습니다.

Windows와 Mac은 암호화된 `.workpack` 파일로 업무를 이관합니다. 개인 API 키·구독 로그인은 업무 파일에 포함하지 않으며 각 PC에서 설정합니다. 파일을 두 번 눌러 여는 Finder 연결은 별도 검증 항목이고, 앱의 업무 이관 → 가져오기는 기존 기능을 사용합니다.
