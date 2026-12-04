"use strict";

// The installed app loads this script into a network-disabled view for one narration session.
window.addEventListener("message",event=>{
  if(event.data!=="storage" || event.source || !event.ports[0])return;
  const port=event.ports[0];
  let expected, cached;
  async function handle({op,scope,input}){
    const {owner,id,tag,gen,corrections}=scope;
    if(!await readerDeviceSession.permitsDownload(owner,tag))throw Error("设备上的登录已更改，请重新打开离线书房");
    const key=[owner,id];
    expected ??= scope.position;
    const result=await transaction(["books","positions","pages"],op==="save"?"readwrite":"readonly",async stores=>{
      const book=await read(stores.books.get(key));
      if(!book || book.gen!==gen || (book.corrections?.revision??0)!==corrections)
        throw Error("下载或个人校订已更改，请重新打开这本书");
      if(op==="time")return {activity:true};
      const pos=await read(stores.positions.get(key));
      if(!pos || pos.conflict || pos.page!==expected.page || pos.offset!==expected.offset)
        throw Error("本机或另一设备的阅读位置已更改，请返回书房核对");
      if(op==="save"){
        if(pos.page!==input.page || pos.offset!==input.offset){
          await read(stores.positions.put({...pos,page:input.page,offset:input.offset,dirty:true,stamp:uid()}));
        }
        return {};
      }
      const page=input.page, index=indexOfPage(book.plan,page);
      if(op!=="passage" || index<0 || index>=book.plan.count)throw Error("此页未下载");
      if(cached?.page!==page){
        const row=await read(stores.pages.get([owner,id,gen,page]));
        if(!row || sha256(row.text)!==row.sha256)throw Error("本机正文校验失败，请重新下载");
        const projection=textProjection(row.text,book.corrections?.items,page);
        cached={page,projection,chars:Array.from(projection.text)};
      }
      const {chars,projection}=cached, until=scope.until;
      const limit=until?.page===page ? Math.min(chars.length,projection.view(until.offset)) : chars.length;
      let start=input.viewOffset;
      while(start<limit && !chars[start].trim())start++;
      if(start>=limit){
        const nextPage=index+1<book.plan.count ? numberAt(book.plan,index+1) : null;
        return {next:nextPage==null || until?.page===page || (until?.page===nextPage && !until.offset)
          ? null : {page:nextPage,viewOffset:0}};
      }
      let end=start;
      while(end<limit && end-start<220){
        if(/[。！？；.!?;\n]/u.test(chars[end++])){
          while(end<limit && end-start<240 && /[。！？.!?」』”’）)"]/u.test(chars[end]))end++;
          break;
        }
      }
      return {text:chars.slice(start,end).join(""),at:{page,offset:projection.source(start)},next:{page,viewOffset:end}};
    });
    if(op==="save")expected=input;
    if(result.activity)await activityMeter.recordNarration(owner,id,input.spans);
    return result;
  }
  port.onmessage=async event=>{
    const command=JSON.parse(event.data);
    try{port.postMessage(JSON.stringify({id:command.id,result:await handle(command)}));}
    catch(error){port.postMessage(JSON.stringify({id:command.id,error:error.message||"无法读取下载"}));}
  };
  port.postMessage('{"ready":true}');
},{once:true});
