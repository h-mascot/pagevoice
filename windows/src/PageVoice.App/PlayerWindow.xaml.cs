using System.Windows;
using System.Windows.Automation;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using Screen = System.Windows.Forms.Screen;

namespace PageVoice.App;

// The floating player. It never takes focus, and is placed in screen pixels so mixed-DPI monitors work.
public partial class PlayerWindow : Window
{
    private const double BottomInset = 56;
    private static readonly Brush WordHighlight = new SolidColorBrush(Color.FromArgb(0x80, 0x5B, 0x8C, 0xFF));

    private readonly AppSettings _settings;
    private readonly DispatcherTimer _hideTimer = new();
    private nint _handle;
    private PixelPoint? _anchor;
    private PixelRect _pointerScreen;
    private (Native.Point Cursor, Native.Rect Window)? _drag;
    private string? _shownSentence;

    public event Action? PauseClicked;
    public event Action? StopClicked;
    public event Action? CloseClicked;
    public event Action<double>? SpeedPicked;

    public PlayerWindow(AppSettings settings)
    {
        _settings = settings;
        InitializeComponent();
        ShowSpeed(settings.Speed);
        _hideTimer.Tick += (_, _) => HidePlayer();
        SizeChanged += (_, _) => Place();
        Pill.MouseLeftButtonDown += OnDragStart;
        Pill.MouseMove += OnDragMove;
        Pill.MouseLeftButtonUp += OnDragEnd;
        Pill.LostMouseCapture += OnDragEnd;
    }

    public void Render(ReaderState state)
    {
        if (state.Phase == ReaderPhase.Idle)
        {
            HidePlayer();
            return;
        }
        MessageText.Visibility = Visibility.Collapsed;
        ReadingPanel.Visibility = Visibility.Visible;
        NoticeText.Text = state.Notice ?? "";
        NoticeText.Visibility = state.Notice is null ? Visibility.Collapsed : Visibility.Visible;
        ShowSentence(state);

        var paused = state.Phase == ReaderPhase.Paused;
        PauseButton.Content = paused ? "" : "";
        PauseButton.ToolTip = paused ? "Resume" : "Pause";
        AutomationProperties.SetName(PauseButton, paused ? "Resume" : "Pause");
        PauseButton.IsEnabled = StopButton.IsEnabled = state.Phase is ReaderPhase.Loading or ReaderPhase.Playing or ReaderPhase.Paused;
        LoadingText.Visibility = state.Phase == ReaderPhase.Loading ? Visibility.Visible : Visibility.Collapsed;
        CountText.Text = state.Total > 1 ? $"{state.Index + 1}/{state.Total}" : "";

        Present(state.Phase switch
        {
            ReaderPhase.Finished => TimeSpan.FromSeconds(2),
            ReaderPhase.Failed => TimeSpan.FromSeconds(6),
            _ => null,
        });
    }

    // Shows a short message in place of the player. Without a duration it stays until something replaces it.
    public void Flash(string message, TimeSpan? duration)
    {
        MessageText.Text = message;
        MessageText.Visibility = Visibility.Visible;
        ReadingPanel.Visibility = Visibility.Collapsed;
        Present(duration);
    }

    public void ShowSpeed(double speed)
    {
        SpeedText.Text = AppSettings.SpeedLabel(speed);
        SlowerButton.IsEnabled = speed > AppSettings.MinSpeed;
        FasterButton.IsEnabled = speed < AppSettings.MaxSpeed;
    }

    public void HidePlayer()
    {
        _hideTimer.Stop();
        Hide();
    }

    public void ResetPosition()
    {
        _settings.PlayerAnchor = _anchor = null;
        Place();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        _handle = new WindowInteropHelper(this).Handle;
        var style = Native.GetWindowLongPtr(_handle, Native.GWL_EXSTYLE);
        Native.SetWindowLongPtr(_handle, Native.GWL_EXSTYLE, style | Native.WS_EX_NOACTIVATE | Native.WS_EX_TOOLWINDOW);
        HwndSource.FromHwnd(_handle)!.AddHook(OnMessage);
    }

    protected override void OnDpiChanged(DpiScale oldDpi, DpiScale newDpi)
    {
        base.OnDpiChanged(oldDpi, newDpi);
        Dispatcher.BeginInvoke(Place, DispatcherPriority.Loaded);
    }

    private static nint OnMessage(nint window, int message, nint wParam, nint lParam, ref bool handled)
    {
        if (message != Native.WM_MOUSEACTIVATE) return 0;
        handled = true;
        return Native.MA_NOACTIVATE;
    }

