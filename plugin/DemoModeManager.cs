using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using BepInEx.Configuration;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.Controls;
using UnityEngine.InputSystem.LowLevel;
using UnityEngine.UI;
using YARG;
using YARG.Core;
using YARG.Core.Audio;
using YARG.Core.Game;
using YARG.Core.Input;
using YARG.Core.Song;
using YARG.Gameplay;
using YARG.Menu;
using YARG.Menu.Navigation;
using YARG.Menu.Persistent;
using YARG.Menu.Settings;
using YARG.Player;
using YARG.Playlists;
using YARG.Settings.Types;
using YARG.Song;

namespace YargRoomBridge
{
    public enum DemoLaunchSource
    {
        None = 0,
        Auto = 1,
        Manual = 2
    }

    public enum DemoPhase
    {
        Idle = 0,
        FadingOutToEnter = 1,
        FadingBackCancel = 2,
        LoadingDemoSong = 3,
        FadingInToDemo = 4,
        PlayingDemo = 5,
        FadingOutBetweenSongs = 6,
        FadingOutToMenu = 7,
        LoadingMainMenu = 8,
        FadingInToMenu = 9
    }

    public static class DemoModeManager
    {
        public const string AutoStartSettingFieldName = "PartyDemoModeAutoStart";

        private const float FadeOutDuration = 1.5f;
        private const float FadeInDuration = 1.5f;
        private const float LoadSettleDelay = 0.2f;
        private const float ManualEnterGraceSeconds = 0.35f;
        private const float LoadTimeoutSeconds = 15.0f;
        private const int MaxConsecutiveLoadFailures = 5;
        private const int MinSongLengthMs = 10000;
        private const int MaxRecentHistory = 25;

        private sealed class PlayerSnapshot
        {
            public YargPlayer Player;
            public Guid ProfileId;
            public bool WasBot;
            public bool WasSittingOut;
            public Instrument OrigCurrentInstrument;
            public Difficulty OrigCurrentDifficulty;
            public byte OrigHarmonyIndex;
            public PartyVocalsChartPreference OrigPartyVocalsChartPreference;
            public Modifier OrigModifiers;
        }

        private sealed class DemoSongAssignment
        {
            public YargPlayer Player;
            public Instrument Instrument;
            public Difficulty Difficulty;
            public byte HarmonyIndex;
            public PartyVocalsChartPreference PartyVocalsChartPreference;
            public bool SittingOut;
        }

