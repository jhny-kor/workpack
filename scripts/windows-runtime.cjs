/* eslint-disable @typescript-eslint/no-require-imports -- 동봉 Electron의 Node 모드에서 CJS로 실행하는 검증 경계입니다. */
const assert = require('node:assert/strict');
const { existsSync,mkdtempSync,rmSync } = require('node:fs');
const {tmpdir}=require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { Worker } = require('node:worker_threads');

async function main() {
  const root = process.argv[2];
  if (!root || !path.isAbsolute(root)) throw new Error('검증할 앱 폴더의 절대경로가 필요합니다.');
  const resources = process.platform === 'darwin' ? path.join(root, 'Contents', 'Resources') : path.join(root, 'resources');
  const application = path.join(resources, 'app.asar.unpacked');
  const requireApp = createRequire(path.join(application, 'runtime-probe.cjs'));
  // 외부 npm/Python/DB 서버 없이, 설치물에 동봉된 Electron의 Node에서 검사합니다.
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  try {
    assert.equal(db.prepare('SELECT 1 AS value').get().value, 1);
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(text); INSERT INTO probe(text) VALUES ('handover');");
    assert.equal(db.prepare("SELECT count(*) AS count FROM probe WHERE probe MATCH 'handover'").get().count,1);
  } finally { db.close(); }
  const ort = requireApp('onnxruntime-node');
  assert.ok(ort.InferenceSession);
  for(const model of ['det.onnx','rec_korean.onnx']){
    const session=await ort.InferenceSession.create(path.join(resources,'models/kordoc/ppocr',model),{executionProviders:['cpu'],intraOpNumThreads:2,interOpNumThreads:1});
    await session.release();
  }
  const sharp = requireApp('sharp');
  const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer();
  assert.ok(image.length > 0);
  assert.ok(existsSync(requireApp.resolve('@hyzyla/pdfium/pdfium.wasm')));
  const { PDFiumLibrary } = requireApp('@hyzyla/pdfium');
  const pdfium = await PDFiumLibrary.init();
  pdfium.destroy();

  function documentTask(task) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(application, 'dist/main/document-worker.cjs'), { workerData: { ...task, modelRoot: path.join(resources, 'models') } });
      const timer = setTimeout(() => { void worker.terminate(); reject(new Error('문서 워커 검증 시간 초과')); }, 90000);
      worker.once('error', error => { clearTimeout(timer); reject(error); });
      worker.once('message', message => { clearTimeout(timer); void worker.terminate(); if(message.error)reject(new Error(message.error));else resolve(message.result); });
    });
  }
  const hwpx = await documentTask({ task: 'generate', markdown: '# 설치 검증\n오프라인 업무 문서 시험입니다.' });
  const parsed = await documentTask({ task: 'parse', name: '설치검증.hwpx', bytes: hwpx });
  assert.ok(parsed.markdown.includes('설치 검증'));
  for(const file of ['license-inventory.json','오프라인_사용설명서.md','licenses/models/embedding-LICENSE','licenses/models/ocr-LICENSE','licenses/fonts/LICENSE.txt','licenses/electron/LICENSE','licenses/electron/LICENSES.chromium.html'])assert.ok(existsSync(path.join(resources,'release-resources',file)),`고지·사용설명서 누락: ${file}`);
  const searchRoot=mkdtempSync(path.join(tmpdir(),'workpack-runtime-search-'));
  try{
    const databasePath=path.join(searchRoot,'knowledge.sqlite'),searchDb=new DatabaseSync(databasePath);
    try{
      searchDb.exec("CREATE TABLE works(id TEXT PRIMARY KEY,payload TEXT); CREATE TABLE chunks(id TEXT,work_id TEXT,document_id TEXT,text TEXT,location TEXT,vector BLOB); CREATE VIRTUAL TABLE chunk_terms USING fts5(text,content=''); CREATE VIRTUAL TABLE chunk_substrings USING fts5(text,content='',tokenize='trigram');");
      const document={id:'doc',name:'설치검색검증.txt',status:'ready',secretReviewRequired:false};
      searchDb.prepare('INSERT INTO works VALUES(?,?)').run('work',JSON.stringify({documents:[document],confirmations:[],scenarios:[]}));
      const vector=Buffer.alloc(24);vector.write('WPVEC001');vector.writeDoubleLE(1,8);vector.writeDoubleLE(0,16);
      searchDb.prepare('INSERT INTO chunks VALUES(?,?,?,?,?,?)').run('chunk','work','doc','ＡＢＣ 월말정산보고서를 확인한다','1쪽',vector);
      for(const table of ['chunk_terms','chunk_substrings'])searchDb.prepare(`INSERT INTO ${table}(rowid,text) VALUES(1,?)`).run('abc 월말정산보고서를 확인한다');
      assert.equal(searchDb.prepare('SELECT typeof(vector) AS kind FROM chunks').get().kind,'blob');
    }finally{searchDb.close();}
    await new Promise((resolve,reject)=>{
      const worker=new Worker(path.join(application,'dist/main/retrieval-worker.cjs'),{workerData:{databasePath,workId:'work',documents:[{id:'doc',name:'설치검색검증.txt',status:'ready',secretReviewRequired:false}],additionalChunks:[],query:'ABC 정산보고',queryVector:[1,0],limit:8}});
      const timer=setTimeout(()=>{void worker.terminate();reject(new Error('SQLite 검색 워커 검증 시간 초과'));},90000);
      worker.once('error',error=>{clearTimeout(timer);reject(error);});worker.once('message',message=>{clearTimeout(timer);void worker.terminate();try{if(message.error)throw new Error(message.error);assert.equal(message.result[0].id,'chunk');assert.equal(message.result[0].location,'1쪽');assert.ok(message.result[0].text.includes('ＡＢＣ'));resolve();}catch(error){reject(error);}});
    });
  }finally{rmSync(searchRoot,{recursive:true,force:true});}
  const worker = new Worker(path.join(application, 'dist/main/embedding-worker.cjs'), { workerData: { modelRoot: path.join(resources, 'models') } });
  try {
    const embedding = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('검색 워커 검증 시간 초과')), 120000);
      worker.once('error', error => { clearTimeout(timer); reject(error); });
      worker.once('message', message => { clearTimeout(timer); if(message.error)reject(new Error(message.error));else resolve(message.result); });
      worker.postMessage({ id: 1, texts: ['query: 월말 정산 순서'] });
    });
    assert.equal(embedding.vectors[0].length, 384);
  } finally { await worker.terminate(); }
  console.log(JSON.stringify({ ok: true, platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node, checks: ['SQLite', 'ONNX 한국어 OCR 모델 로드', 'Sharp', 'PDFium WASM', 'Kordoc HWPX 왕복', '물리 워커', 'FTS5·NFKC·BLOB 혼합 검색 워커', '로컬 384차원 임베딩','라이선스 고지·오프라인 사용설명서'] }));
}
main().catch(error => { console.error(error instanceof Error ? error.message : '런타임 검증 실패'); process.exitCode = 1; });
