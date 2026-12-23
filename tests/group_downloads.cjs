async page=>{
  const base=new URL(page.url()).origin;
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(pass,msg)=>{if(!pass)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function press(s){await idle();await $(s).first().click();await idle();}
  const pressLabel=async(name)=>{await idle();await page.getByRole("button",{name,exact:true}).first().click();};
  const preview=$("#groupDownload[open]");
  async function open(space,name){
    if(new URL(page.url()).pathname!=="/")await page.goto(base+"/");
    await $("#collection").waitFor();
    await press("#moreViews");await press("#openOrganizer");await press('[data-space="'+space+'"]');
    if(!name)return;
    await $(".orgFolder").filter({hasText:name}).first().click();
    await press("#orgGroup .orgDownload");await preview.waitFor();
  }
  const tag=hidden=>page.evaluate(async hidden=>{
    const state=await call("/me/organizer");
    const group=state.groups.find(g=>g.name==="出游").id;
    await call("/me/organizer","PUT",{owner,revision:state.revision,change:{op:"hideTag",hidden,group}});
  },hidden);
  const done=()=>page.waitForFunction(()=>document.querySelector("#groupTask")?.hidden &&
    document.querySelector("#message")?.textContent.includes("分组下载完成"));
  let stage="login",release;
  page.setDefaultTimeout(9000);
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    stage="folder preview";
    await open("folder","随身");
    check(await $(".batchTypes input").count()===5 && await $(".batchRows div").count()===5,"mixed formats");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().height<=innerHeight),"overflow "+width);
    }
    await preview.getByRole("checkbox",{name:"影视 1"}).uncheck();
    check((await preview.innerText()).includes("待下载 4 项"),"unchecked");
    await preview.getByRole("checkbox",{name:"影视 1"}).check();
    stage="range pause";
    const gate=new Promise(r=>release=r);
    const ranges=[];
    await page.route("**/offline/media/audio/*",async route=>{
      const range=route.request().headers().range;
      if(range?.startsWith("bytes=2097152-")){
        ranges.push(range);
        if(ranges.length===1){await gate;return route.abort().catch(()=>{});}
      }
      await route.continue();
    });
    const second=page.waitForRequest(r=>r.headers().range?.startsWith("bytes=2097152-") && r.url().includes("/offline/media/audio/"));
    await pressLabel("开始下载");
    await second;
    await pressLabel("暂停本批");
    release();
    await $("#groupTask").getByText("继续本批").waitFor();
    const saved=await page.evaluate(()=>groupDownloads.current(owner));
    check(!JSON.stringify(saved).includes("潮声"),"saved task leaks title");
    const pending=$(".batchPending article");
    const manage=async()=>{
      await pressLabel("管理本批");
      await pending.first().waitFor();
    };
    const byTitle=name=>pending.filter({hasText:name}).first();
    const action=async(row,name)=>row.getByRole("button",{name,exact:true}).click();
    stage="partial copy";
    await manage();
    check((await byTitle("潮声").innerText()).includes("已存 2.0 MiB"),"missing offset");
    // Removing the last job releases the batch, never the partial file.
    await action(byTitle("潮声"),"移出本批");
    await action(byTitle("潮声"),"确认移出");
    await $("#groupTask").waitFor({state:"hidden"});
    check(await page.evaluate(async()=>(await mediaStore.rows("items",owner)).some(
      m=>m.title==="潮声" && m.bytes===2097152)),"discarded partial data");
    await open("folder","随身");
    check((await preview.innerText()).includes("1 项可接续"),"partial not recognized");
    // Restore the ID-only list written before queue management was available.
    await pressLabel("取消");await idle();
    await page.evaluate(async saved=>{
      for(const m of saved.items)for(const k of ["number","bytes","comic","issue"])delete m[k];
      await readerDeviceSession.writePreference("groupDownload:"+owner,saved);
    },saved);
    stage="restore task and enforce changed tag";
    await tag(true);
    await page.reload();
    await pressLabel("继续本批");
    await $("#groupTask").getByText("重试未完成项").waitFor();
    check((await $("#groupTask").innerText()).includes("4 / 5") && ranges.length===1,"hold and skip");
    await page.reload();await manage();
    check(!await byTitle("潮声").count() && (await pending.first().innerText()).includes("已隐藏"),"hidden title");
    check(await pending.first().getByRole("button",{name:"重试此项"}).isDisabled(),"hidden retry");
    await tag(false);
    await pressLabel("刷新");
    stage="resume";
    await action(byTitle("潮声"),"重试此项");await done();
    check(ranges.length===2 && ranges[0]===ranges[1],"resumed with wrong offset");
    stage="offline copies";
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();await idle();
    const copies=await page.evaluate(async()=>{
      const books=await list("books",owner),media=await mediaStore.rows("items",owner);
      return [books.length,books.some(b=>b.series && b.pdfSource),
        media.filter(m=>m.size && m.bytes===m.size).length,!!(await groupDownloads.current(owner))];
    });
    check(copies.join()==="2,true,3,false","incomplete "+copies);
    await page.context().setOffline(false);
    stage="duplicate folder";
    await open("folder","随身");
    check((await preview.innerText()).includes("已下载 5 项") && await $(".batchMain").isDisabled(),"duplicated");
    await pressLabel("取消");
    stage="tag";
    await open("tag","出游");
    check((await preview.innerText()).includes("待下载 1 项"),"tag");
    await pressLabel("开始下载");await done();
    stage="selected results";
    await open("all");
    await $("#orgQuery").fill("随笔");
    await $("#orgCount").filter({hasText:"50 项"}).waitFor();
    await press("#orgAll");await press(".orgPick");
    await press("#orgBatch .orgDownload");await preview.waitFor();
    check((await preview.innerText()).includes("待下载 49 项"),"across pages");
    await pressLabel("显示更多");
    check(await $(".batchRows div").count()===49,"expanded list");
    await pressLabel("取消");await idle();
    check(!await page.evaluate(()=>groupDownloads.current(owner)),"cancelled batch");
    stage="paused mixed statuses";
    await open("all");
    await $("#orgQuery").fill("随笔");
    await $("#orgCount").filter({hasText:"50 项"}).waitFor();
    await press("#orgAll");await press("#orgBatch .orgDownload");await preview.waitFor();
    let attempts=0,startWait;
    const waiting=new Promise(r=>startWait=r);
    const gate2=new Promise(r=>release=r);
    const books="**/api/v1/books/*";
    await page.route(books,async r=>{
      if(++attempts===1)return r.fulfill({status:404,json:{}});
      if(attempts===2){startWait();await gate2;return r.abort().catch(()=>{});}
      return r.continue();
    });
    await pressLabel("开始下载");
    await Promise.race([waiting,page.waitForTimeout(8000)]);
    check(attempts===2,"request gate");
    await pressLabel("暂停本批");release();
    await page.unroute(books);await manage();
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().height<=innerHeight),"manager overflow "+width);
    }
    stage="filters and persistence";
    const filter=preview.getByLabel("按下载状态筛选");
    await filter.selectOption("failed");
    await byTitle("文件不可用").waitFor();
    check(await pending.count()===1,"only one failed");
    await filter.selectOption("all");await pending.nth(19).waitFor();
    await pressLabel("下一页");await pending.nth(19).waitFor();
    check((await pending.first().innerText()).includes("22 · "),"second page");
    await pressLabel("下一页");await pending.nth(9).waitFor();
    check(await pending.count()===10,"page three");
    const chosen=await pending.first().locator("b").innerText();
    await action(pending.first(),"移到最前");
    await pending.nth(19).waitFor();
    check(await pending.first().locator("b").innerText()===chosen,"priority");
    await action(pending.nth(1),"移出本批");await action(pending.nth(1),"取消");
    await action(pending.nth(1),"移出本批");await action(pending.nth(1),"确认移出");
    await preview.getByText(/待处理 49 项/).waitFor();
    await page.reload();await manage();
    check(await pending.first().locator("b").innerText()===chosen,"saved order");
    stage="one item only";
    await filter.selectOption("failed");await byTitle("文件不可用").waitFor();
    await action(pending.first(),"重试此项");
    await $("#groupTask").getByText("继续本批").waitFor();
    const after=await page.evaluate(()=>groupDownloads.current(owner));
    check(after.done===1 && after.items.length===48 && !after.failed,"single transfer changed other jobs");
    await page.context().setOffline(true);await page.reload();await manage();
    check(!await byTitle("随笔").count() && (await pending.first().innerText()).includes("待核对文件"),"offline labels");
    await pressLabel("完成");await page.context().setOffline(false);
    stage="another window took priority";
    await manage();
    const peer=await page.context().newPage();
    try{
      await peer.goto(base+"/offline/");
      await peer.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
      await peer.getByRole("button",{name:"管理本批"}).click();
      const next=peer.locator(".batchPending article").nth(2);
      const picked=await next.locator("b").innerText();
      await next.getByRole("button",{name:"移到最前"}).click();
      await peer.locator(".batchPending article").first().filter({hasText:picked}).waitFor();
      await page.bringToFront();
      // Some engines close the dialog on returning to a changed batch.
      // A still-open older editor must fail its compare-and-set.
      if(await pending.count()){
        await action(pending.nth(1),"移到最前");
        await preview.getByText(/已在其他窗口更新/).waitFor();
        await pressLabel("完成");
      }
      const top=await page.evaluate(async()=>(await groupDownloads.current(owner)).items[0].number);
      check(picked.startsWith(top+" · "),"stale queue overwrote peer");
    }finally{await peer.close();}
    await page.reload();await idle();
    await page.evaluate(()=>window.confirm=()=>true);
    await pressLabel("结束本批");await $("#groupTask").waitFor({state:"hidden"});
    check(await page.evaluate(async()=> (await list("books",owner)).length===3),"removed saved copy");
    check(errors.length===0,errors.join(" / "));
    return "groupDownloadOK";
  }catch(e){
    const note=await page.evaluate(()=>["message","groupTask","orgError","groupDownload"].map(id=>document.getElementById(id)?.textContent?.slice(-190)).join(" / ")).catch(()=>"");
    throw Error([stage,note,errors,String(e)].join(" | "));
  }finally{release?.();await page.context().setOffline(false);}
}