        private static readonly FieldInfo GameManagerMixerField =
            typeof(GameManager).GetField("_mixer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo GameManagerLoadStateField =
            typeof(GameManager).GetField("_loadState", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo MusicPlayerMixerField =
            typeof(MusicPlayer).GetField("_mixer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo MenuManagerLastOpenMenuField =
            typeof(MenuManager).GetField("_lastOpenMenu", BindingFlags.Static | BindingFlags.NonPublic);
        private static readonly FieldInfo MenuManagerOpenMenusField =
            typeof(MenuManager).GetField("_openMenus", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo IdleDimmerResetTimerMethod =
            typeof(IdleDimmer).GetMethod("ResetTimer", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly MethodInfo IdleDimmerSetDimmedMethod =
            typeof(IdleDimmer).GetMethod("SetDimmed", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static ConfigFile _config;
        private static ConfigEntry<bool> _autoStartConfig;
        private static ConfigEntry<int> _idleTimeoutSecondsConfig;

        public static ToggleSetting AutoStartSetting { get; private set; }

        public static bool AutoStartEnabled => AutoStartSetting?.Value ?? _autoStartConfig?.Value ?? true;
        public static int IdleTimeoutSeconds => Math.Max(10, _idleTimeoutSecondsConfig?.Value ?? 300);

        private static bool _initialized;
        private static bool _inputHooked;
        private static volatile bool _rawButtonPressedPending;

        private static GameObject _fadeRootObj;
        private static Canvas _fadeCanvas;
        private static Image _fadeImage;
        private static float _fadeAlpha;

        private static DemoPhase _phase = DemoPhase.Idle;
        private static DemoLaunchSource _source = DemoLaunchSource.None;
        private static float _idleSeconds;
        private static float _demoStartTime;
        private static float _loadStartTime;
        private static float _songReadyAt;
        private static bool _songSettled;
        private static int _consecutiveLoadFailures;

        private static Vector2 _lastMousePos;
        private static bool _hasLastMousePos;

        private static Guid? _hostProfileIdAtDemoStart;
        private static readonly List<PlayerSnapshot> _snapshots = new List<PlayerSnapshot>();
        private static readonly List<DemoSongAssignment> _activeDemoAssignments = new List<DemoSongAssignment>();
        private static bool _usingTempBots;
        private static readonly List<YargProfile> _tempDemoProfiles = new List<YargProfile>();
        private static readonly List<YargPlayer> _tempDemoPlayers = new List<YargPlayer>();
        private static bool _playersTemporarilyRestoredForSave;

        private static readonly List<string> _recentSongHashes = new List<string>();
        private static readonly HashSet<string> _failedSongHashes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private static readonly System.Random _rng = new System.Random();

        private static SongEntry _currentDemoSong;
        private static GameManager _previousGameManager;
        private static StemMixer _activeFadeMixer;
        private static double _fadeStartMixerVolume = 1.0;
        private static bool _hasFadeMixer;

        public static DemoPhase CurrentPhase => _phase;
        public static DemoLaunchSource CurrentSource => _source;

        public static bool IsActive =>
            _phase != DemoPhase.Idle && _phase != DemoPhase.FadingBackCancel;

        public static bool IsInGameplayDemo =>
            _phase == DemoPhase.LoadingDemoSong ||
            _phase == DemoPhase.FadingInToDemo ||
            _phase == DemoPhase.PlayingDemo ||
            _phase == DemoPhase.FadingOutBetweenSongs;

        public static bool IsBlockingMenuInput =>
            _phase != DemoPhase.Idle &&
            _phase != DemoPhase.FadingBackCancel &&
            (_phase != DemoPhase.FadingInToMenu || _fadeAlpha > 0.15f);

        public static string ModeName =>
            !IsActive ? "off" : (_source == DemoLaunchSource.Manual ? "manual" : "auto");

        public static void Initialize(ConfigFile config)
        {
            _config = config;
            _autoStartConfig = config.Bind(
                "DemoMode",
                "AutoStartEnabled",
                true,
                "Automatically enter Demo Mode after IdleTimeoutSeconds of inactivity.");
            _idleTimeoutSecondsConfig = config.Bind(
                "DemoMode",
                "IdleTimeoutSeconds",
                300,
                "Seconds of inactivity before automatic Demo Mode starts (default: 300 = 5 minutes).");

            if (_idleTimeoutSecondsConfig.Value < 10)
            {
                _idleTimeoutSecondsConfig.Value = 10;
            }

            AutoStartSetting = new ToggleSetting(_autoStartConfig.Value, OnAutoStartToggled);
            YargRoomBridgePlugin.Log?.LogInfo(
                $"Demo mode config loaded (AutoStart={AutoStartEnabled}, IdleTimeout={IdleTimeoutSeconds}s)");
        }

        private static void OnAutoStartToggled(bool enabled)
        {
            if (_autoStartConfig != null)
            {
                _autoStartConfig.Value = enabled;
            }
            _config?.Save();
            if (!enabled)
            {
                _idleSeconds = 0f;
            }
        }

        public static void InitializeRuntime()
        {
            if (_initialized)
            {
                return;
            }

            EnsureFadeOverlay();
            if (!_inputHooked)
            {
                InputSystem.onEvent += OnRawInputEvent;
                _inputHooked = true;
            }

            _initialized = true;
            _idleSeconds = 0f;
            YargRoomBridgePlugin.Log?.LogInfo("Demo mode runtime initialized.");
        }

        public static void Shutdown()
        {
            if (_inputHooked)
            {
                InputSystem.onEvent -= OnRawInputEvent;
                _inputHooked = false;
            }

            RestoreAllPlayers();
            ClearFadeMixerTracking();

            if (_fadeRootObj != null)
            {
                UnityEngine.Object.Destroy(_fadeRootObj);
                _fadeRootObj = null;
            }
            _fadeCanvas = null;
            _fadeImage = null;
            _fadeAlpha = 0f;
            _phase = DemoPhase.Idle;
            _source = DemoLaunchSource.None;
            _idleSeconds = 0f;
            _currentDemoSong = null;
            _previousGameManager = null;
            _initialized = false;
        }

        public static void RecordActivity()
        {
            _idleSeconds = 0f;
        }

        public static void StartManualDemo()
        {
            if (IsActive)
            {
                return;
            }

            if (SongContainer.Count == 0)
            {
                try { ToastManager.ToastWarning("No songs loaded to play in Demo Mode."); } catch { }
                return;
            }

            StartDemoInternal(DemoLaunchSource.Manual);
        }

        private static void StartDemoInternal(DemoLaunchSource source)
        {
            if (_phase != DemoPhase.Idle && _phase != DemoPhase.FadingBackCancel)
            {
                return;
            }

            _source = source;
            _demoStartTime = Time.unscaledTime;
            _idleSeconds = 0f;
            _consecutiveLoadFailures = 0;

            CapturePlayersAndHost();
            CaptureCurrentFadeMixer();
            SetPhase(DemoPhase.FadingOutToEnter);
            YargRoomBridgePlugin.Log?.LogInfo($"Demo mode entering ({source}).");
        }

        private static void BeginExitToMainMenu()
        {
            if (_phase == DemoPhase.FadingOutToMenu ||
                _phase == DemoPhase.LoadingMainMenu ||
                _phase == DemoPhase.FadingInToMenu ||
                _phase == DemoPhase.Idle)
            {
                return;
            }

            YargRoomBridgePlugin.Log?.LogInfo($"Demo mode exiting to Main Menu (source={_source}, phase={_phase}).");
            CaptureCurrentFadeMixer();
            SetPhase(DemoPhase.FadingOutToMenu);
        }

        private static void BeginBetweenSongsFade()
        {
            if (_phase == DemoPhase.FadingOutBetweenSongs ||
                _phase == DemoPhase.FadingOutToMenu ||
                _phase == DemoPhase.LoadingMainMenu ||
                _phase == DemoPhase.FadingInToMenu ||
                _phase == DemoPhase.Idle)
            {
                return;
            }

            YargRoomBridgePlugin.Log?.LogInfo("Demo mode song finished — fading to black for next random song.");
            CaptureCurrentFadeMixer();
            SetPhase(DemoPhase.FadingOutBetweenSongs);
        }

        public static void OnGameManagerEndSong()
        {
            if (_phase == DemoPhase.PlayingDemo || _phase == DemoPhase.FadingInToDemo)
            {
                BeginBetweenSongsFade();
            }
        }

        public static void OnScoreScreenEnteredUnexpectedly()
        {
            if (!IsActive)
            {
                return;
            }

            YargRoomBridgePlugin.Log?.LogWarning("ScoreScreenMenu entered unexpectedly during Demo Mode — skipping immediately.");
            SetFadeAlpha(1f);
            LaunchNextRandomSongOrExit();
        }

        private static void SetPhase(DemoPhase next)
        {
            _phase = next;
        }

        private static void OnRawInputEvent(InputEventPtr eventPtr, InputDevice device)
        {
            if (device == null)
            {
                return;
            }

            if (!eventPtr.IsA<StateEvent>() && !eventPtr.IsA<DeltaStateEvent>())
            {
                return;
            }

            try
            {
                foreach (var control in eventPtr.EnumerateChangedControls(device, 0.01f))
                {
                    if (control is ButtonControl btn && !btn.noisy)
                    {
                        float value = btn.ReadValueFromEvent(eventPtr);
                        if (!btn.isPressed && value >= btn.pressPointOrDefault)
                        {
                            _rawButtonPressedPending = true;
                            break;
                        }
                    }
                }
            }
            catch
            {
            }
        }

        public static bool HandleMenuInput(YargPlayer player, ref GameInput input)
        {
            if (!IsActive)
            {
                if (input.Button)
                {
                    RecordActivity();
                }
                return false;
            }

            if (_phase == DemoPhase.FadingOutToMenu || _phase == DemoPhase.LoadingMainMenu)
            {
                return true;
            }

            if (_phase == DemoPhase.FadingInToMenu)
            {
                return _fadeAlpha > 0.15f;
            }

            if (_source == DemoLaunchSource.Auto)
            {
                if (input.Button && (Time.unscaledTime - _demoStartTime) > 0.15f)
                {
                    if (_phase == DemoPhase.FadingOutToEnter)
                    {
                        BeginCancelFade();
                    }
                    else
                    {
                        BeginExitToMainMenu();
                    }
                }
                return true;
            }

            // Manual mode: only Host (or any device if no human host was connected) pressing Back (MenuAction.Red) exits.
            if (input.Button &&
                (MenuAction)input.Action == MenuAction.Red &&
                (Time.unscaledTime - _demoStartTime) > ManualEnterGraceSeconds)
            {
                if (IsAuthorizedManualExitPlayer(player))
                {
                    if (_phase == DemoPhase.FadingOutToEnter)
                    {
                        BeginCancelFade();
                    }
                    else
                    {
                        BeginExitToMainMenu();
                    }
                }
            }

            return true;
        }

        public static bool HandleGameplayInput(YargPlayer player, ref GameInput input)
        {
            if (!IsActive)
            {
                return false;
            }

            if (_source == DemoLaunchSource.Auto && input.Button)
            {
                BeginExitToMainMenu();
            }

            // Suppress human gameplay inputs so bots play undisturbed during Demo Mode.
            return true;
        }

        private static bool IsAuthorizedManualExitPlayer(YargPlayer player)
        {
            if (!_hostProfileIdAtDemoStart.HasValue)
            {
                return true;
            }

            return player?.Profile != null && player.Profile.Id == _hostProfileIdAtDemoStart.Value;
        }

        private static void BeginCancelFade()
        {
            if (_phase == DemoPhase.FadingBackCancel)
            {
                return;
            }

            YargRoomBridgePlugin.Log?.LogInfo("Demo mode enter cancelled by user input — fading back in.");
            SetPhase(DemoPhase.FadingBackCancel);
        }

        public static void TickMainThread()
        {
            EnsureFadeOverlay();

            float dt = Mathf.Min(Time.unscaledDeltaTime, 0.05f);
            bool escPressed = false;
            bool anyKeyPressed = false;
            bool mouseMoved = false;
            bool mouseBtnOrScroll = false;

            try
            {
                var kb = Keyboard.current;
                if (kb != null)
                {
                    escPressed = kb.escapeKey.wasPressedThisFrame;
                    anyKeyPressed = kb.anyKey.wasPressedThisFrame;
                }
            }
            catch
            {
            }

            try
            {
                var mouse = Mouse.current;
                if (mouse != null)
                {
                    Vector2 mousePos = mouse.position.ReadValue();
                    Vector2 mouseDelta = mouse.delta.ReadValue();
                    if (_hasLastMousePos)
                    {
                        mouseMoved = mouseDelta.sqrMagnitude > 0.25f || (mousePos - _lastMousePos).sqrMagnitude >= 4f;
                    }
                    mouseBtnOrScroll =
                        mouse.leftButton.wasPressedThisFrame ||
                        mouse.rightButton.wasPressedThisFrame ||
                        mouse.middleButton.wasPressedThisFrame ||
                        mouse.forwardButton.wasPressedThisFrame ||
                        mouse.backButton.wasPressedThisFrame ||
                        mouse.scroll.ReadValue().sqrMagnitude > 0.01f;
                    _lastMousePos = mousePos;
                    _hasLastMousePos = true;
                }
            }
            catch
            {
            }

            bool rawBtn = _rawButtonPressedPending;
            _rawButtonPressedPending = false;

            bool anyDeviceButtonOrKey = rawBtn || anyKeyPressed || mouseBtnOrScroll;
            bool anyAutoWakeInput = anyDeviceButtonOrKey || mouseMoved;

            switch (_phase)
            {
                case DemoPhase.Idle:
                    TickIdle(dt, anyAutoWakeInput);
                    break;

                case DemoPhase.FadingOutToEnter:
                    TickFadingOutToEnter(dt, anyAutoWakeInput, escPressed);
                    break;

                case DemoPhase.FadingBackCancel:
                    TickFadingBackCancel(dt);
                    break;

                case DemoPhase.LoadingDemoSong:
                    TickLoadingDemoSong(anyAutoWakeInput, escPressed);
                    break;

                case DemoPhase.FadingInToDemo:
                    TickFadingInToDemo(dt, anyAutoWakeInput, escPressed);
                    break;

                case DemoPhase.PlayingDemo:
                    TickPlayingDemo(anyAutoWakeInput, escPressed);
                    break;

                case DemoPhase.FadingOutBetweenSongs:
                    TickFadingOutBetweenSongs(dt, anyAutoWakeInput, escPressed);
                    break;

                case DemoPhase.FadingOutToMenu:
                    TickFadingOutToMenu(dt);
                    break;

                case DemoPhase.LoadingMainMenu:
                    TickLoadingMainMenu();
                    break;

                case DemoPhase.FadingInToMenu:
                    TickFadingInToMenu(dt);
                    break;
            }
        }

        private static void TickIdle(float dt, bool anyAutoWakeInput)
        {
            if (_fadeAlpha > 0f)
            {
                SetFadeAlpha(0f);
            }

            SceneIndex scene = GetCurrentSceneSafe();
            bool inEligibleScene = scene == SceneIndex.Menu || scene == SceneIndex.Score;
            bool dialogOpen = false;
            try { dialogOpen = DialogManager.Instance != null && DialogManager.Instance.IsDialogShowing; } catch { }
            bool settingsOpen = false;
            try { settingsOpen = SettingsMenu.Instance != null && SettingsMenu.Instance.gameObject.activeInHierarchy; } catch { }

            if (!AutoStartEnabled ||
                anyAutoWakeInput ||
                IsLoadingActiveSafe() ||
                dialogOpen ||
                settingsOpen ||
                !inEligibleScene ||
                SongContainer.Count == 0)
            {
                _idleSeconds = 0f;
                return;
            }

            _idleSeconds += dt;
            if (_idleSeconds >= IdleTimeoutSeconds)
            {
                StartDemoInternal(DemoLaunchSource.Auto);
            }
        }

        private static void TickFadingOutToEnter(float dt, bool anyAutoWakeInput, bool escPressed)
        {
            float elapsed = Time.unscaledTime - _demoStartTime;
            if (elapsed > ManualEnterGraceSeconds)
            {
                if (_source == DemoLaunchSource.Auto && anyAutoWakeInput)
                {
                    BeginCancelFade();
                    return;
                }
                if (_source == DemoLaunchSource.Manual && escPressed)
                {
                    BeginCancelFade();
                    return;
                }
            }

            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 1f, dt / FadeOutDuration);
            SetFadeAlpha(nextAlpha);
            ApplyFadeMixerVolume(1.0 - SmoothStep(nextAlpha));

            if (nextAlpha >= 1f)
            {
                ClearFadeMixerTracking();
                LaunchNextRandomSongOrExit();
            }
        }

        private static void TickFadingBackCancel(float dt)
        {
            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 0f, dt / FadeInDuration);
            SetFadeAlpha(nextAlpha);
            ApplyFadeMixerVolume(1.0 - SmoothStep(nextAlpha));

            if (nextAlpha <= 0f)
            {
                RestoreFadeMixerVolumeFull();
                ClearFadeMixerTracking();
                RestoreAllPlayers();
                _source = DemoLaunchSource.None;
                _idleSeconds = 0f;
                SetPhase(DemoPhase.Idle);
            }
        }

        private static void TickLoadingDemoSong(bool anyAutoWakeInput, bool escPressed)
        {
            if (CheckWakeInputDuringDemo(anyAutoWakeInput, escPressed))
            {
                return;
            }

            SetFadeAlpha(1f);

            if ((Time.unscaledTime - _loadStartTime) > LoadTimeoutSeconds)
            {
                HandleSongLoadFailure("Timed out loading demo song.");
                return;
            }

            if (GetCurrentSceneSafe() != SceneIndex.Gameplay || IsLoadingActiveSafe())
            {
                return;
            }

            var gm = FindNewGameManager();
            if (gm == null)
            {
                return;
            }

            if (GameManagerLoadStateField != null)
            {
                try
                {
                    int loadState = Convert.ToInt32(GameManagerLoadStateField.GetValue(gm));
                    if (loadState != 0)
                    {
                        HandleSongLoadFailure($"GameManager load failed (state={loadState}).");
                        return;
                    }
                }
                catch
                {
                }
            }

            if (!gm.IsSongStarted)
            {
                _songSettled = false;
                return;
            }

            if (!_songSettled)
            {
                _songSettled = true;
                _songReadyAt = Time.unscaledTime;
                _consecutiveLoadFailures = 0;
                return;
            }

            if ((Time.unscaledTime - _songReadyAt) >= LoadSettleDelay)
            {
                SetPhase(DemoPhase.FadingInToDemo);
            }
        }

        private static void HandleSongLoadFailure(string reason)
        {
            YargRoomBridgePlugin.Log?.LogWarning($"Demo mode song load failure: {reason}");
            try { DialogManager.Instance?.ClearDialog(); } catch { }

            if (_currentDemoSong != null)
            {
                _failedSongHashes.Add(_currentDemoSong.Hash.ToString());
            }

            _consecutiveLoadFailures++;
            if (_consecutiveLoadFailures < MaxConsecutiveLoadFailures)
            {
                LaunchNextRandomSongOrExit();
            }
            else
            {
                YargRoomBridgePlugin.Log?.LogError("Demo mode hit max consecutive song load failures — exiting to Main Menu.");
                BeginExitToMainMenu();
            }
        }

        private static void TickFadingInToDemo(float dt, bool anyAutoWakeInput, bool escPressed)
        {
            if (CheckWakeInputDuringDemo(anyAutoWakeInput, escPressed))
            {
                return;
            }

            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 0f, dt / FadeInDuration);
            SetFadeAlpha(nextAlpha);

            if (nextAlpha <= 0f)
            {
                SetPhase(DemoPhase.PlayingDemo);
            }
        }

        private static void TickPlayingDemo(bool anyAutoWakeInput, bool escPressed)
        {
            if (CheckWakeInputDuringDemo(anyAutoWakeInput, escPressed))
            {
                return;
            }

            var gm = FindNewGameManager();
            if (gm != null && gm.IsSongStarted && !gm.Paused && gm.SongLength > 0 && gm.SongTime >= gm.SongLength)
            {
                BeginBetweenSongsFade();
            }
        }

        private static void TickFadingOutBetweenSongs(float dt, bool anyAutoWakeInput, bool escPressed)
        {
            if (CheckWakeInputDuringDemo(anyAutoWakeInput, escPressed))
            {
                return;
            }

            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 1f, dt / FadeOutDuration);
            SetFadeAlpha(nextAlpha);
            ApplyFadeMixerVolume(1.0 - SmoothStep(nextAlpha));

            if (nextAlpha >= 1f)
            {
                ClearFadeMixerTracking();
                LaunchNextRandomSongOrExit();
            }
        }

        private static void TickFadingOutToMenu(float dt)
        {
            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 1f, dt / FadeOutDuration);
            SetFadeAlpha(nextAlpha);
            ApplyFadeMixerVolume(1.0 - SmoothStep(nextAlpha));

            if (nextAlpha >= 1f)
            {
                ClearFadeMixerTracking();
                RestoreAllPlayers();
                ResetStateForMainMenu();
                SetPhase(DemoPhase.LoadingMainMenu);
            }
        }

        private static void TickLoadingMainMenu()
        {
            SetFadeAlpha(1f);

            if (GetCurrentSceneSafe() != SceneIndex.Menu || IsLoadingActiveSafe())
            {
                return;
            }

            if (MenuManager.Instance == null)
            {
                return;
            }

            EnsureMainMenuOnTop();
            ResetIdleDimmer();
            SetPhase(DemoPhase.FadingInToMenu);
        }

        private static void TickFadingInToMenu(float dt)
        {
            float nextAlpha = Mathf.MoveTowards(_fadeAlpha, 0f, dt / FadeInDuration);
            SetFadeAlpha(nextAlpha);

            if (nextAlpha <= 0f)
            {
                ResetIdleDimmer();
                _source = DemoLaunchSource.None;
                _idleSeconds = 0f;
                _currentDemoSong = null;
                _previousGameManager = null;
                SetPhase(DemoPhase.Idle);
                YargRoomBridgePlugin.Log?.LogInfo("Demo mode finished — returned to Main Menu.");
            }
        }

        private static bool CheckWakeInputDuringDemo(bool anyAutoWakeInput, bool escPressed)
        {
            if (_source == DemoLaunchSource.Auto && anyAutoWakeInput)
            {
                BeginExitToMainMenu();
                return true;
            }

            if (_source == DemoLaunchSource.Manual && escPressed)
            {
                BeginExitToMainMenu();
                return true;
            }

            return false;
        }

        private static void LaunchNextRandomSongOrExit()
        {
            var nextSong = PickNextRandomSong();
            if (nextSong == null)
            {
                YargRoomBridgePlugin.Log?.LogWarning("Demo mode could not find a playable song — returning to Main Menu.");
                BeginExitToMainMenu();
                return;
            }

            LaunchDemoSong(nextSong);
        }

        private static void LaunchDemoSong(SongEntry song)
        {
            try { DialogManager.Instance?.ClearDialog(); } catch { }

            _currentDemoSong = song;
            RecordRecentSong(song.Hash.ToString());
            ConfigurePlayersForSong(song);

            _previousGameManager = UnityEngine.Object.FindFirstObjectByType<GameManager>(FindObjectsInactive.Include);
            _songSettled = false;
            _loadStartTime = Time.unscaledTime;

            Setlist.EndShow();
            GlobalVariables.State = PersistentState.Default;
            GlobalVariables.State.SetPlaybackSong(song);
            GlobalVariables.State.IsPractice = false;
            GlobalVariables.State.SongSpeed = 1f;
            GlobalVariables.State.PlayingWithReplay = false;
            GlobalVariables.State.CurrentReplay = null;
            GlobalVariables.State.ScoreScreenStats = null;

            YargRoomBridgePlugin.Log?.LogInfo($"Demo mode launching: {song.Artist.Original} - {song.Name.Original}");
            SetPhase(DemoPhase.LoadingDemoSong);
            GlobalVariables.Instance.LoadScene(SceneIndex.Gameplay);
        }

        private static void ResetStateForMainMenu()
        {
            try { DialogManager.Instance?.ClearDialog(); } catch { }

            GlobalVariables.State = PersistentState.Default;

            try
            {
                MenuManagerLastOpenMenuField?.SetValue(null, MenuManager.Menu.None);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to reset MenuManager._lastOpenMenu: {ex.Message}");
            }

            if (GetCurrentSceneSafe() != SceneIndex.Menu)
            {
                GlobalVariables.Instance.LoadScene(SceneIndex.Menu);
            }
            else
            {
                EnsureMainMenuOnTop();
            }
        }

        private static void EnsureMainMenuOnTop()
        {
            try
            {
                var mm = MenuManager.Instance;
                if (mm == null)
                {
                    return;
                }

                if (MenuManagerOpenMenusField?.GetValue(mm) is Stack<MenuManager.Menu> stack)
                {
                    while (stack.Count > 1 && stack.Peek() != MenuManager.Menu.MainMenu)
                    {
                        mm.PopMenu();
                    }

                    if (stack.Count == 0 || stack.Peek() != MenuManager.Menu.MainMenu)
                    {
                        mm.PushMenu(MenuManager.Menu.MainMenu, true);
                    }
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to ensure MainMenu on top: {ex.Message}");
            }
        }

        private static void ResetIdleDimmer()
        {
            try
            {
                var dimmer = IdleDimmer.Instance;
                if (dimmer == null)
                {
                    return;
                }

                IdleDimmerResetTimerMethod?.Invoke(dimmer, null);
                IdleDimmerSetDimmedMethod?.Invoke(dimmer, new object[] { 0f });
            }
            catch
            {
            }
        }

        private static void CapturePlayersAndHost()
        {
            _snapshots.Clear();
            _activeDemoAssignments.Clear();
            _hostProfileIdAtDemoStart = null;
            _usingTempBots = false;

            try
            {
                // MUST capture host BEFORE flipping any profile's IsBot = true.
                var host = HostControlManager.GetOrAssignActiveHost();
                if (host?.Profile != null)
                {
                    _hostProfileIdAtDemoStart = host.Profile.Id;
                }

                var players = PlayerContainer.Players;
                if (players == null || players.Count == 0)
                {
                    _usingTempBots = true;
                    return;
                }

                foreach (var player in players)
                {
                    if (player?.Profile == null)
                    {
                        continue;
                    }

                    var profile = player.Profile;
                    _snapshots.Add(new PlayerSnapshot
                    {
                        Player = player,
                        ProfileId = profile.Id,
                        WasBot = profile.IsBot,
                        WasSittingOut = player.SittingOut,
                        OrigCurrentInstrument = profile.CurrentInstrument,
                        OrigCurrentDifficulty = profile.CurrentDifficulty,
                        OrigHarmonyIndex = profile.HarmonyIndex,
                        OrigPartyVocalsChartPreference = profile.PartyVocalsChartPreference,
                        OrigModifiers = profile.CurrentModifiers
                    });
                }

                if (_snapshots.Count == 0)
                {
                    _usingTempBots = true;
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to capture player snapshots for Demo Mode: {ex.Message}");
                _usingTempBots = _snapshots.Count == 0;
            }
        }

        private static void ConfigurePlayersForSong(SongEntry song)
        {
            _activeDemoAssignments.Clear();

            if (_usingTempBots)
            {
                DisposeTempDemoPlayers();
                SpawnTempBotsForSong(song);
                return;
            }

            int vocalsClaimed = 0;
            bool songHasHarmony = song.HasInstrument(Instrument.Harmony) && song.VocalsCount > 1;
            int maxHarmony = songHasHarmony ? Math.Max(1, song.VocalsCount) : 1;

            foreach (var snap in _snapshots)
            {
                var player = snap.Player;
                if (player?.Profile == null)
                {
                    continue;
                }

                var profile = player.Profile;
                var playableInstruments = GetPlayableInstruments(profile.GameMode, song);

                bool foundPlayable = false;
                Instrument chosenInst = snap.OrigCurrentInstrument;
                Difficulty chosenDiff = snap.OrigCurrentDifficulty;
                byte chosenHarmonyIndex = 0;
                PartyVocalsChartPreference chosenVocalPref = snap.OrigPartyVocalsChartPreference;

                if (playableInstruments.Count > 0)
                {
                    if (playableInstruments.Contains(snap.OrigCurrentInstrument))
                    {
                        chosenInst = snap.OrigCurrentInstrument;
                    }
                    else if (playableInstruments.Contains(profile.PreferredInstrument))
                    {
                        chosenInst = profile.PreferredInstrument;
                    }
                    else
                    {
                        chosenInst = playableInstruments[0];
                    }

                    if (chosenInst == Instrument.PartyVocals || chosenInst == Instrument.Vocals || chosenInst == Instrument.Harmony)
                    {
                        if (profile.GameMode == GameMode.Vocals)
                        {
                            chosenInst = Instrument.PartyVocals;
                            chosenVocalPref = songHasHarmony ? PartyVocalsChartPreference.Harmony : PartyVocalsChartPreference.Solo;
                            chosenHarmonyIndex = 0;
                            foundPlayable = TryPickHighestDifficulty(song, chosenInst, out chosenDiff);
                        }
                        else if (vocalsClaimed == 0)
                        {
                            vocalsClaimed++;
                            chosenHarmonyIndex = 0;
                            foundPlayable = TryPickHighestDifficulty(song, chosenInst, out chosenDiff);
                        }
                        else if (songHasHarmony && vocalsClaimed < maxHarmony)
                        {
                            chosenInst = Instrument.Harmony;
                            chosenHarmonyIndex = (byte)vocalsClaimed;
                            vocalsClaimed++;
                            foundPlayable = TryPickHighestDifficulty(song, chosenInst, out chosenDiff);
                        }
                        else
                        {
                            foundPlayable = false;
                        }
                    }
                    else
                    {
                        foundPlayable = TryPickHighestDifficulty(song, chosenInst, out chosenDiff);
                    }
                }

                var assignment = new DemoSongAssignment
                {
                    Player = player,
                    Instrument = chosenInst,
                    Difficulty = chosenDiff,
                    HarmonyIndex = chosenHarmonyIndex,
                    PartyVocalsChartPreference = chosenVocalPref,
                    SittingOut = !foundPlayable
                };
                _activeDemoAssignments.Add(assignment);
                ApplyAssignment(assignment);
            }
        }

        private static void SpawnTempBotsForSong(SongEntry song)
        {
            var candidates = new List<(GameMode Mode, Instrument Inst, string Name)>
            {
                (GameMode.FiveFretGuitar, Instrument.FiveFretGuitar, "Demo Guitar"),
                (GameMode.FiveFretGuitar, Instrument.FiveFretBass, "Demo Bass"),
                (GameMode.FourLaneDrums, Instrument.ProDrums, "Demo Drums"),
                (GameMode.Vocals, Instrument.PartyVocals, "Demo Vocals")
            };

            foreach (var cand in candidates)
            {
                Instrument chosenInst = cand.Inst;
                PartyVocalsChartPreference vocalPref = PartyVocalsChartPreference.Harmony;
                if (cand.Inst == Instrument.ProDrums)
                {
                    if (song.HasInstrument(Instrument.ProDrums))
                    {
                        chosenInst = Instrument.ProDrums;
                    }
                    else if (song.HasInstrument(Instrument.FourLaneDrums))
                    {
                        chosenInst = Instrument.FourLaneDrums;
                    }
                    else if (song.HasInstrument(Instrument.FiveLaneDrums))
                    {
                        chosenInst = Instrument.FiveLaneDrums;
                    }
                    else
                    {
                        continue;
                    }
                }
                else if (cand.Inst == Instrument.PartyVocals)
                {
                    if (song.HasInstrument(Instrument.Harmony))
                    {
                        vocalPref = PartyVocalsChartPreference.Harmony;
                    }
                    else if (song.HasInstrument(Instrument.Vocals))
                    {
                        vocalPref = PartyVocalsChartPreference.Solo;
                    }
                    else
                    {
                        continue;
                    }
                }
                else if (!song.HasInstrument(chosenInst))
                {
                    continue;
                }

                if (!TryPickHighestDifficulty(song, chosenInst, out var chosenDiff))
                {
                    continue;
                }

                try
                {
                    var profile = new YargProfile
                    {
                        Name = cand.Name,
                        IsBot = true,
                        GameMode = cand.Mode,
                        CurrentInstrument = chosenInst,
                        PreferredInstrument = chosenInst,
                        PartyVocalsChartPreference = vocalPref,
                        CurrentDifficulty = chosenDiff,
                        DifficultyFallback = chosenDiff
                    };

                    if (PlayerContainer.AddProfile(profile))
                    {
                        _tempDemoProfiles.Add(profile);
                        var created = PlayerContainer.CreatePlayerFromProfile(profile, false, claimProfile: false);
                        if (created != null)
                        {
                            _tempDemoPlayers.Add(created);
                        }
                    }
                }
                catch (Exception ex)
                {
                    YargRoomBridgePlugin.Log?.LogWarning($"Failed to spawn temp demo bot '{cand.Name}': {ex.Message}");
                }
            }
        }

        private static void DisposeTempDemoPlayers()
        {
            for (int i = _tempDemoPlayers.Count - 1; i >= 0; i--)
            {
                try
                {
                    var p = _tempDemoPlayers[i];
                    if (p != null)
                    {
                        PlayerContainer.DisposePlayer(p);
                    }
                }
                catch
                {
                }
            }
            _tempDemoPlayers.Clear();

            for (int i = _tempDemoProfiles.Count - 1; i >= 0; i--)
            {
                try
                {
                    var prof = _tempDemoProfiles[i];
                    if (prof != null)
                    {
                        PlayerContainer.RemoveProfile(prof);
                    }
                }
                catch
                {
                }
            }
            _tempDemoProfiles.Clear();
        }

        private static void ApplyAssignment(DemoSongAssignment assignment)
        {
            if (assignment?.Player?.Profile == null)
            {
                return;
            }

            var profile = assignment.Player.Profile;
            profile.IsBot = true;
            profile.CurrentInstrument = assignment.Instrument;
            profile.CurrentDifficulty = assignment.Difficulty;
            profile.HarmonyIndex = assignment.HarmonyIndex;
            profile.PartyVocalsChartPreference = assignment.PartyVocalsChartPreference;
            assignment.Player.SittingOut = assignment.SittingOut;
        }

        public static void RestorePlayersForSave()
        {
            if (!IsActive && _snapshots.Count == 0 && _tempDemoPlayers.Count == 0 && _tempDemoProfiles.Count == 0)
            {
                return;
            }

            _playersTemporarilyRestoredForSave = true;

            foreach (var snap in _snapshots)
            {
                RestoreSnapshot(snap);
            }

            // Temporarily remove temp demo profiles from PlayerContainer before saving so profiles.json stays clean.
            foreach (var p in _tempDemoPlayers)
            {
                try { if (p != null) PlayerContainer.DisposePlayer(p); } catch { }
            }
            foreach (var prof in _tempDemoProfiles)
            {
                try { if (prof != null) PlayerContainer.RemoveProfile(prof); } catch { }
            }
        }

        public static void ReapplyDemoStateAfterSave()
        {
            if (!_playersTemporarilyRestoredForSave)
            {
                return;
            }

            _playersTemporarilyRestoredForSave = false;

            if (!IsActive)
            {
                return;
            }

            foreach (var assignment in _activeDemoAssignments)
            {
                ApplyAssignment(assignment);
            }

            // Re-add temp demo profiles if we were using temp bots.
            if (_usingTempBots && _tempDemoProfiles.Count > 0)
            {
                _tempDemoPlayers.Clear();
                foreach (var prof in _tempDemoProfiles)
                {
                    try
                    {
                        if (prof != null && PlayerContainer.AddProfile(prof))
                        {
                            var created = PlayerContainer.CreatePlayerFromProfile(prof, false, claimProfile: false);
                            if (created != null)
                            {
                                _tempDemoPlayers.Add(created);
                            }
                        }
                    }
                    catch
                    {
                    }
                }
            }
        }

        private static void RestoreAllPlayers()
        {
            foreach (var snap in _snapshots)
            {
                RestoreSnapshot(snap);
            }
            _snapshots.Clear();
            _activeDemoAssignments.Clear();

            DisposeTempDemoPlayers();
            _usingTempBots = false;
            _hostProfileIdAtDemoStart = null;
            _playersTemporarilyRestoredForSave = false;

            try
            {
                HostControlManager.RefreshActivePlayersHud();
            }
            catch
            {
            }
        }

        private static void RestoreSnapshot(PlayerSnapshot snap)
        {
            if (snap?.Player?.Profile == null)
            {
                return;
            }

            try
            {
                var profile = snap.Player.Profile;
                profile.IsBot = snap.WasBot;
                profile.CurrentInstrument = snap.OrigCurrentInstrument;
                profile.CurrentDifficulty = snap.OrigCurrentDifficulty;
                profile.HarmonyIndex = snap.OrigHarmonyIndex;
                profile.PartyVocalsChartPreference = snap.OrigPartyVocalsChartPreference;
                profile.RemoveModifiers(~Modifier.None);
                if (snap.OrigModifiers != Modifier.None)
                {
                    profile.AddSingleModifier(snap.OrigModifiers);
                }
                snap.Player.SittingOut = snap.WasSittingOut;
            }
            catch
            {
            }
        }

        private static SongEntry PickNextRandomSong()
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var validSongs = new List<SongEntry>();

            foreach (var song in SongContainer.Songs)
            {
                if (song == null || song.SongLengthMilliseconds <= MinSongLengthMs)
                {
                    continue;
                }

                string hash = song.Hash.ToString();
                if (!seen.Add(hash) || _failedSongHashes.Contains(hash))
                {
                    continue;
                }

                validSongs.Add(song);
            }

            if (validSongs.Count == 0)
            {
                return null;
            }

            var recentSet = new HashSet<string>(_recentSongHashes, StringComparer.OrdinalIgnoreCase);
            var pool = validSongs.Where(s => !recentSet.Contains(s.Hash.ToString())).ToList();
            if (pool.Count == 0)
            {
                _recentSongHashes.Clear();
                pool = validSongs;
            }

            int maxMatches = 0;
            var bestCandidates = new List<SongEntry>();

            foreach (var song in pool)
            {
                int matches = CountMatchingParts(song);
                if (matches <= 0)
                {
                    continue;
                }

                if (matches > maxMatches)
                {
                    maxMatches = matches;
                    bestCandidates.Clear();
                    bestCandidates.Add(song);
                }
                else if (matches == maxMatches)
                {
                    bestCandidates.Add(song);
                }
            }

            if (bestCandidates.Count == 0)
            {
                return null;
            }

            return bestCandidates[_rng.Next(bestCandidates.Count)];
        }

        private static int CountMatchingParts(SongEntry song)
        {
            if (_usingTempBots)
            {
                int count = 0;
                if (song.HasInstrument(Instrument.FiveFretGuitar)) count++;
                if (song.HasInstrument(Instrument.FiveFretBass)) count++;
                if (song.HasInstrument(Instrument.ProDrums) ||
                    song.HasInstrument(Instrument.FourLaneDrums) ||
                    song.HasInstrument(Instrument.FiveLaneDrums)) count++;
                if (song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony)) count++;
                return count;
            }

            int matches = 0;
            foreach (var snap in _snapshots)
            {
                if (snap?.Player?.Profile == null)
                {
                    continue;
                }

                var playable = GetPlayableInstruments(snap.Player.Profile.GameMode, song);
                if (playable.Count > 0)
                {
                    matches++;
                }
            }
            return matches;
        }

        private static List<Instrument> GetPlayableInstruments(GameMode gameMode, SongEntry song)
        {
            var result = new List<Instrument>();
            Instrument[] possible;
            try
            {
                possible = ChartEnumExtensions.PossibleInstrumentsForSong(gameMode, song);
            }
            catch
            {
                return result;
            }

            if (possible == null)
            {
                return result;
            }

            foreach (var inst in possible)
            {
                bool hasInst;
                if (inst == Instrument.FourLaneDrums || inst == Instrument.ProDrums || inst == Instrument.FiveLaneDrums)
                {
                    hasInst = song.HasInstrument(Instrument.FourLaneDrums) ||
                              song.HasInstrument(Instrument.FiveLaneDrums) ||
                              song.HasInstrument(Instrument.ProDrums);
                }
                else if (inst == Instrument.PartyVocals)
                {
                    hasInst = song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony);
                }
                else
                {
                    hasInst = song.HasInstrument(inst);
                }

                if (hasInst && TryPickHighestDifficulty(song, inst, out _))
                {
                    result.Add(inst);
                }
            }

            return result;
        }

