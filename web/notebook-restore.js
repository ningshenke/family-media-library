"use strict";

const notebookRestore = (() => {
  const base = "/me/notebook/restore/";
  const labels = {new:"可新增",same:"已有相同记录",conflict:"与当前记录冲突",unavailable:"书籍暂不可用",changed:"原文位置已变化",invalid:"记录格式有误"};
  const colors = {amber:"琥珀",green:"绿色",blue:"蓝色",pink:"粉色"};
  let groups=[], page=0, rows=[], generation=0, busy=false;
  const selected=new Map();
  const make = (tag, text="") => {
    const node=document.createElement(tag); node.textContent=text; return node;
  };
  function controls() {
    $("restorePrev").disabled=busy || !page;
    $("restoreNext").disabled=busy || page+1>=groups.length;
    $("restoreRefresh").disabled=busy || !groups.length;
    $("restoreApply").disabled=busy || !$("restoreRows").querySelector("input:checked");
  }
  function reset() {
    generation++; groups=[]; selected.clear(); page=0; rows=[]; busy=false;
    $("restoreRows").replaceChildren(); $("restoreSummary").textContent="";
    $("restoreMessage").textContent=""; controls();
  }
  function close() {
    if ($("restoreDialog").open) $("restoreDialog").close();
    reset(); $("restoreFile").value=""; $("restorePaste").value="";
  }
  function archive(group) {
    const out={format:"reader-rs.annotations",version:1,offsetUnit:"unicode-scalar",endExclusive:true,items:[],bookmarks:[],books:[]};
    for (const entry of group) out[entry.section].push(entry.raw);
    return out;
  }
  function describe(section, item) {
    if (!item) return "";
    if (section==="books") return item.body || "（书评已清空）";
    if (section==="bookmarks") return item.quote || "（空白页书签）";
    return [item.note, colors[item.color], Array.isArray(item.tags) ? item.tags.join("、") : ""].filter(Boolean).join(" · ") || "高亮";
  }
  function detailText(line, tag, prefix, text) {
    if(text.length<=480){line.append(make(tag,prefix+text));return;}
    const details=make("details");
    details.append(make("summary",prefix+Array.from(text).slice(0,64).join("")+"…（展开全文）"),make(tag,text));
    line.append(details);
  }
  function relocation(line,entry,index){
    const {raw,original}=entry, old=original || raw;
    const action=(text,fn)=>{
      const button=make("button",text);
      button.type="button"; button.onclick=fn;
      return button;
    };
    const choose=target=>{
      if(busy || groups[page]?.[index]!==entry)return;
      // Keep the imported row intact until an explicit recovery. Only the
      // selected location travels to preview/apply, including its context.
      groups[page][index]=target ? {section:"bookmarks",original:old,raw:{
        ...target,createdAt:old.createdAt,title:old.title
      }} : {section:"bookmarks",raw:old};
      selected.get(page)?.delete(index);
      const group=groups[page];
      preview(page,target?"已选位置。请核对后勾选要恢复的书签。":"已恢复文件中的位置。").then(()=>{
        if(groups[page]===group){
          const row=$("restoreRows").querySelectorAll("section")[index];
          row?.scrollIntoView({block:"nearest"});
          row?.querySelector("input,button")?.focus({preventScroll:true});
        }
      });
    };
    if(original){
      detailText(line,"p","原书签摘录　",original.quote || "（空白页）");
      const match=make("blockquote",raw.bookmarkMatch.excerpt);
      line.append(match,action("撤销位置选择",()=>choose(null)));
    }
    if(rows[index].status!=="changed" && !original)return;
    const form=make("details");form.className="restorePlaces";
    form.append(make("summary",original?"重新选择位置":"在原书中重找书签"));
    const phrase=make("textarea");
    phrase.rows=2;phrase.maxLength=160;phrase.value=old.quote || "";
    phrase.setAttribute("aria-label","要定位的原文");
    const results=make("div"), message=make("small");
    message.setAttribute("role","status");
    const submit=action("查找原文",()=>find(null,[]));
    let seq=0;
    phrase.oninput=()=>{seq++;results.replaceChildren();message.textContent="";submit.disabled=false;};
    async function find(cursor,previous){
      if(busy || !form.isConnected)return;
      const query=phrase.value;
      if(!query.trim() || Array.from(query).length>80){
        message.textContent="请输入 1 到 80 个字符的原文。";return;
      }
      const account=token, epoch=generation, serial=++seq;
      const current=()=>account===token && epoch===generation && serial===seq && form.isConnected;
      results.replaceChildren();message.textContent="正在查找…";submit.disabled=true;
      try{
        const data=await api(base+"locate-bookmark","POST",{book:old.book,query,...(cursor?{cursor}:{})});
        if(!current())return;
        message.textContent=data.items.length || data.next ?
          "第 "+(previous.length+1)+" 组，选择书签要落在的原文开头。" : "没有匹配。可改用一段较短的原文。";
        for(const hit of data.items){
          const pick=action("",()=>choose(hit)), ctx=hit.bookmarkMatch, chars=Array.from(ctx.excerpt);
          pick.append(make("small","第 "+(hit.displayPage+1)+" 页 · 字符位置 "+hit.offset),
            document.createTextNode(chars.slice(0,ctx.excerptStart).join("")),
            make("mark",chars.slice(ctx.excerptStart,ctx.excerptEnd).join("")),
            document.createTextNode(chars.slice(ctx.excerptEnd).join("")));
          results.append(pick);
        }
        if(previous.length)results.append(action("上一组匹配",()=>find(previous.at(-1),previous.slice(0,-1))));
        if(data.next)results.append(action("下一组匹配",()=>find(data.next,[...previous,cursor])));
        message.scrollIntoView({block:"nearest"});
      }catch(e){if(current())message.textContent=e.message;}
      finally{if(current())submit.disabled=false;}
    }
    form.append(make("small","可修改查找文字。空格、标点和大小写须与书中相同。"),phrase,submit,message,results);
    line.append(form);
  }
  function remember() {
    const checked=Array.from($("restoreRows").querySelectorAll("input:checked"),el=>[Number(el.dataset.index),rows[Number(el.dataset.index)].expected]);
    selected.set(page,new Map(checked)); controls();
  }
  function draw() {
    const group=groups[page];
    $("restoreSummary").textContent="第 "+(page+1)+" / "+groups.length+" 组，本组 "+group.length+" 条。";
    const box=$("restoreRows"); box.replaceChildren();
    const select=make("button","勾选本组新增"); select.type="button";
    select.onclick=()=>{for(const input of box.querySelectorAll('input[data-status="new"]'))input.checked=true;remember();};
    select.disabled=!rows.some(row=>row.status==="new"); box.append(select);
    group.forEach(({section,raw},index)=>{
      const result=rows[index], item=raw || {};
      const kind=section==="books"?"书评":section==="bookmarks"?"书签":item.note?"批注":"高亮";
      const sourceTitle=typeof item.title==="string"?item.title:"";
      const title=result.title || sourceTitle || "未注明书名";
      const line=make("section"), label=make("label");
      if (["new","conflict"].includes(result.status)) {
        const check=make("input"); check.type="checkbox";
        check.dataset.index=index; check.dataset.status=result.status;
        check.checked=selected.get(page)?.get(index)===result.expected;
        check.onchange=remember; label.append(check);
      }
      const where=Number.isInteger(item.page)?" · 第 "+((result.displayPage??item.page)+1)+" 页，字符 "+item.offset:"";
      label.append(document.createTextNode(kind+" · "+title+where+" · "+labels[result.status]));
      line.append(label);
      if(result.title && sourceTitle && title!==sourceTitle)line.append(make("small","导出时书名："+sourceTitle));
      if (section==="items" && typeof item.quote==="string") detailText(line,"blockquote","",item.quote);
      const incoming=result.status==="invalid"?"无法读取":describe(section,section==="books"?item.review:item);
      detailText(line,"p",group[index].original?"选定位置　":"文件中：",incoming);
      if(result.status==="conflict") {
        detailText(line,"p","当前账号：",describe(section,result.current));
        line.append(make("small","勾选此项表示用文件中的内容替换当前记录。"));
      }
      if(result.reason) line.append(make("small",result.reason));
      if(section==="bookmarks")relocation(line,group[index],index);
      box.append(line);
    });
    controls();
  }
  async function preview(n=page, message="") {
    if(!groups[n])return;
    const epoch=++generation, account=token;
    page=n; rows=[]; busy=true; $("restoreRows").replaceChildren();
    $("restoreSummary").textContent="正在核对第 "+(n+1)+" 组…"; $("restoreMessage").textContent=""; controls();
    try{
      const result=await api(base+"preview","POST",archive(groups[n]));
      if (epoch!==generation || account!==token)return;
      rows=result.items; draw(); $("restoreMessage").textContent=message;
    }catch(e){if(epoch===generation){$("restoreSummary").textContent="";$("restoreMessage").textContent=e.message;}}
    finally{if(epoch===generation){busy=false;controls();}}
  }
  async function read(source) {
    reset();
    const epoch=generation;
    try {
      const raw=await source();
      if(epoch!==generation)return;
      const doc=JSON.parse(raw.replace(/^\uFEFF/,""));
      if(doc?.format!=="reader-rs.annotations" || doc.version!==1 || doc.offsetUnit!=="unicode-scalar" || doc.endExclusive!==true ||
         !Array.isArray(doc.items) || (doc.bookmarks!==undefined && !Array.isArray(doc.bookmarks)) || (doc.books!==undefined && !Array.isArray(doc.books))) {
        throw Error("请选择从书房导出的定位信息 JSON。");
      }
      let group=[],bytes=0;
      const encoder=new TextEncoder();
      for(const section of ["items","bookmarks","books"]) {
        for(const entry of doc[section] || []) {
          if(section==="books" && entry?.review==null)continue;
          const size=encoder.encode(JSON.stringify(entry)).length;
          if(size>1400000)throw Error("单条记录超过可预览大小。");
          if(group.length && (group.length>=20 || bytes+size>1400000)){groups.push(group);group=[];bytes=0;}
          group.push({section,raw:entry});bytes+=size;
        }
      }
      if(group.length)groups.push(group);
      if(!groups.length)throw Error("文件中没有可恢复的记录。");
      await preview(0);
    }catch(e){if(epoch===generation){reset();$("restoreMessage").textContent=e instanceof SyntaxError?"无法读取 JSON，请选择完整的导出文件。":e.message;}}
  }
  async function apply() {
    if(busy)return;
    const choices=Array.from($("restoreRows").querySelectorAll("input:checked"),el=>{
      const index=Number(el.dataset.index);
      return {index,expected:rows[index].expected,replace:rows[index].status==="conflict"};
    });
    if(!choices.length)return;
    const epoch=generation, account=token;
    busy=true;controls();
    try{
      const result=await api(base+"apply","POST",{archive:archive(groups[page]),choices});
      if(epoch!==generation || account!==token)return;
      selected.delete(page);
      await preview(page,"已恢复 "+result.saved+" 条，已有相同内容 "+result.unchanged+" 条。");
      if(account===token && !$("noteLibrary").hidden)await openNoteLibrary();
    }catch(e){
      if(epoch!==generation)return;
      if(e.status===409){selected.delete(page);await preview(page,e.message+" 请重新勾选。");}
      else $("restoreMessage").textContent=e.message;
    }finally{if(epoch===generation){busy=false;controls();}}
  }
  function init(){
    $("restoreNotes").onclick=()=>{close();$("restoreDialog").showModal();};
    $("restoreClose").onclick=close;
    $("restoreDialog").addEventListener("close",()=>{if(!$("restoreDialog").open)close();});
    $("restoreFile").onchange=()=>{const file=$("restoreFile").files[0];if(file)read(()=>{
      if(file.size>64*1024*1024)throw Error("文件超过 64 MiB，可按书籍分别导出恢复。");
      return file.text();
    });};
    $("restoreRead").onclick=()=>read(()=>$("restorePaste").value);
    $("restorePrev").onclick=()=>preview(page-1);$("restoreNext").onclick=()=>preview(page+1);
    $("restoreRefresh").onclick=()=>preview();$("restoreApply").onclick=apply;
  }
  return {init,close};
})();
