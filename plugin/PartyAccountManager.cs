using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using TMPro;
using UnityEngine;
using YARG;
using YARG.Core;
using YARG.Core.Game;
using YARG.Menu.ProfileList;
using YARG.Player;
using YARG.Scores;

namespace YargRoomBridge
{
    public sealed class PartyInstrumentPrefs
    {
        public string PreferredInstrument { get; set; } = "";
        public string Difficulty { get; set; } = "Medium";
        public float NoteSpeed { get; set; } = 5.0f;
        public float HighwayLength { get; set; } = 1.0f;
        public bool LeftyFlip { get; set; }
        public List<string> Modifiers { get; set; } = new List<string>();
        public string StarPowerActivation { get; set; } = "RightmostNote";
        public string OpenLaneDisplay { get; set; } = "IfChartContainsOpens";
        public bool RangeEnabled { get; set; } = true;
        public bool ProKeysChordNames { get; set; }
        public bool UseCymbalModels { get; set; } = true;
        public bool SplitProTomsAndCymbals { get; set; }
        public bool SwapSnareAndHiHat { get; set; }
        public bool SwapCrashAndRide { get; set; }
        public long InputCalibrationMs { get; set; }
    }

    public sealed class PartyAccount
    {
        public Guid Id { get; set; }
        public string DisplayName { get; set; } = "";
        public bool ActiveTonight { get; set; }
        public bool OnlineOnWeb { get; set; }
        public long LastActiveAt { get; set; }
        public string PrefsSignature { get; set; } = "";
        public Dictionary<string, PartyInstrumentPrefs> Prefs { get; set; } = new Dictionary<string, PartyInstrumentPrefs>(StringComparer.OrdinalIgnoreCase);
    }

    public static class PartyAccountManager
    {
        public static readonly Guid GuestGuid = new Guid("00000000-0000-0000-0000-000000000001");

        private sealed class SlotBaseline
        {
            public string Name;
            public float NoteSpeed;
            public float HighwayLength;
            public bool LeftyFlip;
            public bool RangeEnabled;
            public bool ProKeysChordNames;
            public OpenLaneDisplayType OpenLaneDisplayType;
            public StarPowerActivationType StarPowerActivationType;
            public PartyVocalsChartPreference PartyVocalsChartPreference;
            public bool UseCymbalModels;
            public DrumsHighwayItem[] FourLaneDrumsHighwayOrdering;
            public DrumsHighwayItem[] ProDrumsHighwayOrdering;
            public DrumsHighwayItem[] FiveLaneDrumsHighwayOrdering;
            public bool SplitProTomsAndCymbals;
            public bool SwapSnareAndHiHat;
            public bool SwapCrashAndRide;
            public long InputCalibrationMilliseconds;
            public Instrument CurrentInstrument;
            public Instrument PreferredInstrument;
            public Difficulty CurrentDifficulty;
            public Difficulty DifficultyFallback;
            public Modifier CurrentModifiers;
            public Guid EnginePresetId;

            public static SlotBaseline Capture(YargProfile p) => new SlotBaseline
            {
                Name = p.Name,
                NoteSpeed = p.NoteSpeed,
                HighwayLength = p.HighwayLength,
                LeftyFlip = p.LeftyFlip,
                RangeEnabled = p.RangeEnabled,
                ProKeysChordNames = p.ProKeysChordNames,
                OpenLaneDisplayType = p.OpenLaneDisplayType,
                StarPowerActivationType = p.StarPowerActivationType,
                PartyVocalsChartPreference = p.PartyVocalsChartPreference,
                UseCymbalModels = p.UseCymbalModels,
                FourLaneDrumsHighwayOrdering = p.FourLaneDrumsHighwayOrdering != null ? (DrumsHighwayItem[])p.FourLaneDrumsHighwayOrdering.Clone() : null,
                ProDrumsHighwayOrdering = p.ProDrumsHighwayOrdering != null ? (DrumsHighwayItem[])p.ProDrumsHighwayOrdering.Clone() : null,
                FiveLaneDrumsHighwayOrdering = p.FiveLaneDrumsHighwayOrdering != null ? (DrumsHighwayItem[])p.FiveLaneDrumsHighwayOrdering.Clone() : null,
#pragma warning disable CS0618
                SplitProTomsAndCymbals = p.SplitProTomsAndCymbals,
                SwapSnareAndHiHat = p.SwapSnareAndHiHat,
                SwapCrashAndRide = p.SwapCrashAndRide,
#pragma warning restore CS0618
                InputCalibrationMilliseconds = p.InputCalibrationMilliseconds,
                CurrentInstrument = p.CurrentInstrument,
                PreferredInstrument = p.PreferredInstrument,
                CurrentDifficulty = p.CurrentDifficulty,
                DifficultyFallback = p.DifficultyFallback,
                CurrentModifiers = p.CurrentModifiers,
                EnginePresetId = p.EnginePreset
            };

            public void Restore(YargProfile p)
            {
                p.NoteSpeed = NoteSpeed;
                p.HighwayLength = HighwayLength;
                p.LeftyFlip = LeftyFlip;
                p.RangeEnabled = RangeEnabled;
                p.ProKeysChordNames = ProKeysChordNames;
                p.OpenLaneDisplayType = OpenLaneDisplayType;
                p.StarPowerActivationType = StarPowerActivationType;
                p.PartyVocalsChartPreference = PartyVocalsChartPreference;
                p.UseCymbalModels = UseCymbalModels;
                if (FourLaneDrumsHighwayOrdering != null) p.FourLaneDrumsHighwayOrdering = (DrumsHighwayItem[])FourLaneDrumsHighwayOrdering.Clone();
                if (ProDrumsHighwayOrdering != null) p.ProDrumsHighwayOrdering = (DrumsHighwayItem[])ProDrumsHighwayOrdering.Clone();
                if (FiveLaneDrumsHighwayOrdering != null) p.FiveLaneDrumsHighwayOrdering = (DrumsHighwayItem[])FiveLaneDrumsHighwayOrdering.Clone();
#pragma warning disable CS0618
                p.SplitProTomsAndCymbals = SplitProTomsAndCymbals;
                p.SwapSnareAndHiHat = SwapSnareAndHiHat;
                p.SwapCrashAndRide = SwapCrashAndRide;
#pragma warning restore CS0618
                p.InputCalibrationMilliseconds = InputCalibrationMilliseconds;
                p.CurrentInstrument = CurrentInstrument;
                p.PreferredInstrument = PreferredInstrument;
                p.CurrentDifficulty = CurrentDifficulty;
                p.DifficultyFallback = DifficultyFallback;
                p.EnginePreset = EnginePresetId;
                p.RemoveModifiers(~Modifier.None);
                if (CurrentModifiers != Modifier.None)
                {
                    p.AddSingleModifier(CurrentModifiers);
                }
            }
        }

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(4) };

        private static readonly List<PartyAccount> _accounts = new List<PartyAccount>();
        private static readonly Dictionary<Guid, SlotBaseline> _baselines = new Dictionary<Guid, SlotBaseline>();
        private static readonly Dictionary<Guid, Guid?> _slotAssignments = new Dictionary<Guid, Guid?>();
        private static readonly Dictionary<Guid, bool> _guestLeftyFlip = new Dictionary<Guid, bool>();
        private static readonly Dictionary<Guid, PartyInstrumentPrefs> _guestSessionOverrides = new Dictionary<Guid, PartyInstrumentPrefs>();
        private static readonly Dictionary<Guid, long> _recentLocalPrefsSyncUtc = new Dictionary<Guid, long>();

