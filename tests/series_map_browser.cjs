async page=>{
  page.setDefaultTimeout(6000);
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()!=="GET" && /\/(progress|reading-status|shelf|opened)$/.test(r.url()))writes.push(r.url());
  });
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const open=async title=>{
    await idle();
    await $("#books .seriesVolume").filter({hasText:title}).locator(".issuePicker").click();
    await $("#issueBrowser").waitFor();
    check(await $("#issueTitle").innerText()===title,"wrong group");
  };
  const selected=async index=>page.waitForFunction(i=>document.activeElement?.dataset.index===String(i),index);
  const map=".directoryMapToggle";
  const states=async()=> (await $("#directoryMap .issueCounts strong").allTextContents()).join();
  const escape=()=>page.keyboard.press("Escape");
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await click("#jumpShelf");
  await open("江上行");
  check(await $(map).isHidden(),"full map in shelf subset");
  check(await $(".issueGaps").isHidden(),"off-shelf gaps in a finished shelf subset");
  await click(".issueModes input[value=strip]");
  await $("#issueBrowser").getByRole("button",{name:"查看全套"}).click();
  await selected(38);
  check(await $(".issueModes input[value=strip]").isChecked() &&
    await $(".issueStart .primary").innerText()==="连读打开","lost mode");
  const href=await $(".issueDownload").getAttribute("href");
  await click('.issueRanges [aria-label="下一个话数区间"]');
  const tab=()=>$(".issueTabs [aria-pressed=true]").innerText();
  check(await tab()==="49–72","wrong tab");
  await click(map);
  check(await states()==="3,2,151","wrong state counts "+await states());
  const blocks="#directoryMap .issueBlocks";
  for(const [width,height] of [[320,568],[390,844],[568,320],[844,390],[768,920],[900,560],[1366,890],[390,844]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const problem=await $("#issueBrowser").evaluate(d=>{
      const box=d.getBoundingClientRect();
      if(d.scrollWidth>d.clientWidth+1 || d.scrollHeight>d.clientHeight+1)return "dialog";
      if(d.querySelector("#directoryMap").scrollWidth>d.querySelector("#directoryMap").clientWidth+1)return "map";
      for(const el of d.querySelectorAll(".issueStart > *, .directoryMapToggle, .issueClose, #directoryMap .issueCounts button")){
        const r=el.getBoundingClientRect();
        if(r.left<box.left || r.right>box.right+1 || r.width<40 || r.height<40 ||
           !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))return el.outerHTML.slice(0,96);
      }
      if(!d.querySelector(".issueShelf svg").getBoundingClientRect().width)return "shelf icon";
    });
    check(!problem,"map "+width+" "+problem);
  }
  await click("#directoryMap .issueBlockNav button:last-child");
  check((await $(blocks).innerText()).includes("145–156"),"last range");
  await escape();await $("#directoryMap").waitFor({state:"hidden"});
  check(await tab()==="49–72" && await $(map).evaluate(b=>document.activeElement===b),"lost browsing place");
  await click(map);await $(blocks+" button").nth(2).click();await selected(49);
  check(await $('.issueTiles [data-number="72"]').count()===2 &&
    !await $('.issueTiles [data-number="71"]').count(),"wrong copies");
  await click(map);await click('#directoryMap .issueCounts [data-kind="new"]');await selected(3);
  check(await $('.issueFilters [data-kind="new"]').getAttribute("aria-pressed")==="true","unread filter");
  await click(map);await $("#issueBrowser").getByText("定位上次").click();await selected(38);
  check(await $(".issueDownload").getAttribute("href")===href,"lost resume");
  await click(".issueShelf");await escape();await $("#readingMenu").waitFor({state:"hidden"});
  check(!writes.length && await $("#issueBrowser").isVisible(),"cancel changed data or lost context");
  await click(".issueShelf");await $("#readingMenu").getByText("挑选分话").click();
  await click('#pickIssues [aria-label="第039话"]');
  await click("#pickIssues .primary");await $("#issueBrowser").waitFor({state:"hidden"});
  check(writes.length===1 && writes[0].endsWith("/shelf"),"unexpected write");
  await click('#navigation [data-view="library"]');
  const jump=$("#books .seriesVolume").filter({hasText:"江上行"}).locator(".missedIssues");
  check(await jump.innerText()==="漏读 66 话","gap includes missing 71 or a finished copy of 72");
  await jump.click();await selected(3);
  check(await $(".issueDownload").getAttribute("href")===href && writes.length===1,"jump replaced saved position");
  await escape();
  await open("下卷");await click(map);
  check(await states()==="0,1,1","mixed groups");
  await click('#directoryMap .issueCounts [data-kind="reading"]');
  check(await $(".issueTiles [aria-current]").getAttribute("data-number")==="38","wrong shared file");
  await escape();await open("江上行");
  check(await $(".issueDownload").getAttribute("href")===href,"changed original group");
  await click(".issueStart .primary");
  await page.waitForFunction(()=>{
    const img=document.querySelector('#stripPages img[data-issue="38"][data-page="2"]');
    if(!img?.naturalWidth)return false;
    const rect=img.getBoundingClientRect();
    return Math.abs((document.querySelector("#stripView").getBoundingClientRect().top-rect.top)/rect.height-.325)<.015;
  });
  check(!errors.length,errors.join(", "));
  return "seriesMapOK";
}
