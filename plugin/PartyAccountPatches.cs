using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using HarmonyLib;
using TMPro;
using UnityEngine;
using YARG;
using YARG.Core;
using YARG.Core.Game;
using YARG.Core.Song;
using YARG.Gameplay.HUD;
using YARG.Menu;
using YARG.Menu.DifficultySelect;
using YARG.Menu.Overshell;
using YARG.Menu.ScoreScreen;
using YARG.Player;
using YARG.Scores;

namespace YargRoomBridge
{
    internal static class PartyAccountPatches
    {
        private const int AccountPickerScreenId = 99;
        private static readonly object PlayerRowKeyToken = new object();

        private enum PartyRowAction
        {
            OpenAccountPicker,
            SelectAccount,
            CancelAccountPicker
        }

        private sealed class PartyRowTag
        {
            public PartyRowAction Action;
            public PartyAccount Account;
        }

        private static readonly ConditionalWeakTable<object, PartyRowTag> RowTags =
            new ConditionalWeakTable<object, PartyRowTag>();

        // Internal YARG.Menu.Overshell reflection handles
        private static readonly Type ScreenIdType = AccessTools.TypeByName("YARG.Menu.Overshell.ScreenId");
        private static readonly Type RowIdType = AccessTools.TypeByName("YARG.Menu.Overshell.RowId");
        private static readonly Type RowKeyType = AccessTools.TypeByName("YARG.Menu.Overshell.RowKey");
        private static readonly Type RowPickType = AccessTools.TypeByName("YARG.Menu.Overshell.RowPick");
        private static readonly Type RowPickKindType = AccessTools.TypeByName("YARG.Menu.Overshell.RowPickKind");
        private static readonly Type ProfileSettingType = AccessTools.TypeByName("YARG.Menu.Overshell.ProfileSetting");
        private static readonly Type ShownRowType = AccessTools.TypeByName("YARG.Menu.Overshell.ShownRow");
        private static readonly Type ShownHeaderType = AccessTools.TypeByName("YARG.Menu.Overshell.ShownHeader");
        private static readonly Type ShownScreenType = AccessTools.TypeByName("YARG.Menu.Overshell.ShownScreen");
        private static readonly Type CardType = AccessTools.TypeByName("YARG.Menu.Overshell.Card");
        private static readonly Type CardOptionsType = AccessTools.TypeByName("YARG.Menu.Overshell.CardOptions");
        private static readonly Type CardViewType = AccessTools.TypeByName("YARG.Menu.Overshell.CardView");
        private static readonly Type RowViewType = AccessTools.TypeByName("YARG.Menu.Overshell.RowView");
        private static readonly Type BandType = AccessTools.TypeByName("YARG.Menu.Overshell.Band");
        private static readonly Type SeatingType = AccessTools.TypeByName("YARG.Menu.Overshell.Seating");
        private static readonly Type ScreenRowsType = AccessTools.TypeByName("YARG.Menu.Overshell.ScreenRows");
        private static readonly Type OptionRulesType = AccessTools.TypeByName("YARG.Menu.Overshell.OptionRules");
        private static readonly Type SongChoiceType = AccessTools.TypeByName("YARG.Menu.Overshell.SongChoice");

