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
    const response=await page.request.put(url,{headers,data:{owner,revision,change:{group:groups[0]?.id,...edit}}});
    check(response.ok(),"remote edit "+response.status());
  }
  await remote({op:"remove"});
  await press("#sync");
  const copies=()=>page.evaluate(async()=>(await list("books",owner)).map(b=>[b.id,b.gen,b.series?.number || null]).sort());
  const numbers=async(...expected)=>{
    const books=await copies(),map=new Map(books.map(([id,,n])=>[id,n]));
    const order=[first,second,fourth,last].map(id=>map.get(id));
    check(books.length===4 && expected.every((n,i)=>order[i]===n),"order "+order+" expected "+expected);
  };
  await numbers(null,null,null,null);
  const prior=await copies();
  await offline(true);await cold();
  await page.evaluate(async id=>saveLocalPosition(owner,id,1,0,{imageY:4200}),last);
  const position=()=>page.evaluate(id=>one("positions",owner,id),last);
  const draft=await position();
  const open=async()=>{await press("#memberOpen");await press("#rosterTab");};
  const toggle=n=>click($("#memberRows .visibilityRow").filter({hasText:"散篇"+n}).locator("input"));
  const edit=async()=>{
    await open();
    check(!await $("#memberRows").getByText(/散篇3/).count(),"hidden issue exposed");
    await $("#memberName").fill("晚读");await toggle(5);
    check(await $("#memberSave").isDisabled(),"one chapter");
    await toggle(2);await $("#memberName").fill("不/行");
    check(await $("#memberSave").isDisabled(),"slash");
    await $("#memberName").fill("晚读");await toggle(4);
    for(const [width,height] of [[320,568],[744,375],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await $("#memberDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"dialog overflow");
      await $("#memberSave").scrollIntoViewIfNeeded();
      check(await $("#memberSave").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"save unreachable");
    }
    await press("#memberSave");
    check(/散篇5.*散篇2.*散篇4/s.test(await $("#rosterRows").innerText()),"append order not confirmed");
    await press("#rosterBack");await press("#memberSave");await press("#rosterApply");await pending(1);
    await numbers(null,2,3,1);
  };
  await edit();await cold();await numbers(null,2,3,1);
  const linked=(a,b)=>page.evaluate(async([a,b])=>localComicLink(await one("books",owner,a),await one("books",owner,b)),[a,b]);
  check(await linked(last,second) && await linked(second,fourth) && !await linked(first,last),"local links across hidden issue");
  check(!await $(".editIssueOrder").count(),"overlapping edits");
  const hidden=flag=>page.evaluate(async([id,hidden])=>{
    const data=await copyGroups.read(owner);
    await copyGroups.edit(owner,data.stamp,[{file:{id,kind:"books"},hidden,name:"散篇2"}]);
    localGroups.defer();await renderShelf();
  },[second,flag]);
  await hidden(true);await cold();
  check(!await linked(last,fourth) && !(await $("#books").innerText()).includes("散篇2"),"hidden gap");
  await open();await press("#rosterUndo");await press("#rosterApply");await pending(1);await numbers(null,null,null,null);
  await hidden(false);await pending(0);
  await edit();
  const localKey=await page.evaluate(id=>one("books",owner,id).then(b=>b.series.key),last);
  check(/^[a-f0-9]{64}$/.test(localKey),"invalid local key");
  check(JSON.stringify(draft)===JSON.stringify(await position()),"changed unsent position");
  await remote({op:"create",category:"folder",name:"晚读",files:[{kind:"books",id:first}]});
  await offline(false);await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
  await press("#visibilityOpen");
  const rename=$("#visibilityRows input.retryName");
  await rename.fill("a/b");check(await $("#visibilitySave").isDisabled(),"invalid conflict rename");
  await rename.fill("夜读");
  await page.evaluate(()=>{window.confirm=()=>true;});
  let writes=0;
  await page.route("**/organizer/copies",async r=>{
    if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
    return r.continue();
  });
  const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
  await press("#visibilitySave");await aborted;await page.reload();await pending(0);await $(".editIssueOrder").waitFor();await idle();
  await numbers(null,2,3,1);
  check(writes===1,"replayed lost acknowledgement");
  const name=await page.evaluate(id=>one("books",owner,id).then(b=>b.series.title),last);
  check(name==="夜读","wrong series title");
  check((await copies()).every(([id,gen],n)=>id===prior[n][0] && gen===prior[n][1]),"download changed");
  check((await position()).imageY===4200,"position lost");
  await offline(true);await cold();
  await click($("#books .seriesCard").getByRole("button",{name:"单页阅读",exact:true}));
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#position").innerText.startsWith("2 / 3"));
  // Keep the page reader offline. Explicitly entering single-page mode
  // sets a new page position, independent of the synced scroll offset.
  check(!errors.length,errors.join(" "));
  return "creationOK";
}
