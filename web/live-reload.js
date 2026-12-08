(() => {
    const loadedVersion = document.currentScript.dataset.version;

    async function checkForChanges() {
        try {
            const response = await fetch('/api/frontend-version', { signal: AbortSignal.timeout(5000) });
            if (response.ok) {
                const { version } = await response.json();
                if (version !== loadedVersion) {
                    const reload = new Event('diarybook:before-reload', { cancelable: true });
                    if (window.dispatchEvent(reload)) {
                        window.location.reload();
                        return;
                    }
                }
            }
        } catch {
            // A file can be briefly unavailable while the editor replaces it.
        }
        window.setTimeout(checkForChanges, 1000);
    }

    window.setTimeout(checkForChanges, 1000);
})();
