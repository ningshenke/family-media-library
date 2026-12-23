async page=>{
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  page.setDefaultTimeout(8000);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const options=async()=>{
    await click("#openTypeset");await click('[data-pane="turns"]');
    check(await $("#openLight").evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      document.querySelector("#readingSheet").scrollWidth<=innerWidth),"turn options overflow");
  };
  const lamp=async()=>{await options();await click("#openLight");};
  const keep=async minutes=>{await lamp();await click('[data-light="'+minutes+'"]');};
  const auto=async enabled=>{
    await options();await click("#openScreens");
    if(enabled!==undefined)await $("#lightAuto").setChecked(enabled);
    await click("#startScreens");await $("#screenClock").waitFor();
  };
  const pressed=()=>$("#openLight").getAttribute("aria-pressed");
  const live=async n=>check(await page.evaluate(()=>window.locks.filter(l=>!l.released).length)===n,
    "expected "+n+" live screen request(s)");
  const mock=()=>page.evaluate(()=>{
    window.locks=[];
    Object.defineProperty(navigator,"wakeLock",{configurable:true,value:{
      async request(type){
        if(type!=="screen")throw Error("unexpected lock type");
        if(window.blockLight)throw new DOMException("Power saving","NotAllowedError");
        if(window.delayLight)await new Promise(done=>window.grantLight=done);
        const lock=new EventTarget();
        lock.release=async()=>{
          if(lock.released)return;
          lock.released=true;
          lock.dispatchEvent(new Event("release"));
        };
        window.locks.push(lock);
        return lock;
      }
    }});
  });
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await click("#lastReading .primary");await $("#text").waitFor();
  let browser="unavailable";
  if(await page.evaluate(()=>!!navigator.wakeLock?.request)){
    await keep(15);
    await page.waitForFunction(()=>document.querySelector("#openLight").getAttribute("aria-pressed")==="true" ||
      document.querySelector("#readingNotice").innerText.includes("系统未保持"));
    browser=await pressed()==="true"?"granted":"denied";
    if(browser==="granted"){await lamp();await click("#lightOff");}
  }
  await mock();
  await keep(15);await live(1);
  await keep(60);await live(1);
  await auto(true);await click("#screenClock");await live(1);
  await lamp();
  check((await $("#lightInfo").innerText()).includes("60 分钟"),"manual hold lost");
  await click("#lightOff");await live(0);
  await auto(false);await live(0);await click("#screenClock");
  await options();await click("#openScreens");
  check(!await $("#lightAuto").isChecked(),"opt-out lost");
  await $("#lightAuto").check();await click("#startScreens");await live(1);
  await page.keyboard.press("Shift");await live(0);
  await page.evaluate(()=>{window.blockLight=true;});
  await auto();
  check((await $("#readingNotice").innerText()).includes("系统未保持"),"denial not reported");
  await click("#screenClock");await live(0);
  await page.evaluate(()=>{window.blockLight=false;window.delayLight=true;});
  await keep(15);
  check(await pressed()==="false","reported a pending request as granted");
  await page.evaluate(()=>{window.dispatchEvent(new Event("pagehide"));window.grantLight();window.delayLight=false;});
  await live(0);
  await keep(15);await live(1);
  await page.evaluate(()=>window.locks.at(-1).release());
  check(await pressed()==="false","ignored system release");
  await keep(30);await live(1);await click("#back");await live(0);
  await click("#lastReading .primary");await $("#text").waitFor();
  await page.evaluate(()=>Object.defineProperty(navigator,"wakeLock",{configurable:true,value:undefined}));
  await lamp();
  check(await $("#lightTimes").isHidden() && (await $("#lightInfo").innerText()).includes("不支持"),"unsupported controls");
  await click("#lightBack");await click("#openScreens");
  check(await $("#lightAutoRow").isHidden(),"unsupported automatic hold");
  await click("#startScreens");await click("#screenClock");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();await $("#text").waitFor();
    await mock();await page.clock.install();
    await page.setViewportSize({width:320,height:568});
    await keep(15);await live(1);
    await page.clock.fastForward(899000);await live(1);
    await page.clock.fastForward(1500);await live(0);
    check(await pressed()==="false","manual expiry");
    await page.setViewportSize({width:740,height:360});
    await auto(true);await live(1);
    await page.clock.fastForward(1800100);await live(0);
    check(await $("#screenClock").isHidden(),"automatic deadline");
    await keep(30);await click("#openChapters");await click("#leaveBook");await live(0);
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join(", "));
  return {lightOK:true,browser};
}
