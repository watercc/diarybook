# DiaryBook

DiaryBook is a local, single-user diary. Write dated entries, revisit or edit them from history, and search their titles and text.

## Run the draft

From this directory, run the following command with Python 3.10 or newer. The app uses the Python standard library.

```sh
python3 app.py
```

Open [DiaryBook in your browser](http://127.0.0.1:8000/). Leave the terminal open while you use the diary. Press **Ctrl+C** in the terminal to stop it.

If port 8000 is in use, choose another port with `python3 app.py --port 8080` and open the address printed in the terminal.

## Develop with live reload

Start DiaryBook with `python3 app.py --reload`. When you save changes to `web/index.html`, `web/style.css`, or `web/journal.js`, the open browser page refreshes automatically. Live reload waits for pending diary edits to save and reopens the selected entry. Restart the server after changing Python files to load the new backend code.

## Use the diary

- Start writing in the editor. The app saves after a short pause. **Save entry**, **⌘S**, and **Ctrl+S** save immediately.
- Select an entry in **History** to read or edit it. Use the search box to find an entry by title, text, or date in `YYYY-MM-DD` format.
- Choose **Small**, **Regular**, or **Large** under **Text size**. The browser remembers your choice.
- Put the cursor where you want a picture and click **Insert picture**. Choose JPG, PNG, GIF, or WebP files up to 8 MB each and 24 MB total per entry. Pictures render in **Preview**. Use **Edit text** to continue writing or remove a picture by deleting its marker.

## Diary files

Click **Download .txt** to save the entry currently in the editor through your browser. The file goes to your browser’s download folder, or you can choose a location if your browser prompts you. The download includes any edits still in the editor.

For an entry with pictures, **Download with pictures** creates a standalone `.html` file with the images embedded. Open it in a browser to read it offline. Plain-text downloads and the automatic `.txt` files show picture names in the text.

DiaryBook saves one UTF-8 `.txt` file per entry in `data/entries/`. Open these files directly in Finder with TextEdit or another text editor. Both autosave and **Save entry** update the file. The filename keeps the date from the first save, and the file itself contains the current title, date, and text. When you start the app, DiaryBook also creates text files for entries you saved before this feature was added.

To choose a different folder, pass its path when you start the app.

```sh
python3 app.py --entry-folder "$HOME/Documents/DiaryBook Entries"
```

DiaryBook uses `data/diary.sqlite3` for in-app history, search, and pictures. Make edits in DiaryBook so they appear in both places. Deleting an entry in the app removes its text file from the current entry folder. To back up the full journal with pictures, stop the app and make a copy of the database.
