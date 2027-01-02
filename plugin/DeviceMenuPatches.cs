using HarmonyLib;
using YARG.Core.Game;
using YARG.Menu.Main;
using YARG.Menu.Persistent;
using YARG.Menu.ProfileInfo;
using YARG.Menu.ProfileInfo.Overview;
using YARG.Menu.ProfileList;

namespace YargRoomBridge
{
    internal static class DeviceMenuPatches
    {
        [HarmonyPatch(typeof(MainMenu), "OnEnable")]
        [HarmonyPostfix]
        private static void MainMenu_OnEnable_Postfix(MainMenu __instance)
        {
            DeviceMenuManager.RefreshLocalizedTexts(__instance.gameObject);
        }

        [HarmonyPatch(typeof(ProfilesMenu), "OnEnable")]
        [HarmonyPrefix]
        private static void ProfilesMenu_OnEnable_Prefix(ProfilesMenu __instance)
        {
            DeviceMenuManager.OnProfilesMenuEnablePrefix(__instance);
        }

        [HarmonyPatch(typeof(ProfilesMenu), "OnEnable")]
        [HarmonyPostfix]
        private static void ProfilesMenu_OnEnable_Postfix(ProfilesMenu __instance)
        {
            DeviceMenuManager.OnProfilesMenuEnablePostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfilesMenu), "OnDisable")]
        [HarmonyPostfix]
        private static void ProfilesMenu_OnDisable_Postfix(ProfilesMenu __instance)
        {
            DeviceMenuManager.OnProfilesMenuDisablePostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfilesMenu), nameof(ProfilesMenu.RefreshProfileList))]
        [HarmonyPostfix]
        private static void ProfilesMenu_RefreshProfileList_Postfix(ProfilesMenu __instance)
        {
            DeviceMenuManager.OnProfilesMenuRefreshPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfilesMenu), nameof(ProfilesMenu.AddProfile))]
        [HarmonyPrefix]
        private static bool ProfilesMenu_AddProfile_Prefix(ProfilesMenu __instance)
        {
            return DeviceMenuManager.HandleAddDevicePrefix(__instance);
        }

        [HarmonyPatch(typeof(ProfileView), nameof(ProfileView.UpdateDisplay))]
        [HarmonyPostfix]
        private static void ProfileView_UpdateDisplay_Postfix(ProfileView __instance, YargProfile profile)
        {
            DeviceMenuManager.UpdateProfileViewDisplay(__instance, profile);
        }

        [HarmonyPatch(typeof(ProfileCenterPane), nameof(ProfileCenterPane.UpdateCenterPane))]
        [HarmonyPrefix]
        private static void ProfileCenterPane_UpdateCenterPane_Prefix()
        {
            DeviceMenuManager.OnCenterPaneUpdatedPrefix();
        }

        [HarmonyPatch(typeof(ProfileCenterPane), nameof(ProfileCenterPane.UpdateCenterPane))]
        [HarmonyPostfix]
        private static void ProfileCenterPane_UpdateCenterPane_Postfix(ProfileCenterPane __instance, YargProfile profile)
        {
            DeviceMenuManager.OnCenterPaneUpdatedPostfix(__instance, profile);
        }

        [HarmonyPatch(typeof(ProfileCenterPane), "EnableSettingsForGameMode")]
        [HarmonyPostfix]
        private static void ProfileCenterPane_EnableSettingsForGameMode_Postfix(ProfileCenterPane __instance)
        {
            DeviceMenuManager.OnCenterPaneEnableSettingsPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileCenterPane), nameof(ProfileCenterPane.SetNameEditMode))]
        [HarmonyPostfix]
        private static void ProfileCenterPane_SetNameEditMode_Postfix(ProfileCenterPane __instance, bool editing)
        {
            DeviceMenuManager.OnCenterPaneNameEditModePostfix(__instance, editing);
        }

        [HarmonyPatch(typeof(ProfileCenterPane), nameof(ProfileCenterPane.ChangeGameMode))]
        [HarmonyPostfix]
        private static void ProfileCenterPane_ChangeGameMode_Postfix(ProfileCenterPane __instance)
        {
            DeviceMenuManager.OnCenterPaneGameModeChangedPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileCenterPane), nameof(ProfileCenterPane.ChangeInputCalibration))]
        [HarmonyPostfix]
        private static void ProfileCenterPane_ChangeInputCalibration_Postfix(ProfileCenterPane __instance)
        {
            DeviceMenuManager.OnCenterPaneCalibrationChangedPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileInfoMenu), "OnEnable")]
        [HarmonyPostfix]
        private static void ProfileInfoMenu_OnEnable_Postfix(ProfileInfoMenu __instance)
        {
            DeviceMenuManager.RefreshLocalizedTexts(__instance.gameObject);
        }

        [HarmonyPatch(typeof(OverviewTab), "OnEnable")]
        [HarmonyPostfix]
        private static void OverviewTab_OnEnable_Postfix(OverviewTab __instance)
        {
            DeviceMenuManager.OnOverviewTabEnablePostfix(__instance);
        }

        [HarmonyPatch(typeof(ActivePlayerList), nameof(ActivePlayerList.UpdatePlayerList))]
        [HarmonyPostfix]
        private static void ActivePlayerList_UpdatePlayerList_Postfix(ActivePlayerList __instance)
        {
            DeviceMenuManager.UpdateActivePlayerListEmptyText(__instance);
        }

        [HarmonyPatch(typeof(ToastManager), "ShowToast")]
        [HarmonyPrefix]
        private static void ToastManager_ShowToast_Prefix()
        {
            PartyOverlayManager.ApplyCompactBottomToastLayout();
        }

        [HarmonyPatch(typeof(Toast), nameof(Toast.Initialize))]
        [HarmonyPostfix]
        private static void Toast_Initialize_Postfix(Toast __instance)
        {
            PartyOverlayManager.StyleNativeToast(__instance);
        }
    }
}
