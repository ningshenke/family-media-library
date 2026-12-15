async page=>{
  let stage="fixed publication";
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  async function swipe(start,end,y){
    const touch=(type,x)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});
    await touch("touchStart",start);
    for(let i=1;i<=5;i++)await touch("touchMove",start+(end-start)*i/5);
    await touch("touchEnd");
  }
  try{
    await el("editionClose").click();await idle();await el("back").click();
    await el("books").locator(".book").filter({has:page.getByRole("heading",{name:"潮汐画册",exact:true})}).getByRole("button",{name:"潮汐画册",exact:true}).click();await idle();
    if(!await el("editionDialog").isVisible()){await el("toggleTools").click();await el("openEdition").click();}
    await idle();await el("enterEditionFocus").click();
    await page.waitForFunction(()=>editionView.fixed && editionView.rtl && editionView.sheets.length===1);
    const frame=await el("editionStage").locator("iframe").boundingBox();
    const x=frame.x+frame.width*.2,y=frame.y+Math.min(120,frame.height*.5);
    await swipe(x,x+frame.width*.6,y);
    await page.waitForFunction(()=>editionView.sections.indexOf(editionView.section)===1);await idle();
    await swipe(x+frame.width*.6,x,y);
    await page.waitForFunction(()=>editionView.sections.indexOf(editionView.section)===0);await idle();
    await page.keyboard.press("Escape");await el("editionClose").click();await idle();await el("back").click();
    stage="offline download";
    await el("books").locator(".book").filter({has:page.getByRole("heading",{name:"海港",exact:true})}).getByRole("button",{name:"海港",exact:true}).click();
    await el("toggleTools").click();await el("downloadBook").click();
    await el("withLayout").check();await el("download").click();
    const read=el("books").getByRole("button",{name:"离线阅读",exact:true});
    await read.waitFor();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();
    await read.click();await idle();await el("toggleTools").click();await el("openEdition").click();await idle();
    stage="offline focus";
    await el("enterEditionFocus").click();
    await page.waitForFunction(()=>document.documentElement.dataset.readingFocus==="edition");
    await swipe(310,70,370);
    await page.waitForFunction(()=>editionView.frame.contentWindow.scrollY>0);
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>!document.documentElement.dataset.readingFocus && document.querySelector("#editionTools").offsetHeight);
  }catch(error){throw Error(stage+" "+error.message);}
  finally{await page.context().setOffline(false);}
}
