import argparse
from contextlib import closing
from datetime import date, datetime, timezone
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

from diary_files import remove_entry_file, write_entry_file
from entry_pictures import load_pictures, picture_changes, picture_ids, plain_text, read_picture_uploads, write_picture_changes


ROOT = Path(__file__).resolve().parent
ASSETS = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/journal.js": ("journal.js", "text/javascript; charset=utf-8"),
    "/live-reload.js": ("live-reload.js", "text/javascript; charset=utf-8"),
}
MAX_REQUEST_BYTES = 36_000_000


def frontend_version(index=None):
    digest = sha256()
    for filename, _ in ASSETS.values():
        content = index if filename == "index.html" and index is not None else (ROOT / "web" / filename).read_bytes()
        digest.update(sha256(content).digest())
    return digest.hexdigest()


def open_database(path):
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return closing(connection)


def initialize_database(path):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open_database(path) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS entries (
                id TEXT PRIMARY KEY,
                entry_date TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS entries_by_date
            ON entries (entry_date DESC, updated_at DESC)
        """)
        connection.execute("""
            CREATE TABLE IF NOT EXISTS pictures (
                entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
                id TEXT NOT NULL,
                media_type TEXT NOT NULL,
                content BLOB NOT NULL,
                PRIMARY KEY (entry_id, id)
            )
        """)


def initialize_entry_files(database, folder):
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open_database(database) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        rows = connection.execute("SELECT id, entry_date, title, body FROM entries")
        for row in rows:
            write_entry_file(folder, *row)


def validate_entry(payload):
    if not isinstance(payload, dict):
        raise ValueError("Send an entry as a JSON object.")
    entry_date, title, body = (payload.get(key) for key in ("date", "title", "body"))
    if not all(isinstance(value, str) for value in (entry_date, title, body)):
        raise ValueError("Provide a date, title, and entry text.")
    if date.fromisoformat(entry_date).isoformat() != entry_date:
        raise ValueError("Choose a valid entry date.")
    if len(title) > 160 or len(body) > 100_000:
        raise ValueError("Use up to 160 characters for the title and 100,000 for the entry.")
    revision = payload.get("revision")
    if revision is not None and not isinstance(revision, str):
        raise ValueError("Invalid revision.")
    return entry_date, title.strip(), body, revision


class DiaryServer(ThreadingHTTPServer):
    def __init__(self, port, database, entry_folder, live_reload=False):
        self.database = database
        self.entry_folder = entry_folder
        self.live_reload = live_reload
        super().__init__(("127.0.0.1", port), DiaryHandler)

    def accepts_host(self, host):
        return host in {f"127.0.0.1:{self.server_port}", f"localhost:{self.server_port}"}


class DiaryHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if not self.check_origin():
            return
        address = urlsplit(self.path)
        if address.path in ASSETS:
            self.serve_asset(*ASSETS[address.path])
        elif address.path == "/api/frontend-version" and self.server.live_reload:
            try:
                self.send_json(200, {"version": frontend_version()})
            except OSError:
                self.send_json(503, {"error": "Frontend files are temporarily unavailable."})
        elif address.path == "/api/entries":
            query = parse_qs(address.query).get("q", [""])[0].strip()
            self.list_entries(query)
        else:
            entry_id = self.entry_id(address.path)
            if entry_id:
                with open_database(self.server.database) as connection, connection:
                    connection.execute("BEGIN")
                    row = connection.execute("""
                        SELECT id, entry_date AS date, title, body, updated_at AS revision
                        FROM entries WHERE id = ?
                    """, (entry_id,)).fetchone()
                    if row is not None:
                        entry = dict(row)
                        entry["pictures"] = load_pictures(connection, entry_id)
                if row is not None:
                    self.send_json(200, entry)
                    return
            self.send_json(404, {"error": "Entry or page not found."})

    def serve_asset(self, filename, content_type):
        try:
            content = (ROOT / "web" / filename).read_bytes()
            if filename == "index.html" and self.server.live_reload:
                version = frontend_version(index=content)
                script = f'<script id="live-reload" src="/live-reload.js" data-version="{version}" defer></script>'
                content = content.replace(b"<!-- live reload -->", script.encode("ascii"), 1)
        except OSError:
            self.send_json(503, {"error": "Frontend files are temporarily unavailable."})
            return
        self.respond(200, content, content_type)

    def do_PUT(self):
        if not self.check_origin():
            return
        entry_id = self.entry_id(urlsplit(self.path).path)
        if not entry_id:
            self.send_json(404, {"error": "Entry not found."})
            return
        if self.headers.get_content_type() != "application/json":
            self.send_json(415, {"error": "Send the entry as JSON."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > MAX_REQUEST_BYTES:
                raise ValueError
            payload = json.loads(self.rfile.read(length))
        except (ValueError, RecursionError):
            self.send_json(400, {"error": "The entry could not be read."})
            return
        try:
            entry_date, title, body, revision = validate_entry(payload)
            title.encode("utf-8")
            body.encode("utf-8")
        except ValueError:
            self.send_json(400, {"error": "Check the date and entry length, then try again."})
            return
        try:
            referenced = picture_ids(body)
            uploads = read_picture_uploads(payload.get("pictures", []), referenced)
            with open_database(self.server.database) as connection, connection:
                connection.execute("BEGIN IMMEDIATE")
                row = connection.execute("""
                    SELECT entry_date, title, body, updated_at FROM entries WHERE id = ?
                """, (entry_id,)).fetchone()
                previous_revision = row["updated_at"] if row else None
                values = (entry_date, title, body)
                added, removed = picture_changes(connection, entry_id, referenced, uploads)
                if row and tuple(row)[:3] == values and not added and not removed:
                    updated_at = previous_revision  # A retry may follow a successful write.
                elif previous_revision == revision:
                    updated_at = datetime.now(timezone.utc).isoformat()
                    connection.execute("""
                        INSERT INTO entries (id, entry_date, title, body, updated_at)
                        VALUES (?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            entry_date = excluded.entry_date,
                            title = excluded.title,
                            body = excluded.body,
                            updated_at = excluded.updated_at
                    """, (entry_id, *values, updated_at))
                    write_picture_changes(connection, entry_id, added, removed)
                else:
                    raise EntryConflict
                write_entry_file(self.server.entry_folder, entry_id, *values)
        except EntryConflict:
            self.send_json(409, {"error": "This entry changed in another tab. Copy your text before reloading."})
            return
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
            return
        except OSError:
            self.send_json(503, {"error": "DiaryBook could not write the text file. Check that the entry folder is writable, then try saving again."})
            return
        except sqlite3.Error:
            self.send_json(503, {"error": "The journal could not save. Try again."})
            return
        self.send_json(200, {"revision": updated_at})

    def do_DELETE(self):
        if not self.check_origin():
            return
        entry_id = self.entry_id(urlsplit(self.path).path)
        if not entry_id:
            self.send_json(404, {"error": "Entry not found."})
            return
        try:
            with open_database(self.server.database) as connection, connection:
                result = connection.execute("""
                    DELETE FROM entries WHERE id = ? AND updated_at = ?
                """, (entry_id, self.headers.get("If-Match")))
                if result.rowcount == 0:
                    row = connection.execute("SELECT 1 FROM entries WHERE id = ?", (entry_id,)).fetchone()
                    if row:
                        raise EntryConflict
                remove_entry_file(self.server.entry_folder, entry_id)
        except EntryConflict:
            self.send_json(409, {"error": "This entry changed in another tab. Reload it before deleting."})
            return
        except (OSError, sqlite3.Error):
            self.send_json(503, {"error": "The entry could not be deleted. Try again."})
            return
        self.respond(204, b"", "application/json")

    def list_entries(self, query):
        # Treat punctuation in a search as literal text, including SQL wildcards.
        term = "%" + query.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        with open_database(self.server.database) as connection:
            rows = connection.execute("""
                SELECT id, entry_date AS date, title, substr(trim(body), 1, 512) AS preview
                FROM entries
                WHERE title LIKE ? ESCAPE '!' OR body LIKE ? ESCAPE '!' OR entry_date LIKE ? ESCAPE '!'
                ORDER BY entry_date DESC, updated_at DESC, id
            """, (term, term, term)).fetchall()
        self.send_json(200, [dict(row, preview=plain_text(row["preview"])[:140]) for row in rows])

    def check_origin(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if self.server.accepts_host(host) and origin in (None, f"http://{host}"):
            return True
        self.send_json(403, {"error": "Open the journal from its local address."})
        return False

    @staticmethod
    def entry_id(path):
        prefix = "/api/entries/"
        if path.startswith(prefix):
            candidate = path[len(prefix):]
            try:
                if str(UUID(candidate)) == candidate:
                    return candidate
            except ValueError:
                pass
        return None

    def send_json(self, status, payload):
        self.respond(status, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8")

    def respond(self, status, content, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if content:
            self.wfile.write(content)

    def log_request(self, code="-", size="-"):
        pass  # Search terms can contain diary text, so omit request URLs from logs.


class EntryConflict(Exception):
    pass


def main():
    parser = argparse.ArgumentParser(description="Run DiaryBook on this computer.")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--database", type=Path, default=ROOT / "data" / "diary.sqlite3")
    parser.add_argument("--entry-folder", type=Path, help="folder for the plain-text diary files")
    parser.add_argument("--reload", action="store_true", help="refresh the browser when frontend files change")
    arguments = parser.parse_args()
    database = arguments.database.expanduser().resolve()
    entry_folder = (arguments.entry_folder or database.parent / "entries").expanduser().resolve()
    try:
        with DiaryServer(arguments.port, database, entry_folder, live_reload=arguments.reload) as server:
            initialize_database(database)
            initialize_entry_files(database, entry_folder)
            print(f"DiaryBook is running at http://127.0.0.1:{server.server_port}/", flush=True)
            print(f"Diary text files: {entry_folder}", flush=True)
            if arguments.reload:
                print("Frontend live reload is on.", flush=True)
            print("Press Ctrl+C to stop.", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nDiaryBook stopped.")
    except (OSError, sqlite3.Error) as error:
        parser.exit(1, f"DiaryBook could not start: {error}\n")


if __name__ == "__main__":
    main()