        private static readonly Difficulty[] DifficultyPriority =
        {
            Difficulty.Expert,
            Difficulty.Hard,
            Difficulty.Medium,
            Difficulty.Easy,
            Difficulty.Beginner,
            Difficulty.ExpertPlus
        };

        private static bool TryPickHighestDifficulty(SongEntry song, Instrument inst, out Difficulty bestDiff)
        {
            foreach (var d in DifficultyPriority)
            {
                if (HasPlayableDifficulty(song, inst, d))
                {
                    bestDiff = d;
                    return true;
                }
            }

            bestDiff = Difficulty.Expert;
            return false;
        }

        private static bool HasPlayableDifficulty(SongEntry song, Instrument inst, Difficulty diff)
        {
            if ((inst == Instrument.Vocals || inst == Instrument.Harmony || inst == Instrument.PartyVocals) && diff == Difficulty.ExpertPlus)
            {
                return false;
            }

            if (inst == Instrument.PartyVocals)
            {
                return song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony);
            }

            if (inst == Instrument.ProKeys && diff == Difficulty.Beginner)
            {
                return false;
            }

            if (song[inst][diff])
            {
                return true;
            }

            if (inst == Instrument.FourLaneDrums || inst == Instrument.ProDrums)
            {
                return song[Instrument.FiveLaneDrums][diff];
            }

