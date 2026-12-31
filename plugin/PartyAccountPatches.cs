using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using TMPro;
using UnityEngine;
using UnityEngine.Events;
using YARG;
using YARG.Core;
using YARG.Core.Game;
using YARG.Core.Song;
using YARG.Gameplay.HUD;
using YARG.Helpers.Extensions;
using YARG.Localization;
using YARG.Menu.DifficultySelect;
using YARG.Menu.Navigation;
using YARG.Menu.Persistent;
using YARG.Menu.ScoreScreen;
using YARG.Player;
using YARG.Scores;

namespace YargRoomBridge
{
    internal static class PartyAccountPatches
    {
        private const int AccountPickerStateValue = 99;

        private static readonly Type DsmType = typeof(DifficultySelectMenu);
        private static readonly Type DsmStateType = DsmType.GetNestedType("State", BindingFlags.NonPublic | BindingFlags.Public);

        private static readonly PropertyInfo DsmCurrentPlayerProp =
            DsmType.GetProperty("CurrentPlayer", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        private static readonly FieldInfo DsmContainerField =
            DsmType.GetField("_container", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmNavGroupField =
            DsmType.GetField("_navGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmTextField =
            DsmType.GetField("_text", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmPlayerIndexField =
            DsmType.GetField("_playerIndex", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmVocalModIndexField =
            DsmType.GetField("_vocalModifierSelectIndex", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmLastMenuStateField =
            DsmType.GetField("_lastMenuState", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmMenuStateField =
            DsmType.GetField("_menuState", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmPossibleInstrumentsField =
            DsmType.GetField("_possibleInstruments", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmPossibleDifficultiesField =
            DsmType.GetField("_possibleDifficulties", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmSongListField =
            DsmType.GetField("_songList", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmPossibleModifiersField =
            DsmType.GetField("_possibleModifiers", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmExcusableModifiersField =
            DsmType.GetField("_excusableModifiers", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmMaxHarmonyIndexField =
            DsmType.GetField("_maxHarmonyIndex", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmGreenPrefabField =
            DsmType.GetField("_difficultyGreenPrefab", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DsmSmallRedPrefabField =
            DsmType.GetField("_difficultyItemSmallRedPrefab", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly MethodInfo DsmShowWarningMethod =
            DsmType.GetMethod("ShowWarning", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmLocalizeHeaderMethod =
            DsmType.GetMethod("LocalizeHeader", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmChangePlayerMethod =
            DsmType.GetMethod("ChangePlayer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmUpdateForPlayerMethod =
            DsmType.GetMethod("UpdateForPlayer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmUpdatePossibleDifficultiesMethod =
            DsmType.GetMethod("UpdatePossibleDifficulties", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmHasPlayableDifficultyMethod =
            DsmType.GetMethod("HasPlayableDifficulty", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo DsmCreateItem5Method =
            DsmType.GetMethod("CreateItem", BindingFlags.Instance | BindingFlags.NonPublic, null,
                new[] { typeof(string), typeof(string), typeof(bool), typeof(DifficultyItem), typeof(UnityAction) }, null);
        private static readonly MethodInfo DsmCreateItem4PrefabMethod =
            DsmType.GetMethod("CreateItem", BindingFlags.Instance | BindingFlags.NonPublic, null,
                new[] { typeof(string), typeof(bool), typeof(DifficultyItem), typeof(UnityAction) }, null);
        private static readonly MethodInfo DsmCreateItem4StringMethod =
            DsmType.GetMethod("CreateItem", BindingFlags.Instance | BindingFlags.NonPublic, null,
                new[] { typeof(string), typeof(string), typeof(bool), typeof(UnityAction) }, null);
        private static readonly MethodInfo DsmCreateItem3Method =
            DsmType.GetMethod("CreateItem", BindingFlags.Instance | BindingFlags.NonPublic, null,
                new[] { typeof(string), typeof(bool), typeof(UnityAction) }, null);

        private static readonly FieldInfo PndPlayerNameField =
            typeof(PlayerNameDisplay).GetField("_playerName", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo SsmScoreCardsField =
            typeof(ScoreScreenMenu).GetField("_scoreCards", BindingFlags.Instance | BindingFlags.NonPublic);

        private static bool _selectLeftyFlipNextRender;

        public static bool IsDifficultySelectOpen()
        {
            try
            {
                var menu = UnityEngine.Object.FindFirstObjectByType<DifficultySelectMenu>(FindObjectsInactive.Exclude);
                return menu != null && menu.gameObject.activeInHierarchy;
            }
            catch
            {
                return false;
            }
        }

        public static bool IsAccountPickerOpen()
        {
            try
            {
                var menu = UnityEngine.Object.FindFirstObjectByType<DifficultySelectMenu>(FindObjectsInactive.Exclude);
                return menu != null && menu.gameObject.activeInHierarchy && GetStateInt(menu, DsmMenuStateField) == AccountPickerStateValue;
            }
            catch
            {
                return false;
            }
        }

        public static void RefreshActiveDifficultySelectIfOpen(bool recomputeDifficulties = false)
        {
            try
            {
                if (!PartySettingsManager.AccountsModeEnabled)
                {
                    return;
                }

                var menu = UnityEngine.Object.FindFirstObjectByType<DifficultySelectMenu>(FindObjectsInactive.Exclude);
                if (menu == null || !menu.gameObject.activeInHierarchy)
                {
                    return;
                }

                var player = DsmCurrentPlayerProp?.GetValue(menu) as YargPlayer;
                if (player?.Profile == null || player.Profile.IsBot)
                {
                    return;
                }

                if (recomputeDifficulties && GetStateInt(menu, DsmMenuStateField) != AccountPickerStateValue)
                {
                    DsmUpdatePossibleDifficultiesMethod?.Invoke(menu, null);
                }

                DsmUpdateForPlayerMethod?.Invoke(menu, null);
            }
            catch
            {
            }
        }

        private static int GetStateInt(DifficultySelectMenu menu, FieldInfo field)
        {
            if (field == null) return 0;
            return Convert.ToInt32(field.GetValue(menu));
        }

        private static void SetStateInt(DifficultySelectMenu menu, FieldInfo field, int stateValue)
        {
            if (field == null || DsmStateType == null) return;
            field.SetValue(menu, Enum.ToObject(DsmStateType, stateValue));
        }

        private static string LocalizeHeader(DifficultySelectMenu menu, string key)
        {
            try
            {
                return DsmLocalizeHeaderMethod?.Invoke(menu, new object[] { key }) as string ?? key;
            }
            catch
            {
                return key;
            }
        }

        private static void ShowWarning(DifficultySelectMenu menu, string msg)
        {
            DsmShowWarningMethod?.Invoke(menu, new object[] { msg });
        }

        private static void CreateItem(DifficultySelectMenu menu, string header, string body, bool selected, UnityAction action)
        {
            DsmCreateItem4StringMethod?.Invoke(menu, new object[] { header, body, selected, action });
        }

        private static void CreateItem(DifficultySelectMenu menu, string body, bool selected, DifficultyItem prefab, UnityAction action)
        {
            DsmCreateItem4PrefabMethod?.Invoke(menu, new object[] { body, selected, prefab, action });
        }

        private static void CreateItem(DifficultySelectMenu menu, string body, bool selected, UnityAction action)
        {
            DsmCreateItem3Method?.Invoke(menu, new object[] { body, selected, action });
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "OnEnable")]
        [HarmonyPrefix]
        private static void DifficultySelectMenu_OnEnable_Prefix()
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return;
            }

            PartyAccountManager.TriggerBackgroundRefresh();
            foreach (var player in PlayerContainer.Players)
            {
                if (player?.Profile == null || player.Profile.IsBot) continue;
                PartyAccountManager.EnsureSlotInitialized(player);
            }
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "UpdateForPlayer")]
        [HarmonyPrefix]
        private static bool DifficultySelectMenu_UpdateForPlayer_Prefix(DifficultySelectMenu __instance)
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return true;
            }

            var player = DsmCurrentPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return true;
            }

            if (GetStateInt(__instance, DsmMenuStateField) != AccountPickerStateValue)
            {
                return true;
            }

            var text = DsmTextField?.GetValue(__instance) as TextMeshProUGUI;
            var navGroup = DsmNavGroupField?.GetValue(__instance) as NavigationGroup;
            var container = DsmContainerField?.GetValue(__instance) as Transform;
            if (navGroup == null || container == null)
            {
                SetStateInt(__instance, DsmMenuStateField, 0);
                return true;
            }

            if (text != null)
            {
                string sprite = GameModeExtensions.ToResourceName(player.Profile.GameMode);
                text.text = $"<sprite name=\"{sprite}\"> {PartyAccountManager.GetSlotBaselineName(player)} - Select Player";
            }

            navGroup.ClearNavigatables();
            for (int i = container.childCount - 1; i >= 0; i--)
            {
                UnityEngine.Object.Destroy(container.GetChild(i).gameObject);
            }

            try { StatsManager.Instance?.UpdateActivePlayers(); } catch { }

            var assigned = PartyAccountManager.GetAssignedAccount(player);

            // Guest is ALWAYS first in the list
            CreateItem(__instance, "Guest", assigned == null, () =>
            {
                PartyAccountManager.AssignAccountToSlot(player, null);
                _selectLeftyFlipNextRender = false;
                DsmChangePlayerMethod?.Invoke(__instance, new object[] { 0 });
            });

            var pickerFont = text != null ? text.font : TMP_Settings.defaultFontAsset;
            foreach (var acct in PartyAccountManager.GetAccountsSortedForPicker())
            {
                bool isCurrent = assigned != null && assigned.Id == acct.Id;
                string dot = PartyAccountManager.FormatStatusDot(acct, pickerFont);
                string label = isCurrent ? $"{dot}{acct.DisplayName}  [Current]" : $"{dot}{acct.DisplayName}";

                var captured = acct;
                CreateItem(__instance, label, isCurrent, () =>
                {
                    PartyAccountManager.AssignAccountToSlot(player, captured);
                    _selectLeftyFlipNextRender = false;
                    DsmChangePlayerMethod?.Invoke(__instance, new object[] { 0 });
                });
            }

            SetStateInt(__instance, DsmLastMenuStateField, AccountPickerStateValue);
            return false;
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "UpdateForPlayer")]
        [HarmonyPostfix]
        private static void DifficultySelectMenu_UpdateForPlayer_Postfix(DifficultySelectMenu __instance)
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return;
            }

            var player = DsmCurrentPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            if (GetStateInt(__instance, DsmMenuStateField) == AccountPickerStateValue)
            {
                return;
            }

            var text = DsmTextField?.GetValue(__instance) as TextMeshProUGUI;
            if (text != null)
            {
                string sprite = GameModeExtensions.ToResourceName(player.Profile.GameMode);
                text.text = $"<sprite name=\"{sprite}\"> {PartyAccountManager.GetSlotBaselineName(player)} - {PartyAccountManager.GetDisplayName(player)}";
            }
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "CreateMainMenu")]
        [HarmonyPrefix]
        private static bool DifficultySelectMenu_CreateMainMenu_Prefix(DifficultySelectMenu __instance)
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return true;
            }

            var player = DsmCurrentPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return true;
            }

            PartyAccountManager.EnsureSlotInitialized(player);
            var profile = player.Profile;
            var assigned = PartyAccountManager.GetAssignedAccount(player);
            bool isGuest = assigned == null;
            string displayName = isGuest ? "Guest" : assigned.DisplayName;

            var possibleInstruments = DsmPossibleInstrumentsField?.GetValue(__instance) as List<Instrument> ?? new List<Instrument>();
            var possibleModifiers = DsmPossibleModifiersField?.GetValue(__instance) as List<Modifier> ?? new List<Modifier>();
            var excusableModifiers = DsmExcusableModifiersField != null ? (Modifier)DsmExcusableModifiersField.GetValue(__instance) : Modifier.None;
            int maxHarmonyIndex = DsmMaxHarmonyIndexField != null ? (int)DsmMaxHarmonyIndexField.GetValue(__instance) : 1;
            int lastState = GetStateInt(__instance, DsmLastMenuStateField);
            int playerIndex = DsmPlayerIndexField != null ? (int)DsmPlayerIndexField.GetValue(__instance) : 0;
            int vocalModIndex = DsmVocalModIndexField != null ? (int)DsmVocalModIndexField.GetValue(__instance) : -1;
            var greenPrefab = DsmGreenPrefabField?.GetValue(__instance) as DifficultyItem;
            var smallRedPrefab = DsmSmallRedPrefabField?.GetValue(__instance) as DifficultyItem;

            // Warnings
            if (player.IsMissingMicrophone)
            {
                ShowWarning(__instance, Localize.Key("Menu.DifficultySelect.WarningVocalistNoMicrophone"));
            }
            else if (player.IsMissingInputDevice)
            {
                ShowWarning(__instance, Localize.Key("Menu.DifficultySelect.WarningPlayerNoInputDevice"));
            }
            else
            {
                ShowWarning(__instance, null);
            }

            bool selectPlayerItem = lastState == AccountPickerStateValue;
            bool selectReadyItem = (lastState == 0 || selectPlayerItem) && !_selectLeftyFlipNextRender;
            bool selectLeftyItem = _selectLeftyFlipNextRender;
            _selectLeftyFlipNextRender = false;

            // PLAYER hot-swap button right above Ready
            CreateItem(__instance, "PLAYER", displayName, false, () =>
            {
                SetStateInt(__instance, DsmMenuStateField, AccountPickerStateValue);
                DsmUpdateForPlayerMethod?.Invoke(__instance, null);
            });

            if (possibleInstruments.Count > 0)
            {
                CreateItem(__instance, LocalizeHeader(__instance, "Ready"), selectReadyItem, greenPrefab, () =>
                {
                    if (profile.GameMode == GameMode.Vocals && vocalModIndex == -1)
                    {
                        DsmVocalModIndexField?.SetValue(__instance, playerIndex);
                    }
                    DsmChangePlayerMethod?.Invoke(__instance, new object[] { 1 });
                });

                if (!isGuest || possibleInstruments.Count > 1)
                {
                    CreateItem(__instance, LocalizeHeader(__instance, "Instrument"), Localize.ToLocalizedName(profile.CurrentInstrument), lastState == 1, () =>
                    {
                        SetStateInt(__instance, DsmMenuStateField, 1);
                        DsmUpdateForPlayerMethod?.Invoke(__instance, null);
                    });
                }

                CreateItem(__instance, LocalizeHeader(__instance, "Difficulty"), Localize.ToLocalizedName(profile.CurrentDifficulty), lastState == 2, () =>
                {
                    SetStateInt(__instance, DsmMenuStateField, 2);
                    DsmUpdateForPlayerMethod?.Invoke(__instance, null);
                });

                if (profile.CurrentInstrument == Instrument.Harmony && maxHarmonyIndex > 1)
                {
                    CreateItem(__instance, LocalizeHeader(__instance, "Harmony"), $"Part {profile.HarmonyIndex + 1}", lastState == 4, () =>
                    {
                        SetStateInt(__instance, DsmMenuStateField, 4);
                        DsmUpdateForPlayerMethod?.Invoke(__instance, null);
                    });
                }

                if (isGuest)
                {
                    bool flipOn = PartyAccountManager.GetGuestLeftyFlip(player);
                    CreateItem(__instance, "LEFTY FLIP", flipOn ? "On" : "Off", selectLeftyItem, () =>
                    {
                        PartyAccountManager.ToggleGuestLeftyFlip(player);
                        _selectLeftyFlipNextRender = true;
                        DsmUpdateForPlayerMethod?.Invoke(__instance, null);
                    });
                }
                else if (profile.GameMode != GameMode.Vocals || vocalModIndex == -1 || vocalModIndex == playerIndex)
                {
                    string modBody = "";
                    if ((profile.CurrentModifiers & ~excusableModifiers) == Modifier.None)
                    {
                        modBody = Localize.ToLocalizedName(Modifier.None);
                    }
                    else
                    {
                        foreach (var m in possibleModifiers)
                        {
                            if (profile.IsModifierActive(m))
                            {
                                modBody += Localize.ToLocalizedName(m) + "\n";
                            }
                        }
                        modBody = modBody.Trim();
                    }

                    CreateItem(__instance, LocalizeHeader(__instance, "Modifiers"), modBody, lastState == 3, () =>
                    {
                        SetStateInt(__instance, DsmMenuStateField, 3);
                        DsmUpdateForPlayerMethod?.Invoke(__instance, null);
                    });
                }
            }

            if (PlayerContainer.Players.Count > 1)
            {
                CreateItem(__instance, LocalizeHeader(__instance, "SitOut"), possibleInstruments.Count == 0, smallRedPrefab, () =>
                {
                    if (vocalModIndex == playerIndex)
                    {
                        DsmVocalModIndexField?.SetValue(__instance, -1);
                    }
                    player.SittingOut = true;
                    DsmChangePlayerMethod?.Invoke(__instance, new object[] { 1 });
                });
            }

            CreateItem(__instance, LocalizeHeader(__instance, "Disconnect"), possibleInstruments.Count == 0 && PlayerContainer.Players.Count <= 1, smallRedPrefab, () =>
            {
                if (vocalModIndex == playerIndex)
                {
                    DsmVocalModIndexField?.SetValue(__instance, -1);
                }
                PlayerContainer.DisposePlayer(player);
                DsmChangePlayerMethod?.Invoke(__instance, new object[] { 0 });
            });

            return false;
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "UpdatePossibleDifficulties")]
        [HarmonyPostfix]
        private static void DifficultySelectMenu_UpdatePossibleDifficulties_Postfix(DifficultySelectMenu __instance)
        {
            var player = DsmCurrentPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null)
            {
                return;
            }

            var possibleDifficulties = DsmPossibleDifficultiesField?.GetValue(__instance) as List<Difficulty>;
            if (possibleDifficulties == null || possibleDifficulties.Count == 0)
            {
                return;
            }

            var resolved = PartyAccountManager.ResolveClosestDifficulty(player.Profile.DifficultyFallback, possibleDifficulties);
            if (player.Profile.CurrentDifficulty != resolved)
            {
                player.Profile.CurrentDifficulty = resolved;
            }
        }

        [HarmonyPatch(typeof(DifficultySelectMenu), "ChangePlayer")]
        [HarmonyPrefix]
        private static void DifficultySelectMenu_ChangePlayer_Prefix(DifficultySelectMenu __instance, int add)
        {
            if (DsmHasPlayableDifficultyMethod == null)
            {
                return;
            }

            int playerIndex = DsmPlayerIndexField != null ? (int)DsmPlayerIndexField.GetValue(__instance) : 0;
            if (playerIndex + add < PlayerContainer.Players.Count)
            {
                return;
            }

            var songs = DsmSongListField?.GetValue(__instance) as List<SongEntry>;
            if (songs == null || songs.Count == 0)
            {
                if (GlobalVariables.State.ShowSongs != null && GlobalVariables.State.ShowSongs.Count > 0)
                {
                    songs = GlobalVariables.State.ShowSongs;
                }
                else if (GlobalVariables.State.CurrentSong != null)
                {
                    songs = new List<SongEntry> { GlobalVariables.State.CurrentSong };
                }
            }

            if (songs == null || songs.Count == 0)
            {
                return;
            }

            Difficulty[] standardDiffs =
            {
                Difficulty.Beginner,
                Difficulty.Easy,
                Difficulty.Medium,
                Difficulty.Hard,
                Difficulty.Expert
            };

            foreach (var p in PlayerContainer.Players)
            {
                if (p == null || p.SittingOut || p.Profile == null) continue;

                var available = new List<Difficulty>();
                for (int i = 0; i < standardDiffs.Length; i++)
                {
                    var d = standardDiffs[i];
                    bool playableInAll = true;
                    for (int s = 0; s < songs.Count; s++)
                    {
                        var song = songs[s];
                        if (song == null) continue;
                        object[] args = { song, p.Profile.CurrentInstrument, d };
                        bool ok = (bool)DsmHasPlayableDifficultyMethod.Invoke(__instance, args);
                        if (!ok)
                        {
                            playableInAll = false;
                            break;
                        }
                    }

                    if (playableInAll)
                    {
                        available.Add(d);
                    }
                }

                if (available.Count > 0 && !available.Contains(p.Profile.CurrentDifficulty))
                {
                    var clamped = PartyAccountManager.ResolveClosestDifficulty(p.Profile.CurrentDifficulty, available);
                    YargRoomBridgePlugin.Log?.LogWarning(
                        $"Clamping unavailable difficulty {p.Profile.CurrentDifficulty} -> {clamped} for {p.Profile.Name} ({p.Profile.CurrentInstrument})");
                    p.Profile.CurrentDifficulty = clamped;
                }
            }
        }

        [HarmonyPatch(typeof(PlayerNameDisplay), nameof(PlayerNameDisplay.ShowPlayer), new[] { typeof(YargPlayer) })]
        [HarmonyPostfix]
        private static void PlayerNameDisplay_ShowPlayer_Postfix(PlayerNameDisplay __instance, YargPlayer player)
        {
            if (!PartySettingsManager.AccountsModeEnabled || player?.Profile == null)
            {
                return;
            }

            if (PndPlayerNameField?.GetValue(__instance) is TextMeshProUGUI tmp && tmp != null)
            {
                tmp.text = PartyAccountManager.GetDisplayName(player);
            }
        }

        [HarmonyPatch(typeof(ScoreScreenMenu), "CreateScoreCards")]
        [HarmonyPostfix]
        private static void ScoreScreenMenu_CreateScoreCards_Postfix(ScoreScreenMenu __instance)
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return;
            }

            if (SsmScoreCardsField?.GetValue(__instance) is not IList cards)
            {
                return;
            }

            foreach (var card in cards)
            {
                if (card == null) continue;
                try
                {
                    var cardType = card.GetType();
                    var playerProp = cardType.GetProperty("Player", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                    var player = playerProp?.GetValue(card) as YargPlayer;
                    if (player?.Profile == null) continue;

                    FieldInfo nameField = null;
                    var t = cardType;
                    while (t != null && nameField == null)
                    {
                        nameField = t.GetField("_playerName", BindingFlags.Instance | BindingFlags.NonPublic);
                        t = t.BaseType;
                    }

                    if (nameField?.GetValue(card) is TextMeshProUGUI tmp && tmp != null)
                    {
                        tmp.text = PartyAccountManager.GetDisplayName(player);
                    }
                }
                catch
                {
                }
            }
        }

        [HarmonyPatch(typeof(PlayerContainer), nameof(PlayerContainer.SaveProfiles))]
        [HarmonyPrefix]
        private static void PlayerContainer_SaveProfiles_Prefix()
        {
            DemoModeManager.RestorePlayersForSave();
            PartyAccountManager.RestoreBaselinesForSave();
        }

        [HarmonyPatch(typeof(PlayerContainer), nameof(PlayerContainer.SaveProfiles))]
        [HarmonyPostfix]
        private static void PlayerContainer_SaveProfiles_Postfix()
        {
            PartyAccountManager.ReapplyOverlaysAfterSave();
            DemoModeManager.ReapplyDemoStateAfterSave();
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.RecordScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_RecordScore_Prefix(GameRecord gameRecord, List<PlayerScoreRecord> playerEntries)
        {
            PartyAccountManager.HandleRecordScore(gameRecord, playerEntries);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetHighScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetHighScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetPreferredHighScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetPreferredHighScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetBestPercentageScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetBestPercentageScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }
    }
}
