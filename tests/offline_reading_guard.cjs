async page=>{
  const base=new URL(page.url()).origin,context=page.context();
  const errors=[],check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=win=>win.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async (win,selector)=>{
    await idle(win);await (typeof selector==="string"?win.locator(selector):selector).click();await idle(win);
  };
  const watch=win=>{win.on("pageerror",e=>errors.push(e.message));win.setDefaultTimeout(8000);};
  watch(page);
  await page.locator("#name").fill("sample");await page.locator("#password").fill(FIXTURE_PASSWORD);
  await click(page,"#enter");await page.locator("#collection").waitFor();
  await page.goto(base+"/offline/");await page.locator("#catalog:enabled").waitFor();
  await click(page,"#catalog");
  const id=await page.locator("#catalogBook option").filter({hasText:"江岸"}).first().getAttribute("value");
  await page.locator("#catalogBook").selectOption(id);await idle(page);
  await click(page,"#pickByPage");await page.fill("#first","1");await page.fill("#last","2");await click(page,"#download");
  await page.locator("#message").filter({hasText:"已下载《"}).waitFor();
  const tab=await context.newPage();watch(tab);
  await tab.goto(base+"/offline/");await tab.locator("#manageSpace:enabled").waitFor();
  const copy=()=>tab.evaluate(async id=>(await one("books",owner,id))?.gen,id);
  const gen=await copy();check(gen,"missing download");
  const open=async()=>{await tab.bringToFront();await click(tab,"#manageSpace");await tab.locator("#spaceDialog").waitFor();};
  const row=tab.locator("#spaceList label").filter({hasText:"江岸"}),item=row.locator("input");
  const remove=async()=>{
    await tab.evaluate(()=>{
      const saved=window.confirm;
      window.confirm=text=>{window.confirm=saved;return text.includes("移除所选 1 项下载");};
    });
    await click(tab,"#spaceRemove");await tab.locator("#spaceDialog").waitFor({state:"hidden"});
  };
  const begin=async win=>{
    await win.bringToFront();await click(win,win.locator("#books").getByRole("button",{name:"离线阅读",exact:true}));
    await win.locator("#text").filter({hasText:"朝日照江岸"}).waitFor();
  };
  const sync=async()=>{
    await tab.bringToFront();await click(tab,"#sync");
    await tab.waitForFunction(async id=>!(await one("books",owner,id)).pendingOpen && !(await one("positions",owner,id)).dirty,id);
  };
  await open();await item.check();await begin(page);
  await tab.bringToFront();await remove();
  check(await copy()===gen,"an open book was removed by a stale dialog");
  await sync();await open();
  check(await item.isDisabled() && (await row.innerText()).includes("阅读中"),"synced reader not protected");
  await click(tab,"#closeSpace");
  const erase=()=>tab.evaluate(async id=>eraseBook(await one("books",owner,id)),id);
  check(!await erase(),"single remove bypassed lock");
  const card=tab.locator("#books .localBook").filter({hasText:"江岸"});
  await click(tab,card.locator("summary"));
  await click(tab,card.getByRole("button",{name:"更改下载范围"}));
  await click(tab,"#pickWhole");await click(tab,"#download");
  await tab.waitForFunction(()=>!transfers.size && document.querySelector("#message").textContent.includes("旧副本"));
  const staged=await tab.evaluate(async id=>{
    const j=await one("jobs",owner,id);
    return j?.cursor===j?.plan.count && j?.cursor>2 && j.gen;
  },id);
  check(staged && await copy()===gen,"replacement did not preserve both generations");
  await page.bringToFront();await page.locator("#next").evaluate(b=>b.click());await idle(page);
  check(await page.evaluate(()=>activePage.number===1 && $("text").textContent.includes("轻舟")),"old page unavailable");
  await page.locator("#back").evaluate(b=>b.click());await idle(page);await sync();
  await click(tab,tab.locator("#downloads").getByRole("button",{name:"继续下载",exact:true}));
  await tab.locator("#message").filter({hasText:"已下载《"}).waitFor();
  check(await copy()===staged,"retry did not use saved pages");
  await page.reload();await begin(page);
  check(await page.evaluate(()=>activePage.number===1),"lost saved page");
  await page.close();await sync();await open();
  check(await item.isEnabled(),"reader lock leaked after tab close");
  // Model an installed device without Web Locks. Check an unavailable
  // speech bridge and a late pause after the dialog was opened.
  await tab.evaluate(()=>{
    Object.defineProperty(navigator,"userAgent",{value:navigator.userAgent+" FamilyNarrationGuard/1"});
    Object.defineProperty(navigator,"locks",{value:undefined});
  });
  check(!await erase(),"removed book without a native reply");
  await tab.evaluate(async id=>{
    const b=await one("books",owner,id),channel=new MessageChannel();
    window.anchors=[{id:b.id,gen:b.gen}];
    channel.port1.onmessage=e=>{
      const cmd=JSON.parse(e.data);
      if(cmd.type==="downloadUsage" && cmd.owner===owner && cmd.tag===sha256(sessionToken)){
        channel.port1.postMessage(JSON.stringify({type:cmd.type,request:cmd.request,books:window.anchors}));
      }
    };
    window.dispatchEvent(new MessageEvent("message",{data:"reader-rs-speech-v1",ports:[channel.port2]}));
  },id);
  await item.check();await remove();check(await copy()===staged,"background reader not rechecked");
  await open();check(await item.isDisabled() && (await row.innerText()).includes("后台朗读"),"missing narration reason");
  await click(tab,"#closeSpace");
  await tab.evaluate(()=>{window.anchors=[];});
  await open();await item.check();await remove();check(!await copy(),"remove after release failed");
  check(!errors.length,errors.join(", "));
  return {guardOK:true};
}
