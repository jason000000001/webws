#!/usr/bin/env python3
"""WebWS production server: static site + Giphy proxy + WhatsApp media proxy.

Zero third-party dependencies (Python 3 stdlib only). Listens on 0.0.0.0:80 by
default. Deploy layout:
    /opt/webws/server.py      this script
    /opt/webws/site/          built web/dist contents + version.json
"""
import json
import mimetypes
import os
import posixpath
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "80"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.realpath(os.environ.get("WEBWS_SITE_DIR", os.path.join(BASE_DIR, "site")))
BACKEND_BASE = os.environ.get("WEBWS_BACKEND", "http://127.0.0.1:49593").rstrip("/")

GIPHY_ROUTES = {
    "/giphy/stickers/trending": ("/stickers/trending", "IcFGVIXMF58T3GwUillos3P7haFgbzTq"),
    "/giphy/stickers/search": ("/stickers/search", "IcFGVIXMF58T3GwUillos3P7haFgbzTq"),
    "/giphy/gifs/search": ("/gifs/search", "g3Dm3RlhPhuOA"),
    "/giphy/gifs/trending": ("/gifs/trending", "g3Dm3RlhPhuOA"),
}
GIPHY_BASE = "https://api.giphy.com/v1"
GIPHY_MAX_BYTES = 8 * 1024 * 1024

EXTRA_TYPES = {
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}

# Shared opener with a short timeout. Redirects are followed automatically.
ssl_ctx = None
try:
    import ssl

    ssl_ctx = ssl.create_default_context()
except Exception:  # pragma: no cover
    pass


def http_get(url: str, timeout: float = 20.0):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (WebWS proxy)",
            "Accept": "*/*",
        },
        method="GET",
    )
    if ssl_ctx is not None:
        return urllib.request.urlopen(req, timeout=timeout, context=ssl_ctx)
    return urllib.request.urlopen(req, timeout=timeout)


