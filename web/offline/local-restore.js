"use strict";

// The online v1 archive contains server IDs and revisions from the exporting
// account. Use only portable content, deriving all local identities afresh.
function createLocalRestore(visible,getScope,refresh){
  const maxBytes=64*1024*1024, batch=20;
  const dialog=$("localRestore"),file=$("restoreFile"),raw=$("restoreRaw");
  const status=$("restoreStatus"),rows=$("restoreRows"),apply=$("restoreApply");
  const invalid="记录格式有误",unavailable="未下载或不在当前范围",stale="本机记录或分组已变化，请重新预览。";
  let current=null;
  function live(job){
    return current===job && dialog.open && visible() && job.account===owner && getScope()===job.scope;
  }
  const validNumber=n=>Number.isSafeInteger(n) && n>=0 && n<=4294967295;
  const text=(s,n)=>typeof s==="string" && s.length<=n*2 && !/[\0\uD800-\uDFFF]/u.test(s) && Array.from(s).length<=n;
  function decode(section,entry){
    const review=section==="books",book=review?entry?.id:entry?.book;
    if(!text(book,256) || !book)return null;
    if(review){
      const body=entry.review?.body;
      return text(body,32000) && body.trim()?{book,kind:"书评",body:body.trim()}:null;
    }
    const {page,offset,quote}=entry;
    if(!validNumber(page) || !validNumber(offset))return null;
    if(section==="bookmarks"){
      if(!text(quote,40) || entry.bookmarkMatch!=null)return null;
      return {book,kind:"书签",page,offset,quote};
    }
    const {endOffset,color,note="",tags=[]}=entry;
    if(!validNumber(endOffset) || !text(quote,4096) || !quote || endOffset-offset!==Array.from(quote).length ||
        !["amber","green","blue","pink"].includes(color) || !text(note,4096) || !Array.isArray(tags) ||
        tags.length>12 || tags.some(t=>!text(t,32) || !t.trim()))return null;
    return {book,kind:note?"批注":"高亮",page,offset,quote,endOffset,color,note,
      tags:[...new Set(tags.map(t=>t.trim()))]};
  }
  function parse(value){
    let data;
    try{data=JSON.parse(value.replace(/^\uFEFF/,""));}catch{throw Error("无法读取 JSON，请选择完整的笔记文件。");}
    if(data?.format!=="reader-rs.annotations" || data.version!==1 || data.offsetUnit!=="unicode-scalar" ||
        data.endExclusive!==true || !Array.isArray(data.items) ||
        ["bookmarks","books"].some(k=>data[k]!==undefined && !Array.isArray(data[k])))
      throw Error("请选择书房导出的 v1 笔记 JSON。");
    const entries=[],seen=new Map();
    for(const section of ["items","bookmarks","books"]){
      for(const item of data[section] || []){
        if(section==="books" && item?.review==null)continue;
        const entry=decode(section,item);
        if(!entry){entries.push({error:invalid});continue;}
        const key=JSON.stringify([section,entry.book,entry.page,entry.offset,entry.endOffset]);
        const other=seen.get(key);
        if(other!==undefined){
          const first=entries[other];
          const same=!first.error && JSON.stringify(first)===JSON.stringify(entry);
          if(!same)entries[other]={error:"文件中同一位置有不同版本"};
          entries.push({error:same?"文件内重复":"文件中同一位置有不同版本"});
        }else{
          seen.set(key,entries.length);
          entries.push(entry);
        }
      }
    }
    if(!entries.length)throw Error("文件中没有可恢复的记录。");
    return entries;
  }

  // Rebuild multi-page fragments from the current download using the same
  // scalar offsets and 64-page bound as annotations::verified_parts.
  async function locate(pages,book,item){
    const parts=[],chars=Array.from(item.quote);
    let at=0,offset=item.offset;
    for(let page=item.page;page<item.page+64;page++){
      if(!includesPage(book.plan,page))return {error:"原文未下载完整"};
      const row=await read(pages.get([book.owner,book.id,book.gen,page]));
      if(typeof row?.text!=="string")return {error:"缺少本机原文"};
      if(sha256(row.text)!==row.sha256)return {error:"本机原文校验失败，请重新下载"};
      const source=Array.from(row.text);
      if(item.kind==="书签"){
        if(offset<Math.max(1,source.length) && source.slice(offset,offset+40).join("")===item.quote)return {};
        break;
      }
      const count=Math.min(chars.length-at,source.length-offset);
      if(count<=0)break;
      const endOffset=offset+count,quote=source.slice(offset,endOffset).join("");
      if(quote!==chars.slice(at,at+count).join(""))break;
      parts.push({page,offset,endOffset,quote});
      at+=count;
      if(at===chars.length)return parts.length===1?{}:{parts};
      offset=0;
    }
    return {error:"原文或位置不符"};
  }
  function compare(book,notes,item){
    if(item.kind==="书评"){
      const old=book.reviewState;
      if(old?.conflict)return {error:"请先解决书评同步冲突"};
      const mode=old?.body===item.body?"same":old?.body || old?.dirty?"replace":"add";
      return {old,mode};
    }
    if(item.kind==="书签"){
      const old=localBookmarks.rows(book).find(m=>m.page===item.page && m.offset===item.offset);
      if(old?.change==="remove")return {error:"本机已标记移除，请先同步"};
      if(old && old.quote!==item.quote)return {error:"已有书签的原文不同"};
      return {old,mode:old?"same":"add"};
    }
    const existing=notes.filter(n=>sameRange(n,item));
    const old=existing[0];
    if(existing.length>1 || old?.conflict || old?.localOnly)return {error:"请先核对本机草稿或同步冲突"};
    if(old?.dirty==="delete")return {error:"本机已标记删除，请先同步"};
    return {old,mode:!old?"add":sameStyle(old,item)?"same":"replace"};
  }
  function stage(book,result){
    const {entry,old,parts}=result;
    if(entry.kind==="书评"){
      book.reviewState={body:entry.body,dirty:true,stamp:uid(),revision:old?.revision ?? null};
    }else if(entry.kind==="书签"){
      const {page,offset,quote}=entry;
      const mark={page,offset,quote,change:"add",token:uid()};
      book.bookmarkState={stamp:uid(),rows:[mark,...localBookmarks.rows(book)]};
    }else{
      const {page,offset,endOffset,quote,note,color,tags}=entry;
      book.notesEpoch=uid();
      return {owner:book.owner,id:book.id,key:old?.key ?? "n-"+uid(),serverId:old?.serverId ?? null,
        revision:old?.revision ?? 0,page,offset,endOffset,quote,parts,note,color,tags,
        anchor:"matched",dirty:"save",stamp:uid()};
    }
  }
  async function inspect(job,requested,commit=false){
    const groups=copyGroups.view(await copyGroups.read(job.account),job.scope.space);
    if(!live(job))throw Error(stale);
    return transaction(["books","notes","pages"],commit?"readwrite":"readonly",async s=>{
      const byId=new Map(),results=[];
      for(const selected of requested){
        const item=selected.entry;
        if(item.error){results.push(item);continue;}
        const id=item.book;
        if(!byId.has(id)){
          const book=await read(s.books.get([job.account,id]));
          if(!book || !groups.visible(book) || (job.scope.book && job.scope.book!==id)){
            byId.set(id,null);
          }else byId.set(id,{book});
        }
        const state=byId.get(id);
        if(!state){results.push({error:unavailable});continue;}
        const {book}=state;
        const row={entry:item,title:book.title,gen:book.gen};
        results.push(row);
        if(item.kind!=="书评"){
          Object.assign(row,await locate(s.pages,book,item));
          if(row.error)continue;
        }
        if(item.endOffset!==undefined)state.notes??=await read(s.notes.getAll(prefix(job.account,id)));
        Object.assign(row,compare(book,state.notes,item));
        if(row.mode)row.signature=JSON.stringify([book.gen,book.title,row.mode,row.old]);
      }
      if(!live(job))throw Error(stale);
      if(commit){
        // All selected rows must still describe the versions the user saw.
        // Reject the entire selection before the first write if any changed.
        if(results.some((row,i)=>!["add","replace"].includes(row.mode) ||
            row.signature!==requested[i].signature))throw Error(stale);
        const dirtyBooks=new Set();
        for(const result of results){
          const {book}=byId.get(result.entry.book);
          const note=stage(book,result);
          dirtyBooks.add(book);
          if(note)await read(s.notes.put(note));
        }
        for(const book of dirtyBooks)await read(s.books.put(book));
        if(!live(job))throw Error(stale);
      }
      return results;
    });
  }

  function clearPreview(){
    $("restoreSource").hidden=false;
    $("restoreResults").hidden=true;
    rows.replaceChildren();
    $("restoreResults").inert=$("restoreSource").inert=false;
    raw.value=file.value=status.textContent="";
    $("restorePage").textContent=$("restoreSummary").textContent="";
    $("restorePaste").open=false;
    dialog.scrollTop=0;
  }
  function reset(){
    current=null;
    clearPreview();
    $("restoreScope").textContent="";
    if(dialog.open)dialog.close();
    dialog.removeAttribute("aria-busy");
  }
  function open(){
    if(!visible())return;
    reset();
    const scope=getScope();
    current={account:owner,scope,entries:[],page:0};
    const group=$("noteSpace").selectedOptions[0]?.textContent || "全部可见书籍";
    const book=scope.book?" · "+$("noteBook").selectedOptions[0].textContent:"";
    $("restoreScope").textContent=$("noteAccount").textContent+" · "+group+book+
      "。只核对已下载的书，不限关键词、笔记类型或批注标签。";
    dialog.showModal();
  }
  function selected(){
    return current.preview.filter(r=>r.input?.checked);
  }
  function counter(){
    const count=selected().length;
    apply.disabled=!count;
    apply.textContent=count?"恢复所选（"+count+"）":"恢复所选";
    const fresh=current.preview.filter(r=>r.mode==="add");
    $("restoreNew").disabled=!fresh.length;
    $("restoreNew").textContent=fresh.length && fresh.every(r=>r.input.checked)?"取消选中新增":"选中本组新增";
  }
  function style(item){
    const colors={amber:"琥珀黄",green:"草绿",pink:"粉红",blue:"浅蓝"};
    return [colors[item.color],item.note,...item.tags.map(t=>"#"+t)].filter(Boolean).join(" · ");
  }
  function present(result,index){
    const card=node("div",null,"restoreRow");
    const {entry:item,mode,old,error}=result;
    const heading=node("label");
    card.dataset.mode=mode || "skip";
    if(mode==="add" || mode==="replace"){
      const box=node("input");
      box.type="checkbox";
      box.onchange=counter;
      result.input=box;
      heading.append(box);
    }
    const title=item?item.kind+" · "+result.title:"记录 "+(index+1);
    const action=error || (mode==="add"?"新增":mode==="replace"?"替换本机版本":"已有相同记录");
    heading.append(node("strong",title),node("span",action));
    card.append(heading);
    if(!item || error)return card;
    if(item.page!==undefined){
      card.append(node("small","第 "+(item.page+1)+" 页 · 第 "+(item.offset+1)+" 字"),
        node("blockquote",item.quote || "（空白页）"));
    }
    if(item.kind!=="书签"){
      const content=item.kind==="书评"?item.body:style(item);
      if(mode==="replace"){
        const local=item.kind==="书评"?old.body || "（本机已清空）":style(old);
        card.append(node("small","本机"),node("p",local),node("small","文件"));
      }
      card.append(node("p",content));
    }
    return card;
  }
  async function preview(job,page,notice=""){
    const start=page*batch,source=job.entries.slice(start,start+batch).map(entry=>({entry}));
    const results=await inspect(job,source);
    if(!live(job))return;
    job.page=page;
    job.preview=results;
    $("restoreSource").hidden=true;
    $("restoreResults").hidden=false;
    $("restorePrev").disabled=page===0;
    $("restoreNext").disabled=start+batch>=job.entries.length;
    $("restorePage").textContent=(page+1)+" / "+Math.ceil(job.entries.length/batch);
    const count=mode=>results.filter(r=>r.mode===mode).length;
    $("restoreSummary").textContent="共 "+job.entries.length+" 条，本组可新增 "+count("add")+" 条、替换 "+
      count("replace")+" 条。"+(count("replace")?"请逐项核对替换内容。":"");
    rows.replaceChildren(...results.map((r,i)=>present(r,start+i)));
    status.textContent=notice;
    counter();
    dialog.scrollTop=0;
  }
  async function load(job){
    const input=file.files[0];
    const tooBig="超过 64 MiB，请按书籍分别导出后恢复。";
    if(input && raw.value.trim())throw Error("请选择文件或粘贴文字其中一种。");
    if(!input && !raw.value.trim())throw Error("请先选择文件或粘贴 JSON。");
    if(input?input.size>maxBytes:new Blob([raw.value]).size>maxBytes)throw Error(tooBig);
    let value=raw.value;
    if(input){
      try{value=new TextDecoder("utf-8",{fatal:true}).decode(await input.arrayBuffer());}
      catch{throw Error("文件读取失败，请选择 UTF-8 格式的 JSON。");}
    }
    if(!live(job))return;
    job.entries=parse(value);
    await preview(job,0);
    if(live(job))file.value=raw.value="";
  }
  async function save(job){
    const chosen=selected();
    if(!chosen.length)return;
    const conflicts=chosen.filter(r=>r.mode==="replace").length;
    if(conflicts && !confirm("将用文件内容替换 "+conflicts+" 条本机记录，联网后会同步到当前账号。确定继续？"))return;
    try{
      await inspect(job,chosen,true);
    }catch(e){
      if(live(job) && e.message===stale){
        await preview(job,job.page,"本组未写入。记录或分组已变化，请核对更新后的列表。");
        return;
      }
      throw e;
    }
    if(!live(job))return;
    reconnect.request();
    const message="已恢复 "+chosen.length+" 条到本机，等待同步。";
    tell(message);
    try{
      await refresh();
      if(live(job))await preview(job,job.page,message);
    }catch{
      if(live(job)){reset();tell(message+"请重新打开笔记查看。");}
    }
  }
  function action(fn){
    return async()=>{
      const job=current;
      if(!job || !live(job) || job.busy)return;
      job.busy=true;
      dialog.setAttribute("aria-busy","true");
      $("restoreResults").inert=$("restoreSource").inert=true;
      status.textContent="正在核对本机记录…";
      try{
        await fn(job);
        if(live(job) && status.textContent==="正在核对本机记录…")status.textContent="";
      }catch(e){
        if(live(job)){
          status.textContent=e.name==="QuotaExceededError"?"本机空间不足，本组未写入。":e.message;
          dialog.scrollTop=0;
        }
      }finally{
        job.busy=false;
        if(current===job){
          dialog.removeAttribute("aria-busy");
          $("restoreResults").inert=$("restoreSource").inert=false;
        }
      }
    };
  }
  $("restoreLocalNotes").onclick=()=>run(open);
  $("restoreClose").onclick=()=>{if(!current?.busy)reset();};
  dialog.oncancel=e=>{if(current?.busy)e.preventDefault();};
  dialog.onclose=()=>{if(!dialog.open)reset();};
  $("restoreChoose").onclick=()=>{
    current.entries=[];current.preview=[];
    clearPreview();
    file.focus();
  };
  file.onchange=()=>{if(file.files.length)raw.value="";};
  raw.oninput=()=>{if(raw.value)file.value="";};
  $("restorePreview").onclick=action(load);
  $("restorePrev").onclick=action(job=>preview(job,job.page-1));
  $("restoreNext").onclick=action(job=>preview(job,job.page+1));
  $("restoreNew").onclick=()=>{
    const fresh=current.preview.filter(r=>r.mode==="add");
    const on=fresh.some(r=>!r.input.checked);
    for(const row of fresh)row.input.checked=on;
    counter();
  };
  apply.onclick=action(save);
  return {reset};
}
