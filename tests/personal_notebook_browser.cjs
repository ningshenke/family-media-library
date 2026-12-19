async page=>{
  page.setDefaultTimeout(6200);
  const $=s=>page.locator(s);
  const check=(value,why)=>{if(!value)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await (typeof s==="string"?$(s):s).click();await idle();};
  const kind=k=>click('#noteKind [data-kind="'+k+'"]');
  const query=async q=>{await $("#noteTerm").fill(q);await $("#noteTerm").press("Enter");await idle();};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function login(name){
    await $("#name").fill(name);await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
    await $("#collection").waitFor();await idle();
  }
  await page.setViewportSize({width:390,height:844});
  await login("馆员");
  const entries=$("#personalNotes .entry");
  await click("#showNotes");
  check(await entries.count()===40,"first group");
  await kind("note");await query("月亮🌙");
  check(await entries.count()===1 && await $(".entryThought mark").innerText()==="月亮🌙" &&
    await $(".entryThought b").count()===0,"query highlight or unsafe markup");
  await click(".entryTags button");
  check(await $("#noteCriteria button").count()===2,"tag + keyword");
  await click(".entryBook");
  check(await $("#noteCriteria button").count()===3 && await $("#bookReview").isVisible(),"book scope");
  await click($("#noteCriteria button").last());await kind("highlight");
  check(await entries.count()===1 && await $(".entryQuote").innerText()==="灯影🌙","exact tag and highlight");
  await kind("bookmark");
  check(await entries.count()===40 && await $("#noteCriteria button").count()===1,"bookmark clears tag");
  await query("第0行");
  check(await entries.count()===1 && await $(".entryQuote mark").innerText()==="第0行","bookmark search");
  await query("不可能匹配的词");
  check(await $(".emptyNotes").isVisible(),"empty filter");
  await click(".emptyNotes button");
  check(await $("#noteTerm").inputValue()==="" && await $("#noteBook").inputValue()==="","reset");
  for(const w of [320,390,768,1160,1350]){
    await page.setViewportSize({width:w,height:740});
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      document.querySelector(".entryQuote").getBoundingClientRect().top<340),"layout "+w);
  }
  await page.setViewportSize({width:390,height:844});
  await click("#notesBack");
  await click($("#books .volumeMenu").first());
  await click($("#bookPanel").getByRole("button",{name:"本书笔记"}));
  check(await $("#noteBook").inputValue()!=="" && await entries.count()===40,"from book details");
  await kind("bookmark");await click("#nextNotes");
  check(await entries.count()===46,"second group");
  const source=entries.filter({has:page.locator(".entryQuote", {hasText:/^第0行/})});
  const key=await source.getAttribute("data-key");
  await click(source.locator(".resultButton"));
  check((await $("#text .passageFocus").first().innerText()).startsWith("第0行"),"land on quote");
  await click("#back");
  check(await entries.count()===46 && await $("#noteBook").inputValue()!=="" &&
    await page.evaluate(key=>{
      const btn=document.activeElement,r=btn.getBoundingClientRect();
      return btn.closest(".entry")?.dataset.key===key && r.bottom>0 && r.top<innerHeight-65;
    },key),"restore second group and focus");
  await click("#notesBack");
  let intercepted=false;
  await page.route(url=>url.pathname==="/api/v1/me/notebook/books",route=>{
    intercepted=true;return route.abort();
  },{times:1});
  await click("#showNotes");
  check(intercepted,"missing catalog request");
  check(await entries.count()===0 && await $("#noteBook option").count()===0 &&
    await $("#noteFiles").evaluate(el=>el.inert),"failed load shows stale rows");
  await click("#personalNotes button");await click("#nextNotes");
  check(await entries.count()===50 && await entries.locator(".resultButton").count()===50,"colliding ids");
  await click("#profileMenu summary");await click("#memberSecurity");await click("#logout");
  await login("家人");
  await click("#showNotes");
  check(await entries.count()===0 && await $(".emptyNotes").isVisible() &&
    !await $("#noteCriteria").innerText() && !await $("#personalNotes").evaluate(el=>el.innerText.includes("灯影")),"account isolation");
  check(!errors.length,errors.join(";"));
  return "notebookOK";
}