async page=>{
  const base=new URL(page.url()).origin;
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async loc=>{await idle();await loc.click();await idle();};
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const tone=(selector,index)=>page.waitForFunction(([selector,index])=>{
    const img=document.querySelector(selector);
    if(!img?.naturalWidth)return false;
    const ctx=document.createElement("canvas").getContext("2d");
    ctx.drawImage(img,0,0);
    const rgb=Array.from(ctx.getImageData(12,12,1,1).data.slice(0,3));
    return [1,2,0][rgb.indexOf(Math.max(...rgb))]===index;
  },[selector,index],{timeout:7000});
  const plays=name=>page.waitForFunction(name=>{
    const audio=document.querySelector("#audioSurface audio");
    return audio && !audio.paused && audio.currentTime>.05 && document.getElementById("miniTitle").textContent===name;
  },name,{timeout:8000});
  let stage="search";
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await el("familyQuery").fill("Twilight");await el("familyQuery").press("Enter");
    await tone("#familyGroups .hitCover img",1);
    await click(el("familyGroups").getByRole("button",{name:"02 Twilight",exact:true}));
    stage="playing";
    await plays("02 Twilight");await tone("#audioPlayer .musicCover img",1);
    await click(el("audioClose"));await tone("#miniPlayer .soundBadge img",1);
    check((await el("miniDetail").innerText()).includes("2/3"),"queue number");
    check((await el("miniExpand").getAttribute("aria-label")).includes("队列 2/3"),"missing accessible position");
    await click(el("miniNext"));await plays("03 Night");
    check(!await page.locator("#miniPlayer img, #audioPlayer .musicCover img").count(),"old cover");
    await click(el("miniPrev"));await plays("02 Twilight");await tone("#miniPlayer img",1);
    await click(el("miniPrev"));await plays("01 Dawn");await tone("#miniPlayer img",0);
    await click(el("miniStop"));
    check(!await page.locator("#miniPlayer img").count(),"retained on stop");
    stage="offline";
    await page.goto(base+"/offline/");await idle();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await click(el("mediaOpen"));await click(el("mediaSearch").getByRole("button"));
    await el("mediaMatches").getByRole("checkbox",{name:/^02 Twilight/}).check();
    await click(el("mediaDownload"));
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"),null,{timeout:16000});
    await click(el("mediaBack"));await page.context().setOffline(true);await page.reload();
    await tone(".mediaArt img",1);
    await click(el("mediaOpen"));await click(el("mediaSaved").getByRole("button",{name:"离线播放"}));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>.1,null,{timeout:8000});
    await tone("#mediaNow img",1);
    return {embeddedOK:true};
  }catch(e){throw Error(stage+" "+e.message);}
}
