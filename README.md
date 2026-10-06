# 업무 인수인계 앱 개발 안내

윈도우 폐쇄망에서 업무 문서를 검색하고, 담당자 확인 내용을 상황별 매뉴얼로 만들며, 업무 전체를 암호화된 `.workpack` 파일 하나로 이관하는 앱입니다.

현재 단계는 **0.3.2 기능 구현·macOS 로컬 통합 검증, 해당 버전 Windows 재빌드·인수시험 전**입니다. 문서 구조·이미지 보관, 실제 FTS5·BLOB 워커 검색, DB 백업·마이그레이션, 자동 의미색인, 담당자 확인·매뉴얼 승인, 인증정보 금고, 암호화 이관과 업무 사본을 구현했습니다. 업무 삭제와 암호화된 질문·답변 기록, 첫 설정 재개, 파일 열기 요청의 암호 재시도, 채팅·연결 검사 취소도 지원합니다. 질문 기록은 재시작·업무 사본·파일 이관 후에도 남으며 `검색·질문 → 이전 질문`에서 다시 엽니다. 문서·패키지 크기와 파일 개수에 제품의 고정 상한을 두지 않습니다. 다만 Kordoc의 형식별 보호장치, 메모리·디스크·SQLite 및 모델의 실제 처리 한계는 적용됩니다. Windows EXE 생성·설치와 사내 API 연결은 다음 검증 단계입니다. 상세 현황은 [구현 현황](docs/구현현황.md)을 확인하세요.

## 문서

문서의 제목·설명·작업 지침은 한국어로 작성하고, 파일명에 `.ko`를 넣지 않습니다. 코드·API 식별자와 제품명은 정확한 표기를 유지합니다.

- [전체 개발 계획](docs/개발계획.md): 요구사항, 화면, 모듈, 개발 순서, 완료 기준
- [업무 패키지 규격](docs/업무패키지규격.md): 스트리밍 파일 구성, 암호화, 버전, 가져오기·내보내기
- [개발 작업 목록](docs/개발작업목록.md): 순서와 검증 관문
- [설치·첫 실행 설계](docs/설치와첫실행.md): EXE 하나로 설치하고 사내 API 설정 후 업무 시작
- [확정 화면 디자인](docs/화면설계.md): 사용자가 제공한 HTML 시안, 공통 스타일·탐색 구조·구현 기준
- [오프라인 사용설명서](docs/오프라인_사용설명서.md): 설치본에 함께 넣는 한국어 기능·운영 안내
- [윈도우 빌드 검증](docs/윈도우빌드검증.md): Windows 빌드 명령, 산출물·해시·고지 목록과 인수시험
- [개념 이미지](assets/workpack-concept.png)

## 합의한 제품 범위

| 항목 | 결정 |
|---|---|
| 대상 | 윈도우 x64 폐쇄망 데스크톱 |
| 문서 파싱·문서 출력 | Kordoc |
| 답변·질문 생성·문서 초안 | 사내 OpenAI 호환 Qwen API + 사용자의 개인 API 키 |
| 임베딩 | 사내 API가 지원하면 사용, 미지원이면 앱에 동봉한 소형 로컬 모델 |
| 업무 이관 | 원본·지식·상태·문서·검색 데이터·업무 인증정보를 `.workpack` 하나로 이동 |
| 암묵지 | 확인 필요 질문 → 담당자 답변 → 상황별 문서 검토·승인 |
| 권한 | 원본 시스템 권한 상속은 MVP에서 제외 |
| 인증정보 | 업무 계정·비밀번호·키는 패키지에 포함, 개인 LLM API 키는 PC의 사용자 설정에 저장 |
| 배포 | 윈도우에서 빌드한 모든 구성요소 포함 EXE 설치 파일 우선, 무설치 ZIP은 보조 배포 |
| 최초 사용 | EXE 설치 → 앱 실행 → 사내 API 설정·검사 → 업무 생성 또는 가져오기 |
| 화면 디자인 | 사용자 제공 HTML 시안의 대시보드·검색·첫 실행 설정을 기준으로 채택 |

## 개발 위치

이 폴더에서 새 앱을 개발합니다. 형제 폴더 `../ssis-handover-knowledge`는 기존 Python/GitLab/OpenWebUI 프로젝트입니다. 해당 프로젝트는 자동 변경·마이그레이션하지 않습니다.

소스는 `src/main`(저장소·문서·검색·AI·이관), `src/preload`(제한된 앱 통신), `src/renderer`(화면), `src/shared`(공유 계약)에 분리합니다. 검증은 `tests`, 빌드·동봉 검사는 `scripts`, 동봉 모델은 `resources/models`에 있습니다.

