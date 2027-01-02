using System;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using YARG.Integration;

namespace YargRoomBridge
{
    [BepInPlugin("com.yargroom.bridge", "YARG Room Bridge", "2.0.0")]
    public sealed class YargRoomBridgePlugin : BaseUnityPlugin
    {
        public static ManualLogSource Log { get; private set; }
        private HttpBridgeServer _server;
        private Harmony _harmony;
        private Harmony _discordHarmony;
        private bool _hostControlRuntimeReady;
        private bool _hostControlRuntimeFailed;

        private void Awake()
        {
            Log = Logger;
            MainThreadDispatcher.CaptureMainThread();

            int port = 3848;
            var envPort = Environment.GetEnvironmentVariable("YARG_BRIDGE_PORT");
            if (!string.IsNullOrWhiteSpace(envPort) && int.TryParse(envPort, out var parsed) && parsed > 0 && parsed <= 65535)
            {
                port = parsed;
            }

            GameStateFetcher.GameStateChange += YargActions.OnGameStateChanged;
            GameStateFetcher.GameStateChange += HostControlManager.OnGameStateChanged;

            try
            {
                PartySettingsManager.Initialize(Config);
                HostControlManager.Initialize(Config);
                DemoModeManager.Initialize(Config);
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to initialize party/host config: {ex}");
            }

            try
            {
                _discordHarmony = new Harmony("com.yargroom.bridge.discord");
                _discordHarmony.PatchAll(typeof(DiscordRpcManager));
                Log.LogInfo("Applied DiscordRpcManager Harmony patches.");
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to apply DiscordRpcManager Harmony patches: {ex}");
            }

            try
            {
                _server = new HttpBridgeServer(port, YargActions.HandleRequestAsync);
                _server.Start();
                Log.LogInfo($"YARG Room Bridge listening on http://127.0.0.1:{port}");
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to start YARG Room Bridge on port {port}: {ex}");
            }
        }

        private void Update()
        {
            if (!_hostControlRuntimeReady && !_hostControlRuntimeFailed && HostControlManager.CanInitializeRuntime())
            {
                try
                {
                    PartySettingsManager.InitializeRuntime();
                    HostControlManager.InitializeRuntime();
                    PartyAccountManager.InitializeRuntime();
                    PartyOverlayManager.InitializeRuntime();
                    DemoModeManager.InitializeRuntime();

                    _harmony = new Harmony("com.yargroom.bridge.party");
                    var patchTypes = new[]
                    {
                        typeof(HostControlPatches),
                        typeof(PartyAccountPatches),
                        typeof(DeviceMenuPatches),
                        typeof(DemoModePatches)
                    };
                    var failedPatches = 0;
                    foreach (var patchType in patchTypes)
                    {
                        try
                        {
                            _harmony.PatchAll(patchType);
                            Log.LogInfo($"Applied Harmony patches from {patchType.Name}.");
                        }
                        catch (Exception patchEx)
                        {
                            failedPatches++;
                            Log.LogError($"Failed to apply Harmony patches from {patchType.Name}: {patchEx}");
                        }
                    }

                    failedPatches += PartyAccountPatches.ApplyOvershellPatches(_harmony);

                    HostControlManager.RefreshActivePlayersHud();
                    DeviceMenuManager.RefreshAllUiForModeToggle();
                    _hostControlRuntimeReady = true;
                    if (failedPatches == 0)
                    {
                        Log.LogInfo("Applied HostControl + PartyAccount + DeviceMenu + DemoMode Harmony patches and initialized runtime hooks.");
                    }
                    else
                    {
                        Log.LogWarning($"Initialized runtime hooks with {failedPatches} failed patch class(es).");
                    }
                }
                catch (Exception ex)
                {
                    _hostControlRuntimeFailed = true;
                    Log.LogError($"Failed to initialize Party/HostControl runtime: {ex}");
                }
            }

            MainThreadDispatcher.Drain();
            YargActions.TickMainThread();
            if (_hostControlRuntimeReady)
            {
                HostControlManager.TickMainThread();
                PartyOverlayManager.TickMainThread();
                SetlistViewerManager.TickMainThread();
                DemoModeManager.TickMainThread();
            }
        }

        private void OnDestroy()
        {
            GameStateFetcher.GameStateChange -= YargActions.OnGameStateChanged;
            GameStateFetcher.GameStateChange -= HostControlManager.OnGameStateChanged;
            PartyOverlayManager.Shutdown();
            SetlistViewerManager.Shutdown();
            PartyAccountManager.Shutdown();
            DemoModeManager.Shutdown();
            HostControlManager.Shutdown();
            PartySettingsManager.Shutdown();
            _harmony?.UnpatchSelf();
            _harmony = null;
            _discordHarmony?.UnpatchSelf();
            _discordHarmony = null;
            _server?.Dispose();
            _server = null;
        }
    }
}
