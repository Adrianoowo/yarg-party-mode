using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using TMPro;
using UnityEngine;
using UnityEngine.InputSystem;
using UnityEngine.UI;
using YARG.Core.Input;
using YARG.Core.Song;
using YARG.Menu.Dialogs;
using YARG.Menu.Navigation;
using YARG.Menu.Persistent;

namespace YargRoomBridge
{
    internal static class SetlistViewerManager
    {
        private static readonly FieldInfo DialogNavGroupField =
            typeof(Dialog).GetField("_navigationGroup", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo DialogButtonContainerField =
            typeof(Dialog).GetField("_dialogButtonContainer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo ListDialogContainerField =
            typeof(ListDialog).GetField("_listContainer", BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo NavSelectedVisualField =
            typeof(NavigatableBehaviour).GetField("_selectedVisual", BindingFlags.Instance | BindingFlags.NonPublic);

        private static ListDialog _activeDialog;
        private static bool _openingDialog;
        private static string _lastSignature = "";
        private static float _nextPollAt;

        public static bool IsOpeningDialog => _openingDialog;
        public static bool IsDialogOpen => _activeDialog != null && _activeDialog.gameObject.activeInHierarchy;

        public static void OpenSetlistDialog()
        {
            if (DialogManager.Instance == null || DialogManager.Instance.IsDialogShowing)
            {
                return;
            }

            ListDialog dialog;
            _openingDialog = true;
            try
            {
                int count = YargActions.GetActiveSetlistCount();
                string title = count > 0 ? $"SETLIST ({count})" : "SETLIST";
                dialog = DialogManager.Instance.ShowList(title);
            }
            finally
            {
                _openingDialog = false;
            }

            if (dialog == null)
            {
                return;
            }

            _activeDialog = dialog;
            _lastSignature = "";
            _nextPollAt = Time.unscaledTime + 0.25f;
            RebuildDialogRows(forceSelectFirst: true);
        }

        public static void NotifySetlistChanged()
        {
            if (!IsDialogOpen)
            {
                return;
            }
            _lastSignature = "";
            RebuildDialogRows(forceSelectFirst: false);
        }

        public static void TickMainThread()
        {
            if (_activeDialog == null)
            {
                return;
            }

            if (!_activeDialog || !_activeDialog.gameObject.activeInHierarchy)
            {
                _activeDialog = null;
                _lastSignature = "";
                return;
            }

            try
            {
                if (Keyboard.current != null && Keyboard.current.escapeKey.wasPressedThisFrame)
                {
                    DialogManager.Instance?.ClearDialog();
                    _activeDialog = null;
                    _lastSignature = "";
                    return;
                }
            }
            catch
            {
            }

            float now = Time.unscaledTime;
            if (now < _nextPollAt)
            {
                return;
            }
            _nextPollAt = now + 0.25f;

            var entries = YargActions.GetActiveSetlistEntries();
            string sig = ComputeSignature(entries);
            if (sig != _lastSignature)
            {
                RebuildDialogRows(entries, forceSelectFirst: false);
            }
        }

        public static void Shutdown()
        {
            _activeDialog = null;
            _openingDialog = false;
            _lastSignature = "";
        }

        private static string ComputeSignature(List<(SongEntry Song, string RequestedBy)> entries)
        {
            var sb = new StringBuilder(entries.Count * 48);
            sb.Append(entries.Count).Append('|');
            for (int i = 0; i < entries.Count; i++)
            {
                sb.Append(entries[i].Song.Hash.ToString())
                  .Append(':')
                  .Append(entries[i].RequestedBy ?? "")
                  .Append(';');
            }
            return sb.ToString();
        }

        private static void RebuildDialogRows(bool forceSelectFirst)
        {
            var entries = YargActions.GetActiveSetlistEntries();
            RebuildDialogRows(entries, forceSelectFirst);
        }

        private static void RebuildDialogRows(List<(SongEntry Song, string RequestedBy)> entries, bool forceSelectFirst)
        {
            if (!IsDialogOpen)
            {
                return;
            }

            _lastSignature = ComputeSignature(entries);

            if (_activeDialog.Title != null)
            {
                _activeDialog.Title.text = entries.Count > 0 ? $"SETLIST ({entries.Count})" : "SETLIST";
            }

            var listContainer = ListDialogContainerField?.GetValue(_activeDialog) as Transform;
            var navGroup = DialogNavGroupField?.GetValue(_activeDialog) as NavigationGroup;
            var btnContainer = DialogButtonContainerField?.GetValue(_activeDialog) as Transform;
            if (listContainer == null)
            {
                return;
            }

            int prevSelectedIndex = (navGroup != null && navGroup.SelectedIndex.HasValue)
                ? navGroup.SelectedIndex.Value
                : 0;

            var closeNavButtons = btnContainer != null
                ? btnContainer.GetComponentsInChildren<NavigatableUnityButton>(true)
                : Array.Empty<NavigatableUnityButton>();

            TMP_FontAsset font = _activeDialog.Title != null ? _activeDialog.Title.font : TMP_Settings.defaultFontAsset;

            navGroup?.ClearNavigatables();
            for (int i = listContainer.childCount - 1; i >= 0; i--)
            {
                UnityEngine.Object.Destroy(listContainer.GetChild(i).gameObject);
            }

            if (entries.Count == 0)
            {
                var emptyGo = new GameObject("EmptySetlistMessage", typeof(RectTransform), typeof(TextMeshProUGUI), typeof(LayoutElement));
                emptyGo.transform.SetParent(listContainer, false);

                var tmp = emptyGo.GetComponent<TextMeshProUGUI>();
                if (font != null) tmp.font = font;
                tmp.text = "Setlist is empty.\nAdd songs from your phone or hold Green on a song.";
                tmp.fontSize = 20f;
                tmp.alignment = TextAlignmentOptions.Center;
                tmp.color = new Color(0.72f, 0.79f, 0.87f, 0.90f);
                tmp.textWrappingMode = TextWrappingModes.Normal;
                tmp.raycastTarget = false;

                var le = emptyGo.GetComponent<LayoutElement>();
                le.minHeight = 96f;
                le.preferredHeight = 96f;
                le.flexibleWidth = 1f;
            }
            else
            {
                for (int i = 0; i < entries.Count; i++)
                {
                    var entry = entries[i];
                    var song = entry.Song;
                    string requestedBy = entry.RequestedBy;

                    var rowGo = new GameObject($"SetlistRow_{i}", typeof(RectTransform), typeof(Image), typeof(HorizontalLayoutGroup), typeof(LayoutElement));
                    rowGo.transform.SetParent(listContainer, false);

                    var rowBg = rowGo.GetComponent<Image>();
                    rowBg.color = (i % 2 == 0)
                        ? new Color(0.08f, 0.13f, 0.21f, 0.92f)
                        : new Color(0.06f, 0.10f, 0.17f, 0.92f);

                    var hlg = rowGo.GetComponent<HorizontalLayoutGroup>();
                    hlg.padding = new RectOffset(16, 10, 8, 8);
                    hlg.spacing = 12f;
                    hlg.childAlignment = TextAnchor.MiddleLeft;
                    hlg.childControlWidth = true;
                    hlg.childControlHeight = true;
                    hlg.childForceExpandWidth = false;
                    hlg.childForceExpandHeight = false;

                    var rowLe = rowGo.GetComponent<LayoutElement>();
                    rowLe.minHeight = 56f;
                    rowLe.preferredHeight = 56f;
                    rowLe.flexibleWidth = 1f;

                    // Left song info text
                    var textGo = new GameObject("SongLabel", typeof(RectTransform), typeof(TextMeshProUGUI), typeof(LayoutElement));
                    textGo.transform.SetParent(rowGo.transform, false);

                    var tmp = textGo.GetComponent<TextMeshProUGUI>();
                    if (font != null) tmp.font = font;
                    string name = song.Name.Original ?? "Unknown";
                    string artist = song.Artist.Original ?? "";
                    string reqSuffix = !string.IsNullOrWhiteSpace(requestedBy)
                        ? $"  <size=78%><color=#FFD166>({requestedBy})</color></size>"
                        : "";
                    tmp.text = $"<color=#7FA8C9>{i + 1}.</color> <b>{name}</b> <size=84%><color=#A9D6E5>— {artist}</color></size>{reqSuffix}";
                    tmp.fontSize = 20f;
                    tmp.color = Color.white;
                    tmp.alignment = TextAlignmentOptions.MidlineLeft;
                    tmp.overflowMode = TextOverflowModes.Ellipsis;
                    tmp.textWrappingMode = TextWrappingModes.NoWrap;
                    tmp.raycastTarget = false;

                    var textLe = textGo.GetComponent<LayoutElement>();
                    textLe.flexibleWidth = 1f;
                    textLe.minWidth = 120f;
                    textLe.preferredHeight = 40f;

                    // Right Remove button
                    var rmGo = new GameObject("RemoveButton", typeof(RectTransform), typeof(Image), typeof(Button), typeof(LayoutElement));
                    rmGo.transform.SetParent(rowGo.transform, false);

                    var rmImg = rmGo.GetComponent<Image>();
                    rmImg.color = new Color(0.82f, 0.22f, 0.25f, 1f);

                    var rmBtn = rmGo.GetComponent<Button>();
                    rmBtn.targetGraphic = rmImg;
                    var colors = rmBtn.colors;
                    colors.normalColor = Color.white;
                    colors.highlightedColor = new Color(1f, 0.85f, 0.85f, 1f);
                    colors.pressedColor = new Color(0.75f, 0.65f, 0.65f, 1f);
                    rmBtn.colors = colors;

                    var capturedSong = song;
                    rmBtn.onClick.AddListener(() =>
                    {
                        YargActions.RemoveSongFromSetlistInternal(capturedSong);
                    });

                    var rmLe = rmGo.GetComponent<LayoutElement>();
                    rmLe.minWidth = 112f;
                    rmLe.preferredWidth = 112f;
                    rmLe.minHeight = 38f;
                    rmLe.preferredHeight = 38f;
                    rmLe.flexibleWidth = 0f;

                    var rmLabelGo = new GameObject("Label", typeof(RectTransform), typeof(TextMeshProUGUI));
                    rmLabelGo.transform.SetParent(rmGo.transform, false);
                    var rmLabelRt = rmLabelGo.GetComponent<RectTransform>();
                    rmLabelRt.anchorMin = Vector2.zero;
                    rmLabelRt.anchorMax = Vector2.one;
                    rmLabelRt.offsetMin = Vector2.zero;
                    rmLabelRt.offsetMax = Vector2.zero;

                    var rmTmp = rmLabelGo.GetComponent<TextMeshProUGUI>();
                    if (font != null) rmTmp.font = font;
                    rmTmp.text = "Remove";
                    rmTmp.fontSize = 16f;
                    rmTmp.fontStyle = FontStyles.Bold;
                    rmTmp.alignment = TextAlignmentOptions.Center;
                    rmTmp.color = Color.white;
                    rmTmp.raycastTarget = false;

                    if (navGroup != null)
                    {
                        AttachNavigatableToRemoveButton(rmGo, rmBtn, navGroup);
                    }
                }
            }

            if (navGroup != null)
            {
                foreach (var closeNav in closeNavButtons)
                {
                    if (closeNav != null && (navGroup.Navigatables == null || !navGroup.Navigatables.Contains(closeNav)))
                    {
                        navGroup.AddNavigatable(closeNav);
                    }
                }

                navGroup.PushNavGroupToStack();
                if (navGroup.Count > 0)
                {
                    int targetIdx = forceSelectFirst ? 0 : Mathf.Clamp(prevSelectedIndex, 0, navGroup.Count - 1);
                    navGroup.SelectAt(targetIdx, SelectionOrigin.Programmatically);
                }
            }
        }

        private static void AttachNavigatableToRemoveButton(GameObject btnGo, Button btn, NavigationGroup navGroup)
        {
            var nav = btnGo.GetComponent<NavigatableUnityButton>();
            if (nav == null)
            {
                nav = btnGo.AddComponent<NavigatableUnityButton>();
            }

            var visual = NavSelectedVisualField?.GetValue(nav) as GameObject;
            if (visual == null)
            {
                var highlightGo = new GameObject("SelectionHighlight", typeof(RectTransform), typeof(Image));
                highlightGo.transform.SetParent(btnGo.transform, false);
                var rt = highlightGo.GetComponent<RectTransform>();
                rt.anchorMin = Vector2.zero;
                rt.anchorMax = Vector2.one;
                rt.offsetMin = new Vector2(-3f, -3f);
                rt.offsetMax = new Vector2(3f, 3f);

                var img = highlightGo.GetComponent<Image>();
                img.color = new Color(1f, 1f, 1f, 0.28f);
                img.raycastTarget = false;
                highlightGo.SetActive(false);

                NavSelectedVisualField?.SetValue(nav, highlightGo);
            }

            if (navGroup.Navigatables == null || !navGroup.Navigatables.Contains(nav))
            {
                navGroup.AddNavigatable(nav);
            }
        }
    }
}
