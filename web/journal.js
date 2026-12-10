const byId = (id) => document.getElementById(id);
const journal = document.querySelector('.journal');
const editor = byId('editor');
const dateField = byId('entry-date');
const titleField = byId('entry-title');
const bodyField = byId('entry-body');
const preview = byId('entry-preview');
const previewButton = byId('preview-entry');
const pictureButton = byId('insert-picture');
const pictureInput = byId('picture-file');
const fontSize = byId('font-size');
const searchBox = byId('search');
const historyList = byId('entry-list');
const historyMessage = byId('history-message');
const historyRetry = byId('history-retry');
const historyToggle = byId('history-toggle');
const saveButton = byId('save-entry');
const downloadButton = byId('download-entry');
const pictureDownload = byId('download-pictures');
const deleteButton = byId('delete-entry');
const deleteDialog = byId('delete-dialog');

const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'full' });
const monthName = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const shortDate = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric' });
const numberFormat = new Intl.NumberFormat();
const mobile = window.matchMedia('(max-width: 50rem)');
const fontKey = 'diarybook-text-size';
const pictureMarker = /!\[([^\]\r\n]{0,160})\]\(picture:([0-9a-f]{32})\)/g;
const pictureTypes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const maxPictureSize = 8 * 1024 * 1024;
const maxTotalPictureSize = 24 * 1024 * 1024;
const maxPictures = 20;

let entryId;
let savedEntry;
let pendingWrite;
let saveTimer;
let activeSave;
let searchTimer;
let historyRequest = 0;
let locked = false;
let pictures = new Map();
let savedPictureIds = new Set();
let addingPictures = false;

function localToday() {
    const now = new Date();
    const localTime = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
    return localTime.toISOString().slice(0, 10);
}

function parseDate(value) {
    return new Date(`${value}T12:00:00`);
}

function editorValues() {
    return { date: dateField.value, title: titleField.value.trim(), body: bodyField.value };
}

function hasValidDate() {
    return dateField.value.length === 10 && dateField.validity.valid;
}

function hasChanges(values = editorValues()) {
    if (pendingWrite) return true;
    if (!savedEntry) return Boolean(values.title || values.body.trim());
    return values.date !== savedEntry.date || values.title !== savedEntry.title || values.body !== savedEntry.body;
}

function referencedPictures(body) {
    return new Set(Array.from(body.matchAll(pictureMarker), (match) => match[2]).filter((id) => pictures.has(id)));
}

function entryTextCount(body) {
    let characters = 0;
    const remainingText = body.replace(pictureMarker, ' ')
        .replace(/(?=\p{Script=Han})\p{Ideographic}/gu, () => {
            characters++;
            return ' ';
        });
    const words = remainingText.split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
    const wordCount = `${numberFormat.format(words)} ${words === 1 ? 'word' : 'words'}`;
    if (!characters) return wordCount;

    const characterCount = `${numberFormat.format(characters)} Chinese ${characters === 1 ? 'character' : 'characters'}`;
    return words ? `${wordCount} · ${characterCount}` : characterCount;
}

function updateEditorInfo() {
    byId('entry-day').textContent = hasValidDate() ? longDate.format(parseDate(dateField.value)) : '';
    const body = bodyField.value.trim();
    const hasPictures = referencedPictures(body).size > 0;
    byId('word-count').textContent = entryTextCount(body);
    byId('editor-heading').textContent = savedEntry ? 'My journal' : 'New entry';
    saveButton.disabled = locked || Boolean(activeSave) || !hasValidDate() || !hasChanges();
    downloadButton.disabled = locked || !hasValidDate() || !(savedEntry || titleField.value.trim() || body);
    pictureDownload.hidden = !hasPictures;
    pictureDownload.disabled = locked || !hasValidDate();
    pictureButton.disabled = locked || addingPictures;
    previewButton.hidden = !hasPictures;
    previewButton.disabled = locked;
    deleteButton.hidden = !savedEntry;
    deleteButton.disabled = locked || Boolean(activeSave);
}

