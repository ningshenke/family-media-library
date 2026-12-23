async page=>{
  page.setDefaultTimeout(14000);
  const $=s=>page.locator(s);
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function click(b){await idle();await b.click();await idle();}
  const press=s=>click($(s));
  const button=name=>click($("#organizer").getByRole("button",{name,exact:true}));
  const titles=()=>$(".orgText strong").allTextContents();
  const checked=()=>$(".orgPick input:checked").count();
  const tab=space=>press('[data-space="'+space+'"]');
  const save=async name=>{
    if(name){await $("#orgFields input").fill(name);await press("#orgFields .orgNew");}
    await press("#orgSave");
    check(!await $("#orgEdit").isVisible(),"editor still open "+await $("#orgError").innerText());
  };
  const fit=async()=>{
    const dims=await page.evaluate(()=>["organizer","orgScroll","orgTools","orgStrip","orgBatch","orgGroup"]
      .map(id=>document.getElementById(id)).filter(n=>n.scrollWidth>n.clientWidth+1 ||
        n.id==="orgScroll" && n.clientHeight<75).map(n=>[n.id,n.scrollWidth,n.clientWidth,n.clientHeight]));
    check(!dims.length,"unusable controls "+JSON.stringify(dims));
    check(await $("#orgRefresh").evaluate(n=>{
      const range=document.createRange();
      range.selectNodeContents(n);
      return range.getClientRects().length===1;
    }),"refresh label split across lines");
  };
  const selection=async n=>check((await $("#orgBatch").innerText()).includes("("+n+")"),"expected "+n);
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#moreViews");await press("#openOrganizer");
  await $("#orgKind").selectOption("comics");await idle();
  await $("#orgQuery").fill("山间游记");await idle();
  check((await titles()).slice(0,12).every((t,i)=>t==="第"+(i+1)+"话"),"numeric issue order");
  await press("#orgAll");await selection(241);
  await $(".orgPick input").nth(1).uncheck();await selection(240);
  await press('[data-layout="details"]');await selection(240);
  check(await checked()===47,"lost exclusion across layout");
  for(const [width,height] of [[320,568],[390,844],[844,390],[1280,800],[360,780]]){
    await page.setViewportSize({width,height});await fit();
  }
  await button("下一页");check(await checked()===48,"page two not checked");
  await button("取消本页");await selection(192);
  await button("选中本页");await selection(240);
  await $("#orgPages input").fill("6");await button("跳转");
  check(await checked()===1 && (await titles())[0]==="第241话","last page");
  await $(".orgPick input").first().uncheck();await selection(239);
  await button("加入文件夹");
  check((await $("#orgFields").innerText()).includes("已排除 2 项"),"missing exceptions");
  await save("整套选读");
  await tab("folder");await press(".orgFolder");
  check((await $("#orgCount").innerText()).includes("239 项"),"work count");
  check(!(await titles()).includes("第2话"),"excluded item returned");
  await press("#orgAll");await button("加标签");await save("暂存漫画");
  await press("#orgAll");await button("隐藏");
  check((await $("#orgEdit").innerText()).includes("239 项"),"missing hide confirmation");
  await press("#orgCancel");await selection(239);
  await button("隐藏");await save();
  check(await $(".orgCard").count()===0,"files still visible");
  await tab("hidden");await press("#orgAll");await click($("#orgBatch").getByRole("button",{name:"取消单独隐藏"}));await save();
  check(await $(".orgCard").count()===0,"hidden files not restored");
  await tab("tag");await press(".orgFolder");
  await press("#orgAll");await button("移除标签");await save();
  check(await $(".orgCard").count()===0,"tag members remained");
  await tab("folder");await press(".orgFolder");
  check((await $("#orgCount").innerText()).includes("239 项"),"lost folder membership");
  await press("#orgAll");await $("#orgOrder").selectOption("reverse");await idle();
  check(!await $("#orgBatch").isVisible() && (await titles())[0]==="第240话","descending or stale selection");
  await press("#orgAll");await $("#orgQuery").fill("第3话");await idle();
  check(!await $("#orgBatch").isVisible() && await $(".orgCard").count()===1,"changed filter");
  await tab("all");await $("#orgQuery").fill("000061");await idle();
  await button("打开 合成藏书 000061");await $("#reader").waitFor();await press("#back");
  await $("#organizer[open] .orgCard").first().waitFor();
  check(await $("#orgOrder").inputValue()==="reverse" && await $("#orgQuery").inputValue()==="000061","lost sort");
  check(!errors.length,errors.join(","));
  return {organizerAllOK:true};
}
