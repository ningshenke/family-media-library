"use strict";

// A draft contains identities, never cached display names. Project only
// today's readable local copies into the editor. Unloaded slots stay put.
const offlineListEdits=(()=>{
  let dialog=null;
  function close(){
    dialog?.close();
    dialog=null;
  }
  function control(text,fn,cls){
    const b=node("button",text,cls);
    b.type="button";
    b.onclick=fn;
    return b;
  }
  function sheet(title,label,build){
    close();
    const box=dialog=node("dialog");
    box.id="localRunEdit";box.setAttribute("aria-labelledby","runEditHeading");
    const heading=node("h2",title);heading.id="runEditHeading";
    const form=node("form");form.id="runForm";
    const fields=node("div");fields.id="runFields";
    const error=node("p");error.id="runError";error.setAttribute("role","alert");
    const footer=node("div"),save=node("button",label,"saveRun");
    const cancel=control("取消",close);
    footer.append(cancel,save);form.append(heading,fields,error,footer);box.append(form);
    box.onclose=()=>{if(dialog===box)dialog=null;box.remove();};
    box.oncancel=e=>{if(cancel.disabled)e.preventDefault();};
    document.body.append(box);
    box.showModal();
    const submit=build(fields,save,error,box);
    form.onsubmit=e=>{
      e.preventDefault();
      if(!submit || save.disabled || busy)return;
      run(async()=>{
        fields.inert=true;cancel.disabled=save.disabled=true;error.textContent="";
        try{
          const after=await submit();
          if(dialog===box)close();
          if(after)await after();
        }catch(e){
          if(dialog!==box)throw e;
          error.textContent=e.name==="QuotaExceededError"?"本机空间不足，请腾出空间后重试。":e.message;
        }finally{fields.inert=false;cancel.disabled=save.disabled=false;}
      });
    };
  }
  function project(list,slots,ids){
    const keep=new Set(ids.map(i=>list.items[i][0]));
    const remaining=new Set(slots.map(i=>list.items[i][0]));
    const items=[];
    let index=0;
    for(const entry of list.items){
      if(!remaining.has(entry[0]))items.push(entry);
      else if(keep.has(entry[0]))items.push(list.items[ids[index++]]);
    }
    const positions=new Map(items.map(([id],i)=>[id,i]));
    let start=positions.get(list.items[list.start][0]);
    if(start==null){
      const next=list.items.slice(list.start+1).find(([id])=>positions.has(id));
      start=next?positions.get(next[0]):items.length-1;
    }
    return {items,start};
  }
  function arrange(row,find,commit){
    const list=row.list,slots=[],titles=[];
    list.items.forEach((item,i)=>{
      const {book}=find(item);
      if(book){slots.push(i);titles.push(book.title);}
    });
    sheet("整理连读清单","保存到本机",(fields,save,error,box)=>{
      const at=slots.indexOf(list.start);
      const get=mountReadingOrder(fields,{name:row.name,titles,start:Math.max(0,at),anchor:at},
        control,node,save,error,box);
      if(slots.length!==list.items.length){
        const tip=fields.querySelector(".runArrange > p");
        tip.textContent="只整理本机可读的 "+slots.length+" 项。其余项保留，序号按这里的顺序计算。";
      }
      return ()=>commit(project(list,slots,get().map(i=>slots[i])));
    });
  }
  function available(books,find,row){
    const included=new Set(row.list?.items.map(p=>p[0]));
    return books.filter(b=>!included.has(b.id) && b.navigation?.count>0 &&
      find([b.id,b.navigation.count]).book).sort((a,b)=>a.title.localeCompare(b.title,"zh",{numeric:true}));
  }
  function nameField(value=""){
    const input=node("input");
    input.type="text";input.value=value;input.required=true;
    input.placeholder="清单名称";input.setAttribute("aria-label","清单名称");
    return input;
  }
  function manage(row,actions){
    sheet("管理清单","保存名称",(fields,save,error)=>{
      const input=nameField(row.name);
      const drop=control("移除清单",()=>{
        if(!drop.dataset.confirm){
          drop.dataset.confirm="1";
          error.textContent=row.creating?"只移除本机草稿，下载和单本进度保留。":
            "同步后会从此账号的所有设备移除整份清单，包括未下载和隐藏的条目。下载、单本进度和笔记保留。";
          drop.textContent="确认移除「"+row.name+"」";
          return;
        }
        if(busy)return;
        removing=true;
        input.disabled=true;save.disabled=false;
        save.form.requestSubmit();
        input.disabled=false;removing=false;
      },"discardRun");
      let removing=false;
      function update(){
        error.textContent="";delete drop.dataset.confirm;drop.textContent="移除清单";
        save.disabled=!input.value.trim() || input.value.trim()===row.name;
      }
      fields.append(node("p","当前清单 · "+row.name),input,drop);
      if(row.creating && row.attempted)fields.append(node("p","上次同步的结果还未确认。移除本机草稿后，若服务器已有这份清单，联网会重新显示。"));
      input.oninput=update;update();
      return ()=>removing?actions.remove(row):actions.rename(row,input.value);
    });
  }
  function add(row,books,commit){
    const creating=!row.id;
    sheet(creating?"新建连读清单":"从下载中加书",creating?"创建清单":"加入清单",(fields,save)=>{
      const name=creating?nameField():null;
      if(name)fields.append(name);
      const selected=new Map(),search=node("input"),rows=node("div",null,"localRunChoices");
      search.type="search";search.placeholder="查找本机可读的书";search.setAttribute("aria-label",search.placeholder);
      fields.append(node("p",creating?"按勾选顺序加入，只列出本机完整下载的读物。":"按勾选顺序加入「"+row.name+"」。仅列出清单外完整下载的读物。"),search,rows);
      function render(page=0){
        const q=search.value.trim().toLocaleLowerCase();
        const all=q?books.filter(b=>b.title.toLocaleLowerCase().includes(q)):books;
        rows.replaceChildren();
        if(!all.length)rows.append(node("p","没有匹配的书。"));
        if(page)rows.append(control("前一组",()=>render(page-1)));
        for(const book of all.slice(page*50,page*50+50)){
          const item=node("label"),tick=node("input");
          tick.type="checkbox";tick.checked=selected.has(book.id);
          tick.onchange=()=>{
            if(tick.checked)selected.set(book.id,[book.id,book.navigation.count]);
            else selected.delete(book.id);
            update();
          };
          item.append(tick,node("span",book.title));rows.append(item);
        }
        if(all.length>(page+1)*50)rows.append(control("后一组",()=>render(page+1)));
        rows.scrollTop=0;
      }
      function update(){
        save.disabled=!selected.size || (creating && !name.value.trim());
        save.textContent=creating?"创建清单"+(selected.size?" · "+selected.size+" 本":""):
          selected.size?"加入 "+selected.size+" 本":"加入清单";
      }
      search.oninput=()=>render();
      search.onkeydown=e=>{if(e.key==="Enter")e.preventDefault();};
      if(name)name.oninput=update;
      render();update();
      return ()=>commit({start:row.list?.start || 0,items:[...(row.list?.items || []),...selected.values()]},name?.value);
    });
  }
  function compare(row,find,resolve){
    const deleted=row.other.deleted;
    sheet("核对清单","另存本机清单",(fields,save,error,box)=>{
      fields.append(node("p",!row.list?"没有可见读物，无法另存。可以取消后先加书，或确认放弃本机改名。":deleted?"服务器上的清单已移除。本机整理仍可阅读，可以另存为新清单。":
        "清单或可见范围已变化。另存会保留服务器版本，现有的书和阅读记录不会重复。"));
      const sides=node("div",null,"runComparison");
      function side(label,list){
        const part=node("section"),entries=node("ol");
        const items=list?.items || [];
        part.append(node("strong",label+" · "+items.length+" 项"));
        for(const [i,item] of items.entries()){
          const {book,reason}=find(item);
          entries.append(node("li",(i===list.start?"续读 · ":"")+(book?.title || reason)));
        }
        part.append(entries);sides.append(part);
      }
      side("本机 · "+row.name,row.list);if(!deleted)side("服务器 · "+row.other.name,row.other.list);
      fields.append(sides);
      const name=node("input");name.maxLength=60;name.required=true;
      name.setAttribute("aria-label","新清单名称");name.value=row.name.slice(0,52)+"（本机）";
      let useServer=false;
      const discard=control("放弃本机整理",()=>{
        if(discard.dataset.confirm){
          error.textContent="";
          useServer=true;name.required=false;
          box.querySelector("form").requestSubmit();
          useServer=false;name.required=true;
        }else{
          discard.dataset.confirm="1";
          discard.textContent=deleted?"确认移除本机清单":"确认采用服务器版本";
          error.textContent="本机尚未同步的清单修改将被丢弃。单本进度和下载保留。";
        }
      },"discardRun");
      if(row.list)fields.append(name);
      else save.hidden=true;
      fields.append(discard);
      return ()=>resolve(useServer?null:name.value.trim());
    });
  }
  return {arrange,add,available,manage,compare,close};
})();
