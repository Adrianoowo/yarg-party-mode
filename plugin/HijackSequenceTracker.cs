using System;
using System.Collections.Generic;
using YARG.Core.Input;

namespace YargRoomBridge
{
    public sealed class HijackSequenceTracker
    {
        public const float DefaultTimeoutSeconds = 4.0f;

        private enum DrumSymbol
        {
            Red,
            Up,
            Down,
            Green,
            Kick
        }

        private static readonly MenuAction[] GuitarSequence =
        {
            MenuAction.Green, MenuAction.Green,
            MenuAction.Red, MenuAction.Red,
            MenuAction.Yellow, MenuAction.Yellow,
            MenuAction.Blue, MenuAction.Blue,
            MenuAction.Orange, MenuAction.Orange
        };

        private static readonly DrumSymbol[] DrumSequence =
        {
            DrumSymbol.Red, DrumSymbol.Red,
            DrumSymbol.Up, DrumSymbol.Up,
            DrumSymbol.Down, DrumSymbol.Down,
            DrumSymbol.Green, DrumSymbol.Green,
            DrumSymbol.Kick, DrumSymbol.Kick
        };

        private struct ProgressState
        {
            public int Index;
            public float LastPressTime;
        }

        private readonly Dictionary<Guid, ProgressState> _guitarStates = new();
        private readonly Dictionary<Guid, ProgressState> _drumStates = new();
        private readonly float _timeoutSeconds;

        public HijackSequenceTracker(float timeoutSeconds = DefaultTimeoutSeconds)
        {
            _timeoutSeconds = timeoutSeconds;
        }

        public bool RecordPress(Guid profileId, MenuAction action, float nowSeconds)
        {
            if (action != MenuAction.Green &&
                action != MenuAction.Red &&
                action != MenuAction.Yellow &&
                action != MenuAction.Blue &&
                action != MenuAction.Orange)
            {
                return false;
            }

            _guitarStates.TryGetValue(profileId, out var state);

            if (state.Index > 0 && (nowSeconds - state.LastPressTime) > _timeoutSeconds)
            {
                state.Index = 0;
            }

            state.LastPressTime = nowSeconds;

            if (action == GuitarSequence[state.Index])
            {
                state.Index++;
                if (state.Index == GuitarSequence.Length)
                {
                    ClearAll();
                    return true;
                }

                _guitarStates[profileId] = state;
                return false;
            }

            if (action == MenuAction.Green)
            {
                state.Index = state.Index == 2 ? 2 : 1;
            }
            else
            {
                state.Index = 0;
            }

            _guitarStates[profileId] = state;
            return false;
        }

        public bool RecordDrumPress(Guid profileId, DrumsAction action, float nowSeconds)
        {
            DrumSymbol symbol;
            switch (action)
            {
                case DrumsAction.RedDrum:
                    symbol = DrumSymbol.Red;
                    break;
                case DrumsAction.YellowDrum:
                case DrumsAction.YellowCymbal:
                    symbol = DrumSymbol.Up;
                    break;
                case DrumsAction.BlueDrum:
                case DrumsAction.BlueCymbal:
                    symbol = DrumSymbol.Down;
                    break;
                case DrumsAction.GreenDrum:
                case DrumsAction.GreenCymbal:
                    symbol = DrumSymbol.Green;
                    break;
                case DrumsAction.Kick:
                    symbol = DrumSymbol.Kick;
                    break;
                default:
                    return false;
            }

            _drumStates.TryGetValue(profileId, out var state);

            if (state.Index > 0 && (nowSeconds - state.LastPressTime) > _timeoutSeconds)
            {
                state.Index = 0;
            }

            state.LastPressTime = nowSeconds;

            if (symbol == DrumSequence[state.Index])
            {
                state.Index++;
                if (state.Index == DrumSequence.Length)
                {
                    ClearAll();
                    return true;
                }

                _drumStates[profileId] = state;
                return false;
            }

            if (symbol == DrumSymbol.Red)
            {
                state.Index = state.Index == 2 ? 2 : 1;
            }
            else
            {
                state.Index = 0;
            }

            _drumStates[profileId] = state;
            return false;
        }

        public void ClearAll()
        {
            _guitarStates.Clear();
            _drumStates.Clear();
        }

        public void ClearProfile(Guid profileId)
        {
            _guitarStates.Remove(profileId);
            _drumStates.Remove(profileId);
        }
    }
}
