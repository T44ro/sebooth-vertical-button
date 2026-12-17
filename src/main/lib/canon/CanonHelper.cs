using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using Canon.Eos.Framework;
using Canon.Eos.Framework.Internal.SDK;

namespace CanonHelper
{
    class Program
    {
        private static EosFramework _framework;
        private static EosCamera _camera;
        private static IntPtr _cameraRef;
        private static string _liveViewPath = null;
        private static bool _liveViewRunning = false;
        private static bool _liveViewTftMode = false;
        private static System.Windows.Forms.Timer _liveViewTimer = null;
        private static ConcurrentQueue<string> _commandQueue = new ConcurrentQueue<string>();
        private static readonly object _cameraLock = new object();
        private static bool _exitRequested = false;

        [STAThread]
        static void Main(string[] args)
        {
            var stdout = new StreamWriter(Console.OpenStandardOutput());
            stdout.AutoFlush = true;
            Console.SetOut(stdout);

            // Parse arguments
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--live-view" && i + 1 < args.Length)
                {
                    _liveViewPath = args[i + 1];
                }
            }

            Console.WriteLine("STATUS:INITIALIZING");

            try
            {
                _framework = new EosFramework();
                var cameras = _framework.GetCameraCollection();
                if (cameras.Count == 0)
                {
                    Console.WriteLine("ERROR:No cameras found");
                    return;
                }

                _camera = cameras[0];
                
                // Get native camera handle via reflection
                var handleField = typeof(EosObject).GetField("_handle", BindingFlags.NonPublic | BindingFlags.Instance);
                if (handleField == null)
                {
                    Console.WriteLine("ERROR:Could not find camera handle");
                    return;
                }
                _cameraRef = (IntPtr)handleField.GetValue(_camera);

                // Set SaveTo to Camera-only (1) so the photo is reliably written to the SD card.
                try
                {
                    _camera.SetProperty(0x00000010, 1);
                }
                catch (Exception ex)
                {
                    Console.WriteLine("WARNING:Failed to set SaveTo property - " + ex.Message);
                }

                Console.WriteLine("STATUS:CONNECTED:" + _camera.DeviceDescription);

                // Live View path configured
                if (!string.IsNullOrEmpty(_liveViewPath))
                {
                    Console.WriteLine("STATUS:LV_PATH_CONFIGURED");
                }

                // Start Stdin background thread
                Thread stdinThread = new Thread(StdinReadLoop);
                stdinThread.IsBackground = true;
                stdinThread.Start();

                // Initialize Live View Timer (ticks on the main STA thread)
                _liveViewTimer = new System.Windows.Forms.Timer();
                _liveViewTimer.Interval = 30; // 30ms (~33 FPS) for smooth updates
                _liveViewTimer.Tick += LiveViewTimer_Tick;

                // Main loop processing COM and stdin commands
                while (!_exitRequested)
                {
                    // Process COM messages and WinForms messages on main STA thread
                    Application.DoEvents();

                    string command;
                    if (_commandQueue.TryDequeue(out command))
                    {
                        ExecuteCommand(command);
                    }

                    Thread.Sleep(10);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("ERROR:" + ex.Message);
            }
            finally
            {
                Shutdown();
            }
        }

