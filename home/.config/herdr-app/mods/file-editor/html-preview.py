"""Serve one HTML file and its project assets to a local browser."""
import base64
from html.parser import HTMLParser
import http.server
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import select
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, quote, unquote, urlsplit

# Herdr core caps command stdout at 8 MiB. Read one extra byte to detect oversize assets.
MAX_ASSET = 8 * 1024 * 1024 - 1
IDLE = 15 * 60
WIDTH, HEIGHT = 1080, 1440
# Herdr draws the snapshot as one image, and some GPUs can't hold one taller than 8192 px.
MAX_HEIGHT = 8000
RENDER_TIMEOUT = 24
# HTML wants the encoding declared in the first 1024 bytes. Browsers look a little further, and so does this.
DECLARATION = 8192
# How ISO-2022-JP switches to Japanese. It is the one encoding on the web whose pages also pass as UTF-8.
ISO_2022_JP = re.compile(rb"\x1b(?:\$[@B]|\(I)")
CSP = ("sandbox allow-same-origin; default-src 'none'; "
       "img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:")
# The snapshot only needs the page and the assets its policy permits.
SNAPSHOT_TYPES = {
    "html": "text/html", "htm": "text/html", "css": "text/css",
    "png": "image/png", "apng": "image/apng", "jpg": "image/jpeg", "jpeg": "image/jpeg",
    "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml", "avif": "image/avif",
    "bmp": "image/bmp", "ico": "image/x-icon",
    "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf",
}
BROWSER_TYPES = {
    **SNAPSHOT_TYPES,
    "js": "text/javascript", "mjs": "text/javascript", "json": "application/json",
    "wasm": "application/wasm", "webmanifest": "application/manifest+json",
    "mp4": "video/mp4", "webm": "video/webm", "ogv": "video/ogg", "vtt": "text/vtt",
    "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "m4a": "audio/mp4",
    "aac": "audio/aac", "flac": "audio/flac", "opus": "audio/ogg",
}

# Resolve the selected directory and find its Git root in one remote call.
PROJECT_REMOTE = r'''
parent=$(realpath -- "$1") || exit 1
printf '%s\0' "$parent"
git -C "$parent" rev-parse --show-toplevel || :
'''

# Apply the same checks to the resolved remote path before sending any bytes.
READ_REMOTE = '''
root=$(realpath -- "$1") && file=$(realpath -- "$2") || exit 1
limit=$3 page=$4 extension=$5
prefix=${root%/}/
case "$file" in "$prefix"*) relative=${file#"$prefix"} ;; *) exit 1 ;; esac
if [ "$relative" != "$page" ]; then
  case "$page" in */*) folder=${page%/*}/ ;; *) folder= ;; esac
  case "/${relative#"$folder"}" in */.*) exit 1 ;; esac
fi
case "$(printf '%s' "${file##*/}" | LC_ALL=C tr A-Z a-z)" in
  *."$extension") ;; *) exit 1 ;;
esac
[ -f "$file" ] && head -c "$limit" "$file"
'''


class Project:
    def __init__(self, path, machine, draft=None):
        self.machine = machine
        self.draft = Path(draft) if draft else None
        # Resolve the selected folder, but check a file link like any other asset.
        self.path = PurePosixPath(path) if machine else Path(path)
        if machine:
            query = self.command("sh", "-c", PROJECT_REMOTE, "html-preview", str(self.path.parent))
            result = subprocess.check_output(query, stderr=subprocess.DEVNULL, timeout=6).decode()
            parent, root = result.split("\0", 1)
            self.path = PurePosixPath(parent) / self.path.name
        else:
            self.path = self.path.parent.resolve() / self.path.name
            git = ["git", "-C", str(self.path.parent), "rev-parse", "--show-toplevel"]
            try:
                root = subprocess.check_output(git, stderr=subprocess.DEVNULL, timeout=6).decode()
            except (OSError, subprocess.SubprocessError, UnicodeError):
                root = ""
        candidate = type(self.path)(root.rstrip("\n"))
        self.root = candidate if candidate.is_absolute() and self.path.is_relative_to(candidate) else self.path.parent
        self.page = self.path.relative_to(self.root).as_posix()
        self.folder = self.page.removesuffix(self.path.name)

    def command(self, *args):
        if self.machine:
            return ["hc", "exec", "--on", self.machine, "--timeout", "6", "--", *args]
        return list(args)

    def check_path(self, relative, extension):
        # Only the selected page and its parent folders may have hidden names.
        if relative != self.page and "/." in "/" + relative.removeprefix(self.folder):
            raise FileNotFoundError
        if not relative.lower().endswith("." + extension):
            raise FileNotFoundError

    def read(self, relative, static):
        if any(p in ("", ".", "..") or "\\" in p or "\0" in p for p in relative.split("/")):
            raise FileNotFoundError
        if not self.machine and os.name == "nt" and ":" in relative:
            raise FileNotFoundError
        extension = relative.rpartition(".")[2].lower()
        mime = (SNAPSHOT_TYPES if static else BROWSER_TYPES).get(extension)
        if not mime:
            raise FileNotFoundError
        self.check_path(relative, extension)
        file = self.root / relative
        if self.draft and file == self.path:
            return self.draft.read_bytes(), mime
        if self.machine:
            data = subprocess.check_output(
                self.command("sh", "-c", READ_REMOTE, "html-preview", str(self.root), str(file),
                             str(MAX_ASSET + 1), self.page, extension),
                stderr=subprocess.DEVNULL, timeout=8,
            )
        else:
            file = file.resolve(strict=True)
            self.check_path(file.relative_to(self.root).as_posix(), extension)
            if not file.is_file():
                raise FileNotFoundError
            with file.open("rb") as stream:
                data = stream.read(MAX_ASSET + 1)
        if len(data) > MAX_ASSET:
            raise FileNotFoundError
        return data, mime


