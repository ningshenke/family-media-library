const {run}=require("./webview_session.cjs");
const {execFileSync}=require("node:child_process");
const [, , , , adb,serial,mode]=process.argv;
const key=(...args)=>execFileSync(adb,["-s",serial,"shell",...args]);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
run(async({evaluate,until,credentials,wait})=>{
  if(mode==="download"){
    await evaluate('location.href="/offline/?book="+encodeURIComponent('+JSON.stringify(credentials.book)+')');
    await until('document.querySelector("#choose")?.hidden===false && !document.body.hasAttribute("aria-busy")',"download selection");
    await evaluate('document.querySelector("#download").click()');
    await until('document.querySelector("#books")?.textContent.includes("离线阅读")',"stored book");
    return;
  }
  await until('document.querySelector("#books")?.textContent.includes("离线阅读") && !document.body.hasAttribute("aria-busy")',"offline shelf");
  const id=JSON.stringify(credentials.book);
  const position=()=>evaluate('(async()=>{const p=await one("positions",owner,'+id+');return [p.page,p.offset,!!p.dirty,!!p.conflict]})()');
  if(mode==="sync" || mode==="conflict"){
    if(await evaluate('!document.querySelector("#reader").hidden')){
      await evaluate('document.querySelector("#back").click()');
      await until('!document.querySelector("#shelf").hidden && !document.body.hasAttribute("aria-busy")',"sync from shelf");
    }
    await evaluate('document.querySelector("#sync").click()');
    if(mode==="conflict"){
      await until('document.getElementById("books").textContent.includes("处理冲突")',"offline conflict displayed");
      const p=await position();
      if(!p[2] || !p[3])throw Error("Expected both positions to be retained");
      await evaluate('[...document.querySelectorAll("#books button")].find(b=>b.textContent.includes("处理冲突")).click()');
      await until('!document.getElementById("resolve").hidden && !document.body.hasAttribute("aria-busy")',"compare positions");
      await evaluate('[...document.querySelectorAll("#conflicts button")].find(b=>b.textContent==="使用本机位置").click()');
      await until('!document.body.hasAttribute("aria-busy") && !document.getElementById("conflicts").textContent.includes("使用本机位置")',"keep local sentence");
      return;
    }
    await until('document.querySelector("#message").textContent.includes("已与服务器同步")',"sync completed");
    if((await position())[2])throw Error("Position still pending");
    return;
  }
  await evaluate('[...document.querySelectorAll("#books button")].find(b=>b.textContent==="离线阅读").click()');
  await until('document.querySelector("#reader").hidden===false && !document.body.hasAttribute("aria-busy")',"downloaded text");
  if(mode==="recover"){
    const [page,offset,dirty]=await position();
    if(!dirty || offset<1 || !await evaluate('activePage.number==='+page+' && offlineOffset==='+offset+' && document.querySelector("#text").textContent.includes("行舟")'))throw Error("Cold recovery differs from stored position");
    console.log(JSON.stringify({page,offset}));return;
  }
  await until('document.querySelector("#downloadSpeech").hidden===false',"device voices");
  await evaluate('document.querySelector("#downloadSpeech").open=true');
  await until('Array.from(document.querySelector("#downloadVoice").options).some(v=>/cmn|zh-CN/i.test(v.text))',"downloaded Chinese voice");
  await evaluate('{const v=document.querySelector("#downloadVoice");v.value=Array.from(v.options).find(o=>/cmn|zh-CN/i.test(o.text)).value;v.dispatchEvent(new Event("change"));document.querySelector("#downloadSpeak").click()}');
  await until('document.hidden',"native player");
  key("input","keyevent","KEYCODE_SLEEP");
  const first=await wait(async()=>{const p=await position();return p[1]>0 && p;},"locked playback progressing");
  await wait(async()=>{const p=await position();return p[1]>first[1] && p;},"next sentence while locked");
  key("cmd","media_session","dispatch","pause");await sleep(650);
  const paused=await position();await sleep(3500);
  if(JSON.stringify(await position())!==JSON.stringify(paused))throw Error("Pause changed offline position");
  key("cmd","media_session","dispatch","play");
  await wait(async()=>{const p=await position();return p[1]>paused[1] && p;},"system resume");
  console.log("PASS offline position advanced while locked, paused and resumed");
},{openVideos:false,login:mode==="download",path:mode==="download"?"/":"/offline/"}).catch(e=>{console.error(e.message);process.exitCode=1});
