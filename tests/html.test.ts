import { describe, expect, it } from 'vitest';
import { extractHtml } from '../src/main/documents/html';

const utf8 = (source: string) => new TextEncoder().encode(source);
describe('오프라인 HTML 글 추출', () => {
  it('한글·엔티티와 문단·제목·표 구분을 보존한다', () => {
    const result = extractHtml(utf8('<html><head><title>제외할 제목</title></head><body><h1>인수인계</h1><p>문서 &amp; 자료 &lt;확인&gt;</p><ul><li>첫 항목</li><li>둘째</li></ul><table><tr><th>담당</th><th>업무</th></tr><tr><td>담당자</td><td>정산</td></tr></table></body></html>'));
    expect(result.text).toContain('인수인계\n');
    expect(result.text).toContain('문서 & 자료 &lt;확인&gt;');
    expect(result.text).toMatch(/첫 항목\n+둘째/u);
    expect(result.text).toMatch(/담당\t업무\n+담당자\t정산/u);
    expect(result.text).not.toContain('제외할 제목');
    expect(result.encoding).toBe('utf-8');
  });
  it('스크립트와 외부 자원 및 숨김 내용을 실행·추출하지 않는다', () => {
    const result = extractHtml(utf8('<body><script>throw new Error("실행금지")</script><style>외부스타일</style><iframe src="https://example.invalid">외부틀</iframe><object>객체</object><embed src="file:///secret"/><template>템플릿</template><p hidden>숨김</p><p aria-hidden="true">접근숨김</p><div style="display: none !important">스타일숨김</div><p>보이는 글</p><img src="https://example.invalid/secret" alt="그림 설명"/></body>'));
    expect(result.text).toBe('보이는 글\n그림 설명');
  });
  it('외부 엔티티나 문서 타입의 원문을 글로 확장하지 않는다', () => {
    const result = extractHtml(utf8('<!DOCTYPE html [<!ENTITY secret SYSTEM "file:///etc/passwd">]><html><body><p>정상 &secret;</p></body></html>'));
    expect(result.text).not.toContain('root:');
    expect(result.text).not.toContain('file:///etc/passwd');
    expect(result.text).toContain('정상');
  });
  it('UTF-8 BOM을 인코딩 선언보다 우선한다', () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('<meta charset="euc-kr"><p>한글</p>')]);
    expect(extractHtml(bytes)).toMatchObject({ text: '한글', encoding: 'utf-8' });
  });
  it('UTF-16 BOM을 읽는다', () => {
    expect(extractHtml(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<p>한글</p>', 'utf16le')]))).toMatchObject({ text: '한글', encoding: 'utf-16le' });
  });
  it.each(['euc-kr', 'windows-949'])('%s 한글 인코딩 선언을 읽는다', charset => {
    const bytes = Buffer.concat([Buffer.from(`<meta charset="${charset}"><p>`), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), Buffer.from('</p>')]);
    expect(extractHtml(bytes)).toMatchObject({ text: '한글', encoding: 'euc-kr' });
  });
  it('http-equiv의 charset도 읽는다', () => {
    const bytes = Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=euc-kr"><p>'), Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), Buffer.from('</p>')]);
    expect(extractHtml(bytes).text).toBe('한글');
  });
  it('알 수 없는 인코딩과 손상된 입력 오류에는 원문을 노출하지 않는다', () => {
    expect(() => extractHtml(utf8('<meta charset="secret-unknown"><p>비밀번호</p>'))).toThrow('문서가 손상');
    expect(() => extractHtml(Buffer.from([0xff, 0xc0]))).toThrow('문서가 손상');
  });
  it('복구 가능한 잘못된 HTML도 원문 확인 경고와 함께 추출한다', () => {
    const result = extractHtml(utf8('<body><p attr=one>한글</p><div>다음</body>'));
    expect(result.text).toContain('한글');
    expect(result.warnings).toEqual([{ code: 'MALFORMED_HTML', message: expect.any(String) }]);
  });
  it('HTML 선택적 종료 태그와 중첩 숨김을 복구한다', () => {
    const result = extractHtml(utf8('<body><div hidden><div>비공개</div></div><p>첫 문단<p>둘째 문단<table><tr><td>담당자<td>정산<tr><td>후임<td>검증</table></body>'));
    expect(result.text).toMatch(/첫 문단\n+둘째 문단/u);
    expect(result.text).toMatch(/담당자\t정산\n+후임\t검증/u);
    expect(result.text).not.toContain('비공개');
    expect(result.warnings[0].code).toBe('MALFORMED_HTML');
  });
  it('복구 중에도 스크립트 안 가짜 태그와 주석·인용 속성을 글로 읽지 않는다', () => {
    const result = extractHtml(utf8('<body><p>첫<p>둘<script>const value="<p>비밀</p>"; fetch("https://example.invalid");</script><!-- <p>주석</p> --><img src="https://example.invalid" alt="그림 > 설명"><p>셋</body>'));
    expect(result.text).not.toMatch(/비밀|fetch|주석/u);
    expect(result.text).toContain('그림 &gt; 설명');
    expect(result.text).toContain('셋');
  });
  it.each(['', '<html><head><title>제목</title></head><body><script>내용</script></body></html>', '<p> </p>'])('글이 없으면 빈 문서 오류로 분류한다', source => {
    expect(() => extractHtml(utf8(source))).toThrow('빈 문서');
  });
});