            if (inst == Instrument.FiveLaneDrums)
            {
                return song[Instrument.ProDrums][diff];
            }

            return false;
        }

        private static void RecordRecentSong(string hash)
        {
            if (string.IsNullOrEmpty(hash))
            {
                return;
            }

            _recentSongHashes.RemoveAll(h => string.Equals(h, hash, StringComparison.OrdinalIgnoreCase));
            _recentSongHashes.Add(hash);

            int maxKeep = Math.Min(MaxRecentHistory, Math.Max(0, SongContainer.Count - 1));
            while (_recentSongHashes.Count > maxKeep && _recentSongHashes.Count > 0)
            {
                _recentSongHashes.RemoveAt(0);
            }
        }

        private static void EnsureFadeOverlay()
        {
            if (_fadeRootObj != null)
            {
                return;
            }

            _fadeRootObj = new GameObject("YargDemoModeFadeOverlay");
            UnityEngine.Object.DontDestroyOnLoad(_fadeRootObj);

            _fadeCanvas = _fadeRootObj.AddComponent<Canvas>();
            _fadeCanvas.renderMode = RenderMode.ScreenSpaceOverlay;
            _fadeCanvas.sortingOrder = 32000;
            _fadeCanvas.overrideSorting = true;

            var imgGo = new GameObject("FadeBlackImage", typeof(RectTransform), typeof(Image));
            imgGo.transform.SetParent(_fadeRootObj.transform, false);
            var rt = imgGo.GetComponent<RectTransform>();
            rt.anchorMin = Vector2.zero;
            rt.anchorMax = Vector2.one;
            rt.offsetMin = Vector2.zero;
            rt.offsetMax = Vector2.zero;

            _fadeImage = imgGo.GetComponent<Image>();
            _fadeImage.color = new Color(0f, 0f, 0f, 0f);
            _fadeImage.raycastTarget = false;
            _fadeRootObj.SetActive(false);
        }

