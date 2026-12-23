"use strict";

// Loaded only into the service's APK-owned, network-disabled WebView.
window.addEventListener("message",event=>{
  if(event.source || event.data!=="storage" || !event.ports[0])return;
  const port=event.ports[0];
  let plan,expected,byId,music;
  async function handle({op,scope,input}){
    if(!await readerDeviceSession.permitsDownload(scope.owner,scope.tag))throw Error("书房登录已更改");
    if(op==="plan"){
      plan=await mediaStore.audioPlan(scope);
      expected=plan.point;byId=new Map(plan.tracks.map(m=>[m.id,m]));
      const selected=plan.first;
      if(selected.kind==="music" && !selected.library && scope.group!=="hidden"){
        music=await offlineMusic.open(plan.tracks,scope.group || "",Boolean(scope.sequence));
        plan.tracks=music.state().tracks;
      }
      let ms=expected.chapter===selected.id?expected.positionMs:selected.positionMs||0;
      if(expected.chapter===selected.id && (expected.finished || (expected.durationMs>0 && ms>=expected.durationMs)))ms=0;
      return {mode:music?.state().mode || "order",listRevision:music?0:-1,
        nas:Boolean(selected.library),title:selected.collection || selected.title,kind:selected.kind,
        chapters:plan.tracks.map(m=>{
          const pos=plan.byWork?.get(mediaStore.work(m));
          const resumeMs=m.kind==="audiobook" && pos?.chapter===m.id && !mediaStore.finished(pos)?pos.positionMs:0;
          return {id:m.id,title:m.title,artist:m.detail,album:m.collection,size:m.size,
            ...(plan.byWork?{gen:m.generation,book:m.work,resumeMs}:{})};
        }),
        playFrom:{chapter:selected.id,positionMs:ms},
        ratePercent:await readerDeviceSession.readPreference("audioRate:"+scope.owner+":"+scope.kind) || 100};
    }
    if(op==="queue" && music){
      const result=await music.edit(input);
      return {mode:result.mode,order:result.tracks.map(m=>m.id)};
    }
    const m=byId?.get(input.chapter);
    if(op==="rate"){
      await readerDeviceSession.writePreference("audioRate:"+scope.owner+":"+scope.kind,input.percent);return {};
    }
    if(!m)throw Error("此章不在已下载的播放列表中");
    if(op==="guide")return await mediaStore.guide(m) || {};
    if(op==="art")return {art:await mediaStore.artwork(m)};
    if(op==="read" || op==="check"){
      if((plan.byWork || music) && (op==="check" || !input.offset)){
        const group=copyGroups.view(await copyGroups.read(scope.owner),scope.group);
        if(!group.visible(m))throw Error("分组已变化，请重新打开连播列表");
      }
      const bytes=await mediaStore.audioSlice(m,input.offset || 0,op==="read"?input.count:0);
      if(!bytes)return {};
      let binary="";
      for(let at=0;at<bytes.length;at+=8192)binary+=String.fromCharCode(...bytes.subarray(at,at+8192));
      return {bytes:btoa(binary)};
    }
    if(op==="save"){
      if(plan.byWork)expected=plan.byWork.get(mediaStore.work(m));
      if(m.library)expected=plan.byTrack[m.id];
      await mediaStore.checkpoint(m,input.positionMs,input.durationMs,expected,Boolean(input.finished));
      expected={chapter:m.id,positionMs:input.positionMs,durationMs:input.durationMs};
      if(plan.byWork)plan.byWork.set(mediaStore.work(m),expected);
      if(m.library)plan.byTrack[m.id]=expected;
      await readerDeviceSession.writePreference("lastAudio:"+scope.owner,{key:m.key,generation:m.generation});
      return {};
    }
    if(op==="time"){
      await activityMeter.recordDownloaded(scope.owner,m.kind,m.library?"nas/"+m.collectionId:m.work,input.spans);return {};
    }
    throw Error("不支持的离线音频操作");
  }
  port.onmessage=async e=>{
    let id;
    try{const packet=JSON.parse(e.data);id=packet.id;port.postMessage(JSON.stringify({id,result:await handle(packet)}));}
    catch(error){port.postMessage(JSON.stringify({id,error:error.message}));}
  };
  port.postMessage('{"ready":true}');
});