def load_version():
    p = os.path.join(SITE_DIR, "version.json")
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict) and "version" in data and "build" in data:
                return data
    except Exception:
        pass
    return {"version": "0.0.0", "build": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "WebWS"
    sys_version = ""

    # ------------------------------------------------------------- utilities
    def log_message(self, fmt, *args):
        ts = time.strftime("%Y-%m-%d %H:%M:%S")
        sys.stdout.write("[%s] %s - %s\n" % (ts, self.address_string(), fmt % args))
        sys.stdout.flush()

    def _send_bytes(self, status: int, body: bytes, content_type: str, extra_headers=None, head_only=False):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if not head_only and body:
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _send_json(self, status: int, obj, extra_headers=None, head_only=False):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        h = {"Cache-Control": "no-store"}
        if extra_headers:
            h.update(extra_headers)
        self._send_bytes(status, body, "application/json; charset=utf-8", h, head_only=head_only)

    # ------------------------------------------------------------- handlers
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, Range")
        self.send_header("Access-Control-Expose-Headers", "access-token, x-access-token, x-webws-session")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        self.handle_request(head_only=True)

    def do_GET(self):
        self.handle_request(head_only=False)

    def do_POST(self):
        self.handle_request(head_only=False, method="POST")

    def do_PUT(self):
        self.handle_request(head_only=False, method="PUT")

    def do_PATCH(self):
        self.handle_request(head_only=False, method="PATCH")

    def do_DELETE(self):
        self.handle_request(head_only=False, method="DELETE")

    def _is_backend_path(self, path: str) -> bool:
        return path == "/health" or path.startswith("/api/")

    def _read_body(self) -> bytes:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def handle_backend(self, path: str, query: str, method: str, head_only: bool = False):
        body = b"" if method in ("GET", "HEAD") else self._read_body()
        url = BACKEND_BASE + path + (("?" + query) if query else "")
        headers = {"Accept": self.headers.get("Accept") or "application/json"}
        for h in ("Authorization", "Content-Type", "X-WebWS-Session"):
            v = self.headers.get(h)
            if v:
                headers[h] = v
        req = urllib.request.Request(url, data=body if method not in ("GET", "HEAD") else None, headers=headers, method=method)
        try:
            try:
                resp = urllib.request.urlopen(req, timeout=30.0, context=ssl_ctx) if ssl_ctx is not None else urllib.request.urlopen(req, timeout=30.0)
                status = resp.status
            except urllib.error.HTTPError as e:
                resp = e
                status = e.code
            try:
                resp_body = resp.read(256 * 1024 * 1024)
                resp_headers = resp.headers
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
            ctype = resp_headers.get("Content-Type") or "application/json; charset=utf-8"
            extra = {"Cache-Control": "no-store", "Access-Control-Allow-Origin": "*"}
            for h in ("access-token", "x-access-token", "x-webws-session"):
                v = resp_headers.get(h)
                if v:
                    extra[h] = v
            self._send_bytes(status, resp_body, ctype, extra, head_only=head_only)
        except Exception as exc:
            self._send_json(502, {"code": 502, "message": "后端服务不可用：%s" % exc}, {"Access-Control-Allow-Origin": "*"}, head_only=head_only)

    def handle_websocket(self, path: str, query: str, target_url: str = None, forward_path: str = None, override_host: str = None, override_origin: str = None):
        """Tunnel a WebSocket upgrade to the backend service or an upstream WSS endpoint."""
        if (self.headers.get("Upgrade") or "").lower() != "websocket":
            self._send_json(400, {"code": 400, "message": "WebSocket upgrade required"})
            return
        target = urllib.parse.urlsplit(target_url or BACKEND_BASE)
        host = target.hostname or "127.0.0.1"
        use_tls = target.scheme in ("https", "wss")
        port = target.port or (443 if use_tls else 80)
        try:
            raw_sock = socket.create_connection((host, port), timeout=10.0)
            if use_tls:
                ctx = ssl_ctx or ssl.create_default_context()
                upstream = ctx.wrap_socket(raw_sock, server_hostname=host)
            else:
                upstream = raw_sock
        except Exception as exc:
            self._send_json(502, {"code": 502, "message": "后端 WebSocket 服务不可用：%s" % exc})
            return
        try:
            req_path = forward_path or (path + (("?" + query) if query else ""))
            if forward_path and query:
                req_path = forward_path + "?" + query
            lines = ["GET %s HTTP/1.1" % req_path]
            for h in ("Host", "Upgrade", "Connection", "Sec-WebSocket-Key", "Sec-WebSocket-Version", "Sec-WebSocket-Protocol", "Origin", "Authorization", "Cookie"):
                v = self.headers.get(h)
                if not v:
                    continue
                if h == "Host":
                    v = override_host or (host if port in (80, 443) else "%s:%d" % (host, port))
                elif h == "Origin" and override_origin:
                    v = override_origin
                lines.append("%s: %s" % (h, v))
            if override_origin and not self.headers.get("Origin"):
                lines.append("Origin: %s" % override_origin)
            lines.append("X-Forwarded-For: %s" % self.client_address[0])
            upstream.sendall(("\r\n".join(lines) + "\r\n\r\n").encode("latin-1"))

            upstream.settimeout(10.0)
            response = b""
            while b"\r\n\r\n" not in response:
                chunk = upstream.recv(4096)
                if not chunk:
                    break
                response += chunk
            head, sep, rest = response.partition(b"\r\n\r\n")
            if not head:
                raise RuntimeError("empty handshake response")
            self.wfile.write(head + sep)
            if rest:
                self.wfile.write(rest)
            self.wfile.flush()
            if b" 101 " not in head.split(b"\r\n", 1)[0] + b" ":
                self.close_connection = True
                return

            client_sock = self.connection
            upstream.settimeout(None)
            client_sock.settimeout(None)

            def pipe(src, dst):
                try:
                    while True:
                        data = src.recv(65536)
                        if not data:
                            break
                        dst.sendall(data)
                except Exception:
                    pass
                finally:
                    try:
                        dst.shutdown(socket.SHUT_WR)
                    except Exception:
                        pass

            t1 = threading.Thread(target=pipe, args=(client_sock, upstream), daemon=True)
            t2 = threading.Thread(target=pipe, args=(upstream, client_sock), daemon=True)
            t1.start()
            t2.start()
            t1.join()
            t2.join()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            try:
                self.log_message("websocket proxy error: %s", exc)
            except Exception:
                pass
        finally:
            try:
                upstream.close()
            except Exception:
                pass
            self.close_connection = True

    def handle_request(self, head_only: bool = False, method: str = "GET"):
        try:
            parsed = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(parsed.path or "/")
            if self._is_backend_path(path):
                self.handle_backend(path, parsed.query, method, head_only=head_only)
            elif path in GIPHY_ROUTES:
                self.handle_giphy(path, parsed.query, head_only)
            elif path == "/__webws_media_proxy":
                self.handle_media_proxy(parsed.query, head_only)
            elif path == "/__webws_version":
                self._send_json(200, load_version(), {"Cache-Control": "no-store"}, head_only=head_only)
            elif path == "/healthz":
                self._send_bytes(200, b"ok", "text/plain; charset=utf-8", {"Cache-Control": "no-store"}, head_only=head_only)
            elif path == "/wa-ws":
                self.handle_websocket(
                    path,
                    parsed.query,
                    target_url="wss://web.whatsapp.com",
                    forward_path="/ws/chat",
                    override_host="web.whatsapp.com",
                    override_origin="https://web.whatsapp.com",
                )
            elif path.startswith("/ws/"):
                self.handle_websocket(path, parsed.query)
            else:
                self.serve_static(path, head_only)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:  # pragma: no cover
            try:
                self._send_json(500, {"error": str(exc)})
            except Exception:
                pass

    def handle_giphy(self, path: str, query: str, head_only: bool):
        upstream_path, api_key = GIPHY_ROUTES[path]
        params = urllib.parse.parse_qsl(query, keep_blank_values=True)
        params = [(k, v) for (k, v) in params if k != "api_key"]
        params.append(("api_key", api_key))
        qs = urllib.parse.urlencode(params)
        url = "%s%s?%s" % (GIPHY_BASE, upstream_path, qs)
        try:
            with http_get(url, timeout=15.0) as resp:
                body = resp.read(GIPHY_MAX_BYTES)
                status = resp.status
        except urllib.error.HTTPError as e:
            try:
                body = e.read(GIPHY_MAX_BYTES)
            except Exception:
                body = b""
            status = e.code
        except Exception as e:
            self._send_json(
                502,
                {"meta": {"status": 502, "msg": str(e)}, "data": []},
                {"x-webws-giphy-proxy": "1"},
                head_only=head_only,
            )
            return
        self._send_bytes(
            status,
            body,
            "application/json; charset=utf-8",
            {"Cache-Control": "no-store", "x-webws-giphy-proxy": "1", "Access-Control-Allow-Origin": "*"},
            head_only=head_only,
        )

    def handle_media_proxy(self, query: str, head_only: bool):
        qs = urllib.parse.parse_qs(query)
        target = (qs.get("url") or [""])[0]
        try:
            t = urllib.parse.urlsplit(target)
        except Exception:
            t = None
        host = (t.hostname or "").lower() if t else ""
        if not t or t.scheme != "https" or not (host == "whatsapp.net" or host.endswith(".whatsapp.net")):
            self._send_bytes(400, b"untrusted url", "text/plain; charset=utf-8", {"x-webws-media-proxy": "1"}, head_only=head_only)
            return
        try:
            resp = http_get(target, timeout=25.0)
        except urllib.error.HTTPError as e:
            resp = e
        except Exception as e:
            self._send_bytes(502, str(e).encode("utf-8"), "text/plain; charset=utf-8", {"x-webws-media-proxy": "1"}, head_only=head_only)
            return
        try:
            status = resp.status if hasattr(resp, "status") else resp.code
            headers = resp.headers
            length = headers.get("Content-Length")
            self.send_response(status)
            self.send_header("x-webws-media-proxy", "1")
            self.send_header("Access-Control-Allow-Origin", "*")
            ct = headers.get("Content-Type")
            if ct:
                self.send_header("Content-Type", ct)
            if length:
                self.send_header("Content-Length", length)
            else:
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            if not head_only:
                while True:
                    chunk = resp.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            try:
                resp.close()
            except Exception:
                pass

    def serve_static(self, path: str, head_only: bool):
        if path.endswith("/"):
            path = path + "index.html"
        # Prevent path traversal
        rel = posixpath.normpath(path).lstrip("/")
        if rel.startswith(".."):
            rel = "index.html"
        full = os.path.realpath(os.path.join(SITE_DIR, rel))
        if not (full == SITE_DIR or full.startswith(SITE_DIR + os.sep)):
            self._send_bytes(403, b"Forbidden", "text/plain; charset=utf-8", head_only=head_only)
            return
        if not os.path.isfile(full):
            # Missing hashed assets → 404; other paths → SPA fallback
            if path.startswith("/assets/"):
                self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", head_only=head_only)
                return
            full = os.path.join(SITE_DIR, "index.html")
            if not os.path.isfile(full):
                self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", head_only=head_only)
                return
        ext = os.path.splitext(full)[1].lower()
        ctype = EXTRA_TYPES.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
        try:
            st = os.stat(full)
            size = st.st_size
        except OSError:
            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8", head_only=head_only)
            return
        if rel.startswith("assets/"):
            cache = "public, max-age=31536000, immutable"
        else:
            cache = "no-cache"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        if ext == ".wasm":
            self.send_header("Cross-Origin-Resource-Policy", "cross-origin")
        self.end_headers()
        if head_only:
            return
        try:
            with open(full, "rb") as f:
                while True:
                    chunk = f.read(64 * 1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 256


if __name__ == "__main__":
    os.makedirs(SITE_DIR, exist_ok=True)
    httpd = Server((HOST, PORT), Handler)
    sys.stdout.write("WebWS server listening on http://%s:%d (site: %s)\n" % (HOST, PORT, SITE_DIR))
    sys.stdout.flush()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
