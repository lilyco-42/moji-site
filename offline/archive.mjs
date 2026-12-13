// All paths are generated locally. Do not embed signed URLs or reader identities.
const utf8 = new TextEncoder()
const formats = new Set(['avif','png','webp','jpg','jpeg'])
export function pageFormat(bytes) {
  const text = new TextDecoder('ascii').decode(bytes.subarray(0,16))
  if (text.slice(4,12)==='ftypavif') return 'avif'
  if (text.startsWith('RIFF') && text.slice(8,12)==='WEBP') return 'webp'
  if (bytes[0]===137 && text.slice(1,4)==='PNG') return 'png'
  if (bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'jpg'
  throw Error('invalid page')
}
export function credits(book,chapters) {
  return [book.title,book.author,book.source_url,book.license,book.license_url,
    '墨页离线版 · 图片已转码并按章节排版',
    ...chapters.flatMap(c=>['',c.title,c.translation,c.source_url])].join('\n')
}
export async function archive(wasm) {
  const {instance}=await WebAssembly.instantiate(wasm)
  const {buffer,checksum,memory}=instance.exports
  const offset=buffer()
  const files=[], directory=[]
  let length=0, pages=0
  function add(name,bytes) {
    if (!bytes.length || bytes.length>16*1024*1024 || length+bytes.length>256*1024*1024 ||
        directory.length>=10000) throw Error('archive limit')
    new Uint8Array(memory.buffer, offset, bytes.length).set(bytes)
    const filename=utf8.encode(name)
    const local=new Uint8Array(30+filename.length)
    const h=new DataView(local.buffer)
    h.setUint32(0,0x04034b50,true)
    h.setUint16(4,20,true)
    h.setUint16(12,33,true)
    h.setUint32(14,checksum(bytes.length),true)
    h.setUint32(18,bytes.length,true)
    h.setUint32(22,bytes.length,true)
    h.setUint16(26,filename.length,true)
    local.set(filename,30)
    const entry=new Uint8Array(46+filename.length)
    const d=new DataView(entry.buffer)
    d.setUint32(0,0x02014b50,true)
    d.setUint16(4,20,true)
    entry.set(local.subarray(4,30),6)
    d.setUint32(42,length,true)
    entry.set(filename,46)
    files.push(local,bytes)
    directory.push(entry)
    length+=local.length+bytes.length
  }
  return {
    page(bytes) {
      const ext=pageFormat(bytes)
      if (!formats.has(ext)) throw Error('format')
      add(String(++pages).padStart(5,'0')+'.'+ext,bytes)
    },
    finish(attribution) {
      if(!pages || !attribution) throw Error('missing content')
      add('CREDITS.txt',utf8.encode(attribution))
      const end=new DataView(new ArrayBuffer(22))
      end.setUint32(0,0x06054b50,true)
      end.setUint16(8,directory.length,true)
      end.setUint16(10,directory.length,true)
      end.setUint32(12,directory.reduce((n,b)=>n+b.length,0),true)
      end.setUint32(16,length,true)
      return new Blob([...files,...directory,end.buffer],{type:'application/vnd.comicbook+zip'})
    }
  }
}
