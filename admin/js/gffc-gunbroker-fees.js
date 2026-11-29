(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.GFFCGunBrokerFees = api;
}(typeof window !== 'undefined' ? window : null, function () {
    'use strict';
    let nextId = 0;
    const editors = new Set();
    const fields = [
        { key: 'tier_1_dollar', label: 'First-tier price limit', unit: '$', max: 10000, integer: true,
          help: 'The first rate applies up to this selling price. Use 0 to apply the second rate to the entire price.' },
        { key: 'tier_1_percent', label: 'Rate up to the limit', unit: '%', max: 99,
          help: 'Enter the percentage, for example 6 for 6%.' },
        { key: 'tier_2_percent', label: 'Rate above the limit', unit: '%', max: 99,
          help: 'Applies only to the portion above the limit, not to the whole selling price.' },
        { key: 'master_ffl', label: 'Standard FFL fee', unit: '$',
          help: 'Added when an FFL is required. Enter 0 or leave blank to exclude this fee.' },
        { key: 'master_ffl_nfa', label: 'NFA FFL fee override', unit: '$',
          help: 'Replaces the standard FFL fee for NFA items. Enter 0 or leave blank for no NFA fee.' },
        { key: 'compliance', label: 'Buyer compliance rate', unit: '%', max: 99,
          help: 'Used in the buyer-total estimate for distributor pricing and related credit-card fee calculations. Separate from seller fees and local fee recovery.' },
    ];
    const copy = value => JSON.parse(JSON.stringify(value));
    const object = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const display = (value, field) => typeof value === 'number' && Number.isFinite(value) ?
        String(field.unit === '%' ? Number((value * 100).toPrecision(12)) : value) : value === undefined || value === null ? '0' : String(value);

    function draft(fees) {
        const source = object(fees);
        // Show the effective legacy NFA fee when its override was never set.
        // Clearing the displayed field explicitly writes zero.
        return Object.fromEntries(fields.map(field => [field.key, display(
            field.key === 'master_ffl_nfa' && source[field.key] === undefined ? source.master_ffl : source[field.key], field)]));
    }

    function build(state, original) {
        const prior = object(original), value = { ...prior }, errors = [];
        const originalDraft = draft(prior);
        fields.forEach(field => {
            const raw = state[field.key];
            const input = raw === undefined || raw === null ? '' : String(raw).trim();
            const number = Number(input);
            if (typeof raw === 'boolean' || !Number.isFinite(number) || number < 0 ||
                (field.max !== undefined && number > field.max) || (field.integer && !Number.isInteger(number))) {
                errors.push({ key: field.key, message: field.integer ? 'Enter a whole-dollar amount from 0 to 10,000.' :
                    field.unit === '%' ? 'Enter a percentage from 0 to 99.' : 'Enter a dollar amount of zero or more, or leave blank.' });
                return;
            }
            // Preserve untouched stored precision and unknown fee settings.
            value[field.key] = input === originalDraft[field.key] && typeof prior[field.key] === 'number' ? prior[field.key] :
                field.unit === '%' ? Number((number / 100).toPrecision(15)) : number;
        });
        return { errors, value };
    }

    function calculate(fees, sellingPrice, itemType) {
        const firstPortion = Math.min(sellingPrice, fees.tier_1_dollar);
        const secondPortion = Math.max(0, sellingPrice - fees.tier_1_dollar);
        const firstFee = firstPortion * fees.tier_1_percent;
        const secondFee = secondPortion * fees.tier_2_percent;
        const fflFee = itemType === 'none' ? 0 : itemType === 'nfa' ?
            (fees.master_ffl_nfa === undefined ? fees.master_ffl || 0 : fees.master_ffl_nfa) : fees.master_ffl || 0;
        const sellerFees = firstFee + secondFee + fflFee;
        return { firstPortion, secondPortion, firstFee, secondFee, fflFee, sellerFees,
            afterFees: sellingPrice - sellerFees, compliance: sellingPrice * fees.compliance };
    }

    function mount(host, options) {
        if (!host) return;
        host.replaceChildren();
        const target = options.getConfig().targets && options.getConfig().targets.gunbroker;
        if (!target) return;
        let original = target.fees, baseline = JSON.stringify(original), state = draft(original), edited = false, contextError = '';
        const account = options.getAccountKey ? options.getAccountKey() : null;
        const nodes = new Map();
        const add = (parent, tag, text, className) => {
            const node = document.createElement(tag);
            if (text !== undefined && text !== null) node.textContent = text;
            if (className) node.className = className;
            parent.append(node); return node;
        };
        const root = add(host, 'details', null, 'gffc-gb-fees');
        for (const entry of editors) if (!entry.root.isConnected) editors.delete(entry);
        editors.add({ root, validate: validateForSave });
        add(root, 'summary', 'Gunbroker Fees');
        const body = add(root, 'div', null, 'gbf-body');
        add(body, 'p', 'Shared by distributor pricing and local fixed-price listings with fee recovery enabled. Auction starting bid, reserve, and Buy Now amounts are used exactly as entered, without fee adjustments. Enter the fee rates configured for your GunBroker account.', 'gbf-intro');
        add(body, 'p', 'Set a fee rate or dollar fee to 0 to exclude it from listing prices. Set all fields to 0 to exclude all these fees. Blank fields are treated as 0.', 'gbf-zero-hint');
        const selling = group(body, 'Selling fees');
        add(selling, 'p', 'The selling price is split into two portions. Each portion uses its own rate.', 'gbf-muted');
        const tierGrid = add(selling, 'div', null, 'gbf-tier-grid');
        fields.slice(0, 3).forEach(field => input(tierGrid, field));
        const ffl = group(body, 'FFL fees (optional)');
        add(ffl, 'p', 'One flat fee is added to the selling fees when the item requires an FFL.', 'gbf-muted');
        const fflGrid = add(ffl, 'div', null, 'gbf-grid');
        fields.slice(3, 5).forEach(field => input(fflGrid, field));
        const buyer = group(body, 'Buyer compliance fee');
        input(buyer, fields[5]);
        const preview = add(body, 'section', null, 'gbf-preview');
        const previewHeading = add(preview, 'h3', 'Try a selling price');
        previewHeading.id = 'gbf-preview-' + (++nextId); preview.setAttribute('aria-labelledby', previewHeading.id);
        add(preview, 'p', 'See the fees on a GunBroker selling price using the values above. This is an estimate, not a product price change.', 'gbf-muted');
        const controls = add(preview, 'div', null, 'gbf-grid');
        const priceWrap = add(controls, 'div', null, 'gbf-field');
        const priceId = 'gbf-price-' + (++nextId);
        const priceLabel = add(priceWrap, 'label', 'Selling price'); priceLabel.htmlFor = priceId;
        const priceUnit = add(priceWrap, 'div', null, 'gbf-input gbf-dollar');
        add(priceUnit, 'span', '$').setAttribute('aria-hidden', 'true');
        const price = add(priceUnit, 'input'); price.id = priceId; price.type = 'number'; price.inputMode = 'decimal'; price.min = '0'; price.step = 'any'; price.value = '100';
        const typeWrap = add(controls, 'div', null, 'gbf-field');
        const typeId = 'gbf-type-' + (++nextId);
        const typeLabel = add(typeWrap, 'label', 'Item type'); typeLabel.htmlFor = typeId;
        const type = add(typeWrap, 'select'); type.id = typeId;
        [['none', 'No FFL required'], ['standard', 'FFL required'], ['nfa', 'NFA item — FFL required']].forEach(([value, label]) => {
            const option = add(type, 'option', label); option.value = value;
        });
        const previewError = add(preview, 'p', '', 'gbf-muted');
        const breakdown = add(preview, 'dl', null, 'gbf-breakdown');
        breakdown.setAttribute('aria-live', 'polite');
        add(preview, 'p', 'Shipping, tax, credit-card fees and product cost are not included in the seller-fee total.', 'gbf-muted gbf-preview-note');
        price.addEventListener('input', paintPreview); type.addEventListener('change', paintPreview);
        const actions = add(body, 'div', null, 'gbf-actions');
        const reload = add(actions, 'button', 'Reload fee settings'); reload.type = 'button'; reload.hidden = true;
        reload.addEventListener('click', () => {
            if (!sameAccount()) return fail('The selected account changed. Reopen the GunBroker panel.');
            mount(host, options); host.querySelector('details').open = true;
        });
        add(body, 'p', 'Edits update your configuration immediately. Use Save Changes to save them to your account. Changes take effect on the next sync.', 'gbf-muted gbf-save-hint');
        const status = add(body, 'p', '', 'gbf-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        paintPreview();

        function group(parent, title) {
            const element = add(parent, 'fieldset', null, 'gbf-group'); add(element, 'legend', title); return element;
        }
        function input(parent, field) {
            const wrap = add(parent, 'div', null, 'gbf-field');
            const id = 'gbf-field-' + (++nextId);
            const label = add(wrap, 'label', field.label); label.htmlFor = id;
            const unit = add(wrap, 'div', null, 'gbf-input ' + (field.unit === '$' ? 'gbf-dollar' : 'gbf-percent'));
            add(unit, 'span', field.unit).setAttribute('aria-hidden', 'true');
            const node = add(unit, 'input'); node.id = id; node.type = 'number'; node.inputMode = field.integer ? 'numeric' : 'decimal';
            node.min = '0'; node.step = field.integer ? '1' : 'any';
            if (field.max !== undefined) node.max = String(field.max);
            node.value = state[field.key]; node.dataset.fee = field.key;
            const hint = add(wrap, 'small', field.help, 'gbf-muted'); hint.id = id + '-hint';
            const error = add(wrap, 'small', '', 'gbf-field-error'); error.id = id + '-error'; error.hidden = true;
            node.setAttribute('aria-describedby', hint.id + ' ' + error.id);
            nodes.set(field.key, { node, error });
            node.addEventListener('input', () => {
                edited = true;
                state[field.key] = node.validity.badInput ? NaN : node.value;
                updateConfig();
                paintPreview();
            });
            node.addEventListener('blur', () => {
                if (node.value === '' && !node.validity.badInput) {
                    node.value = '0'; state[field.key] = '0';
                }
            });
        }
        function showErrors(errors) {
            nodes.forEach(({ node, error }, key) => {
                const issue = errors.find(item => item.key === key);
                error.hidden = !issue; error.textContent = issue ? issue.message : '';
                node.setAttribute('aria-invalid', issue ? 'true' : 'false');
            });
        }
        function paintPreview() {
            const result = build(state, original), amount = Number(price.value);
            breakdown.replaceChildren();
            if (result.errors.length || price.value.trim() === '' || !Number.isFinite(amount) || amount < 0) {
                previewError.textContent = 'Enter valid fee settings and a selling price to see the breakdown.';
                return;
            }
            previewError.textContent = '';
            const fees = result.value, calc = calculate(fees, amount, type.value);
            const dollars = value => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
            const rate = value => Number((value * 100).toPrecision(12)) + '%';
            const row = (label, value, className) => { add(breakdown, 'dt', label, className); add(breakdown, 'dd', dollars(value), className); };
            row(rate(fees.tier_1_percent) + ' of first ' + dollars(calc.firstPortion), calc.firstFee);
            row(rate(fees.tier_2_percent) + ' of remaining ' + dollars(calc.secondPortion), calc.secondFee);
            row(type.value === 'nfa' ? 'NFA FFL fee' : 'FFL fee', calc.fflFee);
            row('Total seller fees', calc.sellerFees, 'gbf-total');
            row('Selling price after these fees', calc.afterFees);
            row('Buyer compliance estimate (separate)', calc.compliance, 'gbf-buyer-estimate');
        }
        function sameAccount() { return !options.getAccountKey || options.getAccountKey() === account; }
        function fail(message) { status.className = 'gbf-status gbf-error'; status.textContent = message; }
        function updateConfig() {
            const result = build(state, original); showErrors(result.errors);
            if (result.errors.length) {
                fail('Correct the highlighted fee fields before saving.'); return;
            }
            contextError = '';
            if (!sameAccount()) {
                contextError = 'The selected account changed. Reopen the GunBroker panel.'; return fail(contextError);
            }
            const latest = options.getConfig();
            if (!latest.targets || !latest.targets.gunbroker) {
                contextError = 'GunBroker was removed. Reopen the configuration panel.'; return fail(contextError);
            }
            if (JSON.stringify(latest.targets.gunbroker.fees) !== baseline) {
                reload.hidden = false;
                contextError = 'Fee settings changed elsewhere. Reload fee settings before editing them here.'; return fail(contextError);
            }
            if (JSON.stringify(result.value) === baseline) {
                status.className = 'gbf-status'; status.textContent = ''; return;
            }
            latest.targets.gunbroker.fees = result.value;
            options.setConfig(latest);
            original = copy(result.value); baseline = JSON.stringify(original);
            status.className = 'gbf-status gbf-success'; status.textContent = 'Configuration updated. Use Save Changes to save your edits.';
        }
        function validateForSave() {
            if (!edited) return [];
            const errors = build(state, original).errors;
            if (errors.length) {
                root.open = true; showErrors(errors); nodes.get(errors[0].key).node.focus();
                return ['Correct the highlighted fields in Gunbroker Fees.'];
            }
            if (contextError) { root.open = true; return [contextError]; }
            return [];
        }
    }
    function validateEditors() {
        const errors = [];
        for (const entry of editors) {
            if (!entry.root.isConnected) { editors.delete(entry); continue; }
            errors.push(...entry.validate());
        }
        return errors;
    }
    return { draft, build, calculate, mount, validateEditors };
}));