class Declaration(HTMLParser):
    """Whether a <meta> tag names the page's encoding."""
    found = False

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            values = {name: (value or "").lower() for name, value in attrs}
            old = values.get("http-equiv") == "content-type" and "charset" in values.get("content", "")
            self.found = self.found or old or "charset" in values


def undeclared_utf8(page):
    """Whether a page is UTF-8 but doesn't say so, which leaves the browser to guess."""
    try:
        page.decode()
    except UnicodeDecodeError:
        return False
    declaration = Declaration()
    try:
        declaration.feed(page[:DECLARATION].decode("latin-1"))
    except (AssertionError, NotImplementedError):
        pass  # Older Pythons stop at markup such as "<![x". What came before it counts.
    return not (declaration.found or ISO_2022_JP.search(page))


class Server(http.server.ThreadingHTTPServer):
    def __init__(self, project, static):
        super().__init__(("127.0.0.1", 0), Request)
        self.project, self.static = project, static
        self.host = f"127.0.0.1:{self.server_port}"
        self.cookie = f"herdr_html_{self.server_port}"
        self.token = secrets.token_urlsafe(24)
        self.last = time.monotonic()
        route = quote(project.page)
        self.url = f"http://{self.host}/{route}?__herdr_preview={self.token}"


class Request(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        parts = urlsplit(self.path)
        cookies = (c.strip() for c in self.headers.get("Cookie", "").split(";"))
        ticket = parse_qs(parts.query).get("__herdr_preview") == [self.server.token]
        allowed = f"{self.server.cookie}={self.server.token}" in cookies
        if self.headers.get("Host") != self.server.host or not (ticket or allowed):
            self.send_error(404)
            return
        self.server.last = time.monotonic()
        relative = unquote(parts.path).removeprefix("/")
        try:
            data, mime = self.server.project.read(relative, self.server.static)
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            self.send_error(404)
            return
        # The header wins over the page's own <meta>, so a saved page that declares an encoding keeps it.
        # A draft is always UTF-8.
        if mime == "text/html" and (self.server.static or undeclared_utf8(data)):
            mime += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if ticket:
            self.send_header("Set-Cookie", f"{self.server.cookie}={self.server.token}; Path=/; HttpOnly; SameSite=Strict")
        if self.server.static:
            self.send_header("Content-Security-Policy", CSP)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass


def chrome(home):
    for name in ("chromium", "chromium-browser", "google-chrome", "chrome", "msedge"):
        if executable := shutil.which(name):
            return executable
    for folder in (Path("/Applications"), Path(home) / "Applications"):
        for name in ("Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"):
            executable = folder / f"{name}.app/Contents/MacOS/{name}"
            if os.access(executable, os.X_OK):
                return str(executable)
    raise RuntimeError("Install Chrome or Chromium on this desktop for HTML snapshots.")


class DevTools:
    """Chrome's DevTools protocol over a pair of pipes: JSON messages that end in a zero byte."""

    def __init__(self, commands, replies):
        self.commands, self.replies = commands, replies
        self.deadline = time.monotonic() + RENDER_TIMEOUT
        self.last, self.rest, self.answers, self.loaded = 0, bytearray(), {}, set()

    def receive(self):
        if not select.select([self.replies], [], [], max(0, self.deadline - time.monotonic()))[0]:
            raise RuntimeError("The browser took too long to render this page.")
        chunk = os.read(self.replies, 1 << 16)
        if not chunk:
            raise RuntimeError("The browser closed before it rendered this page.")
        self.rest += chunk
        if 0 not in chunk:
            return
        *messages, self.rest = self.rest.split(b"\0")
        for message in map(json.loads, messages):
            if "id" in message:
                self.answers[message["id"]] = message
            elif message.get("method") == "Page.lifecycleEvent" and message["params"]["name"] == "load":
                self.loaded.add(message["params"]["loaderId"])

    def call(self, method, session=None, **params):
        self.last += 1
        request = {"id": self.last, "method": method, "params": params}
        if session:
            request["sessionId"] = session
        os.write(self.commands, json.dumps(request).encode() + b"\0")
        while self.last not in self.answers:
            self.receive()
        answer = self.answers.pop(self.last)
        if "error" in answer:
            raise RuntimeError(f"The browser could not render this page: {answer['error'].get('message')}")
        return answer["result"]

    def capture(self, url):
        """Return a PNG of the page from its top, its height, and whether the page goes on below it."""
        target = self.call("Target.createTarget", url="about:blank")["targetId"]
        session = self.call("Target.attachToTarget", targetId=target, flatten=True)["sessionId"]
        # A window as tall as the page would stretch what is sized to the screen (100vh).
        # Keep the usual window and capture beyond it.
        self.call("Emulation.setDeviceMetricsOverride", session, width=WIDTH, height=HEIGHT,
                  deviceScaleFactor=1, mobile=False)
        self.call("Page.enable", session)
        self.call("Page.setLifecycleEventsEnabled", session, enabled=True)
        page = self.call("Page.navigate", session, url=url)
        if page.get("errorText"):
            raise RuntimeError(f"The browser could not open this page: {page['errorText']}")
        while page["loaderId"] not in self.loaded:
            self.receive()
        full = math.ceil(self.call("Page.getLayoutMetrics", session)["cssContentSize"]["height"])
        height = min(max(full, HEIGHT), MAX_HEIGHT)
        image = self.call("Page.captureScreenshot", session, format="png", captureBeyondViewport=True,
                          clip={"x": 0, "y": 0, "width": WIDTH, "height": height, "scale": 1})
        return base64.b64decode(image["data"]), height, full > height


def attach(commands, replies, *command):
    """Become the browser, which reads commands on descriptor 3 and answers on 4."""
    import fcntl  # Unix only, as is this command.
    ends = []
    for end in (int(commands), int(replies)):
        # Either pipe may already be 3 or 4: move both away first.
        ends.append(fcntl.fcntl(end, fcntl.F_DUPFD, 10))
        os.close(end)
    for end, descriptor in zip(ends, (3, 4)):
        os.dup2(end, descriptor)
        os.close(end)
    os.execv(command[0], command)


def render(command, url):
    child_in, commands = os.pipe()
    replies, child_out = os.pipe()
    try:
        process = subprocess.Popen(
            [sys.executable, __file__, "attach", str(child_in), str(child_out), *command, "--remote-debugging-pipe"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            pass_fds=(child_in, child_out),
        )
    finally:
        os.close(child_in)
        os.close(child_out)
    try:
        tools = DevTools(commands, replies)
        result = tools.capture(url)
        try:
            tools.call("Browser.close")
            process.wait(5)
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            pass  # The picture is taken. The browser is killed below.
        return result
    finally:
        process.kill()
        process.wait()
        os.close(commands)
        os.close(replies)


def snapshot(path, machine, draft, output, home):
    browser = chrome(home)
    with Server(Project(path, machine, draft), static=True) as server, tempfile.TemporaryDirectory() as profile:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        command = [browser, "--headless", f"--user-data-dir={profile}", "--disable-extensions",
                   "--no-first-run", "--no-proxy-server", "--hide-scrollbars"]
        file = Path(output) / "page.png"
        try:
            if os.name == "nt":
                # Windows can't hand over the pipes this way. Take the first screen, and always say where it stops.
                subprocess.run([*command, f"--window-size={WIDTH},{HEIGHT}", f"--screenshot={file}", server.url],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True,
                               timeout=RENDER_TIMEOUT)
                height, cut = HEIGHT, True
            else:
                image, height, cut = render(command, server.url)
                file.write_bytes(image)
        finally:
            server.shutdown()
    print(json.dumps({"width": WIDTH, "height": height, "cut": cut}))


def serve(path, machine):
    with Server(Project(path, machine), static=False) as server:
        print(server.url, flush=True)
        sys.stdout.close()
        server.timeout = 15
        while time.monotonic() - server.last < IDLE:
            server.handle_request()


def browser(path, machine):
    # The browser can reload the page while the private loopback server is in use.
    with subprocess.Popen(
        [sys.executable, __file__, "serve", path, machine],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        start_new_session=True, text=True,
    ) as process:
        url = process.stdout.readline().strip()
        if not url:
            raise RuntimeError("Couldn't start the HTML preview server.")
        print(url, flush=True)
        # Leave the helper alive for the browser. Popen's context manager would wait for it.
        os._exit(0)


if __name__ == "__main__":
    try:
        {"attach": attach, "browser": browser, "snapshot": snapshot, "serve": serve}[sys.argv[1]](*sys.argv[2:])
    except (OSError, RuntimeError, subprocess.SubprocessError, ValueError) as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
