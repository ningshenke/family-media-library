"use strict";

const chapterSummary=(()=>{
  let active=null;

  function close(){
    const ctx=active;
    active=null;ctx?.request?.abort();ctx?.preview?.abort();
    if($("chapterSummaryDialog").open)$("chapterSummaryDialog").close();
    for(const id of ["summaryQuote","summaryAnswer","summaryMessage","summaryTarget","summaryScope"])$(id).textContent="";
  }
  function live(ctx){return active===ctx && ctx.state===reading && ctx.account===token;}
  function apiPath(ctx){return "/books/"+encodeURIComponent(ctx.state.book.id)+"/chapter-summary";}
  function query(ctx,part){
    const params=new URLSearchParams(ctx.head);
    if(ctx.plan){params.set("id",ctx.plan.id);params.set("part",String(part));}
    return apiPath(ctx)+"?"+params;
  }
  function displayPart(ctx,data){
    ctx.part=data.part;
    $("summaryQuote").textContent=data.passage;
    $("summaryPart").textContent="原文第 "+(ctx.part+1)+" / "+ctx.plan.parts+" 段";
    $("summaryPrev").disabled=ctx.part===0;
    $("summaryNext").disabled=ctx.part+1>=ctx.plan.parts;
    $("summaryPaging").hidden=ctx.plan.parts===1;
  }
  function buttons(ctx){
    $("summarySubmit").disabled=Boolean(ctx.request || ctx.answer);
    $("summaryStop").hidden=!ctx.request;
    $("summarySave").hidden=!ctx.answer;
  }
  function finish(ctx,answer){
    ctx.answer=answer;$("summaryAnswer").textContent=answer;buttons(ctx);
  }
  async function open(at,published){
    const state=reading;
    if(!state)return;
    const current=published ?? currentChapter(state,at?.page??state.page,at?.offset??state.offset);
    if(!current){notice("当前位置没有可总结的文字章节。",true);return;}
    close();
    const ctx={state,account:token,head:{page:current.page,offset:current.offset||0,layout:state.txtLayout?.revision||0},done:0};
    if(Number.isInteger(current.publicationEntry))ctx.head.publicationEntry=current.publicationEntry;
    active=ctx;
    try{
      const data=await api(query(ctx,0));
      if(!live(ctx))return;
      ctx.plan=data.chapter;ctx.service=data.service;
      $("summaryHeading").textContent="总结 · "+ctx.plan.title;
      $("summaryTarget").textContent="发送至 "+ctx.service.origin+" · 模型 "+ctx.service.model;
      const p=ctx.plan;
      $("summaryScope").textContent=(ctx.head.publicationEntry===undefined?"文字目录":"出版目录")+"《"+p.title+"》，第 "+(p.start.page+1)+" 至 "+(p.end.page+1)+" 页，共 "+p.characters+" 字。"+
        (p.parts===1?"本章原文会一次发送。":"原文分 "+p.parts+" 段发送，再把各段摘要交给同一模型合并。最多 "+p.calls+" 次模型请求，已有回答可复用。");
      ctx.steps=[];
      for(let level=0;level<p.layers.length;level++){
        for(let index=0;index<p.layers[level];index++){
          if(level && p.layers[level-1]-index*4===1)continue;
          ctx.steps.push({level,index});
        }
      }
      displayPart(ctx,data);buttons(ctx);
      $("summaryOriginal").open=true;
      $("chapterSummaryDialog").showModal();
      if(data.saved){finish(ctx,data.saved);$("summaryMessage").textContent="已取回你保存于书房的章节总结。";}
    }catch(e){if(live(ctx)){close();notice(e.message,true);}}
  }
  async function inspect(delta){
    const ctx=active;if(!ctx?.plan)return;
    const part=ctx.part+delta;
    if(part<0 || part>=ctx.plan.parts)return;
    ctx.preview?.abort();
    const request=new AbortController();ctx.preview=request;
    try{
      const data=await api(query(ctx,part),"GET",undefined,request.signal);
      if(!live(ctx) || request.signal.aborted)return;
      if(data.service.revision!==ctx.service.revision)throw Error("模型服务已更改，请关闭后重新预览本章。");
      displayPart(ctx,data);
    }catch(e){if(live(ctx) && !request.signal.aborted)$("summaryMessage").textContent=e.message;}
  }
  async function send(){
    const ctx=active;
    if(!ctx?.plan || ctx.request || ctx.answer)return;
    const request=new AbortController();ctx.request=request;ctx.stopping=false;buttons(ctx);
    try{
      while(ctx.done<ctx.steps.length && live(ctx) && !request.signal.aborted){
        const step=ctx.steps[ctx.done];
        $("summaryMessage").textContent=(step.level?"正在合并摘要":"正在总结原文")+" · "+(ctx.done+1)+" / "+ctx.steps.length;
        const reply=await api(apiPath(ctx),"POST",{...ctx.head,id:ctx.plan.id,revision:ctx.service.revision,...step},request.signal);
        if(!live(ctx) || request.signal.aborted)return;
        ctx.done++;
        if(ctx.stopping && ctx.done<ctx.steps.length){$("summaryMessage").textContent="已停止后续发送。已完成 "+ctx.done+" / "+ctx.steps.length+" 步，可以继续。";break;}
        if(ctx.done===ctx.steps.length){
          finish(ctx,reply.answer);$("summaryMessage").textContent="全章总结已完成。";
        }
      }
    }catch(e){
      if(live(ctx) && !request.signal.aborted)$("summaryMessage").textContent=e.message+" 已完成 "+ctx.done+" / "+ctx.steps.length+" 步。";
    }finally{
      if(live(ctx) && ctx.request===request){ctx.request=null;buttons(ctx);}
    }
  }
  function stop(){
    const ctx=active;if(!ctx?.request)return;
    ctx.stopping=true;$("summaryStop").hidden=true;
    $("summaryMessage").textContent="正在等待已发出的回答，后续内容将暂停发送。";
  }
  async function save(){
    const ctx=active;if(!ctx?.answer)return;
    const anchor={...ctx.plan.anchor,book:ctx.state.book.id};
    await readingAssist.appendNote(anchor,"章节总结 · "+ctx.plan.title+"\n"+ctx.answer,()=>live(ctx),close,$("summaryMessage"));
  }
  function init(){
    $("summaryChapter").onclick=()=>open();
    $("summaryPrev").onclick=()=>inspect(-1);$("summaryNext").onclick=()=>inspect(1);
    $("summarySubmit").onclick=send;$("summaryStop").onclick=stop;
    $("summarySave").onclick=save;$("summaryClose").onclick=close;
    $("chapterSummaryDialog").addEventListener("close",()=>{if(!$("chapterSummaryDialog").open)close();});
  }
  return {init,open,close};
})();
