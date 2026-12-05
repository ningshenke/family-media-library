const {run} = require("./webview_session.cjs");
run(async({evaluate})=>{
  const checked=await evaluate(`(async()=>{
    const owner="fixture-transfer/"+uid(), id=uid(), key="music/"+id;
    const file={id,kind:"music",work:id,title:"测试音轨",progress:{revision:0,positionMs:0,durationMs:0,chapter:null}};
    const start={owner,key,file,compatible:false,head:{size:16,type:"audio/wav",etag:'"v1"'}};
    const target=await receiveTransfer("transferBegin",start);
    const part={owner,key,generation:target.generation,offset:0,data:btoa("test"),count:4};
    await receiveTransfer("transferAppend",part);
    async function refused(op,input) {
      try {await receiveTransfer(op,input);return false;} catch {return true;}
    }
    if(!await refused("transferAppend",part) || !await refused("transferBegin",{...start,head:{...start.head,etag:'"v2"'}}))
      return "stale offset or incompatible destination accepted";
    const row=await mediaStore.item(owner,key);
    const exact=await readTransfer("partialRead",owner,{key,generation:row.generation,offset:1,count:3});
    if(row.bytes!==4 || atob(exact.data)!=="est")return "prefix changed";
    await mediaStore.remove(row);
    await receiveTransfer("transferBegin",start);
    if(!await refused("transferAppend",part) || (await mediaStore.item(owner,key)).bytes!==0)return "replaced task overwritten";
    return true;
  })()`);
  if(checked!==true)throw Error(String(checked));
  console.log("PASS competing offset, version mismatch and replaced task preserve the destination; cached subrange matches");
},{openVideos:false,login:false,installedRecovery:true}).catch(e=>{console.error(e.message);process.exitCode=1});
