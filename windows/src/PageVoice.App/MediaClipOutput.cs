using System.IO;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Media.Core;
using Windows.Media.Devices;
using Windows.Media.Playback;
using Windows.Storage.Streams;

namespace PageVoice.App;

internal sealed class MediaClipOutput : IClipOutput
{
    private static readonly TimeSpan Poll = TimeSpan.FromMilliseconds(40);
    private static readonly TimeSpan StallLimit = TimeSpan.FromSeconds(10);

    internal static bool HasSoundOutput => !string.IsNullOrEmpty(MediaDevice.GetDefaultAudioRenderId(AudioDeviceRole.Default));

    private MediaPlayer? _player;
    private bool _paused;

    public async Task PlayAsync(SpeechClip clip, Action onStarted, Action<double> onTime, CancellationToken cancel)
    {
        if (!HasSoundOutput) throw new IOException("Windows has no sound output. Connect speakers or headphones and try again.");
        using var stream = new InMemoryRandomAccessStream();
        await stream.WriteAsync(clip.Audio.AsBuffer()).AsTask(cancel);
        stream.Seek(0);
        using var source = MediaSource.CreateFromStream(stream, clip.ContentType);
        using var player = new MediaPlayer { AutoPlay = false };
        // Keeps sentences out of the Windows media controls.
        player.CommandManager.IsEnabled = false;
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        player.MediaEnded += (_, _) => finished.TrySetResult();
        player.MediaFailed += (_, e) => finished.TrySetException(new IOException($"The audio could not be played ({e.Error})"));
        player.Source = source;
        cancel.ThrowIfCancellationRequested();

        _player = player;
        try
        {
            if (!_paused) player.Play();
            var started = false;
            var silent = TimeSpan.Zero;
            while (!finished.Task.IsCompleted)
            {
                await Task.WhenAny(finished.Task, Task.Delay(Poll, cancel));
                cancel.ThrowIfCancellationRequested();
                if (player.PlaybackSession.PlaybackState == MediaPlaybackState.Playing)
                {
                    silent = TimeSpan.Zero;
                    if (!started) onStarted();
                    started = true;
                    onTime(player.PlaybackSession.Position.TotalSeconds);
                }
                else if (!_paused && (silent += Poll) > StallLimit) throw new IOException("The audio did not start. Check your sound output.");
            }
            await finished.Task;
        }
        finally
        {
            if (_player == player) _player = null;
        }
    }

    public void Pause()
    {
        _paused = true;
        _player?.Pause();
    }

    public void Resume()
    {
        _paused = false;
        _player?.Play();
    }

    public void Stop()
    {
        _paused = false;
        _player?.Pause();
    }
}
