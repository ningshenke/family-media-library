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

// Chapter ordinals refer to the full personal directory. The local copy
// has titles only for chapters touching the saved pages. Use the next start
// in the full directory to distinguish a complete last chapter from a prefix.
function chapterCoverage(chapters,count,first,last) {
  let start=-1,end=-1;
  for(let i=0;i<chapters.length;i++){
    const chapter=chapters[i],next=chapters[i+1];
    if(chapter.page>=last)break;
    if(next && (next.page<first-1 || next.page===first-1 && !next.offset))continue;
    if(start<0)start=i;
    end=i;
  }
  if(start<0)return null;
  const head=chapters[start].page<first-1;
  const tail=chapterPages(chapters,end,end,count).last>last;
  const length=end-start+1;
  const parts=Math.min(length,Number(head)+Number(tail));
  const label=[length>parts && "完整 "+(length-parts)+" 章",parts && "不完整 "+parts+" 章"].filter(Boolean).join(" · ");
  return {start,end,head,tail,label};
}

function textDirectory(book,toc,count){
  return ["txt","epub","kindle"].includes(book.format) && !book.imagePublication &&
    toc.length>0 && toc.every((c,i)=>Number.isInteger(c.page) && c.page>=0 && c.page<count &&
      Number.isInteger(c.offset??0) && (c.offset??0)>=0 &&
      (!i || c.page>toc[i-1].page || (c.page===toc[i-1].page && (c.offset||0)>=(toc[i-1].offset||0))));
}

function savedChapters(book){
  const {navigation:map,plan,toc}=book;
  if(!map?.chapters?.length || !toc?.length || plan.numbers || book.imagePublication ||
    !["txt","epub","kindle"].includes(book.format))return null;
  const all=map.chapters.map(([page,offset])=>({page,offset}));
  if(!textDirectory(book,all,map.count))return null;
  const span=chapterCoverage(all,map.count,plan.first+1,plan.first+plan.count);
  // A legacy download or an interrupted TOC refresh can have unmatched
  // title and location tables. Keep page-based reading available then.
  if(!span || span.end-span.start+1!==toc.length || toc.some((c,i)=>{
    const entry=all[span.start+i];
    return c.page!==entry.page || (c.offset||0)!==(entry.offset||0);
  }))return null;
  return span;
}

