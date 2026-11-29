(function () {
    'use strict';

    let activeDialog = null;
    const money = value => typeof value === 'number' && Number.isFinite(value)
        ? value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : '—';

    function add(parent, tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text !== undefined) element.textContent = text;
        parent.appendChild(element);
        return element;
    }

    function productKey(upc, sku) {
        const value = String(upc ?? '').trim();
        return value && !/^(none|null|nan|undefined|not found)$/i.test(value) ? 'upc:' + value : sku ? 'sku:' + sku : '';
    }

    function orderWarnings({ order, items, scenario, distributorOrders }) {
        if (!order) return [];
        const warnings = [];
        const expected = new Map();
        const selected = new Map();
        const alreadyOrdered = new Map();
        const pending = new Set();
        items.forEach(item => {
            const key = productKey(item.upc, item.orderSku);
            const qty = Number(item.qty);
            if (!Number.isInteger(qty) || qty < 1) {
                warnings.push({ key, code: 'quantity', message: 'SKU ' + item.distsku + ': selected quantity must be a positive whole number.' });
                return;
            }
            selected.set(key, (selected.get(key) || 0) + qty);
        });
        (Array.isArray(order.lineItems) ? order.lineItems : []).forEach(line => {
            if (!line) return;
            let key = productKey(line.upc, line.sku);
            // Some local products have no stored UPC. The fulfillment grid has
            // already resolved their order SKU to a catalog UPC.
            if (!key.startsWith('upc:') && line.sku) {
                const resolved = new Set(items.filter(item => item.orderSku === line.sku)
                    .map(item => productKey(item.upc, line.sku)).filter(Boolean));
                if (resolved.size === 1) key = [...resolved][0];
            }
            if (!key) return;
            const existing = expected.get(key) || { quantity: 0, refunded: 0 };
            existing.quantity += Number(line.quantity) || 0;
            existing.refunded += Math.abs(Number(line.refundedQuantity) || 0);
            expected.set(key, existing);
        });
        let historyKnown = Array.isArray(distributorOrders);
        (Array.isArray(distributorOrders) ? distributorOrders : []).forEach(previous => {
            if (!previous) { historyKnown = false; return; }
            const status = String(previous.order_status || '');
            if (/\b(cancelled|canceled|failed|rejected|declined|voided)\b/i.test(status)) return;
            let lines = previous.dist_order_items;
            try { if (typeof lines === 'string') lines = JSON.parse(lines); } catch (error) { lines = null; }
            if (!Array.isArray(lines)) { historyKnown = false; return; }
            const uncertain = !status || /pending|not fulfilled|partially fulfilled|unknown|review|error/i.test(status);
            lines.forEach(line => {
                if (!line || !Number.isFinite(Number(line.qty)) || Number(line.qty) < 0) { historyKnown = false; return; }
                let key = productKey(line.upc, '');
                if (!key) {
                    const match = items.find(item => item.distid === previous.distid && item.distsku === line.distsku);
                    if (match) key = productKey(match.upc, match.orderSku);
                }
                if (!key) { historyKnown = false; return; }
                if (uncertain) pending.add(key);
                else alreadyOrdered.set(key, (alreadyOrdered.get(key) || 0) + Math.max(0, Number(line.qty) || 0));
            });
        });
        selected.forEach((qty, key) => {
            const label = key.startsWith('upc:') ? 'UPC ' + key.slice(4) : 'SKU ' + key.slice(4);
            const line = expected.get(key);
            if (!line) {
                warnings.push({ key, code: 'unmatched', message: label + ': this product could not be matched to the customer order. Verify the selection.' });
            } else {
                const ordered = alreadyOrdered.get(key) || 0;
                const remaining = Math.max(0, line.quantity - line.refunded - ordered);
                if (qty > remaining) {
                    warnings.push({ key, code: 'quantity', message: label + ': ' + qty + ' selected, but only ' + remaining +
                        (remaining === 1 ? ' remains' : ' remain') + ' to order (customer ordered ' + line.quantity + '; ' + ordered + ' already ordered' +
                        (line.refunded ? '; ' + line.refunded + ' refunded' : '') + ').' });
                }
            }
            if (pending.has(key)) warnings.push({ key, code: 'pending', message: label + ': an existing distributor order needs review. Confirm its status before ordering this item again.' });
        });
        if (!historyKnown) warnings.push({ code: 'history', message: 'Existing distributor orders could not be fully checked. Refresh and review Distributor Orders to avoid duplicate quantities.' });
        if (['cancelled', 'failed', 'refunded'].includes(order.status)) {
            warnings.push({ code: 'status', message: 'Customer order status: ' + order.status + '. Review before sending new distributor orders.' });
        }
        if (!order.paid) warnings.push({ code: 'payment', message: 'Customer payment is not confirmed in WooCommerce. Verify payment before submitting.' });
        if (order.currency !== 'USD') {
            warnings.push({ code: 'currency', message: 'The distributor estimate is in USD and the customer order is in ' + order.currency + '. Check the converted cost before submitting.' });
        } else if (Number.isFinite(order.total) && Number.isFinite(order.refunded) && Number.isFinite(scenario?.total_cost)) {
            const available = Math.max(0, Math.round(order.total * 100) - Math.round(order.refunded * 100));
            const estimate = Math.round(scenario.total_cost * 100);
            if (estimate > available) warnings.push({ code: 'cost', message: 'Selected distributor cost ' + money(estimate / 100) +
                ' including shipping exceeds the ' + (order.paid ? 'recorded customer payment' : 'customer order total') + ' of ' + money(available / 100) +
                (order.refunded > 0 ? ' after refunds' : '') + ' by ' + money((estimate - available) / 100) + '.' });
        } else {
            warnings.push({ code: 'cost-unknown', message: 'The distributor cost could not be compared with the customer payment. Verify the amounts before submitting.' });
        }
        return warnings;
    }

    function open(options) {
        if (activeDialog) return;
        const { mode, items, customer, orderNumber, onSubmit, onClose, trigger } = options;
        // Orders may be reviewed without a shipping estimate when the estimate service fails.
        const scenario = options.scenario || {};
        const estimated = Number.isFinite(scenario.total_cost);
        const store = mode === 'ship_to_store';
        const quantity = items.reduce((total, item) => total + item.qty, 0);
        const customerQuantity = Array.isArray(options.order?.lineItems)
            ? options.order.lineItems.reduce((total, item) => total + (Number(item.quantity) || 0), 0) : null;
        const distributors = new Set(items.map(item => item.distid)).size;
        const warnings = orderWarnings(options);
        if (!estimated) warnings.unshift({ code: 'estimate', message: 'The shipping estimate is unavailable, so shipping and the order total are not shown. Confirm the charges with your distributor.' });
        const dialog = document.createElement('dialog');
        dialog.id = 'gffc-fulfillment-confirmation';
        dialog.className = 'gffc-order-review';
        dialog.classList.toggle('gffc-review-many-items', items.length > 10);
        dialog.setAttribute('aria-labelledby', 'gffc-order-review-title');
        dialog.setAttribute('aria-describedby', 'gffc-order-review-description');
        const shell = add(dialog, 'div', 'gffc-review-shell');
        const header = add(shell, 'header', 'gffc-review-header');
        const heading = add(header, 'div', 'gffc-review-heading');
        add(heading, 'span', 'gffc-review-brand', 'FFL Cockpit');
        const title = add(heading, 'h2', '', 'Confirm order');
        title.id = 'gffc-order-review-title';
        const close = add(header, 'button', 'gffc-review-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', 'Close order review');

        const body = add(shell, 'div', 'gffc-review-body');
        const status = add(body, 'div', 'gffc-review-status');
        status.setAttribute('role', 'status');
        status.setAttribute('tabindex', '-1');
        status.hidden = true;

        if (warnings.length) {
            const alert = add(body, 'section', 'gffc-review-anomalies');
            alert.setAttribute('role', 'alert');
            const alertHeading = add(alert, 'strong');
            add(alertHeading, 'span', 'gffc-review-alert-icon', '⚠').setAttribute('aria-hidden', 'true');
            add(alertHeading, 'span', '', 'Review before submitting');
            const list = add(alert, 'ul');
            warnings.forEach(warning => add(list, 'li', '', warning.message));
        }

        const details = add(body, 'div', 'gffc-review-details');
        const customerSection = add(details, 'section');
        const customerHeading = add(customerSection, 'div', 'gffc-review-detail-line');
        add(customerHeading, 'h3', '', 'Customer');
        add(customerHeading, 'strong', '', customer.name || 'Not provided');
        add(customerSection, 'div', 'gffc-review-contact', [customer.email, customer.phone].filter(Boolean).join(' · '));
        const orderSection = add(details, 'section');
        const orderHeading = add(orderSection, 'div', 'gffc-review-detail-line');
        add(orderHeading, 'span', 'gffc-review-mode', store ? 'Ship to store' : 'Drop-ship');
        add(orderHeading, 'strong', '', options.sourceLabel || 'WooCommerce order #' + orderNumber);
        const counts = add(orderSection, 'div', 'gffc-review-counts');
        if (customerQuantity !== null) add(counts, 'span', '', 'Customer ordered: ' + customerQuantity + (customerQuantity === 1 ? ' item' : ' items'));
        add(counts, 'span', '', 'Selected for fulfillment: ' + quantity + (quantity === 1 ? ' item' : ' items'));
        add(counts, 'span', '', distributors + (distributors === 1 ? ' distributor' : ' distributors'));

        if (Array.isArray(options.deliveryDetails)) {
            const delivery = add(body, 'div', 'gffc-review-delivery');
            options.deliveryDetails.forEach(detail => {
                const line = add(delivery, 'p');
                add(line, 'strong', '', detail.label + ': ');
                add(line, 'span', '', detail.value);
            });
        }

        const forced = Array.isArray(scenario.forced_ship_to_store_items) ? scenario.forced_ship_to_store_items : [];
        if (!store && forced.length) {
            const notice = add(body, 'div', 'gffc-review-routing');
            add(notice, 'strong', '', 'Some items will ship to store: ');
            add(notice, 'span', '', forced.map(item =>
                item.distsku || item.order_line_item_sku || item.upc || 'Selected item').join(', ') + '.');
        }

        const tableWrap = add(body, 'div', 'gffc-review-table-wrap');
        tableWrap.tabIndex = 0;
        tableWrap.setAttribute('role', 'region');
        tableWrap.setAttribute('aria-label', 'Selected items, scroll to see all columns');
        const table = add(tableWrap, 'table');
        table.setAttribute('aria-label', 'Selected items');
        const columns = add(table, 'colgroup');
        ['distributor', 'product', 'quantity', 'cost', 'total'].forEach(name => add(columns, 'col', 'gffc-review-col-' + name));
        const tr = add(add(table, 'thead'), 'tr');
        ['Distributor', 'Product', 'Qty', 'Unit cost', 'Item total'].forEach(label => {
            const th = add(tr, 'th', '', label);
            th.scope = 'col';
        });
        const rows = add(table, 'tbody');
        items.forEach(item => {
            const row = add(rows, 'tr');
            const distributor = add(row, 'td', 'gffc-review-distributor');
            const distributorName = add(distributor, 'span', '', item.distid);
            if (item.logoUrl) {
                const logo = add(distributor, 'img', 'gffc-review-distributor-logo');
                logo.alt = item.distid;
                logo.title = item.distid;
                distributorName.hidden = true;
                logo.addEventListener('error', () => { logo.hidden = true; distributorName.hidden = false; }, {once:true});
                logo.src = item.logoUrl;
            }
            const product = add(row, 'td');
            const productName = add(product, 'strong', 'gffc-review-product', item.name || item.distsku);
            productName.title = productName.textContent;
            const identifiers = add(product, 'div', 'gffc-review-muted gffc-review-identifiers',
                'SKU: ' + item.distsku + (item.upc ? ' · UPC: ' + item.upc : ''));
            identifiers.title = identifiers.textContent;
            const quantityCell = add(row, 'td', 'gffc-review-number', item.qty);
            const quantityWarning = warnings.find(warning => warning.code === 'quantity' && warning.key === productKey(item.upc, item.orderSku));
            if (quantityWarning) {
                quantityCell.classList.add('gffc-review-quantity-warning');
                quantityCell.title = quantityWarning.message;
            }
            add(row, 'td', 'gffc-review-number', money(item.unit_price));
            add(row, 'td', 'gffc-review-number', money(item.unit_price * item.qty));
        });
        const totals = add(body, 'dl', 'gffc-review-totals');
        totals.classList.toggle('gffc-review-cost-warning', warnings.some(warning => warning.code === 'cost'));
        const productTotal = !estimated ? items.reduce((total, item) => total + item.unit_price * item.qty, 0)
            : typeof scenario.total_product_cost === 'number'
            ? scenario.total_product_cost : scenario.total_cost - scenario.total_shipping_cost;
        [['Items subtotal', productTotal], ['Est. shipping', scenario.total_shipping_cost], ['Est. total', scenario.total_cost]].forEach(([label, value]) => {
            const group = add(totals, 'div');
            add(group, 'dt', '', label);
            add(group, 'dd', '', money(value));
        });
        add(body, 'p', 'gffc-review-muted gffc-review-estimate-note', estimated ? 'Includes combined shipping. Final distributor charges may vary.'
            : 'Shipping estimate unavailable. Final distributor charges are not included.');

        const footer = add(shell, 'footer', 'gffc-review-footer');
        const footerNote = add(footer, 'p', '', options.footerText || (store
            ? 'Submit to distributors for delivery to your configured store.'
            : 'Submit to distributors using the shipping and FFL details saved on this order.'));
        footerNote.id = 'gffc-order-review-description';
        const buttons = add(footer, 'div', 'gffc-review-buttons');
        const cancel = add(buttons, 'button', 'gffc-review-button', 'Cancel');
        cancel.type = 'button';
        cancel.autofocus = true;
        const submit = add(buttons, 'button', 'gffc-review-button gffc-review-primary', 'Submit order');
        submit.type = 'button';
        let submitting = false;
        let attempted = false;
        const dismiss = () => { if (!submitting) dialog.close(); };
        close.addEventListener('click', dismiss);
        cancel.addEventListener('click', dismiss);
        dialog.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
        dialog.addEventListener('keydown', event => {
            if (event.key !== 'Tab') return;
            const controls = Array.from(dialog.querySelectorAll('button:not(:disabled), [tabindex="0"]'))
                .filter(element => !element.hidden);
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (first && event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (last && !event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        });

        const previousOverflow = document.body.style.overflow;
        dialog.addEventListener('close', () => {
            document.body.style.overflow = previousOverflow;
            dialog.remove();
            activeDialog = null;
            onClose();
            if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        }, { once: true });

        submit.addEventListener('click', async () => {
            if (submitting || attempted) return;
            submitting = true;
            attempted = true;
            submit.disabled = cancel.disabled = close.disabled = true;
            submit.textContent = 'Submitting…';
            status.hidden = false;
            status.className = 'gffc-review-status';
            status.textContent = 'Sending your order to the distributors…';
            shell.setAttribute('aria-busy', 'true');
            status.focus();
            body.scrollTop = 0;
            try {
                const result = await onSubmit();
                let outcomes = Array.isArray(result.distributor_results) ? result.distributor_results : [];
                // Older responses return order records instead of distributor_results.
                if (!outcomes.length && result.status) {
                    let orders = result.fulfillment_orders;
                    if (typeof orders === 'string') { try { orders = JSON.parse(orders); } catch (_) { orders = []; } }
                    if (Array.isArray(orders)) outcomes = orders.map(order => ({ ...order, success: true }));
                }
                const partial = !result.status && outcomes.some(outcome => outcome.success);
                title.textContent = result.status ? 'Order submitted' : partial ? 'Order partially submitted' : 'Order failed';
                title.classList.toggle('gffc-review-error-title', !result.status && !partial);
                status.classList.add(result.status ? 'is-success' : partial ? 'is-warning' : 'is-error');
                status.replaceChildren();
                add(status, 'strong', '', result.status ? 'Your order has been sent.' : partial
                    ? 'Some distributor orders were created.' : 'Order failed.');
                if (!result.status) {
                    const message = result.Error || result.error || result.message;
                    if (typeof message === 'string' && message.trim()) add(status, 'p', '', message);
                }
                outcomes.forEach(outcome => {
                    const label = outcome.success ? 'Created' + (outcome.distributor_order_id ? ' · Order #' + outcome.distributor_order_id : '')
                        : 'Failed' + (typeof outcome.error === 'string' ? ' · ' + outcome.error : '');
                    add(status, 'p', '', outcome.distid + ': ' + label);
                });
                const resultMessage = options.resultMessages?.[result.status ? 'success' : partial ? 'partial' : 'failed'];
                add(status, 'p', '', resultMessage || (result.status
                    ? 'Refresh the page to reload fulfillment status.'
                    : 'Review Distributor Orders before trying again. Do not resubmit items that were already ordered.'));
            } catch (error) {
                title.textContent = 'Order submission failed';
                title.classList.add('gffc-review-error-title');
                status.classList.add('is-error');
                status.replaceChildren();
                add(status, 'strong', '', 'Order submission failed.');
                add(status, 'p', '', error.message || 'The result could not be confirmed. Check Distributor Orders before trying again.');
            } finally {
                submitting = false;
                shell.removeAttribute('aria-busy');
                submit.hidden = true;
                cancel.disabled = close.disabled = false;
                cancel.textContent = 'Close';
                footerNote.textContent = 'Review order results above.';
                status.focus();
                body.scrollTop = 0;
            }
        });

        document.body.appendChild(dialog);
        try {
            dialog.showModal();
            activeDialog = dialog;
            document.body.style.overflow = 'hidden';
        } catch (error) {
            dialog.remove();
            throw error;
        }
    }

    window.GFFCFulfillmentConfirmation = { open };
})();
