async page => {
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const search=async text=>{
    await el("nasWorksQuery").fill(text); await el("nasWorksQuery").press("Enter");await idle();
  };
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("collection").waitFor();await idle();
  await page.locator("button[data-view=videos]").click();await el("videos").waitFor();await idle();
  await page.locator("#videos .nasOpen").click();await el("nasLibrary").waitFor();await idle();
  await el("nasWorks").locator("summary").click();await idle();
  await el("nasRecent").check();await idle();
  if(await el("nasWorkRows").locator("button").count()!==1)throw Error("Recent items do not reflect this account");
  await el("nasRecent").uncheck();await idle();
  await el("nasOnlyFavorites").check();await idle();
  await el("nasWorkRows").getByRole("button",{name:"春潮",exact:true}).click();await idle();
  if (!await el("nasResumeWork").innerText().then(t=>t.includes("第10集.mp4"))) throw Error("Old progress lost after upgrade");
  await el("nasSeason").selectOption("1");await idle();
  if(await el("nasParts").locator("button").count()!==3) throw Error("Season included wrong number of files");
  await el("nasParts").getByRole("button",{name:"第2集.mp4",exact:true}).click();await idle();
  const movie=page.locator("#nasPlayer video");
  const finishPart=async title=>{
    await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.readyState>=2);
    await movie.evaluate(async v=>{ v.currentTime=v.duration-.25; await v.play(); });
    await page.waitForFunction(n=>document.getElementById("nasTitle").textContent===n && document.querySelector("#nasPlayer video")?.readyState>=2,title);
    const blue=await movie.evaluate(v=>{
      const c=document.createElement("canvas"); c.width=c.height=1;
      const ctx=c.getContext("2d");ctx.drawImage(v,0,0,1,1);return ctx.getImageData(0,0,1,1).data[2];
    });
    if(blue<180)throw Error("Next episode has not decoded a frame");
  };
  await page.waitForFunction(()=>document.querySelector("#nasPlayer video")?.readyState>=2);
  await movie.evaluate(v=>v.pause());
  await el("nasPlayer").getByLabel("指定播放时间").fill("0:00:04");
  await el("nasPlayer").getByRole("button",{name:"跳转播放位置"}).click();
  await page.waitForFunction(()=>Math.abs(document.querySelector("#nasPlayer video").currentTime-4)<.2);
  await finishPart("第10集.mp4");
  await finishPart("第一集.mp4");
  if(!await el("nasNextPart").isDisabled())throw Error("Last episode should end this queue");
  await movie.evaluate(v=>v.pause());
  await el("nasViewWork").click();await idle();
  await el("nasWorkBack").click();await idle();
  if(!await el("nasOnlyFavorites").isChecked())throw Error("Favorite view lost");
  await el("nasOnlyFavorites").uncheck();await idle();
  await search("江航");
  await el("nasWorkRows").getByRole("button",{name:"江航",exact:true}).click();await idle();
  const parts=await el("nasParts").locator("button").allTextContents();
  if(JSON.stringify(parts)!==JSON.stringify(["第二章.wav","第十章.wav","第一章.wav"]))throw Error("Incorrect disc or Chinese chapter order");
  await el("nasKind").selectOption("album");await idle();
  if(!(await el("nasWorkStatus").innerText()).includes("音乐专辑"))throw Error("Administrator classification was not applied");
  await el("nasKind").selectOption("");await idle();
  await page.locator("button[data-view=videos]").click();await el("videos").waitFor();await idle();
  await el("familyQuery").fill("江航");await el("familyQuery").press("Enter");
  await el("familyGroups").getByRole("button",{name:"江航",exact:true}).click();await idle();
  if(!await el("nasWorkTitle").innerText().then(x=>x==="江航"))throw Error("Search did not open the work");
}