function setSaveStatus(state, message) {
    const status = byId('save-status');
    status.dataset.state = state;
    if (status.textContent !== message) status.textContent = message;
}

function showEditorError(message = '') {
    const error = byId('editor-error');
    error.textContent = message;
    error.hidden = !message;
}

function setLocked(value) {
    locked = value;
    dateField.disabled = value;
    titleField.readOnly = value;
    bodyField.readOnly = value;
    byId('new-entry').disabled = value;
    byId('mobile-new').disabled = value;
    updateEditorInfo();
}

function setHistoryOpen(open) {
    journal.dataset.historyOpen = String(open);
    historyToggle.setAttribute('aria-expanded', String(open));
}

function selectEntry(entry) {
    savedEntry = entry;
    pictures = new Map((entry?.pictures ?? []).map((picture) => [picture.id, picture]));
    savedPictureIds = new Set(pictures.keys());
    pendingWrite = null;
    entryId = entry?.id ?? crypto.randomUUID();
    dateField.value = entry?.date ?? localToday();
    titleField.value = entry?.title ?? '';
    bodyField.value = entry?.body ?? '';
    bodyField.scrollTop = 0;
    setPreview(pictures.size > 0);
    showEditorError();
    updateEditorInfo();
    updateHistorySelection();
    if (entry) {
        setSaveStatus('saved', 'Saved locally');
    } else {
        setSaveStatus('idle', 'Autosave is on');
    }
}

async function request(path, options) {
    const response = await fetch(path, { signal: AbortSignal.timeout(10_000), ...options });
    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || 'DiaryBook could not complete the request. Try again.');
    }
    return response.status === 204 ? null : response.json();
}

function saveEntry() {
    clearTimeout(saveTimer);
    if (activeSave) return activeSave;
    if (!hasChanges()) return Promise.resolve(true);

    activeSave = persistChanges().finally(() => {
        activeSave = null;
        updateEditorInfo();
    });
    updateEditorInfo();
    return activeSave;
}

