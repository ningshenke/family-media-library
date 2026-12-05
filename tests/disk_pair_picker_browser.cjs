async page => {
  await page.setViewportSize({width:390,height:844});
  const el=id=>page.locator("#"+id);
  const control=(parent,label)=>parent.getByRole("button",{name:label,exact:true});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();await el("manageTab").click();
  await page.locator("#originalManager summary").click();
  const row=path=>el("originalFiles").getByText(path,{exact:true}).locator("..");
  const old="原目录/小桥.txt", parent="新归档/冬 & 雨", file="舟 #1.TXT";
  await control(row(old),"核对文件配对").click();
  const id=await el("fileIdentityId").inputValue();
  const pick=async()=>{
    await el("fileIdentityBrowse").click();
    await control(el("directoryChildren"),"打开目录 · 新归档").click();
    await control(el("directoryChildren"),"打开目录 · 冬 & 雨").click();
  };
  await pick();
  if(await el("directoryCreate").isVisible() || await el("directoryChoose").isVisible())throw Error("Unexpected writer controls");
  await el("directoryMore").click();
  await control(el("directoryChildren"),"选择 · "+file).waitFor();
  await el("directoryClose").click();
  if(await el("fileIdentityTarget").inputValue()!==old)throw Error("Cancelled selection changed the path");
  await pick();
  await el("diskNameQuery").fill("舟 #");await control(el("diskFilter"),"筛选").click();
  try{
    await control(el("directoryChildren"),"选择 · "+file).click({timeout:10000});
  }catch(error){
    throw Error("File selection failed at "+await el("directoryLocation").textContent()+
      ", query="+await el("diskNameQuery").inputValue()+", status="+await el("directoryError").textContent()+
      ", entries="+await el("directoryChildren").locator("button").count()+": "+error.message);
  }
  if(await el("fileIdentityTarget").inputValue()!==parent+"/"+file)throw Error("Wrong path");
  if(await el("fileIdentityResult").textContent())throw Error("Selection should wait for confirmation");
  await el("fileIdentityConfirm").click();
  await el("fileIdentityResult").filter({hasText:"SHA-256 · "+id}).waitFor();
  await el("fileIdentityClose").click();
  // The shared dialog must still work in its original directory-only mode.
  await control(row(parent+"/"+file),"移动到…").click();
  await el("directoryLocation").filter({hasText:parent}).waitFor();
  if(await el("diskFilter").isVisible())throw Error("File-search controls in move dialog");
  await el("directoryUp").click();
  await page.waitForFunction(()=>document.querySelector("#directoryLocation").textContent==="书库根目录 / 新归档");
  await el("directoryUp").click();
  await page.waitForFunction(()=>document.querySelector("#directoryLocation").textContent==="书库根目录");
  await el("directoryChoose").click();await row(file).waitFor();
  return {paired:true};
}
