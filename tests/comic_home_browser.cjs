async page=>{
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const toggle=$(".issueToggle"),grid=$("#homeIssueGrid"),total=$("#seriesPageCount");
  async function login(name){
    await $("#name").fill(name);await $("#password").fill(FIXTURE_PASSWORD);
    await $("#enter").click();await toggle.waitFor({timeout:5000});await idle();
  }
  async function logout(){
    await $("#logout").evaluate(b=>b.click());
    await $("#enter").waitFor({timeout:4500});await idle();
  }
  await page.setViewportSize({width:390,height:844});
  await login("馆员");
  const first=await $("#lastReading").getAttribute("data-book");
  const read=()=>page.evaluate(id=>api("/books/"+id),first);
  const saved=await read();
  for(const [width,height] of [[390,844],[320,668],[320,568],[721,640],[1280,800]]){
    await page.setViewportSize({width,height});
    check(await page.evaluate(()=>{
      if(document.documentElement.scrollWidth>innerWidth)return false;
      const boxes=["[data-direction=prev]",".primary","[data-direction=next]"].map(q=>
        document.querySelector("#lastReading .nearbyIssues "+q).getBoundingClientRect());
      const tallPhone=innerWidth<=720 && innerHeight>=630;
      const controls=tallPhone
        ? !boxes[0].width && !boxes[2].width && boxes[1].height>=44 &&
          boxes[1].width>=document.querySelector("#lastReading .bookFoot").clientWidth-1
        : boxes.every((b,i)=>b.height>=44 && b.width>=44 && b.y===boxes[0].y &&
          (!i || boxes[i-1].right<=b.left));
      return controls &&
        Array.from(document.querySelectorAll("#lastReading button,#homeIssues .issuePageBar button")).every(b=>{
          if(!b.getClientRects().length)return true;
          const r=b.getBoundingClientRect();
          return b.scrollWidth<=b.clientWidth+1 &&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b;
        });
    }),"blocked comic actions at "+width);
    check(await total.isHidden() && await $(".overallPercent").innerText()==="全套位置 28%","wrong scope on percentage");
    await $(".currentIssue").click();
    check(await total.isVisible() && (await total.innerText()).includes("113 / 407 页"),"overall position");
    await $(".currentIssue").click();
  }
  await page.setViewportSize({width:390,height:844});
  await $(".nearIssues").waitFor();
  check((await $(".currentIssue").innerText()).includes("第 38 话 · 第 2 / 3 页"),"Unreadable current number");
  check(await toggle.innerText()==="附近分话","wrong toggle label");
  await toggle.click();await idle();
  check(await $(".nearbyIssues .adjacentStep:visible").count()===2,"Folding removed both ways to move");
  const more=$("#lastReading").getByRole("button",{name:"漫画选项",exact:true});
  await more.click();await idle();
  check(await $("#readingMenu .readingAlternate").innerText()==="切到单页" &&
    await $(".issueMode").isVisible() && await $(".issueArtToggle").isVisible(),"No options for folded grid");
  await page.keyboard.press("Escape");await idle();
  check(await more.evaluate(el=>el===document.activeElement) && await grid.isHidden(),"Menu lost focus or unfolded");
  await toggle.click();await idle();
  check(await $(".nearbyIssues .adjacentStep:visible").count()===0,"Unfolding left duplicate arrows");
  await page.setViewportSize({width:320,height:568});
  await $(".nearIssues").waitFor();
  const labels=()=>$(".issuePageList button").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("aria-label")));
  const near=["第036话","第037话","第038话","第039话","第040话"];
  check((await labels()).join()===near.join() && await $(".issueRanges").isHidden(),"not centered on latest issue");
  await $(".issueSettings").click();await idle();
  await $(".issueMode").click();await idle();
  check((await labels()).length===8 && await $(".issueRanges").isVisible(),"cannot show grouped shortcuts");
  await $(".issueRanges [aria-label=下一组选话]").click();
  await toggle.click();await idle();
  check(await grid.isHidden() && await $(".returnIssue").isHidden() &&
    (await toggle.getAttribute("aria-expanded"))==="false","collapse left controls behind");
  await $(".jumpToIssue").click();
  const number=$("#issueBrowser").getByPlaceholder("输入话号");
  check(await number.evaluate(field=>field===document.activeElement),"direct number focus");
  await number.fill("71");await number.press("Enter");
  await $(".issueMatches button").first().waitFor({timeout:4000});
  check((await $("#issueBrowser").innerText()).includes("没有第 71 话"),"gap opened a different issue");
  await page.keyboard.press("Escape");await idle();
  await page.reload();await toggle.waitFor();await idle();
  check(await grid.isHidden() && await $("#lastReading .primary").isVisible(),"lost folded preference");
  await $("#homeIssues .homePick").click();
  await $("#issueBrowser").waitFor();await page.keyboard.press("Escape");await idle();
  const now=await read();
  check(now.revision===saved.revision && now.imageY===saved.imageY,"browsing changed reading progress");
  await logout();await login("新成员");
  check(await grid.isVisible() && (await labels()).length===5 && await $("#lastReading .primary").innerText()==="开始阅读",
    "another member inherited folded view or reading position");
  await logout();await login("馆员");
  check(await grid.isHidden(),"sign-in lost personal preference");
  await toggle.click();await idle();
  check(await grid.isVisible() && await $(".issuePageList [aria-current]").getAttribute("aria-label")==="第038话",
    "reopening grid lost location");
  check((await labels()).length===8,"member group preference lost");
  await $(".issueSettings").click();await idle();
  await $(".issueMode").click();await idle();
  check((await labels()).join()===near.join(),"nearby mode did not return to saved file");
  return {comicHomeOK:true};
}
