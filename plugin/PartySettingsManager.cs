using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using BepInEx.Configuration;
using YARG.Menu.Settings;
using YARG.Settings;
using YARG.Settings.Metadata;
using YARG.Settings.Types;

namespace YargRoomBridge
{
    public enum QrDisplayMode
    {
        Off = 0,
        SongSelectOnly = 1,
        SongSelectAndGameplay = 2
    }

    public enum QrOverlaySize
    {
        Small = 0,
        Medium = 1,
        Large = 2
    }

    public enum ToastCorner
    {
        TopLeft = 0,
        TopRight = 1,
        BottomLeft = 2,
        BottomRight = 3
    }

    public static class PartySettingsManager
    {
        public const string PartyTabName = "Party";
        public const string PartyAccountsModeField = "PartyAccountsMode";
        public const string PartyQrDisplayModeField = "PartyQrDisplayMode";
        public const string PartyQrSizeField = "PartyQrSize";
        public const string PartyInGameToastsField = "PartyInGameToasts";
        public const string PartyToastPositionField = "PartyToastPosition";

        private static ConfigFile _config;
        private static ConfigEntry<bool> _accountsModeConfig;
        private static ConfigEntry<QrDisplayMode> _qrDisplayModeConfig;
        private static ConfigEntry<QrOverlaySize> _qrSizeConfig;
        private static ConfigEntry<bool> _inGameToastsConfig;
        private static ConfigEntry<ToastCorner> _toastPositionConfig;
        private static ConfigEntry<int> _serverPortConfig;

        private static bool _initialized;

        public static ToggleSetting PartyAccountsModeSetting { get; private set; }
        public static DropdownSetting<QrDisplayMode> QrDisplayModeSetting { get; private set; }
        public static DropdownSetting<QrOverlaySize> QrSizeSetting { get; private set; }
        public static ToggleSetting InGameToastsSetting { get; private set; }
        public static DropdownSetting<ToastCorner> ToastPositionSetting { get; private set; }

        public static bool AccountsModeEnabled => PartyAccountsModeSetting?.Value ?? _accountsModeConfig?.Value ?? true;
        public static QrDisplayMode QrMode => QrDisplayModeSetting?.Value ?? _qrDisplayModeConfig?.Value ?? QrDisplayMode.SongSelectAndGameplay;
        public static QrOverlaySize QrSize => QrSizeSetting?.Value ?? _qrSizeConfig?.Value ?? QrOverlaySize.Medium;
        public static bool InGameToastsEnabled => InGameToastsSetting?.Value ?? _inGameToastsConfig?.Value ?? true;
        public static ToastCorner ToastPosition => ToastPositionSetting?.Value ?? _toastPositionConfig?.Value ?? ToastCorner.TopLeft;

        public static int ServerPort
        {
            get
            {
                var env = Environment.GetEnvironmentVariable("YARG_SERVER_PORT");
                if (!string.IsNullOrWhiteSpace(env) && int.TryParse(env, out var parsed) && parsed > 0 && parsed <= 65535)
                {
                    return parsed;
                }
                int cfgVal = _serverPortConfig?.Value ?? 3847;
                return cfgVal > 0 && cfgVal <= 65535 ? cfgVal : 3847;
            }
        }

        public static string ServerBaseUrl => $"http://127.0.0.1:{ServerPort}";

        public static void Initialize(ConfigFile config)
        {
            _config = config;
            _accountsModeConfig = config.Bind(
                "Party",
                "AccountsMode",
                true,
                "Enable Party Accounts mode (decouples players from physical controllers at Ready-Up).");
            _qrDisplayModeConfig = config.Bind(
                "Party",
                "QrDisplayMode",
                QrDisplayMode.SongSelectAndGameplay,
                "Where to display the permanent join QR code overlay.");
            _qrSizeConfig = config.Bind(
                "Party",
                "QrSize",
                QrOverlaySize.Medium,
                "Size of the permanent QR code overlay.");
            _inGameToastsConfig = config.Bind(
                "Party",
                "InGameToasts",
                true,
                "Show compact confirmation toasts during gameplay when phone users finish adding songs.");
            _toastPositionConfig = config.Bind(
                "Party",
                "ToastPosition",
                ToastCorner.TopLeft,
                "Corner where compact in-game confirmation toasts appear.");
            _serverPortConfig = config.Bind(
                "Party",
                "ServerPort",
                3847,
                "Port where yarg-server runs on localhost.");

            PartyAccountsModeSetting = new ToggleSetting(_accountsModeConfig.Value, OnAccountsModeToggled);

            QrDisplayModeSetting = new DropdownSetting<QrDisplayMode>(_qrDisplayModeConfig.Value, OnQrDisplayModeChanged, localizable: true);
            QrDisplayModeSetting.Add(QrDisplayMode.Off);
            QrDisplayModeSetting.Add(QrDisplayMode.SongSelectOnly);
            QrDisplayModeSetting.Add(QrDisplayMode.SongSelectAndGameplay);

            QrSizeSetting = new DropdownSetting<QrOverlaySize>(_qrSizeConfig.Value, OnQrSizeChanged, localizable: true);
            QrSizeSetting.Add(QrOverlaySize.Small);
            QrSizeSetting.Add(QrOverlaySize.Medium);
            QrSizeSetting.Add(QrOverlaySize.Large);

            InGameToastsSetting = new ToggleSetting(_inGameToastsConfig.Value, OnInGameToastsToggled);

            ToastPositionSetting = new DropdownSetting<ToastCorner>(_toastPositionConfig.Value, OnToastPositionChanged, localizable: true);
            ToastPositionSetting.Add(ToastCorner.TopLeft);
            ToastPositionSetting.Add(ToastCorner.TopRight);
            ToastPositionSetting.Add(ToastCorner.BottomLeft);
            ToastPositionSetting.Add(ToastCorner.BottomRight);

            YargRoomBridgePlugin.Log?.LogInfo("Party settings config loaded.");
        }