async function persistChanges() {
    while (hasChanges()) {
        const values = pendingWrite ?? editorValues();
        if (!values.date || values.date.length !== 10) {
            setSaveStatus('error', 'Choose a date to save');
            return false;
        }
        pendingWrite = values;
        const referenced = referencedPictures(values.body);
        const uploads = Array.from(referenced).filter((id) => !savedPictureIds.has(id)).map((id) => ({ id, data: pictures.get(id).data }));
        setSaveStatus('saving', 'Saving…');
        showEditorError();
        try {
            const { revision } = await request(`/api/entries/${entryId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...values, revision: savedEntry?.revision ?? null, pictures: uploads }),
            });
            savedEntry = { id: entryId, ...values, revision };
            savedPictureIds = referenced;
            pendingWrite = null;
        } catch (error) {
            if (error.name !== 'TimeoutError' && !(error instanceof TypeError) && !(error instanceof SyntaxError)) {
                pendingWrite = null;
            }
            setSaveStatus('error', 'Save failed');
            showEditorError(pendingWrite ? 'Check that DiaryBook is running, then try saving again.' : error.message);
            return false;
        }
        void refreshHistory();
    }
    setSaveStatus('saved', 'Saved locally');
    return true;
}

function downloadFile(file, date, title, extension) {
    const fileTitle = title.normalize().replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').slice(0, 48).replace(/^-+|-+$/g, '');
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${date}-${fileTitle || 'diary-entry'}.${extension}`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadEntry() {
    const { date, title, body } = editorValues();
    const text = body.replace(pictureMarker, (_, name) => `[Picture: ${name || 'untitled'}]`);
    const file = new Blob([`${title || 'Untitled entry'}\n${date}\n\n${text}`], { type: 'text/plain;charset=utf-8' });
    downloadFile(file, date, title, 'txt');
}

function renderEntryBody(target, body) {
    target.replaceChildren();
    let start = 0;
    for (const match of body.matchAll(pictureMarker)) {
        const picture = pictures.get(match[2]);
        if (!picture || !pictureTypes.has(picture.type)) continue;
        const image = target.ownerDocument.createElement('img');
        image.src = `data:${picture.type};base64,${picture.data}`;
        image.alt = match[1] || 'Diary picture';
        target.append(body.slice(start, match.index), image);
        start = match.index + match[0].length;
    }
    target.append(body.slice(start));
}

function setPreview(open) {
    bodyField.hidden = open;
    preview.hidden = !open;
    previewButton.textContent = open ? 'Edit text' : 'Preview';
    previewButton.setAttribute('aria-expanded', String(open));
    if (open) renderEntryBody(preview, bodyField.value);
    else preview.replaceChildren();
}

function downloadWithPictures() {
    const { date, title, body } = editorValues();
    const label = title || 'Untitled entry';
    const page = document.implementation.createHTMLDocument(label);
    page.documentElement.lang = 'en';
    const charset = page.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    const viewport = page.createElement('meta');
    viewport.name = 'viewport';
    viewport.content = 'width=device-width, initial-scale=1';
    const style = page.createElement('style');
    style.textContent = 'body{max-width:42rem;margin:3rem auto;padding:0 1rem;font:1.1rem/1.7 system-ui,sans-serif;color:#242d28;background:#f7f6f1} h1{line-height:1.2} article{margin-top:1.5rem;white-space:pre-wrap;overflow-wrap:anywhere} img{display:block;max-width:100%;height:auto;border-radius:.5rem}';
    page.head.prepend(charset, viewport);
    page.head.append(style);
    const heading = page.createElement('h1');
    heading.textContent = label;
    const day = page.createElement('time');
    day.dateTime = date;
    day.textContent = date;
    const article = page.createElement('article');
    renderEntryBody(article, body);
    page.body.append(heading, day, article);
    const file = new Blob(['<!doctype html>\n', page.documentElement.outerHTML], { type: 'text/html;charset=utf-8' });
    downloadFile(file, date, title, 'html');
}

function readPicture(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',', 2)[1]);
        reader.onerror = () => reject(new Error('Could not read the picture. Choose it again.'));
        reader.readAsDataURL(file);
    });
}

async function insertPictures(files) {
    if (!files.length || locked || addingPictures) return;
    const currentEntryId = entryId;
    addingPictures = true;
    updateEditorInfo();
    try {
        const existing = Array.from(referencedPictures(bodyField.value), (id) => pictures.get(id));
        if (files.some((file) => !pictureTypes.has(file.type))) throw new Error('Choose a JPG, PNG, GIF, or WebP picture.');
        if (files.some((file) => file.size > maxPictureSize)) throw new Error('Each picture can be up to 8 MB.');
        const combined = [...existing, ...files];
        if (combined.length > maxPictures) throw new Error('An entry can hold up to 20 pictures.');
        if (combined.reduce((total, picture) => total + picture.size, 0) > maxTotalPictureSize) {
            throw new Error('The pictures in an entry can total up to 24 MB.');
        }
        const additions = await Promise.all(files.map(async (file) => ({
            id: crypto.randomUUID().replaceAll('-', ''),
            type: file.type,
            size: file.size,
            name: file.name.replace(/[\[\]\r\n]/g, ' ').slice(0, 160),
            data: await readPicture(file),
        })));
        if (entryId !== currentEntryId || locked) return;
        const position = bodyField.selectionEnd;
        const markers = additions.map(({ id, name }) => `![${name}](picture:${id})`).join('\n');
        const before = position && bodyField.value[position - 1] !== '\n' ? '\n' : '';
        const after = bodyField.value[position] === '\n' ? '' : '\n';
        const insertion = `${before}${markers}${after}`;
        if (bodyField.value.length + insertion.length > bodyField.maxLength) {
            throw new Error('There is not enough room in this entry to insert another picture.');
        }
        for (const picture of additions) pictures.set(picture.id, picture);
        bodyField.setRangeText(insertion, position, position, 'end');
        onEditorInput();
        setPreview(true);
        preview.focus();
    } catch (error) {
        if (entryId === currentEntryId) showEditorError(error.message);
    } finally {
        addingPictures = false;
        updateEditorInfo();
    }
}

