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
  await $("#otherReading").waitFor({timeout:5000});
  const others=$("#otherReading button");
  for(const width of [320,390,768,1120,1440]){
    await page.setViewportSize({width,height:780});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    check(await page.evaluate(()=>{
      const hero=document.querySelector("#lastReading");
      const img=getComputedStyle(hero).backgroundImage;
      return img.includes("river-evening.webp") && document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#otherReading button")].every(b=>{
          const r=b.getBoundingClientRect();
          return r.width>130 && r.height>=44 && r.right<=innerWidth && b.scrollWidth<=b.clientWidth;
        });
    }),"layout "+width);
  }
  check(await others.count()===2,"another issue, featured or shelved book repeated");
  const rows=await others.allInnerTexts();
  check(rows[0].includes("云海行舟") && rows[0].includes("第003话") &&
    rows[1].includes("风起"),"order or work grouping");
  await click($("#lastReading .readingSwitch [data-direction=right]"));
  check((await $("#lastReading h2").innerText()).includes("在架"),"lost shelved work in carousel");
  await click($("#lastReading .readingSwitch [data-direction=right]"));
  check((await $("#lastReading h2").innerText()).includes("云海行舟") &&
    !(await $("#otherReading").innerText()).includes("云海行舟"),"featured title repeated");
  await click(others.filter({hasText:"风起"}));
  await wait(()=>document.querySelector("#text").innerText.includes("缓缓穿过"));
  check(await page.evaluate(()=>reading.page===0 && reading.offset===57),"resume offset lost");
  await click($("#back"));await $("#lastReading h2").filter({hasText:"风起"}).waitFor({timeout:5000});
  await click($("#profileMenu summary"));await click($("#logout"));
  check(!(await others.count()) && !(await $("#otherReading").textContent()),"stale private recent reads");
  check(!errors.length,errors.join(","));
  return "otherReadingOK";
}