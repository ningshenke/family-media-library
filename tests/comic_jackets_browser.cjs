async page=>{
  const $=s=>page.locator(s),menu=$("#readingMenu"),selector=menu.getByRole("combobox");
  const apply=menu.getByRole("button",{name:"保存封面",exact:true});
  const ready=()=>page.waitForFunction(()=>document.body && !document.body.hasAttribute("aria-busy"));
  const check=(ok,text)=>{if(!ok)throw Error(text);};
  const errors=[],requests=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(/\/(content|progress)$/.test(r.url()))requests.push(r.url());});
  page.setDefaultTimeout(8500);
  const click=async node=>{await ready();await node.click();await ready();};
  const editor=async()=>{
    await click($(".issueSettings"));
    await click(menu.locator(".jacketChoice"));
    await selector.waitFor();
  };
  const image=async node=>{
    await node.waitFor();
    return node.evaluate(async img=>{
      await img.decode();
      const canvas=document.createElement("canvas");
      canvas.width=32;canvas.height=48;
      const context=canvas.getContext("2d");
      context.drawImage(img,0,0,32,48);
      return Array.from(context.getImageData(0,0,32,48).data).join(".");
    });
  };
  const preview=()=>image(menu.locator(".jacketEditor img"));
  const hero=()=>image($("#lastReading .jacket img:not([hidden])"));
  const catalog=()=>page.evaluate(()=>api("/comic-series?gallery=1").then(groups=>groups[0]));
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));await $(".issueSettings").waitFor();
  const initial=await catalog();
  check(await $("#lastReading .spineTitle").innerText()==="溪山游记","no generated title");
  const fail="**/books/"+initial.chapters[7].book+"/preview";
  await page.route(fail,r=>r.fulfill({status:200,contentType:"image/jpeg",body:"invalid"}));
  await $(".issuePageList img").nth(3).waitFor();
  const placeholder=$(".issuePageList button").last().locator(".issueStamp");
  check(await placeholder.isVisible() && await placeholder.innerText()==="8","unreadable issue");
  const caption=$(".issuePageList button").last().locator(".issueNumber");
  check(await caption.evaluate(n=>getComputedStyle(n,"::after").content.includes("共2页") &&
    getComputedStyle(n.firstChild).display==="none"),"missing preview did not show length");
  await editor();
  check(await selector.inputValue()==="5","wrong initial selection");
  await preview();
  await selector.selectOption("7");
  await menu.getByText("重试",{exact:true}).waitFor();
  check(await apply.isDisabled(),"saved a failed preview");
  await page.unroute(fail);
  await click(menu.getByText("重试",{exact:true}));
  const picked=await preview();
  for(const [width,height] of [[320,568],[390,844],[844,390],[1366,868],[390,844]]){
    await page.setViewportSize({width,height});
    check(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      [...el.querySelectorAll(".jacketEditor :is(select,button)")].filter(n=>n.getClientRects().length)
      .every(n=>n.clientHeight>=40 && n.scrollWidth<=n.clientWidth+1)),"picker overflow "+width);
  }
  await page.keyboard.press("Escape");await menu.waitFor({state:"hidden"});
  check(!(await catalog()).jacket.book,"preview changed the cover");
  await editor();
  await click(menu.getByRole("button",{name:"下一张封面"}));
  await preview();
  // An independently saved preference wins over the stale modal.
  await page.evaluate(g=>api("/me/comic-jacket","PUT",{...g.jacket,folder:g.folder,book:g.chapters[2].book}),initial);
  await click(apply);
  await click(menu.getByRole("button",{name:"刷新书库"}));
  check((await catalog()).jacket.book===initial.chapters[2].book,"stale save overwrote newer selection");
  await editor();
  await click(menu.getByRole("button",{name:"恢复默认"}));
  check(!(await catalog()).jacket.book,"reset failed");
  await editor();await selector.selectOption("7");
  check(await preview()===picked,"wrong preview");await click(apply);
  check(await hero()===picked,"wrong home cover");
  await page.reload();await $(".issueSettings").waitFor();
  check(await hero()===picked,"reload lost cover");
  await click($("#homeIssues .homePick"));
  check(await image($("#issueBrowser .issueHero .jacket img:not([hidden])"))===picked,"directory mismatch");
  await click($("#issueBrowser .issueRefine"));
  await click($("#issueBrowser .jacketChoice"));
  check(await preview()===picked && await apply.isDisabled(),"current cover not selected");
  await page.keyboard.press("Escape");await menu.waitFor({state:"hidden"});
  await click($('#navigation [data-view="library"]').first());
  const card=$("#books .seriesVolume");
  check(await image(card.locator(".jacket img:not([hidden])"))===picked,"library mismatch");
  await click(card.locator(".volumeMenu"));
  check(await image($("#bookOverview .jacket img:not([hidden])"))===picked,"details mismatch");
  await click($("#bookDetails .jacketChoice"));
  check(await preview()===picked,"details picker");
  check(!requests.length && !errors.length,JSON.stringify({requests,errors}));
  return "jacketsOK";
}
