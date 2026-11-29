/* Per-account setup checklist: lists only the shipping follow-ups this account still has. */
(function (root) {
    'use strict';
    // Help center articles. Update these when the article URLs change.
    const HELP = {
        distributorShipping: 'https://fflcockpit.com/distributor-shipping-cost-model-configuration/',
        gunbrokerShipping: 'https://fflcockpit.com/gunbroker-shipping-setup/'
    };
    const SNOOZE_DAYS = 3;
    const CLASSIC_KEYS = ['flat_rate', 'price_based_shipping'];
    let account = '', saved = null, host = null, retryTimer = null, retries = 0, cardObserver = null, cardTimer = null;

    const storageKey = name => 'gffcSetupChecklist:' + name + ':' + account.slice(0, 4) + account.slice(-4);
    const read = name => { try { return root.localStorage.getItem(storageKey(name)); } catch (error) { return null; } };
    const write = (name, value) => { try { root.localStorage.setItem(storageKey(name), value); } catch (error) {} };
    const usesClassic = shipping => !!shipping && typeof shipping === 'object' && CLASSIC_KEYS.some(key => key in shipping);

    function add(parent, tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        parent.appendChild(node);
        return node;
    }

    /** Distributors whose saved settings still use classic shipping costs. */
    function classicDistributors(config) {
        const distributors = config && typeof config.distributors === 'object' && config.distributors || {};
        return Object.keys(distributors).filter(name => usesClassic(distributors[name] && distributors[name].shipping));
    }

    /**
     * Work out the open items from the saved configuration. Importing is only the first
     * step, but once a distributor has shipping rules it was imported and reviewed, so only
     * distributors still on classic shipping settings are listed.
     * Each distributor's status (`cards`) is shown on its own card, not in the banner.
     * `draft` (the unsaved editor state) only adds a "save changes" hint.
     */
    function items(config, draft, reviewed, available) {
        const result = [], done = reviewed || {};
        const distributors = config && typeof config.distributors === 'object' && config.distributors || {};
        const cards = [];
        Object.keys(distributors).forEach(name => {
            // Skip distributors Cockpit no longer offers (`available` is the service's active
            // distributor list) and ones this account has switched off; neither is used for fulfillment.
            if (!available || !Object.prototype.hasOwnProperty.call(available, name)) return;
            if (!distributors[name] || distributors[name].active !== true) return;
            const shipping = distributors[name].shipping;
            const drafted = draft && draft.distributors && draft.distributors[name] && draft.distributors[name].shipping;
            // While a model has unsaved edits (a fresh import or changed rules) its badge is hidden.
            if (draft && JSON.stringify(drafted) !== JSON.stringify(shipping)) return;
            if (usesClassic(shipping)) cards.push({ name, state: 'classic' });
        });
        if (cards.length) {
            result.push({ id: 'distributor-shipping', title: 'Distributor shipping model',
                detail: 'Importing is only the start: review each imported model, adjust its rules, and add a ship-to-store model if needed. ' +
                    'Look for this badge on the distributor cards below (' + cards.length + ' to import):',
                legend: 'click it for the steps for that distributor. Always click Save Changes at the bottom of the page after editing a model.',
                help: HELP.distributorShipping, cards,
                actions: [] });
        }
        const gunbroker = config && config.targets && config.targets.gunbroker;
        if (gunbroker && gunbroker.active) {
            const issue = typeof gffcGunBrokerActivationIssue === 'function' ? gffcGunBrokerActivationIssue(config, true) : null;
            if (issue) {
                result.push({ id: 'gunbroker-issue', title: 'GunBroker', detail: issue.title + '.',
                    help: HELP.gunbrokerShipping, actions: [{ label: issue.action, kind: 'gunbroker', field: issue.field }] });
            } else if (!done.gunbroker) {
                result.push({ id: 'gunbroker-review', title: 'GunBroker shipping',
                    detail: 'Confirm your shipping profiles, standard rates and fallback charge, then click \u201c\u2713 Done\u201d.',
                    help: HELP.gunbrokerShipping,
                    actions: [{ label: 'Review', kind: 'gunbroker', field: 'fallback' },
                        { label: '\u2713 Done', title: 'Mark GunBroker shipping as reviewed and remove it from this list', kind: 'reviewed', quiet: true }] });
            }
        }
        return result;
    }

    function distributorId(name) {
        const available = availableDistributors();
        return available && available[name] && available[name].distid ||
            saved && saved.distributors && saved.distributors[name] && saved.distributors[name].distid || '';
    }

    const BADGE = 'Review shipping';
    /** The compact badge: a shipping-truck icon and "Review", announced as "Review shipping". */
    function fillBadge(badge) {
        const ns = 'http://www.w3.org/2000/svg';
        const icon = document.createElementNS(ns, 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        icon.setAttribute('focusable', 'false');
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M2 6h11v10H2zM13 9h4l4 4v3h-8zM6.5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4z');
        icon.appendChild(path);
        badge.appendChild(icon);
        add(badge, 'span', null, 'Review');
        badge.setAttribute('aria-label', BADGE);
        return badge;
    }
    // What the dealer needs to do for a distributor, by the state of its saved shipping settings.
    // **double asterisks** mark the actions shown in bold.
    const GUIDES = {
        classic: { status: 'Needs import',
            intro: 'Import copies the shipping costs already saved on your site for this distributor into the new shipping model format. It is a **starting point, not a verified result**: the old settings may have been out of date or incomplete, and the imported rules can only be as accurate as they were.',
            warning: ['Review before you save.', 'These rules now decide which distributor each order is sent to. A wrong cost can route orders to a more expensive distributor.'],
            steps: [
            '**Open the shipping model** and click **Import**.',
            '**Check every rule** against what this distributor actually charges you, and correct anything that is off or missing.',
            '**Add ship-to-store costs** if you ship orders to your store.',
            'Click **Save Changes** at the bottom of the page. Saving clears the badge.'] }
    };

    /** Append text to `parent`, rendering **marked** phrases in bold. Text only, never markup. */
    function addMarked(parent, text) {
        text.split('**').forEach((part, index) => {
            if (!part) return;
            if (index % 2) add(parent, 'strong', null, part);
            else parent.appendChild(document.createTextNode(part));
        });
    }

    /** Short step-by-step instructions for one distributor, shown before its shipping model opens. */
    function openGuide(entry) {
        const guide = GUIDES[entry.state];
        if (!guide || document.getElementById('gffc-shipping-guide') || typeof document.createElement('dialog').showModal !== 'function') {
            if (!document.getElementById('gffc-shipping-guide')) openDistributor(entry.name);
            return;
        }
        const dialog = document.createElement('dialog');
        dialog.id = 'gffc-shipping-guide';
        dialog.className = 'gffc-shipping-guide';
        dialog.setAttribute('aria-labelledby', 'gffc-shipping-guide-title');
        const close = () => { dialog.close(); dialog.remove(); };
        const header = add(dialog, 'header', 'gffc-shipping-guide-header');
        const heading = add(header, 'div');
        add(heading, 'span', 'gffc-shipping-guide-eyebrow', 'Shipping setup');
        add(heading, 'h2', null, entry.name).id = 'gffc-shipping-guide-title';
        add(header, 'span', 'gffc-shipping-guide-status is-' + entry.state, guide.status);
        const dismiss = add(header, 'button', 'gffc-shipping-guide-x', '×');
        dismiss.type = 'button';
        dismiss.setAttribute('aria-label', 'Close');
        dismiss.addEventListener('click', close);
        addMarked(add(dialog, 'p', 'gffc-shipping-guide-intro'), guide.intro);
        const why = add(dialog, 'p', 'gffc-shipping-guide-why');
        add(why, 'strong', null, guide.warning[0]);
        add(why, 'span', null, ' ' + guide.warning[1]);
        const steps = add(dialog, 'ol', 'gffc-shipping-guide-steps');
        guide.steps.forEach(step => addMarked(add(steps, 'li'), step));
        const footer = add(dialog, 'footer', 'gffc-shipping-guide-actions');
        const open = add(footer, 'button', 'button button-primary', 'Open shipping model');
        open.type = 'button';
        open.addEventListener('click', () => { close(); openDistributor(entry.name); });
        const link = add(footer, 'a', 'gffc-shipping-guide-link', 'Read the guide');
        link.href = HELP.distributorShipping; link.target = '_blank'; link.rel = 'noopener noreferrer';
        dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
        dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
        document.body.appendChild(dialog);
        dialog.showModal();
        open.focus();
    }

    /** Show a "Review shipping" badge on each distributor card that still needs attention. */
    function decorateCards(cards) {
        const container = document.getElementById('distributors-container');
        if (!container) return;
        container.querySelectorAll('.gffc-card-shipping').forEach(node => node.remove());
        cards.forEach(entry => {
            const id = distributorId(entry.name);
            const card = id && Array.from(container.querySelectorAll('.card')).find(node => node.id === id);
            // Top-left of the card header, on the same line as the Validated ribbon on the right.
            const header = card && card.querySelector('.card-header');
            if (!header) return;
            if (root.getComputedStyle && root.getComputedStyle(header).position === 'static') header.style.position = 'relative';
            const strip = document.createElement('div');
            strip.className = 'gffc-card-shipping';
            const badge = fillBadge(add(strip, 'button', 'gffc-setup-checklist-chip is-review'));
            badge.type = 'button';
            badge.dataset.state = entry.state;
            badge.title = 'Review shipping: see what this distributor’s shipping setup needs';
            badge.addEventListener('click', () => openGuide(entry));
            header.insertBefore(strip, header.firstChild);
        });
    }

    function openDistributor(name) {
        if (typeof viewDistributorDetails !== 'function') return;
        const reveal = () => {
            const section = document.querySelector('#modal-body .gffc-distributor-cost-section');
            if (!section) return;
            section.open = true;
            section.scrollIntoView({ block: 'start' });
        };
        if (root.jQuery) root.jQuery('#detailsModal').off('shown.bs.modal.gffcChecklist').one('shown.bs.modal.gffcChecklist', reveal);
        viewDistributorDetails(name, distributorId(name) || name);
        reveal();
    }

    function run(action) {
        if (action.kind === 'distributor') openDistributor(action.name);
        else if (action.kind === 'gunbroker' && typeof gffcOpenGunBrokerSetting === 'function') gffcOpenGunBrokerSetting(action.field);
        else if (action.kind === 'reviewed') { write('gunbroker-reviewed', '1'); render(); }
    }

    /** Distributors the service currently offers; null until the page has loaded them. */
    function availableDistributors() {
        // `distributorsSchema` is a page-level binding, loaded separately from the configuration.
        try {
            return typeof distributorsSchema !== 'undefined' && distributorsSchema && Object.keys(distributorsSchema).length ? distributorsSchema : null;
        } catch (error) { return null; }
    }

    function draftConfig() {
        // `editor` is a page-level binding, not a window property.
        try { return typeof editor !== 'undefined' && editor ? editor.get() : null; } catch (error) { return null; }
    }

    function render() {
        const anchor = document.getElementById('cockpit_main_tab_control');
        if (host) { host.remove(); host = null; }
        if (!anchor || !saved || !account) return;
        const snoozedUntil = Number(read('snooze')) || 0;
        const available = availableDistributors();
        // The distributor list can arrive after the configuration; check again shortly.
        clearTimeout(retryTimer);
        if (!available && retries++ < 20) retryTimer = setTimeout(render, 1000);
        const draft = draftConfig();
        const open = items(saved, draft, { gunbroker: read('gunbroker-reviewed') === '1' }, available);
        // Card indicators stay visible even while the banner is snoozed.
        const distributorItem = open.find(item => item.id === 'distributor-shipping');
        decorateCards(distributorItem ? distributorItem.cards : []);
        watchCards();
        if (!open.length || Date.now() < snoozedUntil) return;
        host = document.createElement('section');
        host.className = 'gffc-setup-checklist';
        host.setAttribute('aria-label', 'Shipping setup');
        // Top line: what changed in this version and why it matters.
        const intro = add(host, 'div', 'gffc-setup-checklist-row gffc-setup-checklist-intro');
        add(intro, 'strong', null, 'New in FFL Cockpit v2.1.x');
        add(intro, 'span', 'gffc-setup-checklist-detail', 'Distributor shipping costs moved to a rule-based shipping model so Cockpit can estimate ' +
            'real drop-ship and ship-to-store shipping. Fulfillment prioritization and optimized ordering now rely on it, so accurate rules mean lower-cost orders.');
        const later = add(intro, 'button', 'gffc-setup-checklist-later', 'Remind me later');
        later.type = 'button';
        later.title = 'Hide for ' + SNOOZE_DAYS + ' days';
        later.addEventListener('click', () => { write('snooze', String(Date.now() + SNOOZE_DAYS * 86400000)); render(); });
        // One compact line per item: label, short instruction, then its buttons.
        open.forEach(item => {
            const row = add(host, 'div', 'gffc-setup-checklist-row');
            add(row, 'strong', null, item.title);
            add(row, 'span', 'gffc-setup-checklist-detail', item.detail);
            if (item.legend) {
                // A non-interactive copy of the card badge, so the instructions show what to look for.
                const sample = add(row, 'span', 'gffc-card-shipping gffc-setup-checklist-sample');
                sample.setAttribute('aria-hidden', 'true');
                fillBadge(add(sample, 'span', 'gffc-setup-checklist-chip is-review')).removeAttribute('aria-label');
                add(row, 'span', 'gffc-setup-checklist-detail', item.legend);
            }
            item.actions.forEach(action => {
                const button = add(row, 'button', action.quiet ? 'gffc-setup-checklist-done' : 'gffc-setup-checklist-chip is-' + (action.state || 'action'), action.label);
                button.type = 'button';
                if (action.title) { button.title = action.title; button.setAttribute('aria-label', action.title); }
                button.addEventListener('click', () => run(action));
            });
            const link = add(row, 'a', null, 'Guide');
            link.href = item.help; link.target = '_blank'; link.rel = 'noopener noreferrer';
        });
        anchor.parentNode.insertBefore(host, anchor);
    }

    /** Cards are rebuilt whenever a configuration loads or a distributor is added; redraw then. */
    function watchCards() {
        const container = document.getElementById('distributors-container');
        if (!container || cardObserver || typeof MutationObserver === 'undefined') return;
        cardObserver = new MutationObserver(() => { clearTimeout(cardTimer); cardTimer = setTimeout(render, 50); });
        cardObserver.observe(container, { childList: true });
    }

    /** Record the configuration as last loaded from, or saved to, the service. */
    function setSaved(key, config) {
        account = typeof key === 'string' ? key : '';
        saved = config && typeof config === 'object' ? JSON.parse(JSON.stringify(config)) : null;
        retries = 0;
        render();
    }

    if (root.document) {
        const bind = () => { if (root.jQuery) root.jQuery(document).on('hidden.bs.modal', '#detailsModal', render); };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind); else bind();
    }
    const api = { saved: setSaved, refresh: render, items, classicDistributors };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.GFFCSetupChecklist = api;
})(typeof window !== 'undefined' ? window : globalThis);
