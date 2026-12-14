async page=>{
  const el=id=>page.locator("#"+id);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let issue=2;
  const sheet=n=>'#stripPages [data-issue="'+issue+'"][data-page="'+n+'"]';
  const scroll=async(n,y)=>{
    const pageNode=page.locator(sheet(n));
    await pageNode.waitFor({timeout:7000});
    await pageNode.evaluate((node,y)=>{
      const v=document.getElementById("stripView"), r=node.getBoundingClientRect();
      v.scrollTop+=r.top-v.getBoundingClientRect().top+r.height*y;
    },y);
  };
  const detail=async(n,y,color,minWidth)=>{
    await page.waitForFunction(([selector,y,minWidth])=>{
      const node=document.querySelector(selector),canvas=node?.querySelector(".stripDetail");
      if (!canvas || canvas.width<minWidth) return false;
      const v=document.getElementById("stripView").getBoundingClientRect();
      const r=node.getBoundingClientRect(),d=canvas.getBoundingClientRect();
      return Math.abs(r.top+r.height*y-v.top)<2 && d.top<=v.top+1 &&
        d.bottom>=Math.min(r.bottom,v.bottom)-1;
    },[sheet(n),y,minWidth],{timeout:8000}).catch(async()=>{
      const state=await el("stripPages").evaluate(p=>Array.from(p.children,node=>({
        index:node.dataset.issue,page:node.dataset.page,
        top:node.getBoundingClientRect().top, h:node.getBoundingClientRect().height,
        canvases:[...node.querySelectorAll("canvas")].map(c=>[c.width,c.height,c.getBoundingClientRect().top])
      })));
      throw Error(JSON.stringify({n,y,minWidth,state,errors,message:await el("stripMessage").textContent()}));
    });
    const result=await page.locator(sheet(n)).evaluate(node=>{
      const [preview,c]=node.querySelectorAll("canvas");
      const row=canvas=>{
        const v=document.getElementById("stripView").getBoundingClientRect();
        const r=canvas.getBoundingClientRect();
        const y=Math.floor((v.top+120-r.top)*canvas.height/r.height);
        return canvas.getContext("2d").getImageData(0,y,canvas.width,1).data;
      };
      function contrast(a,w){
        let total=0;
        for(let i=100;i<300;i++){
          const x=Math.floor((i+.5)*w/800);
          total+=Math.abs(a[x*4]-a[(x+1)*4]);
        }
        return Math.round(total/200);
      }
      const data=row(c),x=Math.floor(.8*c.width)*4;
      return {width:c.width,area:c.width*c.height,preview:preview.width,
        rgb:Array.from(data.slice(x,x+3)),sharp:contrast(data,c.width),
        soft:contrast(row(preview),preview.width)};
    });
    check(result.area<=3200000 && result.rgb[color]>165 &&
      result.rgb.filter(c=>c>100).length===1,"wrong crop "+JSON.stringify(result));
    return result;
  };
  const enter=async()=>{
    await page.locator('[data-view="library"]').first().click();
    await page.locator("#books .seriesVolume .issuePicker").first().click();
    await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
    await page.locator('.issueTiles [data-number="2"]').click();
  };
  await page.setViewportSize({width:800,height:760});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);
  await el("enter").click();
  await enter();
  const start=await detail(1,.10,0,800);
  check(start.sharp>170 && start.soft<55,"missing fine lines "+JSON.stringify(start));
  const old=await page.locator(".stripDetail").elementHandle();
  await el("stripView").evaluate(v=>v.scrollBy(0,36));
  await detail(1,.10+36/14000,0,800);
  check(await old.evaluate(c=>c.isConnected),"tiny scroll repainted");
  await scroll(1,.36);await detail(1,.36,1,800);
  check(await old.evaluate(c=>!c.isConnected && !c.width),"old crop retained");
  await page.keyboard.press("=");
  await detail(1,.36,1,1000);
  await page.setViewportSize({width:390,height:844});
  await detail(1,.36,1,480);
  await page.keyboard.press("0");
  await page.waitForFunction(()=>!document.querySelector(".stripDetail"));
  await page.setViewportSize({width:800,height:760});
  await detail(1,.36,1,800);
  // Fail the next crop only. Keep the whole-page fallback, without a retry loop.
  await page.evaluate(()=>{
    const original=HTMLCanvasElement.prototype.getContext;
    window.attempts=0;
    HTMLCanvasElement.prototype.getContext=function(...args){
      if (this.width===800 && this.height>800 && !window.attempts++) throw Error("fixture");
      return original.apply(this,args);
    };
  });
  await scroll(1,.56);
  await page.waitForFunction(()=>window.attempts===1);
  await el("stripView").evaluate(v=>v.scrollBy(0,10));
  await page.waitForTimeout(250);
  check(await page.locator(sheet(1)).evaluate(n=>window.attempts===1 &&
    n.firstElementChild.width>400 && !document.getElementById("stripRetry").offsetWidth),
    "failed crop prevented reading or kept retrying");
  await scroll(1,.85);await detail(1,.85,0,800);
  await scroll(1,.98);await detail(1,.98,0,800);
  await scroll(2,.08);await detail(2,.08,1,800);
  check(!await page.locator(sheet(1)+" .stripDetail").count(),"offscreen crop kept");
  await scroll(1,.61);await detail(1,.61,2,800);
  await el("stripBack").click();
  await el("collection").waitFor();
  await page.reload();await enter();
  await detail(1,.61,2,800);
  await el("stripBack").click();await el("collection").waitFor();
  await page.goto(new URL("/offline/",page.url()).href);
  await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await el("seriesCatalog").click();
  await el("seriesDialog").waitFor({timeout:5000}).catch(async()=>{
    throw Error("offline dialog "+await el("message").innerText()+" "+errors.join(", "));
  });
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await el("seriesDialog").locator(".seriesTiles button").filter({hasText:"第002话"}).click();
  await el("seriesDialog").getByRole("button",{name:"下载所选",exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:30000});
  await page.context().setOffline(true);
  issue=0; // Only the second issue is downloaded.
  const openLocal=async()=>{
    await page.reload();
    await el("books").getByRole("button",{name:"阅读 · 第002话",exact:true}).click({timeout:6000});
  };
  await openLocal();
  await detail(1,.61,2,800);
  await scroll(1,.31);await detail(1,.31,1,800);
  await el("stripBack").click();
  await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await openLocal();
  await detail(1,.31,1,800);
  check(!errors.length,errors.join(", "));
  return {detailOK:start};
}