/* Exact cart quotes, shared by the fulfillment cards and order review. */
(function () {
    'use strict';
    let version = 0, controller = null, quote = null, cartItems = [], quoteRoot = null, locked = false, quoteFailed = false;
    const money = value => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
    const quantity = item => Number(item.qty ?? item.quantity);
    const key = items => JSON.stringify(items.map(item => [String(item.distid), String(item.distsku), String(item.upc || ''), quantity(item)]).sort());
    const root = () => document.getElementById('gffc-cart-ordering');
    const mode = () => {
        const value = root()?.querySelector('input:checked')?.value;
        return value === 'drop_ship' ? 'dropship' : value;
    };
    const icons = {
        ship_to_store: '<path d="M3 10V6l2-3h14l2 3v4M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M4 13v8h16v-8M9 21v-6h6v6"/>',
        dropship: '<path d="M3 16H2V4h12v12H8m6-9h4l4 5v4h-2m-6 0h2M14 12h8"/><circle cx="5.5" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/>'
    };

    function markup() {
        return `<div id="gffc-cart-ordering" role="group" aria-label="Fulfillment method">
            ${['ship_to_store', 'dropship'].map(method => `<section class="gffc-cart-option" data-mode="${method}">
                <div class="gffc-cart-option-header">
                    <label class="gffc-cart-option-heading">
                        <span class="gffc-cart-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${icons[method]}</svg></span>
                        <input type="radio" name="gffc_order_type" value="${method === 'dropship' ? 'drop_ship' : method}" ${method === 'ship_to_store' ? 'checked' : ''} onchange="gffcToggleCheckoutMode()">
                        <span>${method === 'dropship' ? 'Drop-ship' : 'Ship to store'}</span>
                    </label>
                    <p class="gffc-cart-destination">${method === 'dropship' ? 'Deliver to the customer or selected FFL.' : 'Deliver to your configured store.'}</p>
                </div>
                <div class="gffc-cart-costs" hidden>
                    <div><span>Est. shipping</span><b data-cost="shipping"></b></div>
                    <div><span>Est. total</span><b data-cost="total"></b></div>
                </div>
                <p class="gffc-cart-estimate-note" role="status">Calculating shipping…</p>
                <button type="button" class="gffc-cart-find" hidden disabled onclick="gffcFindCartAlternatives(this)">Lower-cost option available</button>
                <p class="gffc-cart-savings-status" role="status" hidden></p>
            </section>`).join('')}
            <p class="gffc-cart-estimate-help">Choose a fulfillment method to continue. Estimates include combined shipping for the items in your cart.</p>
            <button type="button" class="gffc-cart-retry" hidden onclick="gffcLoadCartEstimate(GFFCCartOrdering.items())">Retry estimates</button>
        </div>`;
    }

    function reviewMarkup() {
        return `<div id="gffc-cart-review" class="gffc-cart-review">
            <div class="gffc-cart-review-copy">
                <h5>3. Review and confirm</h5>
                <p id="gffc-cart-review-summary" role="status">Choose a fulfillment method above to continue.</p>
                <p class="gffc-cart-review-hint">Review items and delivery details before submitting to distributors.</p>
            </div>
            <button id="gffc_cart_review_order" type="button" class="gffc-cart-review-button" disabled onclick="gffcCheckout(this)"><span>Review order</span><span aria-hidden="true">→</span></button>
        </div>`;
    }

    function usable(scenario) {
        return scenario?.available === true && scenario.complete === true &&
            ['total_product_cost', 'total_shipping_cost', 'total_cost'].every(field => typeof scenario[field] === 'number' && Number.isFinite(scenario[field]) && scenario[field] >= 0) &&
            Array.isArray(scenario.items) && key(scenario.items) === key(cartItems) &&
            scenario.items.every(item => typeof item.unit_price === 'number' && Number.isFinite(item.unit_price) && item.unit_price >= 0);
    }

    function update() {
        const current = root();
        if (!current) return;
        current.querySelectorAll('.gffc-cart-option').forEach(card => {
            const selected = card.dataset.mode === mode();
            card.classList.toggle('is-selected', selected);
            card.querySelectorAll('button').forEach(button => {
                button.disabled = locked || !selected || quoteRoot !== current || !usable(quote?.scenarios[card.dataset.mode]);
            });
            card.querySelector('input').disabled = locked;
        });
        current.querySelector('.gffc-cart-retry').disabled = locked;
        const selectedMode = mode(), scenario = quote?.scenarios[selectedMode];
        const valid = quoteRoot === current && usable(scenario);
        // A failed or unavailable estimate must not block ordering; only a pending one does.
        const settled = quoteRoot === current && (quoteFailed || !!quote);
        const review = document.getElementById('gffc_cart_review_order');
        if (review) review.disabled = locked || !selectedMode || !settled;
        const summary = document.getElementById('gffc-cart-review-summary');
        if (summary) {
            const method = selectedMode === 'dropship' ? 'Drop-ship' : 'Ship to store';
            const count = cartItems.reduce((sum, item) => sum + quantity(item), 0);
            summary.textContent = !selectedMode ? 'Choose a fulfillment method above to continue.'
                : !valid ? method + (settled ? ' · Estimate unavailable. Retry above, or review the order without an estimate.'
                    : ' · Waiting for the shipping estimate.')
                : method + ' · ' + count + (count === 1 ? ' item' : ' items') + ' · Est. total ' + money(scenario.total_cost);
        }
        current.querySelector('.gffc-cart-estimate-help').textContent = selectedMode
            ? 'Estimates include combined shipping. Complete the details below, then review your order.'
            : 'Choose a fulfillment method to see the required customer and delivery details.';
        window.gffcCheckCartAlternatives?.();
    }

    function invalidate(message = 'Updating cart…') {
        version++;
        controller?.abort();
        quote = null; quoteFailed = false;
        window.GFFCCartAlternatives?.invalidate();
        const retry = root()?.querySelector('.gffc-cart-retry');
        if (retry) retry.hidden = true;
        root()?.querySelectorAll('.gffc-cart-option').forEach(card => {
            card.querySelector('.gffc-cart-costs').hidden = true;
            card.querySelector('.gffc-cart-estimate-note').textContent = message;
        });
        update();
    }

    async function load(items, settings) {
        invalidate('Calculating shipping…');
        cartItems = items.map(item => ({ ...item }));
        quoteRoot = root();
        if (!quoteRoot || !items.length) return;
        const current = quoteRoot, requestVersion = version;
        controller = new AbortController();
        const requestController = controller;
        const timeout = setTimeout(() => requestController.abort(), 20000);
        const stillCurrent = () => requestVersion === version && root() === current;
        current.querySelector('.gffc-cart-retry').hidden = true;
        try {
            const response = await fetch(settings.url, {
                method: 'POST', signal: controller.signal,
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'x-api-key': settings.apiKey },
                body: JSON.stringify({ action: 'get_fulfillment_estimate', data: {
                    order_source: 'cockpit_cart',
                    line_items: items.map(item => ({ upc: item.upc || '', sku: item.distsku, quantity: quantity(item), product_id: item.product_id || null })),
                    selected_items: items.map(item => ({ distid: item.distid, distsku: item.distsku, upc: item.upc || '', quantity: quantity(item) }))
                } })
            });
            const data = await response.json();
            if (!response.ok || data?.success !== true || data.estimate?.selection_applied !== true || !data.estimate.scenarios) throw new Error('Quote unavailable');
            if (!stillCurrent()) return;
            quote = data.estimate;
            current.querySelectorAll('.gffc-cart-option').forEach(card => {
                const scenario = quote.scenarios[card.dataset.mode], valid = usable(scenario);
                const note = card.querySelector('.gffc-cart-estimate-note');
                card.querySelector('.gffc-cart-costs').hidden = !valid;
                note.classList.toggle('is-unavailable', !valid);
                if (valid) {
                    card.querySelector('[data-cost=shipping]').textContent = money(scenario.total_shipping_cost);
                    card.querySelector('[data-cost=total]').textContent = money(scenario.total_cost);
                    const forced = scenario.forced_ship_to_store_items || [];
                    note.textContent = card.dataset.mode === 'dropship' && forced.length
                        ? 'Includes ' + forced.length + (forced.length === 1 ? ' item' : ' items') + ' shipped to store. Review routing before submitting.'
                        : 'Includes items and combined shipping. Final distributor charges may vary.';
                } else {
                    const missing = (scenario?.missing_items || []).map(item => (item.order_line_item_sku || item.upc || 'Item') + ' (qty ' + (item.qty ?? '?') + ')');
                    note.textContent = missing.length ? 'Unable to quote all cart items: ' + missing.join(', ') + '. Check availability.'
                        : 'Estimate unavailable.' + (scenario?.reason && !['estimate_failed', 'missing_items'].includes(scenario.reason) ? ' ' + scenario.reason : ' Retry, or continue without an estimate.');
                    current.querySelector('.gffc-cart-retry').hidden = false;
                }
            });
        } catch (error) {
            if (!stillCurrent()) return;
            quoteFailed = true;
            current.querySelectorAll('.gffc-cart-estimate-note').forEach(note => {
                note.textContent = 'Estimate unavailable. Retry, or continue without an estimate.';
                note.classList.add('is-unavailable');
            });
            current.querySelector('.gffc-cart-retry').hidden = false;
        } finally {
            clearTimeout(timeout);
            if (stillCurrent()) update();
        }
    }

    function snapshot(items = cartItems) {
        const scenario = quote?.scenarios[mode()];
        if (root() !== quoteRoot || !usable(scenario) || key(items) !== key(cartItems)) return null;
        return JSON.parse(JSON.stringify({ mode: mode(), scenario, items: cartItems }));
    }

    // Checkout may proceed once the estimate has settled, even if it failed;
    // scenario is null then. snapshot() stays estimate-only for price comparisons.
    function reviewSnapshot() {
        const scenario = quote?.scenarios[mode()];
        if (root() !== quoteRoot || !mode() || !(quoteFailed || quote)) return null;
        return JSON.parse(JSON.stringify({ mode: mode(), scenario: usable(scenario) ? scenario : null, items: cartItems }));
    }

    window.GFFCCartOrdering = { markup, reviewMarkup, load, update, invalidate, snapshot, reviewSnapshot, key,
        items: () => cartItems.map(item => ({ ...item })),
        lock: value => { locked = value; update(); }
    };
})();
