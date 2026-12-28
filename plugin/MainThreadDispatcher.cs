using System;
using System.Collections.Concurrent;
using System.Threading;
using System.Threading.Tasks;

namespace YargRoomBridge
{
    public static class MainThreadDispatcher
    {
        private static readonly ConcurrentQueue<Action> _queue = new();
        private static int _mainThreadId;

        public static void CaptureMainThread()
        {
            _mainThreadId = Thread.CurrentThread.ManagedThreadId;
        }

        public static bool IsMainThread => Thread.CurrentThread.ManagedThreadId == _mainThreadId;

        public static void Enqueue(Action action)
        {
            if (action != null)
            {
                _queue.Enqueue(action);
            }
        }

        public static void Drain(int maxPerFrame = 32)
        {
            int count = 0;
            while (count < maxPerFrame && _queue.TryDequeue(out var action))
            {
                count++;
                try
                {
                    action();
                }
                catch (Exception ex)
                {
                    YargRoomBridgePlugin.Log?.LogError($"MainThreadDispatcher error: {ex}");
                }
            }
        }

        public static async Task<T> InvokeAsync<T>(Func<T> func, int timeoutMs = 8000)
        {
            if (IsMainThread)
            {
                return func();
            }

            var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
            _queue.Enqueue(() =>
            {
                try
                {
                    tcs.TrySetResult(func());
                }
                catch (Exception ex)
                {
                    tcs.TrySetException(ex);
                }
            });

            var completed = await Task.WhenAny(tcs.Task, Task.Delay(timeoutMs)).ConfigureAwait(false);
            if (completed != tcs.Task)
            {
                throw new TimeoutException($"Unity main thread did not respond within {timeoutMs}ms.");
            }

            return await tcs.Task.ConfigureAwait(false);
        }

        public static Task InvokeAsync(Action action, int timeoutMs = 8000)
        {
            return InvokeAsync<bool>(() =>
            {
                action();
                return true;
            }, timeoutMs);
        }
    }
}
