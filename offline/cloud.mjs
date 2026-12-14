// Private R2 objects only. Never forward either service's credentials to the other.
import {writeFile, mkdir} from 'node:fs/promises'
import {dirname} from 'node:path'

export async function object(bucket, key, value) {
  const account=process.env.CLOUDFLARE_ACCOUNT_ID
  const token=process.env.CLOUDFLARE_API_TOKEN
  if(!account || !token) throw Error('Missing R2 configuration')
  const url='https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/'+bucket+'/objects/'+key
  for(let i=0;i<4;i++){
    const response=await fetch(url,{
      redirect:'error',signal:AbortSignal.timeout(30000),
      method:value?'PUT':'GET',body:value?JSON.stringify(value):undefined,
      headers:{Authorization:'Bearer '+token,...(value?{'Content-Type':'application/json'}:{})}
    })
    if(response.ok)return response
    if(!value && response.status===404 && bucket==='moji-wishes')return null
    if((response.status!==429 && response.status<500)||i===3)
      throw Error('R2 '+bucket+' HTTP '+response.status)
    await new Promise(r=>setTimeout(r,1500*2**i))
  }
}

export async function download(path,file){
  const response=await object('moji-pages',path)
  const data=new Uint8Array(await response.arrayBuffer())
  if(!data.length||data.length>16*1024*1024)throw Error('Invalid page size')
  await mkdir(dirname(file),{recursive:true})
  await writeFile(file,data,{mode:0o600})
}

const indexKey='offline/index.json'
const valid=url=>/^https:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9_-]+$/.test(url)
export async function publishIndex(available,updates){
  const response=await object('moji-wishes',indexKey)
  const old=response?await response.json():[]
  const links=new Map(old.map(x=>[x.id,x.quarkUrl]))
  for(const [id,url] of updates)links.set(id,url)
  const items=[]
  for(const [id,quarkUrl] of links){
    const book=available.get(id)
    if(!book||!valid(quarkUrl))continue
    const pages=book.chapters.reduce((n,c)=>n+c.pages.length,0)
    items.push({id,title:book.title,license:book.license,pages,format:'CBZ',quarkUrl,readerHref:'#/series/'+id})
  }
  if(items.length && JSON.stringify(items)!==JSON.stringify(old))
    await object('moji-wishes',indexKey,items)
  console.log('Published archives:',items.length)
}
