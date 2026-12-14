async page=>{
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:780});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  const room=page.url();
  await el("moreViews").click();
  await page.getByRole("link",{name:"离线影音",exact:true}).click();
  const offline=page.url();
  const download=async title=>{
    await el("mediaSearch").getByRole("button").click();
    await el("mediaMatches").getByRole("checkbox",{name:new RegExp(title)}).check();
    await el("mediaDownload").click();
    try{
      await el("mediaSaved").locator("li").filter({has:page.getByText(title,{exact:true})}).getByRole("button",{name:"离线播放"}).waitFor({timeout:12000});
    }catch(error){
      throw Error(title+" · "+await el("mediaSaved").innerText()+" · "+await el("mediaStatus").innerText());
    }
  };
  await download("整理曲名");
  await page.goto(room);await page.locator('button[data-view="music"]').click();await idle();
  await page.getByRole("button",{name:/^查看曲目《/}).click();
  const row=el("soundTracks").locator("li").filter({has:page.getByRole("button",{name:/整理曲名/})});
  await row.locator("summary").click();
  const open=async()=>{
    await row.getByRole("button",{name:"曲目资料",exact:true}).click();
    await el("trackLookup").locator("summary").click();
  };
  const recording="00000000-0000-4000-8000-000000000001";
  let calls=0;
  await page.route("**/api/v1/admin/music/lookup",async route=>{
    calls++;
    const body=route.request().postDataJSON();
    if(Object.keys(body).sort().join()!=="artist,title" || body.title!=="公共曲名" || body.artist!=="公共艺人")throw Error("Unexpected query data");
    await route.fulfill({json:[{id:recording,title:"网页选曲",artist:"网页样例艺人",lengthMs:35000,note:"演出版",releases:[]}]});
  });
  const select=async()=>{
    await el("trackNameQuery").fill("公共曲名");await el("trackArtistQuery").fill("公共艺人");await el("trackSearchButton").click();
    await el("trackResults").getByRole("button",{name:"核对录音"}).click();
    for(const checkbox of await el("trackCompareFields").locator("input").all()){
      await checkbox.setChecked((await checkbox.getAttribute("data-field"))==="title");
    }
    await el("trackCopy").click();
  };
  await open();
  if(calls || await el("trackNameQuery").inputValue())throw Error("Opening track sent a lookup");
  await select();await el("trackClose").click();await open();
  if(await el("trackEditFields").locator("[data-field=title]").inputValue()!=="整理曲名")throw Error("Cancelled draft persisted");
  await select();await el("trackSave").click();await el("trackMetadata").waitFor({state:"hidden"});await idle();
  await page.getByRole("button",{name:/网页选曲/}).first().waitFor();
  let bytes=0;
  await page.route("**/api/v1/offline/media/audio/*",async route=>{if(route.request().headers().range)bytes++;return route.continue();});
  await page.goto(offline);await download("网页选曲");
  if(bytes)throw Error("Copied audio again while refreshing metadata");
  await page.context().setOffline(true);
  await el("mediaSaved").locator("li").filter({has:page.getByText("网页选曲",{exact:true})}).getByRole("button",{name:"离线播放"}).click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
  await page.context().setOffline(false);
}
