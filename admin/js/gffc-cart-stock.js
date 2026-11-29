(function () {
    'use strict';
    let version = 0, controller = null;
    const identity = (dist, sku) => JSON.stringify([String(dist), String(sku)]);
    const validUpc = value => /^(?:\d{8}|\d{12,14})$/.test(value) && /[1-9]/.test(value);

    function invalidate() {
        version++;
        controller?.abort();
        controller = null;
    }

    async function load(items, settings) {
        invalidate();
        const table = document.querySelector('#gffc_cart_root .gffc-cart-table');
        if (!table || !items.length) return;
        const requestVersion = version;
        const requestController = new AbortController();
        controller = requestController;
        const current = () => version === requestVersion && table.isConnected;
        const rows = [...table.querySelectorAll('.gffc-cart-row')];
        const paint = (index, quantity) => {
            const row = rows[index], label = row?.querySelector('.gffc-cart-stock');
            if (!label) return;
            const known = Number.isSafeInteger(quantity) && quantity >= 0;
            row.classList.toggle('is-out-of-stock', known && quantity === 0);
            label.classList.toggle('is-out-of-stock', known && quantity === 0);
            label.classList.toggle('is-unknown', !known);
            label.textContent = !known ? 'Stock unavailable' : quantity === 0 ? '0 in stock · Out of stock' : quantity + ' in stock';
            label.title = known ? 'Latest distributor inventory' : 'Live stock could not be verified. Refresh the cart to try again.';
        };
        rows.forEach(row => {
            row.classList.remove('is-out-of-stock');
            const label = row.querySelector('.gffc-cart-stock');
            if (label) { label.className = 'gffc-cart-stock'; label.textContent = 'Checking stock…'; }
        });
        const upcs = [...new Set(items.map(item => String(item.upc || '').trim()).filter(validUpc))];
        const inventory = new Map();
        // The inventory API accepts at most 100 unique UPCs per request.
        for (let start = 0; start < upcs.length; start += 100) {
            const batch = upcs.slice(start, start + 100);
            const timeout = setTimeout(() => requestController.abort(), 20000);
            try {
                const response = await fetch(settings.url, {
                    method: 'POST', signal: requestController.signal,
                    headers: {'Accept':'application/json', 'Content-Type':'application/json', 'x-api-key':settings.apiKey},
                    body: JSON.stringify({action:'get_inventory_by_upcs', data:{upcs:batch}})
                });
                const data = await response.json();
                if (!current()) return;
                if (!response.ok || data?.success !== true || !Array.isArray(data.results)) throw new Error('Stock unavailable');
                for (const product of data.results) {
                    if (!batch.includes(product.upc) || !Array.isArray(product.distributors)) continue;
                    const offers = new Map();
                    for (const offer of product.distributors) {
                        if (typeof offer.distid !== 'string' || typeof offer.sku !== 'string') continue;
                        const key = identity(offer.distid, offer.sku);
                        // An ambiguous duplicate must not turn into a false zero-stock warning.
                        offers.set(key, offers.has(key) ? null : offer.qty);
                    }
                    inventory.set(product.upc, offers);
                }
            } catch (error) {
                if (!current()) return;
                // A missing row or failed request is unknown, never confirmed zero stock.
            } finally { clearTimeout(timeout); }
            if (requestController.signal.aborted) break;
        }
        if (!current()) return;
        items.forEach((item, index) => paint(index, inventory.get(String(item.upc || '').trim())?.get(identity(item.distid, item.distsku))));
    }

    window.GFFCCartStock = {load, invalidate};
})();
