using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Xml.Linq;

internal sealed class LocalServer
{
    internal static readonly string Profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FamilyMediaLibrary", "Profile");
    internal const string Local = "http://127.0.0.1:5890";
    private static readonly string Bin = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Host");
    internal readonly string Data, Content, Cache, Backups, Id, Marker;
    internal readonly IPAddress Lan;

    private LocalServer()
    {
        Directory.CreateDirectory(Profile);
        string settings = Path.Combine(Profile, "host.xml");
        if (!File.Exists(settings)) CreateSettings(settings);
        var xml = XElement.Load(settings);
        Id = Guid.Parse((string)xml.Element("id")).ToString("D");
        Data = Absolute(xml,"data"); Content = Absolute(xml,"content");
        Cache = Absolute(xml,"cache"); Backups = Absolute(xml,"backups");
        Marker = Path.Combine(Content,".family-library-id");
        if (!File.Exists(Marker) || File.ReadAllText(Marker) != Id) throw new IOException("请接回家庭内容盘：" + Content);
        foreach (var path in new[]{Data,Cache,Backups,"书籍","影片","音乐","有声书","音乐/.family-inbox","有声书/.family-inbox"})
            Directory.CreateDirectory(Path.IsPathRooted(path) ? path : Path.Combine(Content,path));
        Lan = LanAddress();
    }

