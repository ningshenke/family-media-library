async page=>{
  page.setDefaultTimeout(12000);
  const el=id=>page.locator("#"+id);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[],requests=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(/\/comic\/\d+$/.test(r.url()))requests.push(r.url());});
  const sheet=(i,n)=>'#stripPages > [data-issue="'+i+'"][data-page="'+n+'"]';
  const seek=async(i,n,y)=>{
    const node=page.locator(sheet(i,n));
    await node.waitFor();
    await node.evaluate((p,y)=>{
      const v=document.getElementById("stripView"),r=p.getBoundingClientRect();
      v.scrollTop+=r.top-v.getBoundingClientRect().top+y*r.height;
    },y);
    await page.waitForFunction(([selector,y])=>{
      const p=document.querySelector(selector),v=document.getElementById("stripView").getBoundingClientRect();
      const r=p?.getBoundingClientRect();
      return r && Math.abs(r.top+y*r.height-v.top)<2;
    },[sheet(i,n),y]);
  };
  const band=async(i,n,y,channel,minWidth=800)=>{
    const selector=sheet(i,n);
    await page.waitForFunction(([selector,y,minWidth])=>{
      const node=document.querySelector(selector),c=node?.querySelector(".stripDetail");
      if(!c || c.width<minWidth)return false;
      const v=document.getElementById("stripView").getBoundingClientRect(),b=c.getBoundingClientRect();
      const r=node.getBoundingClientRect();
      return Math.abs(r.top+y*r.height-v.top)<=2 && b.top<=v.top+1 && b.bottom>=Math.min(r.bottom,v.bottom)-1;
    },[selector,y,minWidth]);
    const result=await page.locator(selector).evaluate(node=>{
      const v=document.getElementById("stripView").getBoundingClientRect();
      const row=c=>{
        const r=c.getBoundingClientRect();
        const line=Math.floor((v.top+55-r.top)*c.height/r.height);
        const data=c.getContext("2d").getImageData(0,line,c.width,1).data;
        let diff=0;
        for(let x=100;x<300;x++){
          const a=Math.floor(x*c.width/800)*4;
          diff+=Math.abs(data[a]-data[a+4]);
        }
        const j=Math.floor(c.width*.8)*4;
        return {rgb:Array.from(data.slice(j,j+3)),diff:diff/200,area:c.width*c.height};
      };
      return Array.from(node.querySelectorAll("canvas"),row);
    });
    const [soft,sharp]=result;
    check(soft.area<=1600000 && sharp.area<=3200000,"oversized surface");
    check(sharp.rgb[channel]>165 && sharp.rgb.filter(c=>c>95).length===1,"wrong band "+JSON.stringify(result));
    if(minWidth===800)check(sharp.diff>180 && soft.diff<55,"detail missing "+JSON.stringify(result));
    return sharp.diff;
  };
  const sample=async()=>el("stripPages").evaluate(p=>{
    const areas=Array.from(p.querySelectorAll("canvas,img"),el=>el.tagName==="IMG" ?
      el.naturalWidth*el.naturalHeight : el.width*el.height);
    return {pages:p.childElementCount,largest:Math.max(...areas),pixels:areas.reduce((a,b)=>a+b,0)};
  });
  await page.setViewportSize({width:800,height:760});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();
  await page.locator('#lastReading .primary').click();
  await seek(2,1,.1);
  const contrast=await band(2,1,.1,0);
  const old=await page.locator(".stripDetail").elementHandle();
  await el("stripView").evaluate(v=>v.scrollBy(0,30));
  await band(2,1,.1+30/14000,0);
  check(await old.evaluate(c=>c.isConnected),"small scroll replaced the band");
  await seek(2,1,.31);await band(2,1,.31,1);
  check(await old.evaluate(c=>!c.isConnected && !c.width && !c.height),"old band retained");
  await page.keyboard.press("=");
  await band(2,1,.31,1);
  await page.keyboard.press("0");
  await band(2,1,.31,1);
  // A transient failure must keep the preview, avoid a retry loop and
  // allow a later, different part of the same page to be sharpened.
  await page.evaluate(()=>{
    const decode=window.createImageBitmap.bind(window);
    window.bandAttempts=0;
    window.createImageBitmap=(...args)=>{
      if(args[0] instanceof Blob && args.length>=5 && !window.bandAttempts++)
        return Promise.reject(Error("fixture"));
      return decode(...args);
    };
  });
  await seek(2,1,.56);
  await page.waitForFunction(()=>window.bandAttempts===1);
  await el("stripView").evaluate(v=>v.scrollBy(0,10));
  await page.waitForTimeout(200);
  check(await page.locator(sheet(2,1)).evaluate(n=>window.bandAttempts===1 &&
    n.firstElementChild.width>240 && !document.getElementById("stripRetry").offsetWidth),"failed band retry");
  await seek(2,1,.68);await band(2,1,.68,2);
  for(let n=1;n<=3;n++)await seek(2,n,.98);
  await seek(2,4,.35);
  await page.waitForTimeout(400);
  const tall=await sample();
  check(tall.pixels<9200000,"tall pages "+JSON.stringify(tall));
  await seek(2,4,.99);
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(160);
  for(let n=1;n<=7;n++)await seek(3,n,.20);
  for(let n=6;n>=3;n--)await seek(3,n,.20);
  await page.waitForTimeout(400);
  const sweep=await sample();
  const left=await page.locator(sheet(3,3)).evaluate(node=>{
    const r=node.getBoundingClientRect(),top=document.getElementById("stripView").getBoundingClientRect().top;
    return {pixels:top-r.top,height:r.height};
  });
  check(sweep.pixels<8300000,"sweep "+JSON.stringify(sweep));
  await el("stripBack").click();await el("collection").waitFor();
  const jpegId=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters[3].book);
  const checkpoint=()=>page.evaluate(id=>api("/books/"+id),jpegId);
  const saved=await checkpoint();
  check(saved.page===2 && Math.abs(saved.imageY/10000*left.height-left.pixels)<=1.1,
    "saved position differs from viewport "+JSON.stringify([left,saved.imageY]));
  // Simulate a dense phone screen for PDF.js' backing canvases.
  await page.evaluate(()=>Object.defineProperty(window,"devicePixelRatio",{value:3,configurable:true}));
  await page.locator('[data-view="library"]').first().click();
  const pickIssue=async n=>{
    await page.locator("#books .seriesVolume .issuePicker").first().click();
    await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
    await page.locator('.issueTiles [data-number="'+n+'"]').click();
  };
  await pickIssue(4);
  for(let n=1;n<=9;n++)await seek(4,n,.15);
  for(let n=8;n>=3;n--)await seek(4,n,.15);
  await page.waitForTimeout(450);
  const pdf=await sample();
  check(pdf.pixels<12000000,"pdf "+JSON.stringify(pdf));
  await el("stripBack").click();await el("collection").waitFor();
  check(requests.length<30,"repeated prefetch "+requests.length);
  // A dense landscape viewport should restore and refine the right JPEG.
  await page.setViewportSize({width:640,height:530});
  await page.evaluate(()=>Object.defineProperty(window,"devicePixelRatio",{value:2,configurable:true}));
  await pickIssue(3);
  await band(3,3,saved.imageY/10000,1,1150);
  await el("stripBack").click();await el("collection").waitFor();
  const after=await checkpoint();
  check(after.page===saved.page && after.imageY===saved.imageY && after.revision===saved.revision,
    "landscape reopen wrote progress "+JSON.stringify([saved.imageY,after.imageY,saved.revision,after.revision]));
  await page.setViewportSize({width:390,height:844});
  await pickIssue(5);
  for(const n of [1,2]){
    const image=page.locator(sheet(5,n));
    await image.waitFor();
    check(await image.evaluate(i=>i.tagName==="IMG" && i.naturalWidth===1600 && i.naturalHeight===2100),"flattened animation");
  }
  await el("stripBack").click();await el("collection").waitFor();
  await page.setViewportSize({width:800,height:760});
  await page.goto(new URL("/offline/",page.url()).href);
  await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await el("seriesCatalog").click();
  await el("seriesDialog").waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await el("seriesDialog").locator(".seriesTiles button").filter({hasText:"第002话"}).click();
  await el("seriesDialog").getByRole("button",{name:"下载所选",exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:30000});
  await page.context().setOffline(true);
  const openLocal=async()=>{
    await page.reload();
    await el("books").getByRole("button",{name:"阅读 · 第002话",exact:true}).click();
  };
  await openLocal();
  await page.locator(sheet(0,4)).waitFor();
  await seek(0,4,.31);await band(0,4,.31,1);
  await el("stripBack").click();
  await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await openLocal();await band(0,4,.31,1);
  check(!errors.length,errors.join(", "));
  return {pixelsOK:true,contrast,tall,sweep,pdf,requests:requests.length};
}
