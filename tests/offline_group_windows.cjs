async page=>{
  const base=new URL(page.url()).origin,context=page.context();
  const check=(ok,m)=>{if(!ok)throw Error(m);};
  const idle=tab=>tab.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async(tab,selector)=>{await idle(tab);await tab.locator(selector).click();await idle(tab);};
  const errors=[];
  const watch=tab=>{tab.setDefaultTimeout(9000);tab.on("pageerror",e=>errors.push(e.message));};
  watch(page);await page.setViewportSize({width:390,height:844});
  await page.locator("#name").fill("sample");await page.locator("#password").fill(FIXTURE_PASSWORD);
  await click(page,"#enter");await page.locator("#collection").waitFor();
  const shelf=await context.newPage(),old=await context.newPage();
  watch(shelf);watch(old);
  const cached=tab=>tab.evaluate(async()=>{
    const data=await copyGroups.read(owner);
    return {count:data?.items.length || 0,hidden:data?.items.filter(m=>m.hidden).length || 0};
  });
  const open=async tab=>{
    await tab.goto(base+"/offline/");await tab.locator("#mediaOpen:enabled").waitFor();
    await tab.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));await idle(tab);
  };
  await open(old);await click(old,"#mediaOpen");
  await click(old,"#mediaSearch button");
  await old.getByRole("checkbox",{name: /^溪水/}).check();
  await click(old,"#mediaDownload");
  await old.locator("#mediaStatus").filter({hasText:"所选影音已下载"}).waitFor();
  await open(shelf);
  const book=(tab,title)=>tab.locator("#books .localBook").filter({hasText:title});
  const download=async title=>{
    await click(shelf,"#catalog");await shelf.locator("#catalogBook").selectOption({label:title});
    await click(shelf,"#download");await book(shelf,title).first().waitFor();
  };
  await download("枫桥");await download("星野");
  await click(page,"#moreViews");await click(page,"#openOrganizer");
  await click(page,'[data-space="tag"]');
  await page.locator(".orgFolder").filter({hasText:"整理中"}).click();
  const edit=async hidden=>{
    const toggle=label=>page.locator("#orgGroup").getByRole("button",{name:label,exact:true});
    await toggle(hidden?"隐藏标签":"恢复标签").click();
    await toggle(hidden?"恢复标签":"隐藏标签").waitFor();
    await page.waitForFunction(()=>!document.querySelector("#organizer").hasAttribute("aria-busy"));
  };
  await edit(true);
  const before=await cached(shelf);
  check(before.count===3 && before.hidden===2,"fixture "+JSON.stringify(before));
  await old.bringToFront();
  await click(old,"#mediaSync");
  await old.locator("#mediaSaved li").filter({hasText:"溪水"}).waitFor({state:"detached"});
  await old.locator("#mediaStatus").filter({hasText:"已同步"}).waitFor();
  const after=await cached(shelf);
  await context.setOffline(true);
  await shelf.bringToFront();await shelf.reload();await idle(shelf);
  await book(shelf,"星野").first().waitFor();
  check(!await book(shelf,"枫桥").count() && after.count===3 && after.hidden===2,
    "stale media tab dropped hidden book, before="+JSON.stringify(before)+" after="+JSON.stringify(after));
  const scope=shelf.locator("#copyScope"),query=shelf.locator("#localQuery");
  await scope.selectOption("hidden");await idle(shelf);
  await book(shelf,"枫桥").first().waitFor();
  await book(shelf,"溪水").first().waitFor();
  check(!await book(shelf,"星野").count(),"unexpected item in hidden area");
  await scope.selectOption("");await idle(shelf);
  await query.fill("枫桥");
  await shelf.locator("#localEmpty").waitFor();
  await context.setOffline(false);
  await edit(false);
  await book(shelf,"枫桥").first().waitFor();
  await old.locator("#mediaSaved li").filter({hasText:"溪水"}).waitFor();
  // Hold a successful older response until the next organizer edit commits.
  // No reload or manual shelf sync may be needed to see the new visibility.
  const copies=/\/me\/organizer\/copies(?:\?.*)?$/;
  let delayed;
  await old.route(copies,async route=>{
    if(delayed)return route.continue();
    const response=await route.fetch(),payload=await response.json();
    delayed={route,response,rows:payload.items};
    await old.evaluate(()=>{window.holdingGroups=true;});
  });
  await click(old,"#mediaSync");
  await old.waitForFunction(()=>window.holdingGroups);
  check(delayed.rows.length===3 && delayed.rows.every(r=>!r.hidden),"expected old visible files");
  await edit(true);
  await delayed.route.fulfill({response:delayed.response});
  await old.unroute(copies);
  await old.locator("#mediaStatus").filter({hasText:"已同步"}).waitFor();
  await book(shelf,"枫桥").waitFor({state:"detached"});
  await old.locator("#mediaSaved li").filter({hasText:"溪水"}).waitFor({state:"detached"});
  await shelf.locator("#localEmpty").waitFor();
  check(await query.inputValue()==="枫桥","lost search on organizer edit");
  check((await cached(old)).hidden===2,"lost change");
  // Both offline windows share a saved selection. A second editor that
  // was already open must not overwrite the first window's newer choice.
  await edit(false);
  await book(shelf,"枫桥").first().waitFor();
  const track=old.locator("#mediaSaved li").filter({hasText:"溪水"});
  await track.waitFor();
  await context.setOffline(true);
  try{
    const second=await context.newPage();watch(second);
    await second.goto(base+"/offline/");await second.locator("#visibilityOpen").waitFor();await idle(second);
    const choose=async(tab,name)=>{
      await click(tab,"#visibilityOpen");
      await tab.locator("#visibilityRows label").filter({hasText:name}).locator("input").check();
    };
    await choose(second,"星野");
    await choose(shelf,"溪水");
    await click(shelf,"#visibilitySave");
    await track.waitFor({state:"detached"});
    await click(second,"#visibilitySave");
    await second.locator("#message").filter({hasText:"本机分组已变化"}).waitFor();
    await book(second,"星野").first().waitFor();
    check((await cached(old)).hidden===1,"stale editor overwrote device hide");
    check(await query.inputValue()==="枫桥","offline hide cleared another search");
    await second.close();
    await click(shelf,"#visibilityOpen");
    await click(shelf,'[data-mode="restore"]');
    await shelf.locator("#visibilityRows label").filter({hasText:"溪水"}).locator("input").check();
    await click(shelf,"#visibilitySave");
    await track.waitFor();
    check((await cached(old)).hidden===0,"restored track absent in another window");
  }finally{await context.setOffline(false);}
  check(!errors.length,errors.join(", "));
  return {offlineWindowsOK:true};
}