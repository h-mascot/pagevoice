using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace PageVoice.App;

// Freezes the screens and lets the user drag a box. Form pixels are screen pixels on every monitor.
internal sealed class RegionPicker : Form
{
    private const int SmallestSide = 5;

    private readonly Bitmap _screens;
    private readonly Bitmap _dimmed;
    private readonly TaskCompletionSource<Bitmap?> _picked = new();
    private Point? _start;
    private Rectangle _box;

    private RegionPicker(Rectangle area)
    {
        _screens = new Bitmap(area.Width, area.Height);
        using (var graphics = Graphics.FromImage(_screens)) graphics.CopyFromScreen(area.Location, Point.Empty, area.Size);
        _dimmed = new Bitmap(_screens);
        using (var graphics = Graphics.FromImage(_dimmed))
        using (var shade = new SolidBrush(Color.FromArgb(90, 0, 0, 0))) graphics.FillRectangle(shade, 0, 0, area.Width, area.Height);

        Text = "PageVoice — select a region";
        AutoScaleMode = AutoScaleMode.None;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = area;
        ShowInTaskbar = false;
        TopMost = true;
        DoubleBuffered = true;
        KeyPreview = true;
        Cursor = Cursors.Cross;
    }

    // Returns null when the user cancels.
    public static async Task<Bitmap?> PickAsync()
    {
        var previous = Native.GetForegroundWindow();
        var area = SystemInformation.VirtualScreen;
        using var picker = new RegionPicker(area);
        picker.Show();
        Native.SetWindowPos(picker.Handle, Native.HWND_TOPMOST, area.X, area.Y, area.Width, area.Height, 0);
        Native.SetForegroundWindow(picker.Handle);
        picker.Activate();
        var result = await picker._picked.Task;
        picker.Hide();
        Native.SetForegroundWindow(previous);
        return result;
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.CompositingMode = CompositingMode.SourceCopy;
        e.Graphics.DrawImage(_dimmed, e.ClipRectangle, e.ClipRectangle, GraphicsUnit.Pixel);
        if (_box.Width < 1 || _box.Height < 1) return;
        e.Graphics.DrawImage(_screens, _box, _box, GraphicsUnit.Pixel);
        using var border = new Pen(Color.FromArgb(122, 162, 255), 2);
        e.Graphics.DrawRectangle(border, _box);
    }

    protected override void OnPaintBackground(PaintEventArgs e) { }

    protected override void OnMouseDown(MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) Finish(null);
        else _start = e.Location;
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        if (_start is not { } start) return;
        var before = _box;
        _box = Rectangle.FromLTRB(Math.Min(start.X, e.X), Math.Min(start.Y, e.Y), Math.Max(start.X, e.X), Math.Max(start.Y, e.Y));
        Invalidate(Rectangle.Inflate(Rectangle.Union(before.IsEmpty ? _box : before, _box), 3, 3));
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        if (_start is null || e.Button != MouseButtons.Left) return;
        var box = Rectangle.Intersect(_box, new Rectangle(Point.Empty, _screens.Size));
        Finish(box.Width < SmallestSide || box.Height < SmallestSide ? null : _screens.Clone(box, _screens.PixelFormat));
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        if (e.KeyCode == Keys.Escape) Finish(null);
    }

    protected override void OnDeactivate(EventArgs e) => Finish(null);

    protected override void OnFormClosing(FormClosingEventArgs e) => Finish(null);

    protected override void OnDpiChanged(DpiChangedEventArgs e) => e.Cancel = true;

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            _screens.Dispose();
            _dimmed.Dispose();
        }
        base.Dispose(disposing);
    }

    private void Finish(Bitmap? region)
    {
        if (!_picked.TrySetResult(region)) region?.Dispose();
    }
}
