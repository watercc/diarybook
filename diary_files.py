from pathlib import Path
from tempfile import NamedTemporaryFile

from entry_pictures import plain_text


def find_entry_file(folder, entry_id):
    return next(folder.glob(f"????-??-??--{entry_id}.txt"), None)


def write_entry_file(folder, entry_id, entry_date, title, body):
    path = find_entry_file(folder, entry_id) or folder / f"{entry_date}--{entry_id}.txt"
    content = f"{title or 'Untitled entry'}\n{entry_date}\n\n{plain_text(body)}".encode("utf-8")
    try:
        if path.read_bytes() == content:
            return
    except FileNotFoundError:
        pass

    temporary = NamedTemporaryFile(dir=folder, prefix=".diary-", delete=False)
    temporary_path = Path(temporary.name)
    try:
        with temporary:
            temporary.write(content)
        temporary_path.replace(path)
    finally:
        temporary_path.unlink(missing_ok=True)


def remove_entry_file(folder, entry_id):
    path = find_entry_file(folder, entry_id)
    if path:
        path.unlink(missing_ok=True)
