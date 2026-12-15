async page=>{
  const $=s=>page.locator(s),movie=$("#movie"),range=$(".filmFoot input"),card=$(".filmPreview");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await $(s).first().click({timeout:5000});await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const ready=()=>page.waitForFunction(()=>!document.getElementById("movie").seeking && document.getElementById("movie").readyState>=2);
  const saved=()=>page.evaluate(async()=>{
    await watching.pending;
    return (await api("/videos?id="+watching.id))[0].progress;
  });
  const waitFrame=()=>$(".filmPreview canvas").waitFor({timeout:5000});
  const move=async ratio=>{
    const r=await range.boundingBox();
    await page.mouse.move(r.x+7+(r.width-14)*ratio,r.y+r.height/2,{steps:5});
  };
  // The bright disk in the generated film moves down one pixel per second.
  // Test decoded content, not just a timestamp or the presence of a canvas.
  const sun=()=>$(".filmPreview canvas").evaluate(c=>{
    const pixels=c.getContext("2d").getImageData(0,0,c.width,c.height).data;
    let n=0,top=c.height;
    for(let i=0;i<pixels.length;i+=4)if(pixels[i]>220 && pixels[i+1]>190){
      n++;top=Math.min(top,Math.floor(i/4/c.width));
    }
    // The bottom disappears behind the hills, the upper edge stays visible.
    return n>120?top*360/c.height:-1;
  });
  const fits=async()=>check(await card.evaluate(p=>{
    const r=p.getBoundingClientRect(),host=p.closest(".cinema").getBoundingClientRect();
    const track=p.parentNode.querySelector("input").getBoundingClientRect();
    return r.top>=host.top && r.left>=host.left && r.right<=host.right && r.bottom<=track.top &&
      p.scrollWidth<=p.clientWidth+1;
  }),"preview outside picture or covering slider");
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,x,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#watchShelfCards .mediaResume");await ready();
  await movie.evaluate(v=>{v.pause();v.currentTime=8;});await ready();
  await click("#watchOptions");await $("#videoSubtitles select").selectOption({index:1});
  await click('[data-film="close"]');
  await movie.evaluate(v=>{v.seeks=0;v.addEventListener("seeking",()=>v.seeks++);});
  const before=await saved();
  await move(.1);await page.mouse.down();await waitFrame();await fits();
  const early=await sun();
  await move(.5);await move(.93);await waitFrame();await fits();
  await page.waitForFunction(()=>{
    const c=document.querySelector(".filmPreview canvas");
    // The late frame no longer has sun above the ridge at this height.
    const data=c.getContext("2d").getImageData(0,0,c.width,60).data;
    return !c.hidden && !data.some((v,i)=>i%4===0 && v>220 && data[i+1]>190);
  },null,{timeout:3500});
  const late=await sun();
  check(early>60 && early<69 && late>100 && late<109,"wrong movie frame "+early+" / "+late);
  // A continuous sweep should show sampled images between decodes.
  const bar=await range.boundingBox();
  await page.evaluate(()=>{
    const canvas=document.querySelector(".filmPreview canvas");
    window.samples={total:0,visible:0};
    function tick(){
      if(!window.samples)return;
      window.samples.total++;
      if(!canvas.hidden)window.samples.visible++;
      requestAnimationFrame(tick);
    }
    tick();
  });
  await page.mouse.move(bar.x+bar.width*.18,bar.y+bar.height/2,{steps:80});
  const samples=await page.evaluate(()=>{const s=window.samples;delete window.samples;return s;});
  check(samples.total>10 && samples.visible>samples.total*.5,"missing frames in continuous sweep "+JSON.stringify(samples));
  check(await movie.evaluate(v=>!v.seeks && v.paused && Math.abs(v.currentTime-8)<.01),"preview moved player");
  await page.keyboard.press("Escape");await page.mouse.up();
  check(await card.isHidden() && (await saved()).revision===before.revision,"escape wrote progress");
  // Simulate a two-hour duration only for the scale calculation. A
  // quarter-width nudge must add 15 seconds and fit the narrow overlay.
  await movie.evaluate(v=>Object.defineProperty(v,"duration",{configurable:true,value:7200}));
  await move(.5);await page.mouse.down();
  await page.mouse.move(bar.x+bar.width*.5,bar.y-64);
  await page.mouse.move(bar.x+bar.width*.5+(bar.width-14)/4,bar.y-64);
  check(await card.locator("strong").innerText()==="1:00:15.0","long movie scale");
  await fits();await page.keyboard.press("Escape");await page.mouse.up();
  await movie.evaluate(v=>{delete v.duration;});
  check((await saved()).revision===before.revision,"long movie cancel");
  await page.setViewportSize({width:844,height:390});
  await click('[data-film="full"]');await $("#screen.filmFull").waitFor();
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const r=await range.boundingBox(),y=r.y+r.height/2;
  // Lifting starts at the last preview. Moving a quarter of the bar
  // then nudges a 48-second clip by 2.4 seconds instead of 12.
  const mid=r.x+r.width/2, quarter=(r.width-14)/4;
  await touch("touchStart",mid,y);await waitFrame();
  check(await card.locator("b").innerText()==="上滑精调","missing gesture hint");
  await touch("touchMove",mid,y-64);
  check(await card.locator("strong").innerText()==="0:24.0","entering fine mode jumped");
  await touch("touchMove",mid+quarter,y-64);
  await page.waitForFunction(()=>document.querySelector(".filmPreview strong").textContent==="0:26.4",null,{timeout:2500});
  check(await card.locator("b").innerText()==="精调" && await range.inputValue()==="26.4","fine seek preview");
  await fits();await touch("touchCancel");
  check(await card.isHidden() && (await saved()).revision===before.revision &&
    await movie.evaluate(v=>!v.seeks && Math.abs(v.currentTime-8)<.01),"fine cancel changed player or progress");
  await touch("touchStart",r.x+40,y);await touch("touchMove",r.x+r.width*.83,y);
  await waitFrame();await fits();await touch("touchCancel");
  check(await card.isHidden() && (await saved()).revision===before.revision,"interrupted slider wrote progress");
  await touch("touchStart",80,112);await touch("touchMove",300,112);
  await waitFrame();await fits();
  check(await page.evaluate(()=>cinema.back()),"Android Back did not handle active preview");
  await touch("touchEnd");
  check(await $("#screen.filmFull").isVisible() && await card.isHidden() &&
    await movie.evaluate(v=>!v.seeks),"Back left fullscreen or changed position");
  await touch("touchStart",80,108);await touch("touchMove",502,108);await waitFrame();
  check(await card.locator("strong").innerText()==="0:32" && await card.locator("span").innerText()==="+0:24","touch target");
  await touch("touchEnd");await ready();
  const after=await saved();
  check(after.positionMs===32000 && after.revision===before.revision+1 &&
    await movie.evaluate(v=>v.seeks===1 && v.paused),"expected one exact commit");
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:false});
  // Failure of the second decoder must not take down or replace the player.
  await page.route("**/api/v1/play/video/*",route=>route.abort("failed"));
  await move(.22);await page.mouse.down();await move(.5);await page.waitForTimeout(480);
  check(await card.isVisible() && await card.locator("canvas").isHidden() &&
    await card.locator("strong").innerText()==="0:24","missing time-only fallback");
  await page.mouse.move(mid,y-65);await page.mouse.move(mid-quarter,y-65);
  check(await card.locator("strong").innerText()==="0:21.6","fine seek without decoder");
  await fits();await page.mouse.up();await ready();
  const fine=await saved();
  check(fine.positionMs===21600 && fine.revision===after.revision+1 &&
    await movie.evaluate(v=>v.seeks===2 && !v.error && v.paused),"failed preview blocked precise seeking");
  await page.unroute("**/api/v1/play/video/*");
  await click('[data-film="full"]');await click("#backVideo");
  check(!await card.count() && !errors.length,errors.join(", "));
  return {previewOK:true};
}
