async page=>{
  const el=name=>page.locator("#"+name);
  const check=(value,why)=>{if(!value)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,...points)=>cdp.send("Input.dispatchTouchEvent",{
    type:"touch"+type,touchPoints:points.map(([x,y],id)=>({x,y,id}))
  });
  const tap=async(x,y)=>{await touch("Start",[x,y]);await touch("End");};
  const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  const frame=()=>el("stripView").evaluate(v=>{
    const box=v.getBoundingClientRect();
    const node=Array.from(v.firstElementChild.children).find(n=>n.getBoundingClientRect().bottom>box.top+1);
    const r=node.getBoundingClientRect();
    return {w:r.width,h:r.height,x:(v.clientWidth/2-r.left)/r.width,y:(box.top-r.top)/r.height,
      left:r.left,top:r.top,issue:+node.dataset.issue,page:+node.dataset.page};
  });
  const near=(a,b)=>Math.abs(a-b)<.004;
  const open=async()=>{
    await page.locator('[data-view="library"]').first().click();
    await page.locator("#books .seriesVolume .issuePicker").first().click();
    await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
    await page.locator('.issueTiles [data-number="1"]').click();
    await page.locator('#stripPages [data-issue="1"][data-page="1"]').waitFor({timeout:5000});
    await tick();
  };
  await page.setViewportSize({width:390,height:844});
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();await open();
  const start=await frame();
  check(near(start.y,.22),"initial "+JSON.stringify(start));
  await touch("Start",[200,298],[300,298]);
  for(const dx of [60,80,100])await touch("Move",[250-dx,298],[250+dx,298]);
  await touch("End");await tick();
  const zoom=await frame();
  check(near(zoom.w/start.w,2),"pinch "+JSON.stringify(zoom));
  check(near((250-zoom.left)/zoom.w,(250-start.left)/start.w) &&
    near((298-zoom.top)/zoom.h,(298-start.top)/start.h),"pinch lost focus");
  check(await page.evaluate(()=>visualViewport.scale===1),"outer viewport scaled");
  await touch("Start",[250,410]);
  for(const x of [230,210,190,175,160])await touch("Move",[x,410]);
  await page.waitForTimeout(170);
  await touch("End");
  await page.waitForTimeout(500);
  const pan=await frame();
  check(pan.x>zoom.x+.04 && near(pan.y,zoom.y),"pan "+JSON.stringify(pan));
  check(await el("stripBack").isVisible(),"pinch or pan hid controls");
  const limit=await page.evaluate(()=>54*parseFloat(getComputedStyle(document.documentElement).fontSize));
  for(const [width,height] of [[844,390],[320,568],[390,844]]){
    await page.setViewportSize({width,height});await tick();
    const rotated=await frame();
    check(near(rotated.x,pan.x) && near(rotated.y,pan.y) && near(rotated.w/Math.min(width,limit),2),
      "rotation "+JSON.stringify({pan,rotated}));
    check(await el("strip").evaluate(d=>["header","footer"].every(k=>d.querySelector(k).scrollWidth<=d.clientWidth)),
      "toolbar overflow at "+width);
  }
  await el("stripBack").click();
  await el("collection").waitFor();
  await page.reload();
  await open();
  const resumed=await frame();
  check(near(resumed.w/start.w,2) && near(resumed.x,pan.x) && near(resumed.y,pan.y),
    "resume "+JSON.stringify({pan,resumed}));
  const before=await page.evaluate(async()=>{
    const path="/books/"+(await api("/comic-series"))[0].chapters[1].book;
    return {path,revision:(await api(path)).revision};
  });
  await el("stripView").evaluate(v=>v.scrollLeft=22);
  await tick();await el("stripBack").click();await el("collection").waitFor();
  const after=await page.evaluate(async info=>{
    const state=await api(info.path);
    if (state.revision===info.revision) await api(info.path+"/progress","PUT",{
      revision:state.revision,page:0,offset:0,imageY:2400
    });
    return state.revision;
  },before);
  check(before.revision===after,"sideways pan wrote a server revision");
  await page.reload();await open();
  const updated=await frame();
  check(near(updated.w,start.w) && near(updated.y,.24),"stale crop overrode progress");
  await tap(245,330);await tap(245,330);await page.waitForTimeout(380);
  check(near((await frame()).w/start.w,2),"double tap in");
  await tap(245,330);await tap(245,330);await page.waitForTimeout(380);
  check(near((await frame()).w,start.w) && await el("stripBack").isVisible(),"double tap fit");
  await tap(245,330);await tap(245,330);await page.waitForTimeout(380);
  check(near((await frame()).w/start.w,2) && await el("stripBack").isVisible(),"double tap zoom");
  await tap(175,260);await el("stripBack").waitFor({state:"hidden",timeout:1000});
  await tap(175,260);await el("stripBack").waitFor({timeout:1000});
  await el("stripZoom").click();await el("stripFit").click();await tick();
  const startMouse=await frame();
  await page.mouse.dblclick(200,328);await page.waitForTimeout(400);
  check(near((await frame()).w/start.w,2) && await el("stripBack").isVisible(),"mouse double click toggled tools");
  await page.mouse.dblclick(200,328);await tick();
  check(near((await frame()).w,start.w),"mouse double click did not restore width");
  await page.mouse.click(200,328);await el("stripBack").waitFor({state:"hidden",timeout:1500});
  await page.keyboard.press("Escape");
  await el("stripBack").waitFor({timeout:1600});
  const endMouse=await frame();
  check(startMouse.page===endMouse.page && near(startMouse.y,endMouse.y),"lost strip anchor on Escape");
  const jump=async n=>{
    const node=page.locator('#stripPages [data-issue="1"][data-page="'+n+'"]');
    await node.waitFor({timeout:5000});
    await node.evaluate(n=>{
      const v=document.getElementById("stripView");
      v.scrollTop+=n.getBoundingClientRect().top-v.getBoundingClientRect().top+100;
    });
    await tick();
  };
  await jump(2);await jump(3);
  const pdf=page.locator('#stripPages canvas[data-issue="2"][data-page="1"]');
  await pdf.waitFor({timeout:5000});
  await pdf.evaluate(n=>{
    const v=document.getElementById("stripView"),r=n.getBoundingClientRect();
    v.scrollTop+=r.top-v.getBoundingClientRect().top+r.height*.2;
  });
  await tick();
  const old=await pdf.evaluate(n=>n.width);
  await el("stripZoom").click();await el("stripPlus").click();
  await page.waitForFunction(w=>document.querySelector('#stripPages canvas[data-issue="2"]').width>w,old,{timeout:3500});
  await page.keyboard.press("Escape");
  check(await el("stripBack").isVisible() && !await el("stripPlus").isVisible(),"escape closed reader");
  const cross=await frame();
  check(cross.issue===2 && cross.page===1 && near(cross.y,.2),"PDF "+JSON.stringify(cross));
  await page.keyboard.press("0");await tick();
  check(near((await frame()).w,start.w),"keyboard fit");
  const edge=await el("stripView").boundingBox();
  await page.mouse.move(240,edge.y+2);
  await page.keyboard.down("Control");await page.mouse.wheel(0,-100);await page.keyboard.up("Control");
  await page.waitForFunction(()=>document.getElementById("stripZoom").textContent!=="100%",null,{timeout:2000});
  check((await frame()).w>start.w && await page.evaluate(()=>visualViewport.scale===1),"wheel changed outer viewport");
  await page.keyboard.press("0");await tick();
  await page.keyboard.press("=");await tick();
  check(near((await frame()).w/start.w,1.25),"keyboard zoom");
  await page.mouse.move(300,300);await page.mouse.down();await page.mouse.move(240,300,{steps:5});await page.mouse.up();await tick();
  check((await frame()).x>.55 && await el("stripBack").isVisible(),"drag toggled controls");
  await el("stripBack").click();await el("collection").waitFor();
  await page.locator("#books .seriesVolume .issuePicker").first().click();
  await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
  await page.locator('.issueTiles [data-number="3"]').click();
  const directory=page.locator('#stripPages img[data-issue="3"][data-page="1"]');
  await directory.waitFor({timeout:5000});await tick();
  await el("stripZoom").click();
  for(let i=0;i<8;i++){
    await el("stripPlus").click();await tick();
    check(await el("stripIssue").evaluate(n=>n.value==="3"),"crept into previous issue");
  }
  check(await el("stripPlus").isDisabled() && near((await frame()).w/start.w,3),"directory limit");
  await el("stripFit").click();await el("stripBack").click();await el("collection").waitFor();
  check(!errors.length,errors.join(", "));
  return "zoomOK";
}
