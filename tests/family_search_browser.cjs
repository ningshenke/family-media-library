async page=>{
  const el=id=>page.locator("#"+id);
  const ready=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const group=name=>el("familyGroups").locator("section").filter({has:page.getByRole("heading",{name,exact:true})});
  const hit=(g,title)=>group(g).getByRole("button",{name:title,exact:true});
  const click=async ctl=>{await ctl.waitFor();await ready();await ctl.click()};
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
  await el("familyQuery").fill("三体");await ready();await el("familyQuery").press("Enter");
  await hit("影视","三体").waitFor();
  await click(group("书籍").getByRole("button",{name:"更多书籍结果"}));
  await hit("书籍","三体补篇15").waitFor();
  await click(hit("书籍","三体"));
  await el("reader").waitFor();
  if(!(await el("text").innerText()).includes("观察记录"))throw Error("wrong book");
  await click(el("back"));await hit("书籍","三体补篇15").waitFor();
  await click(hit("影视","三体"));
  await page.waitForFunction(()=>document.getElementById("movie")?.videoWidth>0 && document.getElementById("movie").currentTime>=1);
  await click(el("backVideo"));
  await click(hit("音乐","三体序曲"));
  await el("audioPlayer").waitFor();
  if(!(await el("audioChapter").locator("option:checked").innerText()).includes("三体序曲"))throw Error("wrong track");
  await click(el("audioClose"));
  await click(hit("有声书","第2章 星舰"));
  await el("audioPlayer").waitFor();
  if(!(await el("audioChapter").locator("option:checked").innerText()).includes("第2章"))throw Error("wrong chapter");
  await click(el("audioClose"));
  await el("familyResults").waitFor();await ready();
  if(await el("familyQuery").inputValue()!=="三体")throw Error("lost query");
  await el("familyQuery").fill("查无此书");await ready();await el("familyQuery").press("Enter");
  try {
    await page.waitForFunction(()=>document.getElementById("familyStatus").textContent.includes("没有匹配内容"),undefined,{timeout:10000});
  } catch(e) {
    throw Error("Empty query result: "+await el("familyQuery").inputValue()+" / "+await el("familyHeading").textContent()+" / "+await el("familyStatus").textContent());
  }
  await click(el("backFamilySearch"));await el("collection").waitFor();
  return {opened:true};
}
