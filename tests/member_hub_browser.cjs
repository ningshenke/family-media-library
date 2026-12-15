async page=>{
  const expect=(ok,label)=>{if(!ok)throw Error(label);};
  const id=name=>page.locator("#"+name), hub=id("memberHub");
  const entry=view=>page.locator('#navigation button[data-view="'+view+'"]');
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async control=>{await idle();await control.click({timeout:4000});await idle();};
  const size=(width=390,height=844)=>page.setViewportSize({width,height});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  async function login(name){
    await id("name").fill(name);
    await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));
    await id("navigation").waitFor({timeout:6000});
  }
  async function checkBar(pinned){
    const tabs=page.locator("#navigation > button:visible");
    const labels=await tabs.allTextContents();
    expect(labels.join()==="首页,书库,影视,收听,我的","bottom bar "+labels);
    expect(await tabs.nth(3).getAttribute("data-view")===(pinned==="音乐"?"music":"audioBooks") &&
      await tabs.nth(3).getAttribute("aria-description")==="默认打开"+pinned,"listening preference");
    expect(await tabs.evaluateAll(nodes=>nodes.every(n=>n.offsetHeight>=44 &&
      n.scrollWidth<=n.clientWidth && n.getBoundingClientRect().bottom<=innerHeight+1)),"reachable tabs");
    expect(await page.locator("#navigation [aria-current=page]").count()===1,"one active destination");
  }
  async function open(name="馆员",avatar=false){
    await click(avatar?id("profileMenu").locator("summary"):id("moreViews"));
    expect(await hub.isVisible() && await id("hubName").textContent()===name,"current account");
    expect(await id("manageTab").isVisible()===(name==="馆员"),"role-specific management");
    expect(await id("moreViews").getAttribute("aria-expanded")==="true","expanded");
  }
  async function closed(){
    expect(!await hub.isVisible() && await id("hubName").textContent()==="","closed and cleared");
    expect(await id("moreViews").getAttribute("aria-expanded")==="false","collapsed");
  }
  async function go(view,panel=view){
    await open();
    await click(entry(view));
    await closed();
    expect(await id(panel).isVisible() && await entry(view).getAttribute("aria-current")==="page",view);
  }
  await size();
  await page.reload();
  await login("馆员");
  await checkBar("音乐");
  await open();
  const links=await hub.locator("a").evaluateAll(nodes=>nodes.map(n=>n.getAttribute("href")));
  expect(links.join()==="/offline/,/offline/?media=1","both offline libraries");
  for(const [w,h] of [[320,568],[844,390],[768,1024],[390,844]]){
    await size(w,h);
    await page.waitForFunction(()=>document.querySelector("#memberHub").open);
    expect(await hub.evaluate(el=>{
      const r=el.getBoundingClientRect();
      const all=[...el.querySelectorAll("a,button")].filter(n=>n.offsetWidth);
      return r.left>=0 && r.right<=innerWidth+1 && r.top>=0 && r.bottom<=innerHeight+1 &&
        el.scrollWidth<=el.clientWidth+1 && all.every(n=>n.scrollWidth<=n.clientWidth+1 && n.offsetHeight>=44);
    }),"panel layout "+w);
  }
  await page.keyboard.press("Escape");
  await page.waitForFunction(()=>document.getElementById("moreViews").ariaExpanded==="false");
  await closed();
  await open("馆员",true);
  expect(!await id("logout").isVisible() && !await id("listenPreference").isVisible(),"settings opened by default");
  await id("memberLayout").focus();
  await page.keyboard.press("Enter");
  await click(hub.locator("[data-pin=audioBooks]"));
  expect(await entry("music").isVisible() && await hub.locator("[data-pin=audioBooks]").getAttribute("aria-pressed")==="true","switch");
  await click(id("closeMember"));
  await checkBar("有声书");
  await page.reload();
  await id("navigation").waitFor({timeout:6000});
  await checkBar("有声书");
  await click(entry("audioBooks"));
  const switchTo=name=>click(page.locator('#listenSwitch [data-mode="'+name+'"]'));
  const adminActions=page.locator("#audioList .listenActions button");
  expect(await adminActions.count()===2 && await id("audioLibraryTitle").textContent()==="有声书","book welcome and pin");
  await click(adminActions.first());
  await id("audioFolder").fill("测试书");
  const selectFile=name=>id("audioFiles").setInputFiles(FIXTURE_DIRECTORY+"/"+name);
  await selectFile("章节.wav");
  await switchTo("music");
  expect(await id("audioFolder").inputValue()==="" && !await id("audioFiles").inputValue(),"book draft leaked to music");
  await click(adminActions.first());
  await id("audioFolder").fill("测试专辑");
  await selectFile("曲目.wav");
  await switchTo("audioBooks");
  expect(await id("audioFolder").inputValue()==="测试书" && (await id("audioFiles").inputValue()).endsWith("章节.wav"),"book draft lost");
  await go("music","audioBooks");
  expect(await id("audioFolder").inputValue()==="测试专辑" && (await id("audioFiles").inputValue()).endsWith("曲目.wav"),"album draft lost");
  expect(await id("navigation").evaluate(nav=>{
    const color=n=>getComputedStyle(nav.querySelector(n)).color;
    return color(".listenNav")!==color("#moreViews") && color("#moreViews")===color("[data-view=shelf]");
  }),"highlighted account instead of listening");
  for(const [kind,title] of [["music","测试专辑"],["audioBooks","测试书"]]){
    await switchTo(kind);
    await click(id("addSound"));
    await click(id("sendAudio"));
    await page.waitForFunction(t=>document.querySelector("#audioList").innerText.includes(t) &&
      !document.querySelector("#sendAudio").disabled,title,{timeout:12000});
    await idle();
  }
  await switchTo("music");
  await id("familyQuery").fill("山水");
  await click(id("mediaScope"));
  await id("backFamilySearch").waitFor({timeout:4000});
  await click(id("backFamilySearch"));
  expect(await entry("music").getAttribute("aria-current")==="page","search returns to unpinned music");
  await click(entry("audioBooks"));
  expect(await entry("audioBooks").getAttribute("aria-current")==="page","pinned view");
  await go("bookmarkLibrary","noteLibrary");
  expect(await page.locator('#noteKind [data-kind="bookmark"]').getAttribute("aria-pressed")==="true","bookmark shortcut");
  await click(id("notesBack"));
  await go("noteLibrary");
  await click(id("notesBack"));
  await go("statistics");
  await go("sources");
  await go("manage");
  await open();
  expect(!await id("listenPreference").isVisible(),"fold did not reset");
  await click(id("memberLayout"));await click(id("memberSecurity"));
  await id("listenPreference").waitFor({state:"hidden",timeout:1500});
  await click(id("changeMyPassword"));
  expect(await id("passwordDialog").isVisible() && !await hub.isVisible(),"password focus");
  await click(id("cancelPassword"));
  await open();
  await size(1200,800);
  await page.waitForFunction(()=>!document.querySelector("#memberHub").open);
  await closed();
  expect(await entry("music").isVisible() && await entry("audioBooks").isVisible(),"desktop audio entries");
  await click(id("profileMenu").locator("summary"));
  await click(id("changeMyPassword"));
  await click(id("cancelPassword"));
  await size();
  await id("moreViews").waitFor();
  await checkBar("有声书");
  await open();
  await click(id("memberSecurity"));await click(id("logout"));
  await closed();
  await login("家人");
  await checkBar("音乐");
  await click(entry("music"));
  expect(await id("addSound").isHidden() && await id("scanAudio").isHidden() &&
    !await adminActions.count() && !await id("audioFiles").inputValue() && !await id("audioFolder").inputValue(),"member saw admin uploads");
  await switchTo("audioBooks");
  expect(await id("addSound").isHidden() && await id("scanAudio").isHidden() &&
    !await adminActions.count() && !await id("audioFiles").inputValue() && !await id("audioFolder").inputValue(),"member saw admin book draft");
  await open("家人",true);
  expect(await id("memberRole").textContent()==="家庭成员","member role");
  await click(id("memberSecurity"));await click(id("logout"));
  await login("馆员");
  await checkBar("有声书");
  for(const [i,visible] of ["mediaOpen","mediaBack"].entries()){
    await open();
    await hub.locator("a").nth(i).click();
    await id(visible).waitFor({timeout:5000});
    await page.locator('a[href="/"]').first().click();
    await id("navigation").waitFor({timeout:6000});
    await checkBar("有声书");
  }
  expect(!errors.length,errors.join());
  return "memberHubOK";
}
