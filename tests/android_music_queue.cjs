const {run}=require("./webview_session.cjs");
run(async({evaluate,until,credentials})=>{
  await evaluate('document.querySelector("button[data-view=music]").click()');
  await until('document.querySelector("[data-pane=playlists]") && !document.body.hasAttribute("aria-busy")',"music library");
  await evaluate('document.querySelector("[data-pane=playlists]").click()');
  await until('!document.querySelector("#musicLists").hidden && !document.body.hasAttribute("aria-busy")',"playlists");
  await evaluate('const choice=document.querySelector("#musicListChoice");choice.value='+JSON.stringify(credentials.playlist)+';choice.dispatchEvent(new Event("change"))');
  await until('document.querySelectorAll("#musicListTracks li").length===3 && !document.body.hasAttribute("aria-busy")',"shared playlist");
  await evaluate('document.querySelector("#listPlay").click()');
  await until('document.hidden',"native player");
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
