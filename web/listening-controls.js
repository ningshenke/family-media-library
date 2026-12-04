"use strict";

// One set of controls belongs to one open queue. Sleep deadlines use elapsed real time at every speed.
function mountListeningControls(state, saveRate, pause) {
  const rate = $("audioRate"), mode = $("audioSleepMode"), custom = $("audioMinutes");
  let deadline = 0, afterPart = false, timer, stops = 0, stopped = false, closed = false;
  const part = state.kind === "music" ? "播完本曲" : "播完本章";
  rate.replaceChildren(...[50,75,100,125,150,175,200,250,300].map(n => new Option(n / 100 + "×", n)));
  rate.value = state.ratePercent;
  rate.disabled = false;
  mode.options[1].textContent = part;
  mode.value = "off";
  $("audioSleep").open = false;

  function updateInput() {
    custom.disabled = mode.value !== "custom";
    $("audioCustomMinutes").hidden = custom.disabled;
  }
  function render() {
    const remaining = Math.max(1,Math.ceil((deadline - Date.now()) / 60000));
    const label = afterPart ? part : deadline ? "剩余 " + remaining + " 分钟" : "关闭";
    $("audioSleepSummary").textContent = "睡眠定时 · " + label;
  }
  function stop() {
    clearTimeout(timer);
    deadline = 0;
    afterPart = false;
    stopped = true;
    ++stops;
    mode.value = "off";
    updateInput();
    render();
    pause();
  }
  function checkDeadline() {
    if (deadline && Date.now() >= deadline) { stop(); return true; }
    return false;
  }
  function tick() {
    if (!deadline || checkDeadline()) return;
    render();
    timer = setTimeout(tick, Math.min(60000,deadline - Date.now()));
  }
  rate.onchange = async () => {
    state.ratePercent = Number(rate.value);
    if (state.audio) state.audio.playbackRate = state.ratePercent / 100;
    rate.disabled = true;
    try { await saveRate(state.ratePercent); }
    catch (error) { if (!closed) $("audioMessage").textContent = "倍速未能同步：" + error.message; }
    finally { if (!closed) rate.disabled = false; }
  };
  mode.onchange = updateInput;
  $("audioSleepForm").onsubmit = event => {
    event.preventDefault();
    const minutes = mode.value === "custom" ? custom.valueAsNumber : Number(mode.value);
    if (!["off","part"].includes(mode.value) && (!Number.isInteger(minutes) || minutes < 1 || minutes > 240)) return;
    clearTimeout(timer);
    deadline = minutes > 0 ? Date.now() + minutes * 60000 : 0;
    afterPart = mode.value === "part";
    tick();
    render();
    $("audioSleep").open = false;
  };
  updateInput();
  render();
  document.addEventListener("visibilitychange",checkDeadline);
  return {
    get stops() { return stops; },
    checkDeadline,
    onPlay() { if (!checkDeadline()) stopped = false; },
    atEnd() {
      if (afterPart) stop();
      else checkDeadline();
      return stopped;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange",checkDeadline);
      rate.onchange = mode.onchange = $("audioSleepForm").onsubmit = null;
    }
  };
}
