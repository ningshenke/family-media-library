"use strict";

const batchMetadata=(()=>{
  const path="/admin/books/metadata";
  const labels=new Map(bookMetadata.definitions);
  const sections=["batchPick","batchFields","batchPreview"];
  let active=null;
  function show(section){
    for(const id of sections){$(id).inert=false;$(id).hidden=id!==section;}
    $("batchNotice").textContent="";
    $("batchBooks").scrollTop=0;
  }
  function message(text){$("batchNotice").textContent=text;}
  function close(){if($("batchBooks").open)$("batchBooks").close();reset();}
  function reset(){
    active?.request?.abort();
    active=null;
    for(const id of ["batchMatches","batchChosen","batchRows","batchDiff"])$(id).replaceChildren();
    $("batchQuery").value="";
  }
  function updateSelection(){
    const entries=active.selected;
    $("batchCount").textContent="已选 "+entries.size+" 本";
    $("batchClear").disabled=$("batchEdit").disabled=!entries.size;
    $("batchSelectPage").disabled=!active.items.some(b=>!entries.has(b.id));
    for(const box of $("batchMatches").querySelectorAll("input"))box.checked=entries.has(box.value);
    const chosen=$("batchChosen");chosen.replaceChildren();
    for(const b of entries.values()){
      const li=element("li",b.title+" · "+b.path+" ");
      const remove=element("button","移出");remove.type="button";remove.setAttribute("aria-label","移出 "+b.title);
      remove.onclick=()=>{entries.delete(b.id);updateSelection();};
      li.append(remove);chosen.append(li);
    }
  }
  function select(books){
    const selected=active.selected;
    const add=books.filter(b=>!selected.has(b.id));
    if(selected.size+add.length>100){message("每批最多 100 本，请减少选择。");updateSelection();return;}
    for(const b of add)selected.set(b.id,b);
    updateSelection();
  }
  async function search(offset=0){
    const s=active;if(!s)return;
    s.request?.abort();
    const controller=s.request=new AbortController();
    const query=offset?s.query:$("batchQuery").value.trim();
    s.items=[];$("batchMatches").replaceChildren();
    $("batchPrevious").disabled=$("batchNext").disabled=$("batchSelectPage").disabled=true;
    message("正在查找…");
    try{
      const data=await api(path+"?"+new URLSearchParams({q:query,offset}),"GET",undefined,controller.signal);
      if(active!==s || controller.signal.aborted)return;
      s.query=query;s.offset=offset;s.next=data.next;s.items=data.items;
      const list=$("batchMatches");list.replaceChildren();
      for(const b of s.items){
        const li=element("li",""),label=element("label",""),box=document.createElement("input");
        box.type="checkbox";box.value=b.id;box.setAttribute("aria-label","选择 "+b.title+" · "+b.path);
        box.onchange=()=>{if(box.checked)select([b]);else{s.selected.delete(b.id);updateSelection();}};
        const info=element("span","");info.append(element("strong",b.title),element("small",[b.author,b.format.toUpperCase(),b.path].filter(Boolean).join(" · ")));
        label.append(box,info);li.append(label);list.append(li);
      }
      $("batchPrevious").disabled=offset===0;$("batchNext").disabled=s.next==null;
      message(s.items.length?"":"没有找到共享书籍。");updateSelection();
    }catch(e){if(active===s && !controller.signal.aborted)message(e.message);}
  }
  function refreshFields(){
    const used=new Set([...$("batchRows").children].map(row=>row.dataset.key));
    const picker=$("batchField");
    picker.replaceChildren(...[...labels].filter(([key])=>!used.has(key)).map(([key,title])=>new Option(title,key)));
    if(!used.size)picker.value="author";
    $("batchAddField").disabled=!picker.options.length;
    $("batchPreviewSubmit").disabled=!used.size;
  }
  function addField(key){
    if(!labels.has(key))return;
    const row=document.createElement("fieldset");row.dataset.key=key;
    const title=labels.get(key);
    row.append(element("legend",title));
    const mode=document.createElement("select");
    mode.setAttribute("aria-label",title+"的修改方式");
    if(key==="tags"){mode.add(new Option("追加标签","add"));mode.add(new Option("移除指定标签","remove"));}
    mode.add(new Option(key==="tags"?"替换全部标签":"统一设置","set"));
    if(key==="seriesIndex")mode.add(new Option("按选书顺序连续编号","sequence"));
    mode.add(new Option("恢复各书原值","reset"));
    const input=document.createElement(key==="description" || key==="tags"?"textarea":"input");
    input.setAttribute("aria-label",title+"的新值");
    if(key==="seriesIndex"){input.type="number";input.step="any";}
    const hint=element("small","","meta");
    function configure(){
      input.hidden=mode.value==="reset";input.disabled=input.hidden;
      input.required=!input.hidden && (key==="title" || key==="seriesIndex" || ["add","remove"].includes(mode.value));
      if(key==="seriesIndex"){
        if(mode.value==="sequence"){input.min="0";input.max="4294967295";input.step="1";if(!input.value)input.value="1";}
        else{input.removeAttribute("min");input.removeAttribute("max");input.step="any";}
      }
      hint.textContent=mode.value==="sequence"?"从填写的序号开始，按勾选顺序每本加一。":
        mode.value==="reset"?"恢复每本书从原件取得的值。":key==="tags"?"每行一个标签。":"";
    }
    mode.onchange=configure;configure();
    const remove=element("button","移除字段");remove.type="button";
    remove.onclick=()=>{row.remove();refreshFields();};
    row.append(mode,input,hint,remove);$("batchRows").append(row);refreshFields();
  }
  function request(){
    const body={books:[...active.selected.keys()],changes:{}};
    for(const row of $("batchRows").children){
      const key=row.dataset.key,mode=row.querySelector("select").value,input=row.querySelector("input,textarea");
      const value=bookMetadata.read(key,input);
      if(mode==="sequence")body.seriesStart=value;
      else if(mode==="add" || mode==="remove")body.tagEdit={mode,values:value};
      else body.changes[key]=mode==="reset"?null:value;
    }
    return body;
  }
  function showPreview(data){
    show("batchPreview");$("batchRecheck").hidden=true;
    $("batchSummary").textContent="已选 "+data.items.length+" 本，其中 "+data.changed+" 本有修改";
    const list=$("batchDiff");list.replaceChildren();
    for(const b of data.items){
      const li=element("li","");li.append(element("strong",b.title),element("small",b.path));
      for(const [key,d] of Object.entries(b.changes)){
        const value=(v,manual)=>(bookMetadata.format(key,v)||"（空）")+(manual?"（人工设置）":"（原值）");
        const field=element("div","","batchChange");
        field.append(element("b",labels.get(key)),element("div","原先　"+value(d.before,d.wasManual)),element("div","改为　"+value(d.after,d.manual)));
        li.append(field);
      }
      if(!Object.keys(b.changes).length)li.append(element("span","资料已符合设置","meta"));
      list.append(li);
    }
    $("batchApply").disabled=!data.changed;
  }
  async function preview(){
    const s=active;if(!s)return;
    const body=request();
    try{
      const data=await api(path+"/preview","POST",body);
      if(active!==s)return;
      s.body={...body,preview:data.preview};showPreview(data);
    }catch(e){if(active===s)message(e.message);}
  }
  async function apply(){
    const s=active;if(!s?.body)return;
    try{
      const result=await api(path+"/apply","POST",s.body);
      if(token!==s.login)return;
      if(active===s)close();
      if(!$("collection").hidden)await loadCollection();
      notice(result.current?"这批修改已生效。":"已更新 "+result.changed+" 本书的资料。");
    }catch(e){
      if(active!==s)return;
      message(e.message);
      if(e.status===409 || e.status===404){
        s.body=null;$("batchApply").disabled=true;$("batchRecheck").hidden=false;
      }
    }
  }
  async function submit(operation){
    const s=active, panel=sections.map(id=>$(id)).find(node=>!node.hidden);
    if(!s || !panel || panel.inert)return;
    panel.inert=true;
    try{await action(operation);}finally{if(active===s)panel.inert=false;}
  }
  function init(){
    $("batchBooksOpen").onclick=()=>{
      reset();active={login:token,selected:new Map(),items:[],offset:0,next:null,query:""};
      $("batchQuery").value=$("search").value;
      show("batchPick");$("batchBooks").showModal();updateSelection();search();
    };
    $("batchBooksClose").onclick=close;
    $("batchBooks").addEventListener("close",()=>{if(!$("batchBooks").open)reset();});
    $("batchSearch").onsubmit=e=>{e.preventDefault();search();};
    $("batchPrevious").onclick=()=>search(Math.max(0,active.offset-32));
    $("batchNext").onclick=()=>{if(active.next!=null)search(active.next);};
    $("batchClear").onclick=()=>{active.selected.clear();updateSelection();};
    $("batchSelectPage").onclick=()=>select(active.items);
    $("batchEdit").onclick=()=>{
      active.request?.abort();show("batchFields");
      $("batchScope").textContent="修改 "+active.selected.size+" 本共享书籍的资料，保存后所有读者可见。";
      refreshFields();
    };
    $("batchBackPick").onclick=()=>{active.body=null;show("batchPick");search(active.offset);};
    $("batchBackEdit").onclick=()=>{active.body=null;show("batchFields");};
    $("batchAddField").onclick=()=>addField($("batchField").value);
    $("batchChanges").onsubmit=e=>{e.preventDefault();submit(preview);};
    $("batchRecheck").onclick=()=>submit(preview);
    $("batchApply").onclick=()=>submit(apply);
  }
  return {init,close};
})();