function onEditorInput() {
    clearTimeout(saveTimer);
    showEditorError();
    updateEditorInfo();
    if (!hasChanges()) {
        setSaveStatus(savedEntry ? 'saved' : 'idle', savedEntry ? 'Saved locally' : 'Autosave is on');
    } else if (!hasValidDate()) {
        setSaveStatus('error', 'Choose a date to save');
    } else if (!activeSave) {
        setSaveStatus('pending', 'Unsaved changes');
        saveTimer = setTimeout(saveEntry, 750);
    }
}

async function openEntry(id = null) {
    if (locked) return;
    if (id && id === entryId) {
        if (mobile.matches) {
            setHistoryOpen(false);
            (preview.hidden ? bodyField : preview).focus();
        }
        return;
    }
    setLocked(true);
    let loaded = false;
    try {
        if (!await saveEntry()) return;
        const entry = id ? await request(`/api/entries/${id}`) : null;
        selectEntry(entry);
        setHistoryOpen(false);
        loaded = true;
    } catch {
        showEditorError('This entry could not be opened. Try again.');
        void refreshHistory();
    } finally {
        setLocked(false);
    }
    if (loaded) (id ? (preview.hidden ? bodyField : preview) : titleField).focus();
}

function updateHistorySelection() {
    for (const button of historyList.querySelectorAll('button')) {
        if (button.dataset.entryId === entryId) {
            button.setAttribute('aria-current', 'true');
        } else {
            button.removeAttribute('aria-current');
        }
    }
}

function renderHistory(entries, query) {
    const previouslyFocused = document.activeElement?.dataset.entryId;
    const fragment = document.createDocumentFragment();
    let activeMonth;
    let group;
    let focusTarget;
    for (const entry of entries) {
        const day = parseDate(entry.date);
        const month = entry.date.slice(0, 7);
        if (month !== activeMonth) {
            activeMonth = month;
            group = document.createElement('section');
            group.className = 'month-group';
            const heading = document.createElement('h3');
            heading.textContent = monthName.format(day);
            group.append(heading);
            fragment.append(group);
        }

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'entry-link';
        button.dataset.entryId = entry.id;
        const title = document.createElement('span');
        title.className = 'list-title';
        title.textContent = entry.title || 'Untitled entry';
        button.append(title);
        if (entry.preview.trim()) {
            const preview = document.createElement('span');
            preview.className = 'list-preview';
            preview.textContent = entry.preview;
            button.append(preview);
        }
        const date = document.createElement('time');
        date.dateTime = entry.date;
        date.textContent = shortDate.format(day);
        button.append(date);
        group.append(button);
        if (entry.id === previouslyFocused) focusTarget = button;
    }
    historyList.replaceChildren(fragment);
    updateHistorySelection();
    focusTarget?.focus({ preventScroll: true });
    historyMessage.hidden = entries.length > 0;
    if (!entries.length) {
        historyMessage.textContent = query ? 'No entries match your search.' : 'Your saved entries will appear here.';
    }
}

