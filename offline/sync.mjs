// Local broker. Never export Quark credentials, page grants or reading histories.
import {readFile,writeFile,mkdir,rename,stat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {homedir} from 'node:os'
import {resolve,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {archive,credits} from './archive.mjs'
import {object,download,publishIndex} from './cloud.mjs'
const cloud=process.argv.includes('--cloud')
const updates=new Map()
const exec=promisify(execFile)
const root=fileURLToPath(new URL('../',import.meta.url))
const dir=resolve(process.env.MOJI_ARCHIVES || join(homedir(),'.local/share/moji-archives'))
const media=resolve(process.env.MOJI_IMAGES || join(root,'media/pages'))
const kuake=process.env.KUAKE_STUDIO || 'kuake-studio'
const readJSON=async file=>JSON.parse(await readFile(file,'utf8'))
const config=await readJSON(join(root,'shared/reading.json'))
const books=(await readJSON(join(root,'public/readable.json'))).series
const wasm=await readFile(join(root,'public/moji-archive.wasm'))
const publish=process.argv.includes('--publish')
const safe=/^[\w-]+$/
const eligible=b=>safe.test(b.id) && b.license_url && b.chapters.length &&
  b.chapters.every(c=>(c.source_url||b.source_url) && c.pages.length) &&
  ((config.downloads.includes(b.id)&&b.license==='CC BY 4.0')||config.downloadLicenses.includes(b.license))
const available=new Map(books.filter(eligible).map(b=>[b.id,b]))
await mkdir(dir,{recursive:true,mode:0o700})
let ranking=[]
if(process.argv.includes('--hot')) {
  try{
    const response=await fetch('https://moji.lilyco42.top/api/social/archive-week',{
      credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)
    })
    if(!response.ok)throw Error()
    ranking=(await response.json()).ids.filter(id=>available.has(id))
    console.log('eligible weekly hits',ranking.length)
  }catch{process.exitCode=1;console.warn('weekly chart unavailable; using curated list')}
}
if(cloud && !publish)throw Error('Cloud mode requires --publish')
const requested=process.argv.slice(2).filter(x=>!x.startsWith('--'))
const ids=[...new Set([...requested,...config.downloads,...ranking])].slice(0,4)
async function studio(op,args){
  try {
    const env=cloud?{HOME:homedir(),PATH:process.env.PATH,KUAKE_COOKIE:process.env.KUAKE_COOKIE}:process.env
    const result=await exec(kuake,['--cli',op,...args,'--json'],{env,timeout:600000,maxBuffer:4*1024*1024})
    const data=JSON.parse(result.stdout)
    if (!data.success) throw Error()
    return data
  }catch(e){
    const msg=String(e.stderr||'')+String(e.stdout||'')
    const reason=msg.match(/401|403|429|expired|SKIPPED|Unauthorized|LOGIN_REQUIRED|TIMEOUT|not found|too large/i)
    throw Error('Kuake Studio '+op+' failed '+(reason?.[0]||''))
  }
}
async function run(id){
  const book=available.get(id)
  if(!book) throw Error('not eligible')
  const manifest=join(dir,id+'.json')
  const key='offline/v1/'+id+'.json'
  const digest=createHash('sha256').update(JSON.stringify(book)).digest('hex')
  if(cloud){
    const response=await object('moji-wishes',key)
    const remote=response?await response.json():null
    if(remote?.url && (remote.digest===digest ||
      (!remote.digest && remote.rev==='49f652f9d8abea7f' && id==='pepper-carrot'))){
      if(!remote.digest)await object('moji-wishes',key,{...remote,digest})
      updates.set(id,remote.url)
      console.log('Unchanged',id)
      return
    }
  }
  const entries=[]
  let bytes=0
  const hash=createHash('sha256').update(JSON.stringify(book))
  for(const c of book.chapters) for(const src of c.pages){
    const url=new URL(src)
    const path=decodeURIComponent(url.pathname)
    if(url.origin!=='https://media.lilyco42.top'|| !path.startsWith('/pages/'+id+'/')||
        !/^\/pages\/[\w./-]+$/.test(path)||path.includes('..'))throw Error('invalid manifest')
    const file=join(media,path.slice(7))
    if(cloud)await download(path.slice(1),file)
    const st=await stat(file)
    bytes+=st.size
    if(bytes>230*1024*1024)throw Error('volume too large')
    if(!cloud)hash.update(st.size+':'+st.mtimeMs+';')
    entries.push(file)
  }
  const rev=hash.digest('hex').slice(0,16)
  const file='Moji-'+id+'-'+rev+'.cbz'
  const target=join(dir,file)
  const previous=await readJSON(manifest).catch(e=>{if(e.code!=='ENOENT')throw e})
  const state=previous?.rev===rev?previous:{rev,chapters:book.chapters.map(c=>c.id)}
  const save=async()=>{
    await writeFile(manifest+'.part',JSON.stringify(state),{mode:0o600})
    await rename(manifest+'.part',manifest)
  }
  if(!(await stat(target).catch(()=>null))){
    const pack=await archive(wasm)
    for (const path of entries)pack.page(await readFile(path))
    const blob=pack.finish(credits(book,book.chapters))
    await writeFile(target+'.part',new Uint8Array(await blob.arrayBuffer()),{mode:0o600})
    await rename(target+'.part',target)
  }
  console.log(file, entries.length,'pages',bytes,'bytes')
  if(!publish)return
  if(!state.uploaded){
    await studio('upload',['--file',target,'--dest','/'+file])
    state.uploaded=true;await save()
    console.log('uploaded',id)
  }
  if(!state.url){
    // New uploads may take a few seconds to appear in Quark's directory index.
    if (state.uploaded && !previous?.uploaded) await new Promise(r=>setTimeout(r,5000))
    const share=await studio('share',['--path','/'+file,'--days','0'])
    const url=JSON.stringify(share).match(/https:\/\/pan\.quark\.cn\/s\/[A-Za-z0-9_-]+/)?.[0]
    if(!url)throw Error('share link missing')
    state.url=url;await save()
    console.log('shared',id)
  }
  if(!state.registered){
    if(cloud){
      await object('moji-wishes',key,{rev,digest,chapters:state.chapters,url:state.url})
      updates.set(id,state.url)
    }else try{
      await exec(join(root,'node_modules/.bin/wrangler'),['r2','object','put','moji-wishes/offline/v1/'+id+'.json',
        '--remote','--file',manifest,'--content-type','application/json'],{cwd:root,timeout:90000})
    }catch{throw Error('R2 registration unavailable')}
    state.registered=true;await save()
    console.log('registered',id)
  }
}
if(cloud)await studio('user',[])
for(const id of ids)try{await run(id)}catch(error){console.error(id,String(error.message).slice(0,120));process.exitCode=1}

if(cloud && updates.size)await publishIndex(available,updates)
