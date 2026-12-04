async page => {
  await page.setViewportSize({width:390,height:740});
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const changed=[];
  const work={id:"Q1",title:"示例新片名",description:"公开资料简介",year:1996,genres:["示例类型"],directors:["示例导演"]};
  await page.route("**/api/v1/admin/films/lookup", async route=>{
    const body=route.request().postDataJSON();
    changed.push(body);
    if(body.query==="模拟故障")return route.fulfill({status:502,json:{error:{message:"模拟资料服务不可用"}}});
    return route.fulfill({status:200,json:[work]});
  });
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await page.locator("button[data-view=videos]").click();await idle();
  const open=async()=>{
    await page.getByRole("button",{name:"编辑影片资料",exact:true}).first().click();
    await el("filmLookup").locator("summary").click();
  };
  const search=async query=>{await el("filmLookupQuery").fill(query);await el("filmLookupSearch").click();};
  const pick=async()=>{
    await search("测试作品");
    await el("filmCandidates").getByRole("button",{name:"核对资料"}).click();
    for(const control of await el("filmCompareFields").locator("input").all()){
      await control.setChecked(["filmTitle","filmYear"].includes(await control.getAttribute("data-field")));
    }
    await el("filmCopyFields").click();
  };
  await open();
  if(changed.length || await el("filmLookupQuery").inputValue())throw Error("Unexpected automatic lookup");
  await search("模拟故障");await el("filmLookupNotice").getByText("模拟资料服务不可用").waitFor();
  await pick();
  if(await el("filmSynopsis").inputValue()!=="馆员原有介绍")throw Error("Unselected synopsis replaced");
  await el("filmClose").click();await open();
  if(await el("filmTitle").inputValue()!=="本地片名")throw Error("Cancelled selection was committed");
  await pick();
  await page.evaluate(async()=>{
    const v=(await api("/videos"))[0],path="/videos/"+v.id+"/metadata";
    const data=await api(path);
    await api(path,"PUT",{...data,synopsis:"另一位管理员的介绍"});
  });
  await el("filmSave").click();await el("filmError").getByText(/另一处已修改/).waitFor();
  await el("filmClose").click();await open();await pick();
  await el("filmSave").click();await el("videoMetadata").waitFor({state:"hidden"});await idle();
  if(changed.some(body=>Object.keys(body).join()!=="query" || !["测试作品","模拟故障"].includes(body.query)))throw Error("Unexpected data in lookup request");
}