        private static void SetFadeAlpha(float alpha)
        {
            _fadeAlpha = Mathf.Clamp01(alpha);
            if (_fadeRootObj == null || _fadeImage == null)
            {
                return;
            }

            if (_fadeAlpha <= 0f)
            {
                _fadeImage.color = new Color(0f, 0f, 0f, 0f);
                if (_fadeRootObj.activeSelf)
                {
                    _fadeRootObj.SetActive(false);
                }
                return;
            }

            if (!_fadeRootObj.activeSelf)
            {
                _fadeRootObj.SetActive(true);
            }

            float eased = SmoothStep(_fadeAlpha);
            _fadeImage.color = new Color(0f, 0f, 0f, eased);
        }

        private static float SmoothStep(float t)
        {
            t = Mathf.Clamp01(t);
            return t * t * (3f - 2f * t);
        }

        private static void CaptureCurrentFadeMixer()
        {
            ClearFadeMixerTracking();

            try
            {
                SceneIndex scene = GetCurrentSceneSafe();
                StemMixer mixer = null;

                if (scene == SceneIndex.Gameplay)
                {
                    var gm = FindNewGameManager() ?? UnityEngine.Object.FindFirstObjectByType<GameManager>(FindObjectsInactive.Exclude);
                    if (gm != null && GameManagerMixerField != null)
                    {
                        mixer = GameManagerMixerField.GetValue(gm) as StemMixer;
                    }
                }
                else
                {
                    var mp = UnityEngine.Object.FindFirstObjectByType<MusicPlayer>(FindObjectsInactive.Exclude);
                    if (mp != null && MusicPlayerMixerField != null)
                    {
                        mixer = MusicPlayerMixerField.GetValue(mp) as StemMixer;
                    }
                }

                if (mixer != null)
                {
                    _activeFadeMixer = mixer;
                    _fadeStartMixerVolume = mixer.GetVolume();
                    _hasFadeMixer = true;
                }
            }
            catch
            {
            }
        }