        public static void InitializeRuntime()
        {
            if (_initialized)
            {
                return;
            }

            RegisterPartySettingsTab();
            _initialized = true;
            YargRoomBridgePlugin.Log?.LogInfo("Party settings tab registered.");
        }

        public static void Shutdown()
        {
            _initialized = false;
        }

        private static void RegisterPartySettingsTab()
        {
            try
            {
                if (SettingsManager.GetTabByName("General") is MetadataTab generalTab)
                {
                    var settingsListField = typeof(MetadataTab).GetField("_settings", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
                    if (settingsListField?.GetValue(generalTab) is List<AbstractMetadata> generalItems)
                    {
                        generalItems.RemoveAll(m => m is FieldMetadata fm && fm.FieldName == HostControlManager.SettingFieldName);
                    }
                }

                if (SettingsManager.GetTabByName(PartyTabName) != null)
                {
                    return;
                }

                var partyTab = new MetadataTab(PartyTabName, "Generic", null);
                partyTab.Add(new HeaderMetadata("PartyMenuControl", showPreview: false));
                partyTab.Add(new FieldMetadata(HostControlManager.SettingFieldName, hasDescription: true));

                partyTab.Add(new HeaderMetadata("PartyAccounts", showPreview: false));
                partyTab.Add(new FieldMetadata(PartyAccountsModeField, hasDescription: true));

                partyTab.Add(new HeaderMetadata("PartyQrDisplay", showPreview: false));
                partyTab.Add(new FieldMetadata(PartyQrDisplayModeField, hasDescription: true));
                partyTab.Add(new FieldMetadata(PartyQrSizeField, hasDescription: true));

                partyTab.Add(new HeaderMetadata("PartyNotifications", showPreview: false));
                partyTab.Add(new FieldMetadata(PartyInGameToastsField, hasDescription: true));
                partyTab.Add(new FieldMetadata(PartyToastPositionField, hasDescription: true));

                partyTab.Add(new HeaderMetadata("PartyDemoMode", showPreview: false));
                partyTab.Add(new FieldMetadata(DemoModeManager.AutoStartSettingFieldName, hasDescription: true));

                var displayed = SettingsManager.DisplayedSettingsTabs;
                int insertIdx = displayed.FindIndex(t => t.Name == "General");
                insertIdx = insertIdx >= 0 ? insertIdx + 1 : displayed.Count;
                if (!displayed.Any(t => t.Name == PartyTabName))
                {
                    displayed.Insert(insertIdx, partyTab);
                }

                var allTabs = SettingsManager.AllSettingsTabs;
                if (!allTabs.Any(t => t.Name == PartyTabName))
                {
                    int allIdx = allTabs.FindIndex(t => t.Name == "General");
                    allIdx = allIdx >= 0 ? allIdx + 1 : allTabs.Count;
                    allTabs.Insert(allIdx, partyTab);
                }

                // In v0.16, SettingsMenu caches sidebar categories once initialized.
                if (SettingsMenu.Instance != null)
                {
                    var tabsInitField = typeof(SettingsMenu).GetField("_tabsInitialized", BindingFlags.Instance | BindingFlags.NonPublic);
                    var ensureMethod = typeof(SettingsMenu).GetMethod("EnsureTabsInitialized", BindingFlags.Instance | BindingFlags.NonPublic);
                    if (tabsInitField != null && (bool)tabsInitField.GetValue(SettingsMenu.Instance))
                    {
                        tabsInitField.SetValue(SettingsMenu.Instance, false);
                        ensureMethod?.Invoke(SettingsMenu.Instance, null);
                    }
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogError($"Failed to register Party settings tab: {ex}");
            }
        }

        public static bool TryGetSettingByName(string name, out ISettingType setting)
        {
            switch (name)
            {
                case HostControlManager.SettingFieldName:
                    setting = HostControlManager.SingleHostSetting;
                    return setting != null;
                case PartyAccountsModeField:
                    setting = PartyAccountsModeSetting;
                    return setting != null;
                case PartyQrDisplayModeField:
                    setting = QrDisplayModeSetting;
                    return setting != null;
                case PartyQrSizeField:
                    setting = QrSizeSetting;
                    return setting != null;
                case PartyInGameToastsField:
                    setting = InGameToastsSetting;
                    return setting != null;
                case PartyToastPositionField:
                    setting = ToastPositionSetting;
                    return setting != null;
                case DemoModeManager.AutoStartSettingFieldName:
                    setting = DemoModeManager.AutoStartSetting;
                    return setting != null;
                default:
                    setting = null;
                    return false;
            }
        }

        public static bool TryGetLocalization(string key, out string value)
        {
            switch (key)
            {
                case "Settings.Tab.Party":
                    value = "Party";
                    return true;
                case "Settings.Header.PartyMenuControl":
                    value = "Menu Control";
                    return true;
                case "Settings.Header.PartyAccounts":
                    value = "Accounts";
                    return true;
                case "Settings.Header.PartyQrDisplay":
                    value = "QR Code Display";
                    return true;
                case "Settings.Header.PartyNotifications":
                    value = "In-Game Notifications";
                    return true;
                case "Settings.Header.PartyDemoMode":
                    value = "Demo Mode";
                    return true;
                case "Settings.Setting.PartyDemoModeAutoStart.Name":
                    value = "Auto Demo Mode (5 Min Idle)";
                    return true;
                case "Settings.Setting.PartyDemoModeAutoStart.Description":
                    value = "After 5 minutes of inactivity, smoothly fades into a random song played by bots on all active instruments. Any button press or mouse movement wakes back to the Main Menu. Manual Demo Mode from the Main Menu exits only via Host Back or Esc.";
                    return true;

                case "Settings.Setting.SingleHostMenuControl.Name":
                    value = "Single Host Menu Control";
                    return true;
                case "Settings.Setting.SingleHostMenuControl.Description":
                    value = "Only one device (the Host) can control menus. Replaces 'Play A Show' in the Music Library with 'Change Host'. Any other guitar can hijack Host with G,G,R,R,Y,Y,B,B,O,O; drums can hijack with R,R,Up,Up,Down,Down,G,G,Kick,Kick.";
                    return true;

                case "Settings.Setting.PartyAccountsMode.Name":
                    value = "Party Accounts Mode";
                    return true;
                case "Settings.Setting.PartyAccountsMode.Description":
                    value = "Reworks Profiles into hardware Devices and lets you assign a phone Account (or Guest) directly from the Devices screen or in the Overshell. Scores, preferences, and display names follow each Account across instruments.";
                    return true;

                case "Settings.Setting.PartyQrDisplayMode.Name":
                    value = "QR Code Display";
                    return true;
                case "Settings.Setting.PartyQrDisplayMode.Description":
                    value = "Controls where the permanent join QR code overlay is shown: Off, Song Select Only (bottom-right), or Song Select & In-Game (also shown under the song info during gameplay).";
                    return true;
                case "Settings.Setting.PartyQrDisplayMode.Dropdown.Off":
                    value = "Off";
                    return true;
                case "Settings.Setting.PartyQrDisplayMode.Dropdown.SongSelectOnly":
                    value = "Song Select Only";
                    return true;
                case "Settings.Setting.PartyQrDisplayMode.Dropdown.SongSelectAndGameplay":
                    value = "Song Select & In-Game";
                    return true;

                case "Settings.Setting.PartyQrSize.Name":
                    value = "QR Code Size";
                    return true;
                case "Settings.Setting.PartyQrSize.Description":
                    value = "Adjusts the size of the permanent QR code overlay in Song Select and Gameplay.";
                    return true;
                case "Settings.Setting.PartyQrSize.Dropdown.Small":
                    value = "Small";
                    return true;
                case "Settings.Setting.PartyQrSize.Dropdown.Medium":
                    value = "Medium";
                    return true;
                case "Settings.Setting.PartyQrSize.Dropdown.Large":
                    value = "Large";
                    return true;

                case "Settings.Setting.PartyInGameToasts.Name":
                    value = "In-Game Confirmation Toasts";
                    return true;
                case "Settings.Setting.PartyInGameToasts.Description":
                    value = "Shows compact non-intrusive toast pills during gameplay when phone users finish adding or installing a song.";
                    return true;

                case "Settings.Setting.PartyToastPosition.Name":
                    value = "In-Game Toast Position";
                    return true;
                case "Settings.Setting.PartyToastPosition.Description":
                    value = "Selects which corner of the screen displays compact in-game confirmation toasts. Default is Top-Left directly under the Song Info / QR code.";
                    return true;
                case "Settings.Setting.PartyToastPosition.Dropdown.TopLeft":
                    value = "Top-Left";
                    return true;
                case "Settings.Setting.PartyToastPosition.Dropdown.TopRight":
                    value = "Top-Right";
                    return true;
                case "Settings.Setting.PartyToastPosition.Dropdown.BottomLeft":
                    value = "Bottom-Left";
                    return true;
                case "Settings.Setting.PartyToastPosition.Dropdown.BottomRight":
                    value = "Bottom-Right";
                    return true;

                case HostControlManager.ChangeHostLocalizationKey:
                    value = "Change Host";
                    return true;
                case HostControlManager.ChangeHostHoldStartSetLocalizationKey:
                    value = "<align=left>Change Host<br><size=67%>(Hold) Start The Set</size></align>";
                    return true;

                case "Menu.Devices.ToggleConnect":
                    value = "Connect / Disconnect";
                    return true;
                case "Menu.Devices.AssignPlayer":
                    value = "Assign Player";
                    return true;
                case "Menu.Devices.Configure":
                    value = "Configure Device";
                    return true;
                case "Menu.Devices.MakeHost":
                    value = "Make Host";
                    return true;

                case "Menu.Main.Options.Credits":
                    value = "Demo";
                    return true;

                case "Menu.Main.Options.Profiles":
                case "Menu.ProfileList.Name":
                case "Menu.ProfileList.ProfilesTab":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Devices";
                    return true;
                case "Menu.ProfileList.Tooltip.Header.AddProfile.Title":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Add Device";
                    return true;
                case "Menu.ProfileList.Tooltip.Header.AddProfile.Text":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Create a new hardware device slot for guitars, drums, vocals, or keys.";
                    return true;
                case "Menu.ProfileList.ActiveProfiles":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Connected Devices";
                    return true;
                case "Menu.ProfileList.Players":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Saved Devices";
                    return true;
                case "Menu.ProfileList.AddProfile":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Add Device";
                    return true;
                case "Menu.ProfileInfo.Name":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Configure Device";
                    return true;
                case "Menu.MusicLibrary.NoPlayersConnected":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "No devices connected! Go to the Devices menu to connect an instrument.";
                    return true;
                case "Menu.DifficultySelect.WarningPlayerNoInputDevice":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "This device has no input assigned! Assign one from the Devices menu.";
                    return true;
                case "Menu.DifficultySelect.WarningVocalistNoMicrophone":
                case "Menu.DifficultySelect.Band.NoMicrophone":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "This vocal device has no microphone assigned! Assign one from the Devices menu.";
                    return true;
                case "Menu.DifficultySelect.Band.ChangeProfile":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Assign Player";
                    return true;
                case "Menu.DifficultySelect.Band.ChooseProfile":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Select Player";
                    return true;
                case "Menu.Toast.ProfileCreated":
                    if (!AccountsModeEnabled) { value = null; return false; }
                    value = "Device created for new hardware: {0}\nTime to do some YARGin!";
                    return true;

                default:
                    value = null;
                    return false;
            }
        }

        private static void OnAccountsModeToggled(bool enabled)
        {
            if (_accountsModeConfig != null) _accountsModeConfig.Value = enabled;
            _config?.Save();
            if (_initialized)
            {
                PartyAccountManager.OnPartyAccountsModeToggled(enabled);
            }
        }

        private static void OnQrDisplayModeChanged(QrDisplayMode mode)
        {
            if (_qrDisplayModeConfig != null) _qrDisplayModeConfig.Value = mode;
            _config?.Save();
            PartyOverlayManager.MarkLayoutDirty();
        }

        private static void OnQrSizeChanged(QrOverlaySize size)
        {
            if (_qrSizeConfig != null) _qrSizeConfig.Value = size;
            _config?.Save();
            PartyOverlayManager.MarkLayoutDirty();
        }

        private static void OnInGameToastsToggled(bool enabled)
        {
            if (_inGameToastsConfig != null) _inGameToastsConfig.Value = enabled;
            _config?.Save();
            PartyOverlayManager.MarkLayoutDirty();
        }

        private static void OnToastPositionChanged(ToastCorner corner)
        {
            if (_toastPositionConfig != null) _toastPositionConfig.Value = corner;
            _config?.Save();
            PartyOverlayManager.MarkLayoutDirty();
        }
    }
}