    private static void CreateSettings(string settings)
    {
        string home = Directory.GetParent(Profile).FullName;
        string content = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "家庭影视音乐小说库");
        Directory.CreateDirectory(content);
        string marker = Path.Combine(content, ".family-library-id");
        string id = Guid.NewGuid().ToString("D");
        if (File.Exists(marker)) throw new IOException("此内容库已有实例标识，请恢复对应的 host.xml。");
        using (var file=new FileStream(marker,FileMode.CreateNew,FileAccess.Write))
        using (var writer=new StreamWriter(file,new UTF8Encoding(false))) writer.Write(id);
        new XElement("host",new XElement("id",id),new XElement("data",Path.Combine(home,"Data")),
            new XElement("content",content),new XElement("cache",Path.Combine(home,"Cache")),
            new XElement("backups",Path.Combine(home,"Backups"))).Save(settings);
    }

    private static string Absolute(XElement config, string field)
    {
        string value=(string)config.Element(field);
        if (String.IsNullOrWhiteSpace(value) || !Path.IsPathRooted(value)) throw new IOException("家庭库配置缺少完整路径：" + field);
        return Path.GetFullPath(value);
    }

    private static IPAddress LanAddress()
    {
        var cards=NetworkInterface.GetAllNetworkInterfaces().Where(n=>n.OperationalStatus==OperationalStatus.Up &&
            (n.NetworkInterfaceType==NetworkInterfaceType.Wireless80211 || n.NetworkInterfaceType==NetworkInterfaceType.Ethernet))
            .OrderByDescending(n=>n.NetworkInterfaceType==NetworkInterfaceType.Wireless80211);
        foreach(var card in cards) {
            var props=card.GetIPProperties();
            if(!props.GatewayAddresses.Any(g=>g.Address.AddressFamily==AddressFamily.InterNetwork)) continue;
            foreach(var item in props.UnicastAddresses) {
                var ip=item.Address;
                if(ip.AddressFamily!=AddressFamily.InterNetwork) continue;
                var b=ip.GetAddressBytes();
                if(b[0]==10 || (b[0]==172 && b[1]>=16 && b[1]<=31) || (b[0]==192 && b[1]==168)) return ip;
            }
        }
        return null;
    }

    // A desktop release need not change PDF.js. Publish only a complete
    // extraction and let other launches use it across application upgrades.
    private static string PdfRuntime(string root, string archive)
    {
        string key;
        using (var sha = System.Security.Cryptography.SHA256.Create())
        using (var zip = File.OpenRead(archive))
            key = BitConverter.ToString(sha.ComputeHash(zip)).Replace("-", "");
        string destination = Path.Combine(root, "pdf-sha256-" + key);
        if (Directory.Exists(destination)) return destination;
        using (var gate = new Mutex(false, "Local\\FamilyLibraryPdf-" + key))
        {
            try
            {
                if (!gate.WaitOne(TimeSpan.FromSeconds(30)))
                    throw new IOException("PDF 组件正在准备中，请稍后重试。");
            }
            catch (AbandonedMutexException) { /* previous launch was interrupted */ }
            try
            {
                if (Directory.Exists(destination)) return destination;
                Directory.CreateDirectory(root);
                string staging = Path.Combine(root, Guid.NewGuid().ToString("N"));
                System.IO.Compression.ZipFile.ExtractToDirectory(archive, staging);
                Directory.Move(staging, destination);
                return destination;
            }
            finally { gate.ReleaseMutex(); }
        }
    }

    private ProcessStartInfo Command(string command)
    {
        var info=new ProcessStartInfo(Path.Combine(Bin,"reader-rs-server.exe"),command) {UseShellExecute=false,CreateNoWindow=true,WorkingDirectory=Bin};
        var vars=info.EnvironmentVariables;
        vars["DATA_DIR"]=Data; vars["BOOKS_DIR"]=Path.Combine(Content,"书籍"); vars["VIDEOS_DIR"]=Path.Combine(Content,"影片");
        vars["MUSIC_DIR"]=Path.Combine(Content,"音乐"); vars["AUDIOBOOKS_DIR"]=Path.Combine(Content,"有声书");
        vars["VIDEO_CACHE_DIR"]=Cache; vars["KINDLE_CACHE_DIR"]=Path.Combine(Cache,"kindle");
        vars["OPDS_TEMP_DIR"]=Path.Combine(Cache,"opds"); vars["BACKUP_DIR"]=Backups;
        vars["HOST"]="127.0.0.1"; vars["PORT"]="5890"; vars["FAMILY_DESKTOP_INSTANCE"]=Id; vars["FAMILY_VOLUME_MARKER"]=Marker;
        vars.Remove("FAMILY_DESKTOP_LAN");
        if(Lan!=null) vars["FAMILY_DESKTOP_LAN"]=Lan.ToString();
        vars["READER_RS_NODE"]=Path.Combine(Bin,"node.exe"); vars["READER_RS_PDF_DIR"]=PdfRuntime(Path.Combine(Profile,"Runtime"),Path.Combine(Bin,"pdf-runtime.zip"));
        return info;
    }

    internal bool Running()
    {
        try {
            var req=(HttpWebRequest)WebRequest.Create(Local+"/api/v1/instance");
            req.Proxy=null;req.Timeout=800;
            using(var response=req.GetResponse())
            using(var input=new StreamReader(response.GetResponseStream())) {
                var info=new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,object>>(input.ReadToEnd());
                object id;
                return info.TryGetValue("desktopInstance",out id) && (id as string)==Id;
            }
        } catch(WebException) {return false;}
    }

    // Only the host in this installation, login session and library may be
    // signalled. Never send a stop request to a user-supplied server URL.
    private static Process DesktopProcess(string id, string bin, bool requestStop)
    {
        string path=Path.Combine(bin, "reader-rs-server.exe");
        int session;
        using(var self=Process.GetCurrentProcess())session=self.SessionId;
        var candidates=Process.GetProcessesByName("reader-rs-server");
        Process selected=null;
        try {
            foreach(var process in candidates) {
                try {
                    if(process.SessionId!=session ||
                       !String.Equals(process.MainModule.FileName,path,StringComparison.OrdinalIgnoreCase))continue;
                    string name=@"Local\FamilyMediaLibrary.Stop."+id+"."+process.Id;
                    EventWaitHandle signal;
                    if(!EventWaitHandle.TryOpenExisting(name,out signal))continue;
                    using(signal) {
                        // Pin the process handle before signalling. The launcher
                        // often did not start this process and must still be
                        // able to inspect its exit code after WaitForExit.
                        if(process.Handle==IntPtr.Zero || process.HasExited)continue;
                        if(requestStop) {
                            if(!signal.Set())throw new IOException("无法通知本机家庭库停止服务。");
                        } else if(!signal.WaitOne(0))continue;
                        selected=process;
                        return selected;
                    }
                } catch(InvalidOperationException) { /* Process exited during enumeration. */ }
                  catch(System.ComponentModel.Win32Exception) { /* Another Windows account. */ }
            }
            return null;
        } finally {
            foreach(var process in candidates)if(process!=selected)process.Dispose();
        }
    }

    // A stop request must never initialize a new library or start a server.
    // Share the launcher's mutex until the manual-reset event has been set.
    internal static int Stop(int timeout)
    {
        return StopAt(Profile,Bin,timeout);
    }

    private static int StopAt(string profile, string bin, int timeout)
    {
        Process server;
        using(var gate=new Mutex(false,@"Local\FamilyMediaLibraryHostStartup")) {
            try {if(!gate.WaitOne(20000))throw new IOException("本机服务正在启动，请稍后重试。");}
            catch(AbandonedMutexException){}
            try {
                var settings=Path.Combine(profile,"host.xml");
                if(!File.Exists(settings))throw new IOException("此账号还未配置本机家庭库。");
                string id=Guid.Parse((string)XElement.Load(settings).Element("id")).ToString("D");
                server=DesktopProcess(id,bin,true);
                if(server==null)throw new IOException("没有找到可停止的本机服务。服务可能已经停止，或仍在使用旧版。未强制结束任何程序。");
            } finally {gate.ReleaseMutex();}
        }
        using(server) {
            if(!server.WaitForExit(timeout))return 2;
            if(server.ExitCode!=0)throw new IOException("本机服务异常退出。请检查数据和内容盘，暂时不要拔盘。");
            return 0;
        }
    }

    internal static LocalServer Ensure()
    {
        using(var gate=new Mutex(false,@"Local\FamilyMediaLibraryHostStartup")) {
            try {if(!gate.WaitOne(20000))throw new IOException("家庭服务正在启动，请稍后重试。");}
            catch(AbandonedMutexException){}
            try {
                var host=new LocalServer();
                using(var closing=DesktopProcess(host.Id,Bin,false)) {
                    if(closing!=null)throw new IOException("本机服务正在等待传输和后台任务结束。请稍后再打开。");
                }
                if(host.Running())return host;
                using(var child=Process.Start(host.Command(""))) {
                    for(int i=0;i<50;i++) {
                        if(host.Running())return host;
                        if(child.HasExited)break;
                        Thread.Sleep(200);
                    }
                }
                throw new IOException("本机家庭服务启动失败。请检查内容盘、数据库目录及 5890 端口。");
            }finally{gate.ReleaseMutex();}
        }
    }

    internal string SetupCode()
    {
        if(!Running()) throw new IOException("本机家庭服务未就绪。");
        var info=Command("setup-code");
        info.RedirectStandardOutput=true;
        using(var child=Process.Start(info)) {
            var code=child.StandardOutput.ReadToEnd().Trim();
            child.WaitForExit();
            if(child.ExitCode!=0 || code.Length<12) throw new IOException("已有管理员，或初始化码无法生成。");
            return code;
        }
    }

    internal bool NeedsSetup()
    {
        var request=(HttpWebRequest)WebRequest.Create(Local+"/api/v1/auth/status");
        request.Proxy=null;request.Timeout=1000;
        using(var response=request.GetResponse())
        using(var reader=new StreamReader(response.GetResponseStream())) {
            var result=new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string,object>>(reader.ReadToEnd());
            return (bool)result["needsSetup"];
        }
    }
}