async function refreshHistory() {
    const requestNumber = ++historyRequest;
    const query = searchBox.value.trim();
    historyRetry.hidden = true;
    if (!historyList.childElementCount) {
        historyMessage.hidden = false;
        historyMessage.textContent = 'Loading entries…';
    }
    try {
        const entries = await request(`/api/entries?${new URLSearchParams({ q: query })}`);
        if (requestNumber === historyRequest) renderHistory(entries, query);
    } catch {
        if (requestNumber !== historyRequest) return;
        historyMessage.hidden = false;
        historyMessage.textContent = 'Could not load history. Check that DiaryBook is running and try again.';
        historyRetry.hidden = false;
    }
}

async function deleteEntry() {
    if (locked || !savedEntry) return;
    setLocked(true);
    let deleted = false;
    try {
        if (!await saveEntry()) return;
        await request(`/api/entries/${entryId}`, {
            method: 'DELETE',
            headers: { 'If-Match': savedEntry.revision },
        });
        selectEntry(null);
        void refreshHistory();
        deleted = true;
    } catch (error) {
        showEditorError(error.message);
    } finally {
        setLocked(false);
    }
    if (deleted) titleField.focus();
}

function setFontSize(value) {
    editor.dataset.fontSize = value;
    fontSize.value = value;
}

editor.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!locked) void saveEntry();
});

for (const field of [dateField, titleField, bodyField]) field.addEventListener('input', onEditorInput);
for (const button of [byId('new-entry'), byId('mobile-new')]) button.addEventListener('click', () => openEntry());
downloadButton.addEventListener('click', downloadEntry);
pictureDownload.addEventListener('click', downloadWithPictures);
pictureButton.addEventListener('click', () => pictureInput.click());
pictureInput.addEventListener('change', () => {
    const files = Array.from(pictureInput.files);
    pictureInput.value = '';
    void insertPictures(files);
});
previewButton.addEventListener('click', () => {
    setPreview(preview.hidden);
    (preview.hidden ? bodyField : preview).focus();
});
historyRetry.addEventListener('click', refreshHistory);

searchBox.addEventListener('input', () => {
    historyRequest++;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(refreshHistory, 160);
});

historyList.addEventListener('click', (event) => {
    const entry = event.target.closest('[data-entry-id]');
    if (entry) void openEntry(entry.dataset.entryId);
});

historyToggle.addEventListener('click', () => {
    const opening = journal.dataset.historyOpen !== 'true';
    setHistoryOpen(opening);
    if (opening) searchBox.focus();
});

fontSize.addEventListener('change', () => {
    const value = fontSize.value;
    setFontSize(value);
    try {
        localStorage.setItem(fontKey, value);
    } catch {
        // The size control still works if the browser blocks preference storage.
    }
});

deleteButton.addEventListener('click', () => {
    deleteDialog.returnValue = 'cancel';
    deleteDialog.showModal();
});
deleteDialog.addEventListener('close', () => {
    if (deleteDialog.returnValue === 'delete') void deleteEntry();
});

document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!locked && !deleteDialog.open) void saveEntry();
    }
});

window.addEventListener('beforeunload', (event) => {
    if (hasChanges()) {
        event.preventDefault();
        event.returnValue = true;
    }
});

try {
    const remembered = localStorage.getItem(fontKey);
    if (['small', 'regular', 'large'].includes(remembered)) setFontSize(remembered);
} catch {
    // The regular size is the default when no preference is available.
}

selectEntry(null);
void refreshHistory();

if (byId('live-reload')) {
    const resumeKey = 'diarybook-live-reload-entry';
    window.addEventListener('diarybook:before-reload', (event) => {
        if (locked || activeSave || addingPictures || deleteDialog.open || hasChanges()) {
            event.preventDefault();
            return;
        }
        try {
            if (savedEntry) sessionStorage.setItem(resumeKey, savedEntry.id);
        } catch {
            // Live reload also works when the browser blocks session storage.
        }
    });

    try {
        const entryToResume = sessionStorage.getItem(resumeKey);
        sessionStorage.removeItem(resumeKey);
        if (entryToResume) void openEntry(entryToResume);
    } catch {
        // Open a fresh editor when session storage is unavailable.
    }
}
