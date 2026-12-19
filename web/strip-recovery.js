"use strict";

// The online reader may have rendered pages left when its server goes away.
// Each open reader owns its writes. Two tabs can leave different positions.
// The downloaded reader already has an IndexedDB journal and sync decisions.
const stripRecovery = (() => {
  let owner, identifying;
  const same = (a,b)=>a.page===b.page && a.imageY===b.imageY;
  const valid = n=>Number.isSafeInteger(n) && n>=0;
  const panel = ()=>$("stripReview");
  const prefix = ()=>owner && owner.key===token ? owner.prefix : null;

  async function identify(key,request) {
    const identity=await request;
    if (key===token && identity.instance && identity.account===user?.id) {
      owner={key,prefix:"reader.strip.pending.v1."+sha256(identity.instance+"/"+identity.account)+"."};
      show();
    }
    return identity;
  }
  function disconnect(){
    owner=identifying=null;
    panel().close();
    panel().replaceChildren();
    $("stripPending").hidden=true;
    $("stripPending").replaceChildren();
    $("stripPending").onclick=null;
  }

  // Keep only anonymous book identifiers, locators and versions. A late ACK
  // must never erase a newer local position queued for the same chapter.
  function remove(row){
    try{
      if (!prefix() || !row.key.startsWith(prefix()) || localStorage.getItem(row.key)!==row.raw) return false;
      localStorage.removeItem(row.key);
      return true;
    }catch{return false;}
  }
  function journal(resume){
    const keys=new Map();
    const session=Array.from(crypto.getRandomValues(new Uint32Array(3)),n=>n.toString(16).padStart(8,"0")).join("");
    function stage(at,revision){
      const {book,page,imageY}=at;
      if(!prefix())return false;
      const key=prefix()+book.id+"."+session;
      const raw=JSON.stringify({page,imageY,revision,time:Date.now()});
      try{
        localStorage.setItem(key,raw);
        keys.set(book.id,{key,raw,page,imageY});
        if(resume && resume.book.id===book.id){
          remove(resume);
          resume=null;
        }
        return true;
      }catch{return false;}
    }
    function ack(at){
      const row=keys.get(at.book.id);
      if(row && same(row,at)){
        remove(row);
        keys.delete(at.book.id);
      }
      if(resume && resume.book.id===at.book.id && same(resume,at))remove(resume);
    }
    return {stage,ack};
  }
  function entries(){
    const base=prefix();
    if(!base || !library.length)return [];
    let keys;
    try{keys=Object.keys(localStorage).filter(k=>k.startsWith(base));}catch{return [];}
    if(!keys.length)return [];
    const books=new Map(library.map(b=>[b.id,b]));
    const rows=[];
    for(const key of keys){
      try{
        const [id,nonce,extra]=key.slice(base.length).split(".");
        const book=books.get(id);
        if(!book || !comicStrip.supports(book) || extra!==undefined || !/^[0-9a-f]{24}$/.test(nonce))continue;
        const raw=localStorage.getItem(key);
        const {page,imageY,revision,time}=JSON.parse(raw);
        if(![page,imageY,revision,time].every(valid) || page>=book.pages || imageY>=10000 || time>8640000000000000)continue;
        const row={key,raw,book,page,imageY,revision,time};
        // A lost response can leave a successfully synchronized point here.
        if(same(row,book) && book.progressRevision>revision){remove(row);continue;}
        const issue=comicSeries.context(book);
        row.title=issue ? issue.group.folder.split("/").at(-1)+" · "+issue.group.chapters[issue.index].label : book.title;
        rows.push(row);
      }catch{/* Ignore invalid local data without hiding other books. */}
    }
    return rows.sort((a,b)=>b.time-a.time);
  }
  function show(){
    const box=$("stripPending"),rows=entries();
    box.replaceChildren();
    box.hidden=!rows.length;
    if(!rows.length){box.onclick=null;return;}
    const label=element("span","");
    label.append(element("strong",rows.length===1?"有一处连读进度未同步":rows.length+" 处连读进度未同步"),
      element("small",rows[0].title+" · 第 "+(rows[0].page+1)+" 页"));
    box.append(room.icon("bookmark"),label,element("b","核对进度"),room.icon("right"));
    box.onclick=()=>review();
  }
  function position(label,at){
    const line=element("div","");
    line.append(element("span",label),element("strong",at.page==null?"暂无进度":"第 "+(at.page+1)+" 页 · "+
      (at.imageY==null?"单页":(at.imageY/100).toFixed(2)+"% 处")));
    return line;
  }
  function review(message=""){
    const dialog=panel(),rows=entries();
    if(!rows.length){dialog.close();show();return;}
    const head=element("header","");
    const title=element("h2","选择连读位置");
    title.id="stripReviewTitle";
    const close=element("button","","quiet");
    close.setAttribute("aria-label","稍后处理");
    close.append(room.icon("close"));
    close.onclick=()=>dialog.close();
    head.append(title,close);
    const status=element("p",message);
    status.setAttribute("role","status");
    dialog.replaceChildren(head,status);
    for(const row of rows){
      const card=element("section","");
      const stamp=new Date(row.time).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
      const changed=row.revision!==row.book.progressRevision;
      card.append(element("h3",row.title),element("small",stamp+" 本机暂存"+(changed?" · 家庭库已有更新":"")),
        position("本机",row),position("家庭库",row.book));
      const controls=element("footer","");
      controls.append(button("用本机位置续读",()=>decide(row,true),"primary"),
        button("保留家庭库",()=>decide(row,false)));
      card.append(controls);
      dialog.append(card);
    }
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    close.focus({preventScroll:true});
  }
  async function decide(row,local){
    const {book,key,raw}=row,account=owner;
    const dialog=panel();
    try{
      const fresh=await stripSource.position(book,AbortSignal.timeout(10000));
      if(!dialog.open || owner!==account || !prefix() || !library.includes(book))return;
      if(localStorage.getItem(key)!==raw)return review("本机位置已变化，请重新选择。");
      if(fresh.revision!==book.progressRevision){
        await loadCollection();
        if(dialog.open && owner===account)review("家庭库的位置刚刚更新，请核对后再选。");
        return;
      }
      if(!local){
        if(!remove(row))return review("无法移除本机记录，请稍后重试。");
        show();
        return review();
      }
      dialog.close();
      // The strip saves against fresh.revision only after rendering succeeds.
      await comicStrip.open(book,comicSeries.context(book),fresh,{
        page:row.page,imageY:row.imageY,resumeFrame:true,pending:row
      });
    }catch(e){
      if(!dialog.open)throw e;
      dialog.querySelector("p").textContent="未能核对位置，请检查连接后重试。";
      dialog.scrollTop=0;
    }
  }
  return {
    connect:(key,request)=>identifying=identify(key,request),
    ready:()=>identifying?.catch(()=>{}),
    hasPending(){
      try{
        // Identity discovery runs concurrently with the home request. If it
        // hasn't finished yet, err on the side of loading recovery candidates.
        const start=prefix() || "reader.strip.pending.v1.";
        return Object.keys(localStorage).some(key=>key.startsWith(start));
      }catch{return true;}
    },
    visible:()=>!$("collection").hidden && !$("stripPending").hidden,
    journal,show,disconnect
  };
})();
