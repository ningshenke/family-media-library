using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("家庭影视音乐小说库")]
[assembly: AssemblyProduct("家庭影视音乐小说库")]
[assembly: AssemblyVersion("0.111.0.0")]
[assembly: AssemblyFileVersion("0.111.0.0")]

internal sealed class LibraryWindow : Form
{
    private readonly string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "FamilyMediaLibrary", "Profile");
    private readonly TextBox address = new TextBox();
    private readonly Button connect = new Button();
    private readonly WebView2 browser = new WebView2();
    private Uri server;
    private LocalServer host;

    [STAThread]
    private static void Main(string[] args)
    {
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
        var bar = new TableLayoutPanel { Dock = DockStyle.Top, ColumnCount = 4, AutoSize = true, Padding = new Padding(6) };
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
        var room = new Button { Text="本机家庭库", AutoSize=true };
        bar.Controls.Add(room,3,0);
        room.Click += delegate {
            try {
                host=LocalServer.Ensure();
                string phone=host.Lan==null ? "请先连接家庭 Wi-Fi。" : "手机地址：http://"+host.Lan+":5890";
                string info="内容目录："+host.Content+"\n"+phone+"\n\n首次创建管理员时，选择「是」将初始化码复制到剪贴板。";
                if(MessageBox.Show(this,info,Text,MessageBoxButtons.YesNo)==DialogResult.Yes) {
                    Clipboard.SetText(host.SetupCode());
                    MessageBox.Show(this,"初始化码已复制，有效期 15 分钟。",Text);
                }
            }catch(Exception error){MessageBox.Show(this,error.Message,Text);}
        };
        Controls.Add(browser);
        browser.Dock = DockStyle.Fill;
        Controls.Add(bar);
        connect.Click += delegate { Navigate(); };
        address.KeyDown += delegate(object sender, KeyEventArgs e) {
            if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; Navigate(); }
        };
        connect.Enabled = false;
        Shown += InitializeBrowser;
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
            address.Focus();
            return;
        }
        server = uri;
        try {
            File.WriteAllText(Path.Combine(home, "server.txt"), uri.GetLeftPart(UriPartial.Authority));
            browser.CoreWebView2.Navigate(uri.AbsoluteUri);
        } catch (Exception error) {
            MessageBox.Show(this, "无法连接服务器：" + error.Message, Text);
        }
    }
}
