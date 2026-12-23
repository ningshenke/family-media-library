async page=>{
  page.setDefaultTimeout(11000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async s=>{await idle();await $(s).click();await idle();};
  const inGroup=async (type,name)=>{
    await press('[data-space="'+type+'"]');
    await $(".orgFolder").filter({hasText:name}).click();await idle();
  };
  const choose=async selector=>{
    await $("#orgBatch").getByRole("button",{name:selector,exact:true}).click();
  };
  const start=async()=>{
    await press(".orgIntakeOpen");
    await $(".intakeRows label").first().waitFor();
  };
  const find=async (q,n)=>{
    await $(".intakeFilters input").fill(q);
    await page.waitForFunction(n=>document.querySelector(".intakeTools span")?.textContent==="可选 "+n+" 项",n);
  };
  const type=async (value,n)=>{
    await $(".intakeFilters select").selectOption(value);
    await page.waitForFunction(n=>document.querySelector(".intakeTools span")?.textContent==="可选 "+n+" 项",n);
  };
  const mark=async name=>$(".intakeRows label").filter({hasText:name}).click();
  const review=async n=>{
    check(await $("#orgSave").innerText()==="核对 "+n+" 项","bad count "+await $("#orgSave").innerText());
    await press("#orgSave");
    await $(".intakeReview").waitFor();
  };
  const commit=async()=>{await press("#orgSave");await $("#orgEdit").waitFor({state:"hidden"});};
  const validate=async()=>{
    check(await $("#orgEdit").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"overflow");
    check(await $("#orgSave").evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.bottom<=innerHeight && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),"action out of reach");
  };
  await page.setViewportSize({width:360,height:740});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await press("#enter");await press("#moreViews");await press("#openOrganizer");
  await inGroup("folder","周末");
  await $("#orgOrder").selectOption("reverse");await idle();
  await start();
  await type("books",258);
  await mark("000002");
  await press(".intakePages button:last-child");await mark("000050");
  await type("",274);
  await find("云海",3);
  await press(".intakeTools button:first-of-type");
  await validate();
  await review(5);
  check(await $(".intakeRows > span").count()===5,"lost selection");
  await page.keyboard.press("Escape");
  check(await $(".intakeRows input:checked").count()===3,"return from review lost checks");
  await page.setViewportSize({width:320,height:568});
  await validate();
  await review(5);
  const text=$("#orgEdit :is(button,p,strong,small,label,input,select)");
  await text.evaluateAll(rows=>rows.forEach(row=>row.style.fontSize="20px"));
  check(await $(".intakeRows strong").first().evaluate(el=>getComputedStyle(el).fontSize==="20px"),"large text");
  await validate();
  check(await $(".intakeRows").evaluate(el=>el.clientHeight>=72 && el.scrollHeight>el.clientHeight),"large text list");
  await text.evaluateAll(rows=>rows.forEach(row=>row.style.removeProperty("font-size")));
  await commit();
  check(await $(".orgCard").count()===5,"wrong mixed membership");
  check(await $("#orgOrder").inputValue()==="reverse","lost folder order");
  await press("#orgSelect");
  await choose("移到文件夹");
  check(!await $(".orgDestination").filter({hasText:"周末"}).count(),"can move to self");
  await $(".orgDestination").filter({hasText:"山海"}).click();
  await press("#orgSave");
  check(await $("#orgEdit").isVisible() && (await $("#orgError").innerText()).includes("合集"),"invalid move");
  await $(".orgDestination").filter({hasText:"旅行"}).click();
  await commit();check(!await $(".orgCard").count(),"source retained");
  await start();await find("000003",1);await mark("000003");await review(1);await commit();
  await press("#orgSelect");await choose("移到文件夹");
  await $(".orgAssign input").fill("夜航");await press(".orgDestination");await commit();
  await inGroup("tag","随身");
  await start();await type("books",257);
  await page.setViewportSize({width:740,height:360});
  await press(".intakeTools button:nth-of-type(2)");
  check(await $(".intakeFilters select").isDisabled(),"filter drift");
  await mark("000003");await review(256);
  check((await $(".intakeRows").innerText()).includes("000003"),"exclusion");
  await validate();await commit();
  await page.setViewportSize({width:1260,height:800});
  await inGroup("tag","搁置");
  await start();await find("第7话",1);await mark("第7话");await review(1);
  check((await $("#orgSave").innerText()).includes("隐藏"),"hidden warning missing");
  await press("#orgCancel");await start();await find("第7话",1);
  check(!await $(".intakeRows input:checked").count(),"cancel wrote draft");
  await mark("第7话");await review(1);await commit();
  check((await $("#orgMessage").innerText()).includes("隐藏区"),"recovery hint");
  check(!errors.length,errors.join(" "));
  return "groupIntakeOK";
}
