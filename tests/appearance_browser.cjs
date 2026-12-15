async page=>{
  page.setDefaultTimeout(5200);
  const $=selector=>page.locator(selector);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  const click=async selector=>{
    await idle();
    await (typeof selector==="string"?$(selector):selector).click();
    await idle();
  };
  const expectTone=async(tone,p=page)=>{
    await p.waitForFunction(t=>document.documentElement.dataset.appearance===t,tone);
    check(await p.evaluate(t=>getComputedStyle(document.documentElement).colorScheme===t,tone),"scheme mismatch");
  };
  const color=async (node,property,expected)=>{
    await page.waitForFunction(([s,p,v])=>{
      const el=document.querySelector(s);
      return el && getComputedStyle(el)[p]===v;
    },[node,property,expected],{timeout:2800});
  };
  const choose=mode=>click('#appearanceChoices [value="'+mode+'"]');
  const close=()=>click("#appearanceDialog button");
  const fits=async()=>{
    for(const [width,height] of [[320,568],[568,320],[390,844],[1260,760]]){
      await page.setViewportSize({width,height});
      check(await $("#appearanceDialog").evaluate(d=>{
        const {top,bottom}=d.getBoundingClientRect();
        return top>=0 && bottom<=innerHeight+1 && d.scrollWidth<=d.clientWidth+1 &&
          [...d.querySelectorAll("input")].every(el=>{
            const r=el.getBoundingClientRect();
            return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===el;
          });
      }),"choice clipped at "+width);
    }
  };
  await page.emulateMedia({colorScheme:"dark"});
  await expectTone("dark");
  await $("#enter").waitFor();
  for(const [width,height] of [[320,568],[568,320],[390,844]]){
    await page.setViewportSize({width,height});
    for(const selector of ["#enter","#account [data-appearance-trigger]"]){
      check(await $(selector).evaluate(el=>{
        const r=el.getBoundingClientRect();
        return r.top>=0 && r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),selector+" clipped on login "+width);
    }
  }
  await click("#account [data-appearance-trigger]");
  await fits();
  await color("#appearanceDialog","backgroundColor","rgb(26, 39, 39)");
  await choose("light");
  await expectTone("light");
  await page.reload();await expectTone("light");
  await color("#name","backgroundColor","rgb(255, 255, 255)");
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#lastReading .primary").waitFor();
  await click("#profileMenu summary");await click("#profileActions [data-appearance-trigger]");
  await choose("system");await expectTone("dark");
  await page.emulateMedia({colorScheme:"light"});await expectTone("light");
  await page.keyboard.press("Escape");
  await page.setViewportSize({width:390,height:844});
  await click("#moreViews");await click("#memberLayout");await click("#memberHub [data-appearance-trigger]");
  await choose("dark");await close();
  await expectTone("dark");
  await color("#rail","backgroundColor","rgb(26, 39, 39)");
  const home=$("#lastReading .primary");
  await click(home);
  await $("#text").waitFor();
  await click("#openTypeset");await click('[data-paper="warm"]');await click("#closeTypeset");
  const paper=async()=>page.evaluate(()=>({
    name:document.documentElement.dataset.readingTheme,
    color:getComputedStyle(document.documentElement).backgroundColor,
    position:scrollY, text:document.querySelector("#text").textContent,
  }));
  const before=await paper();
  check(before.name==="warm" && before.color==="rgb(243, 229, 201)","paper overruled");
  const tab=await page.context().newPage();
  try{
    await tab.emulateMedia({colorScheme:"light"});
    await tab.goto(new URL('/offline/',page.url()).href);
    await tab.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await expectTone("dark",tab);
    await tab.locator("header [data-appearance-trigger]").click();
    await tab.locator('#appearanceChoices [value="light"]').click();
    await page.waitForFunction(()=>document.documentElement.dataset.appearance==="light");
    const after=await paper();
    check(before.name===after.name && before.color===after.color && before.text===after.text &&
      Math.abs(before.position-after.position)<2,"other window changed reading surface");
    await click("#back");await expectTone("light");
    await page.context().setOffline(true);
    await tab.reload();await expectTone("light",tab);
    await tab.locator("header [data-appearance-trigger]").click();
    await tab.locator('#appearanceChoices [value="dark"]').click();
    await tab.reload();await expectTone("dark",tab);
    await expectTone("dark");
  }finally{await page.context().setOffline(false);await tab.close();}
  for(const name of ["library","videos","music"]){
    await click('button[data-view="'+name+'"]');
    await expectTone("dark");
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+" overflow");
  }
  await click("#moreViews");await click("#memberLayout");await click("#memberHub [data-appearance-trigger]");
  await choose("system");await close();await expectTone("light");
  await page.emulateMedia({colorScheme:"dark"});await expectTone("dark");
  await color("#familySearchForm","backgroundColor","rgb(26, 39, 39)");
  // A disabled preference store must not prevent sign-in or temporary changes.
  const isolated=await page.context().newPage();
  try {
    await isolated.addInitScript(()=>{
      for(const op of ["getItem","setItem"]) {
        const original=Storage.prototype[op];
        Storage.prototype[op]=function(key,...args){
          if(key==="family.appearance")throw new Error("storage unavailable");
          return original.call(this,key,...args);
        };
      }
    });
    await isolated.emulateMedia({colorScheme:"light"});
    await isolated.goto(new URL("/",page.url()).href);
    await expectTone("light",isolated);
    await isolated.locator("#account:visible,#roomBar:visible").first().waitFor({timeout:4800});
    if(await isolated.locator("#account").isVisible())
      await isolated.locator("#account [data-appearance-trigger]").click();
    else {
      await isolated.locator("#profileMenu summary").click();
      await isolated.locator("[data-appearance-trigger]:visible").first().click();
    }
    await isolated.locator('#appearanceChoices [value="dark"]').click();
    await expectTone("dark",isolated);
    check((await isolated.locator("#appearanceStatus").innerText()).includes("无法保存"),"failed save hidden");
  }finally{await isolated.close();}
  check(!errors.length,errors.join(","));
  return {appearanceOK:true};
}