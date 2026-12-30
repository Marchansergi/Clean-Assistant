// Ayudante nativo de Clean Assistant para Windows.
//
// Proceso pequeño que la app mantiene abierto y al que habla por stdin/stdout con una línea JSON por orden:
//   -> {"id":7,"op":"click","x":10,"y":20}
//   <- {"id":7,"ok":true,"r":{...}}   |   {"id":7,"ok":false,"err":"mensaje"}
//   <- {"ev":"esc2"}                   (eventos sin id)
//
// Se compila con el csc.exe que trae Windows (.NET Framework 4, C# 5): nada de sintaxis moderna aquí.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace CleanAssistant {

  static class Win32 {
    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
    [StructLayout(LayoutKind.Explicit)]
    public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT { public uint type; public INPUTUNION u; }
    [StructLayout(LayoutKind.Sequential)]
    public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);

    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint mapType);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char ch);
    [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
    [DllImport("user32.dll", EntryPoint = "GetWindowLong")] public static extern int GetWindowLong(IntPtr h, int i);
    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
    [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder s, ref uint size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT v, int size);
    [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
    [DllImport("gdi32.dll")] public static extern bool StretchBlt(IntPtr d, int x, int y, int w, int h, IntPtr s, int sx, int sy, int sw, int sh, uint rop);
    [DllImport("gdi32.dll")] public static extern int SetStretchBltMode(IntPtr dc, int mode);
  }

  /** Error con un mensaje pensado para que lo lea el agente. */
  class HelperException : Exception { public HelperException(string m) : base(m) { } }

  // ---------------------------------------------------------------- entrada

  static class Input {
    const uint KEY_EXT = 0x1, KEY_UP = 0x2, KEY_UNICODE = 0x4;
    static readonly int Size = Marshal.SizeOf(typeof(Win32.INPUT));
    public static long LastEsc;

    static void Send(List<Win32.INPUT> list) {
      if (list.Count == 0) return;
      uint n = Win32.SendInput((uint)list.Count, list.ToArray(), Size);
      if (n == 0) throw new HelperException("Windows ha bloqueado el ratón y el teclado: la ventana activa se ejecuta como administrador o hay un aviso de seguridad.");
    }

    static bool IsExtended(ushort vk) {
      return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5 || (vk >= 0xAD && vk <= 0xB3);
    }

    static Win32.INPUT Key(ushort vk, bool down) {
      if (vk == 0x1B) LastEsc = Environment.TickCount;
      Win32.INPUT i = new Win32.INPUT();
      i.type = 1;
      i.u.ki.wVk = vk;
      i.u.ki.wScan = (ushort)Win32.MapVirtualKey(vk, 0);
      i.u.ki.dwFlags = (down ? 0u : KEY_UP) | (IsExtended(vk) ? KEY_EXT : 0u);
      return i;
    }

    static Win32.INPUT Uni(char c, bool down) {
      Win32.INPUT i = new Win32.INPUT();
      i.type = 1;
      i.u.ki.wScan = c;
      i.u.ki.dwFlags = KEY_UNICODE | (down ? 0u : KEY_UP);
      return i;
    }

    static Win32.INPUT Mouse(uint flags, int data) {
      Win32.INPUT i = new Win32.INPUT();
      i.type = 0;
      i.u.mi.dwFlags = flags;
      i.u.mi.mouseData = unchecked((uint)data);
      return i;
    }

    static void One(Win32.INPUT i) { List<Win32.INPUT> l = new List<Win32.INPUT>(); l.Add(i); Send(l); }

    static uint Down(string b) { return b == "right" ? 0x8u : b == "middle" ? 0x20u : 0x2u; }
    static uint Up(string b) { return b == "right" ? 0x10u : b == "middle" ? 0x40u : 0x4u; }

    // Cada tecla es un código VK en decimal o "c:<carácter>", que se resuelve según la distribución activa.
    static ushort Vk(string token) {
      if (token.StartsWith("c:")) {
        short r = Win32.VkKeyScan(token[2]);
        if (r == -1) throw new HelperException("Esa tecla no existe en esta distribución de teclado: " + token.Substring(2));
        return (ushort)(r & 0xFF);
      }
      return ushort.Parse(token);
    }

    public static Win32.POINT Pos() { Win32.POINT p; Win32.GetCursorPos(out p); return p; }
    public static void Move(int x, int y) { Win32.SetCursorPos(x, y); }
    public static void Button(string b, bool down) { One(Mouse(down ? Down(b) : Up(b), 0)); }

    public static void KeysDown(IList keys) { foreach (object k in keys) One(Key(Vk(k.ToString()), true)); }
    public static void KeysUp(IList keys) { for (int n = keys.Count - 1; n >= 0; n--) One(Key(Vk(keys[n].ToString()), false)); }

    /** Clic completo en un solo viaje. Con restore, el puntero vuelve a donde lo tenía la persona. */
    public static void Click(int x, int y, string b, int count, IList mods, bool restore, int dwell) {
      Win32.POINT old = Pos();
      Win32.SetCursorPos(x, y);
      if (dwell > 0) Thread.Sleep(dwell); // deja que la app vea el "hover" antes de pulsar
      KeysDown(mods);
      try {
        for (int n = 0; n < count; n++) {
          One(Mouse(Down(b), 0));
          Thread.Sleep(12);
          One(Mouse(Up(b), 0));
          if (n < count - 1) Thread.Sleep(45);
        }
      } finally { KeysUp(mods); }
      if (restore) {
        Thread.Sleep(20);
        Win32.POINT now = Pos();
        if (Math.Abs(now.X - x) <= 2 && Math.Abs(now.Y - y) <= 2) Win32.SetCursorPos(old.X, old.Y);
      }
    }

    public static void Wheel(int clicks, bool horizontal) {
      int step = clicks > 0 ? 120 : -120;
      for (int n = 0; n < Math.Abs(clicks); n++) { One(Mouse(horizontal ? 0x1000u : 0x800u, step)); Thread.Sleep(8); }
    }

    public static void Combo(IList keys, int repeat) {
      List<ushort> vks = new List<ushort>();
      foreach (object k in keys) vks.Add(Vk(k.ToString()));
      for (int r = 0; r < repeat; r++) {
        foreach (ushort v in vks) { One(Key(v, true)); Thread.Sleep(4); }
        for (int n = vks.Count - 1; n >= 0; n--) { One(Key(vks[n], false)); Thread.Sleep(3); }
        if (r < repeat - 1) Thread.Sleep(18);
      }
    }

    /** Escribe en ráfagas pequeñas: rápido, pero sin perder letras en las apps lentas. */
    public static void Type(string text, int delay) {
      List<Win32.INPUT> l = new List<Win32.INPUT>();
      int pending = 0;
      int burst = delay > 0 ? 1 : 12;
      foreach (char c in text) {
        if (c == '\r') continue;
        if (c == '\n' || c == '\t') {
          Send(l); l.Clear(); pending = 0;
          Thread.Sleep(15);
          ushort vk = c == '\n' ? (ushort)0x0D : (ushort)0x09;
          One(Key(vk, true)); One(Key(vk, false));
          Thread.Sleep(15);
          continue;
        }
        l.Add(Uni(c, true)); l.Add(Uni(c, false));
        if (++pending >= burst) { Send(l); l.Clear(); pending = 0; Thread.Sleep(delay > 0 ? delay : 6); }
      }
      Send(l);
    }

    public static void ReleaseAll() {
      ushort[] mods = new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C, 0xA0, 0xA1, 0xA2, 0xA3, 0xA4, 0xA5 };
      foreach (ushort m in mods) if ((Win32.GetAsyncKeyState(m) & 0x8000) != 0) One(Key(m, false));
      if ((Win32.GetAsyncKeyState(1) & 0x8000) != 0) One(Mouse(0x4, 0));
      if ((Win32.GetAsyncKeyState(2) & 0x8000) != 0) One(Mouse(0x10, 0));
    }

    /** Tecla sin efecto: convierte a este proceso en "el último que recibió entrada" para poder traer ventanas al frente. */
    public static void Nudge() { One(Key(0xE8, true)); One(Key(0xE8, false)); }
  }

  // ---------------------------------------------------------------- ventanas

  class WindowInfo {
    public IntPtr H; public uint Pid; public string Title; public string Exe; public string Cls; public Win32.RECT R; public bool Min;
  }

  static class Windows {
    public static HashSet<uint> Skip = new HashSet<uint>();
    static readonly Dictionary<uint, string> exeCache = new Dictionary<uint, string>();

    static string ExeOf(uint pid) {
      string v;
      if (exeCache.TryGetValue(pid, out v)) return v;
      v = "";
      IntPtr h = Win32.OpenProcess(0x1000, false, pid);
      if (h != IntPtr.Zero) {
        StringBuilder sb = new StringBuilder(1024);
        uint n = 1024;
        if (Win32.QueryFullProcessImageName(h, 0, sb, ref n)) v = Path.GetFileName(sb.ToString());
        Win32.CloseHandle(h);
      }
      exeCache[pid] = v;
      return v;
    }

    /** Ventanas visibles de delante hacia atrás. Con popups incluye menús y desplegables sin título. */
    public static List<WindowInfo> List(bool popups) {
      List<WindowInfo> res = new List<WindowInfo>();
      Win32.EnumWindows(delegate(IntPtr h, IntPtr l) {
        if (!Win32.IsWindowVisible(h)) return true;
        int cloaked = 0;
        Win32.DwmGetWindowAttribute(h, 14, out cloaked, 4);
        if (cloaked != 0) return true;
        uint pid;
        Win32.GetWindowThreadProcessId(h, out pid);
        if (Skip.Contains(pid)) return true;
        StringBuilder t = new StringBuilder(512);
        Win32.GetWindowText(h, t, 512);
        StringBuilder c = new StringBuilder(256);
        Win32.GetClassName(h, c, 256);
        string cls = c.ToString();
        if (cls == "Progman" || cls == "WorkerW") return true;
        bool titled = t.Length > 0;
        if (!titled && !popups) return true;
        int ex = Win32.GetWindowLong(h, -20);
        if (!popups && (ex & 0x80) != 0) return true; // herramientas
        Win32.RECT r;
        if (Win32.DwmGetWindowAttribute(h, 9, out r, 16) != 0) Win32.GetWindowRect(h, out r);
        bool min = Win32.IsIconic(h);
        if (!min && (r.Right - r.Left < 8 || r.Bottom - r.Top < 8)) return true;
        WindowInfo w = new WindowInfo();
        w.H = h; w.Pid = pid; w.Title = t.ToString(); w.Exe = ExeOf(pid); w.Cls = cls; w.R = r; w.Min = min;
        res.Add(w);
        return true;
      }, IntPtr.Zero);
      return res;
    }

    public static Dictionary<string, object> ToMap(WindowInfo w, bool fg) {
      Dictionary<string, object> d = new Dictionary<string, object>();
      d["h"] = w.H.ToInt64(); d["pid"] = w.Pid; d["title"] = w.Title; d["exe"] = w.Exe; d["cls"] = w.Cls;
      d["x"] = w.R.Left; d["y"] = w.R.Top; d["w"] = w.R.Right - w.R.Left; d["ht"] = w.R.Bottom - w.R.Top;
      d["min"] = w.Min; d["fg"] = fg;
      return d;
    }

    /** La ventana con la que trabaja la persona: la del frente que no sea de esta app ni la barra de tareas. */
    public static WindowInfo Active() {
      IntPtr fg = Win32.GetForegroundWindow();
      List<WindowInfo> all = List(true);
      foreach (WindowInfo w in all) if (w.H == fg && w.Cls != "Shell_TrayWnd" && !w.Min) return w;
      foreach (WindowInfo w in all) if (!w.Min && w.Title.Length > 0 && w.Cls != "Shell_TrayWnd" && (Win32.GetWindowLong(w.H, -20) & 0x80) == 0) return w;
      return null;
    }

    public static bool Focus(IntPtr h) {
      if (!Win32.IsWindow(h)) throw new HelperException("Esa ventana ya no existe.");
      if (Win32.IsIconic(h)) Win32.ShowWindow(h, 9);
      for (int n = 0; n < 4; n++) {
        if (Win32.GetForegroundWindow() == h) return true;
        uint pid;
        uint mine = Win32.GetCurrentThreadId();
        uint other = Win32.GetWindowThreadProcessId(Win32.GetForegroundWindow(), out pid);
        if (n > 0) { try { Input.Nudge(); } catch (HelperException) { } }
        bool at = other != 0 && other != mine && Win32.AttachThreadInput(mine, other, true);
        Win32.BringWindowToTop(h);
        Win32.SetForegroundWindow(h);
        if (at) Win32.AttachThreadInput(mine, other, false);
        Thread.Sleep(20 + n * 25);
      }
      return Win32.GetForegroundWindow() == h;
    }
  }

  // ---------------------------------------------------------------- pantalla

  static class Screen {
    static ImageCodecInfo jpeg;

    public static string Shot(int x, int y, int w, int h, int outW, int outH, int quality) {
      if (jpeg == null) foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpeg = c;
      using (Bitmap full = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(full)) g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
        Bitmap res = full;
        try {
          if (outW != w || outH != h) {
            res = new Bitmap(outW, outH, PixelFormat.Format24bppRgb);
            using (Graphics g = Graphics.FromImage(res)) {
              g.InterpolationMode = outW < w ? InterpolationMode.HighQualityBilinear : InterpolationMode.HighQualityBicubic;
              g.PixelOffsetMode = PixelOffsetMode.HighQuality;
              g.DrawImage(full, new Rectangle(0, 0, outW, outH), 0, 0, w, h, GraphicsUnit.Pixel);
            }
          }
          using (MemoryStream ms = new MemoryStream())
          using (EncoderParameters ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
            res.Save(ms, jpeg, ep);
            return Convert.ToBase64String(ms.ToArray());
          }
        } finally { if (!object.ReferenceEquals(res, full)) res.Dispose(); }
      }
    }

    const int TW = 128, TH = 72;

    static byte[] Thumb(int x, int y, int w, int h, IList masks) {
      using (Bitmap b = new Bitmap(TW, TH, PixelFormat.Format24bppRgb)) {
        using (Graphics g = Graphics.FromImage(b)) {
          IntPtr dst = g.GetHdc();
          IntPtr src = Win32.GetDC(IntPtr.Zero);
          Win32.SetStretchBltMode(dst, 3);
          Win32.StretchBlt(dst, 0, 0, TW, TH, src, x, y, w, h, 0x00CC0020);
          Win32.ReleaseDC(IntPtr.Zero, src);
          g.ReleaseHdc(dst);
        }
        BitmapData d = b.LockBits(new Rectangle(0, 0, TW, TH), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
        byte[] px = new byte[TW * TH];
        byte[] row = new byte[d.Stride];
        for (int j = 0; j < TH; j++) {
          Marshal.Copy(new IntPtr(d.Scan0.ToInt64() + (long)j * d.Stride), row, 0, d.Stride);
          for (int i = 0; i < TW; i++) px[j * TW + i] = (byte)((row[i * 3] + row[i * 3 + 1] * 2 + row[i * 3 + 2]) / 4);
        }
        b.UnlockBits(d);
        if (masks != null) foreach (object o in masks) {
          IList m = (IList)o;
          int mx = (Convert.ToInt32(m[0]) - x) * TW / w, my = (Convert.ToInt32(m[1]) - y) * TH / h;
          int mr = (Convert.ToInt32(m[0]) + Convert.ToInt32(m[2]) - x) * TW / w + 1, mb = (Convert.ToInt32(m[1]) + Convert.ToInt32(m[3]) - y) * TH / h + 1;
          for (int j = Math.Max(0, my); j < Math.Min(TH, mb); j++) for (int i = Math.Max(0, mx); i < Math.Min(TW, mr); i++) px[j * TW + i] = 0;
        }
        return px;
      }
    }

    static int Diff(byte[] a, byte[] b) {
      int n = 0;
      for (int i = 0; i < a.Length; i++) if (Math.Abs(a[i] - b[i]) > 14) n++;
      return n;
    }

    /**
     * Espera a que la pantalla se quede quieta: hasta `begin` ms a que empiece a cambiar algo y luego
     * hasta `quiet` ms sin cambios, con `max` como tope. Un cursor parpadeando no cuenta.
     */
    public static Dictionary<string, object> Settle(int x, int y, int w, int h, int begin, int quiet, int max, IList masks) {
      Stopwatch sw = Stopwatch.StartNew();
      byte[] prev = Thumb(x, y, w, h, masks);
      bool changed = false;
      long last = 0;
      int tolerance = TW * TH / 300;
      while (sw.ElapsedMilliseconds < max) {
        Thread.Sleep(16);
        byte[] cur = Thumb(x, y, w, h, masks);
        if (Diff(prev, cur) > tolerance) { changed = true; last = sw.ElapsedMilliseconds; }
        prev = cur;
        long t = sw.ElapsedMilliseconds;
        if (!changed && t >= begin) break;
        if (changed && t - last >= quiet) break;
      }
      Dictionary<string, object> r = new Dictionary<string, object>();
      r["ms"] = sw.ElapsedMilliseconds; r["changed"] = changed;
      return r;
    }
  }

  // ---------------------------------------------------------------- UI Automation

  static class Ui {
    static readonly Dictionary<int, string> roles = new Dictionary<int, string>();
    static Condition interactive;
    static Condition withText;

    static void Role(List<Condition> l, ControlType t, string name) {
      roles[t.Id] = name;
      if (l != null) l.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
    }

    static void Init() {
      if (interactive != null) return;
      List<Condition> l = new List<Condition>();
      Role(l, ControlType.Button, "button"); Role(l, ControlType.SplitButton, "button"); Role(l, ControlType.Hyperlink, "link");
      Role(l, ControlType.Edit, "edit"); Role(l, ControlType.ComboBox, "combo"); Role(l, ControlType.CheckBox, "check");
      Role(l, ControlType.RadioButton, "radio"); Role(l, ControlType.MenuItem, "menu"); Role(l, ControlType.TabItem, "tab");
      Role(l, ControlType.ListItem, "item"); Role(l, ControlType.TreeItem, "item"); Role(l, ControlType.DataItem, "row");
      Role(l, ControlType.Slider, "slider"); Role(l, ControlType.Spinner, "spinner"); Role(l, ControlType.Document, "document");
      Condition visible = new PropertyCondition(AutomationElement.IsOffscreenProperty, false);
      Condition a = new AndCondition(visible, new OrCondition(l.ToArray()));
      Role(l, ControlType.Text, "text"); Role(l, ControlType.HeaderItem, "text");
      roles[ControlType.Image.Id] = "image"; roles[ControlType.Pane.Id] = "pane"; roles[ControlType.Group.Id] = "group"; roles[ControlType.Window.Id] = "window"; roles[ControlType.Custom.Id] = "custom"; roles[ControlType.List.Id] = "list";
      withText = new AndCondition(visible, new OrCondition(l.ToArray()));
      interactive = a;
    }

    static CacheRequest Cache(AutomationElementMode mode) {
      CacheRequest cr = new CacheRequest();
      cr.AutomationElementMode = mode;
      cr.Add(AutomationElement.NameProperty); cr.Add(AutomationElement.ControlTypeProperty); cr.Add(AutomationElement.BoundingRectangleProperty);
      cr.Add(AutomationElement.IsEnabledProperty); cr.Add(AutomationElement.IsPasswordProperty); cr.Add(AutomationElement.HasKeyboardFocusProperty);
      cr.Add(AutomationElement.HelpTextProperty);
      cr.Add(ValuePattern.ValueProperty); cr.Add(TogglePattern.ToggleStateProperty); cr.Add(SelectionItemPattern.IsSelectedProperty);
      return cr;
    }

    static object Prop(AutomationElement e, AutomationProperty p) {
      object v = e.GetCachedPropertyValue(p, true);
      return v == AutomationElement.NotSupported ? null : v;
    }

    static string Clip(string s, int n) {
      if (s == null) return "";
      s = s.Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ').Trim();
      return s.Length > n ? s.Substring(0, n) + "…" : s;
    }

    static object[] Row(AutomationElement e, Win32.RECT clip) {
      System.Windows.Rect r = e.Cached.BoundingRectangle;
      if (r.IsEmpty || double.IsInfinity(r.X)) return null;
      int x1 = Math.Max((int)r.Left, clip.Left), y1 = Math.Max((int)r.Top, clip.Top), x2 = Math.Min((int)r.Right, clip.Right), y2 = Math.Min((int)r.Bottom, clip.Bottom);
      if (x2 - x1 < 3 || y2 - y1 < 3) return null;
      string role;
      if (!roles.TryGetValue(e.Cached.ControlType.Id, out role)) role = "other";
      string name = Clip(e.Cached.Name, 120);
      if (name.Length == 0) name = Clip(e.Cached.HelpText, 120);
      bool pwd = e.Cached.IsPassword;
      string val = pwd ? "" : Clip(Prop(e, ValuePattern.ValueProperty) as string, 100);
      string flags = "";
      if (!e.Cached.IsEnabled) flags += "d";
      if (pwd) flags += "p";
      if (e.Cached.HasKeyboardFocus) flags += "f";
      object tg = Prop(e, TogglePattern.ToggleStateProperty);
      if (tg != null && (ToggleState)tg == ToggleState.On) flags += "c";
      object sel = Prop(e, SelectionItemPattern.IsSelectedProperty);
      if (sel != null && (bool)sel) flags += "s";
      return new object[] { name, role, x1, y1, x2 - x1, y2 - y1, flags, val, 0 };
    }

    /** Lanza el trabajo en otro hilo y se rinde si la app no contesta: UI Automation puede colgarse con apps bloqueadas. */
    [ThreadStatic] static string lastError;

    static T Timed<T>(int ms, T fallback, Func<T> work, out bool timedOut) {
      T res = fallback;
      Exception err = null;
      lastError = null;
      Thread t = new Thread(delegate() { try { res = work(); } catch (Exception e) { err = e; } });
      t.IsBackground = true;
      t.SetApartmentState(ApartmentState.MTA);
      t.Start();
      timedOut = !t.Join(ms);
      if (timedOut) return fallback;
      if (err != null) lastError = err.GetType().Name + ": " + err.Message;
      if (err != null && !(err is ElementNotAvailableException) && !(err is COMException) && !(err is InvalidOperationException) && !(err is ArgumentException)) throw err;
      return res;
    }

    public static Dictionary<string, object> Dump(IntPtr hwnd, bool text, int max, int timeout) {
      Init();
      Stopwatch sw = Stopwatch.StartNew();
      WindowInfo main = null;
      List<WindowInfo> all = Windows.List(true);
      if (hwnd != IntPtr.Zero) foreach (WindowInfo w in all) if (w.H == hwnd) main = w;
      if (main == null) main = Windows.Active();
      if (main != null) {
        // Un globo ("¿Traducir la página?") o un menú con el foco no es "la ventana": lo es su dueña, si no está
        // bloqueada por un cuadro de diálogo.
        IntPtr owner = Win32.GetAncestor(main.H, 3);
        if (owner != main.H && Win32.IsWindowEnabled(owner)) foreach (WindowInfo w in all) if (w.H == owner && !w.Min) { main = w; break; }
      }
      Dictionary<string, object> res = new Dictionary<string, object>();
      List<object[]> rows = new List<object[]>();
      res["els"] = rows;
      if (main == null) { res["win"] = null; res["ms"] = sw.ElapsedMilliseconds; return res; }
      res["win"] = Windows.ToMap(main, Win32.GetForegroundWindow() == main.H);
      // Menús, desplegables y diálogos de la misma app que están por delante.
      List<WindowInfo> roots = new List<WindowInfo>();
      foreach (WindowInfo w in all) {
        if (w.H == main.H) break;
        if (!w.Min && w.Cls != "Shell_TrayWnd" && (w.Pid == main.Pid || w.Cls == "#32768") && !w.Cls.StartsWith("tooltips_") && roots.Count < 4) roots.Add(w);
      }
      List<int[]> pops = new List<int[]>();
      foreach (WindowInfo w in roots) pops.Add(new int[] { w.R.Left, w.R.Top, w.R.Right - w.R.Left, w.R.Bottom - w.R.Top });
      res["pops"] = pops;
      roots.Add(main);
      bool late = false;
      int root0 = 0;
      foreach (WindowInfo w in roots) {
        int pop = w == main ? 0 : ++root0;
        int left = timeout - (int)sw.ElapsedMilliseconds;
        if (left < 60) { late = true; break; }
        WindowInfo win = w;
        bool to;
        List<object[]> part = Timed<List<object[]>>(left, null, delegate() {
          List<object[]> o = new List<object[]>();
          // La raíz se obtiene fuera de la caché: con el modo None no conservaría la referencia para buscar dentro.
          AutomationElement root = AutomationElement.FromHandle(win.H);
          using (Cache(AutomationElementMode.None).Activate()) {
            AutomationElementCollection c = root.FindAll(TreeScope.Descendants, text ? withText : interactive);
            foreach (AutomationElement e in c) {
              if (o.Count >= max * 3) break;
              object[] row = Row(e, win.R);
              if (row != null) o.Add(row);
            }
          }
          return o;
        }, out to);
        if (to) late = true;
        if (lastError != null) res["err"] = lastError;
        if (part != null) foreach (object[] row in part) { row[8] = pop; rows.Add(row); }
      }
      if (rows.Count > max * 3) rows.RemoveRange(max * 3, rows.Count - max * 3);
      res["late"] = late;
      res["ms"] = sw.ElapsedMilliseconds;
      return res;
    }

    static Dictionary<string, object> Describe(AutomationElement e) {
      Dictionary<string, object> d = new Dictionary<string, object>();
      Init();
      string role;
      if (!roles.TryGetValue(e.Cached.ControlType.Id, out role)) role = "other";
      d["name"] = Clip(e.Cached.Name, 160); d["role"] = role; d["password"] = e.Cached.IsPassword;
      return d;
    }

    /** Qué hay en un punto. Si es un texto o un icono suelto, sube hasta el botón o enlace que lo contiene. */
    public static Dictionary<string, object> At(int x, int y) {
      bool to;
      return Timed<Dictionary<string, object>>(400, null, delegate() {
        using (Cache(AutomationElementMode.Full).Activate()) {
          AutomationElement e = AutomationElement.FromPoint(new System.Windows.Point(x, y));
          Dictionary<string, object> first = Describe(e);
          Init();
          CacheRequest cr = CacheRequest.Current;
          for (int n = 0; n < 4 && e != null; n++) {
            Dictionary<string, object> d = Describe(e);
            string role = (string)d["role"];
            if (role == "button" || role == "link" || role == "menu" || role == "edit" || role == "check" || role == "tab" || role == "combo") return d;
            e = TreeWalker.ControlViewWalker.GetParent(e, cr);
          }
          return first;
        }
      }, out to);
    }

    public static Dictionary<string, object> Focused() {
      bool to;
      return Timed<Dictionary<string, object>>(300, null, delegate() {
        using (Cache(AutomationElementMode.None).Activate()) return Describe(AutomationElement.FocusedElement);
      }, out to);
    }

    /** Primera llamada en segundo plano: carga las bibliotecas para que la primera lectura real sea rápida. */
    public static void Warm() {
      bool to;
      try { Init(); Timed<object>(4000, null, delegate() { return AutomationElement.RootElement.Current.Name; }, out to); } catch (Exception) { }
    }
  }

  // ---------------------------------------------------------------- aplicaciones

  static class Apps {
    /** Todo lo que hay en el menú Inicio, incluidas las apps de la Microsoft Store. */
    public static List<object[]> List() {
      List<object[]> res = new List<object[]>();
      Exception err = null;
      Thread t = new Thread(delegate() {
        try {
          dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
          dynamic folder = shell.NameSpace("shell:AppsFolder");
          foreach (dynamic it in folder.Items()) res.Add(new object[] { (string)it.Name, (string)it.Path });
        } catch (Exception e) { err = e; }
      });
      t.SetApartmentState(ApartmentState.STA);
      t.IsBackground = true;
      t.Start();
      if (!t.Join(8000)) throw new HelperException("Windows no ha devuelto la lista de aplicaciones a tiempo.");
      if (err != null && res.Count == 0) throw err;
      return res;
    }

    /** Ruta de un navegador instalado, por si Windows no tiene ninguno predeterminado. */
    static string Browser() {
      foreach (string exe in new string[] { "msedge.exe", "chrome.exe", "firefox.exe", "brave.exe" })
        foreach (Microsoft.Win32.RegistryKey root in new Microsoft.Win32.RegistryKey[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine })
          using (Microsoft.Win32.RegistryKey k = root.OpenSubKey("Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe)) {
            string path = k == null ? null : k.GetValue(null) as string;
            if (path != null && File.Exists(path.Trim('"'))) return path.Trim('"');
          }
      throw new HelperException("No hay ningún navegador instalado.");
    }

    public static void Launch(string kind, string target) {
      if (kind == "browser") {
        Uri u = new Uri(target);
        if (u.Scheme != "http" && u.Scheme != "https") throw new HelperException("Solo se abren direcciones web.");
        ProcessStartInfo b = new ProcessStartInfo(Browser(), "\"" + u.AbsoluteUri + "\"");
        b.UseShellExecute = false;
        Process.Start(b);
        return;
      }
      ProcessStartInfo p = kind == "app"
        ? new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + target.Replace("\"", "") + "\"")
        : new ProcessStartInfo(target);
      p.UseShellExecute = true;
      Process.Start(p);
    }
  }

  // ---------------------------------------------------------------- programa

  static class Program {
    static readonly object outLock = new object();
    static StreamWriter output;
    static volatile bool watching;

    static JavaScriptSerializer Json() { JavaScriptSerializer j = new JavaScriptSerializer(); j.MaxJsonLength = int.MaxValue; j.RecursionLimit = 64; return j; }

    static void Write(object o) {
      string s = Json().Serialize(o);
      lock (outLock) { output.Write(s); output.Write('\n'); output.Flush(); }
    }

    static int I(Dictionary<string, object> d, string k, int def) { object v; return d.TryGetValue(k, out v) && v != null ? (int)Math.Round(Convert.ToDouble(v)) : def; }
    static long L(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? Convert.ToInt64(v) : 0; }
    static string S(Dictionary<string, object> d, string k, string def) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : def; }
    static bool B(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v is bool && (bool)v; }
    static IList A(Dictionary<string, object> d, string k) { object v; return d.TryGetValue(k, out v) && v is IList ? (IList)v : new object[0]; }

    static object Handle(Dictionary<string, object> q) {
      switch (S(q, "op", "")) {
        case "hello": {
          foreach (object p in A(q, "skip")) Windows.Skip.Add(Convert.ToUInt32(p));
          Dictionary<string, object> r = new Dictionary<string, object>();
          r["os"] = Environment.OSVersion.VersionString;
          return r;
        }
        case "pos": { Win32.POINT p = Input.Pos(); return new int[] { p.X, p.Y }; }
        case "move": Input.Move(I(q, "x", 0), I(q, "y", 0)); return null;
        case "down": Input.Button(S(q, "button", "left"), true); return null;
        case "up": Input.Button(S(q, "button", "left"), false); return null;
        case "click": Input.Click(I(q, "x", 0), I(q, "y", 0), S(q, "button", "left"), I(q, "count", 1), A(q, "mods"), B(q, "restore"), I(q, "dwell", 30)); return null;
        case "wheel": Input.Wheel(I(q, "clicks", 0), B(q, "h")); return null;
        case "keydown": Input.KeysDown(A(q, "keys")); return null;
        case "keyup": Input.KeysUp(A(q, "keys")); return null;
        case "combo": Input.Combo(A(q, "keys"), Math.Max(1, I(q, "repeat", 1))); return null;
        case "type": Input.Type(S(q, "text", ""), I(q, "delay", 0)); return null;
        case "release": Input.ReleaseAll(); return null;
        case "shot": return Screen.Shot(I(q, "x", 0), I(q, "y", 0), I(q, "w", 1), I(q, "h", 1), I(q, "ow", 1), I(q, "oh", 1), I(q, "q", 78));
        case "settle": return Screen.Settle(I(q, "x", 0), I(q, "y", 0), I(q, "w", 1), I(q, "h", 1), I(q, "begin", 90), I(q, "quiet", 70), I(q, "max", 1200), A(q, "masks"));
        case "windows": {
          IntPtr fg = Win32.GetForegroundWindow();
          List<object> r = new List<object>();
          foreach (WindowInfo w in Windows.List(false)) if (w.Cls != "Shell_TrayWnd") r.Add(Windows.ToMap(w, w.H == fg));
          return r;
        }
        case "focus": return Windows.Focus(new IntPtr(L(q, "h")));
        case "ui": return Ui.Dump(new IntPtr(L(q, "h")), B(q, "text"), I(q, "max", 160), I(q, "timeout", 1500));
        case "at": return Ui.At(I(q, "x", 0), I(q, "y", 0));
        case "focused": return Ui.Focused();
        case "apps": return Apps.List();
        case "launch": Apps.Launch(S(q, "kind", "url"), S(q, "target", "")); return null;
        case "watch": watching = B(q, "on"); return null;
      }
      throw new HelperException("Orden desconocida: " + S(q, "op", ""));
    }

    /** Doble Esc de la persona (no del agente) = parar. Solo se consulta mientras un agente trabaja. */
    static void WatchEsc() {
      bool was = false;
      long first = 0;
      for (;;) {
        Thread.Sleep(watching ? 25 : 200);
        if (!watching) { was = false; first = 0; continue; }
        bool now = (Win32.GetAsyncKeyState(0x1B) & 0x8000) != 0;
        if (now && !was && Math.Abs(Environment.TickCount - Input.LastEsc) > 200) {
          long t = Environment.TickCount;
          if (first != 0 && t - first < 600) {
            Dictionary<string, object> e = new Dictionary<string, object>();
            e["ev"] = "esc2";
            Write(e);
            first = 0;
          } else first = t;
        }
        was = now;
      }
    }

    static int Main() {
      try { if (!Win32.SetProcessDpiAwarenessContext(new IntPtr(-4))) Win32.SetProcessDPIAware(); } catch (EntryPointNotFoundException) { Win32.SetProcessDPIAware(); }
      UTF8Encoding utf8 = new UTF8Encoding(false);
      output = new StreamWriter(Console.OpenStandardOutput(), utf8, 1 << 16);
      StreamReader input = new StreamReader(Console.OpenStandardInput(), utf8, false, 1 << 16);
      Thread warm = new Thread(Ui.Warm); warm.IsBackground = true; warm.Start();
      Thread esc = new Thread(WatchEsc); esc.IsBackground = true; esc.Start();
      Dictionary<string, object> ready = new Dictionary<string, object>();
      ready["ev"] = "ready";
      Write(ready);
      string line;
      while ((line = input.ReadLine()) != null) {
        if (line.Length == 0) continue;
        Dictionary<string, object> res = new Dictionary<string, object>();
        try {
          Dictionary<string, object> q = Json().Deserialize<Dictionary<string, object>>(line);
          res["id"] = q.ContainsKey("id") ? q["id"] : null;
          object r = Handle(q);
          res["ok"] = true;
          res["r"] = r;
        } catch (Exception e) {
          res["ok"] = false;
          res["err"] = e.Message;
        }
        Write(res);
      }
      return 0;
    }
  }
}