## 개발 실행

개발 환경에서 Node.js와 npm을 사용합니다. 실제 사용자의 PC에서는 개발 도구가 필요하지 않습니다.

Git 저장소에는 소스·문서·디자인·글꼴과 검증된 모델의 해시 목록을 넣습니다. 개인 설정·업무 DB·인증정보·모델 바이너리·빌드 출력은 제외합니다. 새 Windows 개발 PC에서는 이 저장소를 복제한 뒤 아래 절차 또는 `scripts/windows-build.ps1`로 의존성과 모델을 준비하세요. 기본 빌드에서도 모델·OCR·라이선스가 누락되거나 손상되면 자동으로 다운로드합니다. 기존 PC의 `node_modules`를 Windows에 복사하지 않습니다.

```sh
npm ci
npm run ensure:build
npm run ensure:models
npm run verify:bundle
npm run build
npm start
```

브라우저 디자인 미리보기는 `npm run dev` 후 `http://127.0.0.1:5173/`에서 확인합니다. 브라우저는 예시 데이터 모드이며 실제 파일 처리와 사내 연결은 Electron 앱에서 수행합니다. 검증은 `npm run typecheck`, `npm run lint`, `npm test`이며 실제 동봉 임베딩 시험은 `WORKPACK_TEST_MODEL=1 npm test`로 실행합니다.

화면 흐름은 `npm run test:ui`, 실제 Electron·로컬 모델·암호화 금고의 재실행 시험은 `npm run test:desktop`입니다. 후자는 합성 자료와 별도 임시 사용자 프로필을 사용하고 시험 종료 후 해당 프로필만 삭제합니다.

설치 파일은 Windows x64 개발 환경에서 다음 통합 진입점으로 준비합니다. 기본 실행이 의존성 설치·승인된 설치 스크립트 실행·Electron 다운로드와 포장 캐시 준비·누락 ONNX 고지 복구·모델과 OCR 다운로드·해시 검증·CRT 탐색·빌드·테스트·EXE 생성을 연결합니다. 정상 구성요소는 재사용하며 별도 모델 ZIP을 받거나 압축을 풀 필요가 없습니다. 이미 개발 환경을 준비했다면 `npm run make:windows`로 같은 구성요소 준비를 실행할 수 있습니다. Node 24 이상과 정품 Visual Studio x64 CRT는 개발 PC의 선행 요건입니다. 자세한 요건은 [윈도우 빌드 검증](docs/윈도우빌드검증.md)에 있습니다.

```powershell
powershell -ExecutionPolicy Bypass -File scripts/windows-build.ps1
```

PowerShell 스크립트는 Windows PowerShell 5.1에서도 한글 소스를 올바르게 읽도록 UTF-8 BOM으로 저장합니다. 실행 중 Node/npm 입출력도 UTF-8로 맞추고 종료 시 기존 설정을 복원합니다. 이 다운로드는 설치 파일을 만드는 개발 PC에서만 수행하며 폐쇄망의 설치 EXE·앱은 외부 다운로드를 하지 않습니다.

빌드 파일 다운로드는 Node 연결 → Windows 기본 다운로드 → 고정 SHA-256이 있는 파일의 해시 인증 대체 순으로 자동 처리합니다. 마지막 경로는 인증서 오류 60/77에만 적용하고 저장소·설치 패키지에 고정된 원본 해시와 다르면 사용하지 않습니다. 범용 API·npm 레지스트리·사내 AI의 인증서 검증을 전역으로 끄지 않습니다. 수동 모델 ZIP은 보조 자료로만 유지합니다.

Mac의 성공한 테스트를 Windows 설치·오프라인 반입 성공으로 해석하지 않습니다.

개발 도구는 인터넷이 되는 개발 환경에서 설치하고, Windows x64에서 최종 빌드·검증합니다. 설치 EXE에 앱 실행 환경·Kordoc·SQLite 엔진·OCR·소형 임베딩 모델을 모두 동봉합니다. 대상 PC에서는 Node.js, npm, Python, DB 서버, 모델을 따로 설치하지 않습니다. SQLite 업무 DB는 앱이 처음 업무를 만들거나 가져올 때 자동으로 생성합니다.

## 관련 공식 자료

- [Kordoc](https://github.com/chrisryugj/kordoc)
- [Kordoc 오프라인 배포](https://github.com/chrisryugj/kordoc/blob/main/docs/offline-deployment.md)
- [Electron 패키징](https://www.electronjs.org/docs/latest/tutorial/tutorial-packaging)
- [Electron Forge ZIP](https://www.electronforge.io/config/makers/zip)
- [SQLite FTS5](https://www.sqlite.org/fts5.html)
