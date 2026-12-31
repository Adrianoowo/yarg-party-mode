using HarmonyLib;
using YARG.Core.Input;
using YARG.Gameplay;
using YARG.Gameplay.Player;
using YARG.Menu.Main;
using YARG.Menu.Navigation;
using YARG.Menu.ScoreScreen;
using YARG.Player;
using YARG.Scores;

namespace YargRoomBridge
{
    internal static class DemoModePatches
    {
        [HarmonyPatch(typeof(MainMenu), nameof(MainMenu.Credits))]
        [HarmonyPrefix]
        private static bool MainMenu_Credits_Prefix()
        {
            DemoModeManager.StartManualDemo();
            return false;
        }

        [HarmonyPatch(typeof(Navigator), "ProcessInput")]
        [HarmonyPrefix]
        [HarmonyPriority(Priority.First)]
        private static bool Navigator_ProcessInput_Prefix(YargPlayer player, ref GameInput input)
        {
            return !DemoModeManager.HandleMenuInput(player, ref input);
        }

        [HarmonyPatch(typeof(BasePlayer), "OnGameInput")]
        [HarmonyPrefix]
        private static bool BasePlayer_OnGameInput_Prefix(BasePlayer __instance, ref GameInput input)
        {
            return !DemoModeManager.HandleGameplayInput(__instance?.Player, ref input);
        }

        [HarmonyPatch(typeof(GameManager), "EndSong")]
        [HarmonyPrefix]
        private static bool GameManager_EndSong_Prefix(ref bool __result)
        {
            if (!DemoModeManager.IsActive)
            {
                return true;
            }

            DemoModeManager.OnGameManagerEndSong();
            __result = false;
            return false;
        }

        [HarmonyPatch(typeof(GameManager), nameof(GameManager.SetPaused))]
        [HarmonyPrefix]
        private static bool GameManager_SetPaused_Prefix(bool paused)
        {
            if (DemoModeManager.IsActive && paused)
            {
                return false;
            }
            return true;
        }

        [HarmonyPatch(typeof(GameManager), nameof(GameManager.Pause))]
        [HarmonyPrefix]
        private static bool GameManager_Pause_Prefix()
        {
            if (DemoModeManager.IsActive)
            {
                return false;
            }
            return true;
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.RecordScore))]
        [HarmonyPrefix]
        [HarmonyPriority(Priority.First)]
        private static bool ScoreContainer_RecordScore_Prefix()
        {
            return !DemoModeManager.IsActive;
        }

        [HarmonyPatch(typeof(ScoreScreenMenu), "OnEnable")]
        [HarmonyPrefix]
        private static bool ScoreScreenMenu_OnEnable_Prefix()
        {
            if (!DemoModeManager.IsActive)
            {
                return true;
            }

            DemoModeManager.OnScoreScreenEnteredUnexpectedly();
            return false;
        }
    }
}