        private static void StdinReadLoop()
        {
            try
            {
                string line;
                while ((line = Console.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (!string.IsNullOrEmpty(line))
                    {
                        _commandQueue.Enqueue(line);
                    }
                }
                _exitRequested = true;
            }
            catch 
            {
                _exitRequested = true;
            }
        }

        private static void ExecuteCommand(string line)
        {
            try
            {
                if (line.Equals("EXIT", StringComparison.OrdinalIgnoreCase) || line.Equals("STOP", StringComparison.OrdinalIgnoreCase))
                {
                    _exitRequested = true;
                    return;
                }
                else if (line.StartsWith("CAPTURE ", StringComparison.OrdinalIgnoreCase))
                {
                    string outputPath = line.Substring(8).Trim();
                    HandleCapture(outputPath);
                }
                else if (line.Equals("START_LV", StringComparison.OrdinalIgnoreCase))
                {
                    HandleStartLiveView();
                }
                else if (line.Equals("START_LV_TFT", StringComparison.OrdinalIgnoreCase))
                {
                    HandleStartLiveViewTft();
                }
                else if (line.Equals("STOP_LV", StringComparison.OrdinalIgnoreCase))
                {
                    HandleStopLiveView();
                }
                else if (line.Equals("START_POLLING", StringComparison.OrdinalIgnoreCase))
                {
                    HandleStartPolling();
                }
                else if (line.Equals("STOP_POLLING", StringComparison.OrdinalIgnoreCase))
                {
                    HandleStopPolling();
                }
                else if (line.Equals("KEEPALIVE", StringComparison.OrdinalIgnoreCase))
                {
                    HandleKeepAlive();
                }
                else if (line.Equals("REC_START", StringComparison.OrdinalIgnoreCase))
                {
                    HandleRecStart();
                }
                else if (line.Equals("REC_STOP", StringComparison.OrdinalIgnoreCase))
                {
                    HandleRecStop();
                }
                else if (line.StartsWith("REC_FETCH ", StringComparison.OrdinalIgnoreCase))
                {
                    HandleRecFetch(line.Substring(10).Trim());
                }
                else if (line.StartsWith("SET_ASPECT ", StringComparison.OrdinalIgnoreCase))
                {
                    HandleSetAspect(line.Substring(11).Trim());
                }
                else if (line.StartsWith("SET_PROP ", StringComparison.OrdinalIgnoreCase))
                {
                    HandleSetProp(line.Substring(9).Trim());
                }
                else if (line.StartsWith("BURST ", StringComparison.OrdinalIgnoreCase))
                {
                    HandleBurst(line.Substring(6).Trim());
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("ERROR:Command execution failed - " + ex.Message);
            }
        }

        // Resets the camera's auto power-off timer so an idle body never sleeps between sessions.
        // Device Busy during live view / capture is expected and harmless; the next tick retries.
        private static void HandleKeepAlive()
        {
            if (_cameraRef == IntPtr.Zero) return;
            uint err = EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_ExtendShutDownTimer, 0);
            if (err != 0)
            {
                Console.WriteLine("WARNING:KEEPALIVE err=0x" + err.ToString("X"));
            }
        }

        // kEdsPropID_Aspect (0x01000431): 0 = full frame, 13 = 1.6x crop. Used for the Landing zoom buttons.
        private static void HandleSetAspect(string arg)
        {
            int value;
            if (_camera == null || !int.TryParse(arg, out value)) return;
            try
            {
                _camera.SetProperty(0x01000431, value);
                Console.WriteLine("STATUS:ASPECT_OK:" + value);
            }
            catch (Exception ex)
            {
                Console.WriteLine("WARNING:SET_ASPECT failed - " + ex.Message);
            }
        }

        // "SET_PROP <iso|tv|av> <edsdk code>" through this session (a second EDSDK session would lock the camera).
        // Reports with WARNING, not ERROR: a capture waiting on stdout must not read this as its own failure.
        // Tv only works in M/Tv on the dial; the body can also be briefly busy, hence the retries.
        private static void HandleSetProp(string arg)
        {
            string[] parts = arg.Split(' ');
            int value;
            if (_camera == null || parts.Length != 2 || !int.TryParse(parts[1], out value)) return;
            uint prop;
            if (parts[0].Equals("iso", StringComparison.OrdinalIgnoreCase)) prop = kEdsPropID_ISOSpeed;
            else if (parts[0].Equals("tv", StringComparison.OrdinalIgnoreCase)) prop = kEdsPropID_Tv;
            else if (parts[0].Equals("av", StringComparison.OrdinalIgnoreCase)) prop = kEdsPropID_Av;
            else return;

            string lastError = "";
            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    lock (_cameraLock) { _camera.SetProperty(prop, value); }
                    Console.WriteLine("STATUS:PROP_OK:" + parts[0]);
                    return;
                }
                catch (Exception ex)
                {
                    lastError = ex.Message.Replace("\r", " ").Replace("\n", " ");
                    EdsGetEvent_Pin();
                    Thread.Sleep(300);
                }
            }
            Console.WriteLine("WARNING:PROP_FAIL:" + parts[0] + ":" + lastError);
        }

