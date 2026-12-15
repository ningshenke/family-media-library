async page=>{
  page.setDefaultTimeout(5200);
  const $=sel=>page.locator(sel);
  const check=(test,why)=>{if(!test)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const tab=id=>click($('[data-section="'+id+'"]'));
  const change=(action,title)=>click($("#homeEditor").getByRole("button",{name:action+" · "+title,exact:true}));
  const current=()=>page.evaluate(()=>api("/me/home-layout"));
  const commit=async()=>{
    await click($(".editorFoot .primary"));
    await $("#homeEditor").waitFor({state:"hidden"});
    await $(".recentListLink").waitFor();
  };
  const recent=async()=>{await click($(".recentListLink"));await click($(".editRecent"));};
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  // Hold the media response until reading is visible. Its recent link would
  // otherwise move from the reading card to the music card during a tap.
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  await page.route(url=>url.pathname==="/api/v1/home" && url.searchParams.has("works"),
    async route=>{await gate;await route.continue();},{times:1});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  try{
    await $("#lastReading").waitFor();
    check(!await $(".recentListLink").count(),"recent link appears before its position is known");
  }finally{release();}
  await $("#watchShelfCards .mediaResume").first().waitFor();await idle();
  check(await $("#resumeStrip .recentListLink").isVisible(),"recent link missing after playback");
  // Click the summary at its visible coordinates. Clicking the menu item via
  // a locator would first scroll it into view, masking bottom-bar occlusion.
  async function menuCheck(name,nearBottom){
    const point=await page.evaluate(({name,nearBottom})=>{
      const trigger=document.querySelector("#"+name+" summary");
      const bottom=Math.min(...["rail","miniPlayer"].map(id=>{
        const r=document.getElementById(id).getBoundingClientRect();
        return r.height && r.top>0 ? r.top : innerHeight;
      }));
      const rect=trigger.getBoundingClientRect();
      scrollBy(0,rect.top-(nearBottom ? bottom-rect.height-14 : 15));
      const r=trigger.getBoundingClientRect();
      return {x:r.x+r.width/2,y:r.y+r.height/2};
    },{name,nearBottom});
    await page.mouse.click(point.x,point.y);
    // A toggle event is dispatched asynchronously. Wait for this placement,
    // not the height left on the element by a previous open in portrait.
    await page.waitForFunction(({name,nearBottom})=>{
      const m=document.getElementById(name);
      return m.open && m.hasAttribute("data-above")===nearBottom &&
        m.querySelector(":scope > div").style.maxHeight;
    },{name,nearBottom},{timeout:3000});
    const ok=await page.evaluate(({name,nearBottom})=>{
      const m=document.getElementById(name),list=m.querySelector(":scope > div");
      const r=list.getBoundingClientRect();
      const bottom=document.getElementById("rail").getBoundingClientRect().top;
      if(r.top<0 || r.bottom>bottom || r.height<60 || r.left<0 || r.right>innerWidth)return false;
      if(nearBottom && !m.hasAttribute("data-above"))return false;
      if(name==="bookActions"){
        const edit=document.getElementById("editHome"),b=edit.getBoundingClientRect();
        if(!edit.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)))return false;
      }
      return true;
    },{name,nearBottom});
    check(ok,"menu overlaps navigation or player: "+name+" "+nearBottom);
    await page.keyboard.press("Escape");
  }
  // The one-row shelf heading now leaves enough room below it on tall
  // phones. Exercise the upward fallback on a shorter portrait viewport.
  await page.setViewportSize({width:390,height:720});
  await menuCheck("bookActions",true);
  await menuCheck("shelfOptions",true);
  await page.setViewportSize({width:844,height:390});
  // Rotation switches the resume cards to two panels. Measure the summary
  // only after the short-screen layout has moved it to its new position.
  await $("#homeResume:not(.quickResume)").waitFor();
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await menuCheck("bookActions",false);
  await page.setViewportSize({width:390,height:844});
  await $("#homeResume.quickResume").waitFor();
  await page.evaluate(()=>scrollTo(0,0));
  const before=await current();
  await click($("#bookActions summary"));await click($("#editHome"));
  check(await $(".editorRow").count()===5,"should have one comic, one book and three media works");
  for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await $("#homeEditor").evaluate(d=>{
      const r=d.getBoundingClientRect();
      return r.top>=0 && r.bottom<=innerHeight+1 && d.scrollWidth<=d.clientWidth &&
        [...d.querySelectorAll(".editorTabs button,.editorFoot button:not([hidden]),.editorRow button")].every(b=>{
          const rect=b.getBoundingClientRect();
          return rect.height>=44 && rect.width>=44 && b.scrollWidth<=b.clientWidth+1;
        });
    }),"layout overflow at "+width);
  }
  await change("隐藏","青鸟");
  await page.keyboard.press("Escape");
  check((await current()).revision===before.revision,"cancel saved draft");
  await recent();await tab("order");
  await change("上移","影视");
  await commit();
  check(await $("#watchShelfCards .mediaResume").first().getAttribute("data-kind")==="videos","category order ignored");
  await recent();await tab("works");
  await change("置顶","云海行舟");await change("置顶","山河纪行");
  await tab("order");await change("上移","云海行舟");
  await commit();
  check(await $("#homeResume > :first-child").getAttribute("id")==="homeReading","pinned work order");
  const pinned=await current();
  if(await $(".resumePicker summary").isVisible())await click($(".resumePicker summary"));
  await click($('[data-resume="music"]'));
  check(await $("#watchShelfCards .spotlight [data-kind=music]").isVisible() &&
    (await current()).revision===pinned.revision,"temporary switch modified save");
  await page.reload();await $("#resumeStrip").waitFor();await idle();
  check(await $('[data-resume="books"]').getAttribute("aria-pressed")==="true","lost pinned reading after reload");
  // An earlier issue can be the saved key after this member reads on.
  const latest=await page.evaluate(async()=>{
    const saved=await api("/me/home-layout"),[comic]=await api("/comic-series");
    saved.layout.pinned[0]="books/"+comic.chapters[1].book;
    await api("/me/home-layout","PUT",saved);
    return comic.chapters[2].book;
  });
  await page.reload();await $("#watchShelfCards .mediaResume").first().waitFor();await idle();
  check(await $("#lastReading").getAttribute("data-book")===latest &&
    await $("#homeResume > :first-child").getAttribute("id")==="homeReading","pin followed the old issue");
  await recent();
  check(await $(".editorRow").filter({hasText:"云海行舟"}).count()===1,"series split into duplicate rows");
  await click($(".editorFoot button").filter({hasText:"恢复默认"}));
  for(const name of ["青鸟","云海行舟","山河纪行","山居笔记","清晨"])await change("隐藏",name);
  await commit();
  check(await $("#lastReading").isHidden() && await $("#resumeStrip").isHidden() && !(await $("#watchShelfCards .mediaResume").count()),
    "all hidden did not clear resume slots");
  await page.reload();await $("#restoreHome").waitFor();await idle();
  await click($("#restoreHome"));await tab("hidden");
  check(await $(".editorRow").count()===5,"missing hidden works after reload");
  await change("恢复","青鸟");await tab("works");await change("置顶","青鸟");
  await commit();
  check((await $("#lastReading h2").innerText()).includes("青鸟"),"restore and pin");
  await recent();
  await change("取消置顶","青鸟");
  // A second writer has already committed a different home. The editor must
  // not replace it after this tab regains focus.
  const other=await page.evaluate(async()=>{
    const route="/me/home-layout",remote=await api(route);
    remote.layout.hidden=[];remote.layout.pinned=[];
    return api(route,"PUT",remote);
  });
  await click($(".editorFoot .primary"));
  check((await $(".editorStatus").innerText()).includes("另一台设备") &&
    (await current()).revision===other.revision,"lost concurrent update");
  await click($(".editorFoot button").filter({hasText:"载入最新设置"}));
  await $(".editorRow").filter({hasText:"青鸟"}).waitFor();
  check((await $("#homeEditor [data-section=hidden]").innerText()).includes("0"),"reload stale layout");
  await click($(".editorTop button"));
  await $("#watchShelfCards .mediaResume").first().waitFor();
  await recent();await change("置顶","青鸟");await change("隐藏","山河纪行");
  await commit();await page.reload();await $("#watchShelfCards .mediaResume").first().waitFor();
  check((await $("#lastReading h2").innerText()).includes("青鸟") &&
    !await $("#watchShelfCards [data-kind=videos]").count() &&
    await $('[data-resume="videos"]').evaluate(b=>b.hidden),"pin and hide did not survive restart");
  check(!errors.length,errors.join("; "));
  return {layoutSaved:true};
}
