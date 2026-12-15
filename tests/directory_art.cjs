async page=>{
  page.setDefaultTimeout(6900);
  const $=s=>page.locator(s),dialog=$("#issueBrowser"),grid=dialog.locator(".issueTiles");
  const preview=dialog.getByRole("button",{name:"分话预览"});
  const check=(value,reason)=>{if(!value)throw Error(reason);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async control=>{await idle();await control.click();await idle();};
  const open=async()=>{await click($("#homeIssues .homePick"));await preview.waitFor();};
  const close=()=>click(dialog.getByRole("button",{name:"关闭选话"}));
  const signIn=async name=>{
    await $("#name").fill(name);
    await $("#password").fill(FIXTURE_PASSWORD);
    await click($("#enter"));
    await $("#homeIssues").waitFor();
  };
  const nextFrame=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
  const errors=[],documents=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.url().endsWith("/content"))documents.push(r.url());});
  await page.setViewportSize({width:390,height:844});
  await signIn("馆员");
  await open();
  await grid.locator("[aria-current] .issueArt img").waitFor();
  await dialog.locator(".issueHero .jacket img").waitFor();
  check(await dialog.locator(".issueHero .jacket img").evaluate(i=>i.naturalWidth>0),"dedicated cover");
  check(await grid.locator("img").count()<24,"offscreen requests");
  const current=grid.locator("[aria-current]");
  for(const [width,height] of [[320,568],[390,844],[568,320],[740,360],[844,390],[900,560],[1280,820]]){
    await page.setViewportSize({width,height});
    await nextFrame();
    const issue=await grid.evaluate(g=>{
      const box=g.getBoundingClientRect(), d=g.closest("dialog");
      if(g.scrollWidth>g.clientWidth || d.scrollWidth>d.clientWidth || d.scrollHeight>d.clientHeight+1)return "overflow";
      const rect=b=>b.getBoundingClientRect(),selected=rect(g.querySelector("[aria-current]"));
      if(selected.top<box.top-1 || selected.bottom>box.bottom+1)return "selection";
      for(const b of g.querySelectorAll("button[data-index]")){
        const tile=rect(b),a=rect(b.querySelector(".issueArt")),label=rect(b.querySelector(".issueName"));
        if(a.width<40 || tile.height<44 || a.top<tile.top-1 || label.bottom>tile.bottom+1 ||
          (a.right>label.left+1 && a.bottom>label.top+1))return "overlapping title "+b.dataset.number;
      }
      const x=selected.x+selected.width/2,y=selected.y+selected.height/2;
      if(document.elementFromPoint(x,y)?.closest("button")!==g.querySelector("[aria-current]"))return "hit test";
    });
    check(!issue,width+"x"+height+" "+issue);
  }
  await page.setViewportSize({width:390,height:844});await nextFrame();
  const view=async()=>grid.evaluate(g=>{
    const b=g.getBoundingClientRect();
    return [...g.querySelectorAll("[data-index]")].filter(tile=>{
      const r=tile.getBoundingClientRect();return r.top>=b.top-1 && r.bottom<=b.bottom+1;
    }).map(tile=>tile.dataset.index);
  });
  await grid.hover();await page.mouse.wheel(0,950);
  await page.waitForFunction(()=>{const g=document.querySelector(".issueTiles");return g.scrollTop+g.clientHeight>=g.scrollHeight-2;});
  const last=await view();
  check(last.includes("48") && !last.includes("33"),"manual scroll "+last);
  await click(preview);
  check(await preview.getAttribute("aria-pressed")==="false" && !await grid.locator(".issueArt").count(),"number mode");
  await click(preview);await nextFrame();
  check((await view()).includes("48"),"switch lost manual position");
  await click(dialog.getByText("定位上次"));await nextFrame();
  check((await view()).includes("38") && await current.getAttribute("data-number")==="38","locate");
  const copies=async()=>grid.locator('[data-number="72"]').evaluateAll(nodes=>
    nodes.map(n=>[n.dataset.index,n.querySelector(".issueName").textContent]));
  const group=dialog.locator(".issueTabs button").filter({hasText:/49–72|72–49/});
  await click(group);
  const before=await copies();
  check(before.length===2 && before[0][1]!==before[1][1],"duplicate label");
  await click(dialog.getByRole("button",{name:"筛选与排序"}));
  await click(dialog.getByText("正序 ↑"));await click(group);
  check(JSON.stringify(await copies())===JSON.stringify(before.reverse()),"copy numbers changed on sort");
  await click(preview);await close();
  check(!await grid.count(),"directory images leaked on close");
  await page.reload();await $("#homeIssues").waitFor();await open();
  check(!await grid.locator(".issueArt").count() && await $("#homeIssues .issueArt").count(),"directory preference lost or changed home");
  await close();
  await click($("#moreViews"));await click($("#memberSecurity"));await click($("#logout"));
  await signIn("新成员");await open();
  await grid.locator(".issueArt img").first().waitFor();
  check(await preview.getAttribute("aria-pressed")==="true","preference crossed accounts");
  check(!errors.length && !documents.length,"unexpected full download or script errors "+errors.join());
  return "directoryArtOK";
}
