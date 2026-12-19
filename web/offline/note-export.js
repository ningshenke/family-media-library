"use strict";

// Both notebook views export the v1 archive. Keep a single immutable Blob
// for the previewed version until the dialog is dismissed or the user logs out.
const notebookExport=(()=>{
  const el=id=>document.getElementById(id);
  const dialog=el("noteExport"),kind=el("exportKind"),field=el("exportText");
  const link=el("downloadNotes"),status=el("exportStatus");
  const native=navigator.userAgent.includes("FamilyNoteExport/1");
  let current=null,blob=null,url=null,port=null,transfer=null;

  function markdown(data){
    const plain=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
      .replace(/[\\\x60*_\[\]#!|]/g,c=>"\\"+c);
    const quote=s=>plain(s).split(/\r?\n/).map(line=>"> "+line).join("\n");
    const colors={amber:"琥珀黄",green:"草绿",blue:"浅蓝",pink:"粉红"};
    const books=new Map(data.books.map(b=>[b.id,{...b,entries:[],latest:b.review?.updatedAt||0}]));
    for(const entry of [...data.items,...data.bookmarks]){
      const book=books.get(entry.book);
      book.entries.push(entry);
      book.latest=Math.max(book.latest,entry.updatedAt||0);
    }
    const lines=["# 阅读笔记"];
    for(const book of [...books.values()].sort((a,b)=>b.latest-a.latest || a.title.localeCompare(b.title))){
      lines.push("## "+plain(book.title));
      if(book.author)lines.push(plain(book.author));
      if(book.review)lines.push("### 书评",plain(book.review.body));
      const chapters=new Map();
      for(const i of book.entries.sort((a,b)=>a.page-b.page || a.offset-b.offset)){
        const chapter=i.chapter||"";
        if(!chapters.has(chapter))chapters.set(chapter,[]);
        chapters.get(chapter).push(i);
      }
      for(const [chapter,entries] of chapters){
        if(chapter)lines.push("### "+plain(chapter));
        for(const i of entries){
          const date=i.createdAt?new Date(i.createdAt*1000).toLocaleDateString("sv-SE")+" · ":"";
          const position="第 "+((i.displayPage ?? i.page)+1)+" 页 · 第 "+(i.offset+1)+" 字";
          lines.push(date+position+" · "+(colors[i.color] || "书签"),quote(i.quote || "空白页"));
          if(i.note)lines.push(plain(i.note));
          if(i.tags?.length)lines.push(i.tags.map(t=>"#"+plain(t)).join("　"));
        }
      }
    }
    return lines.join("\n\n");
  }

  function finish(text=""){
    transfer=null;
    kind.disabled=false;
    link.removeAttribute("aria-disabled");
    status.textContent=text;
  }
  function cancel(){
    if(!transfer)return;
    try{port.postMessage("cancel:"+transfer.id);}catch{}
    finish();
  }
  function clear(){
    cancel();
    if(url)URL.revokeObjectURL(url);
    current=blob=url=null;
    link.removeAttribute("href");
    status.textContent=field.value="";
    if(el("exportHint"))el("exportHint").textContent="";
    if(dialog.open)dialog.close();
  }
  function valid(){
    if(current?.live())return true;
    clear();
    return false;
  }
  function render(){
    if(!valid() || transfer)return;
    const data=current.data,json=kind.value==="json";
    const text=json?JSON.stringify(data,null,2):markdown(data);
    if(url)URL.revokeObjectURL(url);
    blob=new Blob([text],{type:json?"application/json":"text/markdown;charset=utf-8"});
    field.value=text;
    link.href=url=URL.createObjectURL(blob);
    link.download="阅读笔记."+(json?"json":"md");
    link.textContent=native?"保存文件":"下载文件";
    status.textContent=data.items.length+" 条笔记 · "+data.bookmarks.length+" 条书签 · "+
      data.books.filter(b=>b.review).length+" 篇书评";
    if(json && blob.size>64*1024*1024)status.textContent+="。超过恢复上限，请按书籍分别导出。";
  }
  function open(data,live,hint=""){
    clear();
    if(!live())return;
    current={data,live};
    if(el("exportHint"))el("exportHint").textContent=hint;
    render();
    dialog.showModal();
  }

  // Android WebView does not handle a Blob download by itself. The picker
  // grants just one destination. Send another slice only after a native ack.
  if(native)window.addEventListener("message",e=>{
    if(e.source || e.data!=="family-notebook-save-v1" || !e.ports[0])return;
    cancel();port?.close();port=e.ports[0];
    port.onmessage=async event=>{
      const job=transfer;
      const [id,state]=String(event.data).split(":");
      if(!job || job.id!==id || !valid())return;
      if(state==="saved")return finish("文件已保存。");
      if(state==="cancel")return finish("已取消保存。");
      if(state!=="next")return finish("文件未完整保存，请重新选择位置。");
      try{
        const bytes=new Uint8Array(await blob.slice(job.at,job.at+49152).arrayBuffer());
        if(job!==transfer || !valid())return;
        let binary="";
        for(let i=0;i<bytes.length;i+=8192)
          binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
        job.at+=bytes.length;
        port.postMessage("chunk:"+id+":"+btoa(binary));
        status.textContent="正在保存 "+Math.floor(job.at*100/blob.size)+"%";
      }catch{
        if(job===transfer){cancel();status.textContent="文件未完整保存，请重试。";}
      }
    };
  });
  link.onclick=e=>{
    if(!valid()){e.preventDefault();return;}
    if(!native)return;
    e.preventDefault();
    if(transfer)return;
    if(!port){status.textContent="系统保存功能暂不可用，请重新打开或复制内容。";return;}
    if(blob.size>64*1024*1024){status.textContent="文件超过 64 MiB，请按书籍分别导出。";return;}
    const id=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,"0")).join("");
    transfer={id,at:0};
    kind.disabled=true;
    link.setAttribute("aria-disabled","true");
    status.textContent="请选择保存位置。";
    try{port.postMessage("begin:"+id+":"+kind.value+":"+blob.size);}
    catch{finish("无法打开系统文件选择器，请重试。");}
  };
  el("copyNotes").onclick=async()=>{
    if(!valid())return;
    const snapshot=current;
    field.focus();field.select();
    try{
      if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(field.value);
      else if(!document.execCommand("copy"))throw Error();
      if(current===snapshot)status.textContent="已复制导出内容。";
    }catch{
      if(current===snapshot)status.textContent="已选中内容，可使用系统复制。";
    }
  };
  kind.onchange=render;
  el("closeExport").onclick=clear;
  dialog.onclose=()=>{if(!dialog.open)clear();};
  window.addEventListener("pagehide",clear);
  return {open,clear};
})();
