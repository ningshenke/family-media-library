async page=>{
  const id=s=>page.locator("#"+s);
  const audio=page.locator("#audioSurface audio");
  const list=id("musicTracks"), menu=id("queueMenu");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const order=async titles=>{
    await idle();
    await page.waitForFunction(expected=>Array.from(document.querySelectorAll("#musicTracks strong"),e=>e.textContent).join(",")===expected,
      titles,{timeout:5000});
  };
  const now=async (title,paused)=>page.waitForFunction(([name,held])=>{
    const a=document.querySelector("#audioSurface audio");
    return a && a.readyState>=2 && a.paused===held && document.querySelector("#audioTrack").textContent===name;
  },[title,paused],{timeout:7000});
  const options=async title=>{
    await list.getByRole("button",{name:"管理曲目 · "+title,exact:true}).click();
    await menu.locator("[data-op=remove]").waitFor({timeout:5000});
  };
  const choose=async (title,op)=>{
    await options(title);
    await menu.locator("[data-op="+op+"]").click();
    await menu.waitFor({state:"hidden",timeout:5000});
    await idle();
  };
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await page.locator('#watchShelfCards [data-kind="music"]').click();
  await now("潮声",false);
  await page.locator("#musicStage [data-pane=tracks]").click();
  await order("潮声,林间,纸船");
  const before=await audio.evaluate(a=>{a.dataset.original="yes";return a.currentTime;});
  await choose("纸船","next");
  await order("潮声,纸船,林间");
  if(!await audio.evaluate((a,t)=>a.dataset.original && !a.paused && a.currentTime>t,before))
    throw Error("Queue edit restarted playback");
  await id("audioToggle").click();
  await now("潮声",true);
  const settled=await audio.evaluate(a=>a.currentTime);
  await choose("潮声","favorite");
  await options("潮声");
  await menu.getByRole("button",{name:"取消收藏"}).waitFor();
  await page.keyboard.press("Escape");
  await menu.waitFor({state:"hidden"});
  await choose("潮声","down");
  await order("纸船,潮声,林间");
  await page.setViewportSize({width:320,height:640});
  await choose("潮声","up");
  await order("潮声,纸船,林间");
  if(!await audio.evaluate((a,t)=>a.dataset.original && a.paused && Math.abs(a.currentTime-t)<.1,settled))
    throw Error("Paused point lost");
  await choose("潮声","remove");
  await order("纸船,林间");
  await now("纸船",true);
  if(!await audio.evaluate(a=>!a.dataset.original && a.currentTime<.25)) throw Error("Paused replacement");
  await id("audioToggle").click();
  await now("纸船",false);
  await page.setViewportSize({width:1280,height:840});
  await choose("纸船","remove");
  await order("林间");
  await now("林间",false);
  await choose("林间","remove");
  await id("audioPlayer").waitFor({state:"hidden"});
  if(await audio.count() || await id("miniPlayer").isVisible() || await list.innerText() || await menu.innerText())
    throw Error("Final item retained");
  if(errors.length) throw Error(errors.join("; "));
  return "queueEditingOK";
}
