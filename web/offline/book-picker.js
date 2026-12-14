"use strict";

// The download store owns contiguous, complete pages. Preserve the first
// chapter's text offset even when several headings share a physical page.
function chapterPages(toc, from, to, count) {
  const start=toc[from], next=toc[to+1];
  return {
    first:start.page+1,
    last:next ? Math.max(start.page+1,next.page+(next.offset>0 ? 1 : 0)) : count,
    anchor:{page:start.page,offset:start.offset||0}
  };
}

function createBookPicker() {
  const dialog=$("pickDialog"), query=$("pickQuery"), results=$("pickResults");
  const select=$("catalogBook"), first=$("first"), last=$("last");
  const fold=value=>String(value).normalize("NFKC").toLowerCase().trim();
  let books=[], entries=[], chosen, chapters=[], at=-1, from=0, to=0;
  let artUrl;
  function releaseArt(){
    if(artUrl)URL.revokeObjectURL(artUrl);
    artUrl=null;
  }
  function cover(record){
    const show=blob=>{
      if(!blob || chosen!==record || !sameLogin() || record.account!==owner)return;
      const image=node("img");image.alt="";
      image.onerror=()=>image.remove();
      image.src=artUrl=URL.createObjectURL(blob);
      $("pickCover").append(image);
    };
    if(record.stored?.cover?.blob)show(record.stored.cover.blob);
    else if(record.book.cover?.image)downloadCover(record.book.id,record.book.cover).then(c=>show(c?.blob)).catch(()=>{});
  }
  let mode="whole", target, matches=[], shown=0;
  const pages=(a,b)=>a===b ? "第 "+a+" 页" : "第 "+a+"–"+b+" 页";
  const meta=b=>[b.metadata?.author,b.format.toUpperCase(),b.pages+" 页"].filter(Boolean).join(" · ");
  const fixed=()=>$("withPdf").checked || $("withLayout").checked;
  const slice=(i,n)=>Math.min(i+n-1,chapters.length-1);
  function reset(){
    releaseArt();
    if(dialog.open)dialog.close();
    books=[];entries=[];matches=[];chapters=[];chosen=null;target=null;
    select.replaceChildren();results.replaceChildren();query.value="";
    for(const id of ["pickMeta","pickCover","pickPoint","pickSummary","pickHint","pickOld",
        "pickWarning","pickMatches","pickCount","pickContinue","pickNext","extent"])$(id).replaceChildren();
    for(const id of ["pickFrom","pickTo"])$(id).querySelector("strong").textContent="";
    $("pickRetry").querySelector("span").textContent="";
    first.value=last.value="";first.removeAttribute("max");last.removeAttribute("max");
    $("pickSettings").hidden=true;
    $("download").disabled=true;
  }
  function catalog(rows,id){
    reset();
    books=rows;
    const titles=new Set(), duplicates=new Set();
    entries=books.map((b,i)=>{
      if(titles.has(b.title))duplicates.add(b.title);
      titles.add(b.title);
      const m=b.metadata;
      return {i,text:fold([b.title,m?.author,m?.series,...(m?.tags || []),b.format].join(" "))};
    });
    const fragment=document.createDocumentFragment();
    for(const b of books)fragment.append(new Option(duplicates.has(b.title)?b.title+" · "+meta(b):b.title,b.id));
    select.append(fragment);
    if(id)select.value=id;
    $("pickCount").textContent=books.length+" 本";
  }
  function search(){
    const terms=fold(query.value).split(/\s+/);
    const list=target==="book"?entries:chapters;
    const ordinal=target!=="book" && /^\d+$/.test(terms[0]) && terms.length===1 ? Number(terms[0]) : 0;
    matches=terms[0] ? list.filter(item=>terms.every(t=>item.text.includes(t)) || item.i===ordinal-1) : list;
    if(ordinal>0 && ordinal<=list.length)matches=[list[ordinal-1],...matches.filter(item=>item.i!==ordinal-1)];
    const unit=target==="book"?" 本书":" 个章节";
    $("pickMatches").textContent=matches.length ? matches.length+unit : "没有找到，换个关键词试试";
    shown=0;results.replaceChildren();more();results.scrollTop=0;
  }
  function more(){
    const fragment=document.createDocumentFragment();
    const end=Math.min(matches.length,shown+40);
    for(;shown<end;shown++){
      const {i}=matches[shown],row=node("button");
      row.dataset.index=i;
      const catalog=target==="book",b=books[i],ch=chapters[i];
      const title=catalog?b.title:ch.title;
      const current=catalog?select.value===b.id:i===(target==="from"?from:to);
      row.setAttribute("aria-pressed",String(current));
      row.append(node("strong",title),node("span",catalog?meta(b)+(b.onShelf?" · 在书架":""):
        "目录 "+(i+1)+" · 第 "+(ch.page+1)+" 页"+(i===at?" · 上次读到":"")));
      row.onclick=()=>{
        dialog.close();
        if(catalog){
          if(select.value===b.id && chosen)return;
          select.value=b.id;
          run(loadBook);
        }else{
          if(target==="from"){from=i;if(i>to)to=i;}
          else {to=i;from=Math.min(i,from);}
          update();
        }
      };
      fragment.append(row);
    }
    if(shown<matches.length){
      const next=node("button","显示更多","pickMore");
      next.onclick=()=>{next.remove();more();};
      fragment.append(next);
    }
    results.append(fragment);
  }
  function open(which){
    target=which;query.value="";
    $("pickTitle").textContent=which==="book"?"选择书籍":which==="from"?"选择起始章":"选择结束章";
    query.placeholder=which==="book"?"书名、作者、系列或标签":"章名或目录序号";
    search();dialog.showModal();query.focus();
  }
  async function loadBook(){
    const account=owner,book=books[select.selectedIndex];
    releaseArt();
    chosen=null;chapters=[];
    $("pickFields").disabled=$("pickBook").disabled=true;
    $("pickSettings").hidden=$("pickRetry").hidden=true;
    $("pickCover").textContent=Array.from(book.title).slice(0,6).join("");
    $("pickPoint").textContent="正在读取目录…";
    $("pickMeta").textContent=meta(book);
    try{
      const [detail,stored,position]=await Promise.all([call(route(book.id)),one("books",account,book.id),
        one("positions",account,book.id)]);
      if(!sameLogin() || owner!==account || book.id!==select.value)return;
      const count=detail.pages??book.pages;
      if(!Number.isInteger(count) || count<1)throw Error("这本书还没有可下载的页面。");
      const point=position?.dirty || position?.revision>detail.revision ? position : detail;
      const seen=Boolean(point.dirty || point.revision);
      const toc=readingToc(detail);
      if(["txt","epub","kindle"].includes(book.format) && !detail.imagePublication &&
          toc.every((c,i)=>Number.isInteger(c.page) && c.page>=0 && c.page<count &&
            (!i || c.page>toc[i-1].page || (c.page===toc[i-1].page && (c.offset||0)>=(toc[i-1].offset||0))))){
        chapters=toc.map((c,i)=>({...c,i,text:fold(c.title)}));
      }
      chosen={account,book:{...book,pages:count},detail,count,point,seen,stored};
      cover(chosen);
      const old=stored?.plan;
      const end=old ? old.first+old.count : 0;
      chosen.next=chapters.length && old ? chapters.findIndex((_,i)=>chapterPages(chapters,i,i,count).last>end) : end;
      const units=detail.pageUnits;
      if(units?.length===count){
        chosen.prefix=[0];
        for(const n of units)chosen.prefix.push(chosen.prefix.at(-1)+n);
      }
      at=seen ? (chapterAt(chapters,point.page,point.offset)?.i ?? -1) : -1;
      from=Math.max(at,0);to=slice(from,10);
      const num=displayPageIndex(point.page,detail.pageOrder)+1;
      $("pickPoint").textContent=seen ? "上次读到 · "+(chapters[at]?.title || "第 "+num+" 页") :
        book.onShelf?"已加入书架":"尚未阅读";
      $("pickMeta").textContent=meta(chosen.book)+(chapters.length?" · "+chapters.length+" 章":"");
      const pdf=book.format==="pdf",imagePdf=pdf && !detail.pdf?.reflow;
      $("pdfOption").hidden=!pdf;
      $("withPdf").checked=pdf;
      $("withPdf").disabled=imagePdf;
      $("layoutOption").hidden=!publicationFormat(book.format);
      $("withLayout").disabled=$("withLayout").checked=Boolean(detail.imagePublication);
      $("extent").textContent=pdf ?
        (imagePdf?"扫描版需下载整本原件。":"取消勾选可按页下载文字。")+
        (tabOnlyPdf()?"当前地址断网后请保留本页。":"") :
        detail.imagePublication?"图册需下载整本出版排版。":"";
      $("pickKeep").checked=true;
      $("pickByChapter").hidden=!chapters.length;
      $("pickSettings").hidden=false;
      first.max=last.max=count;
      chooseMode("whole");
      tell();
    }catch(e){
      if(owner!==account || !sameLogin())return;
      $("pickPoint").textContent="目录读取失败";
      $("pickRetry").hidden=false;
      $("pickRetry").querySelector("span").textContent=e.message || "请检查连接后重试。";
    }finally{
      $("pickFields").disabled=$("pickBook").disabled=false;
    }
  }
  function chooseMode(next){
    mode=next;
    if(mode==="whole"){first.value=1;last.value=chosen.count;}
    update();
  }
  function quick(start){
    if(chapters.length){
      from=start;to=slice(start,10);
      chooseMode("chapter");
    }else{
      first.value=start+1;last.value=Math.min(chosen.count,start+20);
      chooseMode("page");
    }
  }
  function losesLayout(stored){
    return stored && (stored.pdfSource && !$("withPdf").checked ||
      publicationFormat(stored.format) && stored.assetCount && !$("withLayout").checked);
  }
  function selection(){
    if(!chosen || chosen.book.id!==select.value || !sameLogin() || chosen.account!==owner)return null;
    const {count,stored}=chosen;
    let range=mode==="chapter" ? chapterPages(chapters,from,to,count) :
      {first:Number(first.value),last:Number(last.value)};
    if(fixed())range={first:1,last:count};
    const a=range.first,b=range.last;
    if(!Number.isInteger(a) || !Number.isInteger(b) || a<1 || b<a || b>count)return null;
    const old=stored?.plan;
    if(old && !old.numbers && (a>old.first+1 || b<old.first+old.count)){
      range.canMerge=true;
      if($("pickKeep").checked){
        range.first=Math.min(a,old.first+1);
        range.last=Math.min(count,Math.max(b,old.first+old.count));
      }else range.removes=true;
    }
    return range;
  }
  function update(){
    if(!chosen)return;
    const {point,seen,stored,count}=chosen;
    const byChapter=mode==="chapter",full=fixed();
    $("pickRange").hidden=full;
    first.disabled=last.disabled=full || byChapter;
    $("pickPages").hidden=byChapter;
    $("pickChapters").hidden=!byChapter;
    for(const [key,id] of [["whole","pickWhole"],["page","pickByPage"],["chapter","pickByChapter"]])
      $(id).setAttribute("aria-pressed",String(mode===key));
    if(byChapter){
      $("pickFrom").querySelector("strong").textContent=chapters[from].title;
      $("pickTo").querySelector("strong").textContent=chapters[to].title;
    }
    const start=chapters.length?Math.max(at,0):(seen?point.page:0);
    const n=chapters.length?Math.min(10,chapters.length-start):Math.min(20,count-start);
    $("pickContinue").textContent=(seen && (!chapters.length || at>=0)?"从上次位置选 ":"选前 ")+n+(chapters.length?" 章":" 页");
    $("pickContinue").hidden=n<=0 || (start===0 && n===(chapters.length||count));
    $("pickContinue").onclick=()=>quick(start);
    const old=stored?.plan;
    const end=old?old.first+old.count:0;
    const next=chosen.next;
    $("pickNext").hidden=!old || next<0 || end>=count;
    $("pickNext").textContent=chapters.length?"接着补 "+Math.min(10,chapters.length-next)+" 章":"接着补 "+Math.min(20,count-end)+" 页";
    $("pickNext").onclick=()=>{$("pickKeep").checked=true;quick(next);};
    const range=selection();
    $("pickExisting").hidden=!old;
    $("pickOld").textContent=old?"本机已有"+pages(old.first+1,end):"";
    $("pickKeepRow").hidden=!range?.canMerge;
    const losesFiles=losesLayout(stored);
    $("pickWarning").textContent=range?.removes?"完成后将替换本机旧范围。":
      losesFiles?"下载完成后，本机仅保留文字。":"";
    $("download").disabled=!range;
    if(!range){
      $("pickSummary").textContent="请检查页码";
      $("pickHint").textContent="填写 1 至 "+count+"，结束页不能早于起始页。";
      return;
    }
    const a=range.first,b=range.last;
    const span=b-a+1;
    const words=chosen.prefix ? chosen.prefix[b]-chosen.prefix[a-1] : 0;
    $("pickSummary").textContent=span===count?"整本 · "+count+" 页":pages(a,b)+" · 共 "+span+" 页";
    const hints=[];
    if(byChapter)hints.push((to-from+1)+" 章，按整页保存");
    if(words && !full)hints.push("约 "+words.toLocaleString("zh-CN")+" 字");
    if(full)hints.push($("withPdf").checked?"含 PDF 原件":"含出版排版");
    $("pickHint").textContent=hints.join(" · ");
  }
  async function start(){
    const range=selection();
    if(!range)throw Error("请重新选择书籍与下载范围。");
    const {account,book,detail,stored}=chosen;
    const losesFiles=losesLayout(stored);
    if((range.removes || losesFiles) && !confirm("下载完成后将替换《"+book.title+"》在本机的旧副本，仅保留本次选择的内容。继续吗？"))return;
    const layout=$("withLayout").checked,pdf=$("withPdf").checked;
    $("pickFields").disabled=$("pickBook").disabled=true;
    try{
      const publication=layout ? (await editionManifest(book.id)).manifest : null;
      const pdfSource=pdf ? await pdfDownloadInfo(book.id) : null;
      if(account!==owner || !sameLogin())throw Error("登录状态已变化，请重新选择书籍。");
      const job=await beginJob(account,book.id,book,detail,range.first,range.last,publication,pdfSource,
        undefined,{previous:stored?.gen,anchor:range.anchor});
      await shelf();
      launchDownload(job);
    }finally{
      $("pickFields").disabled=$("pickBook").disabled=false;
    }
  }
  $("pickBook").onclick=()=>open("book");
  $("pickFrom").onclick=()=>open("from");
  $("pickTo").onclick=()=>open("to");
  $("pickClose").onclick=()=>dialog.close();
  query.oninput=search;
  $("pickRetry").querySelector("button").onclick=()=>run(loadBook);
  $("pickWhole").onclick=()=>chooseMode("whole");
  $("pickByChapter").onclick=()=>chooseMode("chapter");
  $("pickByPage").onclick=()=>{chooseMode("page");first.focus();first.select();};
  first.oninput=last.oninput=()=>chooseMode("page");
  $("pickKeep").onchange=update;
  $("withPdf").onchange=$("withLayout").onchange=()=>chooseMode("whole");
  select.onchange=()=>run(loadBook);
  $("download").onclick=()=>run(start);
  return {
    reset,
    async choose(id){
      const account=(await identify()).owner;
      const rows=await call("/books");
      if(!sameLogin() || owner!==account)return;
      if(!rows.length)throw Error("书库还没有书籍。");
      if(id && !rows.some(b=>b.id===id))throw Error("这本书已移走或无权访问，请重新选书。");
      catalog(rows,id);
      panel("choose");
      tell();
      await loadBook();
    }
  };
}