        private static bool _eventsSubscribed;
        private static bool _refreshInFlight;

        public static IReadOnlyList<PartyAccount> Accounts => _accounts;

        public static void InitializeRuntime()
        {
            if (!_eventsSubscribed)
            {
                PlayerContainer.PlayerRemoved += OnPlayerRemoved;
                _eventsSubscribed = true;
            }

            if (PartySettingsManager.AccountsModeEnabled)
            {
                foreach (var player in PlayerContainer.Players)
                {
                    EnsureSlotInitialized(player);
                }
            }

            if (_accounts.Count == 0)
            {
                LoadAccountsCache();
            }

            TriggerBackgroundRefresh();
        }

        public static void Shutdown()
        {
            if (_eventsSubscribed)
            {
                PlayerContainer.PlayerRemoved -= OnPlayerRemoved;
                _eventsSubscribed = false;
            }

            RestoreAllBaselines();
            _accounts.Clear();
            _baselines.Clear();
            _slotAssignments.Clear();
            _guestLeftyFlip.Clear();
            _guestSessionOverrides.Clear();
            _recentLocalPrefsSyncUtc.Clear();
        }

        public static void TriggerBackgroundRefresh()
        {
            if (_refreshInFlight) return;
            _refreshInFlight = true;
            _ = RefreshFromServerAsync();
        }

        private static async Task RefreshFromServerAsync()
        {
            try
            {
                var json = await Http.GetStringAsync($"{PartySettingsManager.ServerBaseUrl}/api/accounts/sync").ConfigureAwait(false);
                var obj = JObject.Parse(json);
                if (obj["accounts"] is JArray arr)
                {
                    _ = MainThreadDispatcher.InvokeAsync(() =>
                    {
                        UpdateAccountsFromServer(arr);
                        return true;
                    });
                }
            }
            catch
            {
                if (_accounts.Count == 0)
                {
                    _ = MainThreadDispatcher.InvokeAsync(() =>
                    {
                        if (_accounts.Count == 0)
                        {
                            LoadAccountsCache();
                        }
                        return true;
                    });
                }
            }
            finally
            {
                _refreshInFlight = false;
            }
        }

        private static string GetAccountsCachePath()
        {
            try
            {
                string dir = Path.Combine(BepInEx.Paths.ConfigPath, "YargRoomBridge");
                return Path.Combine(dir, "accounts-cache.json");
            }
            catch
            {
                return "";
            }
        }

