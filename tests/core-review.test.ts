import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Service, type Host } from '../src/main/service';
import { Store, DEFAULT_SETTINGS } from '../src/main/storage/store';
import { readWorkpack, writeWorkpack } from '../src/main/workpack/container';
import { chat, embeddings } from '../src/main/llm/client';

vi.mock('../src/main/llm/client', () => ({
  chat: vi.fn(async () => JSON.stringify({ answer: '정산 자료를 대조합니다. [1]', usedCitationIds: ['1'], missing: [] })),
  requestApi: vi.fn(),
  embeddings: vi.fn(async (_settings, _key, texts: string[]) => ({
    vectors: texts.map(() => [1, 1]), dimensions: 2, model: 'test-embed', fingerprint: 'review-fingerprint',
  })),
}));

const password = 'review-only-package-password';
const roots: string[] = [];
const stores: Store[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'workpack-core-review-'));
  roots.push(root);
  const store = new Store(root, { encrypt: s => Buffer.from(s), decrypt: b => Buffer.from(b).toString() });
  stores.push(store);
  const target = join(root, 'review.workpack');
  const host: Host = { platform: 'test', chooseDocuments: async () => [], saveFile: async () => target, choosePackage: async () => target, openPlaintext: async () => {} };
  const service = new Service(store, host);
  const detail = store.createWork({ title: '검토 업무', purpose: '코어 검토', owner: '검토자', cycle: '매월' });
  const documentId = randomUUID();
  detail.documents.push({ id: documentId, name: '정산 자료.txt', status: 'ready', markdown: '정산 자료를 대조합니다.', createdAt: new Date().toISOString(), secretReviewRequired: false });
  store.saveWork(detail);
  store.putAsset(detail.work.id, documentId, '정산 자료.txt', Buffer.from('정산 자료를 대조합니다.'));
  store.replaceChunks(detail.work.id, documentId, [{ id: randomUUID(), documentId, text: '정산 자료를 대조합니다.', location: '본문' }]);
  return { store, service, target, id: detail.work.id, documentId };
}
afterEach(() => {
  vi.clearAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('코어 비밀정보 경계 회귀 검토', () => {
  it('같은 인증정보와 자산 ID라도 업무별로 분리한다', () => {
    const { store, id } = fixture();
    const other = store.createWork({ title: '별도 업무', purpose: '', owner: '', cycle: '' }).work.id;
    const sharedId = randomUUID();
    store.putSecret(id, sharedId, 'review-first-secret');
    store.putSecret(other, sharedId, 'review-second-secret');
    store.putAsset(id, sharedId, 'a.txt', Buffer.from('first'));
    store.putAsset(other, sharedId, 'b.txt', Buffer.from('second'));
    expect(store.reveal(id, sharedId)).toBe('review-first-secret');
    expect(store.reveal(other, sharedId)).toBe('review-second-secret');
    expect(store.getAsset(id, sharedId).bytes.toString()).toBe('first');
    expect(store.getAsset(other, sharedId).bytes.toString()).toBe('second');
  });

  it('가져온 문서 원본으로 위장한 실행파일을 외부 프로그램에 넘기지 않는다', async () => {
    const { store, service, target, id, documentId } = fixture();
    await service.exportWork(id, password);
    const files = await readWorkpack(target, password);
    delete files[`sources/${documentId}/정산 자료.txt`];
    files[`sources/${documentId}/payload.exe`] = Buffer.from('MZ-review-only-not-an-executable');
    const incoming = join(store.root, 'incoming.workpack');
    await writeWorkpack(incoming, files, password);
    const opened: string[] = [];
    const importedService = new Service(store, { platform: 'test', chooseDocuments: async () => [], saveFile: async () => null, choosePackage: async () => incoming, openPlaintext: async name => { opened.push(name); } });
    try {
      const imported = await importedService.importWork(password);
      if (imported) await importedService.openDocument(imported.work.id, documentId);
    } catch { /* 가져오기 또는 원본 열기에서 실행파일을 거부한다. */ }
    expect(opened).toEqual([]);
  });

  it('지원 문서 원본은 바이트를 변경하지 않고 가져오며 임의 처리 자산은 열지 않는다', async () => {
    const { store, service, target, id, documentId } = fixture();
    const original = Buffer.from('정산 원본\n업무 비밀값이 포함된 원본은 수정하지 않는다.');
    store.putAsset(id, documentId, '정산 자료.txt', original);
    store.putAsset(id, 'parsed-'+documentId, 'blocks.json', Buffer.from('[]'));
    await service.exportWork(id, password);
    const files = await readWorkpack(target, password);
    expect(Buffer.from(files[`sources/${documentId}/정산 자료.txt`])).toEqual(original);
    const imported = await service.importWork(password);
    expect(store.getAsset(imported!.work.id, documentId).bytes).toEqual(original);
    await expect(service.openDocument(imported!.work.id, 'parsed-'+documentId)).rejects.toThrow('문서 식별자');
  });

  it('현재 개인 API 키를 금고 비밀값으로 저장한 경우 내보내기를 거부한다', async () => {
    const { store, service, id } = fixture();
    const apiKey = 'review-vault-personal-key-2026';
    store.saveSettings({ ...DEFAULT_SETTINGS, apiKey });
    await service.saveCredential(id, { system: '테스트', username: 'user', note: '', secret: apiKey });
    await expect(service.exportWork(id, password)).rejects.toThrow('개인 API 키');
  });

  it('현재 개인 API 키를 업무 메타데이터와 원본 자산에 포함한 패키지를 내보내지 않는다', async () => {
    const { store, service, target, id, documentId } = fixture();
    const apiKey = 'review-personal-key-unique-2026';
    const detail = store.getWork(id);
    detail.work.purpose = apiKey;
    store.saveWork(detail);
    store.putAsset(id, documentId, '정산.txt', Buffer.from(`정산 자료 ${apiKey}`));
    store.saveSettings({ ...DEFAULT_SETTINGS, apiKey });
    let exported = false;
    try { await service.exportWork(id, password); exported = true; } catch { /* 키가 포함된 원본 내보내기 거부도 허용한다. */ }
    if (exported) {
      const files = await readWorkpack(target, password);
      expect(Object.entries(files).filter(([, bytes]) => Buffer.from(bytes).includes(Buffer.from(apiKey))).map(([name]) => name)).toEqual([]);
    }
  });

  it('AI 요청의 출처 이름과 위치에서도 API 키와 인증정보를 가린다', async () => {
    const { store, service, id, documentId } = fixture();
    const apiKey = 'review-personal-key-unique-2026', secret = 'review-vault-secret-unique-2026';
    store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', apiKey });
    await service.saveCredential(id, { system: '업무 시스템', username: 'user', note: '', secret });
    const detail = store.getWork(id);
    detail.documents[0].name = `정산 ${apiKey}.txt`;
    store.saveWork(detail);
    store.replaceChunks(id, documentId, [{ id: randomUUID(), documentId, text: '정산 자료를 대조합니다.', location: `시트 ${secret}` }]);
    await service.ask(id, '정산');
    const prompt = vi.mocked(chat).mock.calls.at(-1)?.[3];
    expect(prompt).not.toContain(apiKey);
    expect(prompt).not.toContain(secret);
  });

  it('API 키 등록 전에 저장된 청크를 사내 임베딩에 보낼 때 다시 가린다', async () => {
    const { store, service, id, documentId } = fixture();
    const apiKey = 'review-personal-key-unique-2026';
    store.replaceChunks(id, documentId, [{ id: randomUUID(), documentId, text: `정산 자료 ${apiKey}`, location: '본문' }]);
    store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', embeddingProvider: 'internal', embeddingModel: 'test-embed', apiKey });
    await service.rebuildIndex(id);
    const transmitted = vi.mocked(embeddings).mock.calls.flatMap(call => call[2]);
    expect(transmitted.join('\n')).not.toContain(apiKey);
  });

  it('재색인 중 저장된 비밀값과 새 인증정보를 이전 업무 스냅샷으로 덮어쓰지 않는다', async () => {
    const { store, service, id, documentId } = fixture();
    const secret = 'review-concurrent-vault-secret-2026';
    store.replaceChunks(id, documentId, [{ id: randomUUID(), documentId, text: `정산 자료 ${secret}`, location: '본문' }]);
    store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', embeddingProvider: 'internal', embeddingModel: 'test-embed', apiKey: 'review-api-key' });
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(embeddings).mockImplementationOnce(async () => {
      started(); await waiting;
      return { vectors: [[1, 1]], dimensions: 2, model: 'test-embed', fingerprint: 'review-fingerprint' };
    });
    const rebuilding = service.rebuildIndex(id);
    await entered;
    await service.saveCredential(id, { system: '새 시스템', username: 'user', note: '', secret });
    release();
    try { await rebuilding; } catch { /* 업무 리비전 변경을 감지하고 재색인을 거부해도 된다. */ }
    expect(store.getWork(id).credentials).toHaveLength(1);
    expect(store.chunks(id).map(c => c.text).join('\n')).not.toContain(secret);
  });

  it('재색인 중 API 키나 검색 서버 설정이 바뀌면 기존 색인을 보존한다', async () => {
    const { store, service, id } = fixture();
    const settings = { ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', embeddingProvider: 'internal' as const, embeddingModel: 'test-embed', apiKey: 'review-before-key' };
    store.saveSettings(settings);
    const before = store.chunks(id);
    vi.mocked(embeddings).mockImplementationOnce(async () => {
      store.saveSettings({ ...settings, apiKey: 'review-after-key', embeddingBaseUrl: 'https://changed.example/v1' });
      return { vectors: [[1, 1]], dimensions: 2, model: 'test-embed', fingerprint: 'review-fingerprint' };
    });
    await expect(service.rebuildIndex(id)).rejects.toThrow('설정이 변경');
    expect(store.chunks(id)).toEqual(before);
    expect(store.getWork(id).embedding).toBeUndefined();
  });

  it('색인 게시가 중간에 실패해도 이전 청크와 업무 리비전을 원자적으로 보존한다', async () => {
    const { store, service, id } = fixture();
    store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', embeddingProvider: 'internal', embeddingModel: 'test-embed', apiKey: 'review-api-key' });
    const chunksBefore = store.chunks(id), workBefore = store.getWork(id);
    store.db.exec("CREATE TRIGGER review_fail_publication BEFORE INSERT ON chunks BEGIN SELECT RAISE(ABORT, 'review publication failure'); END;");
    await expect(service.rebuildIndex(id)).rejects.toThrow('review publication failure');
    expect(store.chunks(id)).toEqual(chunksBefore);
    expect(store.getWork(id)).toEqual(workBefore);
    expect((store.db.prepare('SELECT count(*) as count FROM chunk_search WHERE work_id=?').get(id) as {count:number}).count).toBe(chunksBefore.length);
  });

  it('모델의 선택 출처 번호를 반환된 출처 순서와 일치하게 다시 매긴다', async () => {
    const { store, service, id, documentId } = fixture();
    store.saveSettings({ ...DEFAULT_SETTINGS, baseUrl: 'https://internal.example/v1', model: 'test-model', apiKey: 'review-api-key' });
    store.replaceChunks(id, documentId, [{ id: randomUUID(), documentId, text: '정산 자료를 대조합니다.', location: '첫째' }, { id: randomUUID(), documentId, text: '정산 자료를 대조합니다.', location: '둘째' }]);
    vi.mocked(chat).mockResolvedValueOnce(JSON.stringify({ answer: '정산 절차 [2]', usedCitationIds: ['2'], missing: [] }));
    const answer = await service.ask(id, '정산');
    expect(answer.text).toBe('정산 절차 [1]');
    expect(answer.citations).toHaveLength(1);
  });

  it('합성 업무 원본을 다시 검토하고 알 수 없는 설정 속성을 저장하지 않는다', async () => {
    const { service, store } = fixture();
    const sample = await service.loadSampleWork();
    const reviewed = await service.reviewDocument(sample.work.id, sample.documents[0].id, []);
    expect(reviewed.documents[0].status).toBe('ready');
    await service.saveSettings({ ...DEFAULT_SETTINGS, apiKey: 'review-api-key', unexpectedSecret: 'review-hidden-key' } as typeof DEFAULT_SETTINGS & {apiKey:string});
    expect(store.getSettings()).not.toHaveProperty('unexpectedSecret');
    await expect(service.saveSettings(null as never)).rejects.toThrow('입력 객체');
  });
});
