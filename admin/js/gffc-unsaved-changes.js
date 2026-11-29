(function () {
    'use strict';

    function initialize() {
        if (!document.getElementById('jsoneditor')) return;

        const pendingFields = new Set();
        let dialog;
        let destination;
        let trigger;
        let allowUnload = false;

        // Include text still waiting for the form's debounce timer. This only
        // updates the local editor; it does not save the configuration remotely.
        window.gffcMarkPendingConfigField = field => pendingFields.add(field);
        window.gffcClearPendingConfigField = field => pendingFields.delete(field);
        document.addEventListener('input', event => {
            if (event.target.matches && event.target.matches('[data-autosave="true"]')) {
                pendingFields.add(event.target);
            }
        }, true);

        function hasUnappliedRules() {
            return Boolean(window.GFFCGunBrokerLocal && typeof window.GFFCGunBrokerLocal.hasUnappliedRules === 'function' &&
                window.GFFCGunBrokerLocal.hasUnappliedRules());
        }

        function hasChanges() {
            try {
                for (const field of pendingFields) {
                    if (field.isConnected && typeof window.autoSave === 'function') {
                        window.autoSave(field);
                    }
                    pendingFields.delete(field);
                }
                return hasUnappliedRules() || (typeof window.hasUnsavedChanges === 'function' && window.hasUnsavedChanges());
            } catch (error) {
                // A malformed Advanced configuration must not disable the warning.
                return true;
            }
        }

        function leave(url) {
            allowUnload = true;
            try {
                window.location.assign(url);
            } finally {
                // Restore protection if a browser policy prevents navigation.
                window.setTimeout(() => { allowUnload = false; }, 1000);
            }
        }

        function showWarning(url, link) {
            if (!dialog) {
                dialog = document.createElement('dialog');
                dialog.id = 'gffc-unsaved-changes-dialog';
                dialog.setAttribute('aria-labelledby', 'gffc-unsaved-changes-title');
                dialog.setAttribute('aria-describedby', 'gffc-unsaved-changes-description');
                dialog.innerHTML = `
                    <div class="gffc-unsaved-header">
                        <span class="gffc-unsaved-brand" role="img" aria-label="FFL Cockpit"></span>
                        <span class="gffc-unsaved-section">Configuration</span>
                    </div>
                    <div class="gffc-unsaved-body">
                        <div class="gffc-unsaved-heading">
                            <span class="gffc-unsaved-icon" aria-hidden="true">!</span>
                            <h2 id="gffc-unsaved-changes-title">You have unsaved changes</h2>
                        </div>
                        <p id="gffc-unsaved-changes-description">Leaving this page will discard your configuration changes.</p>
                        <p class="gffc-unsaved-hint">To keep your edits, choose <strong>Keep editing</strong>, then <strong>Save Changes</strong>.</p>
                    </div>
                    <div class="gffc-unsaved-actions">
                        <button type="button" data-action="leave">Leave without saving</button>
                        <button type="button" data-action="stay" autofocus>Keep editing</button>
                    </div>`;
                document.body.appendChild(dialog);
                dialog.querySelector('[data-action="stay"]').addEventListener('click', () => dialog.close());
                dialog.querySelector('[data-action="leave"]').addEventListener('click', () => {
                    const url = destination;
                    dialog.close();
                    leave(url);
                });
                dialog.addEventListener('close', () => {
                    // A previous close event can arrive after the warning has reopened.
                    if (dialog.open) return;
                    destination = null;
                    if (trigger && trigger.isConnected) trigger.focus();
                });
            }

            const unapplied = hasUnappliedRules();
            dialog.querySelector('#gffc-unsaved-changes-description').textContent = unapplied ?
                'Leaving this page will discard your unfinished GunBroker rule edits and any unsaved configuration changes.' :
                'Leaving this page will discard your configuration changes.';
            dialog.querySelector('.gffc-unsaved-hint').innerHTML = unapplied ?
                'To keep your rule edits, choose <strong>Keep editing</strong>, then finish creating or updating your rules in GunBroker. Close the configuration dialog and click <strong>Save Changes</strong>.' :
                'To keep your edits, choose <strong>Keep editing</strong>, then <strong>Save Changes</strong>.';
            if (typeof dialog.showModal !== 'function') {
                const message = unapplied ? 'You have unfinished GunBroker rules. Cancel to finish editing, then Save Changes. Leave and discard your edits?' :
                    'You have unsaved changes in FFL Cockpit. Leave without saving?';
                if (window.confirm(message)) leave(url);
                return;
            }
            if (dialog.open) return;
            destination = url;
            trigger = link;
            dialog.showModal();
        }

        // Capture exits before a WordPress menu or inline link handler navigates.
        document.addEventListener('click', event => {
            if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            const link = event.target.closest('a[href]');
            if (!link || link.hasAttribute('download')) return;
            const target = (link.getAttribute('target') || '').toLowerCase();
            if (target && !['_self', '_parent', '_top'].includes(target)) return;
            const href = link.getAttribute('href');
            if (!href || href.charAt(0) === '#') return;

            let url;
            try { url = new URL(link.href, window.location.href); } catch (error) { return; }
            if (!['http:', 'https:'].includes(url.protocol)) return;
            // Switching Cockpit tabs or jumping to a section keeps the edits.
            if (url.hash && url.origin === window.location.origin && url.pathname === window.location.pathname && url.search === window.location.search) return;
            if (!hasChanges()) return;

            event.preventDefault();
            event.stopImmediatePropagation();
            showWarning(url.href, link);
        }, true);

        // Browsers control the prompt for refresh, Back, tab close, and other
        // exits that cannot be intercepted with an in-page dialog.
        window.addEventListener('beforeunload', event => {
            if (allowUnload || !hasChanges()) return;
            event.preventDefault();
            event.returnValue = '';
        });
        window.addEventListener('pageshow', () => { allowUnload = false; });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize);
    else initialize();
}());