        private static void ApplyFadeMixerVolume(double multiplier)
        {
            if (!_hasFadeMixer || _activeFadeMixer == null)
            {
                return;
            }

            try
            {
                double target = Math.Max(0.0, _fadeStartMixerVolume * Math.Clamp(multiplier, 0.0, 1.0));
                _activeFadeMixer.SetVolume(target);
            }
            catch
            {
                ClearFadeMixerTracking();
            }
        }

        private static void RestoreFadeMixerVolumeFull()
        {
            if (!_hasFadeMixer || _activeFadeMixer == null)
            {
                return;
            }

            try
            {
                _activeFadeMixer.SetVolume(_fadeStartMixerVolume);
            }
            catch
            {
            }
        }

        private static void ClearFadeMixerTracking()
        {
            _activeFadeMixer = null;
            _hasFadeMixer = false;
            _fadeStartMixerVolume = 1.0;
        }

        private static GameManager FindNewGameManager()
        {
            var gm = UnityEngine.Object.FindFirstObjectByType<GameManager>(FindObjectsInactive.Exclude);
            if (gm != null && !ReferenceEquals(gm, _previousGameManager))
            {
                return gm;
            }
            return null;
        }

        private static SceneIndex GetCurrentSceneSafe()
        {
            try
            {
                if (GlobalVariables.Instance != null)
                {
                    return GlobalVariables.Instance.CurrentScene;
                }
            }
            catch
            {
            }
            return SceneIndex.Persistent;
        }

        private static bool IsLoadingActiveSafe()
        {
            try
            {
                return LoadingScreen.Instance != null && LoadingScreen.IsActive;
            }
            catch
            {
                return false;
            }
        }
    }
}
