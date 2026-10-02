import {build} from 'esbuild';
import {existsSync} from 'node:fs';
const entries:Record<string,string>={app:'src/main/app.ts'};
if(existsSync('src/main/documents/worker.ts'))entries['document-worker']='src/main/documents/worker.ts';
if(existsSync('src/main/embedding/worker.ts'))entries['embedding-worker']='src/main/embedding/worker.ts';
if(existsSync('src/main/retrieval/worker.ts'))entries['retrieval-worker']='src/main/retrieval/worker.ts';
await build({entryPoints:entries,outdir:'dist/main',outExtension:{'.js':'.cjs'},bundle:true,platform:'node',format:'cjs',target:'node22',external:['electron','kordoc','@huggingface/transformers','sharp'],define:{'import.meta.url':'__workpackModuleUrl'},banner:{js:'const __workpackModuleUrl = require("node:url").pathToFileURL(__filename).href;'}});
// 샌드박스 preload에는 __filename과 node:url이 없습니다. Electron 통신만 묶습니다.
await build({entryPoints:['src/preload/index.ts'],outfile:'dist/main/preload.cjs',bundle:true,platform:'node',format:'cjs',target:'node22',external:['electron']});
