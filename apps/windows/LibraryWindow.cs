using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("家庭影视音乐小说库")]
[assembly: AssemblyProduct("家庭影视音乐小说库")]
[assembly: AssemblyVersion("0.255.106.0")]
[assembly: AssemblyFileVersion("0.255.106.0")]

internal sealed class LibraryWindow : Form
{
    private readonly string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FamilyMediaLibrary", "Profile");
    private readonly TextBox address = new TextBox();
    private readonly Button connect = new Button();
    private readonly TableLayoutPanel connectionBar = new TableLayoutPanel();
    private readonly WebView2 browser = new WebView2();
    private readonly ToolStripMenuItem stop = new ToolStripMenuItem("停止本机服务并退出…") { Visible=false };
    private Uri server;
    private LocalServer host;

    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "--stop") {
            try { Environment.ExitCode=LocalServer.Stop(120000); }
            catch(Exception) { Environment.ExitCode=1; }
            return;
        }
        if (args.Length == 1 && args[0] == "--background") {
            try { LocalServer.Ensure(); }
            catch (Exception e) { Directory.CreateDirectory(LocalServer.Profile); File.WriteAllText(Path.Combine(LocalServer.Profile,"startup-error.txt"),e.Message); }
            return;
        }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new LibraryWindow());
    }

    private LibraryWindow()
    {
        Text = "家庭影视音乐小说库";
        MinimumSize = new Size(640, 460);
        Size = new Size(1120, 800);
        StartPosition = FormStartPosition.CenterScreen;
        Font = new Font("Microsoft YaHei UI", 9F);
        var menu = new MenuStrip { BackColor=Color.White, ForeColor=Color.FromArgb(23, 83, 71), Padding=new Padding(9,4,9,4) };
        var room = menu.Items.Add("本机家庭库");
        var change = menu.Items.Add("切换服务器");
        menu.Items.Add(stop);
        stop.Click += StopLocal;
        var bar = connectionBar;
        bar.Dock = DockStyle.Top;
        bar.ColumnCount = 3;
        bar.AutoSize = true;
        bar.BackColor = Color.White;
        bar.Padding = new Padding(12, 5, 12, 8);
        bar.Visible = false;
        change.Click += delegate {
            bar.Visible = !bar.Visible;
            if (bar.Visible) { address.Focus(); address.SelectAll(); }
        };
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        bar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        bar.Controls.Add(new Label { Text = "家庭服务器", AutoSize = true, Anchor = AnchorStyles.Left }, 0, 0);
        address.Dock = DockStyle.Fill;
        address.AccessibleName = "家庭服务器地址";
        address.Text = "http://127.0.0.1:5890";
        bar.Controls.Add(address, 1, 0);
        connect.Text = "连接";
        connect.AutoSize = true;
        bar.Controls.Add(connect, 2, 0);
        room.Click += delegate {
            try {
                host=LocalServer.Ensure();
                string phone=host.Lan==null ? "请先连接家庭 Wi-Fi。" : "手机地址：http://"+host.Lan+":5890";
                string info=phone+"\n\n内容目录："+host.Content;
                if (!host.NeedsSetup()) {
                    MessageBox.Show(this,info,"本机家庭库",MessageBoxButtons.OK);
                    return;
                }
                info+="\n\n首次创建管理员时，选择「是」将初始化码复制到剪贴板。";
                if(MessageBox.Show(this,info,Text,MessageBoxButtons.YesNo)==DialogResult.Yes) {
                    Clipboard.SetText(host.SetupCode());
                    MessageBox.Show(this,"初始化码已复制，有效期 15 分钟。",Text);
                }
            }catch(Exception error){MessageBox.Show(this,error.Message,Text);}
        };
        Controls.Add(browser);
        browser.Dock = DockStyle.Fill;
        Controls.Add(bar);
        Controls.Add(menu);
        MainMenuStrip = menu;
        connect.Click += delegate { Navigate(); };
        address.KeyDown += delegate(object sender, KeyEventArgs e) {
            if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; Navigate(); }
        };
        connect.Enabled = false;
        Shown += InitializeBrowser;
    }

    private async void StopLocal(object sender, EventArgs e)
    {
        const string title="停止本机服务并退出";
        string message="手机和其他设备将暂时无法连接这台电脑。请先保存阅读进度、暂停播放，等上传和同步结束。"+
            "\n\n程序会等待正在处理的请求、扫描和备份完成。下次打开本机家庭库或登录 Windows 时会重新启动服务。"+
            "\n\n要停止本机服务并退出吗？";
        if(MessageBox.Show(this,message,title,MessageBoxButtons.YesNo,MessageBoxIcon.Question,
            MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        string label=stop.Text;
        try {
            MainMenuStrip.Enabled=connectionBar.Enabled=false;
            stop.Text="正在停止，等待传输和任务完成…";
            await System.Threading.Tasks.Task.Run(()=>LocalServer.Stop(System.Threading.Timeout.Infinite));
            if(IsDisposed)return;
            MessageBox.Show(this,"本机家庭库服务已停止。可以安装更新，或通过 Windows 安全弹出内容盘。",title);
            Close();
        } catch(Exception error) {
            if(!IsDisposed)MessageBox.Show(this,error.Message,title,MessageBoxButtons.OK,MessageBoxIcon.Warning);
        } finally {
            if(!IsDisposed) {
                stop.Text=label;
                MainMenuStrip.Enabled=connectionBar.Enabled=true;
            }
        }
    }

    private async void InitializeBrowser(object sender, EventArgs e)
    {
        try {
            Directory.CreateDirectory(home);
            var config = Path.Combine(home, "server.txt");
            if (File.Exists(config)) address.Text = File.ReadAllText(config).Trim();
            if (address.Text.TrimEnd('/') == LocalServer.Local) {
                try { host=await System.Threading.Tasks.Task.Run(()=>LocalServer.Ensure()); }
                catch(Exception startupError) { MessageBox.Show(this,startupError.Message,Text); }
            }
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(home, "WebView2"));
            await browser.EnsureCoreWebView2Async(environment);
            browser.CoreWebView2.Settings.AreHostObjectsAllowed = false;
            browser.CoreWebView2.Settings.IsWebMessageEnabled = false;
            browser.CoreWebView2.NavigationCompleted += async delegate {
                if(host==null || browser.Source==null || browser.Source.AbsoluteUri!=LocalServer.Local+"/" || !host.Running()) return;
                try {
                    if(!host.NeedsSetup() || browser.Source.AbsoluteUri!=LocalServer.Local+"/") return;
                    string code=new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(host.SetupCode());
                    await browser.ExecuteScriptAsync("if(location.origin==="+
                        new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(LocalServer.Local)+
                        " && location.pathname==='/' && document.getElementById('code')) document.getElementById('code').value="+code);
                } catch(Exception) { /* The local initialization button remains available. */ }
            };
            browser.CoreWebView2.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs request) {
                request.Handled = true;
                if (SameServer(request.Uri)) browser.CoreWebView2.Navigate(request.Uri);
            };
            browser.CoreWebView2.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs request) {
                if (!SameServer(request.Uri)) request.Cancel = true;
            };
            connect.Enabled = true;
            Navigate();
        } catch (Exception error) {
            if (host != null && host.Running()) {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(LocalServer.Local) { UseShellExecute=true });
            } else MessageBox.Show(this, "无法启动桌面阅读器。"+error.Message, Text);
        }
    }

    private bool SameServer(string value)
    {
        Uri uri;
        return server != null && Uri.TryCreate(value, UriKind.Absolute, out uri) &&
            Uri.Compare(server, uri, UriComponents.SchemeAndServer, UriFormat.SafeUnescaped, StringComparison.OrdinalIgnoreCase) == 0;
    }

    private void Navigate()
    {
        if (!connect.Enabled) return;
        Uri uri;
        if (!Uri.TryCreate(address.Text.Trim(), UriKind.Absolute, out uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) ||
            uri.UserInfo.Length != 0 || uri.AbsolutePath != "/" || uri.Query.Length != 0 || uri.Fragment.Length != 0) {
            MessageBox.Show(this, "请输入家庭服务器的 HTTP 或 HTTPS 根地址。", Text);
            connectionBar.Visible = true;
            address.Focus();
            return;
        }
        server = uri;
        stop.Visible=SameServer(LocalServer.Local);
        try {
            File.WriteAllText(Path.Combine(home, "server.txt"), uri.GetLeftPart(UriPartial.Authority));
            browser.CoreWebView2.Navigate(uri.AbsoluteUri);
            connectionBar.Visible = false;
        } catch (Exception error) {
            MessageBox.Show(this, "无法连接服务器：" + error.Message, Text);
        }
    }
}
