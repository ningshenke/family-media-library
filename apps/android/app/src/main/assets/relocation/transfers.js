"use strict";

async function readTransfer(op, owner, input) {
  if (op === "partialList") return mediaStore.partialPage(owner,input.after,20);
  const m = await mediaStore.item(owner,input.key);
  if (!m || m.generation !== input.generation) throw Error("旧地址的下载任务已移除或更换。");
  if (op === "partialAccess" && m.library) {
    await mediaStore.availability(owner,m.key,input.unavailable);
    return {};
  }
  if (op === "partialJob") {
    if (m.size === m.bytes) throw Error("旧地址的这份下载已经完成。");
    const {key,generation,id,kind,work,library,collectionId,title,compatible,subtitle,bytes,size,etag,type} = m;
    return {key,generation,id,kind,work,library,collectionId,title,compatible,subtitle,bytes,size,etag,type};
  }
  if (op !== "partialRead" || !Number.isSafeInteger(input.offset) || !Number.isSafeInteger(input.count) ||
      input.count < 1 || input.count > 256*1024) throw Error("分片范围无效。");
  const bytes = await mediaStore.storedSlice(m,input.offset,input.count,true);
  let binary = "";
  for (let i=0;i<bytes.length;i+=8192) binary += String.fromCharCode(...bytes.subarray(i,i+8192));
  return {data:btoa(binary),count:bytes.length};
}

async function receiveTransfer(op,input) {
  try {
    const {owner,key} = input;
    const prior = await mediaStore.item(owner,key);
    if (op === "transferBegin") {
      const {file,head,compatible} = input;
      if (mediaStore.key(file)!==key || (prior && (prior.work!==file.work || prior.compatible!==compatible || (prior.subtitle || null)!==(file.subtitle || null) ||
          (prior.size!==null && (prior.size!==head.size || prior.etag!==head.etag || prior.type!==head.type)))))
        throw Error("新地址已有其他版本的下载，请先在新地址的离线影音中核对。");
      const jobs = await mediaStore.schedule(owner,[file],compatible);
      const job = jobs[0] || prior;
      if (!job || (prior && prior.generation!==job.generation) || job.compatible!==compatible) throw Error("新地址的下载已变化。");
      const current = await mediaStore.begin(job,head);
      return {bytes:current.bytes,generation:current.generation};
    }
    if (!prior || prior.generation!==input.generation || prior.unavailable || prior.bytes!==input.offset)
      throw Error("新地址的下载已变化，请重新核对。");
    if (op === "transferReady") {
      const nonce = uid();
      await readerDeviceSession.writePreference("movedDownload:"+owner,{nonce,key,generation:prior.generation,tag:input.tag});
      return {nonce};
    }
    if (op !== "transferAppend" || input.data.length>350000) throw Error("无法接收此分片。");
    const binary = atob(input.data);
    if (!binary.length || binary.length!==input.count) throw Error("本机分片未读完整。");
    const payload = new Uint8Array(binary.length);
    for (let i=0;i<payload.length;i++) payload[i]=binary.charCodeAt(i);
    const saved = await mediaStore.append(prior,new Blob([payload]));
    return {bytes:saved.bytes};
  } catch (e) {
    if (e.name==="QuotaExceededError") throw Error("手机存储空间不足。已接收的分片可以在腾出空间后继续使用。");
    throw e;
  }
}
