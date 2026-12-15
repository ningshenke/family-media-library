async page=>{
  const $=s=>page.locator(s);
  const wait=fn=>page.waitForFunction(fn,null,{timeout:7500});
  const idle=()=>wait(()=>!document.body.hasAttribute("aria-busy"));
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  async function click(locator){
    await idle();
    await locator.click({timeout:5000});
    await idle();
  }
  await page.setViewportSize({width:320,height:568});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));
  await $("#collection").waitFor({timeout:6000});
  if(await $(".firstMedia").isVisible()){
    const control=(s,name)=>$(s).getByRole("button",{name,exact:true});
    for(const [text,view] of [["影视","videos"],["音乐","music"],["有声书","audioBooks"]]){
      await click(control(".firstMedia",text));
      const panel=view==="videos"?"#videos":'#audioBooks[data-view="'+view+'"]';
      check(await $(panel).isVisible(),"missing "+view);
      await click($('#navigation [data-view=shelf]'));
    }
    await click(control(".emptyShelf","上传书籍"));
    check(await $("#libraryUploader").isVisible(),"upload on empty shelf");
    check(!errors.length,errors.join(","));
    return "emptyRoutesOK";
  }
  const fold=$("#arrivals .arrivalFold[aria-expanded]");
  if(await fold.isVisible()){
    check(await fold.getAttribute("aria-expanded")==="false" && (await fold.innerText()).includes("4 部") &&
      !await $(".arrivalRail").count(),"Fully shelved books repeated");
    await click(fold);
    check(await fold.evaluate(n=>n===document.activeElement) && await fold.getAttribute("aria-expanded")==="true",
      "Keyboard focus left the arrivals disclosure");
    const initial=await $(".arrivalName").allTextContents();
    await click($(".arrivalsNav [data-kind=flip]"));
    const last=await $(".arrivalName").allTextContents();
    check(initial.length===2 && last.length===2 && new Set([...initial,...last]).size===4,
      "Cannot browse all covered arrivals");
    await click(fold);
    check(await fold.getAttribute("aria-expanded")==="false" && !await $(".arrivalRail").count() &&
      await $("#shelfCount").innerText()==="4 部","Collapsing removed shelf works");
    check(!errors.length,errors.join(","));
    return "shelvedArrivalsOK";
  }
  const gesture=async(selector,dx,dy=0,cancel=false)=>{
    await idle();
    const prevented=await $(selector).first().evaluate((node,[dx,dy,cancel])=>{
      const fire=(name,x,y)=>{
        const t=new Touch({target:node,identifier:8,clientX:x,clientY:y});
        const touches=name==="touchstart"?[t]:[];
        const e=new TouchEvent(name,{bubbles:true,cancelable:true,changedTouches:[t],touches});
        node.dispatchEvent(e);
        return e.defaultPrevented;
      };
      fire("touchstart",180,100);
      if(cancel)fire("touchcancel",180+dx,100+dy);
      return fire("touchend",180+dx,100+dy);
    },[dx,dy,cancel]);
    await idle();return prevented;
  };
  const hero=()=>$("#lastReading h2").innerText();
  const target="#lastReading .primary";
  if(await $(".chooseShelf").isVisible()){
    check(!await $(".startShelf").count() && await $("#home + #arrivals").count(),"empty prompt above arrivals");
    await page.setViewportSize({width:390,height:844});
    const titles=()=>$(".arrivalName").allTextContents();
    await wait(()=>document.querySelectorAll(".arrivalName").length===3);
    const initial=await titles();
    await gesture(".arrivalName",0,170);
    check((await titles()).join()===initial.join(),"vertical scroll changed arrivals");
    await gesture(".arrivalName",-95);
    const end=await titles();
    check(end.length===1 && new Set([...initial,...end]).size===4,"swipe did not reach last arrival");
    await gesture(".arrivalName",100);
    check((await titles()).join()===initial.join() && !await $("#bookPanel").isVisible(),"swipe back opened a book");
    await click($(".chooseShelf"));
    check(await $("#pickBar").isVisible(),"pick from empty personal shelf");
    await click($("#pickCancel"));
    await $(".chooseShelf").waitFor({timeout:6000});
    const read=$("#lastReading");
    for(let i=0;i<4 && !(await hero()).includes("云海行舟");i++)await gesture(target,-110);
    check((await hero()).includes("云海行舟") && !await $(".seriesEntry").count(),"repeated current work");
    await click(read.locator(".homeAdd"));
    await click($("#readingMenu").getByRole("button",{name:"只收本话",exact:true}));
    check(await $("#shelfCount").isVisible() && !await $(".chooseShelf").count(),"empty controls retained");
    check(await page.evaluate(()=>library.filter(b=>b.onShelf).length===1),"wrong number of shelf items");
    return "discoverOK";
  }
  await $("#otherReading").waitFor({timeout:5000});
  const others=$("#otherReading button:visible");
  for(const width of [320,390,768,1120,1440]){
    await page.setViewportSize({width,height:780});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    check(await others.count()===(width>=1100?3:2),"shortcut count "+width);
    check(await page.evaluate(()=>{
      const hero=document.querySelector("#lastReading");
      const img=getComputedStyle(hero).backgroundImage;
      return img.includes("river-evening.webp") && document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#otherReading button:not([hidden])")].every(b=>{
          const r=b.getBoundingClientRect();
          return r.width>130 && r.height>=44 && r.right<=innerWidth && b.scrollWidth<=b.clientWidth;
        });
    }),"layout "+width);
  }
  check(await others.count()===3 && (await others.first().innerText()).includes("在架"),"missing shelf position");
  check(await page.evaluate(()=>{
    const hero=document.querySelector("#lastReading").getBoundingClientRect();
    const rows=document.querySelector("#otherReading").getBoundingClientRect();
    return rows.left>=hero.right && rows.top===hero.top && rows.height<=hero.height+1;
  }),"desktop shortcuts not beside current work");
  await others.last().focus();
  await page.setViewportSize({width:390,height:844});
  await wait(()=>document.querySelector("#otherReading button:not([hidden])")===document.activeElement);
  await page.setViewportSize({width:1440,height:820});
  await wait(()=>document.querySelectorAll("#otherReading button:not([hidden])").length===3);
  const start=await hero();
  const revision=()=>page.evaluate(()=>JSON.stringify(library.map(b=>[b.id,b.progressRevision,b.onShelf])));
  const before=await revision();
  check(!await gesture(target,-25) && !await gesture(target,-100,210) && !await gesture(target,-100,0,true) &&
    await hero()===start,"tap, scroll or cancelled gesture switched books");
  check(await gesture(target,-120) && (await hero()).includes("在架"),"swipe left did not switch");
  check(await gesture(target,112) && await hero()===start,"swipe right did not return");
  check(await revision()===before && !await $("#reader").isVisible(),"swiping changed a book");
  check((await others.last().locator(".currentChapter").innerText()).includes("雨后"),"missing recent chapter");
  const rows=await others.allInnerTexts();
  check(rows[0].includes("在架") && rows[1].includes("云海行舟") && rows[1].includes("第003话") &&
    rows[2].includes("风起"),"order or work grouping");
  await click($("#lastReading .readingSwitch [data-direction=right]"));
  check((await $("#lastReading h2").innerText()).includes("在架"),"lost shelved work in carousel");
  await click($("#lastReading .readingSwitch [data-direction=right]"));
  check((await $("#lastReading h2").innerText()).includes("云海行舟") &&
    !(await $("#otherReading").innerText()).includes("云海行舟"),"featured title repeated");
  const resume=others.filter({hasText:"风起"});
  check((await resume.getAttribute("aria-label")).includes("江畔".repeat(26)),"shortened accessible title");
  await resume.focus();await page.keyboard.press("Enter");
  await wait(()=>document.querySelector("#text").innerText.includes("缓缓穿过"));
  check(await page.evaluate(()=>reading.page===0 && reading.offset===57),"resume offset lost");
  await click($("#back"));await $("#lastReading h2").filter({hasText:"风起"}).waitFor({timeout:5000});
  await click($("#profileMenu summary"));await click($("#logout"));
  check(!(await others.count()) && !(await $("#otherReading").textContent()),"stale private recent reads");
  check(!errors.length,errors.join(","));
  return "otherReadingOK";
}