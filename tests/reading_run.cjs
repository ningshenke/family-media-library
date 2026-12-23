async page=>{
  page.setDefaultTimeout(8000);
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async s=>{await idle();await $(s).first().click();await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const at=async(title,index)=>{
    await idle();
    const state=await page.evaluate(()=>[reading?.book.title,readingList.current()?.item.index,readingList.current()?.total]);
    check(state[0]===title && state[1]===index && state[2]===3,JSON.stringify(state));
  };
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await click("#moreViews");await click("#openOrganizer");
  const resume=".orgResumeRun";
  if(!await $(resume).count()){
    await click('[data-space="folder"]');await click(".orgFolder");
    await $("#orgKind").selectOption("books");await idle();
    await $("#orgOrder").selectOption("title");await idle();
    for(const n of [1,47])await click('[aria-label="选择 小记'+n+'"]');
    await click("#orgNext");
    await click('[aria-label="选择 小记49"]');
    await click("#orgBatch .orgPlay");
    await $(".orgStart input").fill("2");await click("#orgSave");
    await at("小记47",1);
    check(await page.evaluate(()=>reading.offset===100),"original offset");
    check(!errors.length,errors.join(";"));
    return "listSaved";
  }
  for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
    await page.setViewportSize({width,height});
    await $(resume).scrollIntoViewIfNeeded();
    check(await $(resume).evaluate(b=>{
      const r=b.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight && r.right<=innerWidth &&
        b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),"resume inaccessible "+width);
  }
  await click(resume);
  check((await $(".orgRunTitle").innerText())==="小记47" &&
    (await $("#orgFields").innerText()).includes("随身读 · 第 2 / 3 项"),"wrong list");
  await click("#orgCancel");await click(resume);
  await click("#orgSave");await at("小记47",1);
  check(await page.evaluate(()=>reading.offset===100 && reading.text.includes("青石板")),"lost chapter");
  await click("#comicIssue");
  check(!/小记2\D/.test(await $(".orgReadingItems").innerText()),"other books leaked into selection");
  await click(".orgReadingItems button:nth-child(3)");await at("小记49",2);
  await click("#back");
  check((await $("#orgCount").innerText()).includes("第 2 / 2 页") &&
    await $("#orgKind").inputValue()==="books" && await $("#orgOrder").inputValue()==="title" &&
    await page.evaluate(()=>document.activeElement.getAttribute("aria-label")==="打开 小记49"),"lost original folder page");
  await click('[data-space="all"]');await click(resume);
  check((await $(".orgRunTitle").innerText())==="小记49","latest switch not saved");
  // A second device resumes this list between the preview and our click.
  await page.evaluate(async()=>{
    const current=await api("/me/organizer?page=0&order=series");
    const request={owner:current.owner,revision:current.readingRun.revision};
    const saved=await api("/me/organizer/reading","POST",{...request,change:{op:"resume"}});
    const plan=await api("/me/organizer/playback","POST",{scope:saved.scope,index:0});
    await api("/me/organizer/reading","POST",{...request,change:{op:"remember",
      scope:saved.scope,index:0,book:plan.reading[0].id}});
  });
  await click(".orgForgetRun");await click("#orgSave");
  check((await $("#orgError").innerText()).includes("已变化"),"replaced a later list");
  await click("#orgCancel");await click("#orgRefresh");await click(resume);
  check((await $(".orgRunTitle").innerText())==="小记1","newer selection missing");
  await click(".orgForgetRun");await click("#orgCancel");await click(resume);
  await click(".orgForgetRun");await click("#orgSave");
  await click("#orgRefresh");
  check(!await $(resume).count(),"stale list after clear");
  check(!errors.length,errors.join(";"));
  return "listResumed";
}
