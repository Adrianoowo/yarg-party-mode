using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using BepInEx.Configuration;
using UnityEngine;
using UnityEngine.Events;
using YARG;
using YARG.Core;
using YARG.Core.Input;
using YARG.Helpers;
using YARG.Input;
using YARG.Input.Bindings;
using YARG.Integration;
using YARG.Localization;
using YARG.Menu.Common;
using YARG.Menu.Data;
using YARG.Menu.Dialogs;
using YARG.Menu.MusicLibrary;
using YARG.Menu.Navigation;
using YARG.Menu.Persistent;
using YARG.Player;
using YARG.Playlists;
using YARG.Settings;
using YARG.Settings.Metadata;
using YARG.Settings.Types;

namespace YargRoomBridge
{
    public static class HostControlManager
    {
        public const string SettingFieldName = "SingleHostMenuControl";
        public const string ChangeHostLocalizationKey = "Menu.MusicLibrary.ChangeHost";
        public const string ChangeHostHoldStartSetLocalizationKey = "Menu.MusicLibrary.ChangeHostHoldStartSet";
        public const string PlayShowLocalizationKey = "Menu.MusicLibrary.PlayShow";
        public const string StartSetLocalizationKey = "Menu.MusicLibrary.StartSet";

        private static readonly FieldInfo PopupMenuField =
            typeof(MusicLibraryMenu).GetField("_popupMenu", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PopupNavGroupField =
            typeof(PopupMenu).GetField("_navGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PopupBeforeItemsMethod =
            typeof(PopupMenu).GetMethod("BeforeItems", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PopupSetHeaderMethod =
            typeof(PopupMenu).GetMethod("SetHeader", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PopupInstantiateItemMethod =
            typeof(PopupMenu).GetMethod("InstantiateItem", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PopupResetScrollMethod =
            typeof(PopupMenu).GetMethod("ResetScroll", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DialogNavGroupField =
            typeof(Dialog).GetField("_navigationGroup", BindingFlags.Instance | BindingFlags.NonPublic);

        private sealed class PendingHostTransferPrompt
        {
            public YargPlayer OldSlot;
            public YargPlayer NewSlot;
            public string AccountName;
        }

        private static ConfigFile _config;
        private static ConfigEntry<bool> _enabledConfig;
        private static ConfigEntry<string> _savedHostProfileIdConfig;

        private static bool _initialized;
        private static bool _playerEventsSubscribed;
        private static bool _setlistEventSubscribed;
        private static bool _pendingMusicLibraryNavRefresh;

        private static Guid? _hostProfileId;
        private static Guid? _preferredSavedHostId;
        private static bool _hostExplicitlyChosenInSession;
        private static Guid? _displacedHostAccountId;
        private static Guid? _displacedHostFromSlotId;

        private static readonly HijackSequenceTracker _hijackTracker = new HijackSequenceTracker();
        private static readonly HashSet<(Guid, MenuAction)> _suppressedReleases = new HashSet<(Guid, MenuAction)>();
        private static readonly Dictionary<Guid, (YargPlayer Player, GameMode Mode, GameInputProcessed Handler)> _drumSubscriptions =
            new Dictionary<Guid, (YargPlayer, GameMode, GameInputProcessed)>();

        private static bool _isGameplayPaused;
        private static SceneIndex _currentScene;

        private static PopupMenu _activeHostPickerPopup;
        private static PendingHostTransferPrompt _pendingTransferPrompt;
        private static MessageDialog _activeTransferDialog;
        private static Guid? _transferDialogOldSlotId;
        private static Guid? _transferDialogNewSlotId;

        public static ToggleSetting SingleHostSetting { get; private set; }
        public static bool IsShowingHostPicker { get; internal set; }
        public static bool IsOpeningTransferDialog { get; private set; }
        public static bool IsShowingTransferDialog => _activeTransferDialog != null && _activeTransferDialog.gameObject.activeInHierarchy;

        public static bool IsEnabled => SingleHostSetting?.Value ?? _enabledConfig?.Value ?? false;

        public static void Initialize(ConfigFile config)
        {
            _config = config;
            _enabledConfig = config.Bind(
                "MenuHostControl",
                "Enabled",
                true,
                "Only one profile (the Host) can control menus. Replaces Play A Show with Change Host.");
            _savedHostProfileIdConfig = config.Bind(
                "MenuHostControl",
                "HostProfileId",
                "",
                "GUID of the last selected menu host profile.");

            if (Guid.TryParse(_savedHostProfileIdConfig.Value, out var parsedHostId))
            {
                _preferredSavedHostId = parsedHostId;
            }
            else
            {
                _preferredSavedHostId = null;
            }

            SingleHostSetting = new ToggleSetting(_enabledConfig.Value, OnSettingToggled);
            YargRoomBridgePlugin.Log?.LogInfo($"Host control config loaded (Enabled={IsEnabled})");
        }

        public static bool CanInitializeRuntime()
        {
            try
            {
                return !string.IsNullOrEmpty(PathHelper.PersistentDataPath) &&
                       GlobalVariables.Instance != null;
            }
            catch
            {
                return false;
            }
        }

        public static void InitializeRuntime()
        {
            if (_initialized)
            {
                return;
            }

            if (!_playerEventsSubscribed)
            {
                PlayerContainer.PlayerAdded += OnPlayerAdded;
                PlayerContainer.PlayerRemoved += OnPlayerRemoved;
                _playerEventsSubscribed = true;
            }

            if (!_setlistEventSubscribed)
            {
                Setlist.Changed += OnSetlistChanged;
                _setlistEventSubscribed = true;
            }

            _initialized = true;
            RefreshDrumSubscriptions();

            if (IsEnabled)
            {
                GetOrAssignActiveHost();
            }

            YargRoomBridgePlugin.Log?.LogInfo($"Host control runtime initialized (Enabled={IsEnabled})");
        }

        public static void RefreshActivePlayersHud()
        {
            SafeUpdateActivePlayers();
        }

        public static void Shutdown()
        {
            if (_playerEventsSubscribed)
            {
                PlayerContainer.PlayerAdded -= OnPlayerAdded;
                PlayerContainer.PlayerRemoved -= OnPlayerRemoved;
                _playerEventsSubscribed = false;
            }

            if (_setlistEventSubscribed)
            {
                Setlist.Changed -= OnSetlistChanged;
                _setlistEventSubscribed = false;
            }

            _initialized = false;
            _pendingMusicLibraryNavRefresh = false;
            _hostProfileId = null;
            _hostExplicitlyChosenInSession = false;
            ClearDisplacedHost();
            _pendingTransferPrompt = null;
            _activeTransferDialog = null;
            _transferDialogOldSlotId = null;
            _transferDialogNewSlotId = null;
            IsOpeningTransferDialog = false;
            IsShowingHostPicker = false;
            _activeHostPickerPopup = null;
            _hijackTracker.ClearAll();
            _suppressedReleases.Clear();
            UnsubscribeAllDrumPlayers();
        }

        public static bool IsDrumGameMode(GameMode mode)
        {
            return mode == GameMode.FourLaneDrums ||
                   mode == GameMode.FiveLaneDrums ||
                   mode == GameMode.EliteDrums;
        }

        public static void RefreshDrumSubscriptions()
        {
            try
            {
                var currentPlayers = PlayerContainer.Players;
                var activeDrumIds = new HashSet<Guid>();

                foreach (var player in currentPlayers)
                {
                    if (player?.Profile == null || player.Profile.IsBot || !IsDrumGameMode(player.Profile.GameMode))
                    {
                        continue;
                    }

                    var id = player.Profile.Id;
                    activeDrumIds.Add(id);

                    if (_drumSubscriptions.TryGetValue(id, out var existing))
                    {
                        if (ReferenceEquals(existing.Player, player) && existing.Mode == player.Profile.GameMode)
                        {
                            continue;
                        }
                        UnsubscribeDrumPlayer(id);
                    }

                    SubscribeDrumPlayer(player);
                }

                var toRemove = new List<Guid>();
                foreach (var id in _drumSubscriptions.Keys)
                {
                    if (!activeDrumIds.Contains(id))
                    {
                        toRemove.Add(id);
                    }
                }
                foreach (var id in toRemove)
                {
                    UnsubscribeDrumPlayer(id);
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to refresh drum hijack subscriptions: {ex.Message}");
            }
        }

        private static void SubscribeDrumPlayer(YargPlayer player)
        {
            if (player?.Profile == null || player.Profile.IsBot || player.DeviceInfo == null)
            {
                return;
            }

            var mode = player.Profile.GameMode;
            if (!IsDrumGameMode(mode))
            {
                return;
            }

            var capturedPlayer = player;
            GameInputProcessed handler = (ref GameInput input) => OnDrumGameplayInput(capturedPlayer, ref input);
            try
            {
                player.DeviceInfo.SubscribeToGameplayInputs(handler);
                _drumSubscriptions[player.Profile.Id] = (player, mode, handler);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Could not subscribe drum hijack listener for {player.Profile.Name}: {ex.Message}");
            }
        }

        private static void UnsubscribeDrumPlayer(Guid profileId)
        {
            if (!_drumSubscriptions.TryGetValue(profileId, out var sub))
            {
                return;
            }

            _drumSubscriptions.Remove(profileId);
            try
            {
                sub.Player?.DeviceInfo?.UnsubscribeFromGameplayInputs(sub.Handler);
            }
            catch
            {
            }
        }

        private static void UnsubscribeAllDrumPlayers()
        {
            var ids = _drumSubscriptions.Keys.ToList();
            foreach (var id in ids)
            {
                UnsubscribeDrumPlayer(id);
            }
        }

        private static void OnDrumGameplayInput(YargPlayer player, ref GameInput input)
        {
            if (DemoModeManager.IsActive)
            {
                return;
            }

            if (!IsEnabled || !input.Button || player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            var host = GetOrAssignActiveHost();
            if (host == null || ReferenceEquals(player, host) || player.Profile.Id == host.Profile.Id)
            {
                return;
            }

            if (IsShowingTransferDialog &&
                ((_transferDialogOldSlotId.HasValue && player.Profile.Id == _transferDialogOldSlotId.Value) ||
                 (_transferDialogNewSlotId.HasValue && player.Profile.Id == _transferDialogNewSlotId.Value)))
            {
                return;
            }

            if (!CanHijackNow(Navigator.Instance))
            {
                return;
            }

            if (_hijackTracker.RecordDrumPress(player.Profile.Id, (DrumsAction)input.Action, Time.unscaledTime))
            {
                if (IsShowingHostPicker && _activeHostPickerPopup != null && _activeHostPickerPopup.gameObject.activeSelf)
                {
                    _activeHostPickerPopup.gameObject.SetActive(false);
                }

                SetHost(
                    player,
                    explicitInSession: true,
                    announceToast: true,
                    customToast: $"{FormatPlayerLabel(player)} hijacked Menu Host!");
            }
        }

        public static void RecordDisplacedHostAccount(Guid accountId, Guid fromSlotId)
        {
            if (!IsEnabled) return;
            _displacedHostAccountId = accountId;
            _displacedHostFromSlotId = fromSlotId;
        }

        public static void ClearDisplacedHost()
        {
            _displacedHostAccountId = null;
            _displacedHostFromSlotId = null;
        }

        public static bool TryConsumeDisplacedHostSlot(Guid accountId, Guid newSlotId, out YargPlayer oldHostSlot)
        {
            oldHostSlot = null;
            if (!IsEnabled ||
                !_displacedHostAccountId.HasValue ||
                !_displacedHostFromSlotId.HasValue ||
                _displacedHostAccountId.Value != accountId ||
                _displacedHostFromSlotId.Value == newSlotId)
            {
                return false;
            }

            Guid fromSlotId = _displacedHostFromSlotId.Value;
            ClearDisplacedHost();

            var candidate = PlayerContainer.Players.FirstOrDefault(p => p?.Profile != null && !p.Profile.IsBot && p.Profile.Id == fromSlotId);
            if (candidate != null && IsCurrentHost(candidate))
            {
                oldHostSlot = candidate;
                return true;
            }

            return false;
        }

        public static void RequestHostTransferPrompt(YargPlayer oldSlot, YargPlayer newSlot, string accountName)
        {
            if (!IsEnabled || oldSlot?.Profile == null || newSlot?.Profile == null || oldSlot.Profile.Id == newSlot.Profile.Id)
            {
                return;
            }

            _pendingTransferPrompt = new PendingHostTransferPrompt
            {
                OldSlot = oldSlot,
                NewSlot = newSlot,
                AccountName = string.IsNullOrWhiteSpace(accountName) ? "Player" : accountName.Trim()
            };
        }

        public static void TickMainThread()
        {
            if (_activeTransferDialog != null && (!_activeTransferDialog || !_activeTransferDialog.gameObject.activeInHierarchy))
            {
                _activeTransferDialog = null;
                _transferDialogOldSlotId = null;
                _transferDialogNewSlotId = null;
            }

            if (_pendingTransferPrompt == null)
            {
                return;
            }

            if (DialogManager.Instance == null || DialogManager.Instance.IsDialogShowing)
            {
                return;
            }

            var prompt = _pendingTransferPrompt;
            _pendingTransferPrompt = null;
            ShowHostTransferDialog(prompt.OldSlot, prompt.NewSlot, prompt.AccountName);
        }

        private static void ShowHostTransferDialog(YargPlayer oldSlot, YargPlayer newSlot, string accountName)
        {
            if (!IsEnabled || oldSlot?.Profile == null || newSlot?.Profile == null)
            {
                return;
            }

            var players = PlayerContainer.Players;
            if (!players.Any(p => p?.Profile != null && p.Profile.Id == oldSlot.Profile.Id) ||
                !players.Any(p => p?.Profile != null && p.Profile.Id == newSlot.Profile.Id) ||
                !IsCurrentHost(oldSlot))
            {
                return;
            }

            string oldSlotName = PartyAccountManager.GetSlotBaselineName(oldSlot);
            string newSlotName = PartyAccountManager.GetSlotBaselineName(newSlot);
            string message = $"{accountName} moved from {oldSlotName} to {newSlotName}.\n\nShould Menu Host move with {accountName} to {newSlotName}, or stay on {oldSlotName}?";

            MessageDialog dialog;
            IsOpeningTransferDialog = true;
            try
            {
                dialog = DialogManager.Instance.ShowMessage("Move Menu Host?", message);
            }
            finally
            {
                IsOpeningTransferDialog = false;
            }

            if (dialog == null)
            {
                return;
            }

            dialog.ClearButtons();

            var moveColor = new Color(0.20f, 0.48f, 0.82f, 1f);
            var stayColor = new Color(0.32f, 0.36f, 0.44f, 1f);
            try
            {
                if (MenuData.Colors != null)
                {
                    moveColor = MenuData.Colors.ActionPrimary;
                    stayColor = MenuData.Colors.BrightButton;
                }
            }
            catch
            {
            }

            var moveBtn = dialog.AddDialogButton("Menu.Common.Confirm", moveColor, () =>
            {
                DialogManager.Instance?.ClearDialog();
                SetHost(
                    newSlot,
                    explicitInSession: true,
                    announceToast: true,
                    customToast: $"Menu Host followed {accountName} to {newSlotName}!");
            });
            if (moveBtn?.Text != null)
            {
                moveBtn.Text.text = $"Move to {newSlotName}";
            }

            var stayBtn = dialog.AddDialogButton("Menu.Common.Cancel", stayColor, () =>
            {
                DialogManager.Instance?.ClearDialog();
                SafeToastInfo($"Menu Host stayed on {oldSlotName}");
            });
            if (stayBtn?.Text != null)
            {
                stayBtn.Text.text = $"Stay on {oldSlotName}";
            }

            if (DialogNavGroupField?.GetValue(dialog) is NavigationGroup navGroup && navGroup != null && navGroup.Count > 0)
            {
                navGroup.SelectFirst();
            }

            _activeTransferDialog = dialog;
            _transferDialogOldSlotId = oldSlot.Profile.Id;
            _transferDialogNewSlotId = newSlot.Profile.Id;
        }

        public static void OnGameStateChanged(GameStateFetcher.State state)
        {
            _currentScene = state.CurrentScene;
            _isGameplayPaused = state.Paused;
            if (state.CurrentScene == SceneIndex.Gameplay)
            {
                ClearDisplacedHost();
            }
        }

        public static List<YargPlayer> GetEligibleHostPlayers()
        {
            try
            {
                return PlayerContainer.Players
                    .Where(p => p?.Profile != null && !p.Profile.IsBot)
                    .ToList();
            }
            catch
            {
                return new List<YargPlayer>();
            }
        }

        public static YargPlayer GetOrAssignActiveHost()
        {
            var eligible = GetEligibleHostPlayers();
            if (eligible.Count == 0)
            {
                return null;
            }

            if (_hostProfileId.HasValue)
            {
                var current = eligible.FirstOrDefault(p => p.Profile.Id == _hostProfileId.Value);
                if (current != null)
                {
                    return current;
                }
            }

            if (_preferredSavedHostId.HasValue)
            {
                var saved = eligible.FirstOrDefault(p => p.Profile.Id == _preferredSavedHostId.Value);
                if (saved != null)
                {
                    _hostProfileId = saved.Profile.Id;
                    SafeUpdateActivePlayers();
                    return saved;
                }
            }

            var fallback = eligible[0];
            _hostProfileId = fallback.Profile.Id;
            SafeUpdateActivePlayers();
            return fallback;
        }

        public static bool IsCurrentHost(YargPlayer player)
        {
            if (player?.Profile == null)
            {
                return false;
            }

            var host = GetOrAssignActiveHost();
            return host != null && (ReferenceEquals(player, host) || player.Profile.Id == host.Profile.Id);
        }

        public static string FormatPlayerLabel(YargPlayer player)
        {
            if (player?.Profile == null) return "Player";
            if (PartySettingsManager.AccountsModeEnabled && !player.Profile.IsBot)
            {
                return $"{PartyAccountManager.GetDisplayName(player)} ({PartyAccountManager.GetSlotBaselineName(player)})";
            }
            return player.Profile.Name ?? "Player";
        }

        public static void SetHost(YargPlayer newHost, bool explicitInSession, bool announceToast, string customToast = null)
        {
            if (newHost?.Profile == null || newHost.Profile.IsBot)
            {
                return;
            }

            ClearDisplacedHost();
            _hostProfileId = newHost.Profile.Id;
            if (explicitInSession)
            {
                _hostExplicitlyChosenInSession = true;
                _preferredSavedHostId = newHost.Profile.Id;
                if (_savedHostProfileIdConfig != null)
                {
                    _savedHostProfileIdConfig.Value = newHost.Profile.Id.ToString();
                }
                _config?.Save();
            }

            _hijackTracker.ClearAll();
            ResetNavigatorHolds(Navigator.Instance);
            SafeUpdateActivePlayers();
            try { DeviceMenuManager.RefreshActiveDevicesMenuIfOpen(); } catch { }
            try { PartyAccountPatches.RefreshAllOvershellCards(false); } catch { }

            string msg = customToast ?? $"Menu Host: {FormatPlayerLabel(newHost)}";
            if (announceToast)
            {
                SafeToastSuccess(msg);
            }

            YargRoomBridgePlugin.Log?.LogInfo(msg);
        }

        private static void ResetNavigatorHolds(Navigator nav)
        {
            if (nav == null || nav.DisableMenuInputs)
            {
                return;
            }

            nav.DisableMenuInputs = true;
            nav.DisableMenuInputs = false;
        }

        private static bool CanHijackNow(Navigator nav)
        {
            if (DemoModeManager.IsActive)
            {
                return false;
            }

            if (nav != null && nav.DisableMenuInputs)
            {
                return false;
            }

            try
            {
                if (LoadingScreen.Instance != null && LoadingScreen.IsActive)
                {
                    return false;
                }
            }
            catch
            {
            }

            SceneIndex scene = _currentScene;
            try
            {
                if (GlobalVariables.Instance != null)
                {
                    scene = GlobalVariables.Instance.CurrentScene;
                }
            }
            catch
            {
            }

            if (scene == SceneIndex.Gameplay && !_isGameplayPaused)
            {
                return false;
            }

            return true;
        }

        public static bool ShouldAllowMenuInput(Navigator nav, YargPlayer player, ref GameInput input)
        {
            if (!IsEnabled)
            {
                return true;
            }

            if (player == null || player.Profile == null)
            {
                return true;
            }

            try
            {
                if (LoadingScreen.Instance != null && LoadingScreen.IsActive)
                {
                    return true;
                }
            }
            catch
            {
            }

            MenuAction action = (MenuAction)input.Action;

            if (!input.Button)
            {
                if (_suppressedReleases.Remove((player.Profile.Id, action)))
                {
                    return false;
                }
            }

            var host = GetOrAssignActiveHost();
            if (host == null)
            {
                return true;
            }

            if (ReferenceEquals(player, host) || player.Profile.Id == host.Profile.Id)
            {
                return true;
            }

            if (IsShowingTransferDialog &&
                ((_transferDialogOldSlotId.HasValue && player.Profile.Id == _transferDialogOldSlotId.Value) ||
                 (_transferDialogNewSlotId.HasValue && player.Profile.Id == _transferDialogNewSlotId.Value)))
            {
                return true;
            }

            // Inside v0.16 Overshell / DifficultySelect, or when a player has an expanded
            // Overshell card on the MenuStrip, allow input through; OvershellStrip.CanControlMenus
            // still restricts Back/HoldStartAll to Host.
            if (PartyAccountPatches.IsDifficultySelectOpen() || PartyAccountPatches.IsPlayerOvershellCardExpanded(player))
            {
                return true;
            }

            // Allow non-host players to press Start/Options to open their own v0.16 Overshell card
            // so they can assign their player account and adjust personal settings.
            if (action == MenuAction.Start && PartyAccountPatches.IsOvershellStripVisible() && !player.Profile.IsBot)
            {
                return true;
            }

            if (!player.Profile.IsBot && input.Button && CanHijackNow(nav) && !IsDrumGameMode(player.Profile.GameMode))
            {
                if (_hijackTracker.RecordPress(player.Profile.Id, action, Time.unscaledTime))
                {
                    _suppressedReleases.Add((player.Profile.Id, action));

                    if (IsShowingHostPicker && _activeHostPickerPopup != null && _activeHostPickerPopup.gameObject.activeSelf)
                    {
                        _activeHostPickerPopup.gameObject.SetActive(false);
                    }

                    SetHost(
                        player,
                        explicitInSession: true,
                        announceToast: true,
                        customToast: $"{FormatPlayerLabel(player)} hijacked Menu Host!");
                }
            }

            return false;
        }

        public static void OpenChangeHostMenu()
        {
            var mlm = UnityEngine.Object.FindFirstObjectByType<MusicLibraryMenu>(FindObjectsInactive.Exclude);
            if (mlm == null || !mlm.gameObject.activeInHierarchy)
            {
                return;
            }

            if (DialogManager.Instance != null && DialogManager.Instance.IsDialogShowing)
            {
                return;
            }

            var popupMenu = PopupMenuField?.GetValue(mlm) as PopupMenu;
            if (popupMenu == null || popupMenu.gameObject.activeSelf)
            {
                return;
            }

            var players = GetEligibleHostPlayers();
            if (players.Count == 0)
            {
                SafeToastInfo(PartySettingsManager.AccountsModeEnabled
                    ? "No active devices connected. Connect a device first!"
                    : "No active profiles connected. Connect a profile first!");
                return;
            }

            IsShowingHostPicker = true;
            _activeHostPickerPopup = popupMenu;
            popupMenu.gameObject.SetActive(true);
        }

        public static void PopulateChangeHostPopup(PopupMenu popupMenu)
        {
            if (popupMenu == null)
            {
                return;
            }

            var navGroup = PopupNavGroupField?.GetValue(popupMenu) as NavigationGroup;
            if (navGroup == null || PopupBeforeItemsMethod == null || PopupSetHeaderMethod == null || PopupInstantiateItemMethod == null)
            {
                YargRoomBridgePlugin.Log?.LogError("PopupMenu reflection fields/methods missing for Change Host popup.");
                IsShowingHostPicker = false;
                _activeHostPickerPopup = null;
                return;
            }

            PopupBeforeItemsMethod.Invoke(popupMenu, null);
            PopupSetHeaderMethod.Invoke(popupMenu, new object[] { "Change Host" });

            var players = GetEligibleHostPlayers();
            var currentHost = GetOrAssignActiveHost();
            int selectedIndex = 0;

            for (int i = 0; i < players.Count; i++)
            {
                var player = players[i];
                bool isHost = currentHost != null && player.Profile.Id == currentHost.Profile.Id;
                if (isHost)
                {
                    selectedIndex = i;
                }

                string instrumentLabel;
                try
                {
                    instrumentLabel = Localize.ToLocalizedName(player.Profile.CurrentInstrument);
                }
                catch
                {
                    instrumentLabel = player.Profile.CurrentInstrument.ToString();
                }

                string label = PartySettingsManager.AccountsModeEnabled
                    ? $"{PartyAccountManager.GetSlotBaselineName(player)} - {PartyAccountManager.GetDisplayName(player)} ({instrumentLabel}){(isHost ? " [HOST]" : "")}"
                    : $"{player.Profile.Name} ({instrumentLabel}){(isHost ? " [HOST]" : "")}";
                var targetPlayer = player;
                UnityAction onClick = () =>
                {
                    SetHost(targetPlayer, explicitInSession: true, announceToast: true);
                    if (popupMenu != null)
                    {
                        popupMenu.gameObject.SetActive(false);
                    }
                };

                PopupInstantiateItemMethod.Invoke(popupMenu, new object[] { label, onClick, false });
            }

            PopupResetScrollMethod?.Invoke(popupMenu, null);
            if (navGroup.Count > 0)
            {
                navGroup.SelectAt(selectedIndex, SelectionOrigin.Programmatically);
            }
        }

        public static void OnPopupClosed(PopupMenu popupMenu)
        {
            if (ReferenceEquals(_activeHostPickerPopup, popupMenu) || IsShowingHostPicker)
            {
                IsShowingHostPicker = false;
                _activeHostPickerPopup = null;
            }
        }

        public static bool TryGetLocalization(string key, out string value)
        {
            switch (key)
            {
                case "Settings.Setting.SingleHostMenuControl.Name":
                    value = "Single Host Menu Control";
                    return true;
                case "Settings.Setting.SingleHostMenuControl.Description":
                    value = "Only one profile (the Host) can control menus. Replaces 'Play A Show' in the Music Library with 'Change Host'. Any other profile can hijack Host by pressing Green, Green, Red, Red, Yellow, Yellow, Blue, Blue, Orange, Orange.";
                    return true;
                case ChangeHostLocalizationKey:
                    value = "Change Host";
                    return true;
                default:
                    value = null;
                    return false;
            }
        }

        private static void OnPlayerAdded(YargPlayer player)
        {
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            if (!_hostExplicitlyChosenInSession &&
                _preferredSavedHostId.HasValue &&
                player.Profile.Id == _preferredSavedHostId.Value)
            {
                _hostProfileId = player.Profile.Id;
            }
            else if (!_hostProfileId.HasValue ||
                     !GetEligibleHostPlayers().Any(p => p.Profile.Id == _hostProfileId.Value))
            {
                _hostProfileId = player.Profile.Id;
            }

            SafeUpdateActivePlayers();
            RefreshDrumSubscriptions();
        }

        private static void OnPlayerRemoved(YargPlayer player)
        {
            if (player?.Profile == null)
            {
                return;
            }

            _hijackTracker.ClearProfile(player.Profile.Id);
            UnsubscribeDrumPlayer(player.Profile.Id);

            if (_hostProfileId.HasValue && _hostProfileId.Value == player.Profile.Id)
            {
                _hostProfileId = null;
                if (IsEnabled)
                {
                    var nextHost = GetOrAssignActiveHost();
                    if (nextHost != null)
                    {
                        ResetNavigatorHolds(Navigator.Instance);
                        SafeToastInfo($"Host disconnected - new Menu Host: {FormatPlayerLabel(nextHost)}");
                    }
                }
                SafeUpdateActivePlayers();
            }
        }

        private static void OnSettingToggled(bool enabled)
        {
            if (_enabledConfig != null)
            {
                _enabledConfig.Value = enabled;
            }
            _config?.Save();

            _hijackTracker.ClearAll();
            _suppressedReleases.Clear();
            _pendingMusicLibraryNavRefresh = true;

            YargPlayer host = null;
            if (enabled)
            {
                host = GetOrAssignActiveHost();
            }

            SafeUpdateActivePlayers();

            if (_initialized)
            {
                if (enabled)
                {
                    SafeToastInfo(host != null
                        ? $"Single Host Menu Control: ON (Host: {FormatPlayerLabel(host)})"
                        : "Single Host Menu Control: ON");
                }
                else
                {
                    SafeToastInfo("Single Host Menu Control: OFF");
                }
            }
        }

        private static void OnSetlistChanged()
        {
            var mlm = YargActions.GetMusicLibraryMenuSafe();
            if (mlm == null || !mlm.gameObject.activeInHierarchy || IsMusicLibraryNavBlocked(mlm))
            {
                return;
            }

            try
            {
                mlm.SetNavigationScheme();
            }
            catch
            {
            }
        }

        private static bool IsMusicLibraryNavBlocked(MusicLibraryMenu mlm)
        {
            if (mlm == null) return true;
            var popup = PopupMenuField?.GetValue(mlm) as PopupMenu;
            return (popup != null && popup.gameObject.activeSelf) ||
                   (DialogManager.Instance != null && DialogManager.Instance.IsDialogShowing);
        }

        public static void OnSettingsMenuClosed()
        {
            if (!_pendingMusicLibraryNavRefresh)
            {
                return;
            }

            _pendingMusicLibraryNavRefresh = false;

            var mlm = UnityEngine.Object.FindFirstObjectByType<MusicLibraryMenu>(FindObjectsInactive.Exclude);
            if (mlm == null || !mlm.gameObject.activeInHierarchy)
            {
                return;
            }

            if (!IsMusicLibraryNavBlocked(mlm))
            {
                mlm.SetNavigationScheme();
            }
        }

        private static void SafeUpdateActivePlayers()
        {
            try
            {
                if (StatsManager.Instance != null)
                {
                    StatsManager.Instance.UpdateActivePlayers();
                }
            }
            catch
            {
            }
        }

        private static void SafeToastSuccess(string msg)
        {
            try
            {
                if (ToastManager.Instance != null)
                {
                    ToastManager.ToastSuccess(msg);
                }
            }
            catch
            {
            }
        }

        private static void SafeToastInfo(string msg)
        {
            try
            {
                if (ToastManager.Instance != null)
                {
                    ToastManager.ToastInformation(msg);
                }
            }
            catch
            {
            }
        }
    }
}
