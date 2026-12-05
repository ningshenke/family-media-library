// Run on the dedicated emulator in the installed APK's network-disabled old-origin document.
const {run} = require("./webview_session.cjs");
run(async ({evaluate}) => {
  const result = await evaluate(`(async()=>{
    const who="fixture-playback/"+uid();
    const media=Array.from({length:23},(_,i)=>{
      const id=String(i).padStart(2,"0");
      return {id,work:id,kind:"video",title:"测试影片"+id,progress:{chapter:id,revision:0,positionMs:0,durationMs:10000}};
    });
    const jobs=await mediaStore.schedule(who,media,false);
    for (const job of jobs) await mediaStore.checkpoint(job,1000,10000);
    await mediaStore.remove(jobs[1]); // An offline edit can outlive the cached original.
    const first=await movedMedia("mediaList",who,{});
    const second=await movedMedia("mediaList",who,{after:first.after});
    const keys=[...first.items,...second.items].map(i=>i.key);
    if (first.items.length!==20 || second.items.length!==3 || second.after || new Set(keys).size!==23)
      throw Error("播放记录分页错误");
    const draft=await movedMedia("mediaPoint",who,{key:jobs[0].key});
    await mediaStore.checkpoint(jobs[0],5500,10000);
    let blocked=false;
    try {await mediaStore.acknowledge({...draft,owner:who},{...media[0].progress,revision:1},"saved",true);}
    catch(e){blocked=e.message.includes("已变化");}
    const current=await mediaStore.point(who,draft.key);
    if (!blocked || !current.dirty || current.positionMs!==5500 || current.revision!==0) throw Error("本机新位置丢失");
    const removed=await movedMedia("mediaPoint",who,{key:jobs[1].key});
    await movedMedia("mediaFinish",who,{...removed,remote:{...media[1].progress,revision:1}});
    if ((await mediaStore.point(who,removed.key)).dirty) throw Error("已移除文件的进度仍未确认");
    return true;
  })()`);
  if (result!==true) throw Error("Playback storage fixture incomplete");
  console.log("PASS paged dirty positions, removed local byte copy, concurrent device checkpoint survived acknowledgement");
},{openVideos:false,login:false,installedRecovery:true}).catch(e=>{console.error(e.message);process.exitCode=1});
