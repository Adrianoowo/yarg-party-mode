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

        [HarmonyPatch(typeof(ProfileListMenu), "OnEnable")]
        [HarmonyPrefix]
        private static void ProfileListMenu_OnEnable_Prefix(ProfileListMenu __instance)
        {
            DeviceMenuManager.OnProfileListEnablePrefix(__instance);
        }

        [HarmonyPatch(typeof(ProfileListMenu), "OnEnable")]
        [HarmonyPostfix]
        private static void ProfileListMenu_OnEnable_Postfix(ProfileListMenu __instance)
        {
            DeviceMenuManager.OnProfileListEnablePostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileListMenu), "OnDisable")]
        [HarmonyPostfix]
        private static void ProfileListMenu_OnDisable_Postfix(ProfileListMenu __instance)
        {
            DeviceMenuManager.OnProfileListDisablePostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileListMenu), nameof(ProfileListMenu.RefreshList))]
        [HarmonyPostfix]
        private static void ProfileListMenu_RefreshList_Postfix(ProfileListMenu __instance)
        {
            DeviceMenuManager.OnProfileListRefreshPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileListMenu), nameof(ProfileListMenu.AddProfile))]
        [HarmonyPrefix]
        private static bool ProfileListMenu_AddProfile_Prefix(ProfileListMenu __instance)
        {
            return DeviceMenuManager.HandleAddDevicePrefix(__instance);
        }

        [HarmonyPatch(typeof(ProfileView), nameof(ProfileView.UpdateDisplay))]
        [HarmonyPostfix]
        private static void ProfileView_UpdateDisplay_Postfix(ProfileView __instance, YargProfile profile)
        {
            DeviceMenuManager.UpdateProfileViewDisplay(__instance, profile);
        }

        [HarmonyPatch(typeof(ProfileSidebar), nameof(ProfileSidebar.UpdateSidebar))]
        [HarmonyPrefix]
        private static void ProfileSidebar_UpdateSidebar_Prefix()
        {
            DeviceMenuManager.OnSidebarUpdatedPrefix();
        }

        [HarmonyPatch(typeof(ProfileSidebar), nameof(ProfileSidebar.UpdateSidebar))]
        [HarmonyPostfix]
        private static void ProfileSidebar_UpdateSidebar_Postfix(ProfileSidebar __instance, YargProfile profile)
        {
            DeviceMenuManager.OnSidebarUpdatedPostfix(__instance, profile);
        }

        [HarmonyPatch(typeof(ProfileSidebar), "EnableSettingsForGameMode")]
        [HarmonyPostfix]
        private static void ProfileSidebar_EnableSettingsForGameMode_Postfix(ProfileSidebar __instance)
        {
            DeviceMenuManager.OnSidebarEnableSettingsPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileSidebar), nameof(ProfileSidebar.SetNameEditMode))]
        [HarmonyPostfix]
        private static void ProfileSidebar_SetNameEditMode_Postfix(ProfileSidebar __instance, bool editing)
        {
            DeviceMenuManager.OnSidebarNameEditModePostfix(__instance, editing);
        }

        [HarmonyPatch(typeof(ProfileSidebar), nameof(ProfileSidebar.ChangeGameMode))]
        [HarmonyPostfix]
        private static void ProfileSidebar_ChangeGameMode_Postfix(ProfileSidebar __instance)
        {
            DeviceMenuManager.OnSidebarGameModeChangedPostfix(__instance);
        }

        [HarmonyPatch(typeof(ProfileSidebar), nameof(ProfileSidebar.ChangeInputCalibration))]
        [HarmonyPostfix]
        private static void ProfileSidebar_ChangeInputCalibration_Postfix(ProfileSidebar __instance)
        {
            DeviceMenuManager.OnSidebarCalibrationChangedPostfix(__instance);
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
