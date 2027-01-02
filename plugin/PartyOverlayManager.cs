using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Reflection;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using TMPro;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.UI;
using YARG;
using YARG.Gameplay.HUD;
using YARG.Menu;
using YARG.Menu.Common;
using YARG.Menu.Filters;
using YARG.Menu.MusicLibrary;
using YARG.Menu.Overshell;
using YARG.Menu.Persistent;
using YARG.Menu.Settings;

namespace YargRoomBridge
{
    public static class PartyOverlayManager
    {
        private static readonly FieldInfo PopupMenuField =
            typeof(MusicLibraryMenu).GetField("_popupMenu", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo MusicLibrarySearchField =
            typeof(MusicLibraryMenu).GetField("_searchField", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo MusicLibrarySubHeaderField =
            typeof(MusicLibraryMenu).GetField("_subHeader", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo FailMeterContainerField =
            typeof(FailMeter).GetField("_meterContainer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo FailMeterSliderContainerField =
            typeof(FailMeter).GetField("_sliderContainer", BindingFlags.Instance | BindingFlags.NonPublic);

        private sealed class ActiveToast
        {
            public GameObject Root;
            public CanvasGroup Group;
            public float Age;
            public const float FadeIn = 0.15f;
            public const float Hold = 3.50f;
            public const float FadeOut = 0.35f;
            public float Total => FadeIn + Hold + FadeOut;
        }

        private static readonly HttpClient Http = new HttpClient { Timeout = TimeSpan.FromSeconds(2.5) };

        private static GameObject _rootObj;
        private static Canvas _canvas;
        private static RectTransform _canvasRect;

        private static RectTransform _qrPanel;
        private static RawImage _qrImage;
        private static TextMeshProUGUI _qrCaption;
        private static GameObject _qrModalRoot;
        private static RawImage _qrModalImage;
        private static TextMeshProUGUI _qrModalUrlText;
        private static Texture2D _qrTexture;
        private static string _lastQrKey = "";
        private static string _lastQrUrl = "";
        private static bool _qrMaximized;

        private static RectTransform _toastContainer;
        private static VerticalLayoutGroup _toastLayout;
        private static readonly List<ActiveToast> _activeToasts = new List<ActiveToast>();

        private static bool _layoutDirty = true;
        private static SceneIndex _lastScene = (SceneIndex)(-1);
        private static float _cachedSongInfoBottomY = -335f;
        private static float _cachedGameplayLeftX = 128f;
        private static bool _songInfoMeasuredThisSong;
        private static float _nextSongInfoMeasureAt;
        private static float _lastSyncPushAt = -999f;
        private static float _nextPullAt;
        private static bool _pullInFlight;

        private static RectTransform _adjustedTitleRt;
        private static Vector2 _origTitlePos;
        private static RectTransform _adjustedSearchRt;
        private static Vector2 _origSearchPos;
        private static Vector2 _origSearchSize;
        private static Vector3 _origSearchScale = Vector3.one;
        private static bool _musicLibHeaderAdjusted;
        private static bool _loggedHeaderHierarchy;
        private static HorizontalLayoutGroup _adjustedHeaderHlg;
        private static int _origHeaderPadLeft;
        private static bool _nativeToastLayoutApplied;
        private static RectTransform _nativeToastContainerRt;
        private static Vector2 _origToastAnchorMin;
        private static Vector2 _origToastAnchorMax;
        private static Vector2 _origToastPivot;
        private static Vector2 _origToastPos;
        private static Vector3 _origToastScale = Vector3.one;
        private static TextAnchor _origToastAlignment;
        private static VerticalLayoutGroup _nativeToastVlg;

        public static void InitializeRuntime()
        {
            EnsureOverlayBuilt();
            ApplyCompactBottomToastLayout();
            _layoutDirty = true;
            _nextPullAt = Time.unscaledTime + 0.5f;
        }

        public static void Shutdown()
        {
            ApplyMusicLibraryHeaderLayout(false, 0f);
            RestoreNativeToastLayout();
            ClearAllToasts();

            if (_qrTexture != null)
            {
                UnityEngine.Object.Destroy(_qrTexture);
                _qrTexture = null;
            }
            _lastQrKey = "";
            _lastQrUrl = "";
            _qrMaximized = false;

            if (_rootObj != null)
            {
                UnityEngine.Object.Destroy(_rootObj);
                _rootObj = null;
            }
            _canvas = null;
            _canvasRect = null;
            _qrPanel = null;
            _qrImage = null;
            _qrCaption = null;
            _qrModalRoot = null;
            _qrModalImage = null;
            _qrModalUrlText = null;
            _toastContainer = null;
            _toastLayout = null;
        }

        public static void MarkLayoutDirty()
        {
            _layoutDirty = true;
        }

        public static void UpdateQrMatrix(string url, int size, string modules)
        {
            _lastSyncPushAt = Time.unscaledTime;

            if (size <= 0 || string.IsNullOrEmpty(modules) || modules.Length != size * size)
            {
                return;
            }

            string key = $"{url}|{size}|{modules}";
            if (key == _lastQrKey && _qrTexture != null)
            {
                return;
            }

            EnsureOverlayBuilt();
            if (_qrImage == null)
            {
                return;
            }

            const int quiet = 2;
            int texSize = size + quiet * 2;
            var pixels = new Color32[texSize * texSize];
            var white = new Color32(255, 255, 255, 255);
            var dark = new Color32(11, 14, 20, 255);

            for (int i = 0; i < pixels.Length; i++)
            {
                pixels[i] = white;
            }

            for (int y = 0; y < size; y++)
            {
                int rowOffset = y * size;
                // Invert Y because Unity Texture2D row 0 is at the bottom
                int texY = (texSize - 1) - (y + quiet);
                int texRowOffset = texY * texSize;
                for (int x = 0; x < size; x++)
                {
                    if (modules[rowOffset + x] == '1')
                    {
                        pixels[texRowOffset + x + quiet] = dark;
                    }
                }
            }

            var tex = new Texture2D(texSize, texSize, TextureFormat.RGBA32, mipChain: false)
            {
                filterMode = FilterMode.Point,
                wrapMode = TextureWrapMode.Clamp
            };
            tex.SetPixels32(pixels);
            tex.Apply(updateMipmaps: false, makeNoLongerReadable: true);

            if (_qrTexture != null)
            {
                UnityEngine.Object.Destroy(_qrTexture);
            }

            _qrTexture = tex;
            _lastQrKey = key;
            _lastQrUrl = url ?? "";
            _qrImage.texture = _qrTexture;
            if (_qrModalImage != null)
            {
                _qrModalImage.texture = _qrTexture;
            }
            if (_qrModalUrlText != null)
            {
                _qrModalUrlText.text = _lastQrUrl;
            }
            _layoutDirty = true;
            YargRoomBridgePlugin.Log?.LogInfo($"Updated party QR overlay ({size}x{size}) for {url}");
        }

        public static void ShowNotification(string message, string kind = "success")
        {
            if (string.IsNullOrWhiteSpace(message))
            {
                return;
            }

            SceneIndex scene = GetCurrentScene();
            if (scene == SceneIndex.Gameplay)
            {
                if (PartySettingsManager.InGameToastsEnabled)
                {
                    ShowInGameToast(message, kind);
                }
                return;
            }

            try
            {
                if (ToastManager.Instance == null) return;
                switch ((kind ?? "").ToLowerInvariant())
                {
                    case "error":
                        ToastManager.ToastError(message);
                        break;
                    case "warning":
                        ToastManager.ToastWarning(message);
                        break;
                    case "info":
                        ToastManager.ToastInformation(message);
                        break;
                    default:
                        ToastManager.ToastSuccess(message);
                        break;
                }
            }
            catch
            {
            }
        }

        public static void ShowInGameToast(string message, string kind = "success")
        {
            EnsureOverlayBuilt();
            if (_toastContainer == null || string.IsNullOrWhiteSpace(message))
            {
                return;
            }

            while (_activeToasts.Count >= 3)
            {
                RemoveToastAt(0);
            }

            var root = new GameObject("PartyToastPill", typeof(RectTransform), typeof(Image), typeof(CanvasGroup), typeof(HorizontalLayoutGroup), typeof(ContentSizeFitter));
            root.transform.SetParent(_toastContainer, false);

            var bg = root.GetComponent<Image>();
            bg.color = new Color(0.05f, 0.07f, 0.11f, 0.86f);
            bg.raycastTarget = false;

            var cg = root.GetComponent<CanvasGroup>();
            cg.alpha = 0f;
            cg.blocksRaycasts = false;
            cg.interactable = false;

            var hlg = root.GetComponent<HorizontalLayoutGroup>();
            hlg.padding = new RectOffset(8, 12, 6, 6);
            hlg.spacing = 8;
            hlg.childAlignment = TextAnchor.MiddleLeft;
            hlg.childControlWidth = true;
            hlg.childControlHeight = true;
            hlg.childForceExpandWidth = false;
            hlg.childForceExpandHeight = false;

            var fitter = root.GetComponent<ContentSizeFitter>();
            fitter.horizontalFit = ContentSizeFitter.FitMode.PreferredSize;
            fitter.verticalFit = ContentSizeFitter.FitMode.PreferredSize;

            var accentGo = new GameObject("Accent", typeof(RectTransform), typeof(Image), typeof(LayoutElement));
            accentGo.transform.SetParent(root.transform, false);
            var accentImg = accentGo.GetComponent<Image>();
            accentImg.color = GetAccentColor(kind);
            accentImg.raycastTarget = false;
            var accentLe = accentGo.GetComponent<LayoutElement>();
            accentLe.preferredWidth = 3f;
            accentLe.minWidth = 3f;
            accentLe.flexibleHeight = 1f;
            accentLe.preferredHeight = 18f;

            var textGo = new GameObject("Label", typeof(RectTransform), typeof(TextMeshProUGUI), typeof(LayoutElement));
            textGo.transform.SetParent(root.transform, false);
            var tmp = textGo.GetComponent<TextMeshProUGUI>();
            ApplyFont(tmp);
            tmp.text = message.Length > 72 ? message.Substring(0, 69) + "..." : message;
            tmp.fontSize = 15f;
            tmp.color = new Color(0.95f, 0.96f, 0.99f, 1f);
            tmp.textWrappingMode = TextWrappingModes.Normal;
            tmp.raycastTarget = false;

            var textLe = textGo.GetComponent<LayoutElement>();
            textLe.preferredWidth = -1f;
            textLe.flexibleWidth = 0f;
            float maxToastTextWidth = (PartySettingsManager.ToastPosition == ToastCorner.TopLeft && _cachedGameplayLeftX >= 100f)
                ? 235f
                : 330f;
            float preferred = tmp.GetPreferredValues(tmp.text, maxToastTextWidth, 100f).x;
            textLe.preferredWidth = Mathf.Min(maxToastTextWidth, Mathf.Ceil(preferred + 4f));

            _activeToasts.Add(new ActiveToast { Root = root, Group = cg, Age = 0f });
            _layoutDirty = true;
        }

        public static void TickMainThread()
        {
            if (_rootObj == null)
            {
                return;
            }

            float now = Time.unscaledTime;

            // Periodic pull fallback if yarg-server hasn't pushed recently
            if (!_pullInFlight && now >= _nextPullAt && (now - _lastSyncPushAt) > 12f)
            {
                _nextPullAt = now + 15f;
                _ = PullSyncFallbackAsync();
            }

            SceneIndex scene = GetCurrentScene();
            if (scene != _lastScene)
            {
                _lastScene = scene;
                _songInfoMeasuredThisSong = false;
                _cachedSongInfoBottomY = -335f;
                _cachedGameplayLeftX = 128f;
                _nextSongInfoMeasureAt = now + 0.35f;
                _qrMaximized = false;
                _layoutDirty = true;

                if (scene != SceneIndex.Gameplay && _activeToasts.Count > 0)
                {
                    ClearAllToasts();
                }
            }

            if (_qrMaximized)
            {
                try
                {
                    if (Keyboard.current != null && Keyboard.current.escapeKey.wasPressedThisFrame)
                    {
                        SetQrMaximized(false);
                    }
                }
                catch
                {
                }
            }

            if (scene == SceneIndex.Gameplay && !_songInfoMeasuredThisSong && now >= _nextSongInfoMeasureAt)
            {
                TryMeasureGameplayHudBounds();
                _nextSongInfoMeasureAt = now + 0.6f;
            }

            TickToasts(Time.unscaledDeltaTime);
            UpdateOverlayVisibilityAndLayout(scene);
        }

        public static void ApplyCompactBottomToastLayout()
        {
            try
            {
                var tm = ToastManager.Instance;
                if (tm == null) return;

                var rt = tm.transform as RectTransform;
                if (rt == null) return;

                if (!_nativeToastLayoutApplied || !ReferenceEquals(_nativeToastContainerRt, rt))
                {
                    _nativeToastContainerRt = rt;
                    _origToastAnchorMin = rt.anchorMin;
                    _origToastAnchorMax = rt.anchorMax;
                    _origToastPivot = rt.pivot;
                    _origToastPos = rt.anchoredPosition;
                    _origToastScale = rt.localScale;
                    _nativeToastVlg = tm.GetComponent<VerticalLayoutGroup>();
                    if (_nativeToastVlg != null)
                    {
                        _origToastAlignment = _nativeToastVlg.childAlignment;
                    }
                    _nativeToastLayoutApplied = true;

                    YargRoomBridgePlugin.Log?.LogInfo(
                        $"ToastManager layout moved to compact bottom-center (orig anchors=({_origToastAnchorMin},{_origToastAnchorMax}) pos={_origToastPos} scale={_origToastScale} vlg={_nativeToastVlg != null})");
                }

                // Keep full stretch dimensions so VerticalLayoutGroup doesn't collapse toast heights;
                // anchor pivot to bottom-center just above the HelpBar (and v0.16 Overshell strip when visible)
                // and scale down for compact pills.
                bool overshellVisible = false;
                try
                {
                    overshellVisible = MenuManager.Instance != null &&
                                       MenuManager.Instance.Overshell != null &&
                                       MenuManager.Instance.Overshell.IsStripVisible;
                }
                catch
                {
                }
                rt.anchorMin = new Vector2(0f, 0f);
                rt.anchorMax = new Vector2(1f, 1f);
                rt.pivot = new Vector2(0.5f, 0f);
                rt.sizeDelta = Vector2.zero;
                rt.anchoredPosition = new Vector2(0f, overshellVisible ? 140f : 82f);
                rt.localScale = new Vector3(0.76f, 0.76f, 1f);

                if (_nativeToastVlg != null)
                {
                    _nativeToastVlg.childAlignment = TextAnchor.LowerCenter;
                    _nativeToastVlg.spacing = 8f;
                }
            }
            catch
            {
            }
        }

        private static void RestoreNativeToastLayout()
        {
            if (!_nativeToastLayoutApplied || _nativeToastContainerRt == null)
            {
                return;
            }
            try
            {
                _nativeToastContainerRt.anchorMin = _origToastAnchorMin;
                _nativeToastContainerRt.anchorMax = _origToastAnchorMax;
                _nativeToastContainerRt.pivot = _origToastPivot;
                _nativeToastContainerRt.anchoredPosition = _origToastPos;
                _nativeToastContainerRt.localScale = _origToastScale;
                if (_nativeToastVlg != null)
                {
                    _nativeToastVlg.childAlignment = _origToastAlignment;
                }
            }
            catch
            {
            }
            _nativeToastLayoutApplied = false;
        }

        public static void StyleNativeToast(Toast toast)
        {
            if (toast == null) return;
            try
            {
                var bgField = typeof(Toast).GetField("_background", BindingFlags.Instance | BindingFlags.NonPublic);
                if (bgField?.GetValue(toast) is Image bg && bg != null)
                {
                    var c = bg.color;
                    c.a = Mathf.Min(c.a, 0.80f);
                    bg.color = c;
                }
            }
            catch
            {
            }
        }

        private static async Task PullSyncFallbackAsync()
        {
            _pullInFlight = true;
            try
            {
                string baseUrl = PartySettingsManager.ServerBaseUrl;
                var qrJson = await Http.GetStringAsync($"{baseUrl}/api/qr.json").ConfigureAwait(false);
                var acctsJson = await Http.GetStringAsync($"{baseUrl}/api/accounts/sync").ConfigureAwait(false);

                var qrObj = JObject.Parse(qrJson);
                string url = qrObj.Value<string>("url") ?? "";
                int size = qrObj.Value<int?>("size") ?? 0;
                string modules = qrObj.Value<string>("modules") ?? "";

                var acctsObj = JObject.Parse(acctsJson);
                var acctsArr = acctsObj["accounts"] as JArray;

                _ = MainThreadDispatcher.InvokeAsync(() =>
                {
                    if (size > 0 && !string.IsNullOrEmpty(modules))
                    {
                        UpdateQrMatrix(url, size, modules);
                    }
                    if (acctsArr != null)
                    {
                        PartyAccountManager.UpdateAccountsFromServer(acctsArr);
                    }
                    return true;
                });
            }
            catch
            {
                // Non-fatal: yarg-server may not be running
            }
            finally
            {
                _pullInFlight = false;
            }
        }

        private static void EnsureOverlayBuilt()
        {
            if (_rootObj != null)
            {
                return;
            }

            _rootObj = new GameObject("YargPartyOverlay");
            UnityEngine.Object.DontDestroyOnLoad(_rootObj);

            _canvas = _rootObj.AddComponent<Canvas>();
            _canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            _canvas.sortingOrder = 500;
            _canvas.overrideSorting = true;

            var scaler = _rootObj.AddComponent<CanvasScaler>();
            scaler.uiScaleMode = CanvasScaler.ScaleMode.ScaleWithScreenSize;
            scaler.referenceResolution = new Vector2(1920f, 1080f);
            scaler.screenMatchMode = CanvasScaler.ScreenMatchMode.MatchWidthOrHeight;
            scaler.matchWidthOrHeight = 0.5f;

            _canvasRect = _rootObj.GetComponent<RectTransform>();
            _rootObj.AddComponent<GraphicRaycaster>();

            // Mini QR Panel (only the QR card and maximized modal have raycastTarget = true)
            var qrGo = new GameObject("PartyQrCard", typeof(RectTransform), typeof(Image), typeof(Button));
            qrGo.transform.SetParent(_rootObj.transform, false);
            _qrPanel = qrGo.GetComponent<RectTransform>();
            var panelImg = qrGo.GetComponent<Image>();
            panelImg.color = new Color(0.05f, 0.07f, 0.11f, 0.90f);
            panelImg.raycastTarget = true;

            var qrBtn = qrGo.GetComponent<Button>();
            qrBtn.targetGraphic = panelImg;
            qrBtn.transition = Selectable.Transition.None;
            qrBtn.onClick.AddListener(ToggleQrMaximized);

            var imgGo = new GameObject("QrImage", typeof(RectTransform), typeof(RawImage));
            imgGo.transform.SetParent(_qrPanel, false);
            _qrImage = imgGo.GetComponent<RawImage>();
            _qrImage.raycastTarget = false;
            _qrImage.color = Color.white;
            var imgRect = imgGo.GetComponent<RectTransform>();
            imgRect.anchorMin = new Vector2(0.5f, 1f);
            imgRect.anchorMax = new Vector2(0.5f, 1f);
            imgRect.pivot = new Vector2(0.5f, 1f);

            var capGo = new GameObject("QrCaption", typeof(RectTransform), typeof(TextMeshProUGUI));
            capGo.transform.SetParent(_qrPanel, false);
            _qrCaption = capGo.GetComponent<TextMeshProUGUI>();
            ApplyFont(_qrCaption);
            _qrCaption.text = "Scan to Join";
            _qrCaption.fontSize = 14f;
            _qrCaption.fontStyle = FontStyles.Bold;
            _qrCaption.alignment = TextAlignmentOptions.Center;
            _qrCaption.color = new Color(0.92f, 0.95f, 1f, 0.95f);
            _qrCaption.raycastTarget = false;
            var capRect = capGo.GetComponent<RectTransform>();
            capRect.anchorMin = new Vector2(0f, 0f);
            capRect.anchorMax = new Vector2(1f, 0f);
            capRect.pivot = new Vector2(0.5f, 0f);
            capRect.anchoredPosition = new Vector2(0f, 5f);
            capRect.sizeDelta = new Vector2(0f, 22f);

            _qrPanel.gameObject.SetActive(false);

            // Toast container
            var toastGo = new GameObject("PartyToastContainer", typeof(RectTransform), typeof(VerticalLayoutGroup), typeof(ContentSizeFitter));
            toastGo.transform.SetParent(_rootObj.transform, false);
            _toastContainer = toastGo.GetComponent<RectTransform>();
            _toastLayout = toastGo.GetComponent<VerticalLayoutGroup>();
            _toastLayout.spacing = 6f;
            _toastLayout.childControlWidth = false;
            _toastLayout.childControlHeight = true;
            _toastLayout.childForceExpandWidth = false;
            _toastLayout.childForceExpandHeight = false;

            var tcFitter = toastGo.GetComponent<ContentSizeFitter>();
            tcFitter.horizontalFit = ContentSizeFitter.FitMode.PreferredSize;
            tcFitter.verticalFit = ContentSizeFitter.FitMode.PreferredSize;

            // Maximized QR Modal (own nested Canvas at sortingOrder 1500 so it sits above ToastManager (1000) and Overshell)
            _qrModalRoot = new GameObject("PartyQrModal", typeof(RectTransform), typeof(Image), typeof(Button), typeof(Canvas), typeof(GraphicRaycaster));
            _qrModalRoot.transform.SetParent(_rootObj.transform, false);
            var modalCanvas = _qrModalRoot.GetComponent<Canvas>();
            modalCanvas.overrideSorting = true;
            modalCanvas.sortingOrder = 1500;
            var modalRect = _qrModalRoot.GetComponent<RectTransform>();
            modalRect.anchorMin = Vector2.zero;
            modalRect.anchorMax = Vector2.one;
            modalRect.offsetMin = Vector2.zero;
            modalRect.offsetMax = Vector2.zero;

            var backdropImg = _qrModalRoot.GetComponent<Image>();
            backdropImg.color = new Color(0.03f, 0.05f, 0.09f, 0.86f);
            backdropImg.raycastTarget = true;

            var backdropBtn = _qrModalRoot.GetComponent<Button>();
            backdropBtn.targetGraphic = backdropImg;
            backdropBtn.transition = Selectable.Transition.None;
            backdropBtn.onClick.AddListener(() => SetQrMaximized(false));

            var cardGo = new GameObject("ModalCard", typeof(RectTransform), typeof(Image), typeof(Button));
            cardGo.transform.SetParent(_qrModalRoot.transform, false);
            var cardRect = cardGo.GetComponent<RectTransform>();
            cardRect.anchorMin = new Vector2(0.5f, 0.5f);
            cardRect.anchorMax = new Vector2(0.5f, 0.5f);
            cardRect.pivot = new Vector2(0.5f, 0.5f);
            cardRect.anchoredPosition = Vector2.zero;
            cardRect.sizeDelta = new Vector2(560f, 680f);

            var cardImg = cardGo.GetComponent<Image>();
            cardImg.color = new Color(0.06f, 0.09f, 0.14f, 0.98f);
            cardImg.raycastTarget = true;

            var cardBtn = cardGo.GetComponent<Button>();
            cardBtn.targetGraphic = cardImg;
            cardBtn.transition = Selectable.Transition.None;
            cardBtn.onClick.AddListener(() => SetQrMaximized(false));

            var titleGo = new GameObject("ModalTitle", typeof(RectTransform), typeof(TextMeshProUGUI));
            titleGo.transform.SetParent(cardGo.transform, false);
            var titleTmp = titleGo.GetComponent<TextMeshProUGUI>();
            ApplyFont(titleTmp);
            titleTmp.text = "SCAN TO JOIN";
            titleTmp.fontSize = 30f;
            titleTmp.fontStyle = FontStyles.Bold;
            titleTmp.alignment = TextAlignmentOptions.Center;
            titleTmp.color = Color.white;
            titleTmp.raycastTarget = false;
            var titleRect = titleGo.GetComponent<RectTransform>();
            titleRect.anchorMin = new Vector2(0f, 1f);
            titleRect.anchorMax = new Vector2(1f, 1f);
            titleRect.pivot = new Vector2(0.5f, 1f);
            titleRect.anchoredPosition = new Vector2(0f, -24f);
            titleRect.sizeDelta = new Vector2(-32f, 40f);

            var mImgGo = new GameObject("ModalQrImage", typeof(RectTransform), typeof(RawImage));
            mImgGo.transform.SetParent(cardGo.transform, false);
            _qrModalImage = mImgGo.GetComponent<RawImage>();
            _qrModalImage.color = Color.white;
            _qrModalImage.raycastTarget = false;
            if (_qrTexture != null)
            {
                _qrModalImage.texture = _qrTexture;
            }
            var mImgRect = mImgGo.GetComponent<RectTransform>();
            mImgRect.anchorMin = new Vector2(0.5f, 1f);
            mImgRect.anchorMax = new Vector2(0.5f, 1f);
            mImgRect.pivot = new Vector2(0.5f, 1f);
            mImgRect.anchoredPosition = new Vector2(0f, -76f);
            mImgRect.sizeDelta = new Vector2(460f, 460f);

            var urlGo = new GameObject("ModalUrl", typeof(RectTransform), typeof(TextMeshProUGUI));
            urlGo.transform.SetParent(cardGo.transform, false);
            _qrModalUrlText = urlGo.GetComponent<TextMeshProUGUI>();
            ApplyFont(_qrModalUrlText);
            _qrModalUrlText.text = _lastQrUrl;
            _qrModalUrlText.fontSize = 20f;
            _qrModalUrlText.fontStyle = FontStyles.Bold;
            _qrModalUrlText.alignment = TextAlignmentOptions.Center;
            _qrModalUrlText.color = new Color(0.66f, 0.84f, 0.90f, 1f);
            _qrModalUrlText.raycastTarget = false;
            var urlRect = urlGo.GetComponent<RectTransform>();
            urlRect.anchorMin = new Vector2(0f, 0f);
            urlRect.anchorMax = new Vector2(1f, 0f);
            urlRect.pivot = new Vector2(0.5f, 0f);
            urlRect.anchoredPosition = new Vector2(0f, 58f);
            urlRect.sizeDelta = new Vector2(-32f, 32f);

            var hintGo = new GameObject("ModalHint", typeof(RectTransform), typeof(TextMeshProUGUI));
            hintGo.transform.SetParent(cardGo.transform, false);
            var hintTmp = hintGo.GetComponent<TextMeshProUGUI>();
            ApplyFont(hintTmp);
            hintTmp.text = "Click anywhere or press Esc to close";
            hintTmp.fontSize = 15f;
            hintTmp.alignment = TextAlignmentOptions.Center;
            hintTmp.color = new Color(0.70f, 0.76f, 0.84f, 0.85f);
            hintTmp.raycastTarget = false;
            var hintRect = hintGo.GetComponent<RectTransform>();
            hintRect.anchorMin = new Vector2(0f, 0f);
            hintRect.anchorMax = new Vector2(1f, 0f);
            hintRect.pivot = new Vector2(0.5f, 0f);
            hintRect.anchoredPosition = new Vector2(0f, 22f);
            hintRect.sizeDelta = new Vector2(-32f, 26f);

            _qrModalRoot.SetActive(false);
        }

        private static void ToggleQrMaximized()
        {
            SetQrMaximized(!_qrMaximized);
        }

        private static void SetQrMaximized(bool maximized)
        {
            _qrMaximized = maximized;
            _layoutDirty = true;
        }

        private static void UpdateOverlayVisibilityAndLayout(SceneIndex scene)
        {
            if (_qrPanel == null || _toastContainer == null)
            {
                return;
            }

            bool isLoading = IsLoadingActive();
            bool isSettingsOpen = IsSettingsOpen();
            bool isFiltersOpen = IsFiltersOpen();
            bool isDialogOpen = IsDialogOpen();
            MenuManager.Menu topMenu = scene == SceneIndex.Menu ? YargActions.GetTopMenuSafe() : MenuManager.Menu.None;
            bool isPopupOpen = topMenu == MenuManager.Menu.MusicLibrary && IsMusicLibraryPopupOpen();

            QrDisplayMode mode = PartySettingsManager.QrMode;
            bool showQrInSongSelect = mode != QrDisplayMode.Off &&
                                      scene == SceneIndex.Menu &&
                                      topMenu == MenuManager.Menu.MusicLibrary &&
                                      !isDialogOpen &&
                                      !isPopupOpen &&
                                      !isFiltersOpen;
            bool showQrInGameplay = mode == QrDisplayMode.SongSelectAndGameplay &&
                                    scene == SceneIndex.Gameplay;

            bool shouldShowQr = _qrTexture != null && !isLoading && !isSettingsOpen && (showQrInSongSelect || showQrInGameplay);
            if (!shouldShowQr && _qrMaximized)
            {
                _qrMaximized = false;
            }

            bool showMiniQr = shouldShowQr && !_qrMaximized;
            bool showModalQr = shouldShowQr && _qrMaximized;
            if (_qrPanel.gameObject.activeSelf != showMiniQr)
            {
                _qrPanel.gameObject.SetActive(showMiniQr);
            }
            if (_qrModalRoot != null && _qrModalRoot.activeSelf != showModalQr)
            {
                _qrModalRoot.SetActive(showModalQr);
            }

            GetQrDimensions(PartySettingsManager.QrSize, out float qrSize, out float cardWidth, out float cardHeight, out float padTop, out float fontSize);
            if (showQrInSongSelect)
            {
                GetHeaderQrDimensions(PartySettingsManager.QrSize, out qrSize, out cardWidth, out cardHeight, out padTop, out fontSize);
            }
            ApplyMusicLibraryHeaderLayout(shouldShowQr && showQrInSongSelect, cardWidth);

            _qrPanel.sizeDelta = new Vector2(cardWidth, cardHeight);
            var imgRect = _qrImage.rectTransform;
            imgRect.sizeDelta = new Vector2(qrSize, qrSize);
            imgRect.anchoredPosition = new Vector2(0f, -padTop);
            _qrCaption.fontSize = fontSize;

            if (showQrInSongSelect)
            {
                // Place QR inside the top header bar right next to the back button
                float topY = -Mathf.Max(6f, (154f - cardHeight) * 0.5f);
                _qrPanel.anchorMin = new Vector2(0f, 1f);
                _qrPanel.anchorMax = new Vector2(0f, 1f);
                _qrPanel.pivot = new Vector2(0f, 1f);
                _qrPanel.anchoredPosition = new Vector2(98f, topY);
            }
            else if (showQrInGameplay)
            {
                _qrPanel.anchorMin = new Vector2(0f, 1f);
                _qrPanel.anchorMax = new Vector2(0f, 1f);
                _qrPanel.pivot = new Vector2(0f, 1f);
                _qrPanel.anchoredPosition = new Vector2(_cachedGameplayLeftX, _cachedSongInfoBottomY);
            }

            bool showToasts = scene == SceneIndex.Gameplay && !isLoading && _activeToasts.Count > 0;
            if (_toastContainer.gameObject.activeSelf != showToasts)
            {
                _toastContainer.gameObject.SetActive(showToasts);
            }

            if (showToasts || _layoutDirty)
            {
                PositionToastContainer(shouldShowQr && showQrInGameplay, cardHeight);
                _layoutDirty = false;
            }
        }

        private static void GetHeaderQrDimensions(QrOverlaySize size, out float qrSize, out float cardWidth, out float cardHeight, out float padTop, out float fontSize)
        {
            switch (size)
            {
                case QrOverlaySize.Small:
                    qrSize = 86f;
                    cardWidth = 100f;
                    cardHeight = 112f;
                    padTop = 6f;
                    fontSize = 10f;
                    break;
                case QrOverlaySize.Large:
                    qrSize = 116f;
                    cardWidth = 132f;
                    cardHeight = 144f;
                    padTop = 6f;
                    fontSize = 12f;
                    break;
                default:
                    qrSize = 102f;
                    cardWidth = 118f;
                    cardHeight = 130f;
                    padTop = 6f;
                    fontSize = 11f;
                    break;
            }
        }

        private static void ApplyMusicLibraryHeaderLayout(bool active, float qrCardWidth)
        {
            if (!active)
            {
                if (_musicLibHeaderAdjusted)
                {
                    if (_adjustedHeaderHlg != null)
                    {
                        var pad = _adjustedHeaderHlg.padding;
                        pad.left = _origHeaderPadLeft;
                        _adjustedHeaderHlg.padding = pad;
                    }
                    if (_adjustedTitleRt != null)
                    {
                        _adjustedTitleRt.anchoredPosition = _origTitlePos;
                    }
                    if (_adjustedSearchRt != null)
                    {
                        _adjustedSearchRt.anchoredPosition = _origSearchPos;
                        _adjustedSearchRt.sizeDelta = _origSearchSize;
                        _adjustedSearchRt.localScale = _origSearchScale;
                    }
                    _musicLibHeaderAdjusted = false;
                }
                return;
            }

            try
            {
                var mlm = YargActions.GetMusicLibraryMenuSafe();
                if (mlm == null || !mlm.gameObject.activeInHierarchy) return;

                var searchComp = MusicLibrarySearchField?.GetValue(mlm) as Component;
                var subHeaderTmp = MusicLibrarySubHeaderField?.GetValue(mlm) as TextMeshProUGUI;

                RectTransform searchRt = searchComp != null ? searchComp.GetComponent<RectTransform>() : null;
                RectTransform titleRt = null;

                if (subHeaderTmp != null)
                {
                    Transform p = subHeaderTmp.transform.parent;
                    if (p != null && p.GetComponentInChildren<Button>(true) == null)
                    {
                        titleRt = p.GetComponent<RectTransform>();
                    }
                    else
                    {
                        titleRt = subHeaderTmp.rectTransform;
                    }
                }

                if (!_loggedHeaderHierarchy)
                {
                    _loggedHeaderHierarchy = true;
                    string sInfo = searchRt != null ? $"{searchRt.name} parent={searchRt.parent?.name} size={searchRt.sizeDelta} pos={searchRt.anchoredPosition} anchors=({searchRt.anchorMin},{searchRt.anchorMax})" : "null";
                    string tInfo = titleRt != null ? $"{titleRt.name} parent={titleRt.parent?.name} size={titleRt.sizeDelta} pos={titleRt.anchoredPosition} anchors=({titleRt.anchorMin},{titleRt.anchorMax})" : "null";
                    bool hasHlg = titleRt?.parent?.GetComponent<HorizontalLayoutGroup>() != null;
                    YargRoomBridgePlugin.Log?.LogInfo($"MusicLib header layout: title=[{tInfo}] search=[{sInfo}] titleParentHasHLG={hasHlg}");
                }

                if (titleRt != null && !ReferenceEquals(_adjustedTitleRt, titleRt))
                {
                    _adjustedTitleRt = titleRt;
                    _origTitlePos = titleRt.anchoredPosition;
                    _adjustedHeaderHlg = titleRt.parent != null ? titleRt.parent.GetComponent<HorizontalLayoutGroup>() : null;
                    if (_adjustedHeaderHlg != null)
                    {
                        _origHeaderPadLeft = _adjustedHeaderHlg.padding.left;
                    }
                }

                if (searchRt != null && !ReferenceEquals(_adjustedSearchRt, searchRt))
                {
                    _adjustedSearchRt = searchRt;
                    _origSearchPos = searchRt.anchoredPosition;
                    _origSearchSize = searchRt.sizeDelta;
                    _origSearchScale = searchRt.localScale;
                }

                // Shift title cleanly to the right of the header QR code
                float shiftX = qrCardWidth + 24f;
                if (_adjustedHeaderHlg != null)
                {
                    var pad = _adjustedHeaderHlg.padding;
                    int targetLeft = _origHeaderPadLeft + Mathf.RoundToInt(shiftX);
                    if (pad.left != targetLeft)
                    {
                        pad.left = targetLeft;
                        _adjustedHeaderHlg.padding = pad;
                        LayoutRebuilder.ForceRebuildLayoutImmediate(_adjustedHeaderHlg.GetComponent<RectTransform>());
                    }
                }
                else if (_adjustedTitleRt != null)
                {
                    _adjustedTitleRt.anchoredPosition = new Vector2(_origTitlePos.x + shiftX, _origTitlePos.y);
                }

                // Shrink the search bar without squishing its icon/corners, keeping the right edge pinned cleanly inside Header
                if (_adjustedSearchRt != null)
                {
                    float origW = _adjustedSearchRt.rect.width;
                    if (origW <= 10f) origW = 771f;
                    const float shrink = 230f;

                    bool isHorizontalStretch = Mathf.Abs(_adjustedSearchRt.anchorMax.x - _adjustedSearchRt.anchorMin.x) > 0.01f;
                    _adjustedSearchRt.localScale = _origSearchScale;
                    if (isHorizontalStretch)
                    {
                        float newSizeX = _origSearchSize.x - shrink;
                        float newPosX = _origSearchPos.x + shrink * (1f - _adjustedSearchRt.pivot.x);
                        _adjustedSearchRt.sizeDelta = new Vector2(newSizeX, _origSearchSize.y);
                        _adjustedSearchRt.anchoredPosition = new Vector2(newPosX, _origSearchPos.y);
                    }
                    else
                    {
                        float targetW = Mathf.Max(360f, _origSearchSize.x - shrink);
                        float deltaW = Mathf.Max(0f, _origSearchSize.x - targetW);
                        _adjustedSearchRt.sizeDelta = new Vector2(targetW, _origSearchSize.y);
                        _adjustedSearchRt.anchoredPosition = new Vector2(_origSearchPos.x + deltaW * (1f - _adjustedSearchRt.pivot.x), _origSearchPos.y);
                    }
                }

                _musicLibHeaderAdjusted = true;
            }
            catch
            {
            }
        }

        private static void PositionToastContainer(bool qrVisibleInGameplay, float qrCardHeight)
        {
            if (_toastContainer == null || _toastLayout == null) return;

            ToastCorner corner = PartySettingsManager.ToastPosition;
            switch (corner)
            {
                case ToastCorner.TopLeft:
                {
                    float y = qrVisibleInGameplay
                        ? (_cachedSongInfoBottomY - qrCardHeight - 10f)
                        : (_cachedSongInfoBottomY - 10f);
                    _toastContainer.anchorMin = new Vector2(0f, 1f);
                    _toastContainer.anchorMax = new Vector2(0f, 1f);
                    _toastContainer.pivot = new Vector2(0f, 1f);
                    _toastContainer.anchoredPosition = new Vector2(_cachedGameplayLeftX, y);
                    _toastLayout.childAlignment = TextAnchor.UpperLeft;
                    break;
                }
                case ToastCorner.TopRight:
                    _toastContainer.anchorMin = new Vector2(1f, 1f);
                    _toastContainer.anchorMax = new Vector2(1f, 1f);
                    _toastContainer.pivot = new Vector2(1f, 1f);
                    _toastContainer.anchoredPosition = new Vector2(-24f, -170f);
                    _toastLayout.childAlignment = TextAnchor.UpperRight;
                    break;
                case ToastCorner.BottomLeft:
                    _toastContainer.anchorMin = new Vector2(0f, 0f);
                    _toastContainer.anchorMax = new Vector2(0f, 0f);
                    _toastContainer.pivot = new Vector2(0f, 0f);
                    _toastContainer.anchoredPosition = new Vector2(24f, 24f);
                    _toastLayout.childAlignment = TextAnchor.LowerLeft;
                    break;
                case ToastCorner.BottomRight:
                    _toastContainer.anchorMin = new Vector2(1f, 0f);
                    _toastContainer.anchorMax = new Vector2(1f, 0f);
                    _toastContainer.pivot = new Vector2(1f, 0f);
                    _toastContainer.anchoredPosition = new Vector2(-24f, 24f);
                    _toastLayout.childAlignment = TextAnchor.LowerRight;
                    break;
            }
        }

        private static void TryMeasureGameplayHudBounds()
        {
            try
            {
                float songInfoLeftX = 24f;
                bool measuredSongInfo = false;

                var songInfo = UnityEngine.Object.FindFirstObjectByType<SongInfoText>(FindObjectsInactive.Exclude);
                if (songInfo == null)
                {
                    if (GlobalVariables.State.IsPractice)
                    {
                        _cachedSongInfoBottomY = -28f;
                        measuredSongInfo = true;
                    }
                    else
                    {
                        return;
                    }
                }
                else
                {
                    var textField = typeof(SongInfoText).GetField("_text", BindingFlags.Instance | BindingFlags.NonPublic);
                    var tmp = textField?.GetValue(songInfo) as TextMeshProUGUI;
                    if (tmp == null || string.IsNullOrEmpty(tmp.text))
                    {
                        return;
                    }

                    tmp.ForceMeshUpdate();
                    float heightPx = tmp.preferredHeight;
                    var rt = tmp.rectTransform;
                    var canvas = tmp.canvas;
                    var corners = new Vector3[4];
                    rt.GetWorldCorners(corners);

                    Camera cam = (canvas != null && canvas.renderMode != RenderMode.ScreenSpaceOverlay) ? canvas.worldCamera : null;
                    Vector2 topLeftScreen = RectTransformUtility.WorldToScreenPoint(cam, corners[1]);
                    float canvasScale = canvas != null ? canvas.scaleFactor : 1f;
                    float textBottomScreenY = topLeftScreen.y - (heightPx * canvasScale);
                    Vector2 bottomScreenPt = new Vector2(topLeftScreen.x, textBottomScreenY);

                    if (RectTransformUtility.ScreenPointToLocalPointInRectangle(_canvasRect, bottomScreenPt, null, out var localPt))
                    {
                        float offsetFromTop = localPt.y - (_canvasRect.rect.height * 0.5f) - 16f;
                        _cachedSongInfoBottomY = Mathf.Clamp(offsetFromTop, -460f, -85f);
                        songInfoLeftX = localPt.x + (_canvasRect.rect.width * 0.5f);
                        measuredSongInfo = true;
                    }
                }

                // Clear FailMeter (Rock Meter bar + floating instrument icon) when it is on the left side
                var failMeter = UnityEngine.Object.FindFirstObjectByType<FailMeter>(FindObjectsInactive.Exclude);
                if (failMeter != null)
                {
                    var meterContainer = FailMeterContainerField?.GetValue(failMeter) as GameObject;
                    if (meterContainer == null || meterContainer.activeInHierarchy)
                    {
                        RectTransform meterRt = (FailMeterSliderContainerField?.GetValue(failMeter) as RectTransform)
                                                ?? (meterContainer != null ? meterContainer.GetComponent<RectTransform>() : null);
                        if (meterRt != null)
                        {
                            var meterCorners = new Vector3[4];
                            meterRt.GetWorldCorners(meterCorners);
                            var meterCanvas = meterRt.GetComponentInParent<Canvas>();
                            Camera mCam = (meterCanvas != null && meterCanvas.renderMode != RenderMode.ScreenSpaceOverlay) ? meterCanvas.worldCamera : null;
                            Vector2 meterTopRightScreen = RectTransformUtility.WorldToScreenPoint(mCam, meterCorners[2]);
                            if (RectTransformUtility.ScreenPointToLocalPointInRectangle(_canvasRect, meterTopRightScreen, null, out var meterLocal))
                            {
                                float meterRightX = meterLocal.x + (_canvasRect.rect.width * 0.5f);
                                if (meterRightX < _canvasRect.rect.width * 0.35f)
                                {
                                    _cachedGameplayLeftX = Mathf.Clamp(meterRightX + 76f, 128f, 190f);
                                }
                                else
                                {
                                    _cachedGameplayLeftX = Mathf.Clamp(songInfoLeftX, 24f, 96f);
                                }
                            }
                        }
                    }
                    else
                    {
                        _cachedGameplayLeftX = Mathf.Clamp(songInfoLeftX, 24f, 96f);
                    }
                }
                else
                {
                    _cachedGameplayLeftX = Mathf.Clamp(songInfoLeftX, 24f, 96f);
                }

                if (measuredSongInfo)
                {
                    _songInfoMeasuredThisSong = true;
                    _layoutDirty = true;
                }
            }
            catch
            {
            }
        }

        private static void TickToasts(float dt)
        {
            for (int i = _activeToasts.Count - 1; i >= 0; i--)
            {
                var t = _activeToasts[i];
                t.Age += dt;
                if (t.Age >= t.Total)
                {
                    RemoveToastAt(i);
                    continue;
                }

                if (t.Age < ActiveToast.FadeIn)
                {
                    t.Group.alpha = Mathf.Clamp01(t.Age / ActiveToast.FadeIn);
                }
                else if (t.Age < ActiveToast.FadeIn + ActiveToast.Hold)
                {
                    t.Group.alpha = 1f;
                }
                else
                {
                    float fadeProgress = (t.Age - ActiveToast.FadeIn - ActiveToast.Hold) / ActiveToast.FadeOut;
                    t.Group.alpha = 1f - Mathf.Clamp01(fadeProgress);
                }
            }
        }

        private static void RemoveToastAt(int index)
        {
            if (index < 0 || index >= _activeToasts.Count) return;
            var t = _activeToasts[index];
            _activeToasts.RemoveAt(index);
            if (t.Root != null)
            {
                UnityEngine.Object.Destroy(t.Root);
            }
            _layoutDirty = true;
        }

        private static void ClearAllToasts()
        {
            for (int i = _activeToasts.Count - 1; i >= 0; i--)
            {
                if (_activeToasts[i].Root != null)
                {
                    UnityEngine.Object.Destroy(_activeToasts[i].Root);
                }
            }
            _activeToasts.Clear();
        }

        private static void GetQrDimensions(QrOverlaySize size, out float qrSize, out float cardWidth, out float cardHeight, out float padTop, out float fontSize)
        {
            switch (size)
            {
                case QrOverlaySize.Small:
                    qrSize = 98f;
                    cardWidth = 114f;
                    cardHeight = 136f;
                    padTop = 8f;
                    fontSize = 11f;
                    break;
                case QrOverlaySize.Large:
                    qrSize = 152f;
                    cardWidth = 168f;
                    cardHeight = 194f;
                    padTop = 8f;
                    fontSize = 14f;
                    break;
                default:
                    qrSize = 124f;
                    cardWidth = 140f;
                    cardHeight = 164f;
                    padTop = 8f;
                    fontSize = 13f;
                    break;
            }
        }

        private static Color GetAccentColor(string kind)
        {
            switch ((kind ?? "").ToLowerInvariant())
            {
                case "snipe":
                    return new Color(0.96f, 0.62f, 0.04f, 1f);
                case "faceoff":
                    return new Color(0.22f, 0.74f, 0.97f, 1f);
                case "ai":
                    return new Color(0.66f, 0.33f, 0.97f, 1f);
                case "info":
                    return new Color(0.31f, 0.55f, 1f, 1f);
                case "warning":
                    return new Color(0.96f, 0.62f, 0.04f, 1f);
                case "error":
                    return new Color(0.94f, 0.27f, 0.27f, 1f);
                default:
                    return new Color(0.13f, 0.77f, 0.37f, 1f);
            }
        }

        private static void ApplyFont(TextMeshProUGUI tmp)
        {
            if (tmp == null) return;
            try
            {
                if (TMP_Settings.defaultFontAsset != null)
                {
                    tmp.font = TMP_Settings.defaultFontAsset;
                }
                else
                {
                    var anyTmp = UnityEngine.Object.FindFirstObjectByType<TextMeshProUGUI>(FindObjectsInactive.Include);
                    if (anyTmp != null && anyTmp.font != null)
                    {
                        tmp.font = anyTmp.font;
                    }
                }
            }
            catch
            {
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
            catch
            {
            }
            return SceneIndex.Menu;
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

        private static bool IsSettingsOpen()
        {
            try
            {
                return SettingsMenu.Instance != null && SettingsMenu.Instance.gameObject.activeInHierarchy;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsFiltersOpen()
        {
            try
            {
                return FiltersMenu.Instance != null && FiltersMenu.Instance.gameObject.activeInHierarchy;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsDialogOpen()
        {
            try
            {
                return DialogManager.Instance != null && DialogManager.Instance.IsDialogShowing;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsMusicLibraryPopupOpen()
        {
            try
            {
                var mlm = YargActions.GetMusicLibraryMenuSafe();
                if (mlm == null || !mlm.gameObject.activeInHierarchy) return false;
                var popup = PopupMenuField?.GetValue(mlm) as PopupMenu;
                return popup != null && popup.gameObject.activeSelf;
            }
            catch
            {
                return false;
            }
        }
    }
}
