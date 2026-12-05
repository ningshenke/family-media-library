"use strict";

const readingAssist=(()=>{
  let capability=null, interaction=null, controller=null, editorRevision=null;
  const label={translate:"翻译",explain:"解释",ask:"提问"};
  function buttons(){
    const enabled=Boolean(capability?.enabled);
    $("assistSelection").hidden=!enabled || !reading || comicFormat(reading.book.format) || reading.imagePublication;
    $("assistSelection").disabled=!reading?.noteSelection;
    const chapters=enabled && capability?.allowChapters && reading && !comicFormat(reading.book.format) && !reading.imagePublication && reading.book.format!=="network";
    $("summaryChapter").hidden=!chapters;
    const summary=$("editionSummary");if(summary)summary.hidden=!chapters || !editionView?.adapter.assist || !editionView.section?.starts.length;
    const edition=$("editionAi");
    if(edition){
      edition.hidden=!enabled || !editionView?.adapter.assist || $("editionNote").hidden;
      edition.disabled=!editionView?.selection;
    }
  }
  async function refresh(){
    const account=token;
    try{
      const result=await api("/reading-ai");
      if(account===token){capability=result;buttons();}
    }catch{if(account===token){capability=null;buttons();}}
  }
  function clearRequest(){
    controller?.abort();controller=null;
    $("assistAnswer").textContent="";$("assistStatus").textContent="";$("assistSave").hidden=true;
    if(interaction)interaction.answer=null;
  }
  function close(){
    interaction=null;clearRequest();
    if($("assistDialog").open)$("assistDialog").close();
    $("assistQuote").textContent="";$("assistDestination").textContent="";$("assistQuestion").value="";
  }
  function reset(){
    chapterSummary.close();close();capability=null;editorRevision=null;
    $("assistSettings").reset();$("assistSettingsBox").open=false;
    $("assistSettingsStatus").textContent="";buttons();
  }
  function fields(){
    clearRequest();
    $("assistLanguageBox").hidden=$("assistAction").value!=="translate";
    $("assistQuestionBox").hidden=$("assistAction").value!=="ask";
  }
  async function open(anchor){
    if(!anchor || !reading)return;
    const state=reading,account=token;
    close();const ctx={anchor:{...anchor,book:state.book.id},state,account};
    interaction=ctx;
    try{
      const config=await api("/reading-ai");
      if(interaction!==ctx || token!==account || reading!==state)return;
      capability=config;buttons();
      if(!config.enabled)throw Error("管理员尚未启用阅读辅助。");
      ctx.revision=config.revision;
      $("assistDestination").textContent="发送至 "+config.origin+" · 模型 "+config.model;
      $("assistQuote").textContent=anchor.quote;
      $("assistAction").value="explain";$("assistQuestion").value="";
      fields();$("assistDialog").showModal();
    }catch(e){if(interaction===ctx){close();notice(e.message,true);}}
  }
  function current(ctx,request){
    return interaction===ctx && ctx.account===token && reading===ctx.state && controller===request && !request.signal.aborted;
  }
  async function send(){
    const ctx=interaction;if(!ctx || reading!==ctx.state)return;
    const action=$("assistAction").value,language=$("assistLanguage").value.trim(),question=$("assistQuestion").value.trim();
    clearRequest();
    if(action==="ask" && !question || action==="translate" && !language){
      $("assistStatus").textContent=action==="ask"?"请输入想问的问题。":"请输入目标语言。";return;
    }
    const request=new AbortController();controller=request;
    $("assistStatus").textContent="正在等待模型回答…";
    const {book,page,offset,endOffset,quote}=ctx.anchor;
    const body={revision:ctx.revision,page,offset,endOffset,quote,action};
    if(action==="ask")body.question=question;
    if(action==="translate")body.language=language;
    try{
      const response=await api("/books/"+encodeURIComponent(book)+"/assist","POST",body,request.signal);
      if(!current(ctx,request))return;
      ctx.answer=response.answer;
      ctx.subject=action==="ask"?"提问 · "+question:action==="translate"?"翻译 · "+language:label[action];
      $("assistAnswer").textContent=response.answer;
      $("assistStatus").textContent=response.cached?"已取回你之前的回答。":"已收到回答。";
      $("assistSave").hidden=false;
    }catch(e){if(current(ctx,request))$("assistStatus").textContent=e.message;}
  }
  async function keep(){
    const ctx=interaction;
    if(!ctx?.answer)return;
    const {anchor,answer,subject}=ctx;
    await appendNote(anchor,subject+"\n"+answer,()=>interaction===ctx && ctx.answer===answer && reading===ctx.state && ctx.account===token,close,$("assistStatus"));
  }
  async function appendNote(anchor,addition,live,dismiss,status){
    try{
      const items=await pageAnnotations(anchor.book,anchor.page);
      if(!live())return;
      const prior=items.find(m=>m.offset===anchor.offset && m.endOffset===anchor.endOffset && m.quote===anchor.quote);
      const previous=prior?.note || "";
      const full=previous.includes(addition)?previous:[previous,addition].filter(Boolean).join("\n\n");
      const chars=Array.from(full);
      if(previous && chars.length>4096){
        status.textContent="原批注和回答合计超过 4096 字。可复制所需内容到原批注。";return;
      }
      dismiss();
      editNote({...anchor,...prior,note:chars.slice(0,4096).join(""),tags:prior?.tags || ["阅读辅助"]});
      if(chars.length>4096)$("noteError").textContent="已取回答的前 4096 字，请编辑后保存。";
    }catch(e){if(live())status.textContent=e.message;}
  }
  function showSettings(d){
    editorRevision=d.revision;$("assistAllowMedia").checked=Boolean(d.allowMedia);$("assistAllowChapters").checked=Boolean(d.allowChapters);
    $("assistEnabled").checked=d.enabled;$("assistEndpoint").value=d.endpoint;$("assistModel").value=d.model;
    $("assistKey").value="";$("assistKey").placeholder=d.hasKey?"已保存，留空沿用":"本地服务可留空";
    $("assistClearKey").checked=false;$("assistMemberLimit").value=d.memberLimit;$("assistInstanceLimit").value=d.instanceLimit;
  }
  async function loadSettings(){
    if(!$("assistSettingsBox").open)return;
    const account=token;editorRevision=null;$("assistSettingsStatus").textContent="";
    try{const d=await api("/settings/reading-ai");if(account===token && $("assistSettingsBox").open)showSettings(d);}
    catch(e){if(account===token)$("assistSettingsStatus").textContent=e.message;}
  }
  async function saveSettings(){
    if(editorRevision===null)return;
    const account=token,data={revision:editorRevision,enabled:$("assistEnabled").checked,endpoint:$("assistEndpoint").value.trim(),
      model:$("assistModel").value.trim(),allowChapters:$("assistAllowChapters").checked,allowMedia:$("assistAllowMedia").checked,memberLimit:Number($("assistMemberLimit").value),instanceLimit:Number($("assistInstanceLimit").value)};
    if($("assistClearKey").checked)data.key="";
    else if($("assistKey").value)data.key=$("assistKey").value;
    try{
      const d=await api("/settings/reading-ai","PUT",data);
      if(account!==token)return;
      showSettings(d);$("assistSettingsStatus").textContent="模型设置已保存。";await refresh();
    }catch(e){if(account===token)$("assistSettingsStatus").textContent=e.message;}
  }
  function init(){
    $("assistSelection").onclick=()=>open(reading?.noteSelection);
    $("assistAction").onchange=fields;$("assistLanguage").oninput=$("assistQuestion").oninput=clearRequest;
    $("assistForm").onsubmit=e=>{e.preventDefault();send();};
    $("assistSave").onclick=keep;$("assistClose").onclick=close;
    $("assistDialog").addEventListener("close",()=>{if(!$("assistDialog").open)close();});
    $("assistSettingsBox").ontoggle=loadSettings;
    $("assistSettings").onsubmit=e=>{e.preventDefault();action(saveSettings);};
  }
  return {init,refresh,buttons,open,close,reset,appendNote,chapter:(at,entry)=>chapterSummary.open(at,entry)};
})();