        private static readonly FieldInfo OvershellBandField =
            typeof(OvershellStrip).GetField("_band", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly PropertyInfo BandSeatingProp =
            BandType?.GetProperty("Seating", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo BandRulesProp =
            BandType?.GetProperty("Rules", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo BandIsEverywhereProp =
            BandType?.GetProperty("IsEverywhere", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo BandIsOpenProp =
            BandType?.GetProperty("IsOpen", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo BandSongsProp =
            BandType?.GetProperty("Songs", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo SongChoiceSongsProp =
            SongChoiceType?.GetProperty("Songs", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo SeatingCardsProp =
            SeatingType?.GetProperty("CardsInSeatOrder", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly PropertyInfo CardPlayerProp =
            CardType?.GetProperty("Player", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardBandProp =
            CardType?.GetProperty("Band", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardScreenProp =
            CardType?.GetProperty("Screen", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardIsCollapsedProp =
            CardType?.GetProperty("IsCollapsed", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardIsJoiningProp =
            CardType?.GetProperty("IsJoining", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardIsExpandedProp =
            CardType?.GetProperty("IsExpanded", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardIsReadyProp =
            CardType?.GetProperty("IsReady", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly MethodInfo CardShowScreenMethod =
            CardType?.GetMethod("ShowScreen", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly MethodInfo CardPopScreenMethod =
            CardType?.GetMethod("PopScreen", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly MethodInfo CardRefreshMethod =
            CardType?.GetMethod("Refresh", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly MethodInfo CardReplaceOptionsMethod =
            CardType?.GetMethod("ReplaceOptions", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly MethodInfo OptionRulesCollectMethod =
            OptionRulesType?.GetMethod("Collect", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardOptionsDifficultiesProp =
            CardOptionsType?.GetProperty("Difficulties", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly FieldInfo CardViewModelField =
            CardViewType?.GetField("_cardModel", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo CardViewHeadingField =
            CardViewType?.GetField("_heading", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly PropertyInfo CardViewWidthProp =
            CardViewType?.GetProperty("Width", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
        private static readonly MethodInfo CardViewFitHeaderMethod =
            CardViewType?.GetMethod("FitHeader", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly PropertyInfo RowViewShownProp =
            RowViewType?.GetProperty("Shown", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly FieldInfo ShownRowIsDefaultBackingField =
            ShownRowType?.GetField("<IsDefault>k__BackingField", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownRowKeyProp =
            ShownRowType?.GetProperty("Key", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownRowPickProp =
            ShownRowType?.GetProperty("Pick", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownRowKindProp =
            ShownRowType?.GetProperty("Kind", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownRowIsDefaultProp =
            ShownRowType?.GetProperty("IsDefault", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownScreenRowsProp =
            ShownScreenType?.GetProperty("Rows", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo ShownHeaderProfileProp =
            ShownHeaderType?.GetProperty("Profile", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly PropertyInfo RowPickKindProp =
            RowPickType?.GetProperty("Kind", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
        private static readonly PropertyInfo RowPickSettingProp =
            RowPickType?.GetProperty("Setting", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);

        private static readonly FieldInfo RowPickNoneField =
            RowPickType?.GetField("NONE", BindingFlags.Static | BindingFlags.Public);
        private static readonly MethodInfo RowPickToggleSettingMethod =
            RowPickType?.GetMethod("ToggleSetting", BindingFlags.Static | BindingFlags.Public);
        private static readonly MethodInfo ShownRowButtonMethod =
            ShownRowType?.GetMethod("Button", BindingFlags.Static | BindingFlags.Public);
        private static readonly MethodInfo ShownRowSmallButtonMethod =
            ShownRowType?.GetMethod("SmallButton", BindingFlags.Static | BindingFlags.Public);
        private static readonly MethodInfo ShownRowToggleMethod =
            ShownRowType?.GetMethod("Toggle", BindingFlags.Static | BindingFlags.Public);
        private static readonly MethodInfo ShownHeaderTitledMethod =
            ShownHeaderType?.GetMethod("Titled", BindingFlags.Static | BindingFlags.Public);
        private static readonly ConstructorInfo ShownScreenCtor =
            ShownScreenType?.GetConstructors(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic).Length > 0
                ? ShownScreenType.GetConstructors(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)[0]
                : null;
        private static readonly ConstructorInfo RowKeyCtor =
            RowKeyType?.GetConstructor(new[] { RowIdType, typeof(object) });
        private static readonly FieldInfo RowKeyIdField =
            RowKeyType?.GetField("Id", BindingFlags.Instance | BindingFlags.Public);
        private static readonly FieldInfo RowKeyItemField =
            RowKeyType?.GetField("Item", BindingFlags.Instance | BindingFlags.Public);

        private static readonly object ScreenIdMain = ScreenIdType != null ? Enum.Parse(ScreenIdType, "Main") : null;
        private static readonly object ScreenIdDifficulty = ScreenIdType != null ? Enum.Parse(ScreenIdType, "Difficulty") : null;
        private static readonly object RowIdReady = RowIdType != null ? Enum.Parse(RowIdType, "Ready") : null;
        private static readonly object RowIdLink = RowIdType != null ? Enum.Parse(RowIdType, "Link") : null;
        private static readonly object RowIdOption = RowIdType != null ? Enum.Parse(RowIdType, "Option") : null;
        private static readonly object RowIdToggle = RowIdType != null ? Enum.Parse(RowIdType, "Toggle") : null;
        private static readonly object RowIdCancel = RowIdType != null ? Enum.Parse(RowIdType, "Cancel") : null;
        private static readonly object RowPickKindSetting = RowPickKindType != null ? Enum.Parse(RowPickKindType, "Setting") : null;
        private static readonly object ProfileSettingLeftyFlip = ProfileSettingType != null ? Enum.Parse(ProfileSettingType, "LeftyFlip") : null;
        private static readonly object ProfileSettingMenuControl = ProfileSettingType != null ? Enum.Parse(ProfileSettingType, "MenuControl") : null;

        private static readonly FieldInfo PndPlayerNameField =
            typeof(PlayerNameDisplay).GetField("_playerName", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo SsmScoreCardsField =
            typeof(ScoreScreenMenu).GetField("_scoreCards", BindingFlags.Instance | BindingFlags.NonPublic);

        public static int ApplyOvershellPatches(Harmony harmony)
        {
            int failures = 0;
            void Patch(Type type, string methodName, Type[] args = null, string prefix = null, string postfix = null)
            {
                try
                {
                    if (type == null)
                    {
                        throw new InvalidOperationException($"Target type missing for {methodName}");
                    }
                    var target = args != null
                        ? type.GetMethod(methodName, BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic, null, args, null)
                        : type.GetMethod(methodName, BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
                    if (target == null)
                    {
                        throw new MissingMethodException(type.FullName, methodName);
                    }
                    var pre = prefix != null
                        ? new HarmonyMethod(typeof(PartyAccountPatches).GetMethod(prefix, BindingFlags.Static | BindingFlags.NonPublic))
                        : null;
                    var post = postfix != null
                        ? new HarmonyMethod(typeof(PartyAccountPatches).GetMethod(postfix, BindingFlags.Static | BindingFlags.NonPublic))
                        : null;
                    harmony.Patch(target, prefix: pre, postfix: post);
                    YargRoomBridgePlugin.Log?.LogInfo($"Patched {type.Name}.{methodName}");
                }
                catch (Exception ex)
                {
                    failures++;
                    YargRoomBridgePlugin.Log?.LogError($"Failed to patch {type?.Name ?? "?"}.{methodName}: {ex.Message}");
                }
            }

            Patch(ScreenRowsType, "For", new[] { CardType },
                prefix: nameof(ScreenRows_For_Prefix),
                postfix: nameof(ScreenRows_For_Postfix));
            Patch(CardViewType, "OnRowPicked", new[] { RowViewType },
                prefix: nameof(CardView_OnRowPicked_Prefix));
            Patch(CardType, "Pick", new[] { RowPickType, typeof(int), typeof(bool) },
                prefix: nameof(Card_Pick_Prefix),
                postfix: nameof(Card_Pick_Postfix));
            Patch(CardViewType, "ShowHeader", new[] { ShownHeaderType },
                postfix: nameof(CardView_ShowHeader_Postfix));
            Patch(OptionRulesType, "Collect", new[] { CardType },
                postfix: nameof(OptionRules_Collect_Postfix));
            Patch(BandType, "FinalizeSongStart", Type.EmptyTypes,
                prefix: nameof(Band_FinalizeSongStart_Prefix));

            return failures;
        }

        private static object GetActiveBand()
        {
            var strip = MenuManager.Instance?.Overshell;
            return strip != null ? OvershellBandField?.GetValue(strip) : null;
        }

        private static IList GetCardsInSeatOrder(object band)
        {
            if (band == null) return null;
            var seating = BandSeatingProp?.GetValue(band);
            return seating != null ? SeatingCardsProp?.GetValue(seating) as IList : null;
        }

        public static bool IsOvershellStripVisible()
        {
            try
            {
                var strip = MenuManager.Instance?.Overshell;
                return strip != null && strip.IsStripVisible;
            }
            catch
            {
                return false;
            }
        }

        public static bool IsDifficultySelectOpen()
        {
            try
            {
                var band = GetActiveBand();
                if (band == null) return false;
                bool isOpen = BandIsOpenProp != null && (bool)BandIsOpenProp.GetValue(band);
                bool isEverywhere = BandIsEverywhereProp != null && (bool)BandIsEverywhereProp.GetValue(band);
                return isOpen && !isEverywhere;
            }
            catch
            {
                return false;
            }
        }

        public static bool IsPlayerOvershellCardExpanded(YargPlayer player)
        {
            if (player?.Profile == null) return false;
            try
            {
                var cards = GetCardsInSeatOrder(GetActiveBand());
                if (cards == null) return false;
                foreach (var card in cards)
                {
                    if (card == null) continue;
                    var cp = CardPlayerProp?.GetValue(card) as YargPlayer;
                    if (cp == null || (!ReferenceEquals(cp, player) && cp.Profile?.Id != player.Profile.Id))
                    {
                        continue;
                    }
                    if (CardIsExpandedProp != null)
                    {
                        return (bool)CardIsExpandedProp.GetValue(card);
                    }
                    if (CardIsCollapsedProp != null)
                    {
                        return !(bool)CardIsCollapsedProp.GetValue(card);
                    }
                }
                return false;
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
                var cards = GetCardsInSeatOrder(GetActiveBand());
                if (cards == null) return false;
                foreach (var card in cards)
                {
                    if (card == null) continue;
                    var screenVal = CardScreenProp?.GetValue(card);
                    if (screenVal != null && Convert.ToInt32(screenVal) == AccountPickerScreenId)
                    {
                        return true;
                    }
                }
                return false;
            }
            catch
            {
                return false;
            }
        }

        public static void RefreshActiveDifficultySelectIfOpen(bool recomputeDifficulties = false)
        {
            RefreshAllOvershellCards(recomputeDifficulties);
        }

        public static void RefreshAllOvershellCards(bool recomputeOptions = false)
        {
            try
            {
                var band = GetActiveBand();
                if (band == null) return;
                bool isOpen = BandIsOpenProp != null && (bool)BandIsOpenProp.GetValue(band);
                if (!isOpen) return;

                var rules = recomputeOptions ? BandRulesProp?.GetValue(band) : null;
                var cards = GetCardsInSeatOrder(band);
                if (cards == null) return;

                foreach (var card in cards)
                {
                    if (card == null) continue;
                    if (rules != null && OptionRulesCollectMethod != null && CardReplaceOptionsMethod != null)
                    {
                        var options = OptionRulesCollectMethod.Invoke(rules, new[] { card });
                        if (options != null)
                        {
                            CardReplaceOptionsMethod.Invoke(card, new[] { options });
                        }
                    }
                    CardRefreshMethod?.Invoke(card, null);
                }
            }
            catch
            {
            }
        }

        [HarmonyPatch(typeof(OvershellStrip), nameof(OvershellStrip.OpenSong))]
        [HarmonyPrefix]
        private static void OvershellStrip_OpenSong_Prefix()
        {
            PrepareSlotsForOvershell();
        }

        [HarmonyPatch(typeof(OvershellStrip), nameof(OvershellStrip.OpenMenuStrip))]
        [HarmonyPrefix]
        private static void OvershellStrip_OpenMenuStrip_Prefix()
        {
            PrepareSlotsForOvershell();
        }

        private static void PrepareSlotsForOvershell()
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

        private static object MakeRowKey(object rowId, object item = null)
        {
            return RowKeyCtor?.Invoke(new[] { rowId, item });
        }

        private static object CreateShownButton(object key, string body, object pick, bool enabled = true,
            string header = null, float? baseHeight = null, bool isDefault = false)
        {
            if (ShownRowButtonMethod == null || key == null || pick == null) return null;
            return ShownRowButtonMethod.Invoke(null, new object[]
            {
                key,
                body,
                pick,
                enabled,
                header,
                null,
                baseHeight,
                false,
                false,
                isDefault,
                false
            });
        }

        private static object CreateShownSmallButton(object key, string body, object pick)
        {
            if (ShownRowSmallButtonMethod == null || key == null || pick == null) return null;
            return ShownRowSmallButtonMethod.Invoke(null, new object[]
            {
                key,
                body,
                pick,
                null,
                null
            });
        }

        private static object CreateShownToggle(object key, string body, object pick, bool toggleOn)
        {
            if (ShownRowToggleMethod == null || key == null || pick == null) return null;
            return ShownRowToggleMethod.Invoke(null, new[] { key, body, pick, toggleOn });
        }

        private static bool ScreenRows_For_Prefix(object card, ref object __result)
        {
            if (!PartySettingsManager.AccountsModeEnabled || card == null)
            {
                return true;
            }

            var screenVal = CardScreenProp?.GetValue(card);
            if (screenVal == null || Convert.ToInt32(screenVal) != AccountPickerScreenId)
            {
                return true;
            }

            var player = CardPlayerProp?.GetValue(card) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return true;
            }

            var rows = (IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(ShownRowType));
            var nonePick = RowPickNoneField?.GetValue(null);
            var assigned = PartyAccountManager.GetAssignedAccount(player);

            var guestKey = MakeRowKey(RowIdOption, "party-guest");
            var guestRow = CreateShownButton(
                key: guestKey,
                body: assigned == null ? "Guest  [Current]" : "Guest",
                pick: nonePick,
                enabled: true,
                header: null,
                baseHeight: null,
                isDefault: assigned == null);
            if (guestRow != null)
            {
                RowTags.Add(guestRow, new PartyRowTag { Action = PartyRowAction.SelectAccount, Account = null });
                rows.Add(guestRow);
            }

            var font = TMP_Settings.defaultFontAsset;
            foreach (var acct in PartyAccountManager.GetAccountsSortedForPicker())
            {
                bool isCurrent = assigned != null && assigned.Id == acct.Id;
                string dot = PartyAccountManager.FormatStatusDot(acct, font);
                string label = isCurrent ? $"{dot}{acct.DisplayName}  [Current]" : $"{dot}{acct.DisplayName}";

                var acctKey = MakeRowKey(RowIdOption, acct.Id);
                var acctRow = CreateShownButton(
                    key: acctKey,
                    body: label,
                    pick: nonePick,
                    enabled: true,
                    header: null,
                    baseHeight: null,
                    isDefault: isCurrent);
                if (acctRow != null)
                {
                    RowTags.Add(acctRow, new PartyRowTag { Action = PartyRowAction.SelectAccount, Account = acct });
                    rows.Add(acctRow);
                }
            }

            var cancelKey = MakeRowKey(RowIdCancel, null);
            var cancelRow = CreateShownSmallButton(cancelKey, "Cancel", nonePick);
            if (cancelRow != null)
            {
                RowTags.Add(cancelRow, new PartyRowTag { Action = PartyRowAction.CancelAccountPicker });
                rows.Add(cancelRow);
            }

            var header = ShownHeaderTitledMethod?.Invoke(null, new object[] { "Select Player" });
            __result = ShownScreenCtor?.Invoke(new object[] { header, rows });
            return false;
        }

        private static void ScreenRows_For_Postfix(object card, object __result)
        {
            if (card == null || __result == null)
            {
                return;
            }

            // When Host Control is enabled, it overrides YARG v0.16's native Menu Control toggle
            if (HostControlManager.IsEnabled && ProfileSettingMenuControl != null)
            {
                var allRows = ShownScreenRowsProp?.GetValue(__result) as IList;
                if (allRows != null)
                {
                    for (int i = allRows.Count - 1; i >= 0; i--)
                    {
                        var r = allRows[i];
                        if (r == null) continue;
                        bool isMenuControl = false;

                        if (ShownRowKeyProp != null && RowKeyIdField != null && RowKeyItemField != null)
                        {
                            var keyObj = ShownRowKeyProp.GetValue(r);
                            if (keyObj != null &&
                                Equals(RowKeyIdField.GetValue(keyObj), RowIdToggle) &&
                                Equals(RowKeyItemField.GetValue(keyObj), ProfileSettingMenuControl))
                            {
                                isMenuControl = true;
                            }
                        }

                        if (!isMenuControl && ShownRowPickProp != null && RowPickKindProp != null && RowPickSettingProp != null)
                        {
                            var pickObj = ShownRowPickProp.GetValue(r);
                            if (pickObj != null &&
                                Equals(RowPickKindProp.GetValue(pickObj), RowPickKindSetting) &&
                                Equals(RowPickSettingProp.GetValue(pickObj), ProfileSettingMenuControl))
                            {
                                isMenuControl = true;
                            }
                        }

                        if (isMenuControl)
                        {
                            allRows.RemoveAt(i);
                        }
                    }
                }
            }

            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return;
            }

            var screenVal = CardScreenProp?.GetValue(card);
            if (screenVal == null || !Equals(screenVal, ScreenIdMain))
            {
                return;
            }

            bool isCollapsed = CardIsCollapsedProp != null && (bool)CardIsCollapsedProp.GetValue(card);
            bool isJoining = CardIsJoiningProp != null && (bool)CardIsJoiningProp.GetValue(card);
            if (isCollapsed || isJoining)
            {
                return;
            }

            var player = CardPlayerProp?.GetValue(card) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            var rows = ShownScreenRowsProp?.GetValue(__result) as IList;
            if (rows == null)
            {
                return;
            }

            PartyAccountManager.EnsureSlotInitialized(player);
            var assigned = PartyAccountManager.GetAssignedAccount(player);
            bool isGuest = assigned == null;
            bool isReady = CardIsReadyProp != null && (bool)CardIsReadyProp.GetValue(card);
            string displayName = isGuest ? "Guest" : assigned.DisplayName;

            var nonePick = RowPickNoneField?.GetValue(null);
            var playerKey = MakeRowKey(RowIdOption, PlayerRowKeyToken);
            var playerRow = CreateShownButton(
                key: playerKey,
                body: displayName,
                pick: nonePick,
                enabled: !isReady,
                header: "PLAYER",
                baseHeight: 72f,
                isDefault: false);

            if (playerRow != null)
            {
                RowTags.Add(playerRow, new PartyRowTag { Action = PartyRowAction.OpenAccountPicker });
                rows.Insert(0, playerRow);
            }

            // Ensure Ready stays the default selected row on ScreenId.Main when no other row is default
            if (ShownRowIsDefaultBackingField != null && ShownRowIsDefaultProp != null && ShownRowKindProp != null)
            {
                bool anyDefault = false;
                object readyRow = null;
                foreach (var r in rows)
                {
                    if (r == null) continue;
                    if ((bool)ShownRowIsDefaultProp.GetValue(r))
                    {
                        anyDefault = true;
                        break;
                    }
                    var kindName = ShownRowKindProp.GetValue(r)?.ToString();
                    if (kindName == "ReadyButton")
                    {
                        readyRow = r;
                    }
                }
                if (!anyDefault && readyRow != null)
                {
                    ShownRowIsDefaultBackingField.SetValue(readyRow, true);
                }
            }

            // For Guests in Song Mode (non-Vocals), expose a Lefty Flip toggle directly on the card
            var band = CardBandProp?.GetValue(card);
            bool isEverywhere = band != null && BandIsEverywhereProp != null && (bool)BandIsEverywhereProp.GetValue(band);
            if (!isEverywhere && isGuest && !isReady && PlayerSelectionRules.SupportsLeftyFlip(player.Profile.GameMode))
            {
                var leftyPick = RowPickToggleSettingMethod?.Invoke(null, new[] { ProfileSettingLeftyFlip });
                var leftyKey = MakeRowKey(RowIdToggle, ProfileSettingLeftyFlip);
                var leftyRow = CreateShownToggle(leftyKey, "Lefty Flip", leftyPick, PartyAccountManager.GetGuestLeftyFlip(player));
                if (leftyRow != null)
                {
                    int insertIdx = rows.Count;
                    for (int i = 0; i < rows.Count; i++)
                    {
                        var r = rows[i];
                        if (r == null) continue;
                        var keyObj = ShownRowKeyProp?.GetValue(r);
                        if (keyObj != null && RowKeyIdField != null && RowKeyItemField != null)
                        {
                            var keyId = RowKeyIdField.GetValue(keyObj);
                            var keyItem = RowKeyItemField.GetValue(keyObj);
                            if (Equals(keyId, RowIdLink) && Equals(keyItem, ScreenIdDifficulty))
                            {
                                insertIdx = i + 1;
                                break;
                            }
                        }
                        var kindName = ShownRowKindProp?.GetValue(r)?.ToString();
                        if (kindName == "SmallButton" && insertIdx == rows.Count)
                        {
                            insertIdx = i;
                        }
                    }
                    rows.Insert(Mathf.Clamp(insertIdx, 0, rows.Count), leftyRow);
                }
            }
        }

        private static bool CardView_OnRowPicked_Prefix(object __instance, object row)
        {
            if (row == null || __instance == null)
            {
                return true;
            }

            var shown = RowViewShownProp?.GetValue(row);
            if (shown == null || !RowTags.TryGetValue(shown, out var tag))
            {
                return true;
            }

            var card = CardViewModelField?.GetValue(__instance);
            if (card == null)
            {
                return true;
            }

            if (tag.Action == PartyRowAction.OpenAccountPicker)
            {
                if (ScreenIdType != null && CardShowScreenMethod != null)
                {
                    var pickerScreen = Enum.ToObject(ScreenIdType, AccountPickerScreenId);
                    var openerKey = ShownRowKeyProp?.GetValue(shown);
                    CardShowScreenMethod.Invoke(card, new[] { pickerScreen, openerKey });
                }
                return false;
            }

            if (tag.Action == PartyRowAction.SelectAccount)
            {
                var player = CardPlayerProp?.GetValue(card) as YargPlayer;
                if (player != null)
                {
                    PartyAccountManager.AssignAccountToSlot(player, tag.Account);
                }
                CardPopScreenMethod?.Invoke(card, null);
                RefreshAllOvershellCards(recomputeOptions: true);
                return false;
            }

            if (tag.Action == PartyRowAction.CancelAccountPicker)
            {
                CardPopScreenMethod?.Invoke(card, null);
                return false;
            }

            return true;
        }

        private static bool Card_Pick_Prefix(object __instance, object pick, bool toggleOn)
        {
            if (!PartySettingsManager.AccountsModeEnabled || __instance == null || pick == null)
            {
                return true;
            }

            var kind = RowPickKindProp?.GetValue(pick);
            var setting = RowPickSettingProp?.GetValue(pick);
            if (!Equals(kind, RowPickKindSetting) || !Equals(setting, ProfileSettingLeftyFlip))
            {
                return true;
            }

            var player = CardPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return true;
            }

            if (PartyAccountManager.GetAssignedAccount(player) != null)
            {
                return true;
            }

            PartyAccountManager.SetGuestLeftyFlip(player, toggleOn);
            CardRefreshMethod?.Invoke(__instance, null);
            return false;
        }

        private static void Card_Pick_Postfix(object __instance)
        {
            if (!PartySettingsManager.AccountsModeEnabled || __instance == null)
            {
                return;
            }

            var player = CardPlayerProp?.GetValue(__instance) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            PartyAccountManager.SyncSlotPrefsToServerIfChanged(player);
        }

        private static void CardView_ShowHeader_Postfix(object __instance, object header)
        {
            if (!PartySettingsManager.AccountsModeEnabled || __instance == null || header == null)
            {
                return;
            }

            var heading = CardViewHeadingField?.GetValue(__instance) as TextMeshProUGUI;
            if (heading == null)
            {
                return;
            }

            var profile = ShownHeaderProfileProp?.GetValue(header) as YargProfile;
            if (profile == null)
            {
                // Band-aid: relabel YARG v0.16's native Overshell "Profile" headers to "Device"
                // when Party Accounts Mode is active so hardware slots aren't confused with players.
                string rawTitle = heading.text ?? "";
                string relabeled = rawTitle
                    .Replace("Select Profile", "Select Device")
                    .Replace("Pick a Profile", "Pick a Device")
                    .Replace("Choose Profile", "Choose Device")
                    .Replace("Profiles", "Devices")
                    .Replace("Profile", "Device")
                    .Replace("profiles", "devices")
                    .Replace("profile", "device");
                if (!string.Equals(relabeled, rawTitle, StringComparison.Ordinal))
                {
                    heading.text = relabeled;
                    if (CardViewFitHeaderMethod != null && CardViewWidthProp != null)
                    {
                        float width = (float)CardViewWidthProp.GetValue(__instance);
                        CardViewFitHeaderMethod.Invoke(__instance, new object[] { width });
                    }
                }
                return;
            }

            if (profile.IsBot)
            {
                return;
            }

            var card = CardViewModelField?.GetValue(__instance);
            var player = card != null ? CardPlayerProp?.GetValue(card) as YargPlayer : PlayerContainer.GetPlayerFromProfile(profile);
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            string displayName = PartyAccountManager.GetDisplayName(player);
            bool isHost = HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(player);
            heading.text = isHost ? $"{displayName} <color=#FFD166>[HOST]</color>" : displayName;

            if (CardViewFitHeaderMethod != null && CardViewWidthProp != null)
            {
                float width = (float)CardViewWidthProp.GetValue(__instance);
                CardViewFitHeaderMethod.Invoke(__instance, new object[] { width });
            }
        }

        private static void OptionRules_Collect_Postfix(object card, object __result)
        {
            if (card == null || __result == null)
            {
                return;
            }

            var player = CardPlayerProp?.GetValue(card) as YargPlayer;
            if (player?.Profile == null || player.Profile.IsBot)
            {
                return;
            }

            var possibleDifficulties = CardOptionsDifficultiesProp?.GetValue(__result) as IList<Difficulty>;
            if (possibleDifficulties == null || possibleDifficulties.Count == 0)
            {
                return;
            }

            var resolved = PartyAccountManager.ResolveClosestDifficulty(
                player.Profile.DifficultyFallback,
                new List<Difficulty>(possibleDifficulties));
            if (player.Profile.CurrentDifficulty != resolved)
            {
                player.Profile.CurrentDifficulty = resolved;
            }
        }

        private static void Band_FinalizeSongStart_Prefix(object __instance)
        {
            if (__instance == null)
            {
                return;
            }

            var songsObj = BandSongsProp?.GetValue(__instance);
            var songs = songsObj != null ? SongChoiceSongsProp?.GetValue(songsObj) as IReadOnlyList<SongEntry> : null;
            if (songs == null || songs.Count == 0)
            {
                return;
            }

            var available = new List<Difficulty>();
            foreach (var p in PlayerContainer.Players)
            {
                if (p == null || p.SittingOut || p.Profile == null || p.Profile.IsBot) continue;

                available.Clear();
                PlayerSelectionRules.CollectPossibleDifficulties(p.Profile, songs, available);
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
            PartyAccountManager.CaptureAndSyncActiveSlotsBeforeSave();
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

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetAllScoresWithChecksumsByPlayerId))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetAllScoresWithChecksumsByPlayerId_Prefix(ref Guid id)
        {
            id = PartyAccountManager.GetEffectiveScorePlayerId(id);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetScoresInCurrentLibraryByPlayerId))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetScoresInCurrentLibraryByPlayerId_Prefix(ref Guid id)
        {
            id = PartyAccountManager.GetEffectiveScorePlayerId(id);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetHighScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetHighScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetHighScoreForSelection))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetHighScoreForSelection_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetPreferredHighScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetPreferredHighScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetPreferredHighScoreForSelection))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetPreferredHighScoreForSelection_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetBestPercentageScore))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetBestPercentageScore_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetBestPercentageScoreForSelection))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetBestPercentageScoreForSelection_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetHighScoreForInstruments))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetHighScoreForInstruments_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetPreferredHighScoreForInstruments))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetPreferredHighScoreForInstruments_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }

        [HarmonyPatch(typeof(ScoreContainer), nameof(ScoreContainer.GetBestPercentageScoreForInstruments))]
        [HarmonyPrefix]
        private static void ScoreContainer_GetBestPercentageScoreForInstruments_Prefix(ref Guid playerId)
        {
            playerId = PartyAccountManager.GetEffectiveScorePlayerId(playerId);
        }
    }
}