        private static void LiveViewTimer_Tick(object sender, EventArgs e)
        {
            if (!_liveViewRunning) return;

            try
            {
                byte[] imageBytes = null;
                lock (_cameraLock)
                {
                    if (_liveViewRunning)
                    {
                        imageBytes = _camera.GetLiveViewImage();
                    }
                }

                if (imageBytes != null && imageBytes.Length > 100)
                {
                    // Write to a temporary file, then copy to target to prevent Electron file reading collision
                    string tempPath = _liveViewPath + ".tmp";
                    File.WriteAllBytes(tempPath, imageBytes);
                    if (File.Exists(_liveViewPath))
                    {
                        File.Delete(_liveViewPath);
                    }
                    File.Move(tempPath, _liveViewPath);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("LV_ERROR:" + ex.Message);
            }
        }

        private static void HandleStartLiveView()
        {
            lock (_cameraLock)
            {
                if (_liveViewRunning) return;

                int retries = 5;
                for (int i = 1; i <= retries; i++)
                {
                    try
                    {
                        _camera.IsInLiveViewMode = true;
                        System.Threading.Thread.Sleep(500);
                        _camera.StartLiveView(true); // Always tft=true
                        System.Threading.Thread.Sleep(800);
                        _camera.LiveViewDevice = (EosLiveViewDevice)3; // Always Both
                        _liveViewRunning = true;
                        _liveViewTftMode = true;
                        if (!string.IsNullOrEmpty(_liveViewPath))
                        {
                            _liveViewTimer.Start();
                        }
                        Console.WriteLine("STATUS:LV_STARTED");
                        return; // Success
                    }
                    catch (Exception ex)
                    {
                        if (i == retries)
                        {
                            Console.WriteLine("ERROR:StartLiveView failed - " + ex.Message);
                        }
                        else
                        {
                            Console.WriteLine("WARNING:StartLiveView attempt " + i + " failed (" + ex.Message + "). Retrying in 500ms...");
                            System.Threading.Thread.Sleep(500);
                        }
                    }
                }
            }
        }

        private static void HandleStartLiveViewTft()
        {
            lock (_cameraLock)
            {
                if (_liveViewRunning)
                {
                    // Flag can be stale (camera dropped out of live view, e.g. after a capture or
                    // leaving the page) -> HDMI shows "No Signal". Re-assert the camera/HDMI output
                    // (this alone restarts EVF on Canon) and always answer, or Node waits 5 s.
                    try { _camera.LiveViewDevice = (EosLiveViewDevice)1; }
                    catch (Exception ex) { Console.WriteLine("WARNING:Re-assert TFT live view failed - " + ex.Message); }
                    _liveViewTftMode = true;
                    Console.WriteLine("STATUS:LV_STARTED_TFT");
                    return;
                }

                int retries = 5;
                for (int i = 1; i <= retries; i++)
                {
                    try
                    {
                        _camera.IsInLiveViewMode = true;
                        System.Threading.Thread.Sleep(500);
                        _camera.StartLiveView(true);
                        System.Threading.Thread.Sleep(800);
                        _camera.LiveViewDevice = (EosLiveViewDevice)3; // Both first to force mirror-up
                        System.Threading.Thread.Sleep(500);
                        _camera.LiveViewDevice = (EosLiveViewDevice)1; // Switch to Camera-only (TFT/HDMI) to prevent USB stalling
                        _liveViewRunning = true;
                        _liveViewTftMode = true;
                        // Do NOT start _liveViewTimer automatically here in TFT mode,
                        // to avoid locking or lagging the HDMI live preview stream.
                        Console.WriteLine("STATUS:LV_STARTED_TFT");
                        return; // Success
                    }
                    catch (Exception ex)
                    {
                        if (i == retries)
                        {
                            Console.WriteLine("ERROR:StartLiveViewTft failed - " + ex.Message);
                        }
                        else
                        {
                            Console.WriteLine("WARNING:StartLiveViewTft attempt " + i + " failed (" + ex.Message + "). Retrying in 500ms...");
                            System.Threading.Thread.Sleep(500);
                        }
                    }
                }
            }
        }

        private static void HandleStopLiveView()
        {
            lock (_cameraLock)
            {
                try
                {
                    if (_liveViewRunning)
                    {
                        _liveViewRunning = false;
                        if (_liveViewTimer != null)
                        {
                            _liveViewTimer.Stop();
                        }
                        _camera.StopLiveView();
                        _camera.IsInLiveViewMode = false;
                        _liveViewTftMode = false;
                        Console.WriteLine("STATUS:LV_STOPPED");
                    }
                }
                catch (Exception ex)
                {
                    Console.WriteLine("ERROR:StopLiveView failed - " + ex.Message);
                }
            }
        }

        private static void HandleStartPolling()
        {
            lock (_cameraLock)
            {
                if (_liveViewTimer != null && !string.IsNullOrEmpty(_liveViewPath))
                {
                    _camera.LiveViewDevice = (EosLiveViewDevice)3; // Switch to Both so host can poll frames
                    System.Threading.Thread.Sleep(200);
                    _liveViewTimer.Start();
                    Console.WriteLine("STATUS:POLLING_STARTED");
                }
            }
        }

        private static void HandleStopPolling()
        {
            lock (_cameraLock)
            {
                if (_liveViewTimer != null)
                {
                    _liveViewTimer.Stop();
                    _camera.LiveViewDevice = (EosLiveViewDevice)1; // Switch back to Camera-only (TFT/HDMI)
                    Console.WriteLine("STATUS:POLLING_STOPPED");
                }
            }
        }

        // Stops live view for a shot; returns whether it was running (pass to ResumeLiveView).
        // No fixed settle sleep here: callers snapshot the card first (that takes time anyway), then
        // SettleAfterLiveViewStop() tops it up to a short minimum. Device Busy after that is retried by
        // PressShutterNoAf. (Was 100 ms + 600 ms of sleep before every shot.)
        private static readonly System.Diagnostics.Stopwatch _lvStoppedAt = new System.Diagnostics.Stopwatch();
        private const int kLiveViewSettleMs = 200;

        private static bool SuspendLiveView()
        {
            lock (_cameraLock)
            {
                if (!_liveViewRunning) return false;
                _liveViewRunning = false;
                if (_liveViewTimer != null)
                {
                    _liveViewTimer.Stop();
                }
                try
                {
                    _camera.StopLiveView();
                }
                catch {}
                _lvStoppedAt.Restart();
            }
            return true;
        }

        private static void SettleAfterLiveViewStop(bool wasLiveViewRunning)
        {
            if (!wasLiveViewRunning) return;
            long left = kLiveViewSettleMs - _lvStoppedAt.ElapsedMilliseconds;
            if (left > 0) Thread.Sleep((int)left);
        }

        // Full shutter press without AF (what dslrBooth's CapturePhotoNoAf does). Device Busy (body still
        // leaving live view or finishing the live photo clip) is retried, so the shot fires the moment the
        // camera is ready instead of after a fixed worst-case wait.
        private static bool PressShutterNoAf()
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            uint err;
            int busy = 0;
            while (true)
            {
                err = EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_PressShutterButton, kEdsShutterButton_CompletelyNonAF);
                if (err != EDS_ERR_DEVICE_BUSY || sw.ElapsedMilliseconds > 4000) break;
                busy++;
                EdsGetEvent_Pin();
                Thread.Sleep(40);
            }
            EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_PressShutterButton, kEdsShutterButton_Off);
            if (busy > 0) Console.WriteLine("INFO:Shutter waited " + sw.ElapsedMilliseconds + " ms for Device Busy (" + busy + " retries)");
            if (err != 0) Console.WriteLine("WARNING:Shutter press err=0x" + err.ToString("X"));
            return err == 0;
        }

        private static bool IsStillImage(string name)
        {
            string n = name.ToUpperInvariant();
            return n.EndsWith(".JPG") || n.EndsWith(".JPEG") || n.EndsWith(".CR3") || n.EndsWith(".CR2") || n.EndsWith(".HIF");
        }

        private static void ResumeLiveView(bool wasLiveViewRunning)
        {
            if (!wasLiveViewRunning) return;
            Thread.Sleep(300);
            if (_liveViewTftMode)
            {
                HandleStartLiveViewTft();
            }
            else
            {
                HandleStartLiveView();
            }
        }

        // Flipbook: "BURST <ms> <outDir>". Holds the shutter for <ms> in continuous drive, waits for the
        // camera to finish writing, then downloads every new JPG in shot order as burst-000.jpg...
        // Bodies that refuse the DriveMode write keep their dial setting (set it to continuous by hand).
        private static void HandleBurst(string arg)
        {
            string[] parts = arg.Split(new[] { ' ' }, 2);
            int ms;
            if (parts.Length < 2 || !int.TryParse(parts[0], out ms) || ms <= 0)
            {
                Console.WriteLine("ERROR:BURST usage: BURST <ms> <outDir>");
                return;
            }
            string outDir = parts[1].Trim();

            bool wasLiveViewRunning = false;
            bool driveSet = false;
            try
            {
                Directory.CreateDirectory(outDir);
                wasLiveViewRunning = SuspendLiveView();

                lock (_cameraLock)
                {
                    var knownFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    CollectFiles(_cameraRef, "", knownFiles, null);
                    SettleAfterLiveViewStop(wasLiveViewRunning);

                    try { _camera.SetProperty(kEdsPropID_DriveMode, 4); driveSet = true; Console.WriteLine("STATUS:BURST_DRIVE:high"); }
                    catch
                    {
                        try { _camera.SetProperty(kEdsPropID_DriveMode, 1); driveSet = true; Console.WriteLine("STATUS:BURST_DRIVE:normal"); }
                        catch (Exception ex) { Console.WriteLine("WARNING:BURST DriveMode not settable - " + ex.Message); }
                    }

                    uint err = EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_PressShutterButton, kEdsShutterButton_CompletelyNonAF);
                    try
                    {
                        if (err != 0)
                        {
                            Console.WriteLine("ERROR:BURST shutter press failed (0x" + err.ToString("X") + ")");
                            return;
                        }
                        var held = System.Diagnostics.Stopwatch.StartNew();
                        while (held.ElapsedMilliseconds < ms)
                        {
                            EdsGetEvent_Pin();
                            Thread.Sleep(50);
                        }
                    }
                    finally
                    {
                        EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_PressShutterButton, kEdsShutterButton_Off);
                    }

                    // Wait until the buffer is flushed to the card: new-file count stable for 1.5 s (max 30 s)
                    var newFiles = new List<NewFile>();
                    int lastCount = -1;
                    var stable = System.Diagnostics.Stopwatch.StartNew();
                    var total = System.Diagnostics.Stopwatch.StartNew();
                    while (total.ElapsedMilliseconds < 30000)
                    {
                        EdsGetEvent_Pin();
                        Thread.Sleep(300);
                        var all = new List<NewFile>();
                        CollectFiles(_cameraRef, "", null, all);
                        newFiles = all.FindAll(f => !knownFiles.Contains(f.Key));
                        if (newFiles.Count != lastCount) { lastCount = newFiles.Count; stable.Restart(); }
                        else if (lastCount > 0 && stable.ElapsedMilliseconds >= 1500) break;
                    }

                    var jpgs = newFiles.FindAll(f => f.Name.EndsWith(".JPG", StringComparison.OrdinalIgnoreCase));
                    jpgs.Sort((a, b) => string.Compare(a.Key, b.Key, StringComparison.OrdinalIgnoreCase));
                    if (jpgs.Count == 0)
                    {
                        Console.WriteLine("ERROR:BURST no JPG written (RAW-only or shutter blocked?)");
                        return;
                    }

                    int saved = 0;
                    foreach (var f in jpgs)
                    {
                        string dest = Path.Combine(outDir, "burst-" + saved.ToString("D3") + ".jpg");
                        uint dl = DownloadFile(f.Ref, f.Size, dest);
                        if (dl == 0) saved++;
                        else Console.WriteLine("WARNING:BURST download failed for " + f.Name + " (0x" + dl.ToString("X") + ")");
                    }
                    // Keep the card clean like CAPTURE does (RAW siblings included)
                    foreach (var f in newFiles) EdsDeleteDirectoryItem(f.Ref);

                    if (saved == 0) Console.WriteLine("ERROR:BURST download failed");
                    else Console.WriteLine("BURST_DONE:" + saved);
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("ERROR:BURST exception - " + ex.Message);
            }
            finally
            {
                if (driveSet)
                {
                    try { lock (_cameraLock) { _camera.SetProperty(kEdsPropID_DriveMode, 0); } } catch { }
                }
                ResumeLiveView(wasLiveViewRunning);
            }
        }

        private static void HandleCapture(string outputPath)
        {
            bool wasLiveViewRunning = false;
            var t = System.Diagnostics.Stopwatch.StartNew();
            long tShutter = -1, tFile = -1;

            try
            {
                // 1. Suspend live view if running
                wasLiveViewRunning = SuspendLiveView();

                lock (_cameraLock)
                {
                    // Snapshot existing files on card (by folder/name, so mixed cards
                    // e.g. leftover IMG_9219 from another camera don't hide the new shot)
                    var knownFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    CollectFiles(_cameraRef, "", knownFiles, null);
                    SettleAfterLiveViewStop(wasLiveViewRunning);

                    // 2. Trigger shutter (no AF: AF hunting in a dim booth was a multi-second, random delay)
                    if (!PressShutterNoAf())
                    {
                        try
                        {
                            _camera.TakePictureNoAf();
                        }
                        catch
                        {
                            _camera.TakePicture();
                        }
                    }
                    tShutter = t.ElapsedMilliseconds;

                    // 3. Poll for new photo on camera memory card
                    NewFile chosen = null;
                    List<NewFile> shotFiles = null;

                    for (int attempt = 0; attempt < 100; attempt++)
                    {
                        EdsGetEvent_Pin();
                        Thread.Sleep(100);

                        var newFiles = new List<NewFile>();
                        CollectFiles(_cameraRef, "", null, newFiles);
                        NewFile pick = null;
                        var mine = new List<NewFile>();
                        foreach (var f in newFiles)
                        {
                            // Stills only: the live photo clip may land on the card during this shot
                            if (knownFiles.Contains(f.Key) || !IsStillImage(f.Name)) continue;
                            mine.Add(f);
                            // Prefer JPG when camera writes RAW+JPG
                            if (pick == null || f.Name.EndsWith(".JPG", StringComparison.OrdinalIgnoreCase)) pick = f;
                        }

                        if (pick != null)
                        {
                            chosen = pick;
                            shotFiles = mine;
                            break;
                        }
                    }
                    tFile = t.ElapsedMilliseconds;

                    if (chosen != null)
                    {
                        // 4. Download file
                        uint err = DownloadFile(chosen.Ref, chosen.Size, outputPath);
                        if (err == 0)
                        {
                            Console.WriteLine("INFO:CAPTURE_TIMING shutter=" + tShutter + "ms file=" + tFile + "ms done=" + t.ElapsedMilliseconds + "ms lv=" + wasLiveViewRunning);
                            Console.WriteLine("SUCCESS:" + outputPath);
                            // 5. Clean up card (RAW sibling too, or the card fills up and every snapshot gets slower)
                            foreach (var f in shotFiles) EdsDeleteDirectoryItem(f.Ref);
                        }
                        else
                        {
                            Console.WriteLine("ERROR:Download failed (0x" + err.ToString("X") + ")");
                        }
                    }
                    else
                    {
                        Console.WriteLine("ERROR:Polling timed out. No new photo written to camera SD card.");
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine("ERROR:Capture exception - " + ex.Message);
            }
            finally
            {
                // 6. Resume live view if it was active
                ResumeLiveView(wasLiveViewRunning);
            }
        }

        // ── Live photo recorded by the camera itself (movie to SD card, clean sensor video) ──
        // REC_START: movie mode + record. REC_STOP: stop + back to stills at once (so the shutter follows the
        // countdown; the clip is located later). REC_FETCH <path>: find, download + delete the clip after the shot.
        private static HashSet<string> _recKnownFiles = null;
        private static NewFile _recPending = null;

        private static uint SetRecord(uint value)
        {
            uint v = value;
            return EdsSetPropertyData_Pin(_cameraRef, kEdsPropID_Record, 0, sizeof(uint), ref v);
        }

        private static void HandleRecStart()
        {
            lock (_cameraLock)
            {
                try
                {
                    _recPending = null;
                    _recKnownFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    CollectFiles(_cameraRef, "", _recKnownFiles, null);

                    uint err = EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_MovieSelectSwON, 0);
                    if (err != 0) Console.WriteLine("WARNING:MovieSelectSwON err=0x" + err.ToString("X"));

                    // The body needs a moment to switch to movie mode; Device Busy until then
                    for (int i = 0; i < 25; i++)
                    {
                        EdsGetEvent_Pin();
                        Thread.Sleep(120);
                        err = SetRecord(4);
                        if (err == 0)
                        {
                            Console.WriteLine("STATUS:REC_STARTED");
                            return;
                        }
                    }
                    Console.WriteLine("ERROR:REC_START failed (0x" + err.ToString("X") + ")");
                    EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_MovieSelectSwOFF, 0);
                }
                catch (Exception ex)
                {
                    Console.WriteLine("ERROR:REC_START exception - " + ex.Message);
                }
            }
        }

        // Stops recording and goes straight back to stills: the clip is located after the shot, in
        // REC_FETCH (waiting for the card write here delayed the shutter by up to several seconds).
        private static void HandleRecStop()
        {
            lock (_cameraLock)
            {
                try
                {
                    var t = System.Diagnostics.Stopwatch.StartNew();
                    uint err = SetRecord(0);
                    if (err != 0) Console.WriteLine("WARNING:Record stop err=0x" + err.ToString("X"));

                    // Busy while the body closes the movie: retry instead of a fixed wait
                    for (int i = 0; i < 40; i++)
                    {
                        err = EdsSendCommand_Pin(_cameraRef, kEdsCameraCommand_MovieSelectSwOFF, 0);
                        if (err != EDS_ERR_DEVICE_BUSY) break;
                        EdsGetEvent_Pin();
                        Thread.Sleep(50);
                    }
                    if (err != 0) Console.WriteLine("WARNING:MovieSelectSwOFF err=0x" + err.ToString("X"));
                    EdsGetEvent_Pin();
                    _recStopped = true;
                    Console.WriteLine("STATUS:REC_STOPPED (" + t.ElapsedMilliseconds + "ms)");
                }
                catch (Exception ex)
                {
                    Console.WriteLine("ERROR:REC_STOP exception - " + ex.Message);
                }
            }
        }

        private static bool _recStopped = false;

        private static void HandleRecFetch(string outputPath)
        {
            lock (_cameraLock)
            {
                var clip = _recPending;
                _recPending = null;
                try
                {
                    // Find the clip written since REC_START (the card write finishes during/after the shot)
                    for (int attempt = 0; clip == null && _recStopped && attempt < 100; attempt++)
                    {
                        EdsGetEvent_Pin();
                        var files = new List<NewFile>();
                        CollectFiles(_cameraRef, "", null, files);
                        foreach (var f in files)
                        {
                            if (_recKnownFiles != null && _recKnownFiles.Contains(f.Key)) continue;
                            if (f.Name.EndsWith(".MP4", StringComparison.OrdinalIgnoreCase) || f.Name.EndsWith(".MOV", StringComparison.OrdinalIgnoreCase))
                            {
                                clip = f;
                                break;
                            }
                        }
                        if (clip == null) Thread.Sleep(150);
                    }
                    _recStopped = false;
                    if (clip == null)
                    {
                        Console.WriteLine("ERROR:REC_FETCH no clip found on card");
                        return;
                    }

                    uint err = DownloadFile(clip.Ref, clip.Size, outputPath);
                    if (err == 0)
                    {
                        EdsDeleteDirectoryItem(clip.Ref);
                        Console.WriteLine("REC_SAVED:" + outputPath);
                    }
                    else
                    {
                        Console.WriteLine("ERROR:REC_FETCH download failed (0x" + err.ToString("X") + ")");
                    }
                }
                catch (Exception ex)
                {
                    Console.WriteLine("ERROR:REC_FETCH exception - " + ex.Message);
                }
            }
        }

        private static IntPtr FindNewestFile(IntPtr cameraRef, ref string newestName, ref ulong newestSize)
        {
            IntPtr newestRef = IntPtr.Zero;
            int volumeCount = 0;
            uint err = EdsGetChildCount_Pin(cameraRef, out volumeCount);
            if (err != 0) return IntPtr.Zero;

            for (int i = 0; i < volumeCount; i++)
            {
                IntPtr volumeRef = IntPtr.Zero;
                err = EdsGetChildAtIndex_Pin(cameraRef, i, out volumeRef);
                if (err == 0 && volumeRef != IntPtr.Zero)
                {
                    FindNewestFileInternal(volumeRef, ref newestRef, ref newestName, ref newestSize);
                }
            }
            return newestRef;
        }

        private static void FindNewestFileInternal(IntPtr parentRef, ref IntPtr newestRef, ref string newestName, ref ulong newestSize)
        {
            int count = 0;
            uint err = EdsGetChildCount_Pin(parentRef, out count);
            if (err != 0) return;

            for (int i = 0; i < count; i++)
            {
                IntPtr childRef = IntPtr.Zero;
                err = EdsGetChildAtIndex_Pin(parentRef, i, out childRef);
                if (err == 0 && childRef != IntPtr.Zero)
                {
                    Edsdk.EdsDirectoryItemInfo info;
                    err = Edsdk.EdsGetDirectoryItemInfo(childRef, out info);
                    if (err == 0)
                    {
                        if (info.isFolder != 0)
                        {
                            FindNewestFileInternal(childRef, ref newestRef, ref newestName, ref newestSize);
                        }
                        else
                        {
                            if (IsNewerFile(info.szFileName, newestName))
                            {
                                newestName = info.szFileName;
                                newestSize = info.Size;
                                newestRef = childRef;
                            }
                        }
                    }
                }
            }
        }

        private class NewFile
        {
            public string Key;
            public string Name;
            public ulong Size;
            public IntPtr Ref;
        }

        // Walks every volume/folder; adds "folder/name" keys to `keys` and/or full entries to `files`.
        private static void CollectFiles(IntPtr parentRef, string path, HashSet<string> keys, List<NewFile> files)
        {
            int count = 0;
            if (EdsGetChildCount_Pin(parentRef, out count) != 0) return;

            for (int i = 0; i < count; i++)
            {
                IntPtr childRef = IntPtr.Zero;
                if (EdsGetChildAtIndex_Pin(parentRef, i, out childRef) != 0 || childRef == IntPtr.Zero) continue;

                if (path == "")
                {
                    // Top level children are volumes (SD slots)
                    CollectFiles(childRef, "VOL" + i, keys, files);
                    continue;
                }

                Edsdk.EdsDirectoryItemInfo info;
                if (Edsdk.EdsGetDirectoryItemInfo(childRef, out info) != 0) continue;

                string key = path + "/" + info.szFileName;
                if (info.isFolder != 0)
                {
                    CollectFiles(childRef, key, keys, files);
                }
                else
                {
                    if (keys != null) keys.Add(key);
                    if (files != null) files.Add(new NewFile { Key = key, Name = info.szFileName, Size = info.Size, Ref = childRef });
                }
            }
        }

        private static bool IsNewerFile(string current, string newest)
        {
            if (newest == "") return true;
            int curNum = ExtractNumber(current);
            int newNum = ExtractNumber(newest);
            if (curNum >= 0 && newNum >= 0)
            {
                return curNum > newNum;
            }
            return string.Compare(current, newest, StringComparison.OrdinalIgnoreCase) > 0;
        }

        private static int ExtractNumber(string filename)
        {
            try
            {
                string clean = "";
                foreach (char c in filename)
                {
                    if (char.IsDigit(c)) clean += c;
                }
                if (clean.Length > 0) return int.Parse(clean);
            }
            catch { }
            return -1;
        }

        private static uint DownloadFile(IntPtr dirItemRef, ulong size, string destinationPath)
        {
            IntPtr streamRef = IntPtr.Zero;
            uint err = EdsCreateFileStream_Pin(destinationPath, 1, 2, out streamRef);
            if (err != 0) return err;

            try
            {
                err = EdsDownload_Pin(dirItemRef, size, streamRef);
                if (err != 0) return err;
                err = EdsDownloadComplete_Pin(dirItemRef);
                return err;
            }
            finally
            {
                if (streamRef != IntPtr.Zero) EdsRelease_Pin(streamRef);
            }
        }

        private static void Shutdown()
        {
            lock (_cameraLock)
            {
                _liveViewRunning = false;
            }
            if (_liveViewTimer != null)
            {
                try
                {
                    _liveViewTimer.Stop();
                    _liveViewTimer.Dispose();
                }
                catch {}
                _liveViewTimer = null;
            }

            lock (_cameraLock)
            {
                try
                {
                    if (_camera != null)
                    {
                        try { _camera.StopLiveView(); } catch {}
                        try { _camera.IsInLiveViewMode = false; } catch {}
                        _camera.Dispose();
                    }
                }
                catch {}
            }
            Console.WriteLine("STATUS:DISCONNECTED");
        }

        // P/Invokes
        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsGetChildCount")]
        private static extern uint EdsGetChildCount_Pin(IntPtr inParentRef, out int outCount);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsGetChildAtIndex")]
        private static extern uint EdsGetChildAtIndex_Pin(IntPtr inParentRef, int inIndex, out IntPtr outChildRef);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsCreateFileStream")]
        private static extern uint EdsCreateFileStream_Pin(string inFileName, uint inCreateDisposition, uint inDesiredAccess, out IntPtr outStream);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsDownload")]
        private static extern uint EdsDownload_Pin(IntPtr inDirItemRef, ulong inReadSize, IntPtr outStream);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsDownloadComplete")]
        private static extern uint EdsDownloadComplete_Pin(IntPtr inDirItemRef);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsRelease")]
        private static extern uint EdsRelease_Pin(IntPtr inRef);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsGetEvent")]
        private static extern uint EdsGetEvent_Pin();

        private const uint kEdsCameraCommand_ExtendShutDownTimer = 0x00000001;
        private const uint kEdsCameraCommand_MovieSelectSwON = 0x00000107;
        private const uint kEdsCameraCommand_MovieSelectSwOFF = 0x00000108;
        private const uint kEdsPropID_Record = 0x00000510;

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsSetPropertyData")]
        private static extern uint EdsSetPropertyData_Pin(IntPtr inRef, uint inPropertyID, int inParam, int inPropertySize, ref uint inPropertyData);
        private const uint kEdsCameraCommand_PressShutterButton = 0x00000004;
        private const int kEdsShutterButton_Off = 0;
        private const uint EDS_ERR_DEVICE_BUSY = 0x00000081;
        private const int kEdsShutterButton_CompletelyNonAF = 0x00010003;
        private const uint kEdsPropID_DriveMode = 0x00000401; // 0 single, 1 continuous, 4 high-speed continuous
        private const uint kEdsPropID_ISOSpeed = 0x00000402;
        private const uint kEdsPropID_Av = 0x00000405;
        private const uint kEdsPropID_Tv = 0x00000406;

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsSendCommand")]
        private static extern uint EdsSendCommand_Pin(IntPtr inCameraRef, uint inCommand, int inParam);

        [System.Runtime.InteropServices.DllImport("EDSDK.dll", EntryPoint = "EdsDeleteDirectoryItem")]
        private static extern uint EdsDeleteDirectoryItem(IntPtr inDirItemRef);
    }
}
