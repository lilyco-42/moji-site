import type {ReadableSeries,ReadableChapter} from '../src/data'
export function archive(wasm:ArrayBuffer):Promise<{page(bytes:Uint8Array):void;finish(attribution:string):Blob}>
export function credits(series:ReadableSeries,chapters:ReadableChapter[]):string
