"""Drive a dedicated, explicitly selected Android emulator for the notebook scenario."""
import json
from pathlib import Path
import re
import subprocess
import time
from urllib.parse import urlsplit
from xml.etree import ElementTree

def tap_control(adb,attribute,value,resource=None,long_press=False,*,button=False):
    for _ in range(16):
        data = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        start, end = data.find("<hierarchy"), data.rfind("</hierarchy>")
        if start >= 0 and end >= start:
            view = ElementTree.fromstring(data[start:end+len("</hierarchy>")])
            node = next((n for n in view.iter("node") if n.get(attribute)==value
                         and (resource is None or n.get("resource-id")==resource)
                         and (not button or n.get("class")=="android.widget.Button")), None)
            if node is not None:
                x,y,right,bottom = map(int,re.findall(r"\d+",node.get("bounds")))
                center=[str((x+right)//2),str((y+bottom)//2)]
                if long_press:adb("shell","input","swipe",*center,*center,"650")
                else:adb("shell","input","tap",*center)
                return
        time.sleep(.25)
    raise RuntimeError("Android launcher control missing: "+value)


def enter_room(adb, origin, offline=False):
    adb("shell","input","keyevent","KEYCODE_WAKEUP")
    adb("shell","wm","dismiss-keyguard")
    adb("shell","am","force-stop","dev.readerrs.app")
    adb("shell","am","start","-W","-f","0x10008000","-n","dev.readerrs.app/.MainActivity")
    if offline:
        tap_control(adb,"text","离线书房")
        return
    tap_control(adb,"content-desc","服务器地址")
    adb("shell","input","keycombination","113","29")
    adb("shell","input","text",origin)
    adb("shell","input","keyevent","KEYCODE_BACK")
    tap_control(adb,"text","进入书房")


def install_emulator_apk(args):
    def adb(*command):
        return subprocess.check_output([args.adb,"-s",args.serial,*command],timeout=45).decode("utf8",errors="replace").strip()
    if adb("shell","getprop","ro.kernel.qemu") != "1":
        raise ValueError("This scenario expects an Android emulator")
    assert "Success" in adb("install","-r",str(args.apk.resolve()))
    return adb


def run_webview(args, adb, base, auth, scenario="android_notebook.cjs", enter=True, extra_args=()):
    origin="http://10.0.2.2:"+str(urlsplit(base).port)
    if enter:
        enter_room(adb,origin)
    pid=adb("shell","pidof","dev.readerrs.app")
    if not pid.isdigit(): raise RuntimeError("Expected one Reader RS WebView process")
    port=adb("forward","tcp:0","localabstract:webview_devtools_remote_"+pid)
    try:
        result=subprocess.run(["node",Path(__file__).with_name(scenario),port,origin,args.adb,args.serial,*extra_args],
                       input=json.dumps(auth).encode("utf8"),timeout=120,check=True,stdout=subprocess.PIPE)
        output=result.stdout.decode("utf8")
        if output: print(output.strip(),flush=True)
        return output
    finally:
        adb("forward","--remove","tcp:"+port)