function createBookPicker() {
  const dialog=$("pickDialog"), query=$("pickQuery"), results=$("pickResults");
  const select=$("catalogBook"), first=$("first"), last=$("last");
  const fold=value=>String(value).normalize("NFKC").toLowerCase().trim();
  let books=[], entries=[], chosen, chapters=[], at=-1, from=0, to=0;
  let artUrl,local,catalogPage;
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
  const batchSize=40;
  function reset(){
    titlePicker.reset();
    catalogPage=null;
    $("chosenDownload").hidden=true;
    $("chosenDownload").textContent="";
    select.hidden=false;
    releaseArt();
    if(dialog.open)dialog.close();
    books=[];entries=[];matches=[];chapters=[];chosen=null;target=null;local=null;
    $("pickTitle").textContent="";
    select.replaceChildren();results.replaceChildren();query.value="";
    for(const id of ["pickMeta","pickCover","pickPoint","pickSummary","pickHint","pickOld",
        "pickWarning","pickMatches","pickCount","pickContinue","pickNext","extent"])$(id).replaceChildren();
    for(const id of ["pickFrom","pickTo"])$(id).querySelector("strong").textContent="";
    $("pickRetry").querySelector("span").textContent="";
    first.value=last.value="";first.removeAttribute("max");last.removeAttribute("max");
    $("pickSettings").hidden=true;
    $("download").disabled=true;
  }
  function catalog(data,id){
    reset();
    const rows=Array.isArray(data)?data:data.books;
    if(data.total>data.pageSize){
      catalogPage=data;
      select.hidden=true;
      $("chosenDownload").hidden=false;
    }
    books=data.selected?[...rows,data.selected]:rows;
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
    $("pickCount").textContent=(data.total ?? books.length)+" 本";
  }
  function search(){
    const terms=fold(query.value).split(/\s+/);
    const list=target==="book"?entries:local?.entries || chapters;
    const ordinal=target!=="book" && /^\d+$/.test(terms[0]) && terms.length===1 ? Number(terms[0]) : 0;
    matches=terms[0] ? list.filter(item=>terms.every(t=>item.text.includes(t)) || item.i===ordinal-1) : list;
    if(ordinal>0){
      const index=matches.findIndex(item=>item.i===ordinal-1);
      if(index>0)matches.unshift(...matches.splice(index,1));
    }
    const unit=target==="book"?" 本书":" 个章节";
    $("pickMatches").textContent=matches.length ? matches.length+unit : "没有找到，换个关键词试试";
    if(local && matches.length>batchSize){
      const range=node("select"),prev=node("button","上一组"),next=node("button","下一组");
      range.id="localGroup";
      range.setAttribute("aria-label","本机章节范围");
      const resume=!terms[0] && local.current!=null ? matches.findIndex(item=>item.i===local.current) : -1;
      for(let i=0;i<matches.length;i+=batchSize){
        const last=Math.min(matches.length,i+batchSize)-1;
        const label=terms[0] ? "结果 "+(i+1)+"–"+(last+1) :
          "目录 "+(matches[i].i+1)+"–"+(matches[last].i+1);
        const selected=resume>=i && resume<=last;
        range.add(new Option(label+(selected?" · 上次":""),String(i),false,selected));
      }
      function group(step){
        range.selectedIndex+=step;
        prev.disabled=range.selectedIndex===0;
        next.disabled=range.selectedIndex===range.length-1;
        showMatches(Number(range.value));
      }
      prev.onclick=()=>group(-1);next.onclick=()=>group(1);range.onchange=()=>group(0);
      $("pickMatches").replaceChildren(prev,range,next);
      if(resume<0)range.selectedIndex=0;
      group(0);
    }else showMatches(0);
  }
  function showMatches(start){
    shown=start;results.replaceChildren();more();results.scrollTop=0;
    if(local && !query.value)requestAnimationFrame(()=>{
      if(dialog.open && local)results.querySelector("[aria-current]")?.scrollIntoView({block:"nearest"});
    });
  }
  function more(){
    const fragment=document.createDocumentFragment();
    const end=Math.min(matches.length,shown+batchSize);
    for(;shown<end;shown++){
      const item=matches[shown],{i}=item,row=node("button");
      row.dataset.index=i;
      if(local){
        const {book,pos}=local;
        const {title,part,page,offset}=item;
        row.append(node("strong",title),node("span","目录 "+(i+1)+" · 第 "+(page+1)+" 页 · "+part));
        if(part!=="完整")row.classList.add("fragmentChapter");
        if(i===local.current)row.setAttribute("aria-current","location");
        row.onclick=()=>run(async()=>{
          dialog.close();
          await openBook(book,null,false,{kind:"chapter",gen:book.gen,raw:{page,offset},index:item.index,pos});
        });
        fragment.append(row);
        continue;
      }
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
    if(!local && shown<matches.length){
      const next=node("button","显示更多","pickMore");
      next.onclick=()=>{next.remove();more();};
      fragment.append(next);
    }
    results.append(fragment);
  }
  function directory(book,pos,span){
    const entries=book.toc.map((c,index)=>{
      const i=span.start+index;
      const head=i===span.start && span.head,tail=i===span.end && span.tail;
      const part=head && tail ? "仅中段" : head ? "仅末段" : tail ? "仅开头" : "完整";
      return {i,index,title:c.title,text:fold(c.title),part,page:head?book.plan.first:c.page,offset:head?0:c.offset||0};
    });
    const current=pos && (pos.revision || pos.dirty) && includesPage(book.plan,pos.page) ?
      chapterAt(entries,pos.page,pos.offset)?.i : null;
    local={book,pos,entries,current};
    target="local";query.value="";
    $("pickTitle").textContent=book.title+" · 本机目录";
    $("pickClose").textContent="关闭";
    query.placeholder="章名或全书目录序号";
    search();dialog.showModal();$("pickClose").focus();
  }
  dialog.addEventListener("close",()=>{
    if(!local || dialog.open)return;
    local=null;matches=[];target=null;
    query.value="";results.replaceChildren();
    $("pickTitle").textContent=$("pickMatches").textContent="";
  });
  function open(which){
    if(which==="book" && catalogPage){
      const initial=catalogPage,account=owner,revision=initial.revision;
      const valid=()=>owner===account && sameLogin() && initial===catalogPage && !$("choose").hidden;
      const changed=()=>run(async()=>{
        await shelf();
        tell("分组已变化，请重新进入下载书籍。",true);
      });
      titlePicker.open({
        title:"下载书籍",initial,active:select.value,valid,changed,
        load:(pick,query,signal)=>call("/books?"+new URLSearchParams({
          view:"picker",pick,query,revision
        }),"GET",undefined,signal),
        select:b=>run(async()=>{
          // Recheck the scope before opening a title from an earlier search.
          try{
            const data=await titles(b.id,revision);
            if(!valid())return;
            if(!includes(data,b.id))throw Error("这本书已移走或无权访问，请重新选书。");
            if(chosen && b.id===select.value)return;
            catalog(data,b.id);
            await loadBook();
          }catch(e){
            if(e.status!==409 || !valid())throw e;
            await shelf();
            tell("分组已变化，请重新进入下载书籍。",true);
          }
        })
      });
      return;
    }
    target=which;query.value="";
    $("pickClose").textContent="取消";
    $("pickTitle").textContent=which==="book"?"选择书籍":which==="from"?"选择起始章":"选择结束章";
    query.placeholder=which==="book"?"书名、作者、系列或标签":"章名或目录序号";
    search();dialog.showModal();query.focus();
  }
  async function loadBook(extend){
    const account=owner,book=books[select.selectedIndex];
    releaseArt();
    chosen=null;chapters=[];
    $("pickFields").disabled=$("pickBook").disabled=true;
    $("pickSettings").hidden=$("pickRetry").hidden=true;
    $("chosenDownload").textContent=book.title;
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
      if(textDirectory({...book,imagePublication:detail.imagePublication},toc,count)){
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
      if(extend){
        if(!old || stored.gen!==extend.gen || fixed() || old.numbers || count!==extend.pages)
          throw Error("本机副本已变化，请返回书房后重选。");
        if(seen && !includesPage(old,point.page)){
          if(chapters.length && at>=0)quick(at);
          else quickPages(point.page);
        }else if(end<count){
          if(chapters.length && chosen.next>=0)quick(chosen.next);
          else quickPages(end);
        }else if(old.first>0){
          const previous=chapterAt(chapters,old.first-1,Number.MAX_SAFE_INTEGER)?.i ?? -1;
          if(previous<0)quickPages(Math.max(0,old.first-20),old.first);
          else {to=previous;from=Math.max(0,to-9);chooseMode("chapter");}
        }
      }
      tell();
    }catch(e){
      if(owner!==account || !sameLogin())return;
      chosen=null;
      $("pickSettings").hidden=true;
      $("pickPoint").textContent="请重新选择下载范围";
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
  function quickPages(start,end=Math.min(chosen.count,start+20)){
    first.value=start+1;last.value=end;
    chooseMode("page");
  }
  function quick(start){
    if(chapters.length){
      from=start;to=slice(start,10);
      chooseMode("chapter");
    }else quickPages(start);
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
    const saved=chapterCoverage(chapters,count,a,b);
    if(saved)hints.push(saved.label);
    if(old && !old.numbers && range.canMerge && !range.removes){
      const added=span-old.count;
      hints.push(added>0?"新增 "+added+" 页":"范围未变");
    }
    if(byChapter && saved && (saved.end-saved.start+1)!==to-from+1 && !range.canMerge)
      hints.push("含同页章节");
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
  function titles(selected,revision){
    const params=new URLSearchParams({view:"picker",pick:0});
    if(selected)params.set("selected",selected);
    if(revision!==undefined)params.set("revision",revision);
    return call("/books?"+params);
  }
  function includes(data,id){
    return data.selected?.id===id || (Array.isArray(data)?data:data.books).some(b=>b.id===id);
  }
  $("chosenDownload").onclick=$("pickBook").onclick=()=>open("book");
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
    reset,directory,
    async choose(id,extend){
      const account=(await identify()).owner;
      const rows=await titles(id);
      if(!sameLogin() || owner!==account)return;
      if(!(rows.total ?? rows.length))throw Error("书库还没有书籍。");
      if(id && !includes(rows,id))throw Error("这本书已移走或无权访问，请重新选书。");
      catalog(rows,id);
      panel("choose");
      tell();
      await loadBook(extend);
    }
  };
}
