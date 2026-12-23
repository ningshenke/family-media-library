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
  const [last,first,second,fourth]=entries.map(e=>e.book);
  check(entries.length===4 && entries[3].number===5 && entries[2].number===3,"hidden position");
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
  const copies=()=>page.evaluate(async()=>(await list("books",owner)).map(b=>[b.id,b.gen,b.series?.number || null]).sort());
  const numbers=async(...expected)=>{
    const books=await copies(),map=new Map(books.map(([id,,n])=>[id,n]));
    const order=[first,second,fourth,last].map(id=>map.get(id));
    check(books.length===4 && expected.every((n,i)=>order[i]===n),"order "+order+" expected "+expected);
  };
  await numbers(2,3,5,1);
  const prior=await copies();
  await offline(true);await cold();
  await page.evaluate(async id=>saveLocalPosition(owner,id,1,0,{imageY:4200}),last);
  const position=()=>page.evaluate(id=>one("positions",owner,id),last);
  const open=async manual=>{
    await press("#memberOpen");
    const tab=manual?$("#rosterTab"):$('#memberTabs [data-kind="folder"]');
    if(await tab.getAttribute("aria-pressed")!=="true")await click(tab);
    const name=await $("#memberGroup option:checked").textContent();
    check(name.startsWith("山行"),"wrong folder "+name);
  };
  const change=async(manual,undo=false)=>{
    await open(manual);
    const action=undo?"撤销转换":manual?"转回文件夹":"设为合集";
    check(await $("#memberConvert").innerText()===action,"expected "+action);
    for(const [width,height] of [[320,568],[744,375],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      await $("#memberConvert").scrollIntoViewIfNeeded();
      check(await $("#memberDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"dialog overflow");
      check(await $("#memberConvert").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"inaccessible convert");
    }
    await press("#memberConvert");
    if(!undo){
      const text=await $("#rosterRows").innerText();
      check(!text.includes("散篇3") && text.includes("第 5 话") &&
        (manual?/散篇5.*散篇1.*散篇2.*散篇4/s:/散篇1.*散篇2.*散篇4.*散篇5/s).test(text),"preview "+text);
      check((await $("#rosterInfo").innerText()).includes("共 5 项，本机下载 4 项"),"partial count");
    }
    await press("#rosterBack");await press("#memberConvert");await press("#rosterApply");await pending(undo?0:1);
  };
  await change(true);await cold();await numbers(null,null,null,null);
  await change(false,true);await numbers(2,3,5,1);
  await change(true);await offline(false);await pending(0);await idle();await numbers(null,null,null,null);
  await offline(true);await cold();await change(false);await cold();await numbers(1,2,4,5);
  const linked=(a,b)=>page.evaluate(async([a,b])=>localComicLink(await one("books",owner,a),await one("books",owner,b)),[a,b]);
  check(await linked(first,second) && !await linked(second,fourth) && await linked(fourth,last),"bridged hidden gap");
  await change(true,true);await numbers(null,null,null,null);
  await change(false);
  await remote({op:"membership",files:[{kind:"books",id:first}],add:false});
  await offline(false);await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
  await press("#visibilityOpen");
  check(await $("#visibilitySave").isDisabled() && (await $("#visibilityRows").innerText()).includes("暂停转换"),"stale folder");
  await page.evaluate(()=>{window.confirm=()=>true;});
  await press("#visibilityDiscard");await pending(0);await idle();
  await remote({op:"membership",files:[{kind:"books",id:first}],add:true});
  await press("#sync");await offline(true);await change(false);
  const before=await page.evaluate(id=>one("books",owner,id).then(b=>b.series.key),last);
  let writes=0;
  await page.route("**/organizer/copies",async r=>{
    if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
    return r.continue();
  });
  const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
  await offline(false);await aborted;await page.reload();await pending(0);await $(".editIssueOrder").waitFor();await idle();
  await numbers(1,2,4,5);
  check(writes===1,"replayed lost acknowledgement");
  const name=await page.evaluate(id=>one("books",owner,id).then(b=>b.series.title),last);
  check(name==="山行" && before===await page.evaluate(id=>one("books",owner,id).then(b=>b.series.key),last),"changed key");
  check((await copies()).every(([id,gen],n)=>id===prior[n][0] && gen===prior[n][1]),"download changed");
  check((await position()).imageY===4200,"position lost");
  await offline(true);await cold();
  await click($("#books .seriesCard").getByRole("button",{name:"单页阅读",exact:true}));
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#position").innerText.startsWith("2 / 3"));
  // Keep the page reader offline. Explicitly entering single-page mode
  // sets a new page position, independent of the synced scroll offset.
  check(!errors.length,errors.join(" "));
  return "conversionOK";
}
