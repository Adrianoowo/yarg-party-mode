using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using Cysharp.Threading.Tasks;
using Newtonsoft.Json.Linq;
using UnityEngine;
using YARG;
using YARG.Core;
using YARG.Core.IO;
using YARG.Core.Song;
using YARG.Helpers.Extensions;
using YARG.Integration;
using YARG.Menu;
using YARG.Menu.MusicLibrary;
using YARG.Menu.Persistent;
using YARG.Player;
using YARG.Playlists;
using YARG.Song;

namespace YargRoomBridge
{
    public static class YargActions
    {
        private static readonly FieldInfo MenusField =
            typeof(MenuManager).GetField("_menus", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OpenMenusField =
            typeof(MenuManager).GetField("_openMenus", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo TrySelectSongMethod =
            typeof(MusicLibraryMenu).GetMethod("TrySelectCurrentSongPreferNaturalLocation", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo ExitPlaylistViewMethod =
            typeof(MusicLibraryMenu).GetMethod("ExitPlaylistView", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo StopPreviewAsyncMethod =
            typeof(MusicLibraryMenu).GetMethod("StopPreviewAsync", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly MethodInfo RefreshAndReselect2Method =
            typeof(MusicLibraryMenu).GetMethod("RefreshAndReselect", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, new[] { typeof(bool), typeof(bool) }, null);
        private static readonly FieldInfo SidebarField =
            typeof(MusicLibraryMenu).GetField("_sidebar", BindingFlags.Instance | BindingFlags.NonPublic);

        private sealed class HighlightQueueEntry
        {
            public HashWrapper Hash;
            public string RequestedBy;
            public string OwnerKey;
        }

        private static readonly List<HashWrapper> _pendingSetlist = new();
        private static readonly Dictionary<string, string> _requestedBy = new(StringComparer.OrdinalIgnoreCase);
        private static readonly Dictionary<string, string> _requestedByOwner = new(StringComparer.OrdinalIgnoreCase);
        private static readonly List<HighlightQueueEntry> _highlightQueue = new();

        private const int MAX_ALBUM_ART_CACHE = 400;
        private static readonly object _albumArtLock = new();
        private static readonly Dictionary<string, byte[]> _albumArtCache = new(StringComparer.OrdinalIgnoreCase);
        private static readonly Queue<string> _albumArtOrder = new();
        private static readonly HashSet<string> _albumArtMissing = new(StringComparer.OrdinalIgnoreCase);

        private static int _facetsCacheCount = -1;
        private static object _facetsCacheData;

        public static int HighlightQueueCount => GetValidHighlightQueueCount();

        private static bool _hasPendingSetlistOverride;
        private static bool _isRescanning;
        private static string _lastRescanError = "";
        private static GameStateFetcher.State _lastGameState;

        public static void OnGameStateChanged(GameStateFetcher.State state)
        {
            _lastGameState = state;
        }

        public static void TickMainThread()
        {
            if (!_hasPendingSetlistOverride)
            {
                return;
            }

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                ApplyPendingToPlaylist(mlm.ShowPlaylist);
                _hasPendingSetlistOverride = false;
                if (mlm.gameObject.activeInHierarchy)
                {
                    SafeRefreshMusicLibrary(mlm, true);
                }
            }
        }

        public static async Task<object> HandleRequestAsync(
            string method,
            string path,
            Dictionary<string, string> query,
            JObject body)
        {
            if (method == "GET" && path == "/api/state")
            {
                return await MainThreadDispatcher.InvokeAsync(GetState).ConfigureAwait(false);
            }

            if (method == "GET" && path == "/api/library")
            {
                string q = query.TryGetValue("q", out var qv) ? qv : "";
                string inst = query.TryGetValue("instrument", out var iv) ? iv : "";
                string genre = query.TryGetValue("genre", out var gv) ? gv : "";
                string source = query.TryGetValue("source", out var sv) ? sv : "";
                string decade = query.TryGetValue("decade", out var dv) ? dv : "";
                string charter = query.TryGetValue("charter", out var cv) ? cv : "";
                string lengthBucket = query.TryGetValue("length", out var lenV) ? lenV : "";
                string playlistId = query.TryGetValue("playlist", out var plv) ? plv : "";
                string format = query.TryGetValue("format", out var fv) ? fv : "";
                bool fullBand = query.TryGetValue("fullBand", out var fbv) &&
                    (fbv == "1" || string.Equals(fbv, "true", StringComparison.OrdinalIgnoreCase));
                int? yearMin = query.TryGetValue("yearMin", out var ymv) && int.TryParse(ymv, out var ymn) ? ymn : null;
                int? yearMax = query.TryGetValue("yearMax", out var yxv) && int.TryParse(yxv, out var yxn) ? yxn : null;
                int? diffMin = query.TryGetValue("diffMin", out var dmv) && int.TryParse(dmv, out var dmn) ? dmn : null;
                int? diffMax = query.TryGetValue("diffMax", out var dxv) && int.TryParse(dxv, out var dxn) ? dxn : null;
                string sort = query.TryGetValue("sort", out var sortV) ? sortV : "artist";
                string order = query.TryGetValue("order", out var ordV) ? ordV : "";
                int seed = query.TryGetValue("seed", out var seedV) && int.TryParse(seedV, out var seedN) ? seedN : 0;
                int limit = query.TryGetValue("limit", out var lv) && int.TryParse(lv, out var ln) ? ln : 50;
                int offset = query.TryGetValue("offset", out var ov) && int.TryParse(ov, out var on) ? on : 0;
                limit = Math.Clamp(limit, 1, 200);
                offset = Math.Max(0, offset);
                return await MainThreadDispatcher.InvokeAsync(() => SearchLibrary(
                    q, inst, genre, source, decade, yearMin, yearMax, charter, lengthBucket,
                    diffMin, diffMax, playlistId, format, fullBand, sort, order, seed, limit, offset
                )).ConfigureAwait(false);
            }

            if (method == "GET" && path == "/api/library/facets")
            {
                return await MainThreadDispatcher.InvokeAsync(GetLibraryFacets).ConfigureAwait(false);
            }

            if (method == "GET" && path == "/api/album-art")
            {
                string hashStr = query.TryGetValue("hash", out var hv) ? hv : "";
                return await GetAlbumArtAsync(hashStr).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/setlist/add")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                string requestedBy = GetString(body, "requestedBy");
                string ownerKey = GetString(body, "ownerKey");
                return await MainThreadDispatcher.InvokeAsync(() => AddToSetlist(hashStr, requestedBy, ownerKey)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/setlist/remove")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                return await MainThreadDispatcher.InvokeAsync(() => RemoveFromSetlist(hashStr)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/setlist/move")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                string dir = GetString(body, "direction");
                return await MainThreadDispatcher.InvokeAsync(() => MoveInSetlist(hashStr, dir)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/setlist/clear")
            {
                DemoModeManager.RecordActivity();
                return await MainThreadDispatcher.InvokeAsync(ClearSetlist).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/setlist/start")
            {
                DemoModeManager.RecordActivity();
                string playlistId = GetString(body, "playlistId");
                return await MainThreadDispatcher.InvokeAsync(() => StartSetlist(playlistId)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/select")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                string mode = GetString(body, "mode");
                if (string.IsNullOrEmpty(mode)) mode = "highlight";
                return await MainThreadDispatcher.InvokeAsync(() => SelectSong(hashStr, mode)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/highlight/enqueue")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                string requestedBy = GetString(body, "requestedBy");
                string ownerKey = GetString(body, "ownerKey");
                return await MainThreadDispatcher.InvokeAsync(() => EnqueueHighlight(hashStr, requestedBy, ownerKey)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/highlight/remove")
            {
                DemoModeManager.RecordActivity();
                string hashStr = GetString(body, "hash");
                return await MainThreadDispatcher.InvokeAsync(() => RemoveHighlight(hashStr)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/highlight/next")
            {
                DemoModeManager.RecordActivity();
                return await MainThreadDispatcher.InvokeAsync(PopAndHighlightNext).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/highlight/clear")
            {
                DemoModeManager.RecordActivity();
                return await MainThreadDispatcher.InvokeAsync(ClearHighlightQueue).ConfigureAwait(false);
            }

            if (method == "GET" && path == "/api/playlists")
            {
                return await MainThreadDispatcher.InvokeAsync(GetPlaylistsPayload).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/playlists/create")
            {
                DemoModeManager.RecordActivity();
                string name = GetString(body, "name");
                bool fromSetlist = body.Value<bool?>("fromSetlist") ?? false;
                return await MainThreadDispatcher.InvokeAsync(() => CreatePlaylist(name, fromSetlist)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/playlists/add")
            {
                DemoModeManager.RecordActivity();
                string playlistId = GetString(body, "playlistId");
                string hashStr = GetString(body, "hash");
                return await MainThreadDispatcher.InvokeAsync(() => AddSongToPlaylist(playlistId, hashStr)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/playlists/remove")
            {
                DemoModeManager.RecordActivity();
                string playlistId = GetString(body, "playlistId");
                string hashStr = GetString(body, "hash");
                return await MainThreadDispatcher.InvokeAsync(() => RemoveSongFromPlaylist(playlistId, hashStr)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/playlists/delete")
            {
                DemoModeManager.RecordActivity();
                string playlistId = GetString(body, "playlistId");
                return await MainThreadDispatcher.InvokeAsync(() => DeletePlaylist(playlistId)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/playlists/load-to-setlist")
            {
                DemoModeManager.RecordActivity();
                string playlistId = GetString(body, "playlistId");
                bool replace = body.Value<bool?>("replace") ?? true;
                bool start = body.Value<bool?>("start") ?? false;
                return await MainThreadDispatcher.InvokeAsync(() => LoadPlaylistToSetlist(playlistId, replace, start)).ConfigureAwait(false);
            }

            if (method == "GET" && path == "/api/song/find")
            {
                string songPath = query.TryGetValue("path", out var pv) ? pv : "";
                string title = query.TryGetValue("title", out var tv) ? tv : "";
                string artist = query.TryGetValue("artist", out var av) ? av : "";
                string charter = query.TryGetValue("charter", out var cv) ? cv : "";
                return await MainThreadDispatcher.InvokeAsync(() => FindSongPayload(songPath, title, artist, charter)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/rescan")
            {
                DemoModeManager.RecordActivity();
                bool quick = body?.Value<bool?>("quick") ?? false;
                return await MainThreadDispatcher.InvokeAsync(() => TriggerRescan(quick)).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/notify")
            {
                string msg = GetString(body, "message");
                string kind = GetString(body, "kind");
                if (string.IsNullOrEmpty(kind)) kind = "success";
                return await MainThreadDispatcher.InvokeAsync(() =>
                {
                    PartyOverlayManager.ShowNotification(msg, kind);
                    return (object)new { ok = true };
                }).ConfigureAwait(false);
            }

            if (method == "POST" && path == "/api/party/sync")
            {
                var qrObj = body?["qr"] as JObject;
                var accountsArr = body?["accounts"] as JArray;
                return await MainThreadDispatcher.InvokeAsync(() =>
                {
                    if (qrObj != null)
                    {
                        string url = qrObj.Value<string>("url") ?? "";
                        int size = qrObj.Value<int?>("size") ?? 0;
                        string modules = qrObj.Value<string>("modules") ?? "";
                        PartyOverlayManager.UpdateQrMatrix(url, size, modules);
                    }
                    if (accountsArr != null)
                    {
                        PartyAccountManager.UpdateAccountsFromServer(accountsArr);
                    }
                    return (object)new { ok = true };
                }).ConfigureAwait(false);
            }

            throw new BridgeException(404, $"Unknown bridge endpoint: {method} {path}");
        }

        private static string GetString(JObject body, string key)
        {
            if (body == null) return "";
            var tok = body[key];
            return tok == null || tok.Type == JTokenType.Null ? "" : tok.ToString().Trim();
        }

        private static bool IsLoadingActive()
        {
            try
            {
                return LoadingScreen.Instance != null && LoadingScreen.IsActive;
            }
            catch
            {
                return false;
            }
        }

        private static SceneIndex GetCurrentScene()
        {
            try
            {
                if (GlobalVariables.Instance != null)
                {
                    return GlobalVariables.Instance.CurrentScene;
                }
            }
            catch { }
            return _lastGameState.CurrentScene;
        }

        private static Dictionary<MenuManager.Menu, MenuObject> GetMenuDict()
        {
            if (MenuManager.Instance == null || MenusField == null) return null;
            return MenusField.GetValue(MenuManager.Instance) as Dictionary<MenuManager.Menu, MenuObject>;
        }

        private static Stack<MenuManager.Menu> GetOpenMenus()
        {
            if (MenuManager.Instance == null || OpenMenusField == null) return null;
            return OpenMenusField.GetValue(MenuManager.Instance) as Stack<MenuManager.Menu>;
        }

        private static MenuManager.Menu GetTopMenu()
        {
            var stack = GetOpenMenus();
            if (stack != null && stack.Count > 0)
            {
                return stack.Peek();
            }
            return MenuManager.Menu.None;
        }

        internal static MenuManager.Menu GetTopMenuSafe()
        {
            try
            {
                return GetTopMenu();
            }
            catch
            {
                return MenuManager.Menu.None;
            }
        }

        internal static MusicLibraryMenu GetMusicLibraryMenuSafe()
        {
            try
            {
                return GetMusicLibraryMenu();
            }
            catch
            {
                return null;
            }
        }

        private static MusicLibraryMenu GetMusicLibraryMenu()
        {
            var dict = GetMenuDict();
            if (dict != null && dict.TryGetValue(MenuManager.Menu.MusicLibrary, out var menuObj) && menuObj != null)
            {
                return menuObj.GetComponent<MusicLibraryMenu>();
            }
            return UnityEngine.Object.FindFirstObjectByType<MusicLibraryMenu>(FindObjectsInactive.Include);
        }

        private static List<HashWrapper> GetActiveSetlistHashes()
        {
            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                if (_hasPendingSetlistOverride)
                {
                    ApplyPendingToPlaylist(mlm.ShowPlaylist);
                    _hasPendingSetlistOverride = false;
                }
                else
                {
                    SyncPendingFromPlaylist(mlm.ShowPlaylist);
                }
                return mlm.ShowPlaylist.SongHashes.ToList();
            }
            return _pendingSetlist.ToList();
        }

        private static void SyncPendingFromPlaylist(Playlist playlist)
        {
            _pendingSetlist.Clear();
            _pendingSetlist.AddRange(playlist.SongHashes);
        }

        private static void ApplyPendingToPlaylist(Playlist playlist)
        {
            playlist.SongHashes.Clear();
            playlist.SongHashes.AddRange(_pendingSetlist);
        }

        private static SongEntry FindSongByHash(string hashStr)
        {
            if (string.IsNullOrWhiteSpace(hashStr))
            {
                throw new BridgeException(400, "Missing song hash");
            }

            string normalized = hashStr.Trim();
            foreach (var kvp in SongContainer.SongsByHash)
            {
                if (string.Equals(kvp.Key.ToString(), normalized, StringComparison.OrdinalIgnoreCase) &&
                    kvp.Value != null && kvp.Value.Count > 0)
                {
                    return kvp.Value[0];
                }
            }

            throw new BridgeException(404, "Song not found in YARG's loaded library (try Rescan YARG first)");
        }

        private static Playlist FindPlaylistById(string playlistId)
        {
            if (string.IsNullOrWhiteSpace(playlistId))
            {
                throw new BridgeException(400, "Missing playlistId");
            }

            if (string.Equals(playlistId, "favorites", StringComparison.OrdinalIgnoreCase) ||
                (PlaylistContainer.FavoritesPlaylist != null &&
                 string.Equals(PlaylistContainer.FavoritesPlaylist.Id.ToString(), playlistId, StringComparison.OrdinalIgnoreCase)))
            {
                return PlaylistContainer.FavoritesPlaylist;
            }

            foreach (var p in PlaylistContainer.Playlists)
            {
                if (string.Equals(p.Id.ToString(), playlistId, StringComparison.OrdinalIgnoreCase))
                {
                    return p;
                }
            }

            throw new BridgeException(404, "Playlist not found");
        }

        private static int GetSongDrumsIntensity(SongEntry song)
        {
            return Math.Max(
                (int)song[Instrument.ProDrums].Intensity,
                Math.Max((int)song[Instrument.FourLaneDrums].Intensity, (int)song[Instrument.FiveLaneDrums].Intensity)
            );
        }

        private static int GetSongVocalsIntensity(SongEntry song)
        {
            return Math.Max((int)song[Instrument.Vocals].Intensity, (int)song[Instrument.Harmony].Intensity);
        }

        private static int GetSongKeysIntensity(SongEntry song)
        {
            return Math.Max((int)song[Instrument.Keys].Intensity, (int)song[Instrument.ProKeys].Intensity);
        }

        private static int GetDifficultyForFilter(SongEntry song, string instNorm)
        {
            return instNorm switch
            {
                "g" or "guitar" => (int)song[Instrument.FiveFretGuitar].Intensity,
                "b" or "bass" => (int)song[Instrument.FiveFretBass].Intensity,
                "d" or "drums" => GetSongDrumsIntensity(song),
                "v" or "vocals" => GetSongVocalsIntensity(song),
                "k" or "keys" => GetSongKeysIntensity(song),
                _ => (int)song.BandDifficulty
            };
        }

        private static object SerializeSong(SongEntry song, HashSet<string> setlistHashSet = null)
        {
            if (song == null) return null;
            string hash = song.Hash.ToString();
            string requestedBy = _requestedBy.TryGetValue(hash, out var rb) ? rb : "";
            string ownerKey = _requestedByOwner.TryGetValue(hash, out var ok) ? ok : "";
            int year = song.YearAsNumber > 0 ? song.YearAsNumber : 0;
            return new
            {
                hash,
                name = song.Name.Original,
                artist = song.Artist.Original,
                album = song.Album.Original,
                charter = song.Charter.Original,
                source = song.Source.Original,
                genre = song.Genre.Original,
                playlist = song.Playlist.Original,
                year,
                yearText = song.ParsedYear ?? "",
                format = song.SubType.ToString(),
                bandDiff = (int)song.BandDifficulty,
                lengthMs = song.SongLengthMilliseconds,
                requestedBy,
                ownerKey,
                inSetlist = setlistHashSet != null && setlistHashSet.Contains(hash),
                diffs = new
                {
                    band = (int)song.BandDifficulty,
                    guitar = (int)song[Instrument.FiveFretGuitar].Intensity,
                    bass = (int)song[Instrument.FiveFretBass].Intensity,
                    drums = GetSongDrumsIntensity(song),
                    vocals = GetSongVocalsIntensity(song),
                    keys = GetSongKeysIntensity(song),
                },
                instruments = new
                {
                    guitar = song.HasInstrument(Instrument.FiveFretGuitar),
                    bass = song.HasInstrument(Instrument.FiveFretBass),
                    drums = song.HasInstrument(Instrument.FourLaneDrums) || song.HasInstrument(Instrument.ProDrums) || song.HasInstrument(Instrument.FiveLaneDrums),
                    vocals = song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony),
                    keys = song.HasInstrument(Instrument.Keys) || song.HasInstrument(Instrument.ProKeys),
                },
                hasHarmony = song.HasInstrument(Instrument.Harmony),
                hasProDrums = song.HasInstrument(Instrument.ProDrums),
                hasProKeys = song.HasInstrument(Instrument.ProKeys),
            };
        }

        private static List<object> SerializeHashes(List<HashWrapper> hashes, HashSet<string> setlistHashSet = null)
        {
            var result = new List<object>(hashes.Count);
            foreach (var h in hashes)
            {
                if (SongContainer.SongsByHash.TryGetValue(h, out var list) && list != null && list.Count > 0)
                {
                    result.Add(SerializeSong(list[0], setlistHashSet));
                }
            }
            return result;
        }

        private static object SerializePlaylistSummary(Playlist p, bool includeSongs = false)
        {
            if (p == null) return null;
            bool isFavorites = ReferenceEquals(p, PlaylistContainer.FavoritesPlaylist);
            return new
            {
                id = p.Id.ToString(),
                name = p.Name,
                author = p.Author,
                count = p.Count,
                isFavorites,
                songs = includeSongs ? SerializeHashes(p.SongHashes) : null
            };
        }

        private static void PruneSetlistMetadata(HashSet<string> activeHashes)
        {
            if (_requestedBy.Count > 0)
            {
                foreach (var k in _requestedBy.Keys.ToList())
                {
                    if (!activeHashes.Contains(k)) _requestedBy.Remove(k);
                }
            }
            if (_requestedByOwner.Count > 0)
            {
                foreach (var k in _requestedByOwner.Keys.ToList())
                {
                    if (!activeHashes.Contains(k)) _requestedByOwner.Remove(k);
                }
            }
        }

        private static object GetState()
        {
            var scene = GetCurrentScene();
            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
            PruneSetlistMetadata(setlistSet);

            var players = new List<object>();
            try
            {
                foreach (var p in PlayerContainer.Players)
                {
                    var acct = PartySettingsManager.AccountsModeEnabled ? PartyAccountManager.GetAssignedAccount(p) : null;
                    string slotName = PartyAccountManager.GetSlotBaselineName(p);
                    string displayName = PartySettingsManager.AccountsModeEnabled ? PartyAccountManager.GetDisplayName(p) : (p.Profile?.Name ?? "Player");
                    players.Add(new
                    {
                        name = displayName,
                        slotName,
                        accountId = acct != null ? acct.Id.ToString() : "",
                        accountName = acct != null ? acct.DisplayName : "",
                        isGuest = PartySettingsManager.AccountsModeEnabled && !(p.Profile?.IsBot ?? false) && acct == null,
                        isHost = HostControlManager.IsEnabled && HostControlManager.IsCurrentHost(p),
                        instrument = p.Profile?.CurrentInstrument.ToString() ?? "",
                        difficulty = p.Profile?.CurrentDifficulty.ToString() ?? "",
                        isBot = p.Profile?.IsBot ?? false
                    });
                }
            }
            catch { }

            SongEntry currentSong = _lastGameState.SongEntry ?? GlobalVariables.State.CurrentSong;
            var showSongs = GlobalVariables.State.ShowSongs ?? new List<SongEntry>();

            var playlists = new List<object>();
            if (PlaylistContainer.FavoritesPlaylist != null)
            {
                playlists.Add(SerializePlaylistSummary(PlaylistContainer.FavoritesPlaylist, false));
            }
            foreach (var p in PlaylistContainer.Playlists)
            {
                playlists.Add(SerializePlaylistSummary(p, false));
            }

            return new
            {
                connected = true,
                version = GlobalVariables.Instance != null ? GlobalVariables.Instance.CurrentVersion : "v0.15",
                scene = scene.ToString(),
                topMenu = scene == SceneIndex.Menu ? GetTopMenu().ToString() : "None",
                demoMode = DemoModeManager.ModeName,
                paused = _lastGameState.Paused,
                loading = IsLoadingActive(),
                rescanning = _isRescanning,
                lastRescanError = _lastRescanError,
                libraryCount = SongContainer.Count,
                playerCount = players.Count,
                players,
                currentSong = currentSong != null ? SerializeSong(currentSong, setlistSet) : null,
                playingAShow = GlobalVariables.State.PlayingAShow,
                showIndex = GlobalVariables.State.ShowIndex,
                showSongs = showSongs.Select(s => SerializeSong(s, setlistSet)).ToList(),
                setlist = SerializeHashes(setlistHashes, setlistSet),
                highlightQueue = SerializeHighlightQueue(setlistSet),
                playlists
            };
        }

        private static string GetDecadeBucket(int year)
        {
            if (year <= 0) return "unknown";
            if (year < 1960) return "earlier";
            int d = (year / 10) * 10;
            return $"{d}s";
        }

        private static string GetDecadeLabel(string key)
        {
            if (key == "earlier") return "Before 1960";
            if (key == "unknown") return "Unknown Year";
            return key;
        }

        private static object GetLibraryFacets()
        {
            var playlists = new List<object>();
            if (PlaylistContainer.FavoritesPlaylist != null)
            {
                playlists.Add(new
                {
                    id = PlaylistContainer.FavoritesPlaylist.Id.ToString(),
                    name = PlaylistContainer.FavoritesPlaylist.Name,
                    count = PlaylistContainer.FavoritesPlaylist.Count,
                    isFavorites = true,
                });
            }
            foreach (var p in PlaylistContainer.Playlists)
            {
                playlists.Add(new
                {
                    id = p.Id.ToString(),
                    name = p.Name,
                    count = p.Count,
                    isFavorites = false,
                });
            }

            if (_facetsCacheData != null && _facetsCacheCount == SongContainer.Count)
            {
                if (_facetsCacheData is JObject cachedObj)
                {
                    var copy = (JObject)cachedObj.DeepClone();
                    copy["playlists"] = JArray.FromObject(playlists);
                    return copy;
                }
            }

            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var genres = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var sources = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var charters = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var decades = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var formats = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);

            foreach (var song in SongContainer.Songs)
            {
                if (song == null) continue;
                if (!seen.Add(song.Hash.ToString())) continue;

                string g = (song.Genre.Original ?? "").Trim();
                if (!string.IsNullOrEmpty(g)) genres[g] = genres.TryGetValue(g, out var gc) ? gc + 1 : 1;

                string s = (song.Source.Original ?? "").Trim();
                if (!string.IsNullOrEmpty(s)) sources[s] = sources.TryGetValue(s, out var sc) ? sc + 1 : 1;

                string c = (song.Charter.Original ?? "").Trim();
                if (!string.IsNullOrEmpty(c)) charters[c] = charters.TryGetValue(c, out var cc) ? cc + 1 : 1;

                string dk = GetDecadeBucket(song.YearAsNumber);
                decades[dk] = decades.TryGetValue(dk, out var dc) ? dc + 1 : 1;

                string fk = song.SubType is EntryType.CON or EntryType.ExCON ? "con" : song.SubType.ToString().ToLowerInvariant();
                formats[fk] = formats.TryGetValue(fk, out var fc) ? fc + 1 : 1;
            }

            var decadeOrder = decades
                .Select(kv => new { value = kv.Key, label = GetDecadeLabel(kv.Key), count = kv.Value })
                .OrderByDescending(x => x.value == "unknown" ? -2 : x.value == "earlier" ? -1 : int.TryParse(x.value.TrimEnd('s'), out var n) ? n : 0)
                .ToList();

            var payload = JObject.FromObject(new
            {
                totalSongs = seen.Count,
                genres = genres.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
                    .Select(kv => new { value = kv.Key, count = kv.Value }).ToList(),
                sources = sources.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
                    .Select(kv => new { value = kv.Key, count = kv.Value }).ToList(),
                charters = charters.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
                    .Take(250)
                    .Select(kv => new { value = kv.Key, count = kv.Value }).ToList(),
                decades = decadeOrder,
                formats = formats.OrderByDescending(kv => kv.Value).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
                    .Select(kv => new { value = kv.Key, label = kv.Key == "ini" ? "Folder (.ini)" : kv.Key == "sng" ? "Package (.sng)" : "RB3 CON", count = kv.Value }).ToList(),
                playlists
            });

            _facetsCacheCount = SongContainer.Count;
            _facetsCacheData = payload;
            return payload;
        }

        private static int StableHash(string input, int seed)
        {
            unchecked
            {
                int h = 17 + seed * 31;
                if (input != null)
                {
                    for (int i = 0; i < input.Length; i++)
                    {
                        h = h * 31 + input[i];
                    }
                }
                return h;
            }
        }

        private static int CompareNullableString(string a, string b, bool desc)
        {
            bool aEmpty = string.IsNullOrWhiteSpace(a);
            bool bEmpty = string.IsNullOrWhiteSpace(b);
            if (aEmpty && bEmpty) return 0;
            if (aEmpty) return 1;
            if (bEmpty) return -1;
            int cmp = string.Compare(a, b, StringComparison.OrdinalIgnoreCase);
            return desc ? -cmp : cmp;
        }

        private static int CompareNullableInt(int a, int b, int missingMax, bool desc)
        {
            bool aMissing = a <= missingMax;
            bool bMissing = b <= missingMax;
            if (aMissing && bMissing) return 0;
            if (aMissing) return 1;
            if (bMissing) return -1;
            int cmp = a.CompareTo(b);
            return desc ? -cmp : cmp;
        }

        private static int CompareNullableLong(long a, long b, long missingMax, bool desc)
        {
            bool aMissing = a <= missingMax;
            bool bMissing = b <= missingMax;
            if (aMissing && bMissing) return 0;
            if (aMissing) return 1;
            if (bMissing) return -1;
            int cmp = a.CompareTo(b);
            return desc ? -cmp : cmp;
        }

        private static object SearchLibrary(
            string q,
            string instrumentFilter,
            string genreFilter,
            string sourceFilter,
            string decadeFilter,
            int? yearMin,
            int? yearMax,
            string charterFilter,
            string lengthBucket,
            int? diffMin,
            int? diffMax,
            string playlistId,
            string formatFilter,
            bool fullBand,
            string sort,
            string order,
            int seed,
            int limit,
            int offset)
        {
            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);

            HashSet<string> playlistHashSet = null;
            if (!string.IsNullOrWhiteSpace(playlistId))
            {
                try
                {
                    var pl = FindPlaylistById(playlistId);
                    playlistHashSet = new HashSet<string>(pl.SongHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
                }
                catch
                {
                    return new { total = 0, offset, limit, items = new List<object>() };
                }
            }

            string[] tokens = (q ?? "")
                .ToLowerInvariant()
                .Split(new[] { ' ', '-', '_', ',', '.' }, StringSplitOptions.RemoveEmptyEntries);

            string instNorm = (instrumentFilter ?? "").Trim().ToLowerInvariant();
            string genreNorm = (genreFilter ?? "").Trim();
            string sourceNorm = (sourceFilter ?? "").Trim();
            string decadeNorm = (decadeFilter ?? "").Trim().ToLowerInvariant();
            string charterNorm = (charterFilter ?? "").Trim();
            string lengthNorm = (lengthBucket ?? "").Trim().ToLowerInvariant();
            string formatNorm = (formatFilter ?? "").Trim().ToLowerInvariant();
            string sortNorm = (sort ?? "artist").Trim().ToLowerInvariant();

            bool defaultDesc = sortNorm is "year" or "length" or "difficulty";
            bool desc = string.IsNullOrEmpty(order)
                ? defaultDesc
                : string.Equals(order, "desc", StringComparison.OrdinalIgnoreCase);

            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var matched = new List<SongEntry>();

            foreach (var song in SongContainer.Songs)
            {
                if (song == null) continue;
                string hash = song.Hash.ToString();
                if (!seen.Add(hash)) continue;

                if (playlistHashSet != null && !playlistHashSet.Contains(hash)) continue;

                if (!MatchesInstrument(song, instNorm)) continue;

                if (fullBand)
                {
                    bool hasAll = song.HasInstrument(Instrument.FiveFretGuitar)
                        && song.HasInstrument(Instrument.FiveFretBass)
                        && (song.HasInstrument(Instrument.FourLaneDrums) || song.HasInstrument(Instrument.ProDrums) || song.HasInstrument(Instrument.FiveLaneDrums))
                        && (song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony));
                    if (!hasAll) continue;
                }

                if (!string.IsNullOrEmpty(genreNorm) &&
                    !string.Equals((song.Genre.Original ?? "").Trim(), genreNorm, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                if (!string.IsNullOrEmpty(sourceNorm) &&
                    !string.Equals((song.Source.Original ?? "").Trim(), sourceNorm, StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }

                if (!string.IsNullOrEmpty(charterNorm) &&
                    (song.Charter.Original ?? "").IndexOf(charterNorm, StringComparison.OrdinalIgnoreCase) < 0)
                {
                    continue;
                }

                if (!string.IsNullOrEmpty(formatNorm))
                {
                    string f = song.SubType is EntryType.CON or EntryType.ExCON ? "con" : song.SubType.ToString().ToLowerInvariant();
                    if (f != formatNorm) continue;
                }

                int year = song.YearAsNumber;
                if (!string.IsNullOrEmpty(decadeNorm) && GetDecadeBucket(year) != decadeNorm) continue;
                if (yearMin.HasValue && (year <= 0 || year < yearMin.Value)) continue;
                if (yearMax.HasValue && (year <= 0 || year > yearMax.Value)) continue;

                if (!string.IsNullOrEmpty(lengthNorm))
                {
                    long ms = song.SongLengthMilliseconds;
                    bool okLen = lengthNorm switch
                    {
                        "short" => ms > 0 && ms < 180000,
                        "medium" => ms >= 180000 && ms < 300000,
                        "long" => ms >= 300000 && ms < 480000,
                        "marathon" => ms >= 480000,
                        _ => true
                    };
                    if (!okLen) continue;
                }

                if (diffMin.HasValue || diffMax.HasValue)
                {
                    int d = GetDifficultyForFilter(song, instNorm);
                    if (d < 0) continue;
                    if (diffMin.HasValue && d < diffMin.Value) continue;
                    if (diffMax.HasValue && diffMax.Value < 6 && d > diffMax.Value) continue;
                }

                if (tokens.Length > 0)
                {
                    string hay = $"{song.Artist.Original} {song.Name.Original} {song.Album.Original} {song.Charter.Original} {song.Source.Original} {song.Genre.Original} {song.ParsedYear}".ToLowerInvariant();
                    bool ok = true;
                    for (int i = 0; i < tokens.Length; i++)
                    {
                        if (!hay.Contains(tokens[i]))
                        {
                            ok = false;
                            break;
                        }
                    }
                    if (!ok) continue;
                }

                matched.Add(song);
            }

            if (sortNorm == "random")
            {
                matched.Sort((a, b) =>
                {
                    int ha = StableHash(a.Hash.ToString(), seed);
                    int hb = StableHash(b.Hash.ToString(), seed);
                    int cmp = ha.CompareTo(hb);
                    return cmp != 0 ? cmp : string.Compare(a.Name.Original, b.Name.Original, StringComparison.OrdinalIgnoreCase);
                });
            }
            else
            {
                matched.Sort((a, b) =>
                {
                    int cmp = sortNorm switch
                    {
                        "title" or "name" => CompareNullableString(a.Name.Original, b.Name.Original, desc),
                        "album" => CompareNullableString(a.Album.Original, b.Album.Original, desc),
                        "genre" => CompareNullableString(a.Genre.Original, b.Genre.Original, desc),
                        "source" => CompareNullableString(a.Source.Original, b.Source.Original, desc),
                        "charter" => CompareNullableString(a.Charter.Original, b.Charter.Original, desc),
                        "year" => CompareNullableInt(a.YearAsNumber, b.YearAsNumber, 0, desc),
                        "length" => CompareNullableLong(a.SongLengthMilliseconds, b.SongLengthMilliseconds, 0, desc),
                        "difficulty" => CompareNullableInt(GetDifficultyForFilter(a, instNorm), GetDifficultyForFilter(b, instNorm), -1, desc),
                        _ => CompareNullableString(a.Artist.Original, b.Artist.Original, desc)
                    };
                    if (cmp != 0) return cmp;
                    int artistCmp = string.Compare(a.Artist.Original, b.Artist.Original, StringComparison.OrdinalIgnoreCase);
                    if (artistCmp != 0) return artistCmp;
                    return string.Compare(a.Name.Original, b.Name.Original, StringComparison.OrdinalIgnoreCase);
                });
            }

            int total = matched.Count;
            var page = matched.Skip(offset).Take(limit).Select(s => SerializeSong(s, setlistSet)).ToList();

            return new
            {
                total,
                offset,
                limit,
                sort = sortNorm,
                order = desc ? "desc" : "asc",
                items = page
            };
        }

        private static async Task<BridgeBinaryResponse> GetAlbumArtAsync(string hashStr)
        {
            if (string.IsNullOrWhiteSpace(hashStr))
            {
                throw new BridgeException(400, "Missing song hash");
            }
            string key = hashStr.Trim();

            lock (_albumArtLock)
            {
                if (_albumArtCache.TryGetValue(key, out var cachedBytes))
                {
                    return new BridgeBinaryResponse(cachedBytes, "image/jpeg", 200, "public, max-age=604800, immutable");
                }
                if (_albumArtMissing.Contains(key))
                {
                    throw new BridgeException(404, "No album art available");
                }
            }

            var song = await MainThreadDispatcher.InvokeAsync(() => FindSongByHash(key)).ConfigureAwait(false);

            YARGImage image = null;
            try
            {
                image = await Task.Run(() =>
                {
                    try
                    {
                        return song.LoadAlbumData();
                    }
                    catch
                    {
                        return null;
                    }
                }).ConfigureAwait(false);

                if (image == null || image.Width <= 0 || image.Height <= 0)
                {
                    lock (_albumArtLock)
                    {
                        if (_albumArtMissing.Count > 5000) _albumArtMissing.Clear();
                        _albumArtMissing.Add(key);
                    }
                    throw new BridgeException(404, "No album art available");
                }

                var capturedImage = image;
                image = null; // Ownership transferred to main-thread lambda
                byte[] jpgBytes = await MainThreadDispatcher.InvokeAsync(() => EncodeYargImageToJpeg(capturedImage)).ConfigureAwait(false);
                if (jpgBytes == null || jpgBytes.Length == 0)
                {
                    lock (_albumArtLock)
                    {
                        if (_albumArtMissing.Count > 5000) _albumArtMissing.Clear();
                        _albumArtMissing.Add(key);
                    }
                    throw new BridgeException(404, "Failed to decode album art");
                }

                lock (_albumArtLock)
                {
                    if (!_albumArtCache.ContainsKey(key))
                    {
                        while (_albumArtOrder.Count >= MAX_ALBUM_ART_CACHE)
                        {
                            var oldest = _albumArtOrder.Dequeue();
                            _albumArtCache.Remove(oldest);
                        }
                        _albumArtOrder.Enqueue(key);
                    }
                    _albumArtCache[key] = jpgBytes;
                }

                return new BridgeBinaryResponse(jpgBytes, "image/jpeg", 200, "public, max-age=604800, immutable");
            }
            finally
            {
                try { image?.Dispose(); } catch { }
            }
        }

        private static byte[] EncodeYargImageToJpeg(YARGImage image)
        {
            Texture2D srcTex = null;
            Texture2D dstTex = null;
            RenderTexture rt = null;
            RenderTexture prevRt = RenderTexture.active;
            try
            {
                using (image)
                {
                    srcTex = ImageExtensions.LoadTexture(image, false);
                    if (srcTex == null) return null;

                    const int maxDim = 144;
                    int targetW = srcTex.width;
                    int targetH = srcTex.height;
                    if (targetW <= 0 || targetH <= 0) return null;
                    if (targetW > maxDim || targetH > maxDim)
                    {
                        float scale = Math.Min((float)maxDim / targetW, (float)maxDim / targetH);
                        targetW = Math.Max(1, (int)Math.Round(targetW * scale));
                        targetH = Math.Max(1, (int)Math.Round(targetH * scale));
                    }

                    rt = RenderTexture.GetTemporary(targetW, targetH, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                    // YARG stores album textures top-down (RawImage uses uvRect = (0,0,1,-1)), so flip V during blit.
                    Graphics.Blit(srcTex, rt, new Vector2(1f, -1f), new Vector2(0f, 1f));

                    RenderTexture.active = rt;
                    dstTex = new Texture2D(targetW, targetH, TextureFormat.RGB24, false);
                    dstTex.ReadPixels(new Rect(0, 0, targetW, targetH), 0, 0);
                    dstTex.Apply(false, false);
                    return dstTex.EncodeToJPG(82);
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"Album art encode warning: {ex.Message}");
                return null;
            }
            finally
            {
                RenderTexture.active = prevRt;
                if (rt != null) RenderTexture.ReleaseTemporary(rt);
                if (dstTex != null) UnityEngine.Object.Destroy(dstTex);
                if (srcTex != null) UnityEngine.Object.Destroy(srcTex);
            }
        }

        private static bool MatchesInstrument(SongEntry song, string instNorm)
        {
            if (string.IsNullOrEmpty(instNorm) || instNorm == "all") return true;
            return instNorm switch
            {
                "g" or "guitar" => song.HasInstrument(Instrument.FiveFretGuitar),
                "b" or "bass" => song.HasInstrument(Instrument.FiveFretBass),
                "d" or "drums" => song.HasInstrument(Instrument.FourLaneDrums) || song.HasInstrument(Instrument.ProDrums) || song.HasInstrument(Instrument.FiveLaneDrums),
                "v" or "vocals" => song.HasInstrument(Instrument.Vocals) || song.HasInstrument(Instrument.Harmony),
                "k" or "keys" => song.HasInstrument(Instrument.Keys) || song.HasInstrument(Instrument.ProKeys),
                _ => true
            };
        }

        private static void SafeRefreshMusicLibrary(MusicLibraryMenu mlm, bool rebuildNav)
        {
            if (mlm == null || !mlm.gameObject.activeInHierarchy) return;
            try
            {
                if (rebuildNav)
                {
                    mlm.SetNavigationScheme(true);
                }
                if (mlm.MenuState == MenuState.Show || mlm.MenuState == MenuState.PlaylistSelect || mlm.MenuState == MenuState.Playlist)
                {
                    mlm.RefreshAndReselect();
                }
            }
            catch (Exception ex)
            {
                YargRoomBridgePlugin.Log?.LogWarning($"MusicLibrary refresh warning: {ex.Message}");
            }
        }

        private static void SafeToast(string msg, bool error = false, bool info = false)
        {
            try
            {
                if (ToastManager.Instance == null) return;
                if (error) ToastManager.ToastError(msg);
                else if (info) ToastManager.ToastInformation(msg);
                else ToastManager.ToastSuccess(msg);
            }
            catch { }
        }

        private static object AddToSetlist(string hashStr, string requestedBy, string ownerKey)
        {
            var song = FindSongByHash(hashStr);
            string h = song.Hash.ToString();
            bool added = false;

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                if (!mlm.ShowPlaylist.ContainsSong(song))
                {
                    mlm.ShowPlaylist.AddSong(song);
                    added = true;
                }
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, mlm.ShowPlaylist.Count == 1);
            }
            else
            {
                if (!_pendingSetlist.Contains(song.Hash))
                {
                    _pendingSetlist.Add(song.Hash);
                    added = true;
                }
                _hasPendingSetlistOverride = true;
            }

            if (added || !_requestedByOwner.ContainsKey(h))
            {
                if (!string.IsNullOrWhiteSpace(requestedBy))
                {
                    _requestedBy[h] = requestedBy;
                }
                if (!string.IsNullOrWhiteSpace(ownerKey))
                {
                    _requestedByOwner[h] = ownerKey;
                }
            }

            if (added)
            {
                string prefix = !string.IsNullOrWhiteSpace(requestedBy) ? $"{requestedBy} • Added: " : "Added to Setlist: ";
                PartyOverlayManager.ShowNotification($"{prefix}{song.Artist.Original} - {song.Name.Original}", "success");
            }

            var hashes = GetActiveSetlistHashes();
            var set = new HashSet<string>(hashes.Select(x => x.ToString()), StringComparer.OrdinalIgnoreCase);
            return new { ok = true, added, setlist = SerializeHashes(hashes, set) };
        }

        private static object RemoveFromSetlist(string hashStr)
        {
            var song = FindSongByHash(hashStr);
            string h = song.Hash.ToString();
            _requestedBy.Remove(h);
            _requestedByOwner.Remove(h);

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                mlm.ShowPlaylist.RemoveSong(song);
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, mlm.ShowPlaylist.Count == 0);
            }
            else
            {
                _pendingSetlist.Remove(song.Hash);
                _hasPendingSetlistOverride = true;
            }

            var hashes = GetActiveSetlistHashes();
            var set = new HashSet<string>(hashes.Select(x => x.ToString()), StringComparer.OrdinalIgnoreCase);
            return new { ok = true, setlist = SerializeHashes(hashes, set) };
        }

        internal static int GetActiveSetlistCount()
        {
            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                return mlm.ShowPlaylist.Count;
            }
            return _pendingSetlist.Count;
        }

        internal static List<(SongEntry Song, string RequestedBy)> GetActiveSetlistEntries()
        {
            var result = new List<(SongEntry Song, string RequestedBy)>();
            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                var list = mlm.ShowPlaylist.ToList();
                if (list != null)
                {
                    foreach (var song in list)
                    {
                        if (song == null) continue;
                        string h = song.Hash.ToString();
                        _requestedBy.TryGetValue(h, out var req);
                        result.Add((song, req ?? ""));
                    }
                }
                return result;
            }

            foreach (var hash in _pendingSetlist)
            {
                try
                {
                    var song = SongContainer.SongsByHash.TryGetValue(hash, out var list) && list != null && list.Count > 0 ? list[0] : null;
                    if (song == null) continue;
                    string h = hash.ToString();
                    _requestedBy.TryGetValue(h, out var req);
                    result.Add((song, req ?? ""));
                }
                catch
                {
                }
            }
            return result;
        }

        internal static void RemoveSongFromSetlistInternal(SongEntry song)
        {
            if (song == null) return;
            string h = song.Hash.ToString();
            _requestedBy.Remove(h);
            _requestedByOwner.Remove(h);

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                mlm.ShowPlaylist.RemoveSong(song);
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, mlm.ShowPlaylist.Count == 0);
            }
            else
            {
                _pendingSetlist.Remove(song.Hash);
                _hasPendingSetlistOverride = true;
            }

            PartyOverlayManager.ShowNotification($"Removed: {song.Name.Original}", "info");
            SetlistViewerManager.NotifySetlistChanged();
        }

        private static object MoveInSetlist(string hashStr, string direction)
        {
            var song = FindSongByHash(hashStr);
            bool up = string.Equals(direction, "up", StringComparison.OrdinalIgnoreCase);
            bool down = string.Equals(direction, "down", StringComparison.OrdinalIgnoreCase);
            if (!up && !down)
            {
                throw new BridgeException(400, "direction must be 'up' or 'down'");
            }

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                if (mlm.ShowPlaylist.Ephemeral)
                {
                    // Avoid YARG's Playlist.MoveSongUp/Down saving an ephemeral "Setlist.<id>.json" file to disk
                    int idx = mlm.ShowPlaylist.SongHashes.IndexOf(song.Hash);
                    if (up && idx > 0)
                    {
                        (mlm.ShowPlaylist.SongHashes[idx - 1], mlm.ShowPlaylist.SongHashes[idx]) =
                            (mlm.ShowPlaylist.SongHashes[idx], mlm.ShowPlaylist.SongHashes[idx - 1]);
                    }
                    else if (down && idx >= 0 && idx < mlm.ShowPlaylist.SongHashes.Count - 1)
                    {
                        (mlm.ShowPlaylist.SongHashes[idx + 1], mlm.ShowPlaylist.SongHashes[idx]) =
                            (mlm.ShowPlaylist.SongHashes[idx], mlm.ShowPlaylist.SongHashes[idx + 1]);
                    }
                }
                else
                {
                    if (up) mlm.ShowPlaylist.MoveSongUp(song);
                    else mlm.ShowPlaylist.MoveSongDown(song);
                }
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, false);
            }
            else
            {
                int idx = _pendingSetlist.IndexOf(song.Hash);
                if (up && idx > 0)
                {
                    (_pendingSetlist[idx - 1], _pendingSetlist[idx]) = (_pendingSetlist[idx], _pendingSetlist[idx - 1]);
                }
                else if (down && idx >= 0 && idx < _pendingSetlist.Count - 1)
                {
                    (_pendingSetlist[idx + 1], _pendingSetlist[idx]) = (_pendingSetlist[idx], _pendingSetlist[idx + 1]);
                }
                _hasPendingSetlistOverride = true;
            }

            var hashes = GetActiveSetlistHashes();
            var set = new HashSet<string>(hashes.Select(x => x.ToString()), StringComparer.OrdinalIgnoreCase);
            return new { ok = true, setlist = SerializeHashes(hashes, set) };
        }

        private static object ClearSetlist()
        {
            _requestedBy.Clear();
            _requestedByOwner.Clear();
            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                mlm.ShowPlaylist.Clear();
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, true);
            }
            else
            {
                _pendingSetlist.Clear();
                _hasPendingSetlistOverride = true;
            }
            SafeToast("Party Setlist cleared", info: true);
            return new { ok = true, setlist = new List<object>() };
        }

        private static void EnsureMenuStackForMusicLibrary()
        {
            if (MenuManager.Instance == null)
            {
                throw new BridgeException(409, "YARG MenuManager is not available right now.");
            }

            var stack = GetOpenMenus();
            var top = GetTopMenu();

            if (top == MenuManager.Menu.DifficultySelect)
            {
                MenuManager.Instance.PopMenu();
                top = GetTopMenu();
            }

            if (stack != null && !stack.Contains(MenuManager.Menu.MusicLibrary))
            {
                MusicLibraryMenu.LibraryMode = MusicLibraryMode.QuickPlay;
                MenuManager.Instance.PushMenu(MenuManager.Menu.MusicLibrary, true);
            }
            else
            {
                // Pop anything above MusicLibrary (e.g. History / ProfileList / Credits)
                while (stack != null && stack.Count > 1 && stack.Peek() != MenuManager.Menu.MusicLibrary)
                {
                    MenuManager.Instance.PopMenu();
                }
            }
        }

        private static void RequireMenuReady()
        {
            if (GetCurrentScene() != SceneIndex.Menu)
            {
                throw new BridgeException(409, "YARG is currently in a song or outside the menu. Wait until you return to the menu.");
            }
            if (IsLoadingActive() || _isRescanning)
            {
                throw new BridgeException(409, "YARG is currently loading or scanning songs.");
            }
        }

        private static object StartSetlist(string playlistId)
        {
            RequireMenuReady();
            if (PlayerContainer.Players.Count <= 0)
            {
                throw new BridgeException(409, "No player connected in YARG. Connect a profile/controller first!");
            }

            var mlm = GetMusicLibraryMenu();
            if (mlm == null)
            {
                throw new BridgeException(409, "MusicLibraryMenu is not available right now.");
            }

            if (!string.IsNullOrWhiteSpace(playlistId))
            {
                var p = FindPlaylistById(playlistId);
                mlm.ShowPlaylist.Clear();
                foreach (var s in p.ToList())
                {
                    mlm.ShowPlaylist.AddSong(s);
                }
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
            }
            else if (_hasPendingSetlistOverride)
            {
                ApplyPendingToPlaylist(mlm.ShowPlaylist);
                _hasPendingSetlistOverride = false;
            }

            var songs = mlm.ShowPlaylist.ToList();
            if (songs.Count == 0)
            {
                throw new BridgeException(409, "Setlist is empty. Add songs first!");
            }

            EnsureMenuStackForMusicLibrary();

            MusicLibraryMenu.ResetMainLibraryIndex();
            MusicLibraryMenu.SetReload(MusicLibraryReloadState.Partial);

            GlobalVariables.State.IsPractice = false;
            GlobalVariables.State.PlayingAShow = true;
            GlobalVariables.State.ShowSongs = songs;
            GlobalVariables.State.CurrentSong = songs[0];
            GlobalVariables.State.ShowIndex = 0;

            MenuManager.Instance.PushMenu(MenuManager.Menu.DifficultySelect, true);
            SafeToast($"Starting Setlist ({songs.Count} song{(songs.Count == 1 ? "" : "s")})!");
            return new { ok = true, count = songs.Count, firstSong = SerializeSong(songs[0]) };
        }

        private static object SelectSong(string hashStr, string mode)
        {
            RequireMenuReady();
            var song = FindSongByHash(hashStr);
            bool playMode = string.Equals(mode, "play", StringComparison.OrdinalIgnoreCase);

            if (playMode)
            {
                if (PlayerContainer.Players.Count <= 0)
                {
                    throw new BridgeException(409, "No player connected in YARG. Connect a profile/controller first!");
                }

                EnsureMenuStackForMusicLibrary();

                MusicLibraryMenu.ResetMainLibraryIndex();
                MusicLibraryMenu.SetReload(MusicLibraryReloadState.Partial);

                GlobalVariables.State.IsPractice = false;
                GlobalVariables.State.CurrentSong = song;
                GlobalVariables.State.ShowSongs.Clear();
                GlobalVariables.State.ShowSongs.Add(song);
                GlobalVariables.State.PlayingAShow = false;
                GlobalVariables.State.ShowIndex = 0;

                MenuManager.Instance.PushMenu(MenuManager.Menu.DifficultySelect, true);
                SafeToast($"Selected: {song.Artist.Original} - {song.Name.Original}");
                return new { ok = true, mode = "play", song = SerializeSong(song) };
            }
            else
            {
                RemoveFromHighlightQueueInternal(song.Hash);
                HighlightSongInLibrary(song);
                SafeToast($"Highlighted: {song.Artist.Original} - {song.Name.Original}", info: true);
                var setlistHashes = GetActiveSetlistHashes();
                var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
                return new
                {
                    ok = true,
                    mode = "highlight",
                    song = SerializeSong(song, setlistSet),
                    highlightQueue = SerializeHighlightQueue(setlistSet)
                };
            }
        }

        private static void HighlightSongInLibrary(SongEntry song)
        {
            MusicLibraryMenu.RequestGoToCurrentlyPlaying(song);
            EnsureMenuStackForMusicLibrary();

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.gameObject.activeInHierarchy)
            {
                if (mlm.MenuState == MenuState.Playlist && ExitPlaylistViewMethod != null)
                {
                    ExitPlaylistViewMethod.Invoke(mlm, null);
                }
                mlm.SelectedPlaylist = null;
                mlm.MenuState = MenuState.Library;
                mlm.Refresh();
                TrySelectSongMethod?.Invoke(mlm, new object[] { song });
            }
        }

        private static int GetValidHighlightQueueCount()
        {
            int count = 0;
            for (int i = _highlightQueue.Count - 1; i >= 0; i--)
            {
                var h = _highlightQueue[i].Hash;
                if (SongContainer.SongsByHash.TryGetValue(h, out var list) && list != null && list.Count > 0)
                {
                    count++;
                }
                else
                {
                    _highlightQueue.RemoveAt(i);
                }
            }
            return count;
        }

        private static List<object> SerializeHighlightQueue(HashSet<string> setlistHashSet = null)
        {
            var result = new List<object>();
            for (int i = 0; i < _highlightQueue.Count; i++)
            {
                var entry = _highlightQueue[i];
                if (!SongContainer.SongsByHash.TryGetValue(entry.Hash, out var list) || list == null || list.Count == 0)
                {
                    continue;
                }
                var song = list[0];
                string hash = song.Hash.ToString();
                result.Add(new
                {
                    hash,
                    name = song.Name.Original,
                    artist = song.Artist.Original,
                    album = song.Album.Original,
                    charter = song.Charter.Original,
                    source = song.Source.Original,
                    lengthMs = song.SongLengthMilliseconds,
                    requestedBy = entry.RequestedBy ?? "",
                    ownerKey = entry.OwnerKey ?? "",
                    inSetlist = setlistHashSet != null && setlistHashSet.Contains(hash),
                });
            }
            return result;
        }

        private static bool RemoveFromHighlightQueueInternal(HashWrapper hash)
        {
            int removed = _highlightQueue.RemoveAll(e => e.Hash.Equals(hash));
            return removed > 0;
        }

        private static object EnqueueHighlight(string hashStr, string requestedBy, string ownerKey)
        {
            var song = FindSongByHash(hashStr);
            bool alreadyQueued = _highlightQueue.Any(e => e.Hash.Equals(song.Hash));
            if (!alreadyQueued)
            {
                _highlightQueue.Add(new HighlightQueueEntry
                {
                    Hash = song.Hash,
                    RequestedBy = requestedBy ?? "",
                    OwnerKey = ownerKey ?? ""
                });
                string by = string.IsNullOrWhiteSpace(requestedBy) ? "" : $" ({requestedBy})";
                SafeToast($"Highlight request: {song.Artist.Original} - {song.Name.Original}{by}", info: true);
            }

            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
            return new
            {
                ok = true,
                queued = true,
                alreadyQueued,
                song = SerializeSong(song, setlistSet),
                highlightQueue = SerializeHighlightQueue(setlistSet)
            };
        }

        private static object RemoveHighlight(string hashStr)
        {
            var song = FindSongByHash(hashStr);
            RemoveFromHighlightQueueInternal(song.Hash);
            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
            return new
            {
                ok = true,
                highlightQueue = SerializeHighlightQueue(setlistSet)
            };
        }

        private static object ClearHighlightQueue()
        {
            _highlightQueue.Clear();
            return new { ok = true, highlightQueue = new List<object>() };
        }

        public static object PopAndHighlightNext()
        {
            RequireMenuReady();
            SongEntry target = null;
            string requestedBy = "";

            while (_highlightQueue.Count > 0)
            {
                var entry = _highlightQueue[0];
                _highlightQueue.RemoveAt(0);
                if (SongContainer.SongsByHash.TryGetValue(entry.Hash, out var list) && list != null && list.Count > 0)
                {
                    target = list[0];
                    requestedBy = entry.RequestedBy ?? "";
                    break;
                }
            }

            if (target == null)
            {
                throw new BridgeException(404, "Highlight queue is empty.");
            }

            HighlightSongInLibrary(target);
            string by = string.IsNullOrWhiteSpace(requestedBy) ? "" : $" ({requestedBy})";
            SafeToast($"Highlighted: {target.Artist.Original} - {target.Name.Original}{by}", info: true);

            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);
            return new
            {
                ok = true,
                mode = "highlight",
                song = SerializeSong(target, setlistSet),
                highlightQueue = SerializeHighlightQueue(setlistSet)
            };
        }

        private static object GetPlaylistsPayload()
        {
            var list = new List<object>();
            if (PlaylistContainer.FavoritesPlaylist != null)
            {
                list.Add(SerializePlaylistSummary(PlaylistContainer.FavoritesPlaylist, true));
            }
            foreach (var p in PlaylistContainer.Playlists)
            {
                list.Add(SerializePlaylistSummary(p, true));
            }
            return new { playlists = list };
        }

        private static object CreatePlaylist(string name, bool fromSetlist)
        {
            if (string.IsNullOrWhiteSpace(name))
            {
                throw new BridgeException(400, "Playlist name is required");
            }
            string cleanName = name.Trim();
            if (cleanName.Length > 60) cleanName = cleanName.Substring(0, 60);

            var playlist = PlaylistContainer.CreatePlaylist(cleanName);
            if (fromSetlist)
            {
                foreach (var hash in GetActiveSetlistHashes())
                {
                    if (SongContainer.SongsByHash.TryGetValue(hash, out var list) && list != null && list.Count > 0)
                    {
                        playlist.AddSong(list[0]);
                    }
                }
            }

            SafeRefreshMusicLibrary(GetMusicLibraryMenu(), false);
            SafeToast($"Created playlist '{cleanName}'");
            return new { ok = true, playlist = SerializePlaylistSummary(playlist, true) };
        }

        private static object AddSongToPlaylist(string playlistId, string hashStr)
        {
            var playlist = FindPlaylistById(playlistId);
            var song = FindSongByHash(hashStr);
            playlist.AddSong(song);
            SafeRefreshMusicLibrary(GetMusicLibraryMenu(), false);
            SafeToast($"Added to '{playlist.Name}': {song.Name.Original}");
            return new { ok = true, playlist = SerializePlaylistSummary(playlist, true) };
        }

        private static object RemoveSongFromPlaylist(string playlistId, string hashStr)
        {
            var playlist = FindPlaylistById(playlistId);
            var song = FindSongByHash(hashStr);
            playlist.RemoveSong(song);
            SafeRefreshMusicLibrary(GetMusicLibraryMenu(), false);
            return new { ok = true, playlist = SerializePlaylistSummary(playlist, true) };
        }

        private static object DeletePlaylist(string playlistId)
        {
            var playlist = FindPlaylistById(playlistId);
            if (ReferenceEquals(playlist, PlaylistContainer.FavoritesPlaylist))
            {
                throw new BridgeException(409, "Cannot delete Favorites playlist");
            }
            PlaylistContainer.DeletePlaylist(playlist);
            SafeRefreshMusicLibrary(GetMusicLibraryMenu(), false);
            SafeToast($"Deleted playlist '{playlist.Name}'", info: true);
            return new { ok = true };
        }

        private static object LoadPlaylistToSetlist(string playlistId, bool replace, bool start)
        {
            var playlist = FindPlaylistById(playlistId);
            var songs = playlist.ToList();
            if (songs.Count == 0)
            {
                throw new BridgeException(409, $"Playlist '{playlist.Name}' is empty.");
            }

            var mlm = GetMusicLibraryMenu();
            if (mlm != null && mlm.ShowPlaylist != null)
            {
                if (replace) mlm.ShowPlaylist.Clear();
                foreach (var s in songs)
                {
                    mlm.ShowPlaylist.AddSong(s);
                }
                SyncPendingFromPlaylist(mlm.ShowPlaylist);
                SafeRefreshMusicLibrary(mlm, true);
            }
            else
            {
                if (replace) _pendingSetlist.Clear();
                foreach (var s in songs)
                {
                    if (!_pendingSetlist.Contains(s.Hash)) _pendingSetlist.Add(s.Hash);
                }
                _hasPendingSetlistOverride = true;
            }

            if (start)
            {
                return StartSetlist(null);
            }

            SafeToast($"Loaded '{playlist.Name}' ({songs.Count} songs) into Setlist");
            var hashes = GetActiveSetlistHashes();
            var set = new HashSet<string>(hashes.Select(x => x.ToString()), StringComparer.OrdinalIgnoreCase);
            return new { ok = true, setlist = SerializeHashes(hashes, set) };
        }

        private static string NormalizeSearchText(string input)
        {
            if (string.IsNullOrWhiteSpace(input)) return "";
            var chars = input.ToLowerInvariant().ToCharArray();
            var sb = new System.Text.StringBuilder(chars.Length);
            bool lastSpace = true;
            for (int i = 0; i < chars.Length; i++)
            {
                char c = chars[i];
                if (char.IsLetterOrDigit(c))
                {
                    sb.Append(c);
                    lastSpace = false;
                }
                else if (!lastSpace)
                {
                    sb.Append(' ');
                    lastSpace = true;
                }
            }
            return sb.ToString().Trim();
        }

        private static string NormalizeFilePath(string raw)
        {
            if (string.IsNullOrWhiteSpace(raw)) return "";
            try
            {
                return Path.GetFullPath(raw.Trim()).TrimEnd('\\', '/');
            }
            catch
            {
                return raw.Trim().TrimEnd('\\', '/');
            }
        }

        private static object FindSongPayload(string rawPath, string title, string artist, string charter)
        {
            var setlistHashes = GetActiveSetlistHashes();
            var setlistSet = new HashSet<string>(setlistHashes.Select(h => h.ToString()), StringComparer.OrdinalIgnoreCase);

            SongEntry match = null;
            string normPath = NormalizeFilePath(rawPath);

            if (!string.IsNullOrEmpty(normPath))
            {
                string normPrefixWin = normPath + "\\";
                string normPrefixUnix = normPath + "/";

                foreach (var song in SongContainer.Songs)
                {
                    if (song == null) continue;
                    string actual = NormalizeFilePath(song.ActualLocation);
                    string loc = NormalizeFilePath(song.Location);

                    if ((!string.IsNullOrEmpty(actual) && string.Equals(actual, normPath, StringComparison.OrdinalIgnoreCase)) ||
                        (!string.IsNullOrEmpty(loc) && string.Equals(loc, normPath, StringComparison.OrdinalIgnoreCase)))
                    {
                        match = song;
                        break;
                    }

                    if (!string.IsNullOrEmpty(actual) &&
                        (actual.StartsWith(normPrefixWin, StringComparison.OrdinalIgnoreCase) ||
                         actual.StartsWith(normPrefixUnix, StringComparison.OrdinalIgnoreCase)))
                    {
                        match = song;
                        break;
                    }
                }
            }

            if (match == null && !string.IsNullOrWhiteSpace(title))
            {
                string normTitle = NormalizeSearchText(title);
                string normArtist = NormalizeSearchText(artist);
                string normCharter = NormalizeSearchText(charter);

                SongEntry fallbackMatch = null;
                foreach (var song in SongContainer.Songs)
                {
                    if (song == null) continue;
                    string st = NormalizeSearchText(song.Name.Original);
                    if (st != normTitle) continue;

                    string sa = NormalizeSearchText(song.Artist.Original);
                    if (!string.IsNullOrEmpty(normArtist) && sa != normArtist) continue;

                    string sc = NormalizeSearchText(song.Charter.Original);
                    if (!string.IsNullOrEmpty(normCharter) && sc == normCharter)
                    {
                        match = song;
                        break;
                    }

                    if (fallbackMatch == null)
                    {
                        fallbackMatch = song;
                    }
                }

                if (match == null)
                {
                    match = fallbackMatch;
                }
            }

            return new
            {
                found = match != null,
                song = match != null ? SerializeSong(match, setlistSet) : null
            };
        }

        private static object TriggerRescan(bool quick)
        {
            RequireMenuReady();
            _isRescanning = true;
            _lastRescanError = "";
            RunRescanAsync(quick).Forget();
            return new { ok = true, started = true, quick };
        }

        private static async UniTaskVoid RunRescanAsync(bool quick)
        {
            try
            {
                var mlm = GetMusicLibraryMenu();
                if (mlm != null && mlm.gameObject.activeInHierarchy && StopPreviewAsyncMethod != null)
                {
                    try
                    {
                        if (StopPreviewAsyncMethod.Invoke(mlm, new object[] { false }) is Task stopTask)
                        {
                            await stopTask;
                        }
                    }
                    catch
                    {
                    }
                }

                using (var context = new LoadingContext())
                {
                    await SongContainer.RunRefresh(quick, context);
                }

                _facetsCacheCount = -1;
                _facetsCacheData = null;
                lock (_albumArtLock)
                {
                    _albumArtMissing.Clear();
                }

                mlm = GetMusicLibraryMenu();
                if (mlm != null && mlm.gameObject.activeInHierarchy)
                {
                    try
                    {
                        if (RefreshAndReselect2Method != null)
                        {
                            RefreshAndReselect2Method.Invoke(mlm, new object[] { false, false });
                        }
                        else
                        {
                            mlm.Refresh();
                        }

                        if (SidebarField?.GetValue(mlm) is Component sidebarComp && sidebarComp != null)
                        {
                            sidebarComp.gameObject.SetActive(true);
                            sidebarComp.GetType()
                                .GetMethod("UpdateSidebar", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null, new[] { typeof(bool) }, null)
                                ?.Invoke(sidebarComp, new object[] { true });
                        }
                    }
                    catch (Exception refreshEx)
                    {
                        YargRoomBridgePlugin.Log?.LogWarning($"Post-rescan UI refresh warning: {refreshEx.Message}");
                    }
                }

                SafeToast($"Song library rescanned ({SongContainer.Count} songs)");
                YargRoomBridgePlugin.Log?.LogInfo($"Rescan complete (quick={quick}): {SongContainer.Count} songs");
            }
            catch (Exception ex)
            {
                _lastRescanError = ex.Message;
                YargRoomBridgePlugin.Log?.LogError($"Rescan failed: {ex}");
                SafeToast($"Rescan failed: {ex.Message}", error: true);
            }
            finally
            {
                _isRescanning = false;
            }
        }
    }
}
