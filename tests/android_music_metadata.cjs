const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  const el=id=>"document.getElementById("+JSON.stringify(id)+")";
  const click=(root,text)=>evaluate("[..."+el(root)+".querySelectorAll('button')].find(b=>b.textContent==="+JSON.stringify(text)+").click()");
  await evaluate('document.querySelector("button[data-view=music]").click()');
  await until(el("audioList")+".querySelector('button.soundCover') && !document.body.hasAttribute('aria-busy')","music library");
  await evaluate(el("audioList")+".querySelector('button.soundCover').click()");
  await until(el("soundTracks")+".querySelector('details summary')","track list");
  await evaluate("[..."+el("soundTracks")+".querySelectorAll('li')].find(li=>/(网页选曲|整理曲名)/.test(li.innerText)).querySelector('summary').click()");
  await until(el("soundTracks")+".textContent.includes('曲目资料')","track actions");
  await click("soundTracks","曲目资料");
  await until(el("trackMetadata")+".open","track metadata editor");
  await evaluate(el("trackLookup")+".querySelector('summary').click();"+el("trackNameQuery")+".value='1366b057-6d90-4880-a1ba-9b8029bc759c';"+el("trackArtistQuery")+".value='';"+el("trackLookupForm")+".requestSubmit()");
  await until(el("trackResults")+".querySelector('select option[value=\"0\"]')!==null","live recording with release");
  await evaluate("var pick=[..."+el("trackResults")+".querySelectorAll('li')].find(li=>li.querySelector('select option[value=\"0\"]'));pick.querySelector('select').value='0';pick.querySelector('button').click()");
  await evaluate("for(const x of "+el("trackCompareFields")+".querySelectorAll('input')){if(!x.checked)x.click();}"+el("trackCopy")+".click();"+el("trackEdit")+".requestSubmit()");
  await until("!"+el("trackMetadata")+".open && !document.body.hasAttribute('aria-busy')","confirmed recording fields");
  await evaluate("[..."+el("soundTracks")+".querySelectorAll('button')].find(b=>b.textContent.includes('Imagine')).click()");
},{openVideos:false}).catch(e=>{console.error(e.message);process.exitCode=1});
