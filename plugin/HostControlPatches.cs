using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using TMPro;
using UnityEngine;
using UnityEngine.Events;
using YARG.Core.Game;
using YARG.Core.Input;
using YARG.Gameplay;
using YARG.Gameplay.Player;
using YARG.Localization;
using YARG.Menu.Common;
using YARG.Menu.MusicLibrary;
using YARG.Menu.Navigation;
using YARG.Menu.Overshell;
using YARG.Menu.Persistent;
using YARG.Menu.Settings;
using YARG.Player;
using YARG.Playlists;
using YARG.Settings;
using YARG.Settings.Types;

namespace YargRoomBridge
{
    internal static class HostControlPatches
    {
        private static readonly FieldInfo SchemeEntriesField =
            typeof(NavigationScheme).GetField("_entries", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PlayerNameTextField =
            typeof(ActivePlayerListItem).GetField("_playerNameText", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo PopupInstantiateItemMethod =
            typeof(PopupMenu).GetMethod("InstantiateItem", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly MethodInfo CloseAllPlayerMenusMethod =
            typeof(GameManager).GetMethod("CloseAllPlayerMenus", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CanOpenPlayerMenuProp =
            typeof(TrackPlayer).GetProperty("CanOpenPlayerMenu", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        // In-game pause / player menu coordination state
        private static bool _isOpeningAllPlayerMenus;
        private static bool _allowCloseAllPlayerMenus;
        private static float _nonHostPauseInputUnlockTime;
        private static readonly FieldInfo PopupContainerField =
            typeof(PopupMenu).GetField("_container", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo PopupNavGroupField =
            typeof(PopupMenu).GetField("_navGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo NavListField =
            typeof(NavigationGroup).GetField("_navigatables", BindingFlags.Instance | BindingFlags.NonPublic);

        private static void RewriteNavigationScheme(NavigationScheme scheme)
        {
            if (scheme == null)
            {
                return;
            }

            DeviceMenuManager.AugmentNavigationSchemeIfNeeded(scheme);

            if (!HostControlManager.IsEnabled || SchemeEntriesField == null)
            {
                return;
            }

            if (SchemeEntriesField.GetValue(scheme) is not List<NavigationScheme.Entry> entries)
            {
                return;
            }

            for (int i = 0; i < entries.Count; i++)
            {
                if (entries[i].Action != MenuAction.Yellow)
                {
                    continue;
                }

                string key = entries[i].LocalizationKey;
                bool isMusicLibYellow =
                    key == HostControlManager.PlayShowLocalizationKey ||
                    key == HostControlManager.StartSetLocalizationKey ||
                    key == "Menu.MusicLibrary.HoldPlayShow" ||
                    key == "Menu.MusicLibrary.AddHoldStartSet";

                if (!isMusicLibYellow)
                {
                    continue;
                }

                if (Setlist.Playlist.Count > 0)
                {
                    entries[i] = new NavigationScheme.Entry(
                        MenuAction.Yellow,
                        HostControlManager.ChangeHostHoldStartSetLocalizationKey,
                        () => HostControlManager.OpenChangeHostMenu(),
                        null,
                        () =>
                        {
                            var mlm = YargActions.GetMusicLibraryMenuSafe();
                            mlm?.ExecuteGreenHoldAction();
                        },
                        1f,
                        false);
                }
                else
                {
                    entries[i] = new NavigationScheme.Entry(
                        MenuAction.Yellow,
                        HostControlManager.ChangeHostLocalizationKey,
                        () => HostControlManager.OpenChangeHostMenu(),
                        null,
                        null,
                        0f,
                        false);
                }
            }
        }

        [HarmonyPatch(typeof(Navigator), "ProcessInput")]
        [HarmonyPrefix]
        private static bool Navigator_ProcessInput_Prefix(Navigator __instance, YargPlayer player, ref GameInput input)
        {
            return HostControlManager.ShouldAllowMenuInput(__instance, player, ref input);
        }

        [HarmonyPatch(typeof(Navigator), nameof(Navigator.PushScheme))]
        [HarmonyPrefix]
        private static void Navigator_PushScheme_Prefix(NavigationScheme scheme)
        {
            RewriteNavigationScheme(scheme);
        }

        [HarmonyPatch(typeof(Navigator), nameof(Navigator.PushSchemeImmediate))]
        [HarmonyPrefix]
        private static void Navigator_PushSchemeImmediate_Prefix(NavigationScheme scheme)
        {
            RewriteNavigationScheme(scheme);
        }

        [HarmonyPatch(typeof(Navigator), nameof(Navigator.ReplaceScheme))]
        [HarmonyPrefix]
        private static void Navigator_ReplaceScheme_Prefix(NavigationScheme replacement)
        {
            RewriteNavigationScheme(replacement);
        }

        [HarmonyPatch(typeof(OvershellStrip), "CanControlMenus")]
        [HarmonyPrefix]
        private static bool OvershellStrip_CanControlMenus_Prefix(YargPlayer player, ref bool __result)
        {
            if (!HostControlManager.IsEnabled || player == null)
            {
                return true;
            }

            __result = HostControlManager.IsCurrentHost(player);
            return false;
        }

        [HarmonyPatch(typeof(MusicLibraryPopupMenu), "UpdateForState")]
        [HarmonyPrefix]
        private static bool MusicLibraryPopupMenu_UpdateForState_Prefix(MusicLibraryPopupMenu __instance)
        {
            if (!HostControlManager.IsShowingHostPicker)
            {
                return true;
            }

            HostControlManager.PopulateChangeHostPopup(__instance);
            return false;
        }

        [HarmonyPatch(typeof(MusicLibraryPopupMenu), "CreateMainMenu")]
        [HarmonyPostfix]
        private static void MusicLibraryPopupMenu_CreateMainMenu_Postfix(MusicLibraryPopupMenu __instance)
        {
            if (HostControlManager.IsShowingHostPicker || PopupInstantiateItemMethod == null)
            {
                return;
            }

            var container = PopupContainerField?.GetValue(__instance) as UnityEngine.Transform;
            var navGroup = PopupNavGroupField?.GetValue(__instance) as NavigationGroup;
            if (container == null)
            {
                return;
            }

            var navList = (navGroup != null && NavListField != null)
                ? NavListField.GetValue(navGroup) as List<NavigatableBehaviour>
                : null;

            // 1. Insert "Go to Highlighted Song" at the very top when queued
            int hlCount = YargActions.HighlightQueueCount;
            if (hlCount > 0)
            {
                string hlLabel = hlCount == 1 ? "Go to Highlighted Song" : $"Go to Highlighted Song ({hlCount})";
                UnityAction onHlClick = () =>
                {
                    if (__instance != null)
                    {
                        __instance.gameObject.SetActive(false);
                    }
                    try
                    {
                        YargActions.PopAndHighlightNext();
                    }
                    catch (Exception ex)
                    {
                        YargRoomBridgePlugin.Log?.LogWarning($"Failed to go to highlighted song: {ex.Message}");
                    }
                };

                PopupInstantiateItemMethod.Invoke(__instance, new object[] { hlLabel, onHlClick, false });

                int lastChildIdx = container.childCount - 1;
                if (lastChildIdx > 0)
                {
                    container.GetChild(lastChildIdx).SetSiblingIndex(0);
                }

                if (navList != null && navList.Count > 1)
                {
                    var insertedNav = navList[navList.Count - 1];
                    navList.RemoveAt(navList.Count - 1);
                    navList.Insert(0, insertedNav);
                }
            }

            // 2. Insert "View Setlist (N)" right after "Random Song"
            int randomSiblingIdx = -1;
            int randomNavIdx = -1;
            for (int i = 0; i < container.childCount; i++)
            {
                var child = container.GetChild(i);
                var tmp = child.GetComponentInChildren<TextMeshProUGUI>(true);
                if (tmp != null && (tmp.text ?? "").IndexOf("Random Song", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    randomSiblingIdx = i;
                    if (navList != null)
                    {
                        var btnNav = child.GetComponentInChildren<NavigatableBehaviour>(true);
                        if (btnNav != null)
                        {
                            randomNavIdx = navList.IndexOf(btnNav);
                        }
                    }
                    break;
                }
            }

            int count = YargActions.GetActiveSetlistCount();
            string label = count > 0 ? $"View Setlist ({count})" : "View Setlist";
            UnityAction onClick = () =>
            {
                if (__instance != null)
                {
                    __instance.gameObject.SetActive(false);
                }
                SetlistViewerManager.OpenSetlistDialog();
            };

            PopupInstantiateItemMethod.Invoke(__instance, new object[] { label, onClick, false });

            int setlistChildIdx = container.childCount - 1;
            if (randomSiblingIdx >= 0 && randomSiblingIdx + 1 < setlistChildIdx)
            {
                container.GetChild(setlistChildIdx).SetSiblingIndex(randomSiblingIdx + 1);
            }

            if (navList != null && randomNavIdx >= 0 && randomNavIdx + 1 < navList.Count - 1)
            {
                var insertedNav = navList[navList.Count - 1];
                navList.RemoveAt(navList.Count - 1);
                navList.Insert(randomNavIdx + 1, insertedNav);
            }
        }

        [HarmonyPatch(typeof(PopupMenu), "OnDisable")]
        [HarmonyPostfix]
        private static void PopupMenu_OnDisable_Postfix(PopupMenu __instance)
        {
            HostControlManager.OnPopupClosed(__instance);
        }

        [HarmonyPatch(typeof(SettingsManager), nameof(SettingsManager.GetSettingByName))]
        [HarmonyPrefix]
        private static bool SettingsManager_GetSettingByName_Prefix(string name, ref ISettingType __result)
        {
            if (PartySettingsManager.TryGetSettingByName(name, out var partySetting))
            {
                __result = partySetting;
                return false;
            }

            return true;
        }

        [HarmonyPatch(typeof(LocalizationManager), nameof(LocalizationManager.TryGetLocalizedKey), new[] { typeof(string), typeof(string) }, new[] { ArgumentType.Normal, ArgumentType.Out })]
        [HarmonyPrefix]
        private static bool LocalizationManager_TryGetLocalizedKey_Prefix(string key, out string value, ref bool __result)
        {
            if (PartySettingsManager.TryGetLocalization(key, out var localized))
            {
                value = localized;
                __result = true;
                return false;
            }

            value = null;
            return true;
        }

        [HarmonyPatch(typeof(SettingsMenu), "OnDisable")]
        [HarmonyPostfix]
        private static void SettingsMenu_OnDisable_Postfix()
        {
            HostControlManager.OnSettingsMenuClosed();
        }

        [HarmonyPatch(typeof(ActivePlayerListItem), nameof(ActivePlayerListItem.Initialize))]
        [HarmonyPostfix]
        private static void ActivePlayerListItem_Initialize_Postfix(ActivePlayerListItem __instance, YargPlayer player)
        {
            if (player?.Profile == null)
            {
                return;
            }

            bool accountsOn = PartySettingsManager.AccountsModeEnabled;
            bool isHost = HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(player);
            if (!accountsOn && !isHost)
            {
                return;
            }

            if (PlayerNameTextField?.GetValue(__instance) is TextMeshProUGUI text && text != null)
            {
                string displayName = accountsOn ? PartyAccountManager.GetDisplayName(player) : player.Profile.Name;
                text.text = isHost ? $"{displayName} <color=#FFD166>[HOST]</color>" : displayName;
            }
        }

        [HarmonyPatch(typeof(PlayerContainer), nameof(PlayerContainer.SwapPlayerToProfile))]
        [HarmonyPrefix]
        private static void PlayerContainer_SwapPlayerToProfile_Prefix(YargPlayer player, out bool __state)
        {
            __state = HostControlManager.IsCurrentHost(player);
        }

        [HarmonyPatch(typeof(PlayerContainer), nameof(PlayerContainer.SwapPlayerToProfile))]
        [HarmonyPostfix]
        private static void PlayerContainer_SwapPlayerToProfile_Postfix(bool __result, YargPlayer player, YargProfile newProfile, bool __state)
        {
            if (__result && __state && newProfile != null && !newProfile.IsBot)
            {
                HostControlManager.SetHost(player, explicitInSession: true, announceToast: false);
            }
        }

        // ================= In-game pause & synchronized player menu =================

        private static bool IsNonHostInGameplay(YargPlayer player)
        {
            if (!HostControlManager.IsEnabled || player?.Profile == null || player.Profile.IsBot)
            {
                return false;
            }
            return !HostControlManager.IsCurrentHost(player);
        }

        [HarmonyPatch(typeof(TrackPlayer), "OnStartTapped")]
        [HarmonyPrefix]
        private static bool TrackPlayer_OnStartTapped_Prefix(TrackPlayer __instance)
        {
            if (__instance?.Player == null)
            {
                return true;
            }
            return !IsNonHostInGameplay(__instance.Player);
        }

        [HarmonyPatch(typeof(TrackPlayer), "OnStartHeld")]
        [HarmonyPrefix]
        private static bool TrackPlayer_OnStartHeld_Prefix(TrackPlayer __instance)
        {
            if (__instance?.Player == null)
            {
                return true;
            }
            return !IsNonHostInGameplay(__instance.Player);
        }

        [HarmonyPatch(typeof(GameManager), "PauseCore")]
        [HarmonyPostfix]
        private static void GameManager_PauseCore_Postfix()
        {
            if (!HostControlManager.IsEnabled)
            {
                return;
            }
            _nonHostPauseInputUnlockTime = Time.unscaledTime + 1.0f;
        }

        [HarmonyPatch(typeof(GameManager), "CloseAllPlayerMenus")]
        [HarmonyPrefix]
        private static void GameManager_CloseAllPlayerMenus_Prefix(out bool __state)
        {
            __state = _allowCloseAllPlayerMenus;
            _allowCloseAllPlayerMenus = true;
        }

        [HarmonyPatch(typeof(GameManager), "CloseAllPlayerMenus")]
        [HarmonyPostfix]
        private static void GameManager_CloseAllPlayerMenus_Postfix(bool __state)
        {
            _allowCloseAllPlayerMenus = __state;
        }

        [HarmonyPatch(typeof(GameManager), "ResumeCore")]
        [HarmonyPrefix]
        private static void GameManager_ResumeCore_Prefix(out bool __state)
        {
            __state = _allowCloseAllPlayerMenus;
            _allowCloseAllPlayerMenus = true;
            _nonHostPauseInputUnlockTime = 0f;
        }

        [HarmonyPatch(typeof(GameManager), "ResumeCore")]
        [HarmonyPostfix]
        private static void GameManager_ResumeCore_Postfix(bool __state)
        {
            _allowCloseAllPlayerMenus = __state;
        }

        [HarmonyPatch(typeof(TrackPlayer), "OpenPlayerMenu")]
        [HarmonyPostfix]
        private static void TrackPlayer_OpenPlayerMenu_Postfix(TrackPlayer __instance)
        {
            if (!HostControlManager.IsEnabled || _isOpeningAllPlayerMenus || __instance?.Player == null)
            {
                return;
            }

            if (!HostControlManager.IsCurrentHost(__instance.Player))
            {
                return;
            }

            _nonHostPauseInputUnlockTime = Time.unscaledTime + 1.0f;

            var gm = UnityEngine.Object.FindFirstObjectByType<GameManager>();
            if (gm?.Players == null)
            {
                return;
            }

            _isOpeningAllPlayerMenus = true;
            try
            {
                foreach (var bp in gm.Players)
                {
                    if (bp is not TrackPlayer other || ReferenceEquals(other, __instance))
                    {
                        continue;
                    }
                    if (other.Player?.Profile == null || other.Player.Profile.IsBot)
                    {
                        continue;
                    }
                    bool canOpen = CanOpenPlayerMenuProp == null || (bool)CanOpenPlayerMenuProp.GetValue(other);
                    if (!other.IsPlayerMenuOpen && canOpen)
                    {
                        other.OpenPlayerMenu();
                    }
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to open synchronized player menus: {ex.Message}");
            }
            finally
            {
                _isOpeningAllPlayerMenus = false;
            }
        }

        [HarmonyPatch(typeof(TrackPlayer), "ClosePlayerMenu")]
        [HarmonyPrefix]
        private static bool TrackPlayer_ClosePlayerMenu_Prefix(TrackPlayer __instance)
        {
            if (!HostControlManager.IsEnabled || _allowCloseAllPlayerMenus || __instance?.Player == null)
            {
                return true;
            }

            // Only the Host can dismiss the synchronized in-game player menus
            if (!HostControlManager.IsCurrentHost(__instance.Player))
            {
                return false;
            }

            return true;
        }

        [HarmonyPatch(typeof(TrackPlayer), "ClosePlayerMenu")]
        [HarmonyPostfix]
        private static void TrackPlayer_ClosePlayerMenu_Postfix(TrackPlayer __instance)
        {
            if (!HostControlManager.IsEnabled || _allowCloseAllPlayerMenus || __instance?.Player == null)
            {
                return;
            }

            if (!HostControlManager.IsCurrentHost(__instance.Player))
            {
                return;
            }

            var gm = UnityEngine.Object.FindFirstObjectByType<GameManager>();
            if (gm != null)
            {
                _allowCloseAllPlayerMenus = true;
                try
                {
                    CloseAllPlayerMenusMethod?.Invoke(gm, null);
                }
                finally
                {
                    _allowCloseAllPlayerMenus = false;
                }
            }
        }

        [HarmonyPatch(typeof(TrackPlayer), "OnMenuInput")]
        [HarmonyPrefix]
        private static bool TrackPlayer_OnMenuInput_Prefix(TrackPlayer __instance)
        {
            if (!HostControlManager.IsEnabled || __instance?.Player == null)
            {
                return true;
            }

            if (IsNonHostInGameplay(__instance.Player) && Time.unscaledTime < _nonHostPauseInputUnlockTime)
            {
                return false;
            }

            return true;
        }
    }
}
