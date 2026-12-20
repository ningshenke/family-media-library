async page=>{
  const base=new URL(page.url()).origin;
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click({timeout:6000});};
  const button=(name,scope=el("books"))=>scope.getByRole("button",{name,exact:true});
  const tile=n=>el("seriesDialog").locator(".seriesTiles button").filter({hasText:"第00"+n+"话"});
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const surface=(issue,number)=>page.locator('#stripPages [data-issue="'+(issue-1)+'"][data-page="'+number+'"]');
  async function locate(issue,number,ratio){
    const node=surface(issue,number);
    await node.waitFor({timeout:7000});
    await node.evaluate((n,ratio)=>{
      const box=document.getElementById("stripView"), rect=n.getBoundingClientRect();
      box.scrollTop+=rect.top-box.getBoundingClientRect().top+ratio*rect.height;
    },ratio);
    await anchor(issue,number,ratio);
  }
  async function anchor(issue,number,ratio){
    await page.waitForFunction(([index,pg,y])=>{
      const top=document.getElementById("stripView").getBoundingClientRect().top;
      const n=document.querySelector('#stripPages [data-issue="'+index+'"][data-page="'+pg+'"]');
      if(!n)return false;
      const r=n.getBoundingClientRect();
      return r.height>10 && Math.abs(top-r.top-y*r.height)<2 &&
        document.getElementById("stripRange").value===String(pg);
    },[issue-1,number,ratio],{timeout:6500});
  }
  let stage="download";
  try {
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
    await click(el("enter"));await el("collection").waitFor();
    const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
    await page.goto(base+"/offline/");
    await click(el("seriesCatalog"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const n of [1,2,3,5])await click(tile(n));
    await click(button("下载所选",el("seriesDialog")));
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:30000});
    await page.context().setOffline(true);
    await page.reload();
    stage="restore server anchor and prefetch";
    await el("books").locator(".seriesExtent").filter({hasText:"可连读至第003话"}).waitFor({timeout:5000});
    check(await el("localViews").isVisible(),"single series view switch hidden");
    await click(el("localViews").locator('[data-layout="grid"]'));
    await click(el("books").locator(".compactOpen"));
    await el("seriesDialog").waitFor();
    await page.keyboard.press("Escape");
    await click(el("localViews").locator('[data-layout="list"]'));
    await click(el("books").locator(".compactMore"));
    check(await button("阅读 · 第001话").isVisible(),"single comic details");
    await click(el("localViews").locator('[data-layout="details"]'));
    await click(button("阅读 · 第001话"));
    await anchor(1,3,.675);
    await surface(2,1).waitFor({timeout:6500});
    check(await surface(2,1).evaluate(n=>n.getContext("2d").getImageData(n.width/2,n.height/2,1,1).data[3]===255),"empty PDF");
    check(await page.evaluate(async id=>!(await one("positions",owner,id)).dirty &&
      !(await one("books",owner,id)).pendingOpen,ids[2]),"prefetch marked as read");
    const protectedIssues=()=>page.evaluate(async ids=>{
      const books=await list("books",owner),busy=await bookUse.reasons(owner,books);
      return ids.map(id=>busy.has(id));
    },ids);
    const protectedNow=await protectedIssues();
    check(protectedNow[1] && protectedNow[2] && !protectedNow[5],"strip did not protect the active and prefetched issues separately");
    for(const [width,height] of [[320,568],[844,390],[1180,760],[390,844]]){
      await page.setViewportSize({width,height});
      await anchor(1,3,.675);
      check(await el("strip").evaluate(d=>d.scrollWidth<=d.clientWidth &&
        d.querySelector("footer").scrollWidth<=d.clientWidth),"overflow "+width);
    }
    check(await el("stripPrevIssue").isDisabled() && await el("stripNextIssue").isEnabled(),"strip edges");
    await click(el("stripPaged"));await idle();
    check(await el("comicPrevIssue").isDisabled() && await el("comicNextIssue").isEnabled(),"single page edges");
    check(await el("comicRange").inputValue()==="3","wrong offline slider");
    await click(el("readStrip"));await anchor(1,3,.675);
    stage="cross PDF";
    await locate(2,1,.5);await locate(2,2,.42);
    await surface(3,1).waitFor({timeout:7500});
    await locate(3,1,.625);
    await page.waitForFunction(async id=>Math.abs((await one("positions",owner,id)).imageY-6250)<40,ids[3]);
    await el("stripView").click({position:{x:180,y:180}});
    await el("stripBack").waitFor({state:"hidden",timeout:1200});
    await anchor(3,1,.625);
    await el("stripView").click({position:{x:180,y:180}});
    await el("stripBack").waitFor({timeout:1200});
    await anchor(3,1,.625);
    stage="cold reload";
    await click(el("stripZoom"));await click(el("stripPlus"));await click(el("stripPlus"));
    await el("stripView").evaluate(v=>v.scrollLeft=150);
    await anchor(3,1,.625);
    await page.reload();
    await click(button("阅读 · 第003话"));
    await anchor(3,1,.625);
    check(await el("stripView").evaluate(v=>Math.abs(v.scrollLeft-150)<2 &&
      Math.abs(v.scrollWidth/v.clientWidth-1.5)<.01),"offline crop lost");
    await click(el("stripZoom"));await click(el("stripFit"));
    await anchor(3,1,.625);
    await locate(3,2,.8);
    await locate(3,3,.75);
    await page.waitForFunction(()=>document.getElementById("stripTail").textContent.includes("补充下载"));
    check(await surface(4,1).count()===0 && await el("stripNextIssue").isDisabled(),"skipped the missing fourth issue");
    await click(el("stripPrevIssue"));await anchor(2,2,.42);
    await click(el("stripNextIssue"));await anchor(3,3,.75);
    // Restoring the last page need not decode distant pages above the viewport.
    stage="offline numeric seek";
    await click(el("stripCount"));await el("stripNumber").fill("1");
    await el("stripNumber").press("Enter");await anchor(3,1,0);
    await locate(3,1,.625);
    await click(el("stripBack"));
    await idle();
    check(!(await protectedIssues()).some(Boolean),"strip kept a download after returning to the shelf");
    stage="damaged neighbor";
    await page.evaluate(async id=>{
      const b=await one("books",owner,id);
      window.neighbor=await one("assets",owner,id,b.gen,1);
      await transaction(["assets"],"readwrite",s=>read(s.assets.put({...window.neighbor,checksum:"corrupt"})));
    },ids[3]);
    await click(button("阅读 · 第003话"));
    await el("stripRetry").waitFor({timeout:7000});
    await anchor(3,1,.625);
    await page.evaluate(()=>transaction(["assets"],"readwrite",s=>read(s.assets.put(window.neighbor))));
    await click(el("stripRetry"));await surface(3,2).waitFor({timeout:5500});
    await anchor(3,1,.625);
    await click(el("stripIssue"));
    await click(tile(2));
    await anchor(2,2,.42);
    await click(el("stripIssue"));
    await click(tile(3));
    await anchor(3,1,.625);
    await click(el("stripBack"));await idle();
    stage="same page conflict";
    const token=await page.evaluate(()=>localStorage.getItem("reader.session"));
    const response=await page.request.put(base+"/api/v1/books/"+ids[3]+"/progress",{
      headers:{Authorization:"Bearer "+token},data:{page:0,offset:0,imageY:1500,revision:0}});
    check(response.ok(),"conflict fixture");
    await page.context().setOffline(false);
    const conflict=el("books").getByRole("button",{name:/处理冲突/});
    await conflict.waitFor({timeout:10000});
    const flag=el("localFlags").locator('[data-flag="conflict"]');
    check(await flag.innerText()==="有冲突 1","conflict must count one series");
    await click(flag);
    const top=el("books").locator(".seriesCard details[open] .card").first();
    check(await top.getAttribute("data-sync")==="conflict","conflicting issue should be first");
    const covers=el("books").locator(".seriesCard details[open] .offlineCover");
    check(await covers.count()>0 && await covers.evaluateAll(images=>images.every(img=>{
      const thumb=img.getBoundingClientRect(), card=img.closest(".card").getBoundingClientRect();
      return thumb.top>=card.top && thumb.bottom<=card.bottom && thumb.height<=110;
    })),"chapter art escaped into controls");
    await click(conflict);
    await button("使用服务器位置",el("conflicts")).waitFor({timeout:6000});
    const text=await el("conflicts").innerText();
    check(text.includes("图内 15%") && /图内 6[12]/.test(text),"positions indistinguishable "+text);
    await click(button("使用服务器位置",el("conflicts")));
    await click(el("resolveBack"));
    await click(el("books").locator(".seriesCard summary"));
    await click(button("恢复保留的本机位置"));
    await anchor(3,1,.625);
    await click(el("stripBack"));
    await click(el("sync"));await idle();
    check(!await el("books").getByRole("button",{name:/处理冲突/}).count(),"unresolved positions");
    stage="partial book";
    await click(el("catalog"));
    await el("catalogBook").selectOption({label:"山海"});
    await idle();
    await el("first").fill("2");
    await el("last").fill("4");
    await click(el("download"));
    const card=el("books").locator(".card").filter({has:page.getByRole("button",{name:"打开《山海》",exact:true})});
    const strip=button("连续阅读",card);
    await strip.waitFor({timeout:7000});
    await page.context().setOffline(true);
    const stillOriginal=()=>page.evaluate(async()=>{
      const book=(await list("books",owner)).find(b=>b.title==="山海");
      const p=await one("positions",owner,book.id);
      return p.page===4 && p.imageY===3180 && p.revision===1 && !p.dirty;
    });
    check(await stillOriginal(),"Original anchor absent");
    await click(button("离线阅读",card));
    await el("comicSurface").locator("img").waitFor({timeout:6500});
    check(await el("comicRange").evaluate(n=>n.min==="2" && n.max==="4" && n.value==="2"),
      "partial single page slider");
    await click(el("comicSeek"));
    const numbers=()=>el("stripPageDialog").locator(".pagePickerGrid button").allTextContents();
    check((await numbers()).join()==="2,3,4","partial single page exposed missing pages");
    await el("stripNumber").fill("1");await el("stripNumber").press("Enter");
    check(await el("stripPageError").isVisible(),"partial single page accepted missing page");
    await page.keyboard.press("Escape");
    await click(el("back"));await idle();
    check(await stillOriginal(),"Opening partial single page replaced remote anchor");
    await click(strip);
    await anchor(1,2,0);
    await click(el("stripCount"));
    check(await el("stripNumber").evaluate(n=>n.min==="2" && n.max==="4"),"partial page input bounds");
    check((await numbers()).join()==="2,3,4" && await el("stripPrevPage").isDisabled(),"partial strip page bounds");
    await page.waitForFunction(()=>document.querySelectorAll("#stripPageDialog canvas").length===3,null,{timeout:7000});
    check(await el("stripPageDialog").evaluate(p=>[...p.querySelectorAll("[data-page]")].map(b=>b.dataset.page).join()==="1,2,3"),
      "Preview used relative instead of absolute page numbers");
    await el("stripNumber").fill("5");await el("stripNumber").press("Enter");
    check(await el("stripPageError").isVisible(),"partial input accepted missing page");
    await page.keyboard.press("Escape");
    await click(el("stripBack"));await idle();
    check(await stillOriginal(),"Previewing partial strip replaced remote anchor");
    await click(strip);
    await anchor(1,2,0);
    await click(el("stripCount"));await el("stripNumber").fill("3");await el("stripNumber").press("Enter");
    await anchor(1,3,0);
    await locate(1,3,.44);
    await surface(1,4).waitFor({timeout:6000});
    check(await el("stripRange").evaluate(n=>n.min==="2" && n.max==="4") &&
      !await surface(1,1).count() && !await surface(1,5).count(),"partial limits");
    await click(el("stripBack"));await idle();
    await page.context().setOffline(false);
    await page.waitForFunction(async()=>!(await list("positions",owner)).some(p=>p.dirty || p.conflict),null,{timeout:10000});
    check(!errors.length,errors.join(" / "));
    return {offlineStrip:true};
  }catch(e){
    const state=await page.evaluate(()=>["stripIssue","stripCount","stripMessage","message"].map(id=>
      document.getElementById(id)?.innerText.slice(0,120)).join(" ")).catch(()=>"");
    throw Error(stage+" "+state+" "+errors.join(" / ").slice(0,100)+" "+e.message.slice(0,300));
  }finally{await page.context().setOffline(false);}
}
