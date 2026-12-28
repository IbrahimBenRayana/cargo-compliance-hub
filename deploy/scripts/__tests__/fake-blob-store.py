"""Stands in for Azure Blob Storage, with the rules the backup relies on: a new
file needs the add token and a matching checksum, a name is never reused,
listing needs the list token, and nothing can be read or deleted."""
import base64, hashlib, os, sys
from email.utils import formatdate
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

root, port = sys.argv[1], int(sys.argv[2])


class Store(BaseHTTPRequestHandler):
    def answer(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_PUT(self):
        url = urlparse(self.path)
        data = self.rfile.read(int(self.headers["Content-Length"]))
        path = os.path.join(root, url.path.removeprefix("/nightly/"))
        if url.query != "sig=add":
            return self.answer(403, b"<Code>AuthorizationPermissionMismatch</Code>")
        if os.path.exists(os.path.join(root, "refuse")) and "settings" in path:
            return self.answer(403, b"<Code>AuthenticationFailed</Code>")
        if any(os.path.exists(os.path.join(root, "refuse-" + what)) and os.path.basename(path).startswith(what) for what in ("base", "ready")):
            return self.answer(403, b"<Code>AuthenticationFailed</Code>")
        if os.path.exists(path):
            return self.answer(409, b"<Code>BlobAlreadyExists</Code>")
        if self.headers["x-ms-blob-type"] != "BlockBlob" or base64.b64encode(hashlib.md5(data).digest()).decode() != self.headers["Content-MD5"]:
            return self.answer(400, b"<Code>Md5Mismatch</Code>")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        self.answer(201)

    def do_GET(self):
        q = parse_qs(urlparse(self.path).query)
        if q.get("comp") != ["list"] or q.get("sig") != ["list"]:
            return self.answer(403)
        names = sorted(os.path.relpath(os.path.join(d, f), root) for d, _, fs in os.walk(root) for f in fs)
        self.answer(200, "".join(f"<Blob><Name>{n}</Name><Properties><Last-Modified>{formatdate(os.path.getmtime(os.path.join(root, n)), usegmt=True)}</Last-Modified></Properties></Blob>" for n in names if n.startswith(q["prefix"][0])).encode())

    def log_message(self, *_):
        pass


HTTPServer(("127.0.0.1", port), Store).serve_forever()
