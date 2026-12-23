async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s));
  const cold=async()=>{await page.reload();await $(".editIssueOrder").waitFor();await idle();};
  const offline=flag=>page.context().setOffline(flag);
  const pending=n=>page.waitForFunction(n=>copyVisibility.pending()===n,n);
  const button=name=>$("#seriesDialog").getByRole("button",{name,exact:true});
  await page.setViewportSize({width:360,height:740});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await $("#collection").waitFor();
  const entries=await page.evaluate(async()=>(await api("/comic-series")).find(g=>g.folder.endsWith("/山行")).chapters);
  const [first,second,fourth,last]=entries.map(e=>e.book);
  check(entries.length===4 && entries[3].number===5,"hidden position");
  await page.goto(base+"/offline/?series=1&book="+last);
  const tiles=$("#seriesDialog .seriesTiles button");
  await tiles.first().waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  for(const tile of await tiles.all()){
    const pick=(await tile.getAttribute("data-id"))!==fourth;
    if((await tile.getAttribute("aria-pressed")==="true")!==pick)await click(tile);
  }
  await click(button("下载所选"));
  await page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),null,{timeout:30000});
  await idle();
  const copies=()=>page.evaluate(async()=>(await list("books",owner)).map(b=>[b.id,b.gen,b.series.number]).sort());
  const numbers=async (a,b,c)=>{
    const books=await copies(),map=new Map(books.map(([id,,n])=>[id,n]));
    check(books.length===3 && map.get(first)===a && map.get(second)===b && map.get(last)===c,
      "order "+[map.get(first),map.get(second),map.get(last)]+" expected "+[a,b,c]);
  };
  const pick=async(id,n)=>{
    await press(".editIssueOrder");
    await $(".orderEditor select").selectOption(id);
    await $(".orderNumber input").fill(String(n));
    check((await $(".orderPreview").innerText()).includes("→ 第 "+n+" 话"),"missing move preview");
  };
  const commit=async()=>{
    await click(button("保存话序"));
    await $("#seriesDialog").waitFor({state:"hidden"});
  };
  const move=async(id,n)=>{await pick(id,n);await commit();};
  await $(".editIssueOrder").waitFor();
  const prior=await copies();
  await numbers(1,2,5);
  await offline(true);await cold();
  await page.evaluate(async id=>saveLocalPosition(owner,id,1,0,{imageY:4200}),last);
  const position=()=>page.evaluate(id=>one("positions",owner,id),last);
  const draft=await position();
  await pick(last,2);
  check((await $(".orderPreview").innerText()).includes("第 2 至 4 话"),"missing affected interval");
  for(const [width,height] of [[320,568],[744,375],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await $("#seriesDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"order overflow");
    await button("保存话序").scrollIntoViewIfNeeded();
    check(await button("保存话序").evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),"save unreachable");
  }
  await commit();await pending(1);
  await numbers(1,3,2);
  await press("#books .localMissed");
  check(await button("漏读 1 话").getAttribute("aria-pressed")==="true" &&
    await $("#seriesDialog .seriesTiles [data-number]").count()===1 &&
    await $("#seriesDialog .seriesTiles [data-number='1']").isVisible() &&
    !await $("#seriesDialog [data-state=missing]").count(),"old guide after offline reorder");
  await click(button("关闭"));
  const linked=(a,b)=>page.evaluate(async([a,b])=>localComicLink(await one("books",owner,a),await one("books",owner,b)),[a,b]);
  check(await linked(first,last) && await linked(last,second),"new links");
  await move(first,4);await numbers(4,2,1);
  check(!await linked(second,first),"crossed a hidden slot");
  check(!await $("#books .localMissed").count(),"former last issue is now the first");
  await cold();
  await press(".editIssueOrder");await click(button("撤销上次"));await numbers(1,3,2);
  await move(first,4);await press(".editIssueOrder");
  await page.evaluate(()=>{window.confirm=()=>true;});await click(button("恢复原序"));
  await pending(0);await numbers(1,2,5);
  check(await $("#books .localMissed").innerText()==="漏读 3 话","guide not restored after undo");
  await move(last,2);await cold();await numbers(1,3,2);
  check(JSON.stringify(draft)===JSON.stringify(await position()),"changed unsent position");
  let writes=0;
  await page.route("**/organizer/copies",async r=>{
    if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
    return r.continue();
  });
  const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
  await offline(false);await aborted;await page.reload();await pending(0);await $(".editIssueOrder").waitFor();await idle();
  await numbers(1,3,2);
  check(writes===1,"replayed lost acknowledgement");
  const other=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
  const headers={Authorization:"Bearer "+(await other.json()).token};
  async function remote(edit){
    const url=base+"/api/v1/me/organizer?space=all&page=0&order=series";
    const {owner,revision,groups}=await (await page.request.get(url,{headers})).json();
    const response=await page.request.put(url,{headers,data:{owner,revision,change:{group:groups[0].id,...edit}}});
    check(response.ok(),"remote edit "+response.status());
  }
  await offline(true);await move(first,4);
  await remote({op:"moveIssue",item:fourth,position:1});
  const review=()=>page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
  await offline(false);await review();await press("#visibilityOpen");
  check(await $("#visibilitySave").isDisabled() && (await $("#visibilityRows").innerText()).includes("已暂停调序"),"stale replay");
  await page.evaluate(()=>{window.confirm=()=>true;});await press("#visibilityDiscard");await pending(0);
  await numbers(2,4,3);
  await offline(true);await move(last,2);
  await remote({op:"rename",name:"风雪"});
  await offline(false);await review();await press("#visibilityOpen");
  check(!await $("#visibilitySave").isDisabled(),"rename wrongly rejected");
  await page.evaluate(()=>{window.confirm=()=>true;});await press("#visibilitySave");await pending(0);await idle();
  await numbers(3,4,2);
  check(writes===2,"unexpected writes "+writes);
  await offline(true);await cold();await numbers(3,4,2);
  check((await $("#books").innerText()).includes("风雪"),"name stale");
  check((await copies()).every(([id,gen],n)=>id===prior[n][0] && gen===prior[n][1]),"download changed");
  check((await position()).imageY===4200,"position lost");
  check(!errors.length,errors.join(" "));
  return "issueMovesOK";
}
