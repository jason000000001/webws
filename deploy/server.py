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
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "80"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
SITE_DIR = os.path.realpath(os.environ.get("WEBWS_SITE_DIR", os.path.join(BASE_DIR, "site")))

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
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, Range")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_HEAD(self):
        self.handle_request(head_only=True)

    def do_GET(self):
        self.handle_request(head_only=False)

    def handle_request(self, head_only: bool = False):
        try:
            parsed = urllib.parse.urlsplit(self.path)
            path = urllib.parse.unquote(parsed.path or "/")
            if path in GIPHY_ROUTES:
                self.handle_giphy(path, parsed.query, head_only)
            elif path == "/__webws_media_proxy":
                self.handle_media_proxy(parsed.query, head_only)
            elif path == "/__webws_version":
                self._send_json(200, load_version(), {"Cache-Control": "no-store"}, head_only=head_only)
            elif path == "/healthz":
                self._send_bytes(200, b"ok", "text/plain; charset=utf-8", {"Cache-Control": "no-store"}, head_only=head_only)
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