        private static void SaveAccountsCache(JArray accountsToken)
        {
            if (accountsToken == null) return;
            try
            {
                string cachePath = GetAccountsCachePath();
                if (string.IsNullOrEmpty(cachePath)) return;

                string dir = Path.GetDirectoryName(cachePath);
                if (!string.IsNullOrEmpty(dir))
                {
                    Directory.CreateDirectory(dir);
                }

                var sanitizedList = new JArray();
                foreach (var item in accountsToken.OfType<JObject>())
                {
                    var clone = new JObject
                    {
                        ["id"] = item["id"],
                        ["displayName"] = item["displayName"],
                        ["lastActiveAt"] = item["lastActiveAt"] ?? 0,
                        ["activeTonight"] = false,
                        ["onlineOnWeb"] = false,
                        ["prefs"] = item["prefs"] != null ? item["prefs"].DeepClone() : new JObject()
                    };
                    sanitizedList.Add(clone);
                }

                var root = new JObject
                {
                    ["savedAt"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    ["accounts"] = sanitizedList
                };

                string tmpPath = cachePath + ".tmp";
                File.WriteAllText(tmpPath, root.ToString(Formatting.Indented), Encoding.UTF8);
                if (File.Exists(cachePath))
                {
                    File.Delete(cachePath);
                }
                File.Move(tmpPath, cachePath);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to save offline accounts cache: {ex.Message}");
            }
        }

        private static void LoadAccountsCache()
        {
            try
            {
                string cachePath = GetAccountsCachePath();
                if (string.IsNullOrEmpty(cachePath) || !File.Exists(cachePath))
                {
                    return;
                }

                string json = File.ReadAllText(cachePath, Encoding.UTF8);
                var obj = JObject.Parse(json);
                if (obj["accounts"] is JArray arr && arr.Count > 0)
                {
                    foreach (var item in arr.OfType<JObject>())
                    {
                        item["onlineOnWeb"] = false;
                        item["activeTonight"] = false;
                    }
                    UpdateAccountsFromServerInternal(arr, persistCache: false);
                    YargRoomBridgePlugin.Log?.LogInfo($"Loaded {_accounts.Count} cached party account(s) for offline mode.");
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to load offline accounts cache: {ex.Message}");
            }
        }

        public static void UpdateAccountsFromServer(JArray accountsToken)
        {
            UpdateAccountsFromServerInternal(accountsToken, persistCache: true);
        }

        private static void UpdateAccountsFromServerInternal(JArray accountsToken, bool persistCache)
        {
            if (accountsToken == null) return;

            if (persistCache)
            {
                SaveAccountsCache(accountsToken);
            }

            var oldById = new Dictionary<Guid, PartyAccount>(_accounts.Count);
            foreach (var oldAcct in _accounts)
            {
                oldById[oldAcct.Id] = oldAcct;
            }

            var parsed = new List<PartyAccount>(accountsToken.Count);
            var changedPrefAccountIds = new HashSet<Guid>();
            bool presenceChanged = false;

            foreach (var item in accountsToken.OfType<JObject>())
            {
                if (!Guid.TryParse(item.Value<string>("id"), out var id))
                {
                    continue;
                }

                string prefsSig = item["prefs"]?.ToString(Formatting.None) ?? "";
                var acct = new PartyAccount
                {
                    Id = id,
                    DisplayName = (item.Value<string>("displayName") ?? "").Trim(),
                    ActiveTonight = item.Value<bool?>("activeTonight") ?? false,
                    OnlineOnWeb = item.Value<bool?>("onlineOnWeb") ?? false,
                    LastActiveAt = item.Value<long?>("lastActiveAt") ?? 0,
                    PrefsSignature = prefsSig
                };

                if (item["prefs"] is JObject prefsObj)
                {
                    foreach (var prop in prefsObj.Properties())
                    {
                        if (prop.Value is JObject fam)
                        {
                            acct.Prefs[prop.Name] = ParseInstrumentPrefs(fam);
                        }
                    }
                }

                if (!string.IsNullOrEmpty(acct.DisplayName))
                {
                    parsed.Add(acct);
                    if (!oldById.TryGetValue(id, out var prev))
                    {
                        changedPrefAccountIds.Add(id);
                        presenceChanged = true;
                    }
                    else
                    {
                        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        bool hasRecentLocalEdit = _recentLocalPrefsSyncUtc.TryGetValue(id, out var lastLocalMs) && (nowMs - lastLocalMs) < 3000;
                        if (hasRecentLocalEdit)
                        {
                            // Preserve the in-game Overshell edit while the server round-trip completes
                            acct.Prefs = prev.Prefs;
                            acct.PrefsSignature = prev.PrefsSignature;
                        }
                        else if (!string.Equals(prev.PrefsSignature, acct.PrefsSignature, StringComparison.Ordinal))
                        {
                            changedPrefAccountIds.Add(id);
                        }
                        if (prev.OnlineOnWeb != acct.OnlineOnWeb || !string.Equals(prev.DisplayName, acct.DisplayName, StringComparison.Ordinal))
                        {
                            presenceChanged = true;
                        }
                    }
                }
            }

            if (oldById.Count != parsed.Count)
            {
                presenceChanged = true;
            }

            _accounts.Clear();
            _accounts.AddRange(parsed);

            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return;
            }

            SceneIndex scene = GlobalVariables.Instance != null ? GlobalVariables.Instance.CurrentScene : SceneIndex.Menu;
            if (scene == SceneIndex.Menu)
            {
                bool diffSelectOpen = false;
                try { diffSelectOpen = PartyAccountPatches.IsDifficultySelectOpen(); } catch { }

                if (!diffSelectOpen)
                {
                    foreach (var player in PlayerContainer.Players)
                    {
                        if (player?.Profile == null || player.Profile.IsBot) continue;
                        var assigned = GetAssignedAccount(player);
                        if (assigned != null)
                        {
                            ApplyAccountPrefsToSlot(player, assigned);
                        }
                    }
                    HostControlManager.RefreshActivePlayersHud();
                    try { DeviceMenuManager.RefreshActiveDevicesMenuIfOpen(); } catch { }
                }
                else
                {
                    bool anyApplied = false;
                    foreach (var player in PlayerContainer.Players)
                    {
                        if (player?.Profile == null || player.Profile.IsBot) continue;
                        var assigned = GetAssignedAccount(player);
                        if (assigned != null && changedPrefAccountIds.Contains(assigned.Id))
                        {
                            ApplyAccountPrefsToSlot(player, assigned);
                            anyApplied = true;
                        }
                    }

                    if (anyApplied)
                    {
                        HostControlManager.RefreshActivePlayersHud();
                        try { DeviceMenuManager.RefreshActiveDevicesMenuIfOpen(); } catch { }
                        try { PartyAccountPatches.RefreshActiveDifficultySelectIfOpen(recomputeDifficulties: true); } catch { }
                    }
                    else if (presenceChanged)
                    {
                        HostControlManager.RefreshActivePlayersHud();
                        try
                        {
                            if (PartyAccountPatches.IsAccountPickerOpen())
                            {
                                PartyAccountPatches.RefreshActiveDifficultySelectIfOpen(recomputeDifficulties: false);
                            }
                        }
                        catch
                        {
                        }
                    }
                }
            }
        }

        public static Difficulty ParseNormalizedDifficulty(string raw, Difficulty fallback = Difficulty.Medium)
        {
            if (string.IsNullOrWhiteSpace(raw))
            {
                return fallback == Difficulty.ExpertPlus ? Difficulty.Expert : fallback;
            }
            if (string.Equals(raw.Trim(), "ExpertPlus", StringComparison.OrdinalIgnoreCase))
            {
                return Difficulty.Expert;
            }
            if (Enum.TryParse<Difficulty>(raw.Trim(), ignoreCase: true, out var parsed))
            {
                return parsed == Difficulty.ExpertPlus ? Difficulty.Expert : parsed;
            }
            return fallback == Difficulty.ExpertPlus ? Difficulty.Expert : fallback;
        }

        public static Difficulty ResolveClosestDifficulty(Difficulty preferred, IList<Difficulty> possible)
        {
            var normalizedPreferred = preferred == Difficulty.ExpertPlus ? Difficulty.Expert : preferred;
            if (possible == null || possible.Count == 0)
            {
                return normalizedPreferred;
            }
            if (possible.Contains(normalizedPreferred))
            {
                return normalizedPreferred;
            }

            var candidates = possible.Where(d => d != Difficulty.ExpertPlus).ToList();
            if (candidates.Count == 0)
            {
                candidates = possible.ToList();
            }

            Difficulty best = candidates[0];
            int bestDist = Math.Abs((int)best - (int)normalizedPreferred);
            for (int i = 1; i < candidates.Count; i++)
            {
                var d = candidates[i];
                int dist = Math.Abs((int)d - (int)normalizedPreferred);
                if (dist < bestDist || (dist == bestDist && (int)d > (int)best))
                {
                    best = d;
                    bestDist = dist;
                }
            }
            return best;
        }

        public static string FormatStatusDot(PartyAccount acct, TMP_FontAsset font = null)
        {
            bool onlineWeb = acct != null && acct.OnlineOnWeb;
            bool playingInYarg = acct != null && GetAssignedSlotForAccount(acct.Id) != null;

            string hex = onlineWeb
                ? "#22C55E"
                : playingInYarg
                    ? "#F59E0B"
                    : "#7A8699";

            bool hasFilledCircle = false;
            try
            {
                hasFilledCircle = font != null && font.HasCharacter('\u25CF');
            }
            catch
            {
            }

            return hasFilledCircle
                ? $"<color={hex}>\u25CF</color> "
                : $"<color={hex}><size=145%>\u2022</size></color> ";
        }

        public static List<PartyAccount> GetAccountsSortedForPicker()
        {
            return _accounts
                .OrderBy(a =>
                {
                    if (a.OnlineOnWeb) return 0;
                    if (GetAssignedSlotForAccount(a.Id) != null) return 1;
                    return 2;
                })
                .ThenByDescending(a => a.OnlineOnWeb ? a.LastActiveAt : 0)
                .ThenBy(a => a.DisplayName, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        private static PartyInstrumentPrefs ParseInstrumentPrefs(JObject fam)
        {
            var mods = new List<string>();
            if (fam["modifiers"] is JArray ma)
            {
                foreach (var m in ma)
                {
                    var s = m?.ToString();
                    if (!string.IsNullOrWhiteSpace(s)) mods.Add(s);
                }
            }

            return new PartyInstrumentPrefs
            {
                PreferredInstrument = fam.Value<string>("preferredInstrument") ?? "",
                Difficulty = fam.Value<string>("difficulty") ?? "Medium",
                NoteSpeed = fam.Value<float?>("noteSpeed") ?? 5.0f,
                HighwayLength = fam.Value<float?>("highwayLength") ?? 1.0f,
                LeftyFlip = fam.Value<bool?>("leftyFlip") ?? false,
                Modifiers = mods,
                StarPowerActivation = fam.Value<string>("starPowerActivation") ?? "RightmostNote",
                OpenLaneDisplay = fam.Value<string>("openLaneDisplay") ?? "IfChartContainsOpens",
                RangeEnabled = fam.Value<bool?>("rangeEnabled") ?? true,
                ProKeysChordNames = fam.Value<bool?>("proKeysChordNames") ?? false,
                UseCymbalModels = fam.Value<bool?>("useCymbalModels") ?? true,
                SplitProTomsAndCymbals = fam.Value<bool?>("splitProTomsAndCymbals") ?? false,
                SwapSnareAndHiHat = fam.Value<bool?>("swapSnareAndHiHat") ?? false,
                SwapCrashAndRide = fam.Value<bool?>("swapCrashAndRide") ?? false,
                InputCalibrationMs = fam.Value<long?>("inputCalibrationMs") ?? 0
            };
        }

        public static void EnsureSlotInitialized(YargPlayer player)
        {
            if (player?.Profile == null || player.Profile.IsBot) return;
            var id = player.Profile.Id;
            if (!_baselines.ContainsKey(id))
            {
                _baselines[id] = SlotBaseline.Capture(player.Profile);
            }
            if (!_slotAssignments.ContainsKey(id))
            {
                _slotAssignments[id] = null; // default walk-up slot to Guest
                if (PartySettingsManager.AccountsModeEnabled)
                {
                    ApplyGuestDefaultsToSlot(player);
                }
            }
        }

        public static PartyAccount GetAssignedAccount(YargPlayer player)
        {
            if (player?.Profile == null || player.Profile.IsBot) return null;
            return GetAssignedAccountBySlotId(player.Profile.Id);
        }

        public static PartyAccount GetAssignedAccountBySlotId(Guid slotId)
        {
            if (!_slotAssignments.TryGetValue(slotId, out var acctId) || !acctId.HasValue)
            {
                return null;
            }
            return _accounts.FirstOrDefault(a => a.Id == acctId.Value);
        }

        public static YargPlayer GetAssignedSlotForAccount(Guid accountId, Guid? excludeSlotId = null)
        {
            foreach (var player in PlayerContainer.Players)
            {
                if (player?.Profile == null || player.Profile.IsBot) continue;
                if (excludeSlotId.HasValue && player.Profile.Id == excludeSlotId.Value) continue;
                if (_slotAssignments.TryGetValue(player.Profile.Id, out var assignedId) &&
                    assignedId.HasValue &&
                    assignedId.Value == accountId)
                {
                    return player;
                }
            }
            return null;
        }

        public static long GetSlotBaselineCalibrationMs(YargProfile profile)
        {
            if (profile == null) return 0;
            if (_baselines.TryGetValue(profile.Id, out var baseline))
            {
                return baseline.InputCalibrationMilliseconds;
            }
            return profile.InputCalibrationMilliseconds;
        }

        public static void UpdateSlotBaselineCalibrationMs(YargProfile profile, long hardwareCalibrationMs)
        {
            if (profile == null) return;
            if (_baselines.TryGetValue(profile.Id, out var baseline))
            {
                baseline.InputCalibrationMilliseconds = hardwareCalibrationMs;
            }

            if (PartySettingsManager.AccountsModeEnabled && !profile.IsBot)
            {
                var acct = GetAssignedAccountBySlotId(profile.Id);
                string family = GameModeToFamily(profile.GameMode);
                long offset = (acct != null && acct.Prefs.TryGetValue(family, out var prefs) && prefs != null)
                    ? prefs.InputCalibrationMs
                    : 0;
                profile.InputCalibrationMilliseconds = hardwareCalibrationMs + offset;
            }
            else
            {
                profile.InputCalibrationMilliseconds = hardwareCalibrationMs;
            }
        }

        public static void UpdateSlotBaselineName(Guid slotId, string newName)
        {
            if (string.IsNullOrEmpty(newName)) return;
            if (_baselines.TryGetValue(slotId, out var baseline))
            {
                baseline.Name = newName;
            }
        }

        public static void UpdateSlotBaselineGameMode(YargProfile profile)
        {
            if (profile == null) return;
            if (_baselines.TryGetValue(profile.Id, out var baseline))
            {
                baseline.CurrentInstrument = profile.CurrentInstrument;
                baseline.PreferredInstrument = profile.PreferredInstrument;
            }

            if (!PartySettingsManager.AccountsModeEnabled || profile.IsBot)
            {
                return;
            }

            var player = PlayerContainer.Players.FirstOrDefault(p => p?.Profile != null && p.Profile.Id == profile.Id);
            if (player != null)
            {
                EnsureSlotInitialized(player);
                var acct = GetAssignedAccount(player);
                if (acct != null)
                {
                    ApplyAccountPrefsToSlot(player, acct);
                }
                else
                {
                    ApplyGuestDefaultsToSlot(player);
                }
            }
        }

        public static string GetSlotBaselineName(YargPlayer player)
        {
            if (player?.Profile == null) return "Player";
            if (_baselines.TryGetValue(player.Profile.Id, out var baseline) && !string.IsNullOrEmpty(baseline.Name))
            {
                return baseline.Name;
            }
            return player.Profile.Name ?? "Player";
        }

        public static string GetDisplayName(YargPlayer player)
        {
            if (player?.Profile == null) return "Player";
            if (!PartySettingsManager.AccountsModeEnabled || player.Profile.IsBot)
            {
                return player.Profile.Name ?? "Player";
            }

            EnsureSlotInitialized(player);
            var acct = GetAssignedAccount(player);
            return acct != null ? acct.DisplayName : "Guest";
        }

        public static Guid GetEffectiveScorePlayerId(Guid slotProfileId)
        {
            if (!PartySettingsManager.AccountsModeEnabled)
            {
                return slotProfileId;
            }

            var player = PlayerContainer.Players.FirstOrDefault(p => p?.Profile != null && p.Profile.Id == slotProfileId);
            if (player != null && player.Profile.IsBot)
            {
                return slotProfileId;
            }

            if (_slotAssignments.TryGetValue(slotProfileId, out var acctId))
            {
                return acctId ?? GuestGuid;
            }

            return player != null ? GuestGuid : slotProfileId;
        }

        public static void AssignAccountToSlot(YargPlayer slot, PartyAccount account)
        {
            if (slot?.Profile == null || slot.Profile.IsBot) return;
            EnsureSlotInitialized(slot);

            var prevAcctOnSlot = GetAssignedAccount(slot);
            if (prevAcctOnSlot != null &&
                (account == null || prevAcctOnSlot.Id != account.Id) &&
                HostControlManager.IsEnabled &&
                HostControlManager.IsCurrentHost(slot))
            {
                HostControlManager.RecordDisplacedHostAccount(prevAcctOnSlot.Id, slot.Profile.Id);
            }

            if (account == null)
            {
                _slotAssignments[slot.Profile.Id] = null;
                ApplyGuestDefaultsToSlot(slot);
                HostControlManager.RefreshActivePlayersHud();
                try { DeviceMenuManager.RefreshActiveDevicesMenuIfOpen(slot.Profile); } catch { }
                return;
            }

            // If this account is currently assigned to another slot, revert that old slot to Guest
            // and ask whether Menu Host should follow the account or stay on the old slot.
            YargPlayer previousHostSlot = null;
            foreach (var other in PlayerContainer.Players)
            {
                if (other?.Profile == null || other.Profile.IsBot || other.Profile.Id == slot.Profile.Id)
                {
                    continue;
                }

                if (_slotAssignments.TryGetValue(other.Profile.Id, out var otherAcctId) &&
                    otherAcctId.HasValue &&
                    otherAcctId.Value == account.Id)
                {
                    if (HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(other))
                    {
                        previousHostSlot = other;
                    }
                    _slotAssignments[other.Profile.Id] = null;
                    ApplyGuestDefaultsToSlot(other);
                }
            }

            _slotAssignments[slot.Profile.Id] = account.Id;
            ApplyAccountPrefsToSlot(slot, account);

            if (previousHostSlot != null)
            {
                HostControlManager.RequestHostTransferPrompt(previousHostSlot, slot, account.DisplayName);
            }
            else if (HostControlManager.TryConsumeDisplacedHostSlot(account.Id, slot.Profile.Id, out var displacedHostSlot))
            {
                HostControlManager.RequestHostTransferPrompt(displacedHostSlot, slot, account.DisplayName);
            }

            HostControlManager.RefreshActivePlayersHud();
            try { DeviceMenuManager.RefreshActiveDevicesMenuIfOpen(slot.Profile); } catch { }
        }

        public static bool GetGuestLeftyFlip(YargPlayer slot)
        {
            if (slot?.Profile == null) return false;
            return _guestLeftyFlip.TryGetValue(slot.Profile.Id, out var flip) && flip;
        }

        public static void SetGuestLeftyFlip(YargPlayer slot, bool enabled)
        {
            if (slot?.Profile == null) return;
            _guestLeftyFlip[slot.Profile.Id] = enabled;
            slot.Profile.LeftyFlip = enabled;
            if (_guestSessionOverrides.TryGetValue(slot.Profile.Id, out var ov))
            {
                ov.LeftyFlip = enabled;
            }
        }

        public static void ToggleGuestLeftyFlip(YargPlayer slot)
        {
            if (slot?.Profile == null) return;
            SetGuestLeftyFlip(slot, !GetGuestLeftyFlip(slot));
        }

        public static Guid GetDefaultPartyEnginePresetId(GameMode mode)
        {
            if (EnginePreset.Casual != null && ProfileSettingsCatalog.IsEngineAllowed(mode, EnginePreset.Casual.Id))
            {
                return EnginePreset.Casual.Id;
            }
            return EnginePreset.Default.Id;
        }

        public static Guid GetCasualEnginePresetId()
        {
            return GetDefaultPartyEnginePresetId(GameMode.FiveFretGuitar);
        }

        private static string GetEnginePresetName(Guid presetId)
        {
            if (EnginePreset.Default != null && presetId == EnginePreset.Default.Id) return "Default";
            if (EnginePreset.Casual != null && presetId == EnginePreset.Casual.Id) return "Casual";
            if (EnginePreset.Precision != null && presetId == EnginePreset.Precision.Id) return "Precision";
            if (EnginePreset.SoloTaps != null && presetId == EnginePreset.SoloTaps.Id) return "SoloTaps";
            return "Custom";
        }

        private static bool IsStandardRankedEngine(Guid presetId)
        {
            return (EnginePreset.Default != null && presetId == EnginePreset.Default.Id) ||
                   (EnginePreset.Casual != null && presetId == EnginePreset.Casual.Id);
        }

        public static void ApplyGuestDefaultsToSlot(YargPlayer slot)
        {
            if (slot?.Profile == null || slot.Profile.IsBot) return;
            _guestSessionOverrides.Remove(slot.Profile.Id);
            ApplyGuestDefaultsToSlotInternal(slot, applySessionOverrides: false);
        }

        private static void ApplyGuestDefaultsToSlotInternal(YargPlayer slot, bool applySessionOverrides)
        {
            if (slot?.Profile == null || slot.Profile.IsBot) return;
            EnsureSlotInitialized(slot);
            var p = slot.Profile;
            var baseline = _baselines[p.Id];

            p.NoteSpeed = 5.0f;
            p.HighwayLength = 1.0f;
            p.LeftyFlip = GetGuestLeftyFlip(slot);
            p.RangeEnabled = true;
            p.ProKeysChordNames = false;
            p.OpenLaneDisplayType = OpenLaneDisplayType.IfChartContainsOpens;
            p.StarPowerActivationType = StarPowerActivationType.RightmostNote;
            p.PartyVocalsChartPreference = baseline.PartyVocalsChartPreference;
            p.UseCymbalModels = true;
            if (baseline.FourLaneDrumsHighwayOrdering != null) p.FourLaneDrumsHighwayOrdering = (DrumsHighwayItem[])baseline.FourLaneDrumsHighwayOrdering.Clone();
            if (baseline.ProDrumsHighwayOrdering != null) p.ProDrumsHighwayOrdering = (DrumsHighwayItem[])baseline.ProDrumsHighwayOrdering.Clone();
            if (baseline.FiveLaneDrumsHighwayOrdering != null) p.FiveLaneDrumsHighwayOrdering = (DrumsHighwayItem[])baseline.FiveLaneDrumsHighwayOrdering.Clone();
#pragma warning disable CS0618
            p.SplitProTomsAndCymbals = false;
            p.SwapSnareAndHiHat = false;
            p.SwapCrashAndRide = false;
#pragma warning restore CS0618
            p.InputCalibrationMilliseconds = baseline.InputCalibrationMilliseconds;
            p.DifficultyFallback = Difficulty.Medium;
            p.CurrentDifficulty = Difficulty.Medium;
            p.EnginePreset = GetDefaultPartyEnginePresetId(p.GameMode);
            p.RemoveModifiers(~Modifier.None);
            if (IsInstrumentCompatibleWithGameMode(baseline.CurrentInstrument, p.GameMode))
            {
                p.CurrentInstrument = baseline.CurrentInstrument;
            }
            if (IsInstrumentCompatibleWithGameMode(baseline.PreferredInstrument, p.GameMode))
            {
                p.PreferredInstrument = baseline.PreferredInstrument;
            }

            if (applySessionOverrides && _guestSessionOverrides.TryGetValue(p.Id, out var ov) && ov != null)
            {
                ApplyPrefsObjectToProfile(p, baseline, ov);
            }
        }

        public static void ApplyAccountPrefsToSlot(YargPlayer slot, PartyAccount account)
        {
            if (slot?.Profile == null || slot.Profile.IsBot || account == null) return;
            EnsureSlotInitialized(slot);
            var p = slot.Profile;
            var baseline = _baselines[p.Id];

            string family = GameModeToFamily(p.GameMode);
            if (!account.Prefs.TryGetValue(family, out var prefs) || prefs == null)
            {
                if (family == "sixFret" && account.Prefs.TryGetValue("guitar", out var guitarFallback) && guitarFallback != null)
                {
                    prefs = guitarFallback;
                }
                else
                {
                    return;
                }
            }

            ApplyPrefsObjectToProfile(p, baseline, prefs);
        }

        private static void ApplyPrefsObjectToProfile(YargProfile p, SlotBaseline baseline, PartyInstrumentPrefs prefs)
        {
            p.NoteSpeed = Mathf.Clamp(prefs.NoteSpeed, ProfileSettingsCatalog.NOTE_SPEED_MIN, ProfileSettingsCatalog.NOTE_SPEED_MAX);
            p.HighwayLength = Mathf.Clamp(prefs.HighwayLength, ProfileSettingsCatalog.HIGHWAY_LENGTH_MIN, ProfileSettingsCatalog.HIGHWAY_LENGTH_MAX);
            p.LeftyFlip = prefs.LeftyFlip;
            p.RangeEnabled = prefs.RangeEnabled;
            p.ProKeysChordNames = prefs.ProKeysChordNames;
            p.UseCymbalModels = prefs.UseCymbalModels;
#pragma warning disable CS0618
            p.SplitProTomsAndCymbals = prefs.SplitProTomsAndCymbals;
            p.SwapSnareAndHiHat = prefs.SwapSnareAndHiHat;
            p.SwapCrashAndRide = prefs.SwapCrashAndRide;
#pragma warning restore CS0618
            if (p.GameMode == GameMode.FourLaneDrums || p.GameMode == GameMode.EliteDrums)
            {
                if (prefs.SplitProTomsAndCymbals)
                {
                    p.ProDrumsHighwayOrdering = new[]
                    {
                        prefs.SwapSnareAndHiHat ? DrumsHighwayItem.YellowCymbal : DrumsHighwayItem.Red,
                        prefs.SwapSnareAndHiHat ? DrumsHighwayItem.Red : DrumsHighwayItem.YellowCymbal,
                        DrumsHighwayItem.YellowDrum,
                        prefs.SwapCrashAndRide ? DrumsHighwayItem.GreenCymbal : DrumsHighwayItem.BlueCymbal,
                        DrumsHighwayItem.BlueDrum,
                        prefs.SwapCrashAndRide ? DrumsHighwayItem.BlueCymbal : DrumsHighwayItem.GreenCymbal,
                        DrumsHighwayItem.GreenDrum
                    };
                }
                else if (baseline.ProDrumsHighwayOrdering != null)
                {
                    p.ProDrumsHighwayOrdering = (DrumsHighwayItem[])baseline.ProDrumsHighwayOrdering.Clone();
                }
            }
            if (p.GameMode == GameMode.FiveLaneDrums || p.GameMode == GameMode.EliteDrums)
            {
                if (prefs.SwapSnareAndHiHat)
                {
                    p.FiveLaneDrumsHighwayOrdering = new[]
                    {
                        DrumsHighwayItem.Yellow,
                        DrumsHighwayItem.Red,
                        DrumsHighwayItem.Blue,
                        DrumsHighwayItem.Orange,
                        DrumsHighwayItem.Green
                    };
                }
                else if (baseline.FiveLaneDrumsHighwayOrdering != null)
                {
                    p.FiveLaneDrumsHighwayOrdering = (DrumsHighwayItem[])baseline.FiveLaneDrumsHighwayOrdering.Clone();
                }
            }
            p.InputCalibrationMilliseconds = baseline.InputCalibrationMilliseconds + prefs.InputCalibrationMs;

            if (Enum.TryParse<StarPowerActivationType>(prefs.StarPowerActivation, ignoreCase: true, out var spAct))
            {
                p.StarPowerActivationType = spAct == StarPowerActivationType.Freestyle || spAct == StarPowerActivationType.RightmostLane
                    ? StarPowerActivationType.RightmostNote
                    : spAct;
            }
            if (Enum.TryParse<OpenLaneDisplayType>(prefs.OpenLaneDisplay, ignoreCase: true, out var openLane))
            {
                p.OpenLaneDisplayType = openLane;
            }
            var diff = ParseNormalizedDifficulty(prefs.Difficulty, Difficulty.Medium);
            p.DifficultyFallback = diff;
            p.CurrentDifficulty = diff;
            p.EnginePreset = GetDefaultPartyEnginePresetId(p.GameMode);

            if (p.GameMode == GameMode.Vocals || p.GameMode == GameMode.PartyVocals)
            {
                if (string.Equals(prefs.PreferredInstrument, "Harmony", StringComparison.OrdinalIgnoreCase))
                {
                    p.PartyVocalsChartPreference = PartyVocalsChartPreference.Harmony;
                }
                else if (string.Equals(prefs.PreferredInstrument, "Vocals", StringComparison.OrdinalIgnoreCase))
                {
                    p.PartyVocalsChartPreference = PartyVocalsChartPreference.Solo;
                }
                p.CurrentInstrument = Instrument.PartyVocals;
            }
            else if (Enum.TryParse<Instrument>(prefs.PreferredInstrument, ignoreCase: true, out var inst) &&
                IsInstrumentCompatibleWithGameMode(inst, p.GameMode))
            {
                p.PreferredInstrument = inst;
                p.CurrentInstrument = inst;
            }

            p.RemoveModifiers(~Modifier.None);
            if (prefs.Modifiers != null)
            {
                foreach (var modName in prefs.Modifiers)
                {
                    if (Enum.TryParse<Modifier>(modName, ignoreCase: true, out var mod) && mod != Modifier.None)
                    {
                        p.AddSingleModifier(mod);
                    }
                }
            }
        }

        private static PartyInstrumentPrefs CapturePrefsFromSlot(YargPlayer slot, PartyInstrumentPrefs fallback)
        {
            var p = slot.Profile;
            var baseline = _baselines.TryGetValue(p.Id, out var b) ? b : null;

            string preferredInst = fallback?.PreferredInstrument ?? "";
            if (p.GameMode == GameMode.Vocals || p.GameMode == GameMode.PartyVocals)
            {
                preferredInst = p.PartyVocalsChartPreference == PartyVocalsChartPreference.Harmony ? "Harmony" : "Vocals";
            }
            else
            {
                preferredInst = p.CurrentInstrument.ToString();
            }

            var mods = new List<string>();
            foreach (Modifier m in Enum.GetValues(typeof(Modifier)))
            {
                if (m == Modifier.None) continue;
                if ((p.CurrentModifiers & m) == m)
                {
                    mods.Add(m.ToString());
                }
            }
            mods.Sort(StringComparer.Ordinal);

            long baseCal = baseline != null ? baseline.InputCalibrationMilliseconds : 0;
            long deltaCal = Math.Max(-200L, Math.Min(200L, p.InputCalibrationMilliseconds - baseCal));

            string spAct = p.StarPowerActivationType.ToString();
            if (spAct == "Freestyle" || spAct == "RightmostLane")
            {
                spAct = "RightmostNote";
            }

            return new PartyInstrumentPrefs
            {
                PreferredInstrument = preferredInst,
                Difficulty = (p.DifficultyFallback == Difficulty.ExpertPlus ? Difficulty.Expert : p.DifficultyFallback).ToString(),
                NoteSpeed = (float)Math.Round(Mathf.Clamp(p.NoteSpeed, 1.0f, 15.0f), 2),
                HighwayLength = (float)Math.Round(Mathf.Clamp(p.HighwayLength, 0.5f, 2.0f), 2),
                LeftyFlip = p.LeftyFlip,
                Modifiers = mods,
                StarPowerActivation = spAct,
                OpenLaneDisplay = p.OpenLaneDisplayType.ToString(),
                RangeEnabled = p.RangeEnabled,
                ProKeysChordNames = p.ProKeysChordNames,
                UseCymbalModels = p.UseCymbalModels,
#pragma warning disable CS0618
                SplitProTomsAndCymbals = p.SplitProTomsAndCymbals,
                SwapSnareAndHiHat = p.SwapSnareAndHiHat,
                SwapCrashAndRide = p.SwapCrashAndRide,
#pragma warning restore CS0618
                InputCalibrationMs = deltaCal
            };
        }

        private static bool PrefsEqual(PartyInstrumentPrefs a, PartyInstrumentPrefs b)
        {
            if (a == null || b == null) return false;
            if (!string.Equals(a.PreferredInstrument ?? "", b.PreferredInstrument ?? "", StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.Equals(a.Difficulty ?? "", b.Difficulty ?? "", StringComparison.OrdinalIgnoreCase)) return false;
            if (Math.Abs(a.NoteSpeed - b.NoteSpeed) > 0.005f) return false;
            if (Math.Abs(a.HighwayLength - b.HighwayLength) > 0.005f) return false;
            if (a.LeftyFlip != b.LeftyFlip) return false;
            if (!string.Equals(a.StarPowerActivation ?? "", b.StarPowerActivation ?? "", StringComparison.OrdinalIgnoreCase)) return false;
            if (!string.Equals(a.OpenLaneDisplay ?? "", b.OpenLaneDisplay ?? "", StringComparison.OrdinalIgnoreCase)) return false;
            if (a.RangeEnabled != b.RangeEnabled) return false;
            if (a.ProKeysChordNames != b.ProKeysChordNames) return false;
            if (a.UseCymbalModels != b.UseCymbalModels) return false;
            if (a.SplitProTomsAndCymbals != b.SplitProTomsAndCymbals) return false;
            if (a.SwapSnareAndHiHat != b.SwapSnareAndHiHat) return false;
            if (a.SwapCrashAndRide != b.SwapCrashAndRide) return false;
            if (a.InputCalibrationMs != b.InputCalibrationMs) return false;

            var am = a.Modifiers != null ? a.Modifiers.OrderBy(x => x, StringComparer.Ordinal).ToList() : new List<string>();
            var bm = b.Modifiers != null ? b.Modifiers.OrderBy(x => x, StringComparer.Ordinal).ToList() : new List<string>();
            return am.SequenceEqual(bm, StringComparer.OrdinalIgnoreCase);
        }

        public static void SyncSlotPrefsToServerIfChanged(YargPlayer slot)
        {
            if (!PartySettingsManager.AccountsModeEnabled || slot?.Profile == null || slot.Profile.IsBot) return;
            EnsureSlotInitialized(slot);

            var acct = GetAssignedAccount(slot);
            if (acct == null)
            {
                // Guest: persist in-game Overshell tweaks for this session
                _guestLeftyFlip[slot.Profile.Id] = slot.Profile.LeftyFlip;
                var prevGuest = _guestSessionOverrides.TryGetValue(slot.Profile.Id, out var g) ? g : null;
                _guestSessionOverrides[slot.Profile.Id] = CapturePrefsFromSlot(slot, prevGuest);
                return;
            }

            string family = GameModeToFamily(slot.Profile.GameMode);
            acct.Prefs.TryGetValue(family, out var existing);
            var captured = CapturePrefsFromSlot(slot, existing);
            if (existing != null && PrefsEqual(existing, captured))
            {
                return;
            }

            acct.Prefs[family] = captured;
            _recentLocalPrefsSyncUtc[acct.Id] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _ = PushAccountPrefsToServerAsync(acct.Id, family, captured);
        }

        public static void CaptureAndSyncActiveSlotsBeforeSave()
        {
            if (!PartySettingsManager.AccountsModeEnabled) return;
            foreach (var player in PlayerContainer.Players)
            {
                if (player?.Profile == null || player.Profile.IsBot) continue;
                SyncSlotPrefsToServerIfChanged(player);
            }
        }

        private static async Task PushAccountPrefsToServerAsync(Guid accountId, string family, PartyInstrumentPrefs prefs)
        {
            try
            {
                var payload = new JObject
                {
                    ["accountId"] = accountId.ToString(),
                    ["family"] = family,
                    ["prefs"] = new JObject
                    {
                        ["preferredInstrument"] = prefs.PreferredInstrument ?? "",
                        ["difficulty"] = prefs.Difficulty ?? "Medium",
                        ["noteSpeed"] = prefs.NoteSpeed,
                        ["highwayLength"] = prefs.HighwayLength,
                        ["leftyFlip"] = prefs.LeftyFlip,
                        ["modifiers"] = new JArray(prefs.Modifiers ?? new List<string>()),
                        ["starPowerActivation"] = prefs.StarPowerActivation ?? "RightmostNote",
                        ["openLaneDisplay"] = prefs.OpenLaneDisplay ?? "IfChartContainsOpens",
                        ["rangeEnabled"] = prefs.RangeEnabled,
                        ["proKeysChordNames"] = prefs.ProKeysChordNames,
                        ["useCymbalModels"] = prefs.UseCymbalModels,
                        ["splitProTomsAndCymbals"] = prefs.SplitProTomsAndCymbals,
                        ["swapSnareAndHiHat"] = prefs.SwapSnareAndHiHat,
                        ["swapCrashAndRide"] = prefs.SwapCrashAndRide,
                        ["inputCalibrationMs"] = prefs.InputCalibrationMs
                    }
                };
                var content = new StringContent(payload.ToString(Formatting.None), Encoding.UTF8, "application/json");
                var resp = await Http.PostAsync($"{PartySettingsManager.ServerBaseUrl}/api/accounts/prefs/sync", content).ConfigureAwait(false);
                if (!resp.IsSuccessStatusCode)
                {
                    YargRoomBridgePlugin.Log?.LogWarning($"Failed to sync Overshell prefs for {accountId} ({family}): HTTP {(int)resp.StatusCode}");
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogDebug($"Overshell prefs sync failed: {ex.Message}");
            }
        }

        public static void RestoreBaselinesForSave()
        {
            RestoreAllBaselines();
        }

        public static void ReapplyOverlaysAfterSave()
        {
            if (!PartySettingsManager.AccountsModeEnabled) return;
            foreach (var player in PlayerContainer.Players)
            {
                if (player?.Profile == null || player.Profile.IsBot) continue;
                var acct = GetAssignedAccount(player);
                if (acct != null) ApplyAccountPrefsToSlot(player, acct);
                else ApplyGuestDefaultsToSlotInternal(player, applySessionOverrides: true);
            }
        }

        private static void RestoreAllBaselines()
        {
            try
            {
                foreach (var player in PlayerContainer.Players)
                {
                    if (player?.Profile == null) continue;
                    if (_baselines.TryGetValue(player.Profile.Id, out var baseline))
                    {
                        baseline.Restore(player.Profile);
                    }
                }
            }
            catch
            {
            }
        }

        public static void OnPartyAccountsModeToggled(bool enabled)
        {
            if (enabled)
            {
                foreach (var player in PlayerContainer.Players)
                {
                    EnsureSlotInitialized(player);
                    var acct = GetAssignedAccount(player);
                    if (acct != null) ApplyAccountPrefsToSlot(player, acct);
                    else ApplyGuestDefaultsToSlot(player);
                }
                TriggerBackgroundRefresh();
            }
            else
            {
                RestoreAllBaselines();
            }

            HostControlManager.RefreshActivePlayersHud();
            try { DeviceMenuManager.RefreshAllUiForModeToggle(); } catch { }
        }

        private static void OnPlayerRemoved(YargPlayer player)
        {
            if (player?.Profile == null) return;
            var id = player.Profile.Id;
            _slotAssignments.Remove(id);
            _baselines.Remove(id);
            _guestLeftyFlip.Remove(id);
            _guestSessionOverrides.Remove(id);
        }

        public static void HandleRecordScore(GameRecord gameRecord, List<PlayerScoreRecord> playerEntries)
        {
            if (!PartySettingsManager.AccountsModeEnabled || gameRecord == null || playerEntries == null || playerEntries.Count == 0)
            {
                return;
            }

            // Inspect GameManager safely to skip Practice mode and capture BaseScore/GoldStarScore/PlayerHasFailed
            bool playerHasFailed = false;
            var chartRefsBySlot = new Dictionary<Guid, (int baseScore, int goldStarScore)>();
            try
            {
                var gm = UnityEngine.Object.FindFirstObjectByType<YARG.Gameplay.GameManager>();
                if (gm != null)
                {
                    if (gm.IsPractice)
                    {
                        return;
                    }
                    playerHasFailed = gm.PlayerHasFailed;

                    if (gm.Players != null)
                    {
                        foreach (var bp in gm.Players)
                        {
                            if (bp?.Player?.Profile == null) continue;
                            int baseScore = 0;
                            int goldStarScore = 0;
                            try
                            {
                                var engObj = bp.BaseEngine;
                                if (engObj != null)
                                {
                                    var engType = engObj.GetType();
                                    var baseProp = engType.GetProperty("BaseScore", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
                                    if (baseProp != null)
                                    {
                                        baseScore = Convert.ToInt32(baseProp.GetValue(engObj));
                                    }
                                    else
                                    {
                                        var baseField = engType.GetField("BaseScore", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
                                        if (baseField != null) baseScore = Convert.ToInt32(baseField.GetValue(engObj));
                                    }

                                    var starField = engType.GetField("StarScoreThresholds", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
                                    object starVal = starField?.GetValue(engObj);
                                    if (starVal == null)
                                    {
                                        var starProp = engType.GetProperty("StarScoreThresholds", System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic);
                                        starVal = starProp?.GetValue(engObj);
                                    }
                                    if (starVal is Array arr && arr.Length > 0)
                                    {
                                        goldStarScore = Convert.ToInt32(arr.GetValue(arr.Length - 1));
                                    }
                                }
                            }
                            catch
                            {
                            }
                            chartRefsBySlot[bp.Player.Profile.Id] = (baseScore, goldStarScore);
                        }
                    }
                }
            }
            catch
            {
            }

            string matchId = Guid.NewGuid().ToString();
            var toUpload = new List<object>();
            string songHashHex = gameRecord.SongChecksum != null
                ? BitConverter.ToString(gameRecord.SongChecksum).Replace("-", "")
                : "";
            long playedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

            foreach (var entry in playerEntries)
            {
                if (entry == null || entry.IsReplay) continue;

                var slotId = entry.PlayerId;
                var slot = PlayerContainer.Players.FirstOrDefault(p => p?.Profile != null && p.Profile.Id == slotId);
                if (slot != null && slot.Profile.IsBot)
                {
                    continue;
                }

                var acct = GetAssignedAccountBySlotId(slotId);
                if (acct != null)
                {
                    float pct = entry.Percent ?? entry.GetPercent();
                    if (pct <= 1.01f) pct *= 100f;

                    string modifiersStr = "";
                    if (slot?.Profile != null && slot.Profile.CurrentModifiers != Modifier.None)
                    {
                        modifiersStr = slot.Profile.CurrentModifiers.ToString();
                    }

                    var presetId = entry.EnginePresetId;
                    string presetName = GetEnginePresetName(presetId);
                    bool isStandardEngine = IsStandardRankedEngine(presetId);
                    int baseScore = 0;
                    int goldStarScore = 0;
                    if (chartRefsBySlot.TryGetValue(slotId, out var refs))
                    {
                        baseScore = refs.baseScore;
                        goldStarScore = refs.goldStarScore;
                    }

                    var effectiveInst = entry.Instrument == Instrument.PartyVocals
                        ? (entry.VocalChartSource ?? slot?.VocalSession?.SourceInstrument ?? Instrument.Vocals)
                        : entry.Instrument;

                    toUpload.Add(new
                    {
                        accountId = acct.Id.ToString(),
                        songHash = songHashHex,
                        songName = gameRecord.SongName ?? "Unknown Song",
                        songArtist = gameRecord.SongArtist ?? "",
                        songCharter = gameRecord.SongCharter ?? "",
                        instrument = effectiveInst.ToString(),
                        vocalChartSelection = entry.VocalChartSelection?.ToString() ?? "",
                        difficulty = entry.Difficulty.ToString(),
                        score = entry.Score,
                        stars = (int)entry.Stars,
                        percent = Math.Round(pct, 2),
                        notesHit = entry.NotesHit,
                        notesMissed = entry.NotesMissed,
                        isFc = entry.IsFc,
                        songSpeed = gameRecord.SongSpeed,
                        modifiers = modifiersStr,
                        enginePresetId = presetId.ToString(),
                        enginePresetName = presetName,
                        isStandardEngine = isStandardEngine,
                        baseScore = baseScore,
                        goldStarScore = goldStarScore,
                        playerHasFailed = playerHasFailed,
                        hasBots = gameRecord.HasBots,
                        playedAt = playedAtMs
                    });

                    try
                    {
                        ScoreContainer.RecordPlayerInfo(acct.Id, acct.DisplayName);
                    }
                    catch
                    {
                    }
                    entry.PlayerId = acct.Id;
                }
                else
                {
                    try
                    {
                        ScoreContainer.RecordPlayerInfo(GuestGuid, "Guest");
                    }
                    catch
                    {
                    }
                    entry.PlayerId = GuestGuid;
                }
            }

            if (toUpload.Count > 0)
            {
                string json = JsonConvert.SerializeObject(new
                {
                    matchId = matchId,
                    bandScore = gameRecord.BandScore,
                    bandStars = (int)gameRecord.BandStars,
                    scores = toUpload
                });
                _ = PostScoresAsync(json);
            }
        }

        private static async Task PostScoresAsync(string jsonBody)
        {
            try
            {
                using var content = new StringContent(jsonBody, Encoding.UTF8, "application/json");
                await Http.PostAsync($"{PartySettingsManager.ServerBaseUrl}/api/accounts/scores", content).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Failed to upload party account scores: {ex.Message}");
            }
        }

        public static string GameModeToFamily(GameMode mode)
        {
            switch (mode)
            {
                case GameMode.SixFretGuitar:
                    return "sixFret";
                case GameMode.FourLaneDrums:
                case GameMode.FiveLaneDrums:
                case GameMode.EliteDrums:
                    return "drums";
                case GameMode.Vocals:
                case GameMode.PartyVocals:
                    return "vocals";
                case GameMode.ProKeys:
                    return "keys";
                default:
                    return "guitar";
            }
        }

        public static bool IsInstrumentCompatibleWithGameMode(Instrument inst, GameMode mode)
        {
            switch (mode)
            {
                case GameMode.FiveFretGuitar:
                    return inst == Instrument.FiveFretGuitar ||
                           inst == Instrument.FiveFretBass ||
                           inst == Instrument.FiveFretRhythm ||
                           inst == Instrument.FiveFretCoopGuitar ||
                           inst == Instrument.Keys;
                case GameMode.SixFretGuitar:
                    return inst == Instrument.SixFretGuitar ||
                           inst == Instrument.SixFretBass ||
                           inst == Instrument.SixFretRhythm ||
                           inst == Instrument.SixFretCoopGuitar ||
                           inst == Instrument.SixLaneKeys ||
                           inst == Instrument.FiveFretGuitar ||
                           inst == Instrument.FiveFretBass ||
                           inst == Instrument.FiveFretRhythm ||
                           inst == Instrument.FiveFretCoopGuitar ||
                           inst == Instrument.Keys;
                case GameMode.FourLaneDrums:
                    return inst == Instrument.FourLaneDrums || inst == Instrument.ProDrums;
                case GameMode.FiveLaneDrums:
                    return inst == Instrument.FiveLaneDrums;
                case GameMode.EliteDrums:
                    return inst == Instrument.EliteDrums || inst == Instrument.FourLaneDrums || inst == Instrument.ProDrums || inst == Instrument.FiveLaneDrums;
                case GameMode.ProKeys:
                    return inst == Instrument.ProKeys || inst == Instrument.Keys;
                case GameMode.Vocals:
                case GameMode.PartyVocals:
                    return inst == Instrument.PartyVocals || inst == Instrument.Vocals || inst == Instrument.Harmony;
                default:
                    return false;
            }
        }
    }
}
