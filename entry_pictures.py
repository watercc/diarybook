import base64
import re


MAX_PICTURE_BYTES = 8 * 1024 * 1024
MAX_TOTAL_PICTURE_BYTES = 24 * 1024 * 1024
MAX_PICTURES = 20
PICTURE_ID = re.compile(r"[0-9a-f]{32}")
PICTURE_MARKER = re.compile(r"!\[([^\]\r\n]{0,160})\]\(picture:([0-9a-f]{32})\)")


def picture_ids(body):
    return {match[2] for match in PICTURE_MARKER.finditer(body)}


def plain_text(body):
    return PICTURE_MARKER.sub(lambda match: f"[Picture: {match[1] or 'untitled'}]", body)


def picture_type(content):
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if content.startswith(b"RIFF") and content[8:12] == b"WEBP":
        return "image/webp"
    return None


def read_picture_uploads(payload, referenced):
    if not isinstance(payload, list) or len(payload) > MAX_PICTURES:
        raise ValueError("An entry can hold up to 20 pictures.")
    uploads = {}
    total_bytes = 0
    for item in payload:
        if not isinstance(item, dict):
            raise ValueError("The picture could not be read.")
        picture_id, encoded = item.get("id"), item.get("data")
        if (not isinstance(picture_id, str) or not PICTURE_ID.fullmatch(picture_id)
                or picture_id not in referenced or picture_id in uploads or not isinstance(encoded, str)):
            raise ValueError("The picture could not be matched to its entry.")
        if len(encoded) > 4 * ((MAX_PICTURE_BYTES + 2) // 3):
            raise ValueError("Each picture can be up to 8 MB.")
        try:
            content = base64.b64decode(encoded, validate=True)
        except ValueError as error:
            raise ValueError("The picture could not be read.") from error
        if len(content) > MAX_PICTURE_BYTES:
            raise ValueError("Each picture can be up to 8 MB.")
        media_type = picture_type(content)
        if media_type is None:
            raise ValueError("Choose a JPG, PNG, GIF, or WebP picture.")
        total_bytes += len(content)
        if total_bytes > MAX_TOTAL_PICTURE_BYTES:
            raise ValueError("The pictures in an entry can total up to 24 MB.")
        uploads[picture_id] = (media_type, content)
    return uploads


def load_pictures(connection, entry_id):
    rows = connection.execute("SELECT id, media_type, content FROM pictures WHERE entry_id = ?", (entry_id,))
    return [{"id": row["id"], "type": row["media_type"], "size": len(row["content"]),
             "data": base64.b64encode(row["content"]).decode("ascii")}
            for row in rows]


def picture_changes(connection, entry_id, referenced, uploads):
    rows = connection.execute("SELECT id, length(content) AS size FROM pictures WHERE entry_id = ?", (entry_id,))
    stored = {row["id"]: row["size"] for row in rows}
    retained = stored.keys() & referenced
    for picture_id in retained & uploads.keys():
        current = connection.execute("""
            SELECT media_type, content FROM pictures WHERE entry_id = ? AND id = ?
        """, (entry_id, picture_id)).fetchone()
        if tuple(current) != uploads[picture_id]:
            raise ValueError("This picture has changed. Insert it again to save a new copy.")
    added = {picture_id: upload for picture_id, upload in uploads.items() if picture_id not in stored}
    if len(retained) + len(added) > MAX_PICTURES:
        raise ValueError("An entry can hold up to 20 pictures.")
    if sum(stored[picture_id] for picture_id in retained) + sum(len(data) for _, data in added.values()) > MAX_TOTAL_PICTURE_BYTES:
        raise ValueError("The pictures in an entry can total up to 24 MB.")
    return added, stored.keys() - referenced


def write_picture_changes(connection, entry_id, added, removed):
    connection.executemany("""
        DELETE FROM pictures WHERE entry_id = ? AND id = ?
    """, ((entry_id, picture_id) for picture_id in removed))
    connection.executemany("""
        INSERT INTO pictures (entry_id, id, media_type, content) VALUES (?, ?, ?, ?)
    """, ((entry_id, picture_id, *upload) for picture_id, upload in added.items()))
