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
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  await $("#watchShelfCards .mediaResume").first().waitFor();await idle();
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
  check(await $("#lastReading").isHidden() && !(await $("#watchShelfCards .mediaResume").count()),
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
    !await $("#watchShelfCards [data-kind=videos]").count(),"pin and hide did not survive restart");
  check(!errors.length,errors.join("; "));
  return {layoutSaved:true};
}
