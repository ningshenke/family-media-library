async page=>{
  page.setDefaultTimeout(7200);
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click();await idle();};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const tab=name=>page.locator('#musicStage [data-pane="'+name+'"]');
  const audio=page.locator("#audioSurface audio");
  const screen=name=>page.screenshot({path:FIXTURE_DIRECTORY+"/player"+name+".png"});
  const track=title=>page.waitForFunction(t=>{
    const a=document.querySelector("#audioSurface audio");
    return !a?.paused && a?.currentTime>0 && a?.getAttribute("aria-label")===t;
  },title);
  const star=on=>page.waitForFunction(on=>document.querySelector("#songStar").getAttribute("aria-pressed")===String(on),on);
  const songs=()=>page.locator("#musicTracks .queueEntry:visible strong").allTextContents();
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="open";
  try{
    await page.setViewportSize({width:1280,height:850});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await click(page.locator('#watchShelfCards [data-kind="music"]'));
    await track("潮声");await click(el("audioToggle"));
    const at=await audio.evaluate(a=>{a.dataset.keep="yes";return a.currentTime;});
    await el("musicWords").locator("[aria-current]").waitFor();
    await page.locator(".musicCover img").waitFor();
    await star(false);
    await screen("Desktop");
    stage="favorite";
    await click(el("songStar"));await star(true);
    check(await audio.evaluate((a,at)=>a.paused && Math.abs(a.currentTime-at)<.1 && a.dataset.keep==="yes",at),"favorite disturbed audio");
    await click(el("musicForward"));
    await page.waitForFunction(at=>Math.abs(document.querySelector("#audioSurface audio").currentTime-at-15)<.25,at);
    await click(el("musicBack"));
    await page.waitForFunction(at=>Math.abs(document.querySelector("#audioSurface audio").currentTime-at)<.25,at);
    stage="fit";
    for(const [width,height] of [[320,568],[360,740],[430,932],[667,760],[860,760],[1366,768],[390,844]]){
      await page.setViewportSize({width,height});
      for(const name of ["words","tracks"]){
        await click(tab(name));
        const layout=await el("audioPlayer").evaluate(p=>{
          const box=n=>document.getElementById(n).getBoundingClientRect();
          return {width:p.clientWidth,content:p.scrollWidth,play:box("audioToggle").bottom,top:p.scrollTop,
            row:box("queuePane").height,query:box("queueQuery").width,overflow:p.scrollHeight-p.clientHeight};
        });
        check(layout.content<=layout.width+1 && layout.play<=height+1 && (name!=="tracks" || layout.query>70),
          "layout "+width+" "+name+" "+JSON.stringify(layout));
      }
    }
    await el("queueFeedback").waitFor({state:"hidden"});
    await screen("Queue");
    await click(tab("sleeve"));await screen("Cover");
    await click(tab("words"));await screen("Words");
    stage="queue";
    await click(tab("tracks"));await el("queueQuery").fill("清晨");
    check((await songs()).join(",")==="林间,山雀","album filter");
    await el("queueQuery").fill("０３");
    check((await songs()).join(",")==="纸船","number filter");
    await el("queueQuery").fill("未找到");await el("queueEmpty").waitFor();
    await click(el("queueLocate"));
    check((await songs()).length===5 && await audio.evaluate(a=>a.paused && a.dataset.keep==="yes"),"queue locate changed playback");
    stage="playlist";
    await click(el("songAdd"));
    await el("newSongList").fill("晚间");
    await audio.evaluate(async a=>{a.currentTime=a.duration-.5;await a.play();});
    await track("林间");await star(true);
    check((await el("addSongName").textContent())==="潮声","playlist target changed");
    await click(el("saveSongList"));await el("songDialog").waitFor({state:"hidden"});
    await audio.evaluate(a=>a.dataset.keep="yes");
    await click(el("songStar"));await star(false);
    check(await audio.evaluate(a=>!a.paused && a.dataset.keep==="yes"),"unfavorite restarted");
    await click(el("audioPrev"));await track("潮声");await star(true);
    await click(el("audioClose"));await click(el("miniExpand"));await star(true);
    await click(tab("tracks"));await el("queueQuery").fill("山雀");
    await click(page.locator("#musicTracks .queueEntry:visible [type=button]").first());await track("山雀");
    check((await el("musicOrder").innerText()).includes("4 / 5"),"filtered index replaced queue");
    await star(false);await click(el("audioStop"));
    check(!await el("audioPlayer").isVisible() && !await el("queueQuery").inputValue(),"residual filter");
    check(!errors.length,errors.join(","));
    return {playerActionsOK:true};
  }catch(e){
    await screen("Failure");
    throw Error(stage+" "+e.message+" "+errors.join(","));
  }
}
