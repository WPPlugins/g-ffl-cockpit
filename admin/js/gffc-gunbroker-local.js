(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.GFFCGunBrokerLocal = api;
}(typeof window !== 'undefined' ? window : null, function () {
    'use strict';
    let nextId = 0;
    let knownCategories = null;
    const editors = new Set();
    const copy = value => JSON.parse(JSON.stringify(value));
    const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
    const unique = values => [...new Set((values || []).map(value => String(value).trim()).filter(Boolean))];
    const integer = (value, minimum) => value !== null && typeof value !== 'boolean' && String(value).trim() !== '' &&
        Number.isSafeInteger(Number(value)) && Number(value) >= minimum;

    const categoryName = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
    const categoryParts = row => String(row.path || row.name || '').split(' > ').map(part => part.trim()).filter(Boolean);
    function compareCategoryPaths(a, b) {
        const left = categoryParts(a), right = categoryParts(b);
        for (let index = 0; index < Math.min(left.length, right.length); index++) {
            const compared = left[index].localeCompare(right[index]);
            if (compared) return compared;
        }
        return left.length - right.length || String(a.id).localeCompare(String(b.id));
    }
    function assignableCategories(categories) {
        const parents = new Set();
        categories.forEach(row => {
            const parts = categoryParts(row);
            for (let depth = 1; depth < parts.length; depth++) parents.add(parts.slice(0, depth).join(' > '));
        });
        return categories.filter(row => row.canContainItems === true && integer(row.id, 1) &&
            typeof row.name === 'string' && row.name.trim() && typeof row.path === 'string' && row.path.trim() &&
            !row.subCategories?.length && !parents.has(categoryParts(row).join(' > ')));
    }
    function categoryTree(categories) {
        const root = { children: new Map() };
        categories.forEach(category => {
            let node = root;
            categoryParts(category).forEach((name, index, parts) => {
                if (!node.children.has(name)) node.children.set(name, {
                    name, path: parts.slice(0, index + 1).join(' > '), children: new Map(), categories: [],
                });
                node = node.children.get(name);
            });
            node.categories.push(category);
        });
        return root;
    }
    function suggestCategory(name, categories) {
        const usable = assignableCategories(categories);
        const normalized = categoryName(name);
        const exact = usable.filter(row => normalized && categoryName(row.name) === normalized);
        if (exact.length === 1) return { exact: exact[0], suggestions: [] };
        if (exact.length > 1) return { exact: null, suggestions: exact };
        const words = new Set(normalized.split(' ').filter(Boolean));
        const ranked = usable.map(row => {
            const other = new Set(categoryName(row.name).split(' ').filter(Boolean));
            const overlap = [...words].filter(word => other.has(word)).length;
            return { row, score: overlap / new Set([...words, ...other]).size };
        }).filter(item => item.score >= 0.4).sort((a, b) => b.score - a.score || a.row.id - b.row.id);
        return { exact: null, suggestions: ranked.slice(0, 3).map(item => item.row) };
    }

    function mappingCoverage(products, mappings, categories = []) {
        const index = new Map(mappings.map(row => [String(row.site_category_id), row]));
        const parents = new Set(categories.filter(row => row.is_leaf === false).map(row => row.id));
        const issues = [];
        for (const product of products) {
            const sources = [...new Set(product.category_ids.map(String))].filter(id => !parents.has(id));
            const missing = sources.filter(id => !index.has(id) ||
                !(index.get(id).ignored === true || integer(index.get(id).category_id, 1)));
            const destinations = new Set(sources.map(id => index.get(id)).filter(row => row && !row.ignored && integer(row.category_id, 1)).map(row => Number(row.category_id)));
            const reason = missing.length ? 'Missing mappings for site categories ' + missing.join(', ') :
                destinations.size > 1 ? 'Conflicting GunBroker categories' :
                !destinations.size && sources.length ? 'Every category on this product is ignored — choose a GunBroker category for one of them' :
                !destinations.size ? 'No mapped child category — assign a child category on the website' : '';
            if (reason) issues.push({ product, reason });
        }
        return issues;
    }

    const TITLE_LIMIT = 75;
    /** Saved product_overrides as editable rows; the first entry for a product is the one the sync uses. */
    function overridesDraft(list) {
        const rows = [], seen = new Set();
        (Array.isArray(list) ? list : []).forEach(row => {
            if (!row || typeof row !== 'object' || !Number.isInteger(row.product_id) || row.product_id <= 0 || seen.has(row.product_id)) return;
            seen.add(row.product_id);
            rows.push({ product_id: row.product_id, title: typeof row.title === 'string' ? row.title : '',
                description: typeof row.description === 'string' ? row.description : '' });
        });
        return rows;
    }
    /** Rows to save: blank texts are left out, and a product with neither text has no entry. */
    function buildOverrides(rows) {
        const errors = [], invalid = [], value = [];
        overridesDraft(rows).forEach(row => {
            const title = row.title.trim(), description = row.description.trim();
            if (!title && !description) return;
            const problems = [];
            if (title.length > TITLE_LIMIT) problems.push('the GunBroker title is longer than ' + TITLE_LIMIT + ' characters');
            if (/\b(?:href|src)\s*=\s*["']?\s*http:/i.test(description)) problems.push('links and images in the description must use https');
            if (problems.length) invalid.push(row.product_id);
            problems.forEach(problem => errors.push('Product #' + row.product_id + ': ' + problem + '.'));
            value.push({ product_id: row.product_id, ...(title ? { title } : {}), ...(description ? { description } : {}) });
        });
        return { errors, invalid, value };
    }

    function draft(local) {
        const value = local || {};
        return {
            active: value.active === true,
            stock_buffer: value.stock_buffer === undefined ? 0 : value.stock_buffer,
            include_gunbroker_fees: value.include_gunbroker_fees,
            local_only: value.local_only,
            category_mappings: own(value, 'category_mappings') ? copy(value.category_mappings) :
                (value.rules && value.rules.length ? undefined : []),
            rules: (value.rules || []).map(rule => ({
                ...copy(rule), tags: unique(rule.tags), categories: unique(rule.categories), skus: unique(rule.skus),
                shipping_mode: own(rule, 'shipping_profile_id') && own(rule, 'shipping_cost') ? '' :
                    own(rule, 'shipping_cost') ? 'flat' : 'profile',
            })),
        };
    }

    function buildRules(ruleDrafts, sharedMappings = false) {
        const errors = [], fieldErrors = [];
        const rules = ruleDrafts.map((rule, index) => {
            const prefix = 'Rule ' + (index + 1) + ': ';
            const error = (field, message) => {
                errors.push(prefix + message);
                fieldErrors.push({ index, field, message: message.replace(/^./, letter => letter.toUpperCase()) });
            };
            const out = { name: String(rule.name || '').trim() };
            if (rule.id) out.id = rule.id;
            ['tags', 'categories', 'skus'].forEach(key => { if (unique(rule[key]).length) out[key] = unique(rule[key]); });
            if (!out.tags && !out.categories && !out.skus) error('products', 'choose products, tags, or categories.');
            if (!sharedMappings) {
                if (!integer(rule.category_id, 1)) error('category_id', 'choose a GunBroker category.');
                out.category_id = Number(rule.category_id);
            }
            out.condition = Number(rule.condition);
            if (![1, 2, 3].includes(out.condition)) error('condition', 'choose a product condition.');
            if (typeof rule.ffl_required !== 'boolean') error('ffl_required', 'choose whether an FFL is required.');
            out.ffl_required = rule.ffl_required;
            if (rule.listing_type === 'auction') {
                out.listing_type = 'auction';
                out.auction_duration = Number(rule.auction_duration === undefined ? 7 : rule.auction_duration);
                if (![1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].includes(out.auction_duration)) error('auction_duration', 'choose a valid auction duration.');
                ['starting_bid', 'reserve_price', 'buy_now_price'].forEach(key => {
                    const raw = rule[key], value = Number(raw === undefined || raw === '' ? 0 : raw);
                    if (raw === null || typeof raw === 'boolean' || !Number.isFinite(value) || value < 0 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001) {
                        error(key, key.replaceAll('_', ' ') + ' must be a dollar amount with at most two decimal places.');
                    }
                    if (value || key === 'starting_bid') out[key] = value;
                });
                if (!(out.starting_bid > 0)) error('starting_bid', 'enter a starting bid greater than zero.');
                if (out.reserve_price && out.reserve_price < out.starting_bid) error('reserve_price', 'reserve must be at least the starting bid.');
                if (out.reserve_price && [1, 3].includes(out.auction_duration)) error('auction_duration', 'choose 4–14 days when using a reserve.');
                if (out.buy_now_price && out.buy_now_price < Math.max(out.starting_bid, out.reserve_price || 0)) error('buy_now_price', 'Buy Now must be at least the starting bid and reserve.');
            } else if (rule.listing_type !== undefined && rule.listing_type !== 'fixed_price') error('listing_type', 'choose fixed price or auction.');
            if (rule.shipping_mode === 'profile') {
                if (!integer(rule.shipping_profile_id, 1)) error('shipping_profile_id', 'enter a valid shipping profile ID.');
                out.shipping_profile_id = Number(rule.shipping_profile_id);
            } else if (rule.shipping_mode === 'flat') {
                const cost = Number(rule.shipping_cost);
                if (rule.shipping_cost === null || typeof rule.shipping_cost === 'boolean' || String(rule.shipping_cost).trim() === '' || !Number.isFinite(cost) || cost < 0 ||
                    Math.abs(cost * 100 - Math.round(cost * 100)) > 0.000001) {
                    error('shipping_cost', 'enter a shipping cost of zero or more, with at most two decimal places.');
                }
                out.shipping_cost = cost;
            } else error('shipping_mode', 'choose a shipping profile or flat shipping cost.');
            return out;
        });
        return { errors, rules, fieldErrors };
    }

    function build(state) {
        const { errors, rules } = buildRules(state.rules, Array.isArray(state.category_mappings));
        if (!integer(state.stock_buffer, 0)) errors.push('Stock buffer must be a whole number of zero or more.');
        if (state.active && !state.rules.length) errors.push('Add at least one product rule before enabling local listings.');
        const value = { active: state.active === true, storefront: 'woo', stock_buffer: Number(state.stock_buffer), rules };
        if (Array.isArray(state.category_mappings)) {
            const seen = new Set();
            value.category_mappings = state.category_mappings.map(row => {
                const id = String(row.site_category_id || '').trim();
                if (!id || seen.has(id)) errors.push('Each website category must have one mapping record.');
                seen.add(id);
                if (row.ignored === true && !own(row, 'category_id')) return { site_category_id: id, ignored: true };
                if (row.ignored || !integer(row.category_id, 1)) errors.push('Choose a GunBroker destination for website category ' + id + '.');
                return { site_category_id: id, category_id: Number(row.category_id) };
            });
        }
        if (state.include_gunbroker_fees !== undefined) {
            if (typeof state.include_gunbroker_fees !== 'boolean') errors.push('Choose whether to include GunBroker fees in local prices.');
            value.include_gunbroker_fees = state.include_gunbroker_fees;
        }
        if (state.local_only !== undefined) {
            if (typeof state.local_only !== 'boolean') errors.push('Choose whether to list local inventory only.');
            value.local_only = state.local_only;
        }
        return { errors, value };
    }

    function siteIdentity(value) {
        try {
            const text = String(value || '').trim();
            const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : 'https://' + text);
            if (!/^https?:$/.test(url.protocol)) return '';
            // The www and bare hosts are the same website.
            return url.host.toLowerCase().replace(/^www\./, '') + url.pathname.replace(/\/+$/, '');
        }
        catch (_) { return ''; }
    }
    function originHostList(value) {
        let hosts = value;
        if (typeof hosts === 'string') { try { hosts = JSON.parse(hosts); } catch (_) { hosts = [hosts]; } }
        return Array.isArray(hosts) ? hosts.filter(host => typeof host === 'string' && host.trim()) : [];
    }
    /**
     * True when this WordPress site is the website of the loaded configuration:
     * its address matches the WooCommerce target, or one of the addresses
     * registered for the subscriber (the target may deliberately be a different
     * host, such as a direct address that bypasses a CDN).
     */
    function isThisSite(siteUrl, config, originHosts) {
        const site = siteIdentity(siteUrl);
        const woo = config && config.targets && config.targets.woo;
        if (!site || !woo || !siteIdentity(woo.url)) return false;
        return [woo.url, ...originHostList(originHosts)].some(candidate => siteIdentity(candidate) === site);
    }

    function validateConfig(config) {
        const local = config.targets && config.targets.gunbroker && config.targets.gunbroker.local_products;
        if (!local || local.storefront !== 'woo') return [];
        try {
            const state = draft(local), errors = build(state).errors;
            // Titles typed straight into the JSON editor get the same limit as the dialog.
            (Array.isArray(local.product_overrides) ? local.product_overrides : []).forEach(row => {
                if (row && typeof row.title === 'string' && row.title.trim().length > TITLE_LIMIT) {
                    errors.push('GunBroker title for product #' + row.product_id + ' is ' + row.title.trim().length +
                        ' characters. Shorten it to ' + TITLE_LIMIT + ' or fewer in GunBroker titles and descriptions.');
                }
            });
            if (knownCategories) (state.category_mappings || state.rules).filter(row => !row.ignored).forEach((rule, index) => {
                if (!knownCategories.some(item => item.id === Number(rule.category_id))) errors.push('Rule ' + (index + 1) + ': choose an assignable GunBroker category.');
            });
            return errors;
        } catch (_) { return ['Check the local GunBroker product rules in Targets → GunBroker.']; }
    }

    function mount(host, options) {
        if (!host) return;
        host.replaceChildren();
        const config = options.getConfig();
        const existing = config.targets && config.targets.gunbroker && config.targets.gunbroker.local_products;
        let rulesBaseline = JSON.stringify(existing && existing.rules || []);
        let mappingsBaseline = JSON.stringify(existing && existing.category_mappings);
        const settingKeys = ['active', 'stock_buffer', 'include_gunbroker_fees', 'local_only'];
        let settingsBaseline = Object.fromEntries(settingKeys.map(key => [key, JSON.stringify(existing && existing[key])]));
        const settingsErrors = new Map();
        const settings = options.settings || window.gffcGunBrokerLocalSettings || {};
        const labelCache = {};
        let categoryData = null, categoryRequest = null, categoryLoadFailed = false;
        let siteCategoryData = null, siteCategoryRequest = null;
        const categoryViews = new Set(), summaries = new Map();
        const root = document.createElement('details');
        root.className = 'gffc-gb-local';
        root.open = false;
        host.append(root);
        const add = (parent, tag, text, className) => {
            const node = document.createElement(tag);
            if (text !== undefined && text !== null) node.textContent = text;
            if (className) node.className = className;
            parent.append(node); return node;
        };
        const header = add(root, 'summary');
        const overview = add(header, 'span', null, 'gbl-overview');
        add(overview, 'span', 'List Local Inventory', 'gbl-overview-title');
        add(overview, 'span', 'Beta', 'gbl-beta-badge');
        const meta = add(overview, 'span', null, 'gbl-overview-meta'); meta.setAttribute('aria-live', 'polite');
        const activeBadge = add(meta, 'span', null, 'gbl-overview-status');
        const ruleBadge = add(meta, 'span', null, 'gbl-overview-count');
        ruleBadge.title = 'Product rules applied to the configuration';
        const draftBadge = add(meta, 'span', 'Unapplied changes', 'gbl-overview-pending');
        draftBadge.hidden = true;
        function refreshHeader(current) {
            const active = Boolean(current && current.active === true);
            const count = root.dataset.setupRuleCount !== undefined ? Number(root.dataset.setupRuleCount) :
                current && Array.isArray(current.rules) ? current.rules.length : 0;
            activeBadge.textContent = active ? 'Active' : 'Inactive';
            activeBadge.className = 'gbl-overview-status' + (active ? ' is-active' : '');
            ruleBadge.textContent = count + (count === 1 ? ' rule' : ' rules');
        }
        refreshHeader(existing);
        const body = add(root, 'div', null, 'gbl-body');
        const betaNotice = add(body, 'div', null, 'gbl-beta-notice');
        betaNotice.setAttribute('role', 'note');
        betaNotice.setAttribute('aria-label', 'Beta testing notice');
        add(betaNotice, 'strong', 'Beta — testing in progress');
        add(betaNotice, 'p', 'Local Inventory is currently being tested. If you use this feature, you are responsible for auditing your GunBroker listings and confirming that prices, fees, stock quantities, shipping, and listing details are correct.');
        add(body, 'p', 'Set up listings for your website inventory.', 'gbl-intro');
        const originHosts = () => options.getOriginHosts ? options.getOriginHosts() : settings.originHosts;
        // The one test for "this configuration belongs to this website and account".
        const currentSiteAndAccount = latest => isThisSite(settings.siteUrl, latest, originHosts()) &&
            (!options.isCurrentAccount || options.isCurrentAccount());
        if (!currentSiteAndAccount(config)) {
            add(body, 'p', 'Configure WooCommerce for this website and select this website’s Cockpit account before editing local product rules.', 'gbl-note');
            return;
        }
        // This plugin always writes the WooCommerce source when settings/rules change.
        const state = draft(existing);
        const sharedMappings = Array.isArray(state.category_mappings);
        let wizardStep = 0, wizardBusy = false, wizard = null, wizardPages = [], wizardButtons = [];
        let wizardBack, wizardNext, wizardCreate, wizardTitle, wizardExit, scanPanel, detailsRules, listingOptions, rulesOverview;
        let applying = false;
        let refreshBlockedInventory = () => {};
        const ruleChecks = new Map();
        const ruleFields = new Map(), validatedRules = new WeakSet();
        let productPage = 1;
        let appliedMappings = copy(state.category_mappings || []);
        const ruleBuild = () => buildRules(state.rules, sharedMappings);
        const draftSignature = (rules = state.rules, mappings = state.category_mappings, settings = state) => JSON.stringify({
            rules: buildRules(rules, sharedMappings), mappings,
            ...(sharedMappings ? { settings: settingKeys.map(key => settings[key]) } : {}) });
        let completedRules = new Map(state.rules.map(rule => [rule, copy(rule)]));
        const mappingDraftOwners = new Set();
        if (sharedMappings) draftBadge.textContent = 'Unfinished rule changes';
        let appliedDraftRules = copy(state.rules);
        let appliedSettings = Object.fromEntries(settingKeys.map(key => [key, state[key]]));
        let draftBaseline = draftSignature();
        const manualSkuDrafts = new Map();
        let openRule = null;
        let removalPending = false, removalQueued = false;
        const top = add(body, 'div', null, 'gbl-top');
        const enableWrap = add(top, 'div', null, 'gbl-enable-control');
        const enabledLabel = add(enableWrap, 'label', null, 'gbl-switch-label');
        const toggle = add(enabledLabel, 'span', null, 'g-ffl-cockpit-toggle-switch');
        const enabled = add(toggle, 'input'); enabled.type = 'checkbox'; enabled.checked = state.active;
        enabled.setAttribute('role', 'switch');
        add(toggle, 'span', null, 'g-ffl-cockpit-slider').setAttribute('aria-hidden', 'true');
        add(enabledLabel, 'span', 'Enable local listings');
        const enableHelp = add(enableWrap, 'small', sharedMappings ? 'Listings update on the next sync after saving.' :
            'Turn this off and Save Changes to end all local listings, including auctions, on the next sync.', 'gbl-muted');
        enableHelp.id = 'gbl-enable-help-' + (++nextId);
        const enableHint = add(enableWrap, 'small', sharedMappings ? 'Create a rule to enable listings.' :
            'Apply at least one product rule before enabling local listings.', 'gbl-muted');
        enableHint.id = 'gbl-enable-hint-' + (++nextId); enabled.setAttribute('aria-describedby', enableHint.id);
        const bufferWrap = add(top, 'div', null, 'gbl-buffer');
        const buffer = field(bufferWrap, 'Stock buffer', state.stock_buffer, 'number', value => {
            state.stock_buffer = buffer.validity.badInput ? NaN : value === '' ? 0 : value;
            updateSetting('stock_buffer', state.stock_buffer);
        });
        buffer.min = '0'; buffer.step = '1';
        buffer.addEventListener('blur', () => { if (buffer.value === '' && !buffer.validity.badInput) buffer.value = '0'; });
        add(bufferWrap, 'small', 'Units kept off GunBroker. 0 lists all stock.', 'gbl-muted');
        const pricing = add(top, 'div', null, 'gbl-local-pricing');
        const feeLabel = add(pricing, 'label', null, 'gbl-switch-label');
        const feeToggle = add(feeLabel, 'span', null, 'g-ffl-cockpit-toggle-switch');
        const includeFees = add(feeToggle, 'input'); includeFees.type = 'checkbox'; includeFees.checked = state.include_gunbroker_fees === undefined || state.include_gunbroker_fees === true;
        includeFees.setAttribute('role', 'switch');
        add(feeToggle, 'span', null, 'g-ffl-cockpit-slider').setAttribute('aria-hidden', 'true');
        add(feeLabel, 'span', 'Include GunBroker fees in local prices');
        add(pricing, 'p', 'Applies only to fixed-price listings. Increase the GunBroker price to cover your configured selling fees and applicable FFL fees. Off uses the WooCommerce price. Auction starting bid, reserve, and Buy Now amounts are used exactly as entered, without fee adjustments. Shipping and credit card fees are separate.', 'gbl-muted');
        includeFees.addEventListener('change', () => {
            state.include_gunbroker_fees = includeFees.checked;
            updateSetting('include_gunbroker_fees', includeFees.checked);
        });
        const localOnlyWrap = add(top, 'div', null, 'gbl-local-only');
        const localOnlyLabel = add(localOnlyWrap, 'label', null, 'gbl-switch-label');
        const localOnlyToggle = add(localOnlyLabel, 'span', null, 'g-ffl-cockpit-toggle-switch');
        const localOnly = add(localOnlyToggle, 'input'); localOnly.type = 'checkbox'; localOnly.checked = state.local_only === true;
        localOnly.setAttribute('role', 'switch');
        add(localOnlyToggle, 'span', null, 'g-ffl-cockpit-slider').setAttribute('aria-hidden', 'true');
        add(localOnlyLabel, 'span', 'List local inventory only');
        add(localOnlyWrap, 'p', 'Distributor products are not listed on GunBroker. Turning this on ends your existing distributor listings over the next syncs after you Save Changes. It only applies while local listings are enabled.', 'gbl-muted');
        localOnly.addEventListener('change', () => {
            state.local_only = localOnly.checked;
            updateSetting('local_only', localOnly.checked);
        });
        const settingsHelp = add(body, 'p', 'Enable local listings, stock buffer, the fee option, and local inventory only update your configuration directly. Use Save Changes to save them.', 'gbl-muted');
        const settingsStatus = add(body, 'p', '', 'gbl-settings-status');
        settingsStatus.setAttribute('role', 'status'); settingsStatus.setAttribute('aria-live', 'polite');
        settingsStatus.id = 'gbl-settings-status-' + (++nextId); buffer.setAttribute('aria-describedby', settingsStatus.id);
        for (const entry of editors) if (!entry.root.isConnected) editors.delete(entry);
        editors.add({ root, hasUnappliedRules, validate: () => {
            const errors = [...settingsErrors.values()];
            if (sharedMappings && hasUnappliedRules()) errors.push('Finish your rule changes with Create or Update before saving.');
            if (errors.length) {
                root.open = true;
                if (wizard) leaveRule();
                if (settingsErrors.has('stock_buffer')) buffer.focus();
            }
            return errors;
        } });
        const heading = add(body, 'div', null, 'gbl-section-heading');
        add(heading, 'h3', 'Product rules');
        add(heading, 'p', 'First matching rule wins. Put specific rules before broader ones.', 'gbl-muted');
        if (sharedMappings) add(heading, 'p', 'A rule can cover many product categories. Set fixed price or auction, condition, and shipping once per rule; map categories in the shared section below.', 'gbl-muted');
        const workflow = add(heading, 'ol', null, 'gbl-rule-workflow');
        add(workflow, 'li', 'Create or edit your product rules.');
        const applyStep = add(workflow, 'li');
        add(applyStep, 'strong', 'Apply Rules');
        applyStep.append(' validates the rules and adds them to your configuration.');
        const saveStep = add(workflow, 'li');
        saveStep.append('Close this dialog, then click ');
        add(saveStep, 'strong', 'Save Changes');
        saveStep.append(' at the bottom of the page to save them to your account.');
        const list = add(body, 'div');
        const mappingSection = sharedMappings ? add(body, 'section', null, 'gbl-mappings') : null;
        let mappingProducts = [], mappingCategories = [], scannedSelection = null, scanGeneration = 0, scanTimer = null;
        let mappingExcluded = [], mappingExcludedMore = false;
        let scanRunning = false, scanError = '', scanController = null;
        let mappingStatus, mappingRows, mappingIssues;
        if (sharedMappings) {
            add(mappingSection, 'h3', 'GunBroker category mapping');
            add(mappingSection, 'p', 'Choose a GunBroker category for each website category, or ignore the ones that do not describe the product.', 'gbl-muted');
            scanPanel = add(mappingSection, 'div', null, 'gbl-scan-panel');
            button(scanPanel, 'Recheck products', () => scanMappings());
            mappingStatus = add(scanPanel, 'p', 'Choose products in your rules to discover their categories.', 'gbl-mapping-status');
            mappingStatus.setAttribute('role', 'status'); mappingStatus.setAttribute('aria-live', 'polite');
            mappingRows = add(mappingSection, 'div', null, 'gbl-mapping-rows');
            mappingIssues = add(scanPanel, 'div', null, 'gbl-mapping-issues');
        }
        const actions = add(body, 'div', null, 'gbl-actions');
        const addRule = button(actions, 'Add product rule', () => {
            const rule = { name: '', tags: [], categories: [], skus: [], category_id: '', condition: '',
                ffl_required: null, shipping_mode: 'profile', shipping_profile_id: '', shipping_cost: '' };
            state.rules.push(rule);
            if (sharedMappings) editRule(rule);
            else { openRule = rule; render(); }
            dirty();
            list.querySelector('.gbl-rule-details[open] input').focus();
        });
        if (sharedMappings) { addRule.classList.add('gbl-primary', 'gbl-add-rule'); heading.append(addRule); }
        const applyButton = sharedMappings ? null : button(actions, 'Apply Rules', applyRules, 'gbl-primary');
        const status = add(body, 'p', '', 'gbl-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
        const saveHint = add(body, 'p', 'Both steps are required: Apply Rules here, then Save Changes on the configuration page.', 'gbl-muted gbl-save-hint');
        const textManager = productTextManager(body);
        blockedInventory(body);
        const help =add(body, 'details', null, 'gbl-help'); add(help, 'summary', 'How local listings work');
        add(help, 'p', 'Use published, physical, simple products with tracked stock, a valid UPC, a positive price, and a photo. Select products by tags, categories, or individual SKUs. Distributor-managed products and variations are excluded. New selections become available after the website mapping refreshes.');
        add(help, 'p', 'You fulfill local orders. Sales reduce website stock when discovered, including unpaid orders. Pausing ends local listings on the next sync; outstanding sales continue to be processed.');
        add(help, 'p', 'Category, condition, FFL, and shipping changes apply to new listings. Existing listings keep those settings.');
        if (sharedMappings) {
            rulesOverview = add(body, 'div', null, 'gbl-rules-overview');
            body.insertBefore(rulesOverview, heading);
            heading.querySelectorAll('p, .gbl-rule-workflow').forEach(node => node.hidden = true);
            const intro = add(heading, 'p', 'First matching rule wins. Put specific rules first.', 'gbl-muted');
            heading.insertBefore(intro, addRule);
            listingOptions = add(rulesOverview, 'section', null, 'gbl-listing-options');
            listingOptions.setAttribute('aria-label', 'Local inventory settings');
            listingOptions.append(top, settingsStatus);
            rulesOverview.append(heading, list, textManager.section);
            pricing.querySelector('p').textContent = 'Cover fees in fixed-price listings. Auction amounts stay as entered.';
            rulesOverview.append(saveHint);
            saveHint.textContent = 'Close this dialog, then Save Changes on the configuration page.';
            wizard = add(body, 'div', null, 'gbl-wizard');
            body.insertBefore(wizard, rulesOverview);
            const ruleHeader = add(wizard, 'div', null, 'gbl-wizard-heading');
            wizardExit = button(ruleHeader, 'Back to rules', leaveRule, 'gbl-back-to-rules');
            wizardExit.setAttribute('aria-label', 'Back to rules');
            wizardTitle = add(ruleHeader, 'h3');
            const nav = add(wizard, 'nav', null, 'gbl-wizard-nav'); nav.setAttribute('aria-label', 'Product rule setup');
            ['Products', 'Category mapping', 'Listing details'].forEach((name, index) => {
                const step = button(nav, '', () => goToStep(index));
                add(step, 'span', String(index + 1), 'gbl-wizard-number'); add(step, 'span', name);
                step.setAttribute('aria-label', 'Step ' + (index + 1) + ': ' + name);
                wizardButtons.push(step);
                const page = add(wizard, 'section', null, 'gbl-wizard-page');
                page.id = 'gbl-wizard-page-' + (++nextId); step.setAttribute('aria-controls', page.id);
                wizardPages.push(page);
            });
            add(wizardPages[0], 'h3', 'Choose products');
            wizardPages[0].append(scanPanel);
            wizardPages[1].append(mappingSection);
            mappingSection.querySelector('p').textContent = 'Mappings are reused by other rules with the same categories.';
            add(wizardPages[2], 'h3', 'Set listing details');
            detailsRules = add(wizardPages[2], 'div');
            const footer = add(wizard, 'div', null, 'gbl-wizard-footer');
            wizardBack = button(footer, 'Back', () => goToStep(wizardStep - 1));
            wizardNext = button(footer, '', () => goToStep(wizardStep + 1), 'gbl-primary');
            wizardCreate = button(footer, 'Create', finishRule, 'gbl-primary');
            actions.hidden = true; settingsHelp.hidden = true;
            body.querySelector('.gbl-intro').hidden = true;
            workflow.replaceChildren();
            add(workflow, 'li', 'Create or Update applies a rule to your configuration.');
            add(workflow, 'li', 'Close this dialog, then Save Changes.');
            help.append(workflow);
        }
        enabled.addEventListener('change', () => { state.active = enabled.checked; updateSetting('active', enabled.checked); });

        function showWizardStep(step, focus = true) {
            if (!wizard) return;
            wizard.hidden = !openRule;
            rulesOverview.hidden = Boolean(openRule);
            if (!openRule) {
                heading.after(list);
                rulesOverview.append(status);
                if (applyButton) applyButton.hidden = false;
                refreshEnable(state);
                return;
            }
            wizardTitle.textContent = String(openRule.name || '').trim() || 'Product rule ' + (state.rules.indexOf(openRule) + 1);
            wizard.append(status);
            wizardStep = Math.max(0, Math.min(2, step));
            wizardPages.forEach((page, index) => page.hidden = index !== wizardStep);
            wizardButtons.forEach((button, index) => {
                if (index === wizardStep) button.setAttribute('aria-current', 'step');
                else button.removeAttribute('aria-current');
                button.disabled = wizardBusy;
            });
            // Avoid detaching the active field when refreshing button states.
            if (wizardStep === 0 && list.parentElement !== wizardPages[0]) wizardPages[0].append(list, scanPanel);
            if (wizardStep === 2 && list.parentElement !== detailsRules) detailsRules.append(list);
            if (wizardStep === 0 && scanPanel.parentElement !== wizardPages[0]) wizardPages[0].append(scanPanel);
            if (wizardStep === 1 && scanPanel.parentElement !== mappingSection) mappingSection.insertBefore(scanPanel, mappingRows);
            list.querySelectorAll('.gbl-rule-name-field, .gbl-products-step').forEach(node => node.hidden = wizardStep !== 0);
            list.querySelectorAll('.gbl-rule-tools').forEach(node => node.hidden = true);
            list.querySelectorAll('.gbl-listing-step, .gbl-shipping-step, .gbl-rule-maintenance').forEach(node => node.hidden = wizardStep !== 2);
            if (wizardStep === 2 && !list.querySelector('.gbl-rule-details[open]')) {
                const first = list.querySelector('.gbl-rule-details'); if (first) first.open = true;
            }
            wizardBack.hidden = wizardStep === 0; wizardBack.disabled = wizardBusy;
            wizardNext.hidden = wizardStep === 2; wizardNext.disabled = wizardBusy;
            wizardNext.textContent = ['Next: GunBroker Category Mapping', 'Next: Listing details'][wizardStep] || '';
            wizardCreate.hidden = wizardStep !== 2; wizardCreate.disabled = wizardBusy;
            wizardCreate.textContent = completedRules.has(openRule) ? 'Update' : 'Create';
            wizardExit.disabled = wizardBusy;
            updateSummaries(); renderCoverage();
            refreshEnable(state);
            if (focus) {
                const heading = wizardPages[wizardStep].querySelector('h3');
                if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); heading.scrollIntoView({ block: 'nearest' }); }
            }
        }
        function wizardError(message, step) {
            showWizardStep(step);
            status.className = 'gbl-status gbl-error'; status.textContent = message;
        }
        function showProductIssues() {
            showWizardStep(0, false);
            status.className = 'gbl-status'; status.textContent = '';
            mappingStatus.tabIndex = -1;
            mappingStatus.focus({ preventScroll: true });
            scanPanel.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        }
        async function goToStep(target) {
            if (!wizard || !openRule || wizardBusy) return;
            status.textContent = ''; status.className = 'gbl-status';
            if (target <= wizardStep) { showWizardStep(target); return; }
            wizardBusy = true; showWizardStep(wizardStep, false);
            try {
                const pending = pendingSkus();
                if (pending) { wizardError('Click Add SKUs to include the SKUs you entered.', 0); pending.focus(); return; }
                if (!['tags', 'categories', 'skus'].some(key => unique(openRule[key]).length)) {
                    wizardError('Choose products for this rule.', 0); return;
                }
                if ((wizardStep === 0 || scannedSelection !== selectionSignature() || scanError) && !await scanMappings()) {
                    wizardError(scanError || 'Recheck your product selections.', 0); return;
                }
                if (!mappingProducts.length) { showProductIssues(); return; }
                if (target >= 2) {
                    const issues = checkMappings();
                    // Ignored website categories are complete; they take no part in the destination.
                    const invalid = visibleMappings().some(row => row.ignored !== true &&
                        !categoryData?.some(category => category.id === Number(row.category_id)));
                    if (issues.length || invalid) { wizardError('Finish the category mappings to continue.', 1); return; }
                }
                showWizardStep(target);
            } finally {
                wizardBusy = false; showWizardStep(wizardStep, false);
            }
        }
        function checkMappings(products = mappingProducts, categories = mappingCategories) {
            return mappingCoverage(products, state.category_mappings, categories);
        }
        function visibleMappings() {
            const ids = new Set(mappingCategories.filter(row => row.is_leaf).map(row => row.id));
            return state.category_mappings.filter(row => ids.has(row.site_category_id));
        }
        function focusedRuleErrors(rule) {
            return buildRules([rule], true).fieldErrors;
        }
        function trackRuleField(rule, key, input, container = input.parentElement) {
            if (!sharedMappings) return input;
            if (!ruleFields.has(rule)) ruleFields.set(rule, new Map());
            const message = add(container, 'small', '', 'gbl-field-error');
            message.id = 'gbl-error-' + (++nextId); message.hidden = true;
            const label = container.querySelector('label[for="' + input.id + '"]');
            ruleFields.get(rule).set(key, { input, label, message });
            return input;
        }
        function markRuleErrors(rule) {
            const errors = validatedRules.has(rule) ? focusedRuleErrors(rule) : [];
            ruleFields.get(rule)?.forEach(({ input, label, message }, key) => {
                const error = errors.find(error => error.field === key);
                message.textContent = error ? error.message : ''; message.hidden = !error;
                label?.classList.toggle('gbl-invalid-label', Boolean(error));
                const descriptions = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== message.id);
                if (error) {
                    input.setAttribute('aria-invalid', 'true'); descriptions.push(message.id);
                } else input.removeAttribute('aria-invalid');
                if (descriptions.length) input.setAttribute('aria-describedby', descriptions.join(' '));
                else input.removeAttribute('aria-describedby');
            });
        }
        function showRuleErrors(rule) {
            validatedRules.add(rule);
            const errors = focusedRuleErrors(rule);
            if (errors.some(error => error.field === 'products')) {
                wizardError('Choose products for this rule.', 0); return;
            }
            showWizardStep(2, false);
            status.className = 'gbl-status'; status.textContent = '';
            markRuleErrors(rule);
            // Follow the visual field order, even when validation checks run in a different order.
            const first = list.querySelector('[aria-invalid="true"]');
            if (!first) return;
            const input = first.matches('input, select') ? first : first.querySelector('input');
            input?.focus({ preventScroll: true });
            first.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
        }
        function editRule(rule, step = 0, rescan = true) {
            if (applying || wizardBusy) return;
            clearTimeout(scanTimer);
            if (scanController) scanController.abort();
            ++scanGeneration; scanRunning = false; scanError = '';
            openRule = rule; wizardStep = step;
            if (scannedSelection !== selectionSignature()) {
                mappingProducts = []; mappingCategories = []; mappingExcluded = []; mappingExcludedMore = false;
                scannedSelection = null;
            }
            status.textContent = '';
            render();
            showWizardStep(step);
            if (rescan && scannedSelection !== selectionSignature()) scanMappings();
        }
        function leaveRule() {
            if (wizardBusy || applying) return;
            clearTimeout(scanTimer);
            if (scanController) scanController.abort();
            ++scanGeneration; scanRunning = false;
            openRule = null;
            render(); dirty();
            heading.querySelector('h3').tabIndex = -1;
            heading.querySelector('h3').focus({ preventScroll: true });
        }
        function sharedDraftBaseline() {
            draftBaseline = draftSignature(appliedDraftRules, appliedMappings, appliedSettings);
        }
        // Commit completed rule snapshots only. Other open drafts stay out of the JSON editor.
        function commitSharedRules(completingRule = null, completedSnapshot = null, mappings = appliedMappings) {
            const latest = currentConfig(), current = latest.targets.gunbroker.local_products;
            if (JSON.stringify(current && current.rules || []) !== rulesBaseline ||
                JSON.stringify(current && current.category_mappings) !== mappingsBaseline) {
                throw new Error('Product rules changed elsewhere. Reopen this panel to load them.');
            }
            if (settingKeys.some(key => JSON.stringify(current && current[key]) !== settingsBaseline[key])) {
                throw new Error('Listing settings changed elsewhere. Reopen this panel to load them.');
            }
            const snapshots = new Map();
            state.rules.forEach(rule => {
                const snapshot = rule === completingRule ? completedSnapshot : completedRules.get(rule);
                if (snapshot) snapshots.set(rule, copy(snapshot));
            });
            const candidate = { ...draft(current), category_mappings: copy(mappings), rules: [...snapshots.values()] };
            if (!candidate.rules.length) candidate.active = false;
            const built = build(candidate);
            if (built.errors.length) throw new Error(built.errors.join('\n'));
            const next = { ...localDefaults(current), ...built.value };
            if ((current || candidate.rules.length) && JSON.stringify(next) !== JSON.stringify(current)) {
                latest.targets.gunbroker.local_products = next;
                options.setConfig(latest);
            }
            completedRules = snapshots;
            appliedDraftRules = copy(candidate.rules);
            appliedMappings = copy(candidate.category_mappings);
            if (completingRule) mappingDraftOwners.delete(completingRule);
            // Scans leave reordered or stale rows in the draft; without this a
            // committed rule still reads as unfinished and blocks Save Changes.
            if (sharedMappings && !mappingDraftOwners.size) state.category_mappings = copy(appliedMappings);
            appliedSettings = Object.fromEntries(settingKeys.map(key => [key, candidate[key]]));
            Object.assign(state, appliedSettings); enabled.checked = state.active;
            const effective = current || candidate.rules.length ? next : current;
            rulesBaseline = JSON.stringify(effective?.rules || []);
            mappingsBaseline = JSON.stringify(effective?.category_mappings);
            settingKeys.forEach(key => settingsBaseline[key] = JSON.stringify(effective?.[key]));
            sharedDraftBaseline(); refreshEnable(state);
        }
        async function finishRule() {
            if (!openRule || wizardBusy || applying) return;
            const finishingRule = openRule, snapshot = copy(finishingRule);
            const candidates = state.rules.filter(rule => rule === finishingRule || completedRules.has(rule));
            let candidateMappings = copy(appliedMappings);
            // Check the current rule first; shared mapping changes must also work for completed rules.
            const checks = [finishingRule, ...candidates.filter(rule => rule !== finishingRule)];
            wizardBusy = true; applying = true; showWizardStep(wizardStep, false);
            wizardPages.forEach(page => page.inert = true);
            let finished = false, issue = null, cancelled = false;
            try {
                if (manualSkuDrafts.get(finishingRule)?.trim()) {
                    issue = { rule: finishingRule, step: 0, message: 'Click Add SKUs to include the SKUs you entered.', skus: true };
                    return;
                }
                for (const rule of checks) {
                    const value = rule === finishingRule ? snapshot : copy(completedRules.get(rule));
                    if (focusedRuleErrors(value).length) { issue = { rule, step: 2, fields: true }; break; }
                    const scanned = await scanMappings([value]);
                    const check = ruleChecks.get(value);
                    ruleChecks.delete(value);
                    if (check) ruleChecks.set(rule, check);
                    if (!root.isConnected || openRule !== finishingRule) { cancelled = true; break; }
                    if (!scanned) { issue = { rule, step: 0, message: scanError || 'Recheck this rule’s products.' }; break; }
                    if (!mappingProducts.length) { issue = { rule, step: 0, products: true }; break; }
                    const parents = new Set(mappingCategories.filter(source => !source.is_leaf).map(source => source.id));
                    candidateMappings = candidateMappings.filter(row => !parents.has(row.site_category_id));
                    const leaves = mappingCategories.filter(source => source.is_leaf);
                    for (const source of leaves) {
                        const current = candidateMappings.find(row => row.site_category_id === source.id);
                        if (rule === finishingRule) {
                            const edited = state.category_mappings.find(row => row.site_category_id === source.id);
                            if (edited && current) candidateMappings[candidateMappings.indexOf(current)] = copy(edited);
                            else if (edited) candidateMappings.push(copy(edited));
                        } else if (!current) {
                            const match = suggestCategory(source.name, categoryData || []).exact;
                            candidateMappings.push({ site_category_id: source.id, ...(match ? { category_id: match.id } : {}) });
                        }
                    }
                    const coverage = mappingCoverage(mappingProducts, candidateMappings, mappingCategories);
                    const invalid = leaves.some(source => {
                        const row = candidateMappings.find(row => row.site_category_id === source.id);
                        return !row || (row.ignored !== true && !categoryData?.some(category => category.id === Number(row.category_id)));
                    });
                    if (coverage.length || invalid) {
                        issue = { rule, step: 1, message: 'Finish the category mappings for this rule.' }; break;
                    }
                }
                if (cancelled || issue) return;
                commitSharedRules(finishingRule, snapshot, candidateMappings);
                finished = true;
            } catch (error) {
                issue = { rule: finishingRule, step: wizardStep, message: error.message };
            } finally {
                wizardBusy = false; applying = false;
                wizardPages.forEach(page => page.inert = false);
                if (cancelled) return;
                if (finished) leaveRule();
                else if (issue) {
                    editRule(issue.rule, issue.step, false);
                    if (issue.fields) showRuleErrors(issue.rule);
                    else if (issue.products) showProductIssues();
                    else {
                        wizardError(issue.message, issue.step);
                        if (issue.skus) pendingSkus()?.focus();
                    }
                } else showWizardStep(wizardStep, false);
            }
        }

        function dirty() {
            if (sharedMappings && JSON.stringify(state.category_mappings) === JSON.stringify(appliedMappings)) mappingDraftOwners.clear();
            refreshBlockedInventory();
            ruleFields.forEach((fields, rule) => markRuleErrors(rule));
            updateSummaries();
            // Incomplete rules stay in this panel, outside the shared JSON editor.
            const pending = hasUnappliedRules();
            draftBadge.hidden = !pending;
            status.className = 'gbl-status' + (pending ? ' gbl-pending' : '');
            status.textContent = pending && !sharedMappings ? 'Unapplied rule changes. Click Apply Rules, then close this dialog and click Save Changes.' : '';
            if (sharedMappings) {
                if (pending) saveHint.hidden = false;
                if (openRule) wizardTitle.textContent = String(openRule.name || '').trim() || 'Product rule ' + (state.rules.indexOf(openRule) + 1);
                renderCoverage();

                if (openRule && !applying && scannedSelection !== selectionSignature()) {
                    clearTimeout(scanTimer);
                    scanTimer = setTimeout(() => scanMappings(), 600);
                }
            }
        }
        function pendingSkus() {
            return Array.from(root.querySelectorAll('.gbl-manual-skus')).find(input => input.value.trim());
        }
        function hasUnappliedRules() {
            return draftSignature() !== draftBaseline || [...manualSkuDrafts.values()].some(value => value.trim());
        }
        function discardRuleDrafts() {
            state.rules = copy(appliedDraftRules);
            completedRules = new Map(state.rules.map(rule => [rule, copy(rule)]));
            mappingDraftOwners.clear();
            if (sharedMappings) {
                ++scanGeneration;
                if (scanController) scanController.abort();
                state.category_mappings = copy(appliedMappings);
                mappingCategories = []; mappingProducts = []; mappingExcluded = []; mappingExcludedMore = false;
                scannedSelection = null; scanRunning = false;
                Object.assign(state, appliedSettings);
                enabled.checked = state.active;
                includeFees.checked = state.include_gunbroker_fees !== false;
                localOnly.checked = state.local_only === true;
                buffer.value = state.stock_buffer;
                settingsErrors.clear(); showSettingsStatus();
            }
            manualSkuDrafts.clear();
            ruleChecks.clear(); clearTimeout(scanTimer);
            openRule = null;
            render(); dirty();
        }
        function currentConfig() {
            const latest = copy(options.getConfig());
            if (!latest.targets || !latest.targets.gunbroker || !currentSiteAndAccount(latest)) {
                throw new Error('The selected account or website changed. Reopen the GunBroker panel.');
            }
            return latest;
        }
        function localDefaults(current) {
            return { active: false, stock_buffer: 0, rules: [], ...(sharedMappings ? { category_mappings: [] } : {}), ...current, storefront: 'woo' };
        }
        function selectedRules() { return sharedMappings && openRule ? [openRule] : state.rules; }
        function selectionSignature(rules = selectedRules()) {
            return JSON.stringify(rules.map(rule => Object.fromEntries(
                ['tags', 'categories', 'skus'].map(key => [key, unique(rule[key])]))));
        }
        async function scanMappings(rules = selectedRules()) {
            if (!sharedMappings || !root.isConnected) return false;
            clearTimeout(scanTimer);
            const serial = ++scanGeneration, selection = selectionSignature(rules);
            if (selection !== scannedSelection) productPage = 1;
            if (scanController) scanController.abort();
            scanController = new AbortController();
            const signal = scanController.signal;
            scanRunning = true; scanError = ''; scannedSelection = null;
            mappingStatus.textContent = 'Checking selected website products…';
            try {
                currentConfig();
                const selectors = JSON.parse(selection);
                const products = new Map(), categories = new Map(), excluded = [];
                let excludedMore = false;
                if (selectors.some(rule => Object.values(rule).some(values => values.length))) {
                    await loadCategories();
                    for (let page = 1; ; page++) {
                        if (page > 10000) throw new Error('Too many products to validate. Narrow your product selections.');
                        const response = await fetch(settings.ajaxUrl, { method: 'POST', credentials: 'same-origin', signal,
                            body: new URLSearchParams({ action: 'gffc_gunbroker_local_mapping_products',
                                _ajax_nonce: settings.nonce, rules: selection, page: String(page) }) });
                        const payload = await response.json();
                        const data = payload && payload.data;
                        if (!response.ok || payload.success !== true || !data || !Array.isArray(data.products) || !Array.isArray(data.categories) || typeof data.more !== 'boolean') {
                            throw new Error(data && data.message || 'Could not check website products. Refresh and try again.');
                        }
                        if (serial !== scanGeneration || selection !== selectionSignature(rules) || !root.isConnected) return false;
                        for (const row of data.products) {
                            if (!integer(row.id, 1) || !Array.isArray(row.category_ids) || row.category_ids.some(id => typeof id !== 'string')) throw new Error('Invalid product category response.');
                            products.set(String(row.id), row);
                        }
                        for (const row of data.categories) {
                            if (typeof row.id !== 'string' || !row.id || typeof row.name !== 'string' ||
                                typeof row.is_leaf !== 'boolean' || typeof row.path !== 'string' || !Array.isArray(row.ancestor_ids)) throw new Error('Invalid website category tree. Refresh and try again.');
                            categories.set(row.id, row);
                        }
                        for (const row of data.excluded || []) {
                            if (!integer(row.id, 1) || typeof row.name !== 'string' || typeof row.reason !== 'string') throw new Error('Invalid excluded product response.');
                            excluded.push(row);
                        }
                        excludedMore = excludedMore || data.excluded_more === true;
                        mappingStatus.textContent = 'Checked ' + products.size + ' matching website products…';
                        if (!data.more) break;
                    }
                }
                if (serial !== scanGeneration || selection !== selectionSignature(rules) || !root.isConnected) return false;
                currentConfig();
                mappingProducts = [...products.values()];
                mappingExcluded = excluded; mappingExcludedMore = excludedMore;
                mappingCategories = [...categories.values()].sort(compareCategoryPaths);
                const parentIds = new Set(mappingCategories.filter(row => !row.is_leaf).map(row => row.id));
                state.category_mappings = state.category_mappings.filter(row => !parentIds.has(row.site_category_id));
                const existingIds = new Set(state.category_mappings.map(row => row.site_category_id));
                for (const source of mappingCategories) {
                    if (!source.is_leaf) continue;
                    if (existingIds.has(source.id)) continue;
                    const match = suggestCategory(source.name, categoryData || []);
                    state.category_mappings.push({ site_category_id: source.id, ...(match.exact ? { category_id: match.exact.id } : {}) });
                }
                scannedSelection = selection;
                if (rules.length === 1) ruleChecks.set(rules[0], { selection, products: mappingProducts, categories: mappingCategories });
                renderMappings();
                return true;
            } catch (error) {
                if (serial !== scanGeneration || error.name === 'AbortError') return false;
                scanError = error.message || 'Could not check website products.';
                return false;
            } finally {
                if (serial === scanGeneration) { scanRunning = false; renderCoverage(); updateSummaries(); }
            }
        }
        function renderMappings() {
            if (!sharedMappings) return;
            mappingRows.replaceChildren();
            if (mappingCategories.length) {
                const columns = add(mappingRows, 'div', null, 'gbl-mapping-columns');
                columns.setAttribute('aria-hidden', 'true');
                add(columns, 'span', 'Website category'); add(columns, 'span', 'GunBroker category');
            }
            for (const source of mappingCategories) {
                const mapping = state.category_mappings.find(row => row.site_category_id === source.id);
                const row = add(mappingRows, 'section', null, 'gbl-mapping-row');
                row.setAttribute('aria-label', 'Map ' + source.name);
                row.classList.toggle('gbl-mapping-parent', !source.is_leaf);
                row.style.setProperty('--gbl-category-depth', Math.min(source.ancestor_ids.length, 5));
                const heading = add(row, 'div', null, 'gbl-mapping-source');
                add(heading, 'strong', source.name);
                if (!source.is_leaf) continue;
                heading.title = source.path;
                const descendantIds = new Set(mappingCategories.filter(category =>
                    category.id === source.id || category.ancestor_ids.includes(source.id)).map(category => category.id));
                const count = mappingProducts.filter(product => product.category_ids.some(id => descendantIds.has(id))).length;
                add(heading, 'small', count + ' product' + (count === 1 ? '' : 's'), 'gbl-muted');
                const target = add(row, 'div', null, 'gbl-mapping-target');
                const setIgnored = ignored => {
                    if (ignored) { delete mapping.category_id; mapping.ignored = true; } else delete mapping.ignored;
                    if (openRule) mappingDraftOwners.add(openRule);
                    renderMappings(); dirty();
                    [...mappingRows.children].find(node => node.getAttribute('aria-label') === 'Map ' + source.name)
                        ?.querySelector('.gbl-mapping-ignore, .gbl-mapping-ignored-note button')?.focus();
                };
                if (mapping.ignored === true) {
                    row.classList.add('gbl-mapping-ignored');
                    const note = add(target, 'div', null, 'gbl-mapping-ignored-note');
                    add(note, 'span', 'Ignored', 'gbl-ignored-badge');
                    add(note, 'small', 'Not used to choose the GunBroker category.', 'gbl-muted');
                    button(note, 'Undo', () => setIgnored(false)).setAttribute('aria-label', 'Stop ignoring ' + source.name);
                    continue;
                }
                const match = suggestCategory(source.name, categoryData || []);
                const recommendations = match.exact ? [match.exact] : match.suggestions;
                categoryPicker(target, mapping, { compact: true, recommendations,
                    onSelect: () => {
                        if (openRule) mappingDraftOwners.add(openRule);
                        target.querySelector('.gbl-mapping-suggestions')?.remove();
                    } });
                if (!mapping.category_id) {
                    const suggestions = recommendations;
                    if (suggestions.length) {
                        const choices = add(target, 'div', null, 'gbl-mapping-suggestions');
                        choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', 'Recommended categories');
                        add(choices, 'small', 'Recommended:', 'gbl-muted');
                        for (const suggestion of suggestions) {
                            const label = suggestions.filter(item => item.name === suggestion.name).length > 1 ? suggestion.path : suggestion.name;
                            const choice = button(choices, label, () => {
                                delete mapping.ignored;
                                if (openRule) mappingDraftOwners.add(openRule);
                                mapping.category_id = suggestion.id; renderMappings(); dirty();
                            });
                            choice.title = suggestion.path; choice.setAttribute('aria-label', suggestion.path);
                        }
                    }
                }
                button(target, 'Ignore this category', () => setIgnored(true), 'gbl-link gbl-mapping-ignore')
                    .setAttribute('aria-label', 'Ignore ' + source.name);
            }
            if (mappingCategories.some(source => source.is_leaf)) {
                add(mappingRows, 'p', 'Ignore categories that are only used for merchandising, like On Sale or New Arrivals.', 'gbl-muted gbl-mapping-help');
            }
            renderCoverage();
            draftBadge.hidden = !hasUnappliedRules();
        }
        function renderCoverage() {
            if (!sharedMappings) return;
            mappingIssues.replaceChildren();
            mappingIssues.classList.remove('gbl-product-results');
            mappingStatus.className = 'gbl-mapping-status';
            scanPanel.classList.remove('is-empty');
            if (scanRunning) return;
            if (scanError || scannedSelection !== selectionSignature()) {
                mappingStatus.className += scanError ? ' gbl-error' : ' gbl-muted';
                mappingStatus.textContent = scanError || 'Checking products…';
                return;
            }
            if (!mappingProducts.length) {
                const hasSelections = selectedRules().some(rule => ['tags', 'categories', 'skus'].some(key => unique(rule[key]).length));
                mappingStatus.replaceChildren();
                if (hasSelections) {
                    scanPanel.classList.add('is-empty');
                    add(mappingStatus, 'strong', 'No eligible products');
                    add(mappingStatus, 'small', mappingExcluded.length ? 'Review the issues below, then recheck.' : 'Check your selections, then recheck.');
                } else {
                    mappingStatus.className += ' gbl-muted';
                    mappingStatus.textContent = 'Choose products for this rule.';
                }
                if (mappingExcluded.length) {
                    const list = add(mappingIssues, 'ul');
                    mappingExcluded.forEach(product => {
                        const row = add(list, 'li');
                        add(row, 'span', product.name + ': ' + product.reason + '. ');
                        if (product.edit_url) {
                            const url = new URL(product.edit_url, window.location.href);
                            if (url.origin === window.location.origin) {
                                const link = add(row, 'a', 'Edit product'); link.href = url.href;
                                link.target = '_blank'; link.rel = 'noopener';
                            }
                        }
                    });
                    if (mappingExcludedMore) add(mappingIssues, 'p', 'Showing the first 20 excluded products.');
                }
                return;
            }
            if (wizard && wizardStep === 0) {
                mappingStatus.textContent = mappingProducts.length + ' eligible product' + (mappingProducts.length === 1 ? '' : 's');
                mappingStatus.className += ' gbl-success';
                renderProductTable();
                return;
            }
            const issues = checkMappings();
            mappingStatus.className += issues.length ? ' gbl-error' : ' gbl-success';
            mappingStatus.textContent = mappingProducts.length + ' product' + (mappingProducts.length === 1 ? '' : 's') + ' · ' +
                (issues.length ? issues.length + ' need category attention' : 'Categories mapped');
            const ignoredCount = visibleMappings().filter(row => row.ignored === true).length;
            if (ignoredCount) mappingStatus.textContent += ' · ' + ignoredCount + ' ignored';
            if (issues.length) {
                const list = add(mappingIssues, 'ul');
                issues.slice(0, 30).forEach(({ product, reason }) => add(list, 'li', (product.sku || product.name || '#' + product.id) + ': ' + reason));
                if (issues.length > 30) add(mappingIssues, 'p', 'And ' + (issues.length - 30) + ' more products. Resolve the category mappings above to recheck.');
            }
        }
        function renderProductTable() {
            const container = mappingIssues;
            const old = container.querySelector('.gbl-product-page'); if (old) old.remove();
            container.classList.add('gbl-product-results');
            const page = add(container, 'div', null, 'gbl-product-page');
            const pageSize = 200, pageCount = Math.ceil(mappingProducts.length / pageSize);
            productPage = Math.max(1, Math.min(productPage, pageCount));
            const start = (productPage - 1) * pageSize;
            const frame = add(page, 'div', null, 'gbl-product-table-scroll');
            const table = add(frame, 'table', null, 'gbl-product-table'); table.setAttribute('aria-label', 'Matching products');
            const header = add(add(table, 'thead'), 'tr');
            ['Product', 'SKU', 'Site categories', 'GunBroker text'].forEach(label => add(header, 'th', label).scope = 'col');
            const body = add(table, 'tbody'), categories = new Map(mappingCategories.map(row => [row.id, row]));
            const customized = textManager.customizedIds();
            mappingProducts.slice(start, start + pageSize).forEach(product => {
                const row = add(body, 'tr');
                add(row, 'td', product.name); add(row, 'td', product.sku);
                const selected = product.category_ids.map(id => categories.get(id)).filter(Boolean);
                const descendants = selected.filter(category => !selected.some(other => other.ancestor_ids.includes(category.id)));
                add(row, 'td', descendants.map(category => category.path).join('; ') || 'Uncategorized');
                const custom = customized.has(Number(product.id));
                const edit = button(add(row, 'td'), custom ? 'Edit custom text' : 'Customize',
                    () => textManager.open({ id: Number(product.id), label: product.name, sku: product.sku }), 'gbl-text-link');
                edit.classList.toggle('is-custom', custom);
                edit.setAttribute('aria-label', (custom ? 'Edit the GunBroker title and description for ' : 'Customize the GunBroker title and description for ') + product.name);
            });
            const pagination = add(page, 'nav', null, 'gbl-product-pagination');
            pagination.setAttribute('aria-label', 'Product pages');
            pagination.hidden = pageCount <= 1;
            const move = (delta, name) => {
                productPage += delta; renderProductTable();
                const next = container.querySelector('[aria-label="' + name + '"]');
                (next && !next.disabled ? next : container.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
            };
            const previous = button(pagination, 'Previous', () => move(-1, 'Previous products'));
            previous.setAttribute('aria-label', 'Previous products'); previous.disabled = productPage === 1;
            const count = add(pagination, 'span', (start + 1) + '–' + Math.min(start + pageSize, mappingProducts.length) +
                ' of ' + mappingProducts.length + ' · Page ' + productPage + ' of ' + pageCount);
            count.setAttribute('aria-live', 'polite');
            const next = button(pagination, 'Next', () => move(1, 'Next products'));
            next.setAttribute('aria-label', 'Next products'); next.disabled = productPage === pageCount;
        }
        function refreshEnable(current) {
            refreshHeader(current);
            const hasRules = sharedMappings ? completedRules.size > 0 : Boolean(current && Array.isArray(current.rules) && current.rules.length);
            enabled.disabled = !hasRules && !(sharedMappings ? state.active : current && current.active);
            enableHint.hidden = !enabled.disabled;
            enableHelp.hidden = enabled.disabled;
            enabled.setAttribute('aria-describedby', enabled.disabled ? enableHint.id : enableHelp.id);
        }
        function showSettingsStatus() {
            const errors = [...settingsErrors.values()];
            settingsStatus.className = 'gbl-settings-status' + (errors.length ? ' gbl-error' : ' gbl-success');
            settingsStatus.textContent = errors.length ? errors.join('\n') : sharedMappings ? '' : 'Settings updated. Use Save Changes to save your configuration.';
            buffer.setAttribute('aria-invalid', settingsErrors.has('stock_buffer') ? 'true' : 'false');
        }
        function updateSetting(key, value) {
            try {
                if (key === 'stock_buffer') {
                    if (!integer(value, 0)) throw new Error('Stock buffer must be a whole number of zero or more.');
                    value = Number(value);
                }
                const latest = currentConfig(), current = latest.targets.gunbroker.local_products;
                if (JSON.stringify(current && current[key]) !== settingsBaseline[key]) {
                    throw new Error('This local setting changed elsewhere. Reopen this panel to load it.');
                }
                if (sharedMappings) state[key] = value;
                if (key === 'active' && value && !(current && current.rules && current.rules.length)) {
                    enabled.checked = false; state.active = false;
                    throw new Error(sharedMappings ? 'Create a product rule before enabling local listings.' : 'Apply at least one product rule before enabling local listings.');
                }
                const effective = key === 'include_gunbroker_fees' ? !current || current[key] !== false :
                    key === 'local_only' ? Boolean(current && current.local_only === true) :
                    key === 'active' ? Boolean(current && current.active) : current && current.stock_buffer || 0;
                if (!current && value === effective) {
                    settingsErrors.delete(key); showSettingsStatus(); return;
                }
                const next = { ...localDefaults(current), [key]: value };
                if (JSON.stringify(next) !== JSON.stringify(current)) {
                    latest.targets.gunbroker.local_products = next;
                    options.setConfig(latest);
                }
                if (JSON.stringify(current && current.category_mappings) === mappingsBaseline) {
                    mappingsBaseline = JSON.stringify(next.category_mappings);
                }
                settingsBaseline = Object.fromEntries(settingKeys.map(name => [name, JSON.stringify(next[name])]));
                if (sharedMappings) {
                    appliedSettings = Object.fromEntries(settingKeys.map(name => [name, draft(next)[name]]));
                    sharedDraftBaseline();
                }
                settingsErrors.delete(key); refreshEnable(next); showSettingsStatus();
                if (sharedMappings) dirty();
            } catch (error) {
                settingsErrors.set(key, error.message); showSettingsStatus();
            }
        }
        /**
         * Custom GunBroker titles and descriptions by website product ID
         * (local_products.product_overrides). They belong to products, not to
         * rules, so Apply writes them to the configuration draft on its own.
         */
        function productTextManager(parent) {
            const saved = () => {
                const gb = (options.getConfig().targets || {}).gunbroker;
                return gb && gb.local_products && gb.local_products.product_overrides;
            };
            const section = add(parent, 'section', null, 'gbl-product-text');
            const intro = add(section, 'div', null, 'gbl-product-text-intro');
            add(intro, 'h3', 'GunBroker titles and descriptions');
            add(intro, 'p', 'Optional. Give individual products their own GunBroker title or description, such as a title written for GunBroker search. Every other product uses its website name and description.', 'gbl-muted');
            const count = add(intro, 'p', '', 'gbl-product-text-count');
            const opener = button(section, 'Manage titles and descriptions', () => open());
            const message = add(section, 'p', '', 'gbl-product-text-status');
            message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');

            const dialog = add(parent, 'dialog', null, 'gbl-text-dialog');
            const headingId = 'gbl-text-heading-' + (++nextId);
            dialog.setAttribute('aria-labelledby', headingId);
            const head = add(dialog, 'header', null, 'gbl-text-head');
            const headText = add(head, 'div');
            add(headText, 'h3', 'GunBroker titles and descriptions').id = headingId;
            add(headText, 'p', 'A title or description entered here replaces the website wording on GunBroker, including on a product’s live listing. Leave a field blank to keep using the website’s.', 'gbl-muted');
            button(head, '×', () => requestClose(), 'gbl-text-close').setAttribute('aria-label', 'Close titles and descriptions');
            const layout = add(dialog, 'div', null, 'gbl-text-layout');
            const side = add(layout, 'aside', null, 'gbl-text-side');
            side.setAttribute('aria-label', 'Products');
            const searchWrap = add(side, 'div', null, 'gbl-text-search');
            const searchInput = field(searchWrap, 'Search all local products', '', 'search', () => {
                clearTimeout(searchTimer); searchTimer = setTimeout(() => search(1), 300);
            });
            searchInput.placeholder = 'Name or SKU (2+ characters)'; searchInput.autocomplete = 'off';
            const searchControls = add(searchWrap, 'div', null, 'gbl-search-controls'); searchControls.append(searchInput);
            const searchButton = button(searchControls, 'Search', () => { clearTimeout(searchTimer); search(1); });
            searchButton.setAttribute('aria-label', 'Search products');
            searchInput.addEventListener('keydown', event => {
                if (event.key === 'Enter') { event.preventDefault(); clearTimeout(searchTimer); search(1); }
            });
            const lists = add(side, 'div', null, 'gbl-text-lists');
            const editor = add(layout, 'section', null, 'gbl-text-editor');
            editor.setAttribute('aria-label', 'Title and description');
            const foot = add(dialog, 'footer', null, 'gbl-text-foot');
            const dialogStatus = add(foot, 'p', '', 'gbl-text-dialog-status');
            dialogStatus.setAttribute('role', 'alert');
            button(foot, 'Cancel', () => requestClose());
            button(foot, 'Apply', apply, 'gbl-primary');

            // work: product ID → { title, description } being edited. info: names shown beside the IDs.
            let work = new Map(), info = new Map(), baseline, initial = '[]', selected = null;
            let searchRows = null, searchNote = '', searchMore = false, searchPage = 1, searchSerial = 0, searchTimer;
            let paintHead = () => {}, previewTimer;
            // rich: the TinyMCE editor on the description, when the page has TinyMCE. visual: its tab, kept between products.
            let rich = null, richSerial = 0, visual = true, flushRich = () => {}, isolated = [];
            function destroyRich() {
                flushRich = () => {}; ++richSerial;
                if (rich) { const old = rich; rich = null; try { old.remove(); } catch (_) { /* Already detached. */ } }
            }
            // The dialog is modal: nothing behind it, up to the Bootstrap modal, can be reached while it is open.
            function isolate(on) {
                isolated.forEach(node => { node.inert = false; }); isolated = [];
                if (!on) return;
                const stop = root.closest('.modal') || document.body;
                for (let node = dialog; node !== stop && node.parentElement; node = node.parentElement) {
                    [...node.parentElement.children].forEach(other => {
                        if (other === node || other.inert || other.classList.contains('tox-tinymce-aux')) return;
                        other.inert = true; isolated.push(other);
                    });
                }
            }
            // feedRows: eligible products matched by the rules, the ones the sync lists. null until loaded.
            let feedRows = null, feedNote = '', feedMore = false, feedPage = 0, feedSerial = 0, feedLoading = false;
            const rows = () => [...work].map(([product_id, texts]) => ({ product_id, ...texts }));
            const signature = () => JSON.stringify(buildOverrides(rows()).value);
            const hasText = texts => Boolean(texts && (texts.title.trim() || texts.description.trim()));
            const name = id => (info.get(id) && info.get(id).label) || 'Product #' + id;

            function paintSummary() {
                const total = buildOverrides(saved()).value.length;
                count.textContent = total ? total + (total === 1 ? ' product has' : ' products have') + ' custom GunBroker text.' :
                    'No products customized yet.';
                count.classList.toggle('has-custom', total > 0);
            }
            function ajax(parameters) {
                const url = new URL(settings.ajaxUrl, window.location.href);
                Object.entries({ action: 'gffc_gunbroker_local_options', _ajax_nonce: settings.nonce, ...parameters })
                    .forEach(([key, value]) => url.searchParams.set(key, value));
                return fetch(url, { credentials: 'same-origin' }).then(async response => {
                    const payload = await response.json();
                    if (!response.ok || !payload.success || !payload.data || !Array.isArray(payload.data.results)) {
                        throw new Error(payload.data && payload.data.message || 'Could not load website products. Try again.');
                    }
                    return payload.data;
                });
            }
            function remember(row) {
                if (!integer(row.id, 1)) return;
                info.set(Number(row.id), { ...info.get(Number(row.id)), ...row, id: Number(row.id) });
            }
            // Names are a convenience: saved wording stays editable by ID if they cannot be loaded.
            async function loadInfo(ids) {
                for (let offset = 0; offset < ids.length; offset += 100) {
                    try {
                        const data = await ajax({ kind: 'override_products', ids: ids.slice(offset, offset + 100).join(',') });
                        if (!dialog.open) return;
                        data.results.forEach(remember);
                        renderLists(); paintHead();
                    } catch (_) { return; }
                }
            }
            // The rules in the configuration, plus the rule being edited, select the listed products.
            function feedSelection() {
                const gb = (options.getConfig().targets || {}).gunbroker, local = gb && gb.local_products;
                const rules = [...(local && Array.isArray(local.rules) ? local.rules : []), ...(openRule ? [openRule] : [])]
                    .filter(rule => rule && ['tags', 'categories', 'skus'].some(key => unique(rule[key]).length));
                return rules.length ? selectionSignature(rules) : '';
            }
            async function loadFeed(page) {
                const serial = ++feedSerial, selection = feedSelection();
                if (!selection) {
                    feedRows = []; feedMore = false; feedLoading = false;
                    feedNote = 'Add a product rule to see the products it lists here. You can still search for any local product.';
                    renderLists(); return;
                }
                feedLoading = true; feedNote = ''; renderLists();
                try {
                    const response = await fetch(settings.ajaxUrl, { method: 'POST', credentials: 'same-origin',
                        body: new URLSearchParams({ action: 'gffc_gunbroker_local_mapping_products',
                            _ajax_nonce: settings.nonce, rules: selection, page: String(page) }) });
                    const payload = await response.json(), data = payload && payload.data;
                    if (!response.ok || payload.success !== true || !data || !Array.isArray(data.products)) {
                        throw new Error(data && data.message || 'Could not load the products in your rules. Search for a product instead.');
                    }
                    if (serial !== feedSerial || !dialog.open) return;
                    const found = data.products.filter(row => integer(row.id, 1))
                        .map(row => ({ id: Number(row.id), label: String(row.name || ''), sku: String(row.sku || '') }));
                    found.forEach(remember);
                    feedRows = page === 1 ? found : [...(feedRows || []), ...found];
                    feedPage = page; feedMore = data.more === true;
                    feedNote = feedRows.length ? '' : 'Your rules do not match any eligible products yet.';
                } catch (error) {
                    if (serial !== feedSerial) return;
                    if (page === 1) feedRows = [];
                    feedNote = error.message; feedMore = false;
                } finally {
                    if (serial === feedSerial) { feedLoading = false; renderLists(); }
                }
            }
            async function search(page) {
                const serial = ++searchSerial, query = searchInput.value.trim();
                if (!query) { searchRows = null; searchNote = ''; renderLists(); return; }
                if (query.length < 2) { searchRows = []; searchNote = 'Enter at least two characters.'; searchMore = false; renderLists(); return; }
                searchButton.disabled = true;
                try {
                    const data = await ajax({ kind: 'products', q: query, page });
                    if (serial !== searchSerial || !dialog.open) return;
                    const found = data.results.filter(row => integer(row.id, 1) && !row.disabled);
                    found.forEach(remember);
                    searchRows = page === 1 ? found : [...(searchRows || []), ...found];
                    searchPage = page; searchMore = data.more === true;
                    searchNote = searchRows.length ? '' : 'No eligible local products found. Distributor-managed products are not listed from here.';
                } catch (error) {
                    if (serial !== searchSerial) return;
                    if (page === 1) searchRows = [];
                    searchNote = error.message; searchMore = false;
                } finally {
                    if (serial === searchSerial) { searchButton.disabled = false; renderLists(); }
                }
            }
            function productButton(parent, id) {
                const texts = work.get(id), details = info.get(id) || {};
                const item = button(parent, '', () => select(id), 'gbl-text-product');
                if (id === selected) item.setAttribute('aria-current', 'true');
                add(item, 'strong', name(id));
                const parts = [];
                if (details.sku) parts.push('SKU: ' + details.sku);
                if (texts && texts.title.trim()) parts.push('Custom title');
                if (texts && texts.description.trim()) parts.push('Custom description');
                add(item, 'small', parts.join(' · ') || 'Product #' + id);
                if (details.note) add(item, 'small', details.note, 'gbl-text-warning');
                return item;
            }
            function renderLists() {
                const focused = lists.contains(document.activeElement);
                lists.replaceChildren();
                if (searchRows !== null) {
                    const found = add(lists, 'div', null, 'gbl-text-group');
                    const caption = add(found, 'div', null, 'gbl-text-group-head');
                    add(caption, 'small', 'Search results', 'gbl-selector-caption');
                    button(caption, 'Clear', () => {
                        ++searchSerial; searchInput.value = ''; searchRows = null; searchNote = ''; renderLists(); searchInput.focus();
                    }, 'gbl-link').setAttribute('aria-label', 'Clear search');
                    searchRows.forEach(row => productButton(found, Number(row.id)));
                    if (searchNote) add(found, 'p', searchNote, 'gbl-muted');
                    if (searchMore) button(found, 'Load more', () => search(searchPage + 1));
                }
                const customized = [...work].filter(([, texts]) => hasText(texts)).map(([id]) => id);
                const group = add(lists, 'div', null, 'gbl-text-group');
                add(group, 'small', 'Customized products (' + customized.length + ')', 'gbl-selector-caption');
                customized.forEach(id => productButton(group, id));
                if (!customized.length) add(group, 'p', 'None yet. Choose a product to write its GunBroker title or description.', 'gbl-muted');
                if (searchRows === null) {
                    // Everything the rules list that has no wording of its own yet.
                    const listed = (feedRows || []).filter(row => !customized.includes(row.id));
                    const feed = add(lists, 'div', null, 'gbl-text-group');
                    add(feed, 'small', 'Products in your rules' + (feedRows && feedRows.length ?
                        ' (' + listed.length + (feedMore ? '+' : '') + ')' : ''), 'gbl-selector-caption');
                    listed.forEach(row => productButton(feed, row.id));
                    if (feedLoading) add(feed, 'p', 'Loading products…', 'gbl-muted');
                    else if (feedNote) add(feed, 'p', feedNote, 'gbl-muted');
                    else if (feedRows && feedRows.length && !listed.length && !feedMore) add(feed, 'p', 'Every product in your rules is customized.', 'gbl-muted');
                    if (feedMore && !feedLoading) button(feed, 'Load more', () => loadFeed(feedPage + 1));
                }
                if (focused) lists.querySelector('[aria-current]')?.focus({ preventScroll: true });
            }
            function select(id) {
                flushRich();
                selected = id;
                if (!work.has(id)) work.set(id, { title: '', description: '' });
                dialogStatus.textContent = '';
                renderLists(); renderEditor();
            }
            function renderEditor() {
                clearTimeout(previewTimer);
                flushRich(); destroyRich();
                editor.replaceChildren(); paintHead = () => {};
                if (selected === null) {
                    add(editor, 'p', 'Choose a product on the left, or search for one, to write its GunBroker title and description.', 'gbl-empty');
                    return;
                }
                const id = selected, texts = work.get(id);
                const top = add(editor, 'div', null, 'gbl-text-product-head');
                const titleWrap = add(editor, 'div', null, 'gbl-text-field');
                const title = field(titleWrap, 'GunBroker title', texts.title, 'text', value => {
                    texts.title = value; paintTitle(); renderLists();
                });
                title.maxLength = TITLE_LIMIT; title.autocomplete = 'off';
                const titleMeta = add(titleWrap, 'div', null, 'gbl-text-meta');
                const titleHelp = add(titleMeta, 'small', '', 'gbl-muted');
                const counter = add(titleMeta, 'small', '', 'gbl-text-counter');
                titleHelp.id = 'gbl-text-help-' + (++nextId); title.setAttribute('aria-describedby', titleHelp.id);
                function paintTitle() {
                    const length = title.value.trim().length;
                    counter.textContent = length + ' / ' + TITLE_LIMIT;
                    counter.classList.toggle('gbl-error', length > TITLE_LIMIT);
                    title.setAttribute('aria-invalid', String(length > TITLE_LIMIT));
                }
                const descriptionWrap = add(editor, 'div', null, 'gbl-text-field');
                const descriptionId = 'gbl-text-description-' + (++nextId);
                const descriptionHead = add(descriptionWrap, 'div', null, 'gbl-text-description-head');
                add(descriptionHead, 'label', 'GunBroker description').htmlFor = descriptionId;
                // Visual is the rich text editor; HTML is the same description as code, for pasting HTML.
                const useRich = Boolean(window.tinymce && typeof window.tinymce.init === 'function');
                const modes = add(descriptionHead, 'div', null, 'gbl-text-modes');
                modes.setAttribute('role', 'group'); modes.setAttribute('aria-label', 'Description editor');
                modes.hidden = !useRich;
                const visualTab = button(modes, 'Visual', () => setMode(true));
                const htmlTab = button(modes, 'HTML', () => setMode(false));
                const description = add(descriptionWrap, 'textarea'); description.id = descriptionId; description.rows = 14;
                description.value = texts.description;
                description.placeholder = useRich ? 'Paste or write HTML here. Leave blank to use the website description.' :
                    'Leave blank to use the website description.';
                const descriptionHelp = add(descriptionWrap, 'small', '', 'gbl-muted');
                descriptionHelp.id = 'gbl-text-help-' + (++nextId); description.setAttribute('aria-describedby', descriptionHelp.id);
                let lastRich = '', syncing = false;
                const showRich = () => useRich && visual;
                function paintModes() {
                    visualTab.setAttribute('aria-pressed', String(visual)); htmlTab.setAttribute('aria-pressed', String(!visual));
                    descriptionHelp.textContent = !useRich ? 'HTML is allowed. Links and images must use https.' :
                        visual ? 'Leave blank to use the website description. Switch to HTML to paste HTML code. Links and images must use https.' :
                        'Paste or edit the HTML, then switch to Visual to see it formatted. Links and images must use https.';
                }
                // Only a real edit replaces the saved wording; TinyMCE tidying the HTML on load is not a change.
                function readRich() {
                    if (!rich || syncing || rich.isHidden()) return;
                    const now = rich.getContent();
                    if (now === lastRich) return;
                    lastRich = now; texts.description = now;
                    renderLists(); paintHead();
                }
                function loadRich(html) {
                    syncing = true;
                    try { rich.setContent(html); lastRich = rich.getContent(); } finally { syncing = false; }
                }
                function setMode(next) {
                    if (next === visual) return;
                    if (rich) {
                        if (next) {
                            description.value = texts.description;
                            syncing = true;
                            try { rich.show(); lastRich = rich.getContent(); } finally { syncing = false; }
                        } else {
                            readRich(); rich.hide();
                            description.value = texts.description;
                        }
                    }
                    visual = next; paintModes();
                    if (rich && !next) description.focus(); else if (rich) rich.focus();
                }
                if (useRich) {
                    const serial = richSerial;
                    flushRich = readRich;
                    // Same editor setup as the email templates on the configuration page.
                    window.tinymce.init({
                        target: description, height: 380, menubar: false,
                        plugins: 'advlist autolink lists link charmap anchor searchreplace visualblocks code insertdatetime table help image',
                        toolbar: 'code link image bold italic underline forecolor backcolor alignleft aligncenter alignright bullist numlist',
                        content_style: 'body { font-family: -apple-system, BlinkMacSystemFont, San Francisco, Segoe UI, Roboto, Helvetica Neue, sans-serif; font-size: 14px; line-height: 1.4; }',
                        branding: false, statusbar: false, license_key: 'gpl', convert_urls: false, relative_urls: false, paste_data_images: false,
                        setup: instance => {
                            instance.on('input change keyup undo redo ExecCommand SetContent', () => { if (rich === instance) readRich(); });
                        },
                        init_instance_callback: instance => {
                            if (serial !== richSerial || !description.isConnected) { instance.remove(); return; }
                            // Anything typed into the textarea while TinyMCE was loading is kept.
                            syncing = true;
                            try { instance.setContent(texts.description); lastRich = instance.getContent(); } finally { syncing = false; }
                            rich = instance;
                            if (!visual) { instance.hide(); description.value = texts.description; }
                        },
                    });
                }
                const tools = add(descriptionWrap, 'div', null, 'gbl-actions gbl-text-tools');
                const copyButton = button(tools, 'Start from website description', async () => {
                    readRich();
                    if (texts.description.trim() && !window.confirm('Replace the description you entered with the website description?')) return;
                    copyButton.disabled = true; toolStatus.className = 'gbl-muted'; toolStatus.textContent = 'Loading the website description…';
                    try {
                        const data = await ajax({ kind: 'override_products', ids: String(id), description: '1' });
                        if (selected !== id || !description.isConnected) return;
                        const row = data.results.find(item => Number(item.id) === id);
                        if (row) remember({ ...row, description: undefined });
                        const text = row && typeof row.description === 'string' ? row.description.trim() : '';
                        if (!text) { toolStatus.textContent = 'This product has no website description.'; return; }
                        description.value = text; texts.description = text;
                        if (rich && !rich.isHidden()) loadRich(text);
                        toolStatus.textContent = 'Website description copied. Edit it for GunBroker.';
                        paintPreview(); renderLists(); paintHead();
                        if (rich && !rich.isHidden()) rich.focus(); else description.focus();
                    } catch (error) {
                        if (description.isConnected) { toolStatus.className = 'gbl-error'; toolStatus.textContent = error.message; }
                    } finally { copyButton.disabled = false; }
                });
                const previewButton = button(tools, 'Preview', () => {
                    preview.hidden = !preview.hidden;
                    previewButton.textContent = preview.hidden ? 'Preview' : 'Hide preview';
                    previewButton.setAttribute('aria-expanded', String(!preview.hidden));
                    paintPreview();
                });
                previewButton.setAttribute('aria-expanded', 'false');
                // The Visual tab is the preview when the rich text editor is available.
                previewButton.hidden = useRich;
                const toolStatus = add(descriptionWrap, 'small', '', 'gbl-muted');
                toolStatus.setAttribute('role', 'status');
                // Dealer HTML is only ever rendered inside a script-free sandbox.
                const preview = add(descriptionWrap, 'iframe', null, 'gbl-text-preview');
                preview.setAttribute('sandbox', ''); preview.title = 'Description preview'; preview.hidden = true;
                function paintPreview() {
                    if (preview.hidden) return;
                    preview.srcdoc = '<!doctype html><meta charset="utf-8"><base target="_blank">' +
                        '<body style="margin:12px;font:14px/1.5 Arial,sans-serif;color:#253447">' +
                        (description.value.trim() || '<p style="color:#536376">Nothing to preview. The website description will be used.</p>');
                }
                description.addEventListener('input', () => {
                    texts.description = description.value; renderLists(); paintHead();
                    clearTimeout(previewTimer); previewTimer = setTimeout(paintPreview, 300);
                });
                paintModes();
                const clear = button(add(editor, 'div', null, 'gbl-actions gbl-text-remove'), 'Remove custom text for this product', () => {
                    readRich();
                    if (!window.confirm('Remove the custom GunBroker title and description for “' + name(id) + '”?\n\nNew listings use the website name and description again. A listing that is already live keeps its current wording.')) return;
                    destroyRich();
                    texts.title = ''; texts.description = '';
                    renderLists(); renderEditor();
                    editor.querySelector('input')?.focus();
                }, 'gbl-remove');
                paintHead = () => {
                    const details = info.get(id) || {};
                    top.replaceChildren();
                    add(top, 'h4', name(id));
                    add(top, 'p', ['Product #' + id, ...(details.sku ? ['SKU: ' + details.sku] : [])].join(' · '), 'gbl-muted');
                    if (details.note) add(top, 'p', details.note + '. Its custom text is kept, but it is not listed until this is fixed.', 'gbl-text-warning');
                    if (details.edit_url) {
                        try {
                            const url = new URL(details.edit_url, window.location.href);
                            if (url.origin === window.location.origin) {
                                const link = add(top, 'a', 'Edit product on the website'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener';
                            }
                        } catch (_) { /* An invalid edit URL must not break the editor. */ }
                    }
                    const website = details.label || '';
                    title.placeholder = website ? website.slice(0, TITLE_LIMIT) : 'Leave blank to use the website product name';
                    titleHelp.textContent = website.length > TITLE_LIMIT ?
                        'The website name is ' + website.length + ' characters. Without a title here, GunBroker gets its first ' + TITLE_LIMIT + '.' :
                        'Leave blank to use the website product name.';
                    clear.disabled = !hasText(texts);
                };
                paintHead(); paintTitle();
            }
            function open(product) {
                message.textContent = ''; message.className = 'gbl-product-text-status';
                try {
                    currentConfig();
                    if (typeof dialog.show !== 'function') throw new Error('Update your browser to manage GunBroker titles and descriptions.');
                } catch (error) {
                    message.className = 'gbl-product-text-status gbl-error'; message.textContent = error.message; return;
                }
                const list = saved();
                baseline = JSON.stringify(list);
                work = new Map(overridesDraft(list).map(row => [row.product_id, { title: row.title, description: row.description }]));
                initial = signature();
                ++searchSerial; clearTimeout(searchTimer);
                searchInput.value = ''; searchRows = null; searchNote = ''; dialogStatus.textContent = '';
                selected = null;
                ++feedSerial; feedRows = null; feedNote = ''; feedMore = false; feedPage = 0; feedLoading = false;
                if (product) { remember(product); select(product.id); }
                else if (work.size) select(work.keys().next().value);
                else { renderLists(); renderEditor(); }
                // Not the browser top layer: TinyMCE's menus and dialogs have to appear above this one.
                dialog.show(); isolate(true);
                (editor.querySelector('input') || searchInput).focus();
                loadInfo([...work.keys()]);
                loadFeed(1);
            }
            // The close event arrives later; give the page back as soon as the dialog shuts.
            function released() {
                isolate(false); destroyRich();
                clearTimeout(searchTimer); clearTimeout(previewTimer); ++searchSerial; ++feedSerial;
            }
            function shut() { dialog.close(); released(); opener.focus({ preventScroll: true }); }
            function requestClose() {
                flushRich();
                if (signature() !== initial && !window.confirm('Discard your title and description changes?\n\nChoose Cancel to keep editing, then click Apply.')) return;
                shut();
            }
            function apply() {
                flushRich();
                const built = buildOverrides(rows());
                if (built.errors.length) {
                    select(built.invalid[0]);
                    dialogStatus.textContent = built.errors.map(error => error.replace(/^Product #(\d+)/, (_, id) => name(Number(id)))).join('\n');
                    return;
                }
                const changed = JSON.stringify(built.value) !== initial;
                try { if (changed) commit(built.value); }
                catch (error) { dialogStatus.textContent = error.message; return; }
                shut();
                paintSummary();
                if (changed) {
                    message.className = 'gbl-product-text-status gbl-success';
                    message.textContent = 'Titles and descriptions updated. Close this dialog, then Save Changes on the configuration page.';
                    // The matching-products table marks which products are customized.
                    if (wizard && openRule && wizardStep === 0) renderCoverage();
                }
            }
            function commit(value) {
                const latest = currentConfig(), current = latest.targets.gunbroker.local_products;
                if (JSON.stringify(current && current.product_overrides) !== baseline) {
                    throw new Error('Titles and descriptions changed elsewhere. Close this dialog and reopen it to load them.');
                }
                if (!current && !value.length) return;
                const next = { ...localDefaults(current) };
                if (value.length) next.product_overrides = value; else delete next.product_overrides;
                if (JSON.stringify(next) === JSON.stringify(current)) return;
                latest.targets.gunbroker.local_products = next;
                options.setConfig(latest);
                // Defaults added with the first local setting are this panel's own edit, not an outside change.
                if (JSON.stringify(current && current.category_mappings) === mappingsBaseline) mappingsBaseline = JSON.stringify(next.category_mappings);
                settingKeys.forEach(key => {
                    if (JSON.stringify(current && current[key]) === settingsBaseline[key]) settingsBaseline[key] = JSON.stringify(next[key]);
                });
            }
            // Escape belongs to this dialog: keep Bootstrap from closing the modal underneath it.
            dialog.addEventListener('keydown', event => {
                if (event.key !== 'Escape') return;
                event.preventDefault(); event.stopPropagation(); requestClose();
            });
            dialog.tabIndex = -1;
            dialog.addEventListener('close', released);
            root.addEventListener('toggle', () => { if (root.open) paintSummary(); });
            paintSummary();
            return { section, open, customizedIds: () => new Set(buildOverrides(saved()).value.map(row => row.product_id)) };
        }
        function blockedInventory(parent) {
            const section = add(parent, 'details', null, 'gbl-blocks');
            section.hidden = true;
            const summary = add(section, 'summary');
            add(summary, 'span', 'Blocked local inventory');
            const count = add(summary, 'span', '…', 'gbl-block-count');
            count.setAttribute('aria-live', 'polite'); count.setAttribute('aria-atomic', 'true');
            count.setAttribute('aria-label', 'Loading blocked product count');
            const content = add(section, 'div', null, 'gbl-blocks-body');
            add(content, 'p', 'Fix and save the product on your website, then clear its block. GunBroker waits one hour before retrying, giving the normal inventory sync time to pick up your changes.', 'gbl-muted');
            add(content, 'p', 'Clearing blocks does not require Save Changes. Eligible products retry on the next GunBroker sync after the hour has passed. Other products continue syncing normally.', 'gbl-muted');
            const controls = add(content, 'div', null, 'gbl-actions');
            const refresh = button(controls, 'Refresh blocked products', () => load(false));
            const clearAll = button(controls, 'Clear all blocks', () => clear('clear_all'));
            const message = add(content, 'p', '', 'gbl-block-status');
            message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
            const rows = add(content, 'div', null, 'gbl-block-list');
            const more = button(content, 'Load more blocked products', () => load(true)); more.hidden = true;
            let loaded = false, busy = false, needsRefresh = false, page = 0, total = 0, pendingTotal = 0;
            let hadRules = state.rules.length > 0;
            clearAll.disabled = true;
            function updateCount(value) {
                count.textContent = value === null ? '?' : String(value);
                count.classList.toggle('has-blocks', value > 0);
                count.setAttribute('aria-label', value === null ? 'Blocked product count unavailable' :
                    value + (value === 1 ? ' blocked product' : ' blocked products'));
                count.title = value === null ? 'Open this section and refresh blocked products.' : '';
            }
            function currentSite() {
                return currentSiteAndAccount(options.getConfig());
            }
            function lock(value) {
                busy = value;
                const unavailable = value || !state.rules.length;
                content.querySelectorAll('button').forEach(node => { node.disabled = unavailable; });
                clearAll.disabled = unavailable || needsRefresh || !total || pendingTotal === total;
                rows.querySelectorAll('button').forEach(node => { node.disabled = unavailable || needsRefresh || node.dataset.retryPending === 'true'; });
                more.disabled = unavailable || needsRefresh;
            }
            function requestError(text, outcomeUnknown = false) {
                const error = new Error(text); error.outcomeUnknown = outcomeUnknown; return error;
            }
            async function request(operation, extra = {}) {
                if (!currentSite()) throw new Error('The selected account or website changed. Reopen the GunBroker panel.');
                const params = new URLSearchParams({ action: 'gffc_gunbroker_local_blocks', _ajax_nonce: settings.nonce, operation, ...extra });
                let response, text;
                try {
                    const init = { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } };
                    if (operation === 'list') {
                        const url = new URL(settings.ajaxUrl, window.location.href); url.search = params.toString();
                        response = await fetch(url, init);
                    } else {
                        response = await fetch(settings.ajaxUrl, { ...init, method: 'POST', body: params });
                    }
                    text = await response.text();
                } catch (_) {
                    throw requestError('Could not read the website response. Check your connection and refresh blocked products.', operation !== 'list');
                }
                if (!currentSite()) throw new Error('The selected account or website changed. Reopen the GunBroker panel.');
                let payload;
                try { payload = JSON.parse(text); } catch (_) { /* Report the HTTP status without exposing server HTML. */ }
                if (!payload || typeof payload.success !== 'boolean' || !payload.data || typeof payload.data !== 'object') {
                    const message = [401, 403].includes(response.status) || ['0', '-1'].includes(text.trim()) ?
                        'Reload the page and sign in as an administrator.' :
                        'The website returned an unreadable response (HTTP ' + response.status + '). Refresh blocked products to check their current status.';
                    throw requestError(message, operation !== 'list');
                }
                if (!response.ok || !payload.success) throw requestError(
                    typeof payload.data.message === 'string' ? payload.data.message : 'Could not manage blocked products. Try again.',
                    operation !== 'list' && (payload.data.outcome_unknown === true || response.status >= 500));
                if (operation !== 'list' && (!Number.isInteger(payload.data.cleared) || payload.data.cleared < 0)) {
                    throw requestError('The website did not confirm the clear result. Refresh blocked products to check their current status.', true);
                }
                if (payload.data.retry_delay_seconds !== undefined && (!Number.isInteger(payload.data.queued) || payload.data.queued < 0 ||
                    !Number.isInteger(payload.data.retry_delay_seconds) || payload.data.retry_delay_seconds <= 0)) {
                    throw requestError('The website did not confirm the retry result. Refresh blocked products.', true);
                }
                return payload.data;
            }
            function paint(block) {
                const card = add(rows, 'div', null, 'gbl-block-card');
                add(card, 'strong', block.label || 'Product #' + block.product_id);
                const identifiers = ['Product #' + block.product_id];
                if (block.sku) identifiers.push('SKU: ' + block.sku);
                identifiers.push(block.upc ? 'UPC: ' + block.upc : 'No UPC');
                add(card, 'p', identifiers.join(' · '), 'gbl-muted');
                if (block.retry_pending) {
                    const value = block.retry_at || '';
                    const when = new Date(value + (/[Z+-]\d\d:?\d\d$|Z$/.test(value) ? '' : 'Z'));
                    add(card, 'p', Number.isNaN(when.getTime()) ? 'Retry queued — one-hour delay' :
                        'Retry after ' + when.toLocaleString(), 'gbl-retry-pending');
                }
                add(card, 'p', (block.retry_pending ? 'Last error: ' : '') + block.reason, 'gbl-block-reason');
                if (block.blocked_at) {
                    const stamp = new Date(block.blocked_at + (/[Z+-]\d\d:?\d\d$|Z$/.test(block.blocked_at) ? '' : 'Z'));
                    if (!Number.isNaN(stamp.getTime())) add(card, 'small', (block.retry_pending ? 'Retry requested ' : 'Blocked ') + stamp.toLocaleString(), 'gbl-muted');
                }
                const actions = add(card, 'div', null, 'gbl-actions');
                if (block.edit_url) {
                    try {
                        const url = new URL(block.edit_url, window.location.href);
                        if (url.origin === window.location.origin) {
                            const link = add(actions, 'a', 'Edit product'); link.href = url.href; link.target = '_blank'; link.rel = 'noopener';
                        }
                    } catch (_) { /* An invalid edit URL must not break block controls. */ }
                }
                const retry = button(actions, block.retry_pending ? 'Retry queued' : 'Clear block and retry',
                    () => clear('clear', { id: block.id, version: block.version }));
                retry.dataset.retryPending = String(!!block.retry_pending);
            }
            async function fetchRows(append) {
                const nextPage = append ? page + 1 : 1;
                const result = await request('list', { page: String(nextPage) });
                if (!state.rules.length) return null;
                if (!Array.isArray(result.blocks) || !Number.isInteger(result.total) || result.total < 0 ||
                    typeof result.more !== 'boolean' || result.total < result.blocks.length ||
                    (!append && !result.more && result.total !== result.blocks.length)) throw new Error('Invalid blocked-product response. Refresh and try again.');
                if (!append) rows.replaceChildren();
                result.blocks.forEach(paint); page = nextPage; total = result.total; loaded = true;
                section.hidden = total === 0;
                updateCount(total);
                pendingTotal = Number.isInteger(result.pending_total) ? result.pending_total : 0;
                if (!append) needsRefresh = false;
                more.hidden = !result.more;
                if (!total) add(rows, 'p', 'No blocked local products.', 'gbl-empty');
                return result;
            }
            async function load(append) {
                if (busy || !root.open || !state.rules.length) return;
                lock(true); message.className = 'gbl-block-status'; message.textContent = 'Loading blocked products…';
                try { if (await fetchRows(append)) message.textContent = total + (total === 1 ? ' blocked product.' : ' blocked products.'); }
                catch (error) {
                    updateCount(null); loaded = false;
                    message.className = 'gbl-block-status gbl-error'; message.textContent = error.message || 'Could not load blocked products.';
                }
                finally { lock(false); }
            }
            async function clear(operation, extra) {
                if (busy) return;
                lock(true); message.className = 'gbl-block-status'; message.textContent = 'Requesting retries…';
                let confirmed;
                try {
                    const result = await request(operation, extra);
                    confirmed = result;
                    await fetchRows(false);
                    message.className = 'gbl-block-status gbl-success';
                    message.textContent = result.retry_delay_seconds ?
                        (result.queued ? result.queued + (result.queued === 1 ? ' retry queued.' : ' retries queued.') : 'No new retries queued.') +
                            ' Eligible products retry on the next GunBroker sync after the one-hour delay.' :
                        result.cleared + (result.cleared === 1 ? ' block cleared.' : ' blocks cleared.') + ' Eligible products will be retried on the next sync.';
                } catch (error) {
                    message.className = 'gbl-block-status gbl-error';
                    if (confirmed !== undefined || error.outcomeUnknown) updateCount(null);
                    if (confirmed !== undefined) {
                        // The request was acknowledged. Do not leave stale cards offering another retry.
                        rows.replaceChildren(); loaded = false; needsRefresh = true; page = 0; total = 0; more.hidden = true;
                        message.textContent = (confirmed.retry_delay_seconds ? 'Retry request saved,' :
                            confirmed.cleared + (confirmed.cleared === 1 ? ' block cleared,' : ' blocks cleared,')) +
                            ' but the list could not be refreshed. Click Refresh blocked products. ' + error.message;
                    } else if (error.outcomeUnknown) {
                        needsRefresh = true;
                        message.textContent = 'Checking whether the blocks were cleared…';
                        try {
                            // Reconcile an ambiguous response with a read only; never repeat the mutation automatically.
                            const latest = await fetchRows(false);
                            const current = operation === 'clear' && latest.blocks.find(block => block.id === extra.id);
                            if ((current && current.retry_pending) || (operation === 'clear_all' && latest.total > 0 &&
                                latest.pending_total === latest.total)) {
                                message.className = 'gbl-block-status gbl-success';
                                message.textContent = 'Retry queued. Eligible products retry on the next GunBroker sync after the one-hour delay.';
                            } else if (latest.total === 0 || (operation === 'clear' && !latest.more && !current)) {
                                message.className = 'gbl-block-status gbl-success';
                                message.textContent = operation === 'clear' ?
                                    'The block is no longer present. Eligible products will be retried on the next sync.' :
                                    'No local products remain blocked. Eligible products will be retried on the next sync.';
                            } else if (current && current.version !== extra.version) {
                                message.textContent = 'This product has a newer block. Review its latest error before retrying.';
                            } else {
                                message.textContent = 'The clear result could not be confirmed. The list has been refreshed. Review the remaining blocks before retrying. ' + error.message;
                            }
                        } catch (refreshError) {
                            message.textContent = 'The clear result could not be confirmed, and the list could not be refreshed. Click Refresh blocked products before trying to clear again. ' + refreshError.message;
                        }
                    } else {
                        message.textContent = error.message || 'Could not clear blocks.';
                    }
                }
                finally { lock(false); }
            }
            refreshBlockedInventory = (check = false) => {
                const hasRules = state.rules.length > 0, firstRule = hasRules && !hadRules;
                hadRules = hasRules; count.hidden = !hasRules;
                if (!hasRules) {
                    section.hidden = true;
                    loaded = false; rows.replaceChildren(); page = 0; total = 0; pendingTotal = 0; more.hidden = true;
                    count.textContent = '…'; count.classList.remove('has-blocks');
                    count.setAttribute('aria-label', 'Loading blocked product count');
                    message.className = 'gbl-block-status'; message.textContent = 'Add a product rule to check blocked products.';
                    lock(busy);
                } else if ((check || firstRule) && root.open && !busy) load(false);
            };
            section.addEventListener('toggle', () => { if (section.open && !loaded) refreshBlockedInventory(true); });
            root.addEventListener('toggle', () => refreshBlockedInventory(true));
            refreshBlockedInventory();
        }
        async function removeRuleListings(index, message) {
            if (removalPending || removalQueued) return;
            let uncertain = false;
            message.className = 'gbl-removal-status gbl-error';
            try {
                const latest = currentConfig(), gb = latest.targets.gunbroker;
                const rules = gb.local_products && gb.local_products.rules;
                if (hasUnappliedRules() || JSON.stringify(rules || []) !== rulesBaseline || !rules || !rules[index]) {
                    throw new Error(sharedMappings ? 'Finish editing your rules, close this dialog, and Save Changes before unlisting products. Then reopen this panel.' :
                        'Apply Rules, close this dialog, and Save Changes before removing listings. Then reopen this panel.');
                }
                const name = rules[index].name || 'Rule ' + (index + 1);
                if (!window.confirm('Unlist all current GunBroker products matched by “' + name + '”?\n\nProducts matched by an earlier rule are excluded.\n\nThe rule stays active. Eligible products can relist on the next sync.')) return;
                removalPending = true;
                root.querySelectorAll('.gbl-remove-listings').forEach(node => { node.disabled = true; });
                message.className = 'gbl-removal-status'; message.textContent = 'Requesting removal…';
                uncertain = true;
                const response = await fetch(settings.ajaxUrl, { method: 'POST', credentials: 'same-origin',
                    body: new URLSearchParams({ action: 'gffc_gunbroker_rule_remove', _ajax_nonce: settings.nonce,
                        rule_index: String(index), rules: JSON.stringify(rules),
                        account: JSON.stringify({ username: gb.username ?? null, environment: gb.environment ?? null }) }) });
                let payload;
                try { payload = JSON.parse(await response.text()); }
                catch (_) { throw new Error('The website returned an unreadable response. Check Cockpit Logs before trying again; the job may already be queued.'); }
                if (!response.ok || !payload || payload.success !== true) {
                    uncertain = !(payload && payload.success === false && response.status >= 400 && response.status < 500 &&
                        !(payload.data && payload.data.outcome_unknown));
                    throw new Error(payload && payload.data && typeof payload.data.message === 'string' ? payload.data.message :
                        'Could not confirm the removal request. Check Cockpit Logs before trying again.');
                }
                if (!payload.data || typeof payload.data.job_id !== 'string' || !payload.data.job_id) {
                    throw new Error('The website did not confirm a removal job. Check Cockpit Logs before trying again.');
                }
                removalQueued = true;
                message.className = 'gbl-removal-status gbl-success';
                message.textContent = 'Removal queued for “' + name + '”. Check Cockpit Logs for completion. The rule stays active; eligible products can relist on the next sync.';
            } catch (error) {
                removalQueued = uncertain;
                message.className = 'gbl-removal-status gbl-error';
                message.textContent = uncertain ? (error.message || 'Request failed.') + ' Reopen this panel only after checking Logs.' : error.message;
            } finally {
                removalPending = false;
                root.querySelectorAll('.gbl-remove-listings').forEach(node => { node.disabled = removalQueued; });
                if (!message.isConnected) { status.className = message.className; status.textContent = message.textContent; }
            }
        }
        function button(parent, text, action, className) {
            const node = add(parent, 'button', text, className); node.type = 'button'; node.addEventListener('click', action); return node;
        }
        function iconButton(parent, label, icon, action, className = '') {
            const node = button(parent, '', event => { event.preventDefault(); event.stopPropagation(); action(event); }, 'gbl-icon-button ' + className);
            node.setAttribute('aria-label', label); node.title = label;
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('focusable', 'false');
            const path = document.createElementNS(svg.namespaceURI, 'path');
            path.setAttribute('d', {
                grip: 'M4 6h16M4 12h16M4 18h16',
                edit: 'm14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14v6Z',
                unlist: 'M9 12h6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
                remove: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5',
            }[icon]);
            svg.append(path); node.append(svg); return node;
        }
        function moveRule(rule, destination, focusLabel = 'Reorder rule') {
            const current = state.rules.indexOf(rule);
            if (current < 0 || destination < 0 || destination >= state.rules.length || current === destination) return;
            const previous = state.rules.slice();
            state.rules.splice(current, 1); state.rules.splice(destination, 0, rule);
            try { if (sharedMappings) commitSharedRules(); }
            catch (error) {
                state.rules = previous; render(); dirty();
                status.className = 'gbl-status gbl-error'; status.textContent = error.message; return;
            }
            render(); dirty();
            const card = list.children[destination];
            const focus = card.querySelector('[aria-label="' + focusLabel + '"]');
            (focus && !focus.disabled ? focus : card.querySelector('.gbl-rule-grip'))?.focus({ preventScroll: true });
        }
        function reorderHandle(parent, rule) {
            const handle = iconButton(parent, 'Reorder rule', 'grip', () => {}, 'gbl-rule-grip');
            handle.title = 'Drag to reorder, or use the arrow keys';
            handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
            handle.disabled = state.rules.length < 2;
            let drag = null;
            const clear = () => {
                list.querySelectorAll('.gbl-dragging, .gbl-drop-before, .gbl-drop-after').forEach(node =>
                    node.classList.remove('gbl-dragging', 'gbl-drop-before', 'gbl-drop-after'));
            };
            handle.addEventListener('pointerdown', event => {
                if (event.button !== 0 || handle.disabled) return;
                event.preventDefault(); event.stopPropagation(); handle.focus();
                drag = { id: event.pointerId, startY: event.clientY, destination: state.rules.indexOf(rule), moved: false };
                handle.setPointerCapture(event.pointerId);
            });
            handle.addEventListener('pointermove', event => {
                if (!drag || event.pointerId !== drag.id || (!drag.moved && Math.abs(event.clientY - drag.startY) < 5)) return;
                drag.moved = true; clear();
                const current = handle.closest('.gbl-rule'); current.classList.add('gbl-dragging');
                const others = [...list.children].filter(card => card !== current && !card.hidden);
                drag.destination = others.filter(card => { const rect = card.getBoundingClientRect(); return event.clientY > rect.top + rect.height / 2; }).length;
                if (drag.destination !== state.rules.indexOf(rule)) {
                    (others[drag.destination] || others.at(-1))?.classList.add(others[drag.destination] ? 'gbl-drop-before' : 'gbl-drop-after');
                }
            });
            const finish = event => {
                if (!drag || event.pointerId !== drag.id) return;
                const pending = drag; drag = null; clear();
                if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
                if (event.type === 'pointerup' && pending.moved) moveRule(rule, pending.destination);
            };
            handle.addEventListener('pointerup', finish);
            handle.addEventListener('pointercancel', finish);
            handle.addEventListener('lostpointercapture', finish);
            handle.addEventListener('keydown', event => {
                if (event.key === 'Escape' && drag) {
                    event.preventDefault(); event.stopPropagation(); finish({ type: 'pointercancel', pointerId: drag.id }); return;
                }
                if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                event.preventDefault(); event.stopPropagation();
                moveRule(rule, state.rules.indexOf(rule) + (event.key === 'ArrowUp' ? -1 : 1));
            });
        }
        function field(parent, text, value, type, change) {
            const id = 'gbl-field-' + (++nextId);
            const label = add(parent, 'label', text); label.htmlFor = id;
            const input = add(parent, type === 'select' ? 'select' : 'input'); input.id = id;
            if (type !== 'select') input.type = type;
            if (type !== 'select') input.value = value === undefined || value === null ? '' : value;
            input.addEventListener(type === 'select' ? 'change' : 'input', () => change(input.value));
            return input;
        }
        function select(parent, text, value, choices, change) {
            const node = field(parent, text, value, 'select', change);
            choices.forEach(([key, label]) => { const opt = add(node, 'option', label); opt.value = key; });
            node.value = value === undefined || value === null ? '' : String(value); return node;
        }
        function ruleTools(parent, rule, index, compact = false, removalStatus = null) {
            const control = (label, icon, action, className) => compact ? iconButton(parent, label, icon, action, className) : button(parent, label, action, className);
            if (!compact) {
                control('Move up', 'up', () => moveRule(rule, state.rules.indexOf(rule) - 1, 'Move up')).disabled = index === 0;
                control('Move down', 'down', () => moveRule(rule, state.rules.indexOf(rule) + 1, 'Move down')).disabled = index === state.rules.length - 1;
            }
            if (compact) {
                control('Edit rule', 'edit', () => editRule(rule));
                const unlist = control('Unlist products', 'unlist', () => removeRuleListings(state.rules.indexOf(rule), removalStatus), 'gbl-rule-unlist gbl-remove-listings');
                unlist.disabled = removalPending || removalQueued;
            }
            control('Remove rule', 'remove', () => {
                const name = String(rule.name || '').trim() || 'Product rule ' + (state.rules.indexOf(rule) + 1);
                const removalHint = sharedMappings ? 'Save Changes on the configuration page to save this removal.' : 'Apply Rules and Save Changes to save this removal.';
                if (!window.confirm('Remove rule “' + name + '”?\n\n' + removalHint)) return;
                const previous = state.rules.slice();
                state.rules.splice(index, 1);
                try { if (sharedMappings) commitSharedRules(); }
                catch (error) {
                    state.rules = previous; render(); dirty();
                    status.className = 'gbl-status gbl-error'; status.textContent = error.message; return;
                }
                manualSkuDrafts.delete(rule); ruleChecks.delete(rule); mappingDraftOwners.delete(rule);
                if (sharedMappings && !mappingDraftOwners.size && state.rules.every(item =>
                    completedRules.has(item) && JSON.stringify(buildRules([item], true)) ===
                    JSON.stringify(buildRules([completedRules.get(item)], true)) && !manualSkuDrafts.get(item)?.trim())) {
                    state.category_mappings = copy(appliedMappings);
                }
                if (openRule === rule) openRule = null;
                render(); dirty();
            }, 'gbl-remove');
        }
        function render() {
            list.replaceChildren();
            summaries.clear(); categoryViews.clear(); ruleFields.clear();
            if (!state.rules.length) add(list, 'p', 'No rules yet. Add a rule to choose products and their listing settings.', 'gbl-empty');
            state.rules.forEach((rule, index) => {
                const card = add(list, 'section', null, 'gbl-rule'); card.setAttribute('aria-label', 'Local product rule ' + (index + 1));
                if (sharedMappings && rule !== openRule) {
                    card.hidden = Boolean(openRule);
                    card.classList.add('gbl-rule-card');
                    const header = add(card, 'div', null, 'gbl-rule-card-heading');
                    reorderHandle(header, rule);
                    const title = add(header, 'span', null, 'gbl-rule-title');
                    const name = add(title, 'strong'), description = add(title, 'span', null, 'gbl-muted gbl-rule-description');
                    const badge = add(header, 'span', null, 'gbl-badge');
                    summaries.set(rule, { name, description, badge, index });
                    const controls = add(header, 'span', null, 'gbl-rule-card-icons');
                    controls.setAttribute('role', 'group'); controls.setAttribute('aria-label', 'Rule actions');
                    const removalStatus = add(card, 'p', removalQueued ? 'A removal request was submitted. Check Cockpit Logs before requesting another removal.' : '', 'gbl-removal-status');
                    removalStatus.setAttribute('role', 'status');
                    ruleTools(controls, rule, index, true, removalStatus);
                    return;
                }
                card.classList.toggle('gbl-rule-editing', sharedMappings);
                const disclosure = add(card, 'details', null, 'gbl-rule-details'); disclosure.open = rule === openRule;
                const header = add(disclosure, 'summary', null, 'gbl-rule-summary');
                header.hidden = sharedMappings;
                add(header, 'span', String(index + 1), 'gbl-rule-number');
                const title = add(header, 'span', null, 'gbl-rule-title');
                const name = add(title, 'strong'); const description = add(title, 'span', null, 'gbl-muted');
                const badge = add(header, 'span', null, 'gbl-badge');
                summaries.set(rule, { name, description, badge, index });
                const editor = add(disclosure, 'div', null, 'gbl-rule-body');
                disclosure.addEventListener('toggle', () => {
                    if (sharedMappings) return;
                    if (!disclosure.isConnected || !disclosure.open) return;
                    openRule = rule;
                    list.querySelectorAll('.gbl-rule-details').forEach(other => { if (other !== disclosure) other.open = false; });
                    // Resolve saved category names as soon as a rule is opened.
                    // Loading state and failures are shown beside the saved ID.
                    loadCategories().catch(() => {});
                });
                const ruleField = (parent, key, text, value, type, change) => trackRuleField(rule, key, field(parent, text, value, type, change));
                const ruleSelect = (parent, key, text, value, choices, change) => trackRuleField(rule, key, select(parent, text, value, choices, change));
                const ruleName = add(editor, 'div', null, 'gbl-rule-name-field');
                field(ruleName, 'Rule name (optional)', rule.name, 'text', value => { rule.name = value; dirty(); });
                if (!sharedMappings) {
                    const categoryStep = add(editor, 'fieldset', null, 'gbl-step'); add(categoryStep, 'legend', '1. Choose GunBroker category');
                    add(categoryStep, 'p', 'All products matched by this rule will use this GunBroker category. Use a separate rule for a different category.', 'gbl-muted');
                    categoryPicker(categoryStep, rule);
                }
                const products = add(editor, 'fieldset', null, 'gbl-step gbl-products-step'); add(products, 'legend', sharedMappings ? 'Select by' : '2. Choose products');
                add(products, 'p', 'Tags and categories must both match when selected. Individual products are also included.', 'gbl-selection-intro');
                selectionMethod(products, rule, 'tags', 'Site Product Tags',
                    'Match any selected tag.', 'Search site product tags', 'tags');
                selectionMethod(products, rule, 'categories', 'Site Categories',
                    'Match any selected category.', 'Search site categories', 'categories');
                selectionMethod(products, rule, 'skus', 'Site Products / SKUs',
                    'Search for specific products or enter exact SKUs.', 'Search site products by name or SKU', 'products');
                const listing = add(editor, 'fieldset', null, 'gbl-step gbl-listing-step'); add(listing, 'legend', sharedMappings ? 'Listing details' : '3. Listing details');
                const listingType = add(listing, 'div', null, 'gbl-listing-type');
                const listingLabel = add(listingType, 'span', 'Listing type', 'gbl-field-label');
                const listingName = 'gbl-listing-type-' + (++nextId);
                listingLabel.id = listingName + '-label';
                const listingTypes = add(listingType, 'div', null, 'gbl-choice-options');
                listingTypes.setAttribute('role', 'radiogroup'); listingTypes.setAttribute('aria-labelledby', listingLabel.id);
                const listingChoices = [];
                [['fixed_price', 'Fixed price', 'Use site price, plus fees if enabled.'],
                    ['auction', 'Auction', 'Let buyers bid on your products.']].forEach(([value, title, description]) => {
                    const choice = add(listingTypes, 'label', null, 'gbl-choice-card');
                    const radio = add(choice, 'input'); radio.type = 'radio'; radio.name = listingName;
                    radio.value = value; radio.checked = (rule.listing_type || 'fixed_price') === value;
                    const text = add(choice, 'span');
                    const heading = add(text, 'strong', title); heading.id = listingName + '-' + value;
                    radio.setAttribute('aria-labelledby', heading.id);
                    add(text, 'small', description);
                    listingChoices.push({ choice, radio });
                    radio.addEventListener('change', () => {
                        if (radio.checked) { rule.listing_type = value; renderAuction(); dirty(); }
                    });
                });
                trackRuleField(rule, 'listing_type', listingTypes, listingType);
                const auctionFields = add(listing, 'div');
                function renderAuction() {
                    listingChoices.forEach(({ choice, radio }) => choice.classList.toggle('is-selected', radio.checked));
                    auctionFields.replaceChildren();
                    if (rule.listing_type !== 'auction') return;
                    add(auctionFields, 'p', 'One unit per product is removed from available site stock before listing. Sold units are not deducted again; unsold units are returned. Active auctions keep their original terms. Turning off local listings requests an early end; stock is returned only after an unsold ending is confirmed.', 'gbl-muted');
                    const prices = add(auctionFields, 'div', null, 'gbl-grid');
                    [['starting_bid', 'Starting bid (USD)', '0.01'], ['reserve_price', 'Reserve price (optional)', '0'], ['buy_now_price', 'Buy Now price (optional)', '0']].forEach(([key, label, minimum]) => {
                        const input = ruleField(add(prices, 'div'), key, label, rule[key], 'number', value => { rule[key] = value; dirty(); });
                        input.min = minimum; input.step = '0.01'; input.inputMode = 'decimal'; input.placeholder = key === 'starting_bid' ? 'Enter starting bid' : 'None';
                    });
                    ruleSelect(add(prices, 'div'), 'auction_duration', 'Auction duration', rule.auction_duration === undefined ? 7 : rule.auction_duration,
                        [1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map(days => [String(days), days + (days === 1 ? ' day' : ' days')]), value => { rule.auction_duration = value; dirty(); });
                    add(auctionFields, 'p', 'These amounts apply to every product matched by this rule. Blank optional prices mean none. Reserve requires 4–14 days; Buy Now must cover the starting bid and reserve. Auction amounts are used exactly as entered. GunBroker fee adjustments apply only to fixed-price listings.', 'gbl-muted');
                }
                renderAuction();
                const grid = add(listing, 'div', null, 'gbl-grid');
                ruleSelect(add(grid, 'div'), 'condition', 'Condition', rule.condition, [['', 'Choose condition'], ['1', 'Factory new'], ['2', 'New old stock'], ['3', 'Used']], value => { rule.condition = value; dirty(); });
                ruleSelect(add(grid, 'div'), 'ffl_required', 'FFL required', typeof rule.ffl_required === 'boolean' ? String(rule.ffl_required) : '',
                    [['', 'Choose requirement'], ['true', 'Yes'], ['false', 'No']], value => { rule.ffl_required = value === '' ? null : value === 'true'; dirty(); });
                const shippingStep = add(editor, 'fieldset', null, 'gbl-step gbl-shipping-step'); add(shippingStep, 'legend', sharedMappings ? 'Shipping' : '4. Shipping');
                add(shippingStep, 'p', 'Use a GunBroker profile or set a flat shipping charge.', 'gbl-muted');
                const shipping = add(shippingStep, 'div', null, 'gbl-shipping-options gbl-choice-options');
                shipping.setAttribute('role', 'radiogroup'); shipping.setAttribute('aria-label', 'Shipping method');
                const shippingName = 'gbl-shipping-' + (++nextId);
                const shippingChoices = [];
                [['profile', 'Shipping profile', 'Use your GunBroker shipping rates.'],
                    ['flat', 'Flat shipping cost', 'Set a fixed amount or free shipping.']].forEach(([value, title, description]) => {
                    const choice = add(shipping, 'label', null, 'gbl-shipping-choice gbl-choice-card');
                    const radio = add(choice, 'input'); radio.type = 'radio'; radio.name = shippingName;
                    radio.value = value; radio.checked = rule.shipping_mode === value;
                    const text = add(choice, 'span');
                    const heading = add(text, 'strong', title); heading.id = shippingName + '-' + value;
                    radio.setAttribute('aria-labelledby', heading.id);
                    add(text, 'small', description);
                    shippingChoices.push({ choice, radio });
                    radio.addEventListener('change', () => {
                        if (radio.checked) { rule.shipping_mode = value; renderShipping(); dirty(); }
                    });
                });
                trackRuleField(rule, 'shipping_mode', shipping, shippingStep);
                const amount = add(shippingStep, 'div', null, 'gbl-shipping-fields');
                const tools = add(editor, 'div', null, 'gbl-actions gbl-rule-tools');
                ruleTools(tools, rule, index);
                if (!sharedMappings) {
                    const removal = add(editor, 'fieldset', null, 'gbl-step gbl-rule-removal');
                    add(removal, 'legend', 'Current GunBroker listings');
                    const removalHelp = add(removal, 'div');
                    add(removalHelp, 'p', 'Remove only listings matching this saved rule’s current tags, categories, or SKUs. Earlier matching rules take priority. Apply Rules and Save Changes first if you edited any rules.', 'gbl-muted');
                    add(removalHelp, 'p', 'The rule stays active. Eligible products can be listed again on the next sync.', 'gbl-muted');
                    const removeListings = button(add(removal, 'p'), 'Delete all GunBroker listings for this rule', () => removeRuleListings(index, removalStatus), 'gbl-remove gbl-remove-listings');
                    removeListings.disabled = removalPending || removalQueued;
                    const removalStatus = add(removal, 'p', removalQueued ? 'A removal request was submitted. Check Cockpit Logs before requesting another removal.' : '', 'gbl-removal-status'); removalStatus.setAttribute('role', 'status');
                }
                function renderShipping() {
                    shippingChoices.forEach(({ choice, radio }) => choice.classList.toggle('is-selected', radio.checked));
                    amount.replaceChildren();
                    if (rule.shipping_mode === 'profile') {
                        const profiles = config.targets.gunbroker.shipping_profiles || {};
                        const choices = Object.entries(profiles).filter(([, profile]) => profile && Number(profile.profile_id) > 0);
                        const selected = choices.some(([, profile]) => String(profile.profile_id) === String(rule.shipping_profile_id));
                        if (choices.length) select(amount, 'Saved shipping profile', selected ? rule.shipping_profile_id : '',
                            [['', 'Enter a profile ID'], ...choices.map(([name, profile]) => [String(profile.profile_id), name + ' (#' + profile.profile_id + ')'])], value => {
                                manual.hidden = Boolean(value);
                                if (value) { rule.shipping_profile_id = value; input.value = value; dirty(); }
                                else input.focus();
                            });
                        const manual = add(amount, 'div', null, 'gbl-profile-id'); manual.hidden = selected;
                        const input = ruleField(manual, 'shipping_profile_id', 'Shipping profile ID', rule.shipping_profile_id, 'number', value => { rule.shipping_profile_id = value; dirty(); });
                        input.min = '1'; input.step = '1'; input.placeholder = 'e.g. 12345'; input.inputMode = 'numeric';
                        add(manual, 'p', 'Enter the profile ID from your GunBroker account.', 'gbl-muted');
                    } else if (rule.shipping_mode === 'flat') {
                        const money = add(amount, 'div', null, 'gbl-shipping-cost');
                        const input = field(money, 'Shipping cost (USD)', rule.shipping_cost, 'number', value => { rule.shipping_cost = value; dirty(); });
                        input.min = '0'; input.step = '0.01'; input.inputMode = 'decimal'; input.placeholder = '0.00';
                        const entry = add(money, 'div', null, 'gbl-money-input');
                        add(entry, 'span', '$').setAttribute('aria-hidden', 'true'); entry.append(input);
                        trackRuleField(rule, 'shipping_cost', input, money);
                        add(amount, 'p', 'Enter 0.00 for free shipping.', 'gbl-muted');
                    } else add(amount, 'p', 'Choose a shipping option above.', 'gbl-muted');
                }
                renderShipping();
                markRuleErrors(rule);
            });
            updateSummaries();
            if (sharedMappings) { renderMappings(); showWizardStep(wizardStep, false); }
        }
        function updateSummaries() {
            if (wizard) {
                root.dataset.setupRuleCount = String(state.rules.length);
                ruleBadge.textContent = state.rules.length + (state.rules.length === 1 ? ' rule' : ' rules');
                ruleBadge.title = 'Product rules in this setup';
            }
            summaries.forEach(({ name, description, badge, index }, rule) => {
                name.textContent = String(rule.name || '').trim() || 'Product rule ' + (index + 1);
                const parts = [['skus', 'SKU', 'SKUs'], ['tags', 'tag', 'tags'], ['categories', 'category', 'categories']]
                    .filter(([key]) => rule[key].length).map(([key, singular, plural]) => rule[key].length + ' ' + (rule[key].length === 1 ? singular : plural));
                const category = categoryData && categoryData.find(item => item.id === Number(rule.category_id));
                if (category) parts.push(category.name);
                if (rule.listing_type === 'auction') parts.push('Auction · ' + (rule.auction_duration || 7) + ' days');
                if (rule.shipping_mode === 'flat' && String(rule.shipping_cost).trim() !== '') parts.push(Number(rule.shipping_cost) === 0 ? 'Free shipping' : '$' + Number(rule.shipping_cost).toFixed(2) + ' shipping');
                description.textContent = parts.join(' · ') || 'Choose products and listing settings';
                const complete = !buildRules([rule], sharedMappings).errors.length &&
                    (sharedMappings || !categoryData || Boolean(category));
                if (wizard) {
                    const check = ruleChecks.get(rule), checked = check && check.selection === selectionSignature([rule]);
                    const categoryIssues = checked && checkMappings(check.products, check.categories).length;
                    badge.textContent = checked && !check.products.length ? 'No eligible products' :
                        categoryIssues ? 'Needs categories' : complete ? '' : 'Needs setup';
                } else {
                    badge.textContent = complete ? '' : 'Needs setup';
                }
                badge.hidden = !badge.textContent;
            });
        }
        function loadCategories() {
            if (categoryData) return Promise.resolve(categoryData);
            if (categoryRequest) return categoryRequest;
            categoryLoadFailed = false;
            categoryRequest = (async () => {
                const url = new URL(settings.ajaxUrl, window.location.href);
                Object.entries({ action: 'gffc_gunbroker_local_options', _ajax_nonce: settings.nonce,
                    kind: 'gunbroker_categories' }).forEach(([key, value]) => url.searchParams.set(key, value));
                const response = await fetch(url, { credentials: 'same-origin' });
                const payload = await response.json();
                if (!response.ok || !payload.success || !payload.data || !Array.isArray(payload.data.categories)) {
                    throw new Error(payload.data && payload.data.message || 'Could not load GunBroker categories. Try again.');
                }
                categoryData = assignableCategories(payload.data.categories);
                if (!categoryData.length) { categoryData = null; throw new Error('No assignable categories available. Try again.'); }
                knownCategories = categoryData;
                return categoryData;
            })().catch(error => {
                categoryLoadFailed = true;
                throw error;
            }).finally(() => {
                categoryRequest = null;
                categoryViews.forEach(paint => paint()); updateSummaries();
            });
            categoryViews.forEach(paint => paint());
            return categoryRequest;
        }
        function categoryPicker(parent, rule, { compact = false, recommendations = [], onSelect = () => {} } = {}) {
            const recommendedIds = new Set(recommendations.map(category => category.id));
            const wrap = add(parent, 'div', null, 'gbl-category' + (compact ? ' gbl-category-compact' : ''));
            add(wrap, 'span', 'GunBroker category', 'gbl-field-label');
            const selected = compact ? wrap : add(wrap, 'div', null, 'gbl-category-selected');
            const edit = compact ? button(selected, '', openPicker, 'gbl-category-select') : null;
            const selectedText = add(edit || selected, compact ? 'span' : 'div', null, 'gbl-category-value');
            selectedText.setAttribute('aria-live', 'polite');
            const trigger = edit || button(selected, '', openPicker);
            if (compact) {
                selectedText.id = 'gbl-category-value-' + (++nextId);
                trigger.setAttribute('aria-describedby', selectedText.id);
            }
            function openPicker() { panel.hidden = false; trigger.setAttribute('aria-expanded', 'true'); input.focus(); search(); }
            function closePicker() { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
            const panel = add(wrap, 'div', null, 'gbl-category-panel'); panel.hidden = true;
            panel.id = 'gbl-category-panel-' + (++nextId);
            trigger.setAttribute('aria-controls', panel.id); trigger.setAttribute('aria-expanded', 'false');
            const input = field(panel, 'Search GunBroker categories', '', 'search', () => search());
            input.placeholder = 'Search name, category path, or ID'; input.autocomplete = 'off';
            if (!compact) add(panel, 'p', 'Expand parent categories to browse. Only assignable categories with no children can be selected.', 'gbl-muted');
            const results = add(panel, 'div', null, 'gbl-results'); results.setAttribute('aria-live', 'polite');
            const message = add(panel, 'p', '', 'gbl-muted');
            const actions = add(panel, 'div', null, 'gbl-actions gbl-category-actions');
            const retry = button(actions, 'Retry categories', () => search()); retry.hidden = true;
            const close = button(actions, compact ? 'Close' : 'Close category picker', closePicker, 'gbl-link');
            close.setAttribute('aria-label', 'Close category picker');
            let generation = 0;
            const expanded = new Set();
            input.addEventListener('keydown', event => {
                if (event.key === 'Escape') { event.preventDefault(); closePicker(); }
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    const first = [...results.querySelectorAll('summary, button')].find(node => node.getClientRects().length);
                    if (first) first.focus();
                }
                if (event.key === 'Enter') { event.preventDefault(); search(); }
            });
            function paint() {
                selectedText.replaceChildren();
                const category = categoryData && categoryData.find(item => item.id === Number(rule.category_id));
                const title = compact ? add(selectedText, 'span', null, 'gbl-category-title') : selectedText;
                add(title, 'strong', category ? category.name : rule.category_id ? 'Category #' + rule.category_id : compact ? 'Select GunBroker category' : 'Choose a category');
                if (category && recommendedIds.has(category.id)) add(title, 'span', 'Recommended', 'gbl-recommended');
                if (category) {
                    const context = compact ? categoryParts(category).slice(0, -1).join(' › ') : category.path + ' · #' + category.id;
                    if (context) add(selectedText, 'small', context, 'gbl-muted');
                }
                else if (rule.category_id && categoryData) add(selectedText, 'small', 'This saved ID is not in the assignable list. Choose a replacement.', 'gbl-error');
                else if (categoryRequest) add(selectedText, 'small', 'Loading GunBroker categories…', 'gbl-muted');
                else if (categoryLoadFailed) add(selectedText, 'small',
                    'Category names could not be loaded. ' + (rule.category_id ? 'Edit category' : 'Select category') + ' to retry.', 'gbl-error');
                else if (!compact) add(selectedText, 'small', 'Select an assignable GunBroker category by name.', 'gbl-muted');
                if (!compact) trigger.textContent = rule.category_id ? 'Edit category' : 'Select category';
                trigger.setAttribute('aria-label', rule.category_id ? 'Edit category' : 'Select category');
                trigger.title = category ? category.path + ' · #' + category.id : 'Select GunBroker category';
            }
            async function search() {
                const serial = ++generation;
                retry.hidden = true; results.replaceChildren(); message.textContent = 'Loading categories…';
                try {
                    const rows = await loadCategories();
                    if (serial !== generation || !wrap.isConnected) return;
                    const terms = input.value.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
                    const matches = rows.filter(item => terms.every(term => (item.path + ' ' + item.name + ' ' + item.id).toLocaleLowerCase().includes(term)));
                    const tree = categoryTree(matches);
                    const selectedCategory = rows.find(item => item.id === Number(rule.category_id));
                    function renderTree(parent, node) {
                        const list = add(parent, 'ul', null, 'gbl-category-tree');
                        [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name)).forEach(child => {
                            const entry = add(list, 'li');
                            if (child.children.size) {
                                const branch = add(entry, 'details', null, 'gbl-category-branch');
                                branch.open = terms.length > 0 || expanded.has(child.path) ||
                                    Boolean(selectedCategory && selectedCategory.path.startsWith(child.path + ' > '));
                                const summary = add(branch, 'summary', child.name);
                                summary.setAttribute('aria-label', 'Browse ' + child.path);
                                branch.addEventListener('toggle', () => {
                                    if (!terms.length) {
                                        if (branch.open) expanded.add(child.path); else expanded.delete(child.path);
                                    }
                                });
                                renderTree(branch, child);
                            } else child.categories.forEach(item => {
                                const choice = button(entry, '', () => {
                                    delete rule.ignored; rule.category_id = item.id; input.value = ''; paint(); onSelect(); dirty(); closePicker();
                                });
                                const title = add(choice, 'span', null, 'gbl-category-title');
                                add(title, 'strong', item.name);
                                if (recommendedIds.has(item.id)) {
                                    const badge = add(title, 'span', 'Recommended', 'gbl-recommended');
                                    badge.id = 'gbl-recommended-' + (++nextId);
                                    choice.setAttribute('aria-describedby', badge.id);
                                }
                                add(choice, 'small', '#' + item.id);
                                choice.setAttribute('aria-label', item.path + ' (#' + item.id + ')');
                                choice.setAttribute('aria-pressed', String(item.id === Number(rule.category_id)));
                            });
                        });
                    }
                    renderTree(results, tree);
                    message.textContent = !matches.length ? 'No assignable categories match your search.' :
                        matches.length + ' assignable categories';
                } catch (error) {
                    if (serial !== generation || !wrap.isConnected) return;
                    message.textContent = error.message; retry.hidden = false;
                }
            }
            categoryViews.add(paint); paint();
        }
        function loadSiteCategories() {
            if (siteCategoryData) return Promise.resolve(siteCategoryData);
            if (siteCategoryRequest) return siteCategoryRequest;
            siteCategoryRequest = (async () => {
                const url = new URL(settings.ajaxUrl, window.location.href);
                Object.entries({ action: 'gffc_gunbroker_local_options', _ajax_nonce: settings.nonce,
                    kind: 'categories', tree: '1' }).forEach(([key, value]) => url.searchParams.set(key, value));
                const response = await fetch(url, { credentials: 'same-origin' });
                const payload = await response.json();
                if (!response.ok || !payload.success || !Array.isArray(payload.data?.results)) {
                    throw new Error(payload.data?.message || 'Could not load website categories. Try again.');
                }
                const rows = payload.data.results, index = new Map();
                for (const row of rows) {
                    if (typeof row.value !== 'string' || !integer(row.value, 1) || index.has(row.value) ||
                        typeof row.label !== 'string' || typeof row.path !== 'string' ||
                        typeof row.parent_id !== 'string' || !integer(row.parent_id, 0) ||
                        typeof row.is_leaf !== 'boolean' || !Array.isArray(row.ancestor_ids)) {
                        throw new Error('Invalid website category tree. Refresh and try again.');
                    }
                    index.set(row.value, row);
                }
                for (const row of rows) {
                    const ancestors = [], seen = new Set([row.value]);
                    let parent = row.parent_id;
                    while (parent !== '0') {
                        if (!index.has(parent) || seen.has(parent)) throw new Error('Incomplete website category tree. Refresh and try again.');
                        seen.add(parent); ancestors.unshift(parent); parent = index.get(parent).parent_id;
                    }
                    if (JSON.stringify(ancestors) !== JSON.stringify(row.ancestor_ids)) throw new Error('Invalid website category path. Refresh and try again.');
                }
                siteCategoryData = rows;
                return rows;
            })().finally(() => { siteCategoryRequest = null; });
            return siteCategoryRequest;
        }
        function selectionMethod(parent, rule, key, title, description, fieldLabel, kind) {
            const method = add(parent, 'details', null, 'gbl-selection-method');
            method.open = rule[key].length > 0;
            const summary = add(method, 'summary');
            const heading = add(summary, 'span', null, 'gbl-selection-heading');
            add(heading, 'strong', title);
            add(heading, 'small', description);
            const count = add(summary, 'span', '', 'gbl-selection-count');
            const panel = add(method, 'div', null, 'gbl-selection-panel');
            picker(panel, rule, key, fieldLabel, kind, () => {
                count.textContent = rule[key].length ? rule[key].length + ' selected' : '';
                count.hidden = !rule[key].length;
            });
        }
        function picker(parent, rule, key, title, kind, selectionChanged) {
            const wrap = add(parent, 'div', null, 'gbl-selector');
            const labels = labelCache[kind] || (labelCache[kind] = new Map());
            const input = field(wrap, title, '', 'search', () => { clearTimeout(timer); timer = setTimeout(() => search(1), 250); });
            input.placeholder = kind === 'products' ? 'Name or SKU (2+ characters)' :
                kind === 'tags' ? 'Search tags' : 'Search categories';
            input.autocomplete = 'off';
            const searchControls = add(wrap, 'div', null, 'gbl-search-controls'); searchControls.append(input);
            if (kind === 'products') add(wrap, 'p', 'Local products only. Distributor-managed products are hidden.', 'gbl-muted');
            const resultsLabel = add(wrap, 'small', 'Results', 'gbl-selector-caption'); resultsLabel.hidden = true;
            const results = add(wrap, 'div', null, 'gbl-results'); results.setAttribute('aria-live', 'polite');
            if (kind === 'categories') results.classList.add('gbl-site-categories');
            const choices = new Map(), categoryExpansion = new Map();
            let timer, generation = 0, page = 1;
            const browse = button(searchControls, kind === 'products' ? 'Search' : 'Browse', () => { clearTimeout(timer); search(1); });
            browse.setAttribute('aria-label', kind === 'products' ? 'Search products' : 'Browse ' + kind);
            const more = button(wrap, 'Load more', () => search(page + 1)); more.hidden = true;
            const selected = add(wrap, 'div', null, 'gbl-selections');
            add(selected, 'small', 'Selected', 'gbl-selector-caption');
            const chips = add(selected, 'div', null, 'gbl-chips');
            input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); clearTimeout(timer); search(1); } });
            if (kind === 'categories') input.addEventListener('keydown', event => {
                if (event.key !== 'ArrowDown') return;
                const first = [...results.querySelectorAll('summary, button')].find(node => node.getClientRects().length);
                if (first) { event.preventDefault(); first.focus(); }
            });
            if (kind === 'products') {
                const manual = add(wrap, 'details'); add(manual, 'summary', 'Enter exact SKUs instead');
                const textId = 'gbl-skus-' + (++nextId);
                const label = add(manual, 'label', 'One SKU per line'); label.htmlFor = textId;
                const textarea = add(manual, 'textarea', null, 'gbl-manual-skus'); textarea.id = textId; textarea.rows = 2;
                textarea.value = manualSkuDrafts.get(rule) || '';
                textarea.addEventListener('input', () => { manualSkuDrafts.set(rule, textarea.value); dirty(); });
                button(manual, 'Add SKUs', () => { rule[key] = unique([...rule[key], ...textarea.value.split(/\r?\n/)]); textarea.value = ''; manualSkuDrafts.delete(rule); paintChips(); dirty(); });
            }
            function paintChips() {
                chips.replaceChildren();
                selected.hidden = !rule[key].length;
                rule[key].forEach(value => {
                    const chip = add(chips, 'span', null, 'gbl-chip'); add(chip, 'span', labels.get(value) || value);
                    const remove = button(chip, '×', () => { rule[key] = rule[key].filter(item => item !== value); paintChips(); dirty(); });
                    remove.setAttribute('aria-label', 'Remove ' + (labels.get(value) || value));
                });
                choices.forEach((choice, value) => choice.setAttribute('aria-pressed', String(rule[key].includes(value))));
                if (selectionChanged) selectionChanged();
            }
            function choice(parent, value, label, accessibleLabel = label) {
                const node = button(parent, '', () => {
                    rule[key] = rule[key].includes(value) ? rule[key].filter(item => item !== value) : unique([...rule[key], value]);
                    paintChips(); dirty();
                }, 'gbl-choice');
                add(node, 'span', null, 'gbl-choice-mark').setAttribute('aria-hidden', 'true');
                add(node, 'span', label, 'gbl-choice-text');
                node.setAttribute('aria-label', accessibleLabel);
                choices.set(value, node);
                return node;
            }
            function paintSiteCategories(rows) {
                results.replaceChildren(); choices.clear();
                const terms = input.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
                const visible = new Set(), selectedAncestors = new Set(), children = new Map();
                rows.forEach(row => {
                    labels.set(row.value, row.path);
                    if (rule[key].includes(row.value)) row.ancestor_ids.forEach(id => selectedAncestors.add(id));
                    const searchable = [row.path, row.value, ...row.ancestor_ids].join(' ').toLocaleLowerCase();
                    if (terms.every(term => searchable.includes(term))) {
                        visible.add(row.value); row.ancestor_ids.forEach(id => visible.add(id));
                    }
                });
                rows.filter(row => visible.has(row.value)).forEach(row => {
                    if (!children.has(row.parent_id)) children.set(row.parent_id, []);
                    children.get(row.parent_id).push(row);
                });
                function branch(parent, parentId) {
                    const list = add(parent, 'ul', null, 'gbl-category-tree');
                    (children.get(parentId) || []).sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value)).forEach(row => {
                        const entry = add(list, 'li');
                        if (!row.is_leaf || children.has(row.value)) {
                            const details = add(entry, 'details', null, 'gbl-category-branch');
                            details.open = terms.length > 0 || (categoryExpansion.has(row.value) ? categoryExpansion.get(row.value) : selectedAncestors.has(row.value));
                            const summary = add(details, 'summary', row.label);
                            summary.setAttribute('aria-label', 'Browse ' + row.path);
                            details.addEventListener('toggle', () => {
                                if (details.isConnected && !terms.length) categoryExpansion.set(row.value, details.open);
                            });
                            branch(details, row.value);
                        } else {
                            choice(entry, row.value, row.label, row.path);
                        }
                    });
                }
                if (visible.size) branch(results, '0');
                else add(results, 'p', 'No categories found.', 'gbl-muted');
                paintChips();
            }
            async function search(requestPage) {
                const serial = ++generation;
                browse.disabled = false;
                if (requestPage === 1) { results.replaceChildren(); choices.clear(); }
                resultsLabel.hidden = false;
                more.hidden = true;
                if (kind === 'products' && input.value.trim().length < 2) { add(results, 'p', 'Enter at least two characters.', 'gbl-muted'); return; }
                browse.disabled = true;
                try {
                    if (kind === 'categories') {
                        add(results, 'p', 'Loading categories…', 'gbl-muted');
                        const rows = await loadSiteCategories();
                        if (serial !== generation || !root.isConnected || !wrap.isConnected) return;
                        paintSiteCategories(rows); return;
                    }
                    const url = new URL(settings.ajaxUrl, window.location.href);
                    Object.entries({ action: 'gffc_gunbroker_local_options', _ajax_nonce: settings.nonce, kind, q: input.value.trim(), page: requestPage }).forEach(([name, value]) => url.searchParams.set(name, value));
                    const response = await fetch(url, { credentials: 'same-origin' });
                    const payload = await response.json();
                    if (!response.ok || !payload.success) throw new Error(payload.data && payload.data.message || 'Search failed. Try again.');
                    if (serial !== generation || !root.isConnected || !wrap.isConnected) return;
                    page = requestPage;
                    const items = payload.data.results.filter(item => kind !== 'products' || !item.disabled);
                    items.forEach(item => {
                        const value = String(item.value); labels.set(value, item.label);
                        const option = choice(results, value, item.label);
                        if (kind === 'products') add(option.querySelector('.gbl-choice-text'), 'small', item.reason || 'SKU: ' + item.sku + ' · Stock: ' + (item.stock === null ? 'untracked' : item.stock));
                    });
                    paintChips();
                    if (!items.length) add(results, 'p', kind === 'products' ? 'No eligible local products found. Distributor-managed products are hidden; local products need a SKU and tracked stock.' : 'No matches found.', 'gbl-muted');
                    more.hidden = !payload.data.more;
                } catch (error) {
                    if (serial === generation && wrap.isConnected) {
                        if (kind === 'categories') results.replaceChildren();
                        add(results, 'p', error.message, 'gbl-error');
                    }
                } finally { if (serial === generation) browse.disabled = false; }
            }
            paintChips();
            if (kind === 'categories' && rule[key].length) {
                loadSiteCategories().then(rows => {
                    if (!wrap.isConnected) return;
                    rows.forEach(row => labels.set(row.value, row.path)); paintChips();
                }).catch(() => {}); // Saved selections remain intact if the tree cannot load.
            } else if (kind !== 'products') {
                const ids = rule[key].filter(value => /^[1-9][0-9]*$/.test(value) && !labels.has(value));
                (async () => {
                    for (let offset = 0; offset < ids.length; offset += 100) {
                        try {
                            const url = new URL(settings.ajaxUrl, window.location.href);
                            Object.entries({ action: 'gffc_gunbroker_local_options', _ajax_nonce: settings.nonce, kind,
                                ids: ids.slice(offset, offset + 100).join(',') }).forEach(([name, value]) => url.searchParams.set(name, value));
                            const response = await fetch(url, { credentials: 'same-origin' });
                            const payload = await response.json();
                            if (!response.ok || !payload.success || !wrap.isConnected) return;
                            payload.data.results.forEach(item => labels.set(String(item.value), item.label));
                            paintChips();
                        } catch (_) { return; } // Retain the saved IDs if labels are unavailable.
                    }
                })();
            }
        }
        async function applyRules() {
            if (applying) return;
            const fail = (message, step) => {
                if (wizard && openRule && step !== undefined) showWizardStep(step);
                status.className = 'gbl-status gbl-error'; status.textContent = message;
            };
            const pending = pendingSkus();
            if (pending) {
                fail('Click Add SKUs to include the entered SKUs before applying your rules.', 0);
                for (let parent = pending.parentElement; parent && parent !== root; parent = parent.parentElement) {
                    if (parent.tagName === 'DETAILS') parent.open = true;
                }
                pending.focus(); return;
            }
            const result = ruleBuild();
            if (knownCategories) state.rules.forEach((rule, index) => {
                if (!knownCategories.some(item => item.id === Number(rule.category_id))) result.errors.push('Rule ' + (index + 1) + ': choose an assignable GunBroker category.');
            });
            if (result.errors.length) { fail(result.errors.join('\n')); return; }
            let latest;
            try { latest = currentConfig(); } catch (error) { fail(error.message); return; }
            const current = latest.targets.gunbroker.local_products;
            if (JSON.stringify(current && current.rules || []) !== rulesBaseline ||
                JSON.stringify(current && current.category_mappings) !== mappingsBaseline) {
                fail('Product rules changed elsewhere. Reopen this panel to load them.'); return;
            }
            if (sharedMappings && settingKeys.some(key => JSON.stringify(current && current[key]) !== settingsBaseline[key])) {
                fail('Listing settings changed elsewhere. Reopen this panel to load them.'); return;
            }
            if ((sharedMappings ? state.active : current && current.active) && !result.rules.length) {
                fail('Turn off Enable local listings before applying an empty rule list.'); return;
            }
            if (!current && !result.rules.length) {
                status.className = 'gbl-status'; status.textContent = 'No local rules configured. Your configuration is unchanged.'; return;
            }
            const next = { ...localDefaults(current), ...(sharedMappings ? build(state).value : { rules: result.rules }) };
            latest.targets.gunbroker.local_products = next;
            if (JSON.stringify(next) !== JSON.stringify(current)) options.setConfig(latest);
            rulesBaseline = JSON.stringify(result.rules);
            mappingsBaseline = JSON.stringify(next.category_mappings);
            appliedDraftRules = copy(state.rules);
            appliedMappings = copy(state.category_mappings || []);
            appliedSettings = Object.fromEntries(settingKeys.map(key => [key, state[key]]));
            draftBaseline = draftSignature();
            draftBadge.hidden = true;
            // Track defaults added here, but keep detecting unrelated external edits.
            settingKeys.forEach(key => {
                if (JSON.stringify(current && current[key]) === settingsBaseline[key]) settingsBaseline[key] = JSON.stringify(next[key]);
            });
            refreshEnable(next);
            status.className = 'gbl-status gbl-success';
            status.textContent = sharedMappings ? 'Rules applied. Close this dialog and click Save Changes.' :
                'Rules applied. One more step: close this dialog and click Save Changes to save them to your account.';
            if (sharedMappings) saveHint.hidden = true;
        }
        // Bootstrap routes Close, X, Escape, and programmatic hides through this event.
        const modal = root.closest('.modal');
        if (modal && window.jQuery) {
            let discardOnClose = false;
            window.jQuery(modal).off('.gffcLocalRules')
                .on('hide.bs.modal.gffcLocalRules', event => {
                    if (event.target !== modal || !root.isConnected) return;
                    discardOnClose = false;
                    if (!hasUnappliedRules()) return;
                    const prompt = sharedMappings ? 'Discard unfinished rule changes?\n\nChoose Cancel to keep editing, then Create or Update the rule. Completed rules and settings stay in your configuration until you Save Changes.' :
                        'Discard unapplied rule changes?\n\nChoose Cancel to keep editing, then click Apply Rules. After applying, close this dialog and click Save Changes.\n\nChoose OK to discard only the unapplied rule edits and close.';
                    if (!window.confirm(prompt)) {
                        event.preventDefault(); return;
                    }
                    discardOnClose = true;
                })
                .on('hidden.bs.modal.gffcLocalRules', event => {
                    if (event.target === modal && root.isConnected && discardOnClose) discardRuleDrafts();
                    discardOnClose = false;
                });
        }
        refreshEnable(existing);
        render();
        if (sharedMappings) root.addEventListener('toggle', () => {
            if (root.open && openRule && !applying && scannedSelection !== selectionSignature()) scanMappings();
        });
        return { state, build: () => build(state) };
    }
    function validateEditors() {
        const errors = [];
        for (const entry of editors) {
            if (!entry.root.isConnected) { editors.delete(entry); continue; }
            errors.push(...entry.validate());
        }
        return errors;
    }
    function hasUnappliedRules() {
        for (const entry of editors) {
            if (!entry.root.isConnected) { editors.delete(entry); continue; }
            if (entry.hasUnappliedRules()) return true;
        }
        return false;
    }
    return { mount, build, buildRules, buildOverrides, overridesDraft, draft, validateConfig, validateEditors, hasUnappliedRules, suggestCategory, mappingCoverage, isThisSite };
}));
