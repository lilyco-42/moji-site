import assert from 'node:assert/strict'
import {archiveStore} from '../functions/api/_lib/archive-store.ts'
const mock={get:async()=>({body:'page'}),put:async()=>{}}
const env={MOJI_ARCHIVE_KEY:'fixture',BOOKS:mock,WISHES:mock}
async function check(path,expected,body,auth=true){
 const req=new Request('https://example.org/',{headers:auth?{Authorization:'Bearer fixture'}:{},method:body?'PUT':'GET',body})
 assert.equal((await archiveStore(req,env,path)).status,expected)
}
const page='moji-pages/pages/miss-lonely/0001.avif'
await check(page,403,undefined,false)
await check(page,200)
await check(page,403,'write')
await check('moji-wishes/reader/v1/private.json',403)
await check('moji-pages/pages/unlisted/01.avif',403)
await check('moji-wishes/offline/index.json',403,'[{}]')
await check('moji-wishes/offline/v1/miss-lonely.json',204,JSON.stringify({digest:'a'.repeat(64),url:'https://pan.quark.cn/s/example',chapters:['one']}))
