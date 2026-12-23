async page=>{
  page.setDefaultTimeout(7500);
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const press=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  await size(360,780);
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await press("#moreViews");await press("#openOrganizer");
  const content=async()=>$(".orgFacts").innerText();
  const named=key=>$(".orgCard").filter({hasText:"合成藏书 "+key});
  const click=async n=>{await idle();await n.click();await idle();};
  const restart=async()=>{
    await page.reload();
    await $("#organizer[open]").waitFor();
    await idle();
  };
  const update=change=>page.evaluate(async edit=>{
    const home="/me/organizer",data=await api(home);
    if(edit.index!=null){
      edit.files=[{kind:"books",id:data.files.find(f=>f.title==="合成藏书 "+edit.index).id}];
      delete edit.index;
    }else edit.group=data.groups[0].id;
    await api(home,"PUT",{owner:data.owner,revision:data.revision,change:edit});
  },change);
  for(const layout of ["list","grid"]){
    await press('[data-layout="'+layout+'"]');
    await $("#orgQuery").fill("000106");await idle();
    await restart();
    check(await $(".org-"+layout+" .orgCard").count()===1 && await named("000106").count()===1,
      "lost "+layout+" layout or filter");
    await $("#orgQuery").fill("");await idle();
  }
  await press('[data-space="folder"]');
  await $("#orgFind").fill("秋");
  await press(".orgFolder");await press('[data-layout="details"]');
  await $("#orgKind").selectOption("books");await idle();
  await $("#orgQuery").fill("合成藏书");await idle();
  await press("#orgNext");
  const target=named("000048");
  await click(target.locator(".orgMore"));
  await update({op:"hide",hidden:true,index:"000000"});
  await restart();await $(".orgFacts").waitFor();
  check((await content()).includes("合成藏书 000048"),"restored different detail");
  await press("#orgCancel");
  check((await $("#orgNumber").textContent()).startsWith("1") && await $("#orgQuery").inputValue()==="合成藏书" &&
    await $("#orgKind").inputValue()==="books" && (await $("#orgGroup").innerText()).includes("秋日"),"lost folder or filter");
  const center=()=>target.evaluate(n=>{
    const r=n.getBoundingClientRect(),win=n.closest("#orgScroll").getBoundingClientRect();
    return r.top>=win.top && r.bottom<=win.bottom+1;
  });
  check(await center(),"anchored row not visible");
  await click(target.locator("input"));
  await $("#orgBatch").getByRole("button",{name:"加标签"}).click();
  await $("#orgFields input").fill("不要保存");
  await restart();
  check(!await $("#orgEdit").isVisible() && !await $("#orgBatch").isVisible() &&
    !await $(".orgPick input:checked").count(),"draft or selection replayed");
  check(await center(),"lost scroll offset");
  await click(target.locator(".orgMore"));
  await update({op:"hide",hidden:true,index:"000048"});
  await restart();
  check(!await $("#orgEdit").isVisible() && !await target.count(),"reopened hidden file");
  await click($("#orgGroup .orgBack"));
  check(await $("#orgFind").inputValue()==="秋","lost group lookup");
  await press(".orgFolder");
  await update({op:"remove"});
  await restart();
  check(await $("#orgDirectory").isVisible() && !await $(".orgCard").count(),"stale folder");
  await press('[data-space="hidden"]');await click(target.locator(".orgMore"));
  await page.reload();await $("#moreViews").waitFor();await idle();
  check(!await $("#organizer").isVisible(),"hidden space restored");
  await update({op:"create",category:"tag",name:"稍后",index:"000060"});
  await press("#moreViews");await press("#openOrganizer");
  await press('[data-space="tag"]');await press(".orgFolder");
  await click(named("000060").locator(".orgMore"));
  await update({op:"hideTag",hidden:true});
  const lookup=page.waitForResponse(r=>r.url().endsWith("/me/organizer/restore"));
  await page.reload();await (await lookup).finished();await idle();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  check(!await $("#organizer").isVisible(),"restored a tag hidden on another device");
  await press("#moreViews");await press("#openOrganizer");
  // Do not pop the old detail over the user after they already resumed browsing.
  await click(named("000010").locator(".orgMore"));
  let release;
  const gate=new Promise(resolve=>release=resolve);
  await page.route("**/me/organizer/restore",async route=>{await gate;await route.continue();},{times:1});
  const started=page.waitForRequest(r=>r.url().endsWith("/me/organizer/restore"));
  const finished=page.waitForResponse(r=>r.url().endsWith("/me/organizer/restore"));
  await page.reload();await started;
  try{await press("#moreViews");}finally{release();}
  await (await finished).finished();await idle();
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  check(!await $("#organizer").isVisible(),"late recovery interrupted browsing");
  await press("#openOrganizer");
  await $("#orgQuery").fill("000061");await idle();
  await click(named("000061").locator(".orgMore"));
  // Even another login of the same account must not inherit this task.
  await page.evaluate(async password=>{
    const response=await api("/auth/login","POST",{name:"sample",password});
    localStorage.setItem("reader.session",response.token);
  },FIXTURE_PASSWORD);
  await page.reload();await $("#moreViews").waitFor();await idle();
  check(!await $("#organizer").isVisible() && !await $("#orgEdit").isVisible(),"different session inherited task");
  check(!errors.length,errors.join(", "));
  return {recoveryOK:true};
}
