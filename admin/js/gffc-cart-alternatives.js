(function () {
    'use strict';
    const money = value => new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'}).format(value);
    let comparison = null;
    const signature = snapshot => JSON.stringify([snapshot.mode, GFFCCartOrdering.key(snapshot.items),
        snapshot.scenario.total_product_cost, snapshot.scenario.total_shipping_cost, snapshot.scenario.total_cost]);
    const current = snapshot => snapshot && comparison?.root === document.getElementById('gffc-cart-ordering') &&
        comparison.signature === signature(snapshot) ? comparison : null;

    function render(snapshot = GFFCCartOrdering.snapshot()) {
        const entry = current(snapshot);
        document.querySelectorAll('#gffc-cart-ordering .gffc-cart-option').forEach(card => {
            const selected = snapshot?.mode === card.dataset.mode;
            const offer = selected && entry?.state === 'done' && entry.response.found;
            const button = card.querySelector('.gffc-cart-find');
            button.hidden = !offer;
            button.disabled = !offer || card.querySelector('input').disabled;
            button.textContent = offer ? 'Lower-cost option available · Save ' + money(entry.response.proposal.savings)
                : 'Lower-cost option available';
            const status = card.querySelector('.gffc-cart-savings-status');
            status.textContent = !selected || !entry || offer ? ''
                : entry.state === 'pending' ? 'Checking for lower-cost options…'
                : entry.state === 'error' ? 'Could not check for savings. Reselect this method to try again.'
                : 'No lower-cost option found.';
            status.hidden = !status.textContent;
            // An animated bar under the text shows the check is still running.
            const pending = selected && !!entry && !offer && entry.state === 'pending';
            status.classList.toggle('is-pending', pending);
            if (pending) status.setAttribute('aria-busy', 'true'); else status.removeAttribute('aria-busy');
        });
    }

    function invalidate() {
        comparison = null;
        render(null);
    }

    async function fetchComparison(snapshot, services) {
        const response = await services.api('/cart/alternatives', {mode:snapshot.mode, expected_items:snapshot.items});
        if (response?.ok !== true || typeof response.found !== 'boolean') throw new Error('Comparison unavailable.');
        if (response.found) {
            const proposal = response.proposal;
            const savings = proposal?.savings;
            if (proposal?.mode !== snapshot.mode || !proposal.token || !Number.isFinite(savings) || savings <= 0 ||
                !Array.isArray(proposal.current?.items) || GFFCCartOrdering.key(proposal.current.items) !== GFFCCartOrdering.key(snapshot.items) ||
                !Number.isFinite(proposal.current.total_cost) || !Number.isFinite(proposal.suggested?.total_cost) ||
                Math.round(proposal.current.total_cost * 100) - Math.round(proposal.suggested.total_cost * 100) !== Math.round(savings * 100)) {
                throw new Error('The savings comparison could not be verified. Compare again.');
            }
        }
        return response;
    }

    function check(services) {
        const snapshot = GFFCCartOrdering.snapshot();
        if (!snapshot) { invalidate(); return; }
        const entry = current(snapshot);
        const root = document.getElementById('gffc-cart-ordering');
        const locked = root.querySelector('input:checked')?.disabled;
        // Reuse a recent comparison while filling details or opening its review.
        // Each method change and cart edit starts a new check; late replies are ignored.
        if (!locked && (!entry || (entry.state !== 'pending' && entry.expiresAt <= Date.now()))) {
            const request = {root, signature:signature(snapshot), state:'pending'};
            comparison = request;
            fetchComparison(snapshot, services).then(response => {
                if (comparison !== request || !root.isConnected) return;
                Object.assign(request, {state:'done', response, expiresAt:Date.now() + 60000});
                render();
            }).catch(() => {
                if (comparison !== request || !root.isConnected) return;
                Object.assign(request, {state:'error', expiresAt:Date.now() + 60000});
                render();
            });
        }
        render(snapshot);
    }

    const add = (parent, tag, className = '', text = '') => {
        const el = document.createElement(tag); el.className = className; el.textContent = text; parent.appendChild(el); return el;
    };
    async function open(trigger, services) {
        const snapshot = GFFCCartOrdering.snapshot();
        if (!snapshot || trigger.hidden || trigger.disabled || document.getElementById('gffc-cart-alternatives')) return;
        const checked = current(snapshot);
        const cached = checked?.state === 'done' && checked.expiresAt > Date.now() ? checked.response : null;
        GFFCCartOrdering.lock(true);
        const dialog = document.createElement('dialog');
        dialog.id = 'gffc-cart-alternatives'; dialog.className = 'gffc-order-review';
        dialog.setAttribute('aria-labelledby', 'gffc-alternatives-title');
        const shell = add(dialog, 'div', 'gffc-review-shell');
        const header = add(shell, 'header', 'gffc-review-header');
        const heading = add(header, 'div', 'gffc-review-heading');
        add(heading, 'span', 'gffc-review-brand', 'FFL Cockpit');
        add(heading, 'h2', '', 'Review lower-cost options').id = 'gffc-alternatives-title';
        const close = add(header, 'button', 'gffc-review-close', '×');
        close.type = 'button'; close.setAttribute('aria-label', 'Close comparison');
        const body = add(shell, 'div', 'gffc-review-body');
        const intro = add(body, 'div', 'gffc-review-detail-line gffc-alternative-intro');
        add(intro, 'span', 'gffc-review-mode', snapshot.mode === 'ship_to_store' ? 'Ship to store' : 'Drop-ship');
        add(intro, 'span', '', 'Same products and quantities. Compare the total including shipping.');
        const status = add(body, 'div', 'gffc-review-status', 'Comparing distributors and combined shipping…');
        status.setAttribute('role', 'status'); status.tabIndex = -1;
        const content = add(body, 'div');
        const footer = add(shell, 'footer', 'gffc-review-footer');
        add(footer, 'p', '', 'Apply updates the cart only. Review checkout before placing an order.');
        const actions = add(footer, 'div', 'gffc-review-buttons');
        const cancel = add(actions, 'button', 'gffc-review-button', 'Keep current cart'); cancel.type = 'button';
        const apply = add(actions, 'button', 'gffc-review-button gffc-review-primary', 'Apply replacements'); apply.type = 'button'; apply.hidden = true;
        let applying = false, proposal = null;
        const dismiss = () => { if (!applying) dialog.close(); };
        close.onclick = cancel.onclick = dismiss;
        dialog.addEventListener('cancel', event => { if (applying) event.preventDefault(); });
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Tab') return;
            const controls = [...dialog.querySelectorAll('button:not(:disabled), [tabindex="0"]')].filter(el => !el.hidden);
            if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus(); }
            else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus(); }
        });
        const previousOverflow = document.body.style.overflow;
        dialog.addEventListener('close', () => {
            document.body.style.overflow = previousOverflow;
            dialog.remove(); GFFCCartOrdering.lock(false);
            if (trigger.isConnected && !trigger.disabled) trigger.focus();
        }, {once:true});
        document.body.appendChild(dialog); dialog.showModal(); document.body.style.overflow = 'hidden'; cancel.focus();

        const supplier = (cell, items) => items.forEach(item => {
            const row = add(cell, 'div', 'gffc-cart-supplier');
            const logo = add(row, 'img'); logo.alt = item.distid; logo.src = services.logo(item.distid);
            logo.onerror = () => { logo.remove(); };
            const description = add(row, 'div');
            add(description, 'strong', '', item.distid);
            add(description, 'div', 'gffc-review-muted', item.qty + ' × ' + money(item.unit_price) + ' · SKU ' + item.distsku);
        });
        try {
            const response = cached || await fetchComparison(snapshot, services);
            if (!dialog.isConnected) return;
            if (current(snapshot)) Object.assign(comparison, {state:'done', response, expiresAt:Date.now() + 60000});
            if (!response.found) { status.textContent = response.message || 'No lower-cost replacement was found. Your cart is unchanged.'; return; }
            proposal = response.proposal;
            status.classList.add('is-success');
            status.textContent = 'Estimated savings: ' + money(proposal.savings) + ' with the suggested distributors.';
            const wrap = add(content, 'div', 'gffc-review-table-wrap gffc-alternative-table'); wrap.tabIndex = 0;
            wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', 'Distributor comparison, scroll to see all columns');
            const table = add(wrap, 'table');
            const head = add(add(table, 'thead'), 'tr');
            ['Product', 'Qty', 'Current distributors', 'Suggested distributors'].forEach(label => {add(head, 'th', '', label).scope = 'col';});
            const rows = add(table, 'tbody');
            const upcs = [...new Set(snapshot.items.map(item => String(item.upc)))];
            upcs.forEach(upc => {
                const current = proposal.current.items.filter(item => String(item.upc) === upc);
                const suggested = proposal.suggested.items.filter(item => String(item.upc) === upc);
                const original = snapshot.items.find(item => String(item.upc) === upc);
                const changed = GFFCCartOrdering.key(current) !== GFFCCartOrdering.key(suggested);
                const row = add(rows, 'tr', changed ? 'gffc-alternative-changed' : '');
                const product = add(row, 'td');
                const name = add(product, 'strong', 'gffc-review-product', original.name || original.distsku); name.title = name.textContent;
                add(product, 'div', 'gffc-review-muted', 'UPC: ' + upc);
                add(row, 'td', 'gffc-review-number', current.reduce((sum,item) => sum + item.qty, 0));
                supplier(add(row, 'td'), current);
                const suggestedCell = add(row, 'td');
                supplier(suggestedCell, suggested);
                if (!changed) add(suggestedCell, 'span', 'gffc-review-muted', 'Unchanged');
            });
            const totals = add(content, 'div', 'gffc-alternative-totals');
            for (const [label, scenario] of [['Current cart', proposal.current], ['Suggested cart', proposal.suggested]]) {
                const column = add(totals, 'section');
                add(column, 'h3', '', label);
                [['Items', scenario.total_product_cost], ['Est. shipping', scenario.total_shipping_cost], ['Est. total', scenario.total_cost]].forEach(([name, value]) => {
                    const row = add(column, 'div'); add(row, 'span', '', name); add(row, 'strong', '', money(value));
                });
            }
            const forced = proposal.suggested.forced_ship_to_store_items || [];
            if (snapshot.mode === 'dropship' && forced.length) {
                add(content, 'p', 'gffc-review-routing', 'Some suggested items will ship to store: ' + forced.map(item => item.order_line_item_sku || item.upc).join(', ') + '.');
            }
            add(content, 'p', 'gffc-review-muted', 'Estimates use your configured fulfillment and shipping rules. Availability and pricing are checked again when you apply. Final distributor charges may vary.');
            apply.hidden = false;
        } catch (error) {
            invalidate();
            if (dialog.isConnected) { status.classList.add('is-error'); status.textContent = error.message || 'Unable to compare distributors. Your cart is unchanged.'; }
        }
        apply.onclick = async () => {
            if (!proposal || applying) return;
            applying = true; apply.disabled = cancel.disabled = close.disabled = true;
            apply.textContent = 'Checking availability…';
            try {
                const result = await services.api('/cart/alternatives/apply', {token:proposal.token});
                if (!result.ok) throw new Error('Replacements could not be applied. Reload the cart to check its contents.');
                await services.refresh();
                applying = false; dialog.close();
                const message = document.getElementById('gffc_checkout_status');
                if (message) { message.classList.remove('is-error'); message.textContent = 'Cart updated. Estimated savings: ' + money(result.savings) + '. Review the refreshed totals before creating an order.'; }
            } catch (error) {
                invalidate();
                status.className = 'gffc-review-status is-error'; status.textContent = error.message;
                status.focus(); body.scrollTop = 0;
                // A stale/expired comparison must be regenerated, not repeatedly applied.
                apply.hidden = true; applying = false; cancel.disabled = close.disabled = false; cancel.textContent = 'Close';
            }
        };
    }
    window.GFFCCartAlternatives = {open, check, invalidate};
})();
