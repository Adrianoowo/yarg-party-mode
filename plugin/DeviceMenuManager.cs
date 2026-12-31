using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.UI;
using YARG.Core;
using YARG.Core.Game;
using YARG.Core.Input;
using YARG.Helpers.Extensions;
using YARG.Localization;
using YARG.Menu;
using YARG.Menu.Data;
using YARG.Menu.Dialogs;
using YARG.Menu.Main;
using YARG.Menu.Navigation;
using YARG.Menu.Persistent;
using YARG.Menu.ProfileInfo;
using YARG.Menu.ProfileInfo.Overview;
using YARG.Menu.ProfileList;
using YARG.Player;
using YARG.Scores;

namespace YargRoomBridge
{
    internal static class DeviceMenuManager
    {
        private static readonly HashSet<string> DynamicLocalizedKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "Menu.Main.Options.Profiles",
            "Menu.Main.Options.Credits",
            "Menu.ProfileList.Name",
            "Menu.ProfileList.ActiveProfiles",
            "Menu.ProfileList.Players",
            "Menu.ProfileList.AddProfile",
            "Menu.ProfileInfo.Name",
            "Menu.MusicLibrary.NoPlayersConnected"
        };

        private static readonly FieldInfo PlmNavGroupField =
            typeof(ProfileListMenu).GetField("_navigationGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PlmSidebarField =
            typeof(ProfileListMenu).GetField("_profileSidebar", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PlmListTransformField =
            typeof(ProfileListMenu).GetField("_profileList", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PlmGetSelectedProfileMethod =
            typeof(ProfileListMenu).GetMethod("GetSelectedProfile", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo PvProfileNameField =
            typeof(ProfileView).GetField("_profileName", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo PsProfileNameField =
            typeof(ProfileSidebar).GetField("_profileName", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PsActionButtonsField =
            typeof(ProfileSidebar).GetField("_profileActionButtons", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PsSidebarContentField =
            typeof(ProfileSidebar).GetField("_sidebarContent", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PsInputCalibrationField =
            typeof(ProfileSidebar).GetField("_inputCalibrationField", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PsProfileViewField =
            typeof(ProfileSidebar).GetField("_profileView", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PsProfileField =
            typeof(ProfileSidebar).GetField("_profile", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo OtProfileInfoMenuField =
            typeof(OverviewTab).GetField("_profileInfoMenu", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OtProfileNameField =
            typeof(OverviewTab).GetField("_profileName", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OtProfileExtrasField =
            typeof(OverviewTab).GetField("_profileExtras", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OtTotalScoreField =
            typeof(OverviewTab).GetField("_totalScore", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OtTotalStarsField =
            typeof(OverviewTab).GetField("_totalStars", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OtTotalFcsField =
            typeof(OverviewTab).GetField("_totalFcs", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo AplNoPlayersContainerField =
            typeof(ActivePlayerList).GetField("_noPlayersContainer", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo LocalizeTextKeyField =
            typeof(LocalizeText).GetField("_localizationKey", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo DialogNavGroupField =
            typeof(Dialog).GetField("_navigationGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DialogButtonContainerField =
            typeof(Dialog).GetField("_dialogButtonContainer", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo NavSelectedVisualField =
            typeof(NavigatableBehaviour).GetField("_selectedVisual", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly FieldInfo SchemeEntriesField =
            typeof(NavigationScheme).GetField("_entries", BindingFlags.Instance | BindingFlags.NonPublic);

        private sealed class SidebarPartyUi
        {
            public GameObject CardRoot;
            public TextMeshProUGUI HeaderText;
            public TextMeshProUGUI PlayerText;
            public TextMeshProUGUI SubText;
            public TextMeshProUGUI HardwareText;
            public Button PrimaryButton;
            public TextMeshProUGUI PrimaryButtonText;
            public Button HostButton;
            public TextMeshProUGUI HostButtonText;
            public readonly Dictionary<int, string> OriginalActionButtonLabels = new Dictionary<int, string>();
            public readonly Dictionary<int, string> OriginalSidebarTmpLabels = new Dictionary<int, string>();
            public string OriginalInputCalibrationLabel;
        }

        private static readonly Dictionary<int, SidebarPartyUi> _sidebarUis = new Dictionary<int, SidebarPartyUi>();

        private static ProfileListMenu _activeProfileListMenu;
        private static bool _inProfileListOnEnable;
        private static bool _openingAssignPlayerDialog;
        private static bool _suppressCalibrationSync;
        private static bool _isRefreshingDevicesMenu;

        public static void RefreshLocalizedTexts(GameObject root)
        {
            if (root == null) return;
            try
            {
                var texts = root.GetComponentsInChildren<LocalizeText>(true);
                foreach (var lt in texts)
                {
                    if (lt == null) continue;
                    if (LocalizeTextKeyField?.GetValue(lt) is not string key || !DynamicLocalizedKeys.Contains(key))
                    {
                        continue;
                    }

                    var tmp = lt.GetComponent<TextMeshProUGUI>();
                    if (tmp != null)
                    {
                        tmp.text = Localize.Key(key);
                    }
                }
            }
            catch
            {
            }
        }

        public static void RefreshAllUiForModeToggle()
        {
            try
            {
                RefreshSceneObjectsOfType<MainMenu>();
                RefreshSceneObjectsOfType<ProfileListMenu>();
                RefreshSceneObjectsOfType<ProfileInfoMenu>();
                RefreshActiveDevicesMenuIfOpen();
                HostControlManager.RefreshActivePlayersHud();
            }
            catch
            {
            }
        }

        private static void RefreshSceneObjectsOfType<T>() where T : Component
        {
            var items = Resources.FindObjectsOfTypeAll<T>();
            if (items == null) return;
            foreach (var item in items)
            {
                if (item == null || item.gameObject == null) continue;
                if (string.IsNullOrEmpty(item.gameObject.scene.name)) continue;
                RefreshLocalizedTexts(item.gameObject);
            }
        }

        public static void UpdateActivePlayerListEmptyText(ActivePlayerList list)
        {
            if (list == null) return;
            try
            {
                var container = AplNoPlayersContainerField?.GetValue(list) as GameObject;
                if (container == null) return;
                var tmp = container.GetComponentInChildren<TextMeshProUGUI>(true);
                if (tmp != null)
                {
                    tmp.text = PartySettingsManager.AccountsModeEnabled
                        ? "No Devices Connected"
                        : "No Profiles Connected";
                }
            }
            catch
            {
            }
        }

        public static void OnProfileListEnablePrefix(ProfileListMenu menu)
        {
            _activeProfileListMenu = menu;
            _inProfileListOnEnable = true;
            if (menu != null)
            {
                RefreshLocalizedTexts(menu.gameObject);
            }
            if (PartySettingsManager.AccountsModeEnabled)
            {
                PartyAccountManager.TriggerBackgroundRefresh();
            }
        }

        public static void OnProfileListEnablePostfix(ProfileListMenu menu)
        {
            _inProfileListOnEnable = false;
        }

        public static void OnProfileListDisablePostfix(ProfileListMenu menu)
        {
            if (ReferenceEquals(_activeProfileListMenu, menu))
            {
                _activeProfileListMenu = null;
            }
            _inProfileListOnEnable = false;
        }

        public static void OnProfileListRefreshPostfix(ProfileListMenu menu)
        {
            if (menu == null || !PartySettingsManager.AccountsModeEnabled) return;
            try
            {
                var navGroup = PlmNavGroupField?.GetValue(menu) as NavigationGroup;
                if (navGroup != null && navGroup.Count > 0 && navGroup.SelectedBehaviour == null)
                {
                    navGroup.SelectFirst();
                }
            }
            catch
            {
            }
        }

        public static bool HandleAddDevicePrefix(ProfileListMenu menu)
        {
            if (!PartySettingsManager.AccountsModeEnabled || menu == null)
            {
                return true;
            }

            var profile = new YargProfile
            {
                Name = ProfileListMenu.GetUniqueProfileName("New Device"),
                NoteSpeed = 5f,
                HighwayLength = 1f,
                GameMode = GameMode.FiveFretGuitar,
                EnginePreset = PartyAccountManager.GetCasualEnginePresetId()
            };

            PlayerContainer.AddProfile(profile);
            menu.RefreshList(profile);
            return false;
        }

        public static void RefreshActiveDevicesMenuIfOpen(YargProfile keepSelected = null)
        {
            if (_isRefreshingDevicesMenu) return;
            try
            {
                if (_activeProfileListMenu == null || !_activeProfileListMenu.gameObject.activeInHierarchy)
                {
                    return;
                }

                _isRefreshingDevicesMenu = true;
                var selected = keepSelected ?? (PlmGetSelectedProfileMethod?.Invoke(_activeProfileListMenu, null) as YargProfile);
                _activeProfileListMenu.RefreshList(selected);
            }
            catch
            {
            }
            finally
            {
                _isRefreshingDevicesMenu = false;
            }
        }

        public static void UpdateProfileViewDisplay(ProfileView view, YargProfile profile)
        {
            if (!PartySettingsManager.AccountsModeEnabled || view == null || profile == null || profile.IsBot)
            {
                return;
            }

            try
            {
                var tmp = PvProfileNameField?.GetValue(view) as TextMeshProUGUI;
                if (tmp == null) return;

                string sprite = GameModeExtensions.ToResourceName(profile.GameMode);
                var player = PlayerContainer.GetPlayerFromProfile(profile);
                if (player != null)
                {
                    PartyAccountManager.EnsureSlotInitialized(player);
                    string slotName = PartyAccountManager.GetSlotBaselineName(player);
                    string playerName = PartyAccountManager.GetDisplayName(player);
                    bool isHost = HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(player);
                    string hostBadge = isHost ? " <color=#FFD166>[HOST]</color>" : "";
                    string inputWarn = (player.IsMissingMicrophone || player.IsMissingInputDevice)
                        ? " <color=#FF6B6B>(No Input)</color>"
                        : "";

                    tmp.overflowMode = TextOverflowModes.Ellipsis;
                    if (tmp.rectTransform.rect.height <= 0f || tmp.rectTransform.rect.height >= 42f)
                    {
                        tmp.lineSpacing = -6f;
                        tmp.text = $"<sprite name=\"{sprite}\"> <b>{slotName}</b>{inputWarn}\n<size=72%><color=#A9D6E5>{playerName}</color>{hostBadge}</size>";
                    }
                    else
                    {
                        tmp.text = $"<sprite name=\"{sprite}\"> <b>{slotName}</b>{inputWarn}  <size=78%><color=#A9D6E5>• {playerName}</color>{hostBadge}</size>";
                    }
                }
                else
                {
                    string modeLabel = SafeLocalizeGameMode(profile.GameMode);
                    tmp.text = $"<sprite name=\"{sprite}\"> {profile.Name}  <size=75%><color=#9AA5B1>({modeLabel})</color></size>";
                }
            }
            catch
            {
            }
        }

        public static void OnSidebarUpdatedPrefix()
        {
            _suppressCalibrationSync = true;
        }

        public static void OnSidebarUpdatedPostfix(ProfileSidebar sidebar, YargProfile profile)
        {
            _suppressCalibrationSync = false;
            if (sidebar == null) return;
            try
            {
                var ui = GetOrCreateSidebarUi(sidebar);
                bool accountsOn = PartySettingsManager.AccountsModeEnabled;

                if (PsActionButtonsField?.GetValue(sidebar) is Button[] buttons)
                {
                    foreach (var btn in buttons)
                    {
                        if (btn == null) continue;
                        var labelTmp = btn.GetComponentInChildren<TextMeshProUGUI>(true);
                        if (labelTmp == null) continue;

                        int btnId = btn.GetInstanceID();
                        if (!ui.OriginalActionButtonLabels.ContainsKey(btnId))
                        {
                            ui.OriginalActionButtonLabels[btnId] = labelTmp.text;
                        }

                        if (!accountsOn)
                        {
                            labelTmp.text = ui.OriginalActionButtonLabels[btnId];
                            continue;
                        }

                        string orig = ui.OriginalActionButtonLabels[btnId] ?? "";
                        string method = GetButtonPersistentMethod(btn);
                        if (method == "EditProfile" || orig.IndexOf("EDIT PROFILE", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            labelTmp.text = "CONFIGURE DEVICE";
                        }
                        else if (method == "AddDevice" || orig.IndexOf("ADD NEW DEVICE", StringComparison.OrdinalIgnoreCase) >= 0 || orig.IndexOf("ADD DEVICE", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            labelTmp.text = "ADD INPUT";
                        }
                        else if (method == "RemoveDevice" || orig.IndexOf("REMOVE DEVICE", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            labelTmp.text = "REMOVE INPUT";
                        }
                    }
                }

                var allTmps = sidebar.GetComponentsInChildren<TextMeshProUGUI>(true);
                foreach (var tmp in allTmps)
                {
                    if (tmp == null) continue;
                    if (ui.CardRoot != null && tmp.transform.IsChildOf(ui.CardRoot.transform)) continue;

                    int tid = tmp.GetInstanceID();
                    if (!ui.OriginalSidebarTmpLabels.TryGetValue(tid, out var origText))
                    {
                        string t = (tmp.text ?? "").Trim();
                        if (string.Equals(t, "EDIT PROFILE AND BINDS", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(t, "ADD NEW DEVICE", StringComparison.OrdinalIgnoreCase) ||
                            string.Equals(t, "REMOVE DEVICE", StringComparison.OrdinalIgnoreCase))
                        {
                            origText = tmp.text;
                            ui.OriginalSidebarTmpLabels[tid] = origText;
                        }
                        else
                        {
                            continue;
                        }
                    }

                    if (!accountsOn)
                    {
                        tmp.text = origText;
                    }
                    else if (origText.IndexOf("EDIT PROFILE AND BINDS", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        tmp.text = "CONFIGURE DEVICE";
                    }
                    else if (origText.IndexOf("ADD NEW DEVICE", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        tmp.text = "ADD INPUT";
                    }
                    else if (origText.IndexOf("REMOVE DEVICE", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        tmp.text = "REMOVE INPUT";
                    }
                }

                if (accountsOn && profile != null && !profile.IsBot)
                {
                    var calField = PsInputCalibrationField?.GetValue(sidebar) as TMP_InputField;
                    if (calField != null)
                    {
                        _suppressCalibrationSync = true;
                        try
                        {
                            calField.SetTextWithoutNotify(PartyAccountManager.GetSlotBaselineCalibrationMs(profile).ToString());
                        }
                        finally
                        {
                            _suppressCalibrationSync = false;
                        }
                    }
                }
            }
            catch
            {
            }
        }

        public static void OnSidebarEnableSettingsPostfix(ProfileSidebar sidebar)
        {
            if (sidebar == null) return;
            try
            {
                var profile = PsProfileField?.GetValue(sidebar) as YargProfile;
                var profileView = PsProfileViewField?.GetValue(sidebar) as ProfileView;
                var sidebarContent = PsSidebarContentField?.GetValue(sidebar) as GameObject;
                if (sidebarContent == null) return;

                var ui = GetOrCreateSidebarUi(sidebar);
                var contentTransform = sidebarContent.transform;

                bool showDevicesMode = PartySettingsManager.AccountsModeEnabled && profile != null && !profile.IsBot;
                if (!showDevicesMode)
                {
                    if (ui.CardRoot != null)
                    {
                        ui.CardRoot.SetActive(false);
                    }
                    RestoreInputCalibrationLabel(contentTransform, ui);
                    return;
                }

                if (ui.CardRoot == null)
                {
                    BuildSidebarCard(sidebar, contentTransform, ui);
                }

                if (ui.CardRoot != null)
                {
                    ui.CardRoot.transform.SetAsFirstSibling();
                    ui.CardRoot.SetActive(true);
                }

                for (int i = 0; i < contentTransform.childCount; i++)
                {
                    var child = contentTransform.GetChild(i).gameObject;
                    if (ui.CardRoot != null && ReferenceEquals(child, ui.CardRoot))
                    {
                        child.SetActive(true);
                        continue;
                    }

                    if (child.name == "Instrument Select")
                    {
                        child.SetActive(true);
                    }
                    else if (child.name == "Input Calibration")
                    {
                        child.SetActive(true);
                        var optionName = child.transform.Find("Option Name")?.GetComponent<TextMeshProUGUI>();
                        if (optionName != null)
                        {
                            if (ui.OriginalInputCalibrationLabel == null)
                            {
                                ui.OriginalInputCalibrationLabel = optionName.text;
                            }
                            optionName.text = "CALIBRATION (MS)";
                        }
                    }
                    else
                    {
                        child.SetActive(false);
                    }
                }

                PopulateSidebarCard(ui, profile, profileView);

                var rt = sidebarContent.GetComponent<RectTransform>();
                if (rt != null)
                {
                    LayoutRebuilder.ForceRebuildLayoutImmediate(rt);
                }
            }
            catch
            {
            }
        }

        private static void RestoreInputCalibrationLabel(Transform contentTransform, SidebarPartyUi ui)
        {
            if (ui?.OriginalInputCalibrationLabel == null || contentTransform == null) return;
            var cal = contentTransform.Find("Input Calibration");
            if (cal == null) return;
            var optionName = cal.Find("Option Name")?.GetComponent<TextMeshProUGUI>();
            if (optionName != null)
            {
                optionName.text = ui.OriginalInputCalibrationLabel;
            }
        }

        private static void PopulateSidebarCard(SidebarPartyUi ui, YargProfile profile, ProfileView profileView)
        {
            if (ui?.CardRoot == null || profile == null) return;

            var player = PlayerContainer.GetPlayerFromProfile(profile);
            ui.PrimaryButton.onClick.RemoveAllListeners();
            ui.HostButton.onClick.RemoveAllListeners();

            if (player != null)
            {
                PartyAccountManager.EnsureSlotInitialized(player);
                var assigned = PartyAccountManager.GetAssignedAccount(player);
                string displayName = PartyAccountManager.GetDisplayName(player);
                bool isHost = HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(player);
                bool missingInput = player.IsMissingMicrophone || player.IsMissingInputDevice;

                ui.HeaderText.text = "ASSIGNED PLAYER";
                ui.PlayerText.text = isHost ? $"{displayName} <color=#FFD166>[HOST]</color>" : displayName;
                ui.SubText.text = assigned != null
                    ? "Preferences & scores synced from phone Account"
                    : "Walk-up Guest · Lefty Flip available at Ready-Up";
                ui.HardwareText.text = DescribeHardwareInputs(player, profile);
                ui.HardwareText.color = missingInput
                    ? new Color(1f, 0.48f, 0.48f, 1f)
                    : new Color(0.72f, 0.80f, 0.88f, 1f);

                ui.PrimaryButtonText.text = "Assign Player";
                ui.PrimaryButton.interactable = true;
                var capturedPlayer = player;
                ui.PrimaryButton.onClick.AddListener(() => OpenAssignPlayerDialog(capturedPlayer));

                if (HostControlManager.IsEnabled)
                {
                    ui.HostButton.gameObject.SetActive(true);
                    if (isHost)
                    {
                        ui.HostButtonText.text = "Current Host";
                        ui.HostButton.interactable = false;
                    }
                    else
                    {
                        ui.HostButtonText.text = "Make Host";
                        ui.HostButton.interactable = true;
                        ui.HostButton.onClick.AddListener(() =>
                        {
                            HostControlManager.SetHost(capturedPlayer, explicitInSession: true, announceToast: true);
                        });
                    }
                }
                else
                {
                    ui.HostButton.gameObject.SetActive(false);
                }
            }
            else
            {
                ui.HeaderText.text = "DEVICE STATUS";
                ui.PlayerText.text = "Disconnected";
                ui.SubText.text = "Connect this device to assign a player or edit inputs.";
                ui.HardwareText.text = $"Type: {SafeLocalizeGameMode(profile.GameMode)}";
                ui.HardwareText.color = new Color(0.72f, 0.80f, 0.88f, 1f);

                ui.PrimaryButtonText.text = "Connect Device";
                ui.PrimaryButton.interactable = profileView != null;
                var capturedView = profileView;
                ui.PrimaryButton.onClick.AddListener(() =>
                {
                    if (capturedView != null)
                    {
                        capturedView.ConnectButtonAction();
                    }
                });
                ui.HostButton.gameObject.SetActive(false);
            }
        }

        private static SidebarPartyUi GetOrCreateSidebarUi(ProfileSidebar sidebar)
        {
            CleanupDestroyedSidebars();
            int id = sidebar.GetInstanceID();
            if (!_sidebarUis.TryGetValue(id, out var ui))
            {
                ui = new SidebarPartyUi();
                _sidebarUis[id] = ui;
            }
            return ui;
        }

        private static void CleanupDestroyedSidebars()
        {
            List<int> stale = null;
            foreach (var kv in _sidebarUis)
            {
                if (kv.Value.CardRoot == null && kv.Value.OriginalActionButtonLabels.Count == 0 && kv.Value.OriginalInputCalibrationLabel == null)
                {
                    continue;
                }
                if (kv.Value.CardRoot != null && !kv.Value.CardRoot)
                {
                    stale ??= new List<int>();
                    stale.Add(kv.Key);
                }
            }
            if (stale != null)
            {
                foreach (var key in stale)
                {
                    _sidebarUis.Remove(key);
                }
            }
        }

        private static void BuildSidebarCard(ProfileSidebar sidebar, Transform parent, SidebarPartyUi ui)
        {
            var templateTmp = PsProfileNameField?.GetValue(sidebar) as TextMeshProUGUI;
            TMP_FontAsset font = templateTmp != null ? templateTmp.font : null;

            var cardGo = new GameObject("PartyAssignedPlayerCard", typeof(RectTransform), typeof(Image), typeof(VerticalLayoutGroup), typeof(ContentSizeFitter), typeof(LayoutElement));
            cardGo.transform.SetParent(parent, false);
            cardGo.transform.SetAsFirstSibling();

            var cardBg = cardGo.GetComponent<Image>();
            cardBg.color = new Color(0.06f, 0.09f, 0.14f, 0.85f);

            var vlg = cardGo.GetComponent<VerticalLayoutGroup>();
            vlg.padding = new RectOffset(18, 18, 16, 16);
            vlg.spacing = 8f;
            vlg.childControlWidth = true;
            vlg.childControlHeight = true;
            vlg.childForceExpandWidth = true;
            vlg.childForceExpandHeight = false;

            var csf = cardGo.GetComponent<ContentSizeFitter>();
            csf.horizontalFit = ContentSizeFitter.FitMode.Unconstrained;
            csf.verticalFit = ContentSizeFitter.FitMode.PreferredSize;

            var le = cardGo.GetComponent<LayoutElement>();
            le.flexibleWidth = 1f;
            le.minHeight = 165f;

            ui.CardRoot = cardGo;
            ui.HeaderText = CreateCardText(cardGo.transform, "Header", "ASSIGNED PLAYER", font, 15f, FontStyles.Bold, new Color(0.66f, 0.84f, 0.90f, 1f));
            ui.PlayerText = CreateCardText(cardGo.transform, "Player", "Guest", font, 28f, FontStyles.Bold, Color.white);
            ui.SubText = CreateCardText(cardGo.transform, "Sub", "", font, 16f, FontStyles.Normal, new Color(0.75f, 0.80f, 0.86f, 0.95f));
            ui.HardwareText = CreateCardText(cardGo.transform, "Hardware", "", font, 16f, FontStyles.Normal, new Color(0.72f, 0.80f, 0.88f, 1f));

            var btnRowGo = new GameObject("Buttons", typeof(RectTransform), typeof(HorizontalLayoutGroup), typeof(LayoutElement));
            btnRowGo.transform.SetParent(cardGo.transform, false);
            var hlg = btnRowGo.GetComponent<HorizontalLayoutGroup>();
            hlg.spacing = 10f;
            hlg.childControlWidth = true;
            hlg.childControlHeight = true;
            hlg.childForceExpandWidth = true;
            hlg.childForceExpandHeight = true;
            var btnRowLe = btnRowGo.GetComponent<LayoutElement>();
            btnRowLe.minHeight = 44f;
            btnRowLe.preferredHeight = 44f;

            Color yellowColor = new Color(0.86f, 0.68f, 0.14f, 1f);
            Color blueColor = new Color(0.20f, 0.48f, 0.82f, 1f);
            try
            {
                if (MenuData.Colors != null)
                {
                    yellowColor = MenuData.Colors.NavigationYellow;
                    blueColor = MenuData.Colors.ActionPrimary;
                }
            }
            catch
            {
            }

            ui.PrimaryButton = CreateCardButton(btnRowGo.transform, "PrimaryButton", "Assign Player", font, yellowColor, Color.black, out ui.PrimaryButtonText);
            ui.HostButton = CreateCardButton(btnRowGo.transform, "HostButton", "Make Host", font, blueColor, Color.white, out ui.HostButtonText);
        }

        private static TextMeshProUGUI CreateCardText(Transform parent, string name, string text, TMP_FontAsset font, float size, FontStyles style, Color color)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(TextMeshProUGUI));
            go.transform.SetParent(parent, false);
            var tmp = go.GetComponent<TextMeshProUGUI>();
            if (font != null) tmp.font = font;
            tmp.text = text;
            tmp.fontSize = size;
            tmp.fontStyle = style;
            tmp.color = color;
            tmp.textWrappingMode = TextWrappingModes.Normal;
            tmp.overflowMode = TextOverflowModes.Ellipsis;
            tmp.raycastTarget = false;
            return tmp;
        }

        private static Button CreateCardButton(Transform parent, string name, string label, TMP_FontAsset font, Color bgColor, Color textColor, out TextMeshProUGUI labelTmp)
        {
            var go = new GameObject(name, typeof(RectTransform), typeof(Image), typeof(Button), typeof(LayoutElement));
            go.transform.SetParent(parent, false);

            var img = go.GetComponent<Image>();
            img.color = bgColor;

            var btn = go.GetComponent<Button>();
            btn.targetGraphic = img;
            var colors = btn.colors;
            colors.normalColor = Color.white;
            colors.highlightedColor = new Color(1f, 1f, 1f, 0.88f);
            colors.pressedColor = new Color(0.80f, 0.80f, 0.80f, 1f);
            colors.disabledColor = new Color(0.55f, 0.55f, 0.55f, 0.55f);
            btn.colors = colors;

            var le = go.GetComponent<LayoutElement>();
            le.minHeight = 44f;
            le.preferredHeight = 44f;
            le.flexibleWidth = 1f;

            var textGo = new GameObject("Label", typeof(RectTransform), typeof(TextMeshProUGUI));
            textGo.transform.SetParent(go.transform, false);
            var trt = textGo.GetComponent<RectTransform>();
            trt.anchorMin = Vector2.zero;
            trt.anchorMax = Vector2.one;
            trt.offsetMin = new Vector2(6f, 2f);
            trt.offsetMax = new Vector2(-6f, -2f);

            labelTmp = textGo.GetComponent<TextMeshProUGUI>();
            if (font != null) labelTmp.font = font;
            labelTmp.text = label;
            labelTmp.fontSize = 17f;
            labelTmp.fontStyle = FontStyles.Bold;
            labelTmp.color = textColor;
            labelTmp.alignment = TextAlignmentOptions.Center;
            labelTmp.overflowMode = TextOverflowModes.Ellipsis;
            labelTmp.raycastTarget = false;

            return btn;
        }

        public static void OnSidebarCalibrationChangedPostfix(ProfileSidebar sidebar)
        {
            if (_suppressCalibrationSync || !PartySettingsManager.AccountsModeEnabled || sidebar == null) return;
            try
            {
                var profile = PsProfileField?.GetValue(sidebar) as YargProfile;
                var calField = PsInputCalibrationField?.GetValue(sidebar) as TMP_InputField;
                if (profile == null || calField == null) return;

                if (long.TryParse(calField.text, out var hardwareMs))
                {
                    PartyAccountManager.UpdateSlotBaselineCalibrationMs(profile, hardwareMs);
                }
            }
            catch
            {
            }
        }

        public static void OnSidebarNameEditModePostfix(ProfileSidebar sidebar, bool editing)
        {
            if (editing || sidebar == null) return;
            try
            {
                var profile = PsProfileField?.GetValue(sidebar) as YargProfile;
                if (profile != null)
                {
                    PartyAccountManager.UpdateSlotBaselineName(profile.Id, profile.Name);
                    HostControlManager.RefreshActivePlayersHud();
                }
            }
            catch
            {
            }
        }

        public static void OnSidebarGameModeChangedPostfix(ProfileSidebar sidebar)
        {
            if (!PartySettingsManager.AccountsModeEnabled || sidebar == null) return;
            try
            {
                var profile = PsProfileField?.GetValue(sidebar) as YargProfile;
                var profileView = PsProfileViewField?.GetValue(sidebar) as ProfileView;
                if (profile == null || profile.IsBot) return;

                PartyAccountManager.UpdateSlotBaselineGameMode(profile);
                HostControlManager.RefreshDrumSubscriptions();
                HostControlManager.RefreshActivePlayersHud();
                if (profileView != null)
                {
                    profileView.UpdateDisplay(profile);
                }
                OnSidebarEnableSettingsPostfix(sidebar);
            }
            catch
            {
            }
        }

        public static void AugmentNavigationSchemeIfNeeded(NavigationScheme scheme)
        {
            if (scheme == null || SchemeEntriesField == null) return;
            if (SchemeEntriesField.GetValue(scheme) is not List<NavigationScheme.Entry> entries)
            {
                return;
            }

            if (_inProfileListOnEnable && PartySettingsManager.AccountsModeEnabled)
            {
                AddEntryIfMissing(entries, MenuAction.Up, "Menu.Common.Up", () => NavigateList(-1), hide: true);
                AddEntryIfMissing(entries, MenuAction.Down, "Menu.Common.Down", () => NavigateList(1), hide: true);
                AddEntryIfMissing(entries, MenuAction.Green, "Menu.Devices.ToggleConnect", ToggleConnectSelected);
                AddEntryIfMissing(entries, MenuAction.Yellow, "Menu.Devices.AssignPlayer", OpenAssignPlayerForSelected);
                AddEntryIfMissing(entries, MenuAction.Blue, "Menu.Devices.Configure", ConfigureSelected);
                if (HostControlManager.IsEnabled)
                {
                    AddEntryIfMissing(entries, MenuAction.Orange, "Menu.Devices.MakeHost", MakeHostSelected);
                }
            }
            else if (_openingAssignPlayerDialog || SetlistViewerManager.IsOpeningDialog || HostControlManager.IsOpeningTransferDialog)
            {
                AddEntryIfMissing(entries, MenuAction.Red, "Menu.Common.Back", () =>
                {
                    DialogManager.Instance?.ClearDialog();
                });
            }
        }

        private static void AddEntryIfMissing(List<NavigationScheme.Entry> entries, MenuAction action, string locKey, Action handler, bool hide = false)
        {
            if (entries.Any(e => e.Action == action))
            {
                return;
            }

            entries.Add(new NavigationScheme.Entry(action, locKey, handler, null, null, 0f, hide));
        }

        private static bool AreShortcutsBlocked()
        {
            if (_activeProfileListMenu == null || !_activeProfileListMenu.gameObject.activeInHierarchy)
            {
                return true;
            }
            if (DialogManager.Instance != null && DialogManager.Instance.IsDialogShowing)
            {
                return true;
            }
            var selectedObj = EventSystem.current != null ? EventSystem.current.currentSelectedGameObject : null;
            if (selectedObj != null && selectedObj.TryGetComponent<TMP_InputField>(out var inputField) && inputField.isFocused)
            {
                return true;
            }
            return false;
        }

        private static void NavigateList(int delta)
        {
            if (AreShortcutsBlocked()) return;
            var navGroup = PlmNavGroupField?.GetValue(_activeProfileListMenu) as NavigationGroup;
            if (navGroup == null || navGroup.Count == 0) return;
            if (delta > 0) navGroup.SelectNext();
            else navGroup.SelectPrevious();
        }

        private static ProfileView GetSelectedProfileView()
        {
            if (_activeProfileListMenu == null) return null;
            var listTransform = PlmListTransformField?.GetValue(_activeProfileListMenu) as Transform;
            if (listTransform == null) return null;
            return listTransform.GetComponentsInChildren<ProfileView>(false).FirstOrDefault(v => v != null && v.Selected);
        }

        private static void ToggleConnectSelected()
        {
            if (AreShortcutsBlocked()) return;
            var view = GetSelectedProfileView();
            if (view?.Profile == null) return;
            if (PlayerContainer.IsProfileTaken(view.Profile))
            {
                view.Disconnect();
            }
            else
            {
                view.ConnectButtonAction();
            }
        }

        private static void OpenAssignPlayerForSelected()
        {
            if (AreShortcutsBlocked()) return;
            var profile = PlmGetSelectedProfileMethod?.Invoke(_activeProfileListMenu, null) as YargProfile;
            if (profile == null || profile.IsBot) return;

            var player = PlayerContainer.GetPlayerFromProfile(profile);
            if (player == null)
            {
                SafeToastInfo("Connect this device first to assign a player.");
                return;
            }

            OpenAssignPlayerDialog(player);
        }

        private static void ConfigureSelected()
        {
            if (AreShortcutsBlocked()) return;
            var profile = PlmGetSelectedProfileMethod?.Invoke(_activeProfileListMenu, null) as YargProfile;
            if (profile == null || profile.IsBot) return;

            if (!PlayerContainer.IsProfileTaken(profile))
            {
                SafeToastInfo("Connect this device first to configure binds.");
                return;
            }

            var sidebar = PlmSidebarField?.GetValue(_activeProfileListMenu) as ProfileSidebar;
            sidebar?.EditProfile();
        }

        private static void MakeHostSelected()
        {
            if (AreShortcutsBlocked() || !HostControlManager.IsEnabled) return;
            var profile = PlmGetSelectedProfileMethod?.Invoke(_activeProfileListMenu, null) as YargProfile;
            if (profile == null || profile.IsBot) return;

            var player = PlayerContainer.GetPlayerFromProfile(profile);
            if (player == null)
            {
                SafeToastInfo("Connect this device first to make it Host.");
                return;
            }

            HostControlManager.SetHost(player, explicitInSession: true, announceToast: true);
        }

        public static void OpenAssignPlayerDialog(YargPlayer player)
        {
            if (player?.Profile == null || player.Profile.IsBot) return;
            if (DialogManager.Instance == null || DialogManager.Instance.IsDialogShowing) return;

            PartyAccountManager.EnsureSlotInitialized(player);
            PartyAccountManager.TriggerBackgroundRefresh();

            string slotName = PartyAccountManager.GetSlotBaselineName(player);
            ListDialog dialog;
            _openingAssignPlayerDialog = true;
            try
            {
                dialog = DialogManager.Instance.ShowList($"Assign Player — {slotName}");
            }
            finally
            {
                _openingAssignPlayerDialog = false;
            }

            if (dialog == null) return;

            var navGroup = DialogNavGroupField?.GetValue(dialog) as NavigationGroup;
            var btnContainer = DialogButtonContainerField?.GetValue(dialog) as Transform;
            var closeNavButtons = btnContainer != null
                ? btnContainer.GetComponentsInChildren<NavigatableUnityButton>(true)
                : Array.Empty<NavigatableUnityButton>();

            navGroup?.ClearNavigatables();

            var assigned = PartyAccountManager.GetAssignedAccount(player);
            int selectedIndex = 0;

            string guestLabel = assigned == null ? "Guest  [Current]" : "Guest";
            var guestBtn = dialog.AddListButton(guestLabel, () =>
            {
                PartyAccountManager.AssignAccountToSlot(player, null);
                RefreshActiveDevicesMenuIfOpen(player.Profile);
                SafeToastSuccess($"Assigned Guest to {slotName}");
            }, closeOnClick: true);
            if (navGroup != null)
            {
                AttachNavigatableToListButton(guestBtn, navGroup);
            }

            var pickerFont = dialog.Title != null ? dialog.Title.font : TMP_Settings.defaultFontAsset;
            var accounts = PartyAccountManager.GetAccountsSortedForPicker();
            for (int i = 0; i < accounts.Count; i++)
            {
                var acct = accounts[i];
                bool isCurrent = assigned != null && assigned.Id == acct.Id;
                if (isCurrent)
                {
                    selectedIndex = i + 1;
                }

                string suffix = "";
                if (isCurrent)
                {
                    suffix = "  [Current]";
                }
                else
                {
                    var otherSlot = PartyAccountManager.GetAssignedSlotForAccount(acct.Id, excludeSlotId: player.Profile.Id);
                    if (otherSlot != null)
                    {
                        suffix = $"  (On {PartyAccountManager.GetSlotBaselineName(otherSlot)})";
                    }
                }

                string dot = PartyAccountManager.FormatStatusDot(acct, pickerFont);
                var captured = acct;
                var cb = dialog.AddListButton($"{dot}{acct.DisplayName}{suffix}", () =>
                {
                    PartyAccountManager.AssignAccountToSlot(player, captured);
                    RefreshActiveDevicesMenuIfOpen(player.Profile);
                    SafeToastSuccess($"Assigned {captured.DisplayName} to {slotName}");
                }, closeOnClick: true);

                if (navGroup != null)
                {
                    AttachNavigatableToListButton(cb, navGroup);
                }
            }

            if (navGroup != null)
            {
                foreach (var closeNav in closeNavButtons)
                {
                    if (closeNav != null)
                    {
                        navGroup.AddNavigatable(closeNav);
                    }
                }

                navGroup.PushNavGroupToStack();
                if (navGroup.Count > 0)
                {
                    navGroup.SelectAt(Mathf.Clamp(selectedIndex, 0, navGroup.Count - 1), SelectionOrigin.Programmatically);
                }
            }
        }

        private static void AttachNavigatableToListButton(ColoredButton cb, NavigationGroup navGroup)
        {
            if (cb == null || navGroup == null) return;
            var btn = cb.GetComponentInChildren<Button>(true);
            if (btn == null) return;

            var nav = btn.GetComponent<NavigatableUnityButton>();
            if (nav == null)
            {
                nav = btn.gameObject.AddComponent<NavigatableUnityButton>();
            }

            var visual = NavSelectedVisualField?.GetValue(nav) as GameObject;
            if (visual == null)
            {
                var highlightGo = new GameObject("SelectionHighlight", typeof(RectTransform), typeof(Image));
                highlightGo.transform.SetParent(btn.transform, false);
                var rt = highlightGo.GetComponent<RectTransform>();
                rt.anchorMin = Vector2.zero;
                rt.anchorMax = Vector2.one;
                rt.offsetMin = Vector2.zero;
                rt.offsetMax = Vector2.zero;

                var img = highlightGo.GetComponent<Image>();
                img.color = new Color(1f, 1f, 1f, 0.22f);
                img.raycastTarget = false;
                highlightGo.SetActive(false);

                NavSelectedVisualField?.SetValue(nav, highlightGo);
            }

            navGroup.AddNavigatable(nav);
        }

        public static string DescribeHardwareInputs(YargPlayer player, YargProfile profile)
        {
            if (player == null)
            {
                return "Disconnected";
            }

            var names = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            var bindings = player.Bindings;
            if (bindings != null)
            {
                var devices = bindings.InputDevices;
                if (devices != null)
                {
                    foreach (var dev in devices)
                    {
                        if (dev == null) continue;
                        string dn = dev.displayName;
                        if (!string.IsNullOrWhiteSpace(dn) && seen.Add(dn))
                        {
                            names.Add(dn);
                        }
                    }
                }

                var mic = bindings.Microphone;
                if (mic != null && !string.IsNullOrWhiteSpace(mic.DisplayName) && seen.Add(mic.DisplayName))
                {
                    names.Add(mic.DisplayName);
                }
            }

            if (names.Count > 0)
            {
                return string.Join(", ", names);
            }

            if (profile != null && profile.GameMode == GameMode.Vocals && player.IsMissingMicrophone)
            {
                return "No microphone assigned";
            }

            return "No input device assigned";
        }

        public static void OnOverviewTabEnablePostfix(OverviewTab tab)
        {
            if (!PartySettingsManager.AccountsModeEnabled || tab == null) return;
            try
            {
                var infoMenu = OtProfileInfoMenuField?.GetValue(tab) as ProfileInfoMenu;
                var profile = infoMenu?.CurrentProfile;
                if (profile == null || profile.IsBot) return;

                var player = PlayerContainer.GetPlayerFromProfile(profile);
                var acct = player != null ? PartyAccountManager.GetAssignedAccount(player) : null;
                string slotName = player != null ? PartyAccountManager.GetSlotBaselineName(player) : profile.Name;
                string modeLabel = SafeLocalizeGameMode(profile.GameMode);
                string hwDesc = DescribeHardwareInputs(player, profile);

                if (OtProfileNameField?.GetValue(tab) is TextMeshProUGUI nameTmp && nameTmp != null)
                {
                    nameTmp.text = acct != null ? $"{slotName}  •  {acct.DisplayName}" : $"{slotName}  •  Guest";
                }

                var extrasTmp = OtProfileExtrasField?.GetValue(tab) as TextMeshProUGUI;
                var scoreTmp = OtTotalScoreField?.GetValue(tab) as TextMeshProUGUI;
                var starsTmp = OtTotalStarsField?.GetValue(tab) as TextMeshProUGUI;
                var fcsTmp = OtTotalFcsField?.GetValue(tab) as TextMeshProUGUI;

                if (acct != null)
                {
                    var scores = ScoreContainer.GetAllScoresByPlayerId(acct.Id);
                    if (extrasTmp != null)
                    {
                        extrasTmp.text = $"{modeLabel} · {hwDesc} · {Localize.KeyFormat("Menu.ProfileInfo.Stats.SongPlays", scores.Count)}";
                    }
                    if (scoreTmp != null) scoreTmp.text = scores.Sum(s => (double)s.Score).ToString("N0");
                    if (starsTmp != null) starsTmp.text = scores.Sum(s => (double)s.Stars).ToString("N0");
                    if (fcsTmp != null) fcsTmp.text = scores.LongCount(s => s.IsFc).ToString("N0");
                }
                else
                {
                    if (extrasTmp != null)
                    {
                        extrasTmp.text = $"{modeLabel} · {hwDesc} · Guest (stats tracked per phone Account)";
                    }
                    if (scoreTmp != null) scoreTmp.text = "—";
                    if (starsTmp != null) starsTmp.text = "—";
                    if (fcsTmp != null) fcsTmp.text = "—";
                }
            }
            catch
            {
            }
        }

        private static string GetButtonPersistentMethod(Button btn)
        {
            if (btn?.onClick == null) return null;
            int count = btn.onClick.GetPersistentEventCount();
            for (int i = 0; i < count; i++)
            {
                string name = btn.onClick.GetPersistentMethodName(i);
                if (!string.IsNullOrEmpty(name))
                {
                    return name;
                }
            }
            return null;
        }

        private static string SafeLocalizeGameMode(GameMode mode)
        {
            try
            {
                return Localize.ToLocalizedName(mode);
            }
            catch
            {
                return mode.ToString();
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
