using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace YargRoomBridge
{
    public sealed class BridgeException : Exception
    {
        public int StatusCode { get; }

        public BridgeException(int statusCode, string message) : base(message)
        {
            StatusCode = statusCode;
        }
    }

    public sealed class BridgeBinaryResponse
    {
        public int StatusCode { get; }
        public string ContentType { get; }
        public byte[] Body { get; }
        public string CacheControl { get; }

        public BridgeBinaryResponse(byte[] body, string contentType = "application/octet-stream", int statusCode = 200, string cacheControl = "no-store")
        {
            Body = body ?? Array.Empty<byte>();
            ContentType = contentType;
            StatusCode = statusCode;
            CacheControl = cacheControl;
        }
    }

    public sealed class HttpBridgeServer : IDisposable
    {
        private const int MAX_HEADER_BYTES = 32 * 1024;
        private const int MAX_BODY_BYTES = 2 * 1024 * 1024;

        private readonly int _port;
        private readonly Func<string, string, Dictionary<string, string>, JObject, Task<object>> _handler;
        private TcpListener _listener;
        private CancellationTokenSource _cts;

        public int Port => _port;

        public HttpBridgeServer(int port, Func<string, string, Dictionary<string, string>, JObject, Task<object>> handler)
        {
            _port = port;
            _handler = handler;
        }

        public void Start()
        {
            _cts = new CancellationTokenSource();
            _listener = new TcpListener(IPAddress.Loopback, _port);
            _listener.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
            _listener.Start();
            _ = AcceptLoopAsync(_cts.Token);
        }

        private async Task AcceptLoopAsync(CancellationToken ct)
        {
            while (!ct.IsCancellationRequested)
            {
                TcpClient client = null;
                try
                {
                    client = await _listener.AcceptTcpClientAsync().ConfigureAwait(false);
                    _ = HandleClientAsync(client, ct);
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (SocketException)
                {
                    if (ct.IsCancellationRequested) break;
                }
                catch (Exception ex)
                {
                    client?.Dispose();
                    YargRoomBridgePlugin.Log?.LogWarning($"HTTP accept error: {ex.Message}");
                }
            }
        }

        private async Task HandleClientAsync(TcpClient client, CancellationToken ct)
        {
            using (client)
            {
                client.ReceiveTimeout = 10000;
                client.SendTimeout = 10000;
                client.NoDelay = true;

                try
                {
                    using var stream = client.GetStream();
                    var req = await ReadRequestAsync(stream, ct).ConfigureAwait(false);
                    if (req == null)
                    {
                        return;
                    }

                    if (string.Equals(req.Method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
                    {
                        await WriteResponseAsync(stream, 204, "").ConfigureAwait(false);
                        return;
                    }

                    JObject bodyObj = new();
                    if (!string.IsNullOrWhiteSpace(req.Body))
                    {
                        try
                        {
                            bodyObj = JObject.Parse(req.Body);
                        }
                        catch
                        {
                            await WriteJsonAsync(stream, 400, new { error = "Invalid JSON body" }).ConfigureAwait(false);
                            return;
                        }
                    }

                    var result = await _handler(req.Method, req.Path, req.Query, bodyObj).ConfigureAwait(false);
                    if (result is BridgeBinaryResponse binResp)
                    {
                        await WriteBinaryResponseAsync(stream, binResp.StatusCode, binResp.ContentType, binResp.Body, binResp.CacheControl).ConfigureAwait(false);
                    }
                    else
                    {
                        await WriteJsonAsync(stream, 200, result).ConfigureAwait(false);
                    }
                }
                catch (BridgeException bex)
                {
                    try
                    {
                        await WriteJsonAsync(client.GetStream(), bex.StatusCode, new { error = bex.Message }).ConfigureAwait(false);
                    }
                    catch { }
                }
                catch (TimeoutException tex)
                {
                    try
                    {
                        await WriteJsonAsync(client.GetStream(), 504, new { error = tex.Message }).ConfigureAwait(false);
                    }
                    catch { }
                }
                catch (IOException ioEx)
                {
                    YargRoomBridgePlugin.Log?.LogDebug($"HTTP client disconnected: {ioEx.Message}");
                }
                catch (SocketException sockEx)
                {
                    YargRoomBridgePlugin.Log?.LogDebug($"HTTP socket closed: {sockEx.Message}");
                }
                catch (Exception ex)
                {
                    YargRoomBridgePlugin.Log?.LogError($"HTTP request error: {ex}");
                    try
                    {
                        await WriteJsonAsync(client.GetStream(), 500, new { error = ex.Message }).ConfigureAwait(false);
                    }
                    catch { }
                }
            }
        }

        private sealed class ParsedRequest
        {
            public string Method;
            public string Path;
            public Dictionary<string, string> Query;
            public string Body;
        }

        private static async Task<ParsedRequest> ReadRequestAsync(NetworkStream stream, CancellationToken ct)
        {
            using var headerBuf = new MemoryStream();
            var singleByte = new byte[1];
            int matched = 0;

            while (headerBuf.Length < MAX_HEADER_BYTES)
            {
                int read = await stream.ReadAsync(singleByte, 0, 1, ct).ConfigureAwait(false);
                if (read == 0)
                {
                    return null;
                }

                byte b = singleByte[0];
                headerBuf.WriteByte(b);

                if (matched == 0 && b == '\r') matched = 1;
                else if (matched == 1 && b == '\n') matched = 2;
                else if (matched == 2 && b == '\r') matched = 3;
                else if (matched == 3 && b == '\n') break;
                else matched = b == '\r' ? 1 : 0;
            }

            if (headerBuf.Length == 0 || matched != 3)
            {
                return null;
            }

            string headerText = Encoding.ASCII.GetString(headerBuf.ToArray());
            var lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
            if (lines.Length == 0)
            {
                return null;
            }

            var reqParts = lines[0].Split(' ');
            if (reqParts.Length < 2)
            {
                return null;
            }

            string method = reqParts[0].ToUpperInvariant();
            string rawTarget = reqParts[1];
            string path = rawTarget;
            var query = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            int qIdx = rawTarget.IndexOf('?');
            if (qIdx >= 0)
            {
                path = rawTarget.Substring(0, qIdx);
                string qs = rawTarget.Substring(qIdx + 1);
                foreach (var pair in qs.Split('&'))
                {
                    if (string.IsNullOrEmpty(pair)) continue;
                    int eq = pair.IndexOf('=');
                    if (eq >= 0)
                    {
                        string k = Uri.UnescapeDataString(pair.Substring(0, eq).Replace('+', ' '));
                        string v = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                        query[k] = v;
                    }
                    else
                    {
                        string k = Uri.UnescapeDataString(pair.Replace('+', ' '));
                        query[k] = "";
                    }
                }
            }

            int contentLength = 0;
            bool expectContinue = false;
            for (int i = 1; i < lines.Length; i++)
            {
                int colon = lines[i].IndexOf(':');
                if (colon <= 0) continue;
                string name = lines[i].Substring(0, colon).Trim();
                string value = lines[i].Substring(colon + 1).Trim();
                if (string.Equals(name, "Content-Length", StringComparison.OrdinalIgnoreCase))
                {
                    if (!int.TryParse(value, out contentLength) || contentLength < 0 || contentLength > MAX_BODY_BYTES)
                    {
                        throw new BridgeException(413, "Invalid or too large Content-Length");
                    }
                }
                else if (string.Equals(name, "Expect", StringComparison.OrdinalIgnoreCase) &&
                         value.IndexOf("100-continue", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    expectContinue = true;
                }
            }

            if (expectContinue)
            {
                var cont = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                await stream.WriteAsync(cont, 0, cont.Length, ct).ConfigureAwait(false);
            }

            string body = "";
            if (contentLength > 0)
            {
                var bodyBytes = new byte[contentLength];
                int offset = 0;
                while (offset < contentLength)
                {
                    int read = await stream.ReadAsync(bodyBytes, offset, contentLength - offset, ct).ConfigureAwait(false);
                    if (read == 0) break;
                    offset += read;
                }
                body = Encoding.UTF8.GetString(bodyBytes, 0, offset);
            }

            return new ParsedRequest
            {
                Method = method,
                Path = path,
                Query = query,
                Body = body
            };
        }

        private static Task WriteJsonAsync(NetworkStream stream, int statusCode, object payload)
        {
            string json = JsonConvert.SerializeObject(payload);
            return WriteResponseAsync(stream, statusCode, json);
        }

        private static Task WriteResponseAsync(NetworkStream stream, int statusCode, string jsonBody)
        {
            byte[] bodyBytes = Encoding.UTF8.GetBytes(jsonBody ?? "");
            string contentType = statusCode == 204 ? null : "application/json; charset=utf-8";
            return WriteBinaryResponseAsync(stream, statusCode, contentType, bodyBytes, "no-store");
        }

        private static async Task WriteBinaryResponseAsync(NetworkStream stream, int statusCode, string contentType, byte[] bodyBytes, string cacheControl)
        {
            string reason = statusCode switch
            {
                200 => "OK",
                204 => "No Content",
                400 => "Bad Request",
                404 => "Not Found",
                409 => "Conflict",
                413 => "Payload Too Large",
                500 => "Internal Server Error",
                504 => "Gateway Timeout",
                _ => "OK"
            };

            byte[] data = bodyBytes ?? Array.Empty<byte>();
            var sb = new StringBuilder();
            sb.Append($"HTTP/1.1 {statusCode} {reason}\r\n");
            if (statusCode != 204 && !string.IsNullOrEmpty(contentType))
            {
                sb.Append($"Content-Type: {contentType}\r\n");
            }
            sb.Append($"Content-Length: {data.Length}\r\n");
            sb.Append($"Cache-Control: {(string.IsNullOrEmpty(cacheControl) ? "no-store" : cacheControl)}\r\n");
            sb.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            await stream.WriteAsync(headerBytes, 0, headerBytes.Length).ConfigureAwait(false);
            if (data.Length > 0)
            {
                await stream.WriteAsync(data, 0, data.Length).ConfigureAwait(false);
            }
            await stream.FlushAsync().ConfigureAwait(false);
        }

        public void Dispose()
        {
            try { _cts?.Cancel(); } catch { }
            try { _listener?.Stop(); } catch { }
            try { _cts?.Dispose(); } catch { }
        }
    }
}
