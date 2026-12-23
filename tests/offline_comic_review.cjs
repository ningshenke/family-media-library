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
  check(entries.length===46 && entries[2].number===4,"hidden slot");
  const last=entries.at(-1).book;
  await page.goto(base+"/offline/?series=1&book="+last);
  const tiles=$("#seriesDialog .seriesTiles button");
  await tiles.first().waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click(button("整套全选"));
  await click(button("下载所选"));
  await page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),null,{timeout:85000});
  await idle();
  const other=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
  const headers={Authorization:"Bearer "+(await other.json()).token};
  async function remote(edit){
    const url=base+"/api/v1/me/organizer?space=all&page=0&order=series";
    const {owner,revision,groups}=await (await page.request.get(url,{headers})).json();
    const response=await page.request.put(url,{headers,data:{owner,revision,change:{group:groups[0]?.id,...edit}}});
    check(response.ok(),"remote edit "+response.status());
  }
  await offline(true);await cold();
  await press("#memberOpen");await press("#rosterTab");
  await $("#memberFind").fill("第４７话");
  check(await $("#memberRows label").count()===1 && (await $("#memberRows").innerText()).includes("散篇47"),"member number");
  await $("#memberFind").fill("#3");
  check(!await $("#memberRows label").count(),"revealed hidden member");
  await press("#memberClose");
  await remote({op:"comicFolder",enabled:false});
  await offline(false);await press("#sync");
  await page.waitForFunction(()=>!document.querySelector("#books .seriesCard"));
  await offline(true);await cold();
  await press("#memberOpen");await press('#memberTabs [data-kind="folder"]');
  await press("#memberConvert");
  const rows=$("#rosterRows > div"),search=$("#rosterFind");
  check(await rows.count()===40 && await $("#rosterPrev").isDisabled(),"page size");
  await press("#rosterNext");
  check(await rows.count()===6 && await $("#rosterNext").isDisabled(),"last page");
  check((await rows.first().innerText()).includes("散篇42"),"gap renumbered");
  await press("#rosterPrev");
  for(const [width,height] of [[320,568],[744,375],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await $("#memberDialog").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"overflow "+width);
    check(await $("#rosterTitle").evaluate(el=>el.clientHeight>=16 && el.scrollHeight<=el.clientHeight+1),"collapsed title "+width);
    for(const id of ["rosterFind","rosterNext","rosterApply"]){
      check(await $("#"+id).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"unreachable "+id+" at "+width);
    }
  }
  await search.fill("散篇4");
  check(await rows.count()===9,"filename lookup");
  await search.fill("＃３");check(!await rows.count(),"hidden number exposed");
  await search.fill("第 ４７ 话");
  check(await rows.count()===1 && (await rows.innerText()).includes("散篇47"),"exact number lookup");
  await press("#rosterBack");await press("#memberConvert");
  check(await search.inputValue()==="" && await rows.count()===40,"search survived review");
  await search.fill("#42");await press("#rosterApply");await pending(1);await cold();
  check(await page.evaluate(async()=>{
    const books=await list("books",owner);
    return books.length===46 && books.every(b=>b.series?.total===47 && b.title==="散篇"+b.series.number);
  }),"filtered conversion lost issues");
  await offline(false);await pending(0);await idle();
  check(!errors.length,errors.join(" "));
  return "reviewOK";
}
