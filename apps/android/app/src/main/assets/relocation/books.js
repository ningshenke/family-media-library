"use strict";

const transferableBook = f => ["txt","epub","kindle","pdf","cbz","comic-dir"].includes(f);

async function readBookTask(op,owner,input) {
  // A pending replacement and an available download can coexist for one book.
  // Keep the chosen store and generation fixed throughout the copy.
  const completed=input.completed===true, store=completed?"books":"jobs";
  if(op==="bookTasks") return transaction([store],"readonly",s=>new Promise((resolve,reject)=>{
    const items=[],range=input.after?IDBKeyRange.bound([owner,input.after],[owner,[]],true):prefix(owner);
    const request=s[store].openCursor(range);
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const c=request.result;
      if(!c){resolve({items,after:null});return;}
      const j=c.value;
      if(transferableBook(j.format)){
        if(items.length===20){resolve({items,after:items[19].id});return;}
        items.push({id:j.id,title:j.title,gen:j.gen,cursor:j.cursor,count:j.plan.count});
      }
      c.continue();
    };
  }));
  const found=await transaction([store,"pages","assets"],"readonly",async s=>{
    const key=[owner,input.id,input.gen], j=await read(s[store].get(key.slice(0,2)));
    if(!j || j.gen!==input.gen || !transferableBook(j.format))throw Error("旧地址的下载已移除或更换。");
    if(op==="bookTask")return {id:j.id,completed,format:j.format,first:j.plan.first,count:j.plan.count,
      order:j.plan.numbers?sha256(JSON.stringify(j.plan.numbers)):null,images:Boolean(j.imagePublication),
      cursor:j.cursor, assets:j.assetCursor || 0, chunk:j.pdfSource?.chunk,
      pdf:Boolean(j.pdfSource),layout:!!j.assetCount && ["epub","kindle"].includes(j.format)};
    if(op==="bookPages"){
      if(!Array.isArray(input.numbers) || input.numbers.length>16)throw Error("读取正文页数无效。");
      const items=[];
      for(const n of input.numbers){
        const i=indexOfPage(j.plan,n);
        if(i<0 || i>=j.cursor)continue;
        const p=await read(s.pages.get([...key,n]));
        if(p && p.text.length<=8192 && sha256(p.text)===p.sha256)items.push({page:n,text:p.text,sha256:p.sha256});
      }
      return {items};
    }
    const i=input.index;
    if(!Number.isSafeInteger(i) || i<0 || i>=j.assetCursor)return {};
    const asset=await read(s.assets.get([...key,i]));
    if(!asset?.blob || !asset.checksum)return {};
    if(op==="bookAsset")return {size:asset.blob.size,type:asset.blob.type,checksum:asset.checksum};
    if(op!=="bookSlice" || asset.checksum!==input.checksum || !Number.isSafeInteger(input.offset) ||
        input.offset<0 || input.offset>=asset.blob.size)throw Error("旧地址的资源分片已变化。");
    return asset.blob.slice(input.offset,input.offset+192*1024);
  });
  if(!(found instanceof Blob))return found;
  const bytes=new Uint8Array(await found.arrayBuffer());
  let binary="";
  for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return {data:btoa(binary)};
}