    private void Present(TimeSpan? hideAfter)
    {
        _hideTimer.Stop();
        if (hideAfter is { } delay)
        {
            _hideTimer.Interval = delay;
            _hideTimer.Start();
        }
        if (IsVisible) return;
        _anchor = _settings.PlayerAnchor;
        _pointerScreen = ToPixels(Screen.FromPoint(System.Windows.Forms.Cursor.Position));
        // Invisible until it is placed, so it doesn't flash in the corner first.
        Opacity = 0;
        Show();
        UpdateLayout();
        Place();
        Opacity = 1;
    }

    private void Place()
    {
        if (_handle == 0 || !IsVisible || _drag is not null || !Native.GetWindowRect(_handle, out var rect)) return;
        var size = new PixelSize(rect.Right - rect.Left, rect.Bottom - rect.Top);
        var inset = (int)(BottomInset * VisualTreeHelper.GetDpi(this).DpiScaleY);
        var spot = PlayerPlacement.TopLeft(_anchor, size, [.. Screen.AllScreens.Select(ToPixels)], _pointerScreen, inset);
        MoveTo(spot.X, spot.Y);
    }

    private void MoveTo(int x, int y) =>
        Native.SetWindowPos(_handle, Native.HWND_TOPMOST, x, y, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOACTIVATE);

    private static PixelRect ToPixels(Screen screen) =>
        new(screen.WorkingArea.X, screen.WorkingArea.Y, screen.WorkingArea.Width, screen.WorkingArea.Height);

    private void ShowSentence(ReaderState state)
    {
        var failed = state.Phase == ReaderPhase.Failed;
        var sentence = failed ? state.Error ?? "Couldn't read this text" : state.Sentence;
        SentenceText.Foreground = failed ? Brushes.Salmon : PauseButton.Foreground;
        SentenceText.Inlines.Clear();
        Run? spoken = null;
        if (!failed && state.Word is { } word && word.End <= sentence.Length)
        {
            spoken = new Run(sentence.Substring(word.Start, word.Length)) { Background = WordHighlight };
            SentenceText.Inlines.AddRange(new Inline[] { new Run(sentence[..word.Start]), spoken, new Run(sentence[word.End..]) });
        }
        else SentenceText.Inlines.Add(new Run(sentence));

        if (_shownSentence != sentence) SentenceScroll.ScrollToTop();
        _shownSentence = sentence;
        if (spoken is null) return;
        // Long sentences show three lines at a time, so keep the spoken word in view.
        SentenceScroll.UpdateLayout();
        var top = spoken.ContentStart.GetCharacterRect(LogicalDirection.Forward).Top;
        if (double.IsFinite(top)) SentenceScroll.ScrollToVerticalOffset(Math.Max(0, top - 20));
    }

    private void OnDragStart(object sender, MouseButtonEventArgs e)
    {
        if (!Native.GetCursorPos(out var cursor) || !Native.GetWindowRect(_handle, out var rect)) return;
        _drag = (cursor, rect);
        Pill.CaptureMouse();
    }

    private void OnDragMove(object sender, MouseEventArgs e)
    {
        if (_drag is not { } drag || !Native.GetCursorPos(out var cursor)) return;
        MoveTo(drag.Window.Left + cursor.X - drag.Cursor.X, drag.Window.Top + cursor.Y - drag.Cursor.Y);
    }

    private void OnDragEnd(object sender, MouseEventArgs e)
    {
        if (_drag is not { } drag) return;
        _drag = null;
        Pill.ReleaseMouseCapture();
        if (!Native.GetWindowRect(_handle, out var rect) || (rect.Left == drag.Window.Left && rect.Top == drag.Window.Top)) return;
        _settings.PlayerAnchor = _anchor = new PixelPoint(rect.Left, rect.Bottom);
        Place();
    }

    private void OnPause(object sender, RoutedEventArgs e) => PauseClicked?.Invoke();
    private void OnStop(object sender, RoutedEventArgs e) => StopClicked?.Invoke();
    private void OnClose(object sender, RoutedEventArgs e) => CloseClicked?.Invoke();
    private void OnSlower(object sender, RoutedEventArgs e) => SpeedPicked?.Invoke(_settings.Speed - AppSettings.SpeedStep);
    private void OnFaster(object sender, RoutedEventArgs e) => SpeedPicked?.Invoke(_settings.Speed + AppSettings.SpeedStep);
}
