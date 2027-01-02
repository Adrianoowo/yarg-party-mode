using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Cysharp.Threading.Tasks;
using Discord;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using YARG;
using YARG.Core;
using YARG.Core.Song;
using YARG.Core.Utility;
using YARG.Integration;
using YARG.Player;
using YARG.Settings;

namespace YargRoomBridge
{
    internal static class DiscordRpcManager
    {
        private const string YargIconKey = "icon_stable";
        private const string YargIconText = "Yet Another Rhythm Game";
        private const int DiscordMaxFieldBytes = 128;
        // Discord.ActivityAssets.LargeImage uses [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)],
        // so strings longer than 127 UTF-8 bytes are silently truncated and break Discord's image proxy.
        private const int DiscordMaxImageBytes = 127;

        private static readonly FieldInfo DiscordField =
            typeof(DiscordController).GetField("_discord", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo ActivityField =
            typeof(DiscordController).GetField("_activity", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo AlbumUrlField =
            typeof(DiscordController).GetField("_albumUrl", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo SetActivityMethod =
            typeof(DiscordController).GetMethod("SetActivity", BindingFlags.Instance | BindingFlags.NonPublic);

        private static readonly HttpClient Http = CreateHttpClient();
        private static readonly Dictionary<string, string> AlbumArtCache =
            new(StringComparer.OrdinalIgnoreCase);
        private static readonly object CacheLock = new();

        private static readonly Regex BracketTagRegex = new(@"\s*[\[\(][^\]\)]*[\]\)]\s*", RegexOptions.Compiled);
        private static readonly Regex NonAlnumRegex = new(@"[^a-z0-9]+", RegexOptions.Compiled);

        private static int _requestVersion;
        private static string _activeSongKey;
        private static string _activeAlbumUrl;
        private static SongEntry _activeSong;
        private static bool _activePaused;

        private static HttpClient CreateHttpClient()
        {
            var client = new HttpClient
            {
                Timeout = TimeSpan.FromSeconds(8)
            };
            client.DefaultRequestHeaders.UserAgent.ParseAdd("YARG-Room-Bridge/1.0");
            return client;
        }

        [HarmonyPatch(typeof(DiscordController), "LoadAlbumArt")]
        [HarmonyPrefix]
        private static bool LoadAlbumArt_Prefix(ref UniTask __result)
        {
            // Replace YARG's broken POST https://api.enchor.us/album-art (returns 404).
            __result = UniTask.CompletedTask;
            return false;
        }

        [HarmonyPatch(typeof(DiscordController), "UpdateActivityWithAlbumArt")]
        [HarmonyPrefix]
        private static bool UpdateActivityWithAlbumArt_Prefix()
        {
            // Prevent YARG's original helper from overwriting SmallImage/SmallText/LargeText.
            return false;
        }

        [HarmonyPatch(typeof(DiscordController), "OnGameStateChange")]
        [HarmonyPostfix]
        private static void OnGameStateChange_Postfix(DiscordController __instance, GameStateFetcher.State state)
        {
            try
            {
                if (__instance == null || DiscordField?.GetValue(__instance) == null)
                {
                    return;
                }

                // Respect user's Discord Rich Presence privacy mode.
                var mode = SettingsManager.Settings?.DiscordRichPresence?.Value ?? DiscordRichPresenceMode.Show;
                if (mode == DiscordRichPresenceMode.Hide)
                {
                    return;
                }

                if (state.CurrentScene != SceneIndex.Gameplay ||
                    mode == DiscordRichPresenceMode.Limited ||
                    state.SongEntry == null)
                {
                    ResetActiveSong();
                    return;
                }

                var song = state.SongEntry;
                string songName = SafeStr(song.Name);
                string songArtist = SafeStr(song.Artist);
                string songAlbum = SafeStr(song.Album);
                string songCharter = SafeStr(song.Charter);
                string songKey = BuildSongKey(songArtist, songName, songAlbum);

                bool isNewSong = !string.Equals(_activeSongKey, songKey, StringComparison.OrdinalIgnoreCase);
                _activeSong = song;
                _activePaused = state.Paused;

                if (isNewSong)
                {
                    _activeSongKey = songKey;
                    _activeAlbumUrl = null;
                    _requestVersion++;

                    string cachedUrl;
                    bool hasCache;
                    lock (CacheLock)
                    {
                        hasCache = AlbumArtCache.TryGetValue(songKey, out cachedUrl);
                    }

                    if (hasCache)
                    {
                        _activeAlbumUrl = cachedUrl;
                    }
                    else
                    {
                        int version = _requestVersion;
                        _ = FetchAndApplyAlbumArtAsync(__instance, version, songKey, songName, songArtist, songAlbum, songCharter);
                    }
                }

                ApplyEnhancedActivity(__instance, song, state.Paused, _activeAlbumUrl);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"DiscordRpcManager OnGameStateChange error: {ex.Message}");
            }
        }

        private static void ResetActiveSong()
        {
            _requestVersion++;
            _activeSongKey = null;
            _activeAlbumUrl = null;
            _activeSong = null;
            _activePaused = false;
        }

        private static async Task FetchAndApplyAlbumArtAsync(
            DiscordController controller,
            int version,
            string songKey,
            string songName,
            string songArtist,
            string songAlbum,
            string songCharter)
        {
            string resolvedUrl = null;
            try
            {
                resolvedUrl = await ResolveAlbumArtUrlAsync(songName, songArtist, songAlbum, songCharter)
                    .ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogDebug($"Discord album art lookup failed for '{songArtist} - {songName}': {ex.Message}");
            }

            lock (CacheLock)
            {
                AlbumArtCache[songKey] = resolvedUrl;
            }

            MainThreadDispatcher.Enqueue(() =>
            {
                if (version != _requestVersion || controller == null || _activeSong == null)
                {
                    return;
                }

                if (DiscordField?.GetValue(controller) == null)
                {
                    return;
                }

                _activeAlbumUrl = resolvedUrl;
                AlbumUrlField?.SetValue(controller, resolvedUrl);

                if (!string.IsNullOrEmpty(resolvedUrl))
                {
                    YargRoomBridgePlugin.Log?.LogInfo($"Discord RPC album art resolved for '{songArtist} - {songName}': {resolvedUrl}");
                }

                ApplyEnhancedActivity(controller, _activeSong, _activePaused, resolvedUrl);
            });
        }

        private static void ApplyEnhancedActivity(
            DiscordController controller,
            SongEntry song,
            bool paused,
            string albumUrl)
        {
            if (ActivityField == null || SetActivityMethod == null)
            {
                return;
            }

            var activity = (Activity)ActivityField.GetValue(controller);

            string songName = SafeStr(song.Name);
            string songArtist = SafeStr(song.Artist);
            string songAlbum = SafeStr(song.Album);

            string details = string.IsNullOrWhiteSpace(songArtist)
                ? songName
                : $"{songName} - {songArtist}";
            activity.Details = ClampUtf8(details, DiscordMaxFieldBytes);

            string playerSummary = BuildInstrumentDifficultySummary();
            string state;
            if (paused)
            {
                state = string.IsNullOrWhiteSpace(playerSummary)
                    ? "Paused"
                    : $"Paused • {playerSummary}";
            }
            else if (!string.IsNullOrWhiteSpace(playerSummary))
            {
                state = !string.IsNullOrWhiteSpace(songAlbum)
                    ? $"{playerSummary} • {songAlbum}"
                    : playerSummary;

                // Keep the full instrument/difficulty visible even if the album name is very long.
                if (Encoding.UTF8.GetByteCount(state) > DiscordMaxFieldBytes)
                {
                    state = playerSummary;
                }
            }
            else
            {
                state = !string.IsNullOrWhiteSpace(songAlbum) ? songAlbum : "Playing";
            }
            activity.State = ClampUtf8(state, DiscordMaxFieldBytes);

            string validAlbumUrl = IsValidDiscordImageUrl(albumUrl) ? albumUrl : null;
            if (validAlbumUrl != null)
            {
                activity.Assets.LargeImage = validAlbumUrl;
                activity.Assets.LargeText = ClampUtf8(
                    !string.IsNullOrWhiteSpace(songAlbum) ? songAlbum : details,
                    DiscordMaxFieldBytes);
                activity.Assets.SmallImage = YargIconKey;
                activity.Assets.SmallText = YargIconText;
            }
            else
            {
                activity.Assets.LargeImage = YargIconKey;
                activity.Assets.LargeText = YargIconText;
                activity.Assets.SmallImage = string.Empty;
                activity.Assets.SmallText = string.Empty;
            }

            AlbumUrlField?.SetValue(controller, validAlbumUrl);
            ActivityField.SetValue(controller, activity);
            SetActivityMethod.Invoke(controller, new object[] { activity });
        }

        private static string BuildInstrumentDifficultySummary()
        {
            var players = PlayerContainer.Players;
            if (players == null || players.Count == 0)
            {
                return string.Empty;
            }

            var active = players
                .Where(p => p != null && !p.SittingOut && p.Profile != null)
                .ToList();

            if (active.Count == 0)
            {
                return string.Empty;
            }

            var humans = active.Where(p => !p.Profile.IsBot).ToList();
            var list = humans.Count > 0 ? humans : active;

            var parts = new List<string>(list.Count);
            foreach (var p in list)
            {
                string diff = FormatDifficulty(p.Profile.CurrentDifficulty);
                string inst = FormatPlayerInstrument(p);
                string label = string.IsNullOrEmpty(diff) ? inst : $"{diff} {inst}";
                if (p.Profile.IsBot && humans.Count == 0)
                {
                    label += " (Bot)";
                }
                parts.Add(label);
            }

            if (parts.Count == 1)
            {
                return parts[0];
            }

            // Join multiple players nicely while respecting Discord's 128-byte limit.
            const string sep = " | ";
            string joined = string.Join(sep, parts);
            if (Encoding.UTF8.GetByteCount(joined) <= DiscordMaxFieldBytes)
            {
                return joined;
            }

            var sb = new StringBuilder();
            for (int i = 0; i < parts.Count; i++)
            {
                int remaining = parts.Count - i;
                string suffix = remaining > 1 ? $" +{remaining} more" : string.Empty;
                string candidate = sb.Length == 0
                    ? parts[i]
                    : sb + sep + parts[i];

                if (Encoding.UTF8.GetByteCount(candidate + (i + 1 < parts.Count ? $" +{parts.Count - i - 1} more" : string.Empty)) <= DiscordMaxFieldBytes)
                {
                    sb.Clear();
                    sb.Append(candidate);
                }
                else
                {
                    sb.Append(suffix);
                    break;
                }
            }

            return sb.ToString();
        }

        private static string FormatPlayerInstrument(YargPlayer player)
        {
            if (player?.Profile == null) return string.Empty;
            if (player.Profile.CurrentInstrument == Instrument.PartyVocals)
            {
                if (player.VocalSession != null)
                {
                    return player.VocalSession.SourceInstrument == Instrument.Harmony ? "Harmonies" : "Vocals";
                }
                return player.Profile.PartyVocalsChartPreference == PartyVocalsChartPreference.Harmony
                    ? "Harmonies"
                    : "Vocals";
            }
            return FormatInstrument(player.Profile.CurrentInstrument);
        }

        private static string FormatInstrument(Instrument instrument)
        {
            return instrument switch
            {
                Instrument.FiveFretGuitar => "Guitar",
                Instrument.FiveFretBass => "Bass",
                Instrument.FiveFretRhythm => "Rhythm",
                Instrument.FiveFretCoopGuitar => "Co-op Guitar",
                Instrument.Keys => "Keys",
                Instrument.SixFretGuitar => "6-Fret Guitar",
                Instrument.SixFretBass => "6-Fret Bass",
                Instrument.SixFretRhythm => "6-Fret Rhythm",
                Instrument.SixFretCoopGuitar => "6-Fret Co-op",
                Instrument.SixLaneKeys => "6-Lane Keys",
                Instrument.FourLaneDrums => "Drums",
                Instrument.ProDrums => "Pro Drums",
                Instrument.FiveLaneDrums => "5-Lane Drums",
                Instrument.EliteDrums => "Elite Drums",
                Instrument.ProGuitar_17Fret => "Pro Guitar",
                Instrument.ProGuitar_22Fret => "Pro Guitar",
                Instrument.ProBass_17Fret => "Pro Bass",
                Instrument.ProBass_22Fret => "Pro Bass",
                Instrument.ProKeys => "Pro Keys",
                Instrument.Vocals => "Vocals",
                Instrument.Harmony => "Harmonies",
                Instrument.PartyVocals => "Vocals",
                Instrument.Band => "Band",
                _ => instrument.ToString()
            };
        }

        private static string FormatDifficulty(Difficulty difficulty)
        {
            return difficulty switch
            {
                Difficulty.Beginner => "Beginner",
                Difficulty.Easy => "Easy",
                Difficulty.Medium => "Medium",
                Difficulty.Hard => "Hard",
                Difficulty.Expert => "Expert",
                Difficulty.ExpertPlus => "Expert+",
                _ => difficulty.ToString()
            };
        }

        private static async Task<string> ResolveAlbumArtUrlAsync(
            string name,
            string artist,
            string album,
            string charter)
        {
            if (string.IsNullOrWhiteSpace(name))
            {
                return null;
            }

            // 1. Deezer Search API: direct image/jpeg CDN URLs that are always 100 bytes
            //    (comfortably within Discord GameSDK's 127-byte LargeImage marshaling limit).
            try
            {
                string deezerUrl = await TryDeezerAlbumArtAsync(name, artist, album).ConfigureAwait(false);
                if (IsValidDiscordImageUrl(deezerUrl))
                {
                    return deezerUrl;
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogDebug($"Deezer album art lookup failed for '{artist} - {name}': {ex.Message}");
            }

            // 2. Chorus Encore fallback: covers custom charts, indie tracks, and video game OSTs (59-byte URLs).
            try
            {
                string enchorUrl = await TryEnchorAlbumArtAsync(name, artist, charter).ConfigureAwait(false);
                if (IsValidDiscordImageUrl(enchorUrl))
                {
                    return enchorUrl;
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogDebug($"Enchor album art lookup failed for '{artist} - {name}': {ex.Message}");
            }

            // 3. iTunes Search API fallback: only usable when the artwork URL fits in 127 bytes.
            try
            {
                string itunesUrl = await TryItunesAlbumArtAsync(name, artist, album).ConfigureAwait(false);
                if (IsValidDiscordImageUrl(itunesUrl))
                {
                    return itunesUrl;
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogDebug($"iTunes album art lookup failed for '{artist} - {name}': {ex.Message}");
            }

            return null;
        }

        private static async Task<string> TryDeezerAlbumArtAsync(string name, string artist, string album)
        {
            string cleanName = CleanSearchTerm(name);
            string cleanArtist = CleanSearchTerm(artist);
            string term = string.IsNullOrWhiteSpace(cleanArtist)
                ? cleanName
                : $"{cleanArtist} {cleanName}";

            if (string.IsNullOrWhiteSpace(term))
            {
                return null;
            }

            string url = $"https://api.deezer.com/search?q={Uri.EscapeDataString(term)}&limit=5";
            using var resp = await Http.GetAsync(url).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return null;
            }

            string json = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            var root = JObject.Parse(json);
            var results = root["data"] as JArray;
            if (results == null || results.Count == 0)
            {
                return null;
            }

            string targetName = Normalize(cleanName);
            string targetArtist = Normalize(cleanArtist);
            string targetAlbum = Normalize(album);

            string bestArt = null;
            int bestScore = int.MinValue;

            foreach (var item in results.OfType<JObject>())
            {
                var albumObj = item["album"] as JObject;
                string artwork = albumObj?.Value<string>("cover_big");
                if (string.IsNullOrWhiteSpace(artwork))
                {
                    artwork = albumObj?.Value<string>("cover_medium");
                }
                if (!IsValidDiscordImageUrl(artwork))
                {
                    continue;
                }

                string rName = Normalize(item.Value<string>("title"));
                string rArtist = Normalize((item["artist"] as JObject)?.Value<string>("name"));
                string rAlbum = Normalize(albumObj?.Value<string>("title"));

                int score = 0;
                if (!string.IsNullOrEmpty(targetName))
                {
                    if (rName == targetName) score += 60;
                    else if (rName.Contains(targetName) || targetName.Contains(rName)) score += 30;
                    else score -= 20;
                }

                if (!string.IsNullOrEmpty(targetArtist))
                {
                    if (rArtist == targetArtist) score += 50;
                    else if (rArtist.Contains(targetArtist) || targetArtist.Contains(rArtist)) score += 25;
                    else score -= 25;
                }

                if (!string.IsNullOrEmpty(targetAlbum))
                {
                    if (rAlbum == targetAlbum) score += 25;
                    else if (rAlbum.Contains(targetAlbum) || targetAlbum.Contains(rAlbum)) score += 12;
                }

                if (score > bestScore)
                {
                    bestScore = score;
                    bestArt = artwork;
                }
            }

            return bestScore >= 40 ? bestArt : null;
        }

        private static async Task<string> TryItunesAlbumArtAsync(string name, string artist, string album)
        {
            string cleanName = CleanSearchTerm(name);
            string cleanArtist = CleanSearchTerm(artist);
            string term = string.IsNullOrWhiteSpace(cleanArtist)
                ? cleanName
                : $"{cleanArtist} {cleanName}";

            if (string.IsNullOrWhiteSpace(term))
            {
                return null;
            }

            string url = $"https://itunes.apple.com/search?term={Uri.EscapeDataString(term)}&entity=song&limit=5";
            using var resp = await Http.GetAsync(url).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return null;
            }

            string json = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            var root = JObject.Parse(json);
            var results = root["results"] as JArray;
            if (results == null || results.Count == 0)
            {
                return null;
            }

            string targetName = Normalize(cleanName);
            string targetArtist = Normalize(cleanArtist);
            string targetAlbum = Normalize(album);

            string bestArt = null;
            int bestScore = int.MinValue;

            foreach (var item in results.OfType<JObject>())
            {
                string artwork = item.Value<string>("artworkUrl100");
                if (string.IsNullOrWhiteSpace(artwork))
                {
                    continue;
                }

                string rName = Normalize(item.Value<string>("trackName"));
                string rArtist = Normalize(item.Value<string>("artistName"));
                string rAlbum = Normalize(item.Value<string>("collectionName"));

                int score = 0;
                if (!string.IsNullOrEmpty(targetName))
                {
                    if (rName == targetName) score += 60;
                    else if (rName.Contains(targetName) || targetName.Contains(rName)) score += 30;
                    else score -= 20;
                }

                if (!string.IsNullOrEmpty(targetArtist))
                {
                    if (rArtist == targetArtist) score += 50;
                    else if (rArtist.Contains(targetArtist) || targetArtist.Contains(rArtist)) score += 25;
                    else score -= 25;
                }

                if (!string.IsNullOrEmpty(targetAlbum))
                {
                    if (rAlbum == targetAlbum) score += 25;
                    else if (rAlbum.Contains(targetAlbum) || targetAlbum.Contains(rAlbum)) score += 12;
                }

                if (score > bestScore)
                {
                    bestScore = score;
                    bestArt = artwork.Replace("100x100bb", "512x512bb");
                }
            }

            // Require at least a reasonable name/artist match and ensure the URL fits in 127 bytes.
            return bestScore >= 40 && IsValidDiscordImageUrl(bestArt) ? bestArt : null;
        }

        private static async Task<string> TryEnchorAlbumArtAsync(string name, string artist, string charter)
        {
            var payload = new JObject
            {
                ["name"] = new JObject
                {
                    ["value"] = CleanSearchTerm(name),
                    ["exact"] = false,
                    ["exclude"] = false
                },
                ["page"] = 1
            };

            string cleanArtist = CleanSearchTerm(artist);
            if (!string.IsNullOrWhiteSpace(cleanArtist))
            {
                payload["artist"] = new JObject
                {
                    ["value"] = cleanArtist,
                    ["exact"] = false,
                    ["exclude"] = false
                };
            }

            using var content = new StringContent(payload.ToString(), Encoding.UTF8, "application/json");
            using var resp = await Http.PostAsync("https://api.enchor.us/search/advanced", content).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                return null;
            }

            string json = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);
            var root = JObject.Parse(json);
            var data = root["data"] as JArray;
            if (data == null || data.Count == 0)
            {
                return null;
            }

            string targetName = Normalize(CleanSearchTerm(name));
            string targetArtist = Normalize(cleanArtist);
            string targetCharter = Normalize(charter);

            string bestMd5 = null;
            int bestScore = int.MinValue;

            foreach (var item in data.OfType<JObject>())
            {
                string md5 = item.Value<string>("albumArtMd5");
                if (string.IsNullOrWhiteSpace(md5))
                {
                    continue;
                }

                string rName = Normalize(item.Value<string>("name"));
                string rArtist = Normalize(item.Value<string>("artist"));
                string rCharter = Normalize(item.Value<string>("charter"));

                int score = 0;
                if (!string.IsNullOrEmpty(targetName))
                {
                    if (rName == targetName) score += 60;
                    else if (rName.Contains(targetName) || targetName.Contains(rName)) score += 30;
                }

                if (!string.IsNullOrEmpty(targetArtist))
                {
                    if (rArtist == targetArtist) score += 50;
                    else if (rArtist.Contains(targetArtist) || targetArtist.Contains(rArtist)) score += 25;
                }

                if (!string.IsNullOrEmpty(targetCharter) && rCharter == targetCharter)
                {
                    score += 40;
                }

                if (score > bestScore)
                {
                    bestScore = score;
                    bestMd5 = md5;
                }
            }

            if (bestScore < 40 || string.IsNullOrWhiteSpace(bestMd5))
            {
                return null;
            }

            string resultUrl = $"https://files.enchor.us/{bestMd5}.jpg";
            return IsValidDiscordImageUrl(resultUrl) ? resultUrl : null;
        }

        private static bool IsValidDiscordImageUrl(string url)
        {
            if (string.IsNullOrWhiteSpace(url))
            {
                return false;
            }

            if (Encoding.UTF8.GetByteCount(url) > DiscordMaxImageBytes)
            {
                return false;
            }

            return Uri.TryCreate(url, UriKind.Absolute, out var uri) &&
                   (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp);
        }

        private static string BuildSongKey(string artist, string name, string album)
        {
            return $"{Normalize(artist)}|{Normalize(name)}|{Normalize(album)}";
        }

        private static string CleanSearchTerm(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return string.Empty;
            }

            string cleaned = BracketTagRegex.Replace(value, " ").Trim();
            return string.IsNullOrWhiteSpace(cleaned) ? value.Trim() : cleaned;
        }

        private static string Normalize(string value)
        {
            if (string.IsNullOrWhiteSpace(value))
            {
                return string.Empty;
            }

            return NonAlnumRegex.Replace(value.ToLowerInvariant(), " ").Trim();
        }

        private static string SafeStr(SortString s)
        {
            string value = s;
            if (string.IsNullOrWhiteSpace(value)) return string.Empty;
            try
            {
                return RichTextUtils.StripRichTextTags(value).Trim();
            }
            catch
            {
                return value.Trim();
            }
        }

        private static string ClampUtf8(string value, int maxBytes)
        {
            if (string.IsNullOrEmpty(value))
            {
                return string.Empty;
            }

            if (Encoding.UTF8.GetByteCount(value) <= maxBytes)
            {
                return value;
            }

            const string ellipsis = "...";
            int limit = maxBytes - ellipsis.Length;
            var sb = new StringBuilder();
            int bytes = 0;

            foreach (char c in value)
            {
                int charBytes = Encoding.UTF8.GetByteCount(new[] { c });
                if (bytes + charBytes > limit)
                {
                    break;
                }
                sb.Append(c);
                bytes += charBytes;
            }

            return sb.Append(ellipsis).ToString();
        }
    }
}
