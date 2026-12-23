async page=>{
  page.setDefaultTimeout(9000);
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async s=>{await idle();await $(s).first().click();await idle();};
  const filter=async kind=>{await $("#orgKind").selectOption(kind);await idle();};
  const start=async(at=1,pick=false)=>{
    await press(pick?"#orgBatch .orgPlay":"#orgGroup .orgPlay");
    await $("#orgEdit[open]").waitFor();
    const number=$("#orgFields .orgStart input");
    check(await number.isVisible(),"missing start");
    await number.fill(String(at));await press("#orgSave");
    check(!await $("#orgEdit").isVisible(),"could not start");
  };
  const now=async(title,at)=>{
    await idle();
    const actual=await page.evaluate(()=>[reading?.book.title,reading?.page,readingList.current()?.item.index,document.activeElement.id,document.activeElement.tagName,scrollY,
      document.getElementById("status")?.textContent]);
    check(actual[0]===title && (at==null || actual[1]===at),"expected "+title+" "+at+" got "+JSON.stringify(actual));
  };
  const turn=async key=>{await page.keyboard.press(key);await idle();};
  const picker=async index=>{
    await press("#comicIssue");
    await $("#orgReading input").fill(String(index));
    await press("#orgReading .primary");
  };
  let stage="login";
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await press("#moreViews");await press("#openOrganizer");
    await press('[data-space="folder"]');await press(".orgFolder");
    stage="text across pages";
    await filter("books");
    stage="find a starting book";
    await press("#orgGroup .orgPlay");
    const number=$(".orgStart input"),search=$(".orgPicker input");
    await number.fill("48");
    await page.waitForFunction(()=>document.querySelector(".orgStartSummary strong")?.textContent.includes("小记48"));
    await press(".orgFindStart");
    await $(".orgPickRows [aria-current]").waitFor();
    check((await $(".orgPickRows [aria-current]").innerText()).includes("小记48"),"wrong page for 48");
    check((await $(".orgRecent").innerText()).includes("小记47"),"missing recent record");
    await press(".orgPickPages button:last-child");
    await page.waitForFunction(()=>document.querySelectorAll(".orgPickRows button").length===2);
    check((await $(".orgPickRows").innerText()).includes("小记50"),"last page");
    await press(".orgPickPages button:first-child");
    await $(".orgPickRows [aria-current]").waitFor();
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      check(await $("#orgEdit").evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.scrollHeight<=d.clientHeight+1 &&
        d.getBoundingClientRect().bottom<=innerHeight+1 && d.querySelector(".orgPickRows").clientHeight>=80),
        "picker overflow "+width);
    }
    await page.keyboard.press("Escape");
    check(await number.inputValue()==="48" && await $(".orgFindStart").isVisible(),"back lost start");
    await press(".orgFindStart");
    await $(".orgRecent button").click();
    check(await number.inputValue()==="47","resume did not choose recent work");
    await press(".orgFindStart");
    await search.fill("无此标题");
    await page.waitForFunction(()=>document.querySelector(".orgPicker p").textContent.includes("没有匹配项"));
    let release;
    const blocked=new Promise(resolve=>{release=resolve;});
    await page.route("**/me/organizer/starts",async route=>{
      if(route.request().postDataJSON().q==="小记1")await blocked;
      await route.continue().catch(()=>{});
    });
    const started=page.waitForRequest(req=>req.url().endsWith("/organizer/starts") && req.postDataJSON().q==="小记1");
    await search.fill("小记1");await started;
    await search.fill("小记48");
    await $(".orgPickRows button").first().waitFor();
    release();
    check(await $(".orgPickRows button").count()===1 &&
      (await $(".orgPickRows").innerText()).includes("小记48"),"wrong results after quick search");
    await search.press("Enter");
    check(await number.inputValue()==="48" && await $("#orgSave").isEnabled(),"wrong start after search");
    await press("#orgSave");await now("小记48");
    await page.waitForFunction(()=>["text","flowText"].some(id=>document.getElementById(id)?.innerText.includes("第48篇短文")),null,{timeout:4000});
    await turn("PageDown");await now("小记49");
    await turn("PageUp");await now("小记48");
    await picker(47);await now("小记47");
    check(await page.evaluate(()=>reading.offset===100 && reading.text.includes("青石板")),"lost chapter or offset");
    await picker(50);await now("小记50");
    await turn("PageDown");await now("小记50");
    await press("#back");
    check((await $("#orgCount").innerText()).includes("第 2 / 2 页") &&
      await page.evaluate(()=>document.activeElement.getAttribute("aria-label")==="打开 小记50"),"lost page two");
    stage="comic";
    await filter("comics");await start();await now("第1话",0);
    await press("#next");await now("第1话",1);
    await press("#next");await now("第3话",1);
    check(await $("#next").isDisabled(),"escaped last issue");
    await press("#comicPrevIssue");await now("第1话",1);
    await press("#readStrip");await $("#strip[open]").waitFor();
    stage="strip";
    check((await $("#stripIssue").innerText()).includes("1 / 2"),"missing strip list");
    await press("#stripNextIssue");await now("第3话",1);
    await press("#comicPrevIssue");await $("#strip[open]").waitFor();
    await press("#stripIssue");await press(".orgReadingItems button:nth-child(2)");await now("第3话",1);
    await press("#back");
    stage="selected";
    await press('[data-space="tag"]');await press(".orgFolder");
    for(const n of [3,1])await press('[aria-label="选择 小记'+n+'"]');
    await start(1,true);await now("小记1");
    await page.setViewportSize({width:320,height:568});
    await press("#openChapters");
    check(await $("#orgChapterList").isVisible() && await $("#readingSheet").evaluate(n=>n.scrollWidth<=n.clientWidth+1),"missing list on dock");
    await press("#orgChapterList");
    check(await $(".orgReadingItems button").count()===2 &&
      await $("#orgReading").evaluate(n=>n.scrollWidth<=n.clientWidth+1),"overflow or escaped subset");
    await press("#orgReading header button");
    await page.waitForFunction(()=>!document.getElementById("orgReading") && document.getElementById("flowText")?.innerText.includes("第1篇短文"));
    await press("#comicIssue");await press("#orgReading header button");
    await turn("PageDown");await now("小记3");
    stage="stale";
    await page.evaluate(async()=>{
      const path="/me/organizer", before=await api(path);
      const id=before.files.find(f=>f.title==="小记1").id;
      await api(path,"PUT",{owner:before.owner,revision:before.revision,
        change:{op:"hide",hidden:true,files:[{kind:"books",id}]}});
    });
    await picker(1);
    check((await $("#orgReading [role=alert]").innerText()).includes("已变化"),"stale item was not blocked");
    await now("小记3");
    await press("#orgReading header button");await press("#back");
    check(await $(".orgCard").count()===2,"stale tag on return");
    await press('[data-space="all"]');
    await press(".orgResumeRun");
    check((await $("#orgFields").innerText()).includes("已变化") &&
      !(await $("#orgFields").innerText()).includes("小记"),"exposed stale list");
    await press("#orgSave");await press("#orgSave");
    check(!await $(".orgResumeRun").count(),"could not forget stale list");
    check(!errors.length,errors.join(","));
    return {readingListOK:true};
  }catch(e){
    const detail=await page.evaluate(()=>[document.body.dataset.panel,...["orgMessage","orgError","status","orgCount","text","flowText","chapter","readBook"].map(id=>document.getElementById(id)?.textContent)]);
    throw Error(stage+" "+errors.join(",")+" "+JSON.stringify(detail)+" "+e.message);
  }
}
