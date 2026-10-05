# 동봉 검색·OCR 모델

이 폴더는 EXE에 포함할 검색 모델·한국어 OCR 모델의 원본 저장 위치입니다. 업무 패키지에는 대형 모델 대신 검색 모델의 지문과 벡터를 저장합니다.

## 개발 PC 준비

외부 인터넷이 허용된 개발 PC에서만 다음을 실행합니다.

```sh
npm run ensure:models
npm run verify:bundle
```

`ensure:models`는 검색·OCR·모델 카드·라이선스 14개를 해시까지 검사합니다. 정상 파일은 다운로드 없이 재사용하고, 누락·손상 시 `prepare:models -- --download`를 실행한 뒤 다시 검증합니다. Windows 통합 빌드와 Forge 포장도 고지 수집 전에 이 단계를 자동 실행합니다. 기존 자료가 정상이어도 재준비하려면 `npm run ensure:models -- --refresh-models`, 다운로드 없이 검사만 하려면 `npm run ensure:models -- --offline`을 사용합니다. 설치 EXE와 앱 실행 중에는 이 다운로드 스크립트를 실행하지 않습니다.

다운로드용 Node는 `--use-system-ca`로 운영체제의 신뢰 인증서를 함께 사용합니다. 회사 CA가 Windows에 등록된 환경에서도 TLS 검증을 유지합니다. 별도 회사 PEM 파일은 `NODE_EXTRA_CA_CERTS` 환경변수로 지정합니다. 모델 정보 조회 시작과 연결 오류 코드를 출력하며, 인증서 등록이 필요한 경우의 안내는 [윈도우 빌드 검증](../../docs/윈도우빌드검증.md)에 있습니다.

`prepare:models`는 원본 모델 버전과 라이선스를 확인하고 고정 버전의 파일을 받습니다. 대형 모델 파일은 원본 배포 SHA-256과 대조하고 모든 파일의 해시·크기·출처를 `manifest.json`에 기록합니다. 배포 과정에서는 목록 전체를 다시 검증해야 합니다. 이 과정은 독립적인 코드 서명이나 공급망 검토를 대체하지 않습니다. 사용자·개발 안내는 한글로 작성하며, 원본 모델 카드와 법적 라이선스 고지는 공급자의 원문을 보존합니다.

## 검색 모델

- 모델: `Xenova/multilingual-e5-small`, 원본 `intfloat/multilingual-e5-small`
- 원본 라이선스: MIT. 배포본에 원본 라이선스·저작권 고지를 유지해야 합니다.
- 형식: ONNX q8, 384차원, 평균 풀링, 정규화, CPU 실행
- 문서 접두어: `passage:`, 질문 접두어: `query:`
- 실행 시 외부 모델 다운로드와 외부 캐시 사용을 금지합니다.
- 모델·토크나이저·풀링·접두어 규칙 중 하나가 바뀌면 지문이 바뀌므로 색인을 다시 만듭니다.
- 한국어 문서 청크는 700자, 일부 겹침으로 나누지만 모델 최대 512토큰을 넘는 입력은 잘릴 수 있습니다. 실제 회사 문서 검색 품질 평가는 별도로 필요합니다.

## OCR 모델

Kordoc 4.18.1이 사용하는 PP-OCRv5 감지 모델과 한국어 인식 모델·문자 사전입니다. 원본 라이선스는 Apache-2.0입니다. 원본 모델 카드와 라이선스 고지는 배포 시 유지해야 합니다.

`kordoc/ppocr/`의 세 파일을 원본 해시와 대조한 뒤 Kordoc의 로컬 캐시에 연결합니다. `KORDOC_OFFLINE=1`을 강제하여 모델이 없거나 잘못되어도 다운로드하지 않습니다. 수식 OCR은 이번 구현에서 끕니다.

## 검증 경계

모델 동봉 여부와 실제 모델 실행 성공은 다릅니다. 로컬 임베딩 작업은 별도 CPU 워커에서 실제로 실행하며 최초 로딩 시 목록의 해시를 검사합니다. 문서 파싱도 별도 워커에서 실행합니다. macOS에서의 성공은 Windows DLL·설치 파일의 성공을 증명하지 않으므로, Windows 빌드 PC와 폐쇄망 PC에서 별도 시험이 필요합니다.

공식 자료: [E5 원본](https://huggingface.co/intfloat/multilingual-e5-small), [ONNX 변환 모델](https://huggingface.co/Xenova/multilingual-e5-small), [Kordoc](https://github.com/chrisryugj/kordoc).
