"use strict";

function mediaTimeControl(player) {
  const form=document.createElement("form");
  form.className="mediaSeek";
  form.innerHTML='<label>跳转到时间<input aria-label="指定播放时间" type="text" placeholder="时:分:秒" maxlength="16" required></label><button>跳转播放位置</button><output role="status"></output>';
  const input=form.querySelector("input"), output=form.querySelector("output");
  form.onsubmit=event=>{
    event.preventDefault();
    const parts=input.value.trim().replaceAll("：",":").split(":");
    if(parts.length>3 || !parts.every((n,i)=>/^\d+$/.test(n) && (i===0 || (n.length<=2 && Number(n)<60)))) {
      output.textContent="请输入时:分:秒、分:秒或总秒数。";return;
    }
    const seconds=parts.reduce((t,n)=>t*60+Number(n),0);
    if(!Number.isFinite(player.duration) || player.duration<=0){output.textContent="当前媒体尚无可跳转的固定时长。";return;}
    if(seconds>player.duration){output.textContent="超出媒体时长 "+cinema.clock(player.duration);return;}
    player.currentTime=seconds;
    output.textContent="已跳到 "+cinema.clock(seconds);
    form.dispatchEvent(new Event("timejump",{bubbles:true}));
  };
  return form;
}
