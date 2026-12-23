async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s));
  const cold=async()=>{await page.reload();await $("#memberOpen").waitFor();await idle();};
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
    if(await tile.getAttribute("aria-pressed")!=="true")await click(tile);
  }
  await click(button("下载所选"));
  await page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),null,{timeout:30000});
  await idle();
  const other=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
  const headers={Authorization:"Bearer "+(await other.json()).token};
  async function remote(edit){
    const url=base+"/api/v1/me/organizer?space=all&page=0&order=series";
    const {owner,revision,groups}=await (await page.request.get(url,{headers})).json();
    const response=await page.request.put(url,{headers,data:{owner,revision,change:{group:groups.find(g=>g.name==="山行").id,...edit}}});
    check(response.ok(),"remote edit "+response.status());
  }
  const copies=()=>page.evaluate(async()=>(await list("books",owner)).map(b=>[b.id,b.gen,b.series?.title,b.series?.number]).sort());
  const numbers=async(...expected)=>{
    const books=await copies(),map=new Map(books.map(([id,,title,n])=>[id,title+n]));
    const order=[first,second,fourth,last].map(id=>map.get(id));
    check(books.length===4 && expected.every((n,i)=>order[i]===n),"order "+order+" expected "+expected);
  };
  const original=()=>numbers("山行1","山行2","山行4","山行5");
  const moved=()=>numbers("山行1","远游4","山行3","远游3");
  await original();
  const prior=await copies();
  await offline(true);await cold();
  await page.evaluate(async id=>saveLocalPosition(owner,id,1,0,{imageY:4200}),last);
  const position=()=>page.evaluate(id=>one("positions",owner,id),last);
  const draft=await position();
  const open=async name=>{
    await press("#memberOpen");await press("#rosterTab");
    await $("#memberGroup").selectOption({label:name});
    await press("#memberMove");
  };
  const toggle=n=>click($("#transferRows .visibilityRow").filter({hasText:"散篇"+n}).locator("input"));
  const review=async()=>{
    await press("#transferSave");
    const rows=await $("#transferRows").innerText();
    check(/散篇5.*第 3 话.*散篇2.*第 4 话/s.test(rows),"preview "+rows);
    check(await $("#transferInto").locator("option:checked").innerText()==="远游","wrong target");
  };
  const edit=async()=>{
    await open("山行");
    check(!await $("#transferRows").getByText(/散篇3/).count(),"hidden issue exposed");
    await toggle(5);
    await $("#transferFind").fill("散篇2");await toggle(2);
    check((await $("#transferCount").innerText()).includes("筛选外 1"),"lost selection");
    await review();await press("#transferBack");await review();
    for(const [width,height] of [[320,568],[744,375],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await $("#memberDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"dialog overflow");
      await $("#transferSave").scrollIntoViewIfNeeded();
      check(await $("#transferSave").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"save unreachable");
    }
    await press("#transferSave");await pending(1);await moved();
  };
  const hide=hidden=>page.evaluate(async([id,hidden])=>{
    const data=await copyGroups.read(owner);
    await copyGroups.edit(owner,data.stamp,[{file:{id,kind:"books"},hidden,name:"散篇1"}]);
    localGroups.defer();await renderShelf();
  },[first,hidden]);
  await hide(true);await open("山行");
  check(!await $("#transferRows").getByText(/散篇1/).count(),"hidden download exposed");
  await $("#transferScope").selectOption("hidden");await toggle(1);
  await press("#transferSave");
  check((await $("#transferPreview").innerText()).includes("1 话继续隐藏"),"hidden flag not explained");
  await press("#transferSave");await pending(2);
  await numbers("远游3","山行1","山行3","山行4");
  check(!(await $("#books").innerText()).includes("远游"),"hidden destination exposed");
  await hide(false);
  check((await $("#books").innerText()).includes("远游"),"restore used old series");
  await open("山行");await press("#transferPending button");await pending(0);await original();
  await edit();await cold();await moved();
  const linked=(a,b)=>page.evaluate(async([a,b])=>localComicLink(await one("books",owner,a),await one("books",owner,b)),[a,b]);
  check(await linked(last,second) && !await linked(first,fourth),"links across hidden issue");
  check(!await $(".editIssueOrder").count(),"overlapping order control");
  await open("远游");await press("#transferPending button");await pending(0);await original();
  await edit();
  check(JSON.stringify(draft)===JSON.stringify(await position()),"changed unsent position");
  let writes=0;
  await page.route("**/organizer/copies",async r=>{
    if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
    return r.continue();
  });
  const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
  await offline(false);await aborted;await page.reload();await pending(0);await $(".editIssueOrder").first().waitFor();await idle();
  await moved();
  check(writes===1,"replayed lost acknowledgement");
  await offline(true);await open("远游");await toggle(5);await press("#transferSave");await press("#transferSave");await pending(1);
  await remote({op:"moveIssue",item:fourth,position:1});
  await offline(false);await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
  await press("#visibilityOpen");
  check(await $("#visibilitySave").isDisabled() && (await $("#visibilityRows").innerText()).includes("已暂停整批移动"),"stale replay");
  await page.evaluate(()=>{window.confirm=()=>true;});
  await press("#visibilityDiscard");await pending(0);await idle();
  await numbers("山行2","远游4","山行1","远游3");
  check(writes===1,"unexpected second write");
  check((await copies()).every(([id,gen],n)=>id===prior[n][0] && gen===prior[n][1]),"download changed");
  check((await position()).imageY===4200,"position lost");
  check(!errors.length,errors.join(" "));
  return "comicTransferOK";
}
