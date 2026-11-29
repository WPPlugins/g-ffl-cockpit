(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.GFFCShippingModel = api;
}(typeof window !== 'undefined' ? window : null, function () {
    'use strict';
    const copy = value => JSON.parse(JSON.stringify(value));
    const controllers = new Map();
    const migrationChoices = new Map();
    const pendingMigrations = new Map();
    const money=value=>typeof value==='number' && Number.isFinite(value) ? new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value) : 'Amount required';
    function ruleSummary(rule) {
        const rate=rule.outputs?.supplier_cost, c=rule.conditions || {}, bounds=c.subtotal || c.price;
        const parts=[money(rate ? rate.amount : rule.shipping_cost)];
        if(bounds){
            const basis=c.subtotal?(rule.threshold_basis==='shipment'?'distributor order cost':'matching products cost'):'item cost';
            if(bounds.min!==undefined && (bounds.min>0 || bounds.min_inclusive===false))parts.push(basis+(bounds.min_inclusive===false?' > ':' ≥ ')+money(bounds.min));
            if(bounds.max!==undefined)parts.push(basis+(!c.subtotal || bounds.max_inclusive===false?' < ':' ≤ ')+money(bounds.max));
        }
        if(c.product_classes?.length)parts.push(c.product_classes.join(', '));
        if(c.fulfillment_modes?.length===1)parts.push(c.fulfillment_modes[0]==='dropship'?'Dropship':'Ship to store');
        if(rate?.insurance_per_hundred)parts.push(money(rate.insurance_per_hundred)+' insurance per $100');
        if(rate?.percent)parts.push(rate.percent+'% of cost');
        if(rule.insurance_percent)parts.push(rule.insurance_percent+'% insurance');
        return parts.join(' · ');
    }
    function wizardSteps(parent,step,node) {
        const list=node(parent,'ol',undefined,'gfs-wizard-steps');list.setAttribute('aria-label','Shipping migration');
        ['Import','Review'].forEach((label,index)=>{
            const item=node(list,'li',(index+1)+'. '+label);if(index+1===step)item.setAttribute('aria-current','step');
        });
    }
    function wooSettings(config,section=''){
        try{
            const url=new URL(config.targets?.woo?.url);
            if(!['https:','http:'].includes(url.protocol))return null;
            url.pathname=url.pathname.replace(/\/$/,'')+'/wp-admin/admin.php';
            url.search='page=wc-settings&tab=shipping'+(section?'&section='+section:'');url.hash='';
            return url.href;
        }catch(_){return null;}
    }
    function checkoutNotice(parent,receipt,node,options) {
        const renamed=Object.entries(receipt?.renamed_classes || {});
        if(!renamed.length)return;
        const notice=node(parent,'div',undefined,'gfs-checkout-action');
        node(notice,'p','WooCommerce: create any missing classes ('+renamed.map(([,slug])=>slug).join(', ')+') and check their zone rates before the next product sync.');
        if(options)for(const [section,label] of [['classes','Open shipping classes'],['','Open shipping zones']]){
            const url=wooSettings(options.getConfig(),section);
            if(url){const link=node(notice,'a',label,'gfs-settings-link');link.href=url;link.target='_blank';link.rel='noopener noreferrer';}
        }
    }
    function configurationLoaded(owner){pendingMigrations.delete(owner);migrationChoices.delete(owner);}
    function pendingForSave(config,owner){
        const pending=pendingMigrations.get(owner),result={};
        for(const [name,receipt] of pending || []){
            const entry=config.distributors?.[name],shipping=entry?.shipping;
            if(entry?.distid===receipt.distid && shipping?.cost_model && !['flat_rate','price_based_shipping','insurance'].some(key=>key in shipping))result[name]=copy(receipt);
            else pending.delete(name);
        }
        return result;
    }
    function hasPendingMigrations(owner){return Boolean(pendingMigrations.get(owner)?.size);}
    let nextId = 0;
    const compatibilityFilters = ['source_types','local_rule_ids','pos_systems','pos_categories'];
    const split = value => [...new Set(String(value).split(/[,\n]/).map(s => s.trim()).filter(Boolean))];
    const uid = () => 'shipping_' + Date.now().toString(36) + '_' + (++nextId);
    function fieldErrors(model) {
        const errors=[];
        for(const [index,rule] of (model?.rules || []).entries()){
            if(!rule || typeof rule!=='object')continue;
            const label='Rule '+(index+1);
            if(!String(rule.name || '').trim())errors.push(label+': enter a name.');
            const rate=rule.outputs?.supplier_cost;
            const value=rate ? rate.amount : rule.shipping_cost;
            if(typeof value!=='number' || !Number.isFinite(value) || value<0)errors.push(label+': enter a non-negative shipping amount.');
        }
        return errors;
    }
    function inspection(response) {
        const state=response?.editor;
        if(!Array.isArray(response?.errors) || !state || typeof state.editable!=='boolean' ||
            typeof state.needs_default!=='boolean' || typeof state.request_default!=='boolean' ||
            !Array.isArray(state.automatic_rule_ids) || !state.suggested_names || !state.new_rule || !state.default_rule)
            throw new Error('Shipping editor is unavailable. Update the backend before editing shipping rules.');
        return response;
    }
    // Reconcile server data in place so focused controls keep their object references.
    function reconcile(target, source) {
        if(!target || !source || typeof target!=='object' || typeof source!=='object' || Array.isArray(target)!==Array.isArray(source))return copy(source);
        for(const key of Object.keys(target))if(!(key in source))delete target[key];
        for(const [key,value] of Object.entries(source))target[key]=reconcile(target[key],value);
        if(Array.isArray(target))target.length=source.length;
        return target;
    }
    function applyChanges(config, changes) {
        const result=copy(config);
        for(const change of changes){
            if(!Array.isArray(change.path) || !change.path.length || change.path.some(key=>typeof key!=='string' || ['__proto__','prototype','constructor'].includes(key)))
                throw new Error('The migration returned an invalid settings change.');
            let parent=result;
            for(const key of change.path.slice(0,-1))parent=parent[key] ||= {};
            const key=change.path.at(-1);
            if(change.remove===true)delete parent[key];else parent[key]=copy(change.value);
        }
        return result;
    }
    // Do not send credentials or unrelated configuration when importing shipping settings.
    function shippingConfig(config, distributor) {
        const selected=config.distributors?.[distributor];
        if(!selected)throw new Error('Select a configured distributor.');
        const shippingOnly = shipping => {
            if (!shipping) return shipping;
            const flat=rate=>rate && Object.fromEntries(Object.entries(rate).filter(([key])=>['cost','gunbroker','woocommerce','shipping_class','shipping_class_firearms','shipping_class_ammo','shipping_class_hazmat'].includes(key)));
            return {...(shipping.insurance!==undefined ? {insurance:copy(shipping.insurance)} : {}),
                ...(shipping.cost_model!==undefined ? {cost_model:copy(shipping.cost_model)} : {}),
                ...(shipping.flat_rate ? {flat_rate:flat(shipping.flat_rate)} : {}),
                ...(shipping.price_based_shipping ? {price_based_shipping:shipping.price_based_shipping.map(band=>({
                    ...Object.fromEntries(Object.entries(band).filter(([key])=>['min_unit_cost','max_unit_cost','product_class','category'].includes(key))),
                    flat_rate:flat(band.flat_rate)}))} : {})};
        };
        return {distributors:{[distributor]:{distid:selected.distid,shipping:shippingOnly(selected.shipping)}},
            targets:Object.fromEntries(['woo','gunbroker'].filter(key=>config.targets?.[key]).map(key=>[key,
                key==='woo' ? {shipping_classes:copy(config.targets.woo.shipping_classes || {})} :
                    {shipping_charges:copy(config.targets.gunbroker.shipping_charges || {rules:[]})}]))};
    }
    async function request(data) {
        const key = document.getElementById('g_ffl_cockpit_key')?.value || window.gFFLCockpit.apiKey;
        const response = key !== window.gFFLCockpit.apiKey && typeof window.gffcAdminProxy === 'function' ?
            await window.gffcAdminProxy('inspect_shipping_model', key, data) :
            await fetch('https://ffl-api.garidium.com/', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': window.gFFLCockpit.apiKey }, body: JSON.stringify({ action: 'inspect_shipping_model', data }) });
        if (!response.ok) throw new Error('Unable to load shipping settings. Please try again.');
        return response.json();
    }
    async function catalogChoices(kind) {
        const [action, collection, key, description] = {
            product_classes:['get_product_classes','product_classes','product_class','description'],
            categories:['get_category_list','categories','name','name'],
            brands:['get_manufacturer_list','manufacturers','name','name'],
            distributors:['get_distributors','distributors','distid','dist_name']
        }[kind];
        const response = await fetch('https://ffl-api.garidium.com/', {method:'POST', headers:{'Content-Type':'application/json','x-api-key':window.gFFLCockpit.apiKey},body:JSON.stringify({action})});
        if (!response.ok) throw new Error('Catalog selections could not be loaded.');
        const data = await response.json(), values = data[collection];
        if (!Array.isArray(values) || !values.length) throw new Error('Catalog selections are unavailable. Try again.');
        return values.map(item => ({value:String(item[key]),label:key === description ? item[key] : item[description] + ' (' + item[key] + ')'}));
    }
    // Shared controls keep target shipping and distributor costs visually identical.
    function controls(host, options = {}) {
        const owner = options.getAccount ? options.getAccount() : null;
        const choiceCache = new Map();
        let disposed = false, activeDialog = null;
        function node(parent, tag, text, cls) { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; parent.append(el); return el; }
        function button(parent, label, action, style = '') { const el = node(parent, 'button', label, 'button' + (style ? ' ' + style : '')); el.type = 'button'; el.addEventListener('click', action); return el; }
        function field(parent, label, value, onChange, type = 'text') {
            const wrap = node(parent, 'label', undefined, 'gfs-field'); node(wrap, 'span', label);
            const input = node(wrap, 'input'); input.setAttribute('aria-label', label); input.type = type; input.value = value ?? '';
            if (type === 'number') { input.min = '0'; input.step = '0.01'; }
            input.addEventListener('input', () => onChange(type === 'number' ? (input.value === '' ? null : Number(input.value)) : input.value));
            return input;
        }
        function select(parent, label, value, choices, onChange) {
            const wrap = node(parent, 'label', undefined, 'gfs-field'); node(wrap, 'span', label); const el = node(wrap, 'select'); el.setAttribute('aria-label', label);
            choices.forEach(([key, text]) => { const opt = node(el, 'option', text); opt.value = key; }); el.value = value;
            el.addEventListener('change', () => onChange(el.value)); return el;
        }
        function check(parent, label, value, onChange) {
            const wrap = node(parent, 'label', undefined, 'gfs-check'); const el = node(wrap, 'input'); el.type = 'checkbox'; el.checked = Boolean(value); wrap.append(' ' + label);
            el.addEventListener('change', () => onChange(el.checked)); return el;
        }
        function choices(kind) {
            if (['skus','sku_patterns'].includes(kind)) return Promise.resolve([]);
            return (options.getChoices || catalogChoices)(kind);
        }
        function selector(parent, kind, label, getValues, setValues) {
            const box = node(parent, 'div', undefined, 'gfs-selector field-container');
            box.setAttribute('aria-label', label);
            const pills = node(box, 'div', undefined, 'selected-items');
            function draw() {
                pills.replaceChildren();
                const values = getValues();
                box.title = values.length ? '' : ('Any ' + label.toLowerCase());
                values.forEach(value => {
                    const pill = node(pills, 'div', undefined, 'selected-item'); node(pill, 'span', value);
                    const remove = button(pill, '', () => { setValues(getValues().filter(v => v !== value)); draw(); }, 'gfs-pill-remove remove-link');
                    node(remove, 'i', undefined, 'fas fa-trash-alt').setAttribute('aria-hidden','true'); remove.title = 'Remove item';
                    remove.setAttribute('aria-label', 'Remove ' + value + ' from ' + label.toLowerCase());
                });
            }
            draw();
            const actions = node(box, 'div', undefined, 'gfs-selection-actions add-item-container');
            const open = button(actions, kind === 'upcs' ? 'Add UPC' : 'Select', async () => {
                if (kind === 'upcs') {
                    const entry = window.prompt('Enter UPCs separated by commas:');
                    if (entry === null || disposed || (options.getAccount && options.getAccount() !== owner)) return;
                    const existing = getValues(), values = [...new Set([...existing, ...split(entry)])];
                    if (values.length !== existing.length) { setValues(values); draw(); }
                    return;
                }
                const dialog = node(host, 'dialog', undefined, 'gfs-selector-dialog'); activeDialog = dialog;
                dialog.setAttribute('aria-label', 'Select ' + label.toLowerCase());
                const header = node(dialog, 'div', undefined, 'gfs-dialog-header'); node(header, 'h3', 'Select ' + label.toLowerCase(), 'modalHeader');
                const close = () => { dialog.close(); dialog.remove(); if (activeDialog === dialog) activeDialog = null; };
                const closeButton = button(header, '×', close, 'gfs-dialog-close'); closeButton.setAttribute('aria-label','Close');
                dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
                const body = node(dialog, 'div', undefined, 'gfs-dialog-body');
                const draft = new Set(getValues()); let available = [];
                const search = field(body, 'Search ' + label.toLowerCase(), '', () => drawOptions(), 'search');
                const status = node(body, 'p', 'Loading selections…'); status.setAttribute('role', 'status');
                const list = node(body, 'div', undefined, 'gfs-choice-list modalPopupContent');
                if (['skus','sku_patterns'].includes(kind)) {
                    const custom = field(body, 'Add ' + label.toLowerCase(), '', () => {});
                    custom.placeholder = 'Separate values with commas';
                    button(body, 'Add values', () => { for (const value of split(custom.value)) { if (!available.some(item => item.value === value)) available.push({value,label:value}); draft.add(value); } custom.value=''; drawOptions(); });
                }
                const footer = node(dialog, 'div', undefined, 'gfs-dialog-actions');
                button(footer, 'Cancel', close);
                const apply = button(footer, 'Apply', () => {
                    if (!disposed && (!options.getAccount || options.getAccount() === owner)) { setValues([...draft]); draw(); }
                    close();
                }, 'gfs-primary'); apply.setAttribute('aria-label','Apply selections'); apply.disabled = true;
                function drawOptions() {
                    list.replaceChildren();
                    const term = search.value.trim().toLowerCase();
                    const visible = available.filter(option => (option.label + ' ' + option.value).toLowerCase().includes(term));
                    visible.forEach(option => {
                        check(list, option.label, draft.has(option.value), selected => {
                            if (selected) draft.add(option.value); else draft.delete(option.value);
                            status.textContent = draft.size + ' selected · ' + visible.length + ' shown';
                        });
                    });
                    status.textContent = draft.size + ' selected · ' + visible.length + ' shown';
                }
                async function load() {
                    try {
                        if (!choiceCache.has(kind)) choiceCache.set(kind, Promise.resolve(choices(kind)));
                        available = await choiceCache.get(kind);
                        if (disposed || !dialog.isConnected) return;
                        available = [...available];
                        for (const value of draft) if (!available.some(option => option.value === value)) available.push({value,label:value + ' (saved selection)'});
                        // The category API already follows the configured category sort order.
                        if (kind !== 'categories') available.sort((a,b) => a.label.localeCompare(b.label));
                        drawOptions(); apply.disabled = false;
                    } catch (error) {
                        choiceCache.delete(kind); status.textContent = error.message;
                        const retry = button(list, 'Retry loading selections', () => { retry.remove(); load(); });
                    }
                }
                dialog.showModal(); search.focus(); await load();
            }, 'add-item');
            open.setAttribute('aria-label',kind === 'upcs' ? 'Add UPC' : 'Select ' + label.toLowerCase());
            actions.append(' | ');
            button(actions, 'Remove All', () => { setValues([]); draw(); }, 'gfs-selection-clear add-item');
        }
        return {node, button, field, select, check, selector,
            dispose: () => { disposed = true; if (activeDialog) { activeDialog.close(); activeDialog.remove(); } }};
    }
    function saveMigrations(config, owner) {
        const choices=migrationChoices.get(owner), result={};
        for(const [name,choice] of choices || []){
            const entry=config.distributors?.[name],shipping=entry?.shipping;
            if(entry?.distid===choice.distid && shipping?.cost_model &&
                !['flat_rate','price_based_shipping','insurance'].some(key=>key in shipping))result[name]=copy(choice);
            else choices.delete(name);
        }
        return result;
    }
    function migrationsSaved(owner, submitted, staged={}) {
        const pending=pendingMigrations.get(owner);
        for(const [name,receipt] of Object.entries(staged))if(JSON.stringify(pending?.get(name))===JSON.stringify(receipt))pending.delete(name);
        if(!pending?.size)pendingMigrations.delete(owner);
        const choices=migrationChoices.get(owner);if(!choices)return;
        for(const [name,choice] of Object.entries(submitted || {}))
            if(JSON.stringify(choices.get(name))===JSON.stringify(choice))choices.delete(name);
        if(!choices.size)migrationChoices.delete(owner);
    }
    function mount(host, options) {
        if (!host) return;
        const distributor=options.distributor, distid=options.getConfig().distributors?.[distributor]?.distid;
        if(!distid)throw new Error('A distributor is required for the cost editor.');
        const owner=options.getAccount ? options.getAccount() : null;
        const savedModel=config=>config.distributors?.[distributor]?.shipping?.cost_model;
        const savedSignature=()=>JSON.stringify(savedModel(options.getConfig()));
        let expectedSaved=savedSignature(), inherited=null;
        for(const [element,previous] of controllers)if(element===host || (previous.distributor===distributor && previous.owner===owner)){
            if(previous.distributor===distributor && previous.owner===owner && previous.signature===expectedSaved)inherited=previous.draftState;
            previous.dispose();controllers.delete(element);
        }
        const raw=savedModel(options.getConfig());
        let loaded=raw!==undefined && raw!==null,model=loaded?copy(raw):null;
        const automaticNames=new Set(inherited?.automaticRuleIds || []),nameFields=new Map();
        let disposed=false,loading=false,initialized=false,touched=Boolean(inherited?.touched);
        let editorState=null,serverErrors=[],inspectionError='',conflict=false;
        let revision=0,sequence=0,checkedRevision=-1,checkedSaved=null,timer=null,pending=null,pendingRevision=-1;
        const send=options.request || request;
        const controller={prepare,distributor,owner,
            dispose:()=>{disposed=true;clearTimeout(timer);controller.cancelReorder?.();ui.dispose();},
            getModel:()=>copy(model),get signature(){return expectedSaved},
            get draftState(){return {automaticRuleIds:[...automaticNames],touched}},
            get hasChanges(){return touched},get currentAccount(){return !options.getAccount || options.getAccount()===owner}};
        controllers.set(host,controller);
        const ui=controls(host,options);
        const {node,button,field,select,check,selector}=ui;
        const current=()=>!disposed && controller.currentAccount && options.getConfig().distributors?.[distributor]?.distid===distid;
        function updateStatus(){
            const status=host.querySelector('.gfs-errors');if(status)status.textContent=errors().join(' ');
            const checking=host.querySelector('.gfs-validation-status');if(checking)checking.textContent=pending || timer ? 'Checking shipping rules…' : '';
            const retry=host.querySelector('.gfs-retry-check');if(retry)retry.hidden=!inspectionError || conflict;
            for(const action of host.querySelectorAll('.gfs-add-rule button'))action.disabled=Boolean(pending || timer || inspectionError);
            const review=host.querySelector('.gfs-review');if(review)review.disabled=Boolean(pending || timer || inspectionError || loading);
            const addDefault=host.querySelector('.gfs-add-default');if(addDefault)addDefault.hidden=!editorState?.needs_default;
        }
        function changedElsewhere(){
            if(current() && expectedSaved===savedSignature())return false;
            conflict=true;inspectionError='Shipping settings or the selected account changed. Reopen the shipping editor before saving.';
            updateStatus();return true;
        }
        function storeDraft(){
            if(changedElsewhere())return false;
            const config=options.getConfig();config.distributors[distributor].shipping ||= {};
            config.distributors[distributor].shipping.cost_model=copy(model);
            if(JSON.stringify(model)!==expectedSaved){options.setConfig(config);expectedSaved=savedSignature();}
            return true;
        }
        async function inspectDraft(force=false){
            clearTimeout(timer);timer=null;
            if(!loaded || !current())return false;
            if(changedElsewhere())return false;
            if(pending && pendingRevision===revision)return pending;
            if(!force && checkedRevision===revision && checkedSaved===expectedSaved && !inspectionError)return true;
            const stamp=revision,requestId=++sequence,snapshot=expectedSaved;
            const configuration=shippingConfig(options.getConfig(),distributor);
            configuration.distributors[distributor].shipping ||= {};
            configuration.distributors[distributor].shipping.cost_model=copy(model);
            const useNames=initialized || inherited;
            const ids=new Set((Array.isArray(model?.rules)?model.rules:[]).map(rule=>rule?.id));
            const data={configuration,distributor,editor_only:true,...(useNames?{automatic_rule_ids:[...automaticNames].filter(id=>ids.has(id))}:{})};
            inspectionError='';pendingRevision=stamp;
            const task=(async()=>{
                try{
                    const response=inspection(await Promise.resolve().then(()=>send(data)));
                    if(!current() || requestId!==sequence || revision!==stamp)return false;
                    if(snapshot!==savedSignature()){changedElsewhere();return false;}
                    const first=!initialized;
                    model=reconcile(model,response.model);editorState=response.editor;serverErrors=response.errors;
                    automaticNames.clear();for(const id of editorState.automatic_rule_ids)automaticNames.add(id);
                    initialized=true;inherited=null;
                    if(touched && !storeDraft())return false;
                    checkedRevision=revision;checkedSaved=expectedSaved;
                    if(first)render();else {refreshRuleNames();updateStatus();}
                    return true;
                }catch(error){
                    if(current() && requestId===sequence && revision===stamp){inspectionError=error.message;updateStatus();}
                    return false;
                }finally{
                    if(requestId===sequence){pending=null;updateStatus();}
                }
            })();
            pending=task;updateStatus();return task;
        }
        function conditionSelector(parent, conditions, key, label) {
            const group = node(parent, 'fieldset'); node(group, 'legend', label);
            selector(group, key, label, () => conditions[key] || [], values => { if (values.length) conditions[key] = values; else delete conditions[key]; dirty(); });
            return group;
        }
        function errors(){
            // The backend names each uncovered case; show those, not its generic signal.
            const detailed=serverErrors.flatMap(error=>error===editorState?.default_rule_error && editorState.coverage_errors?.length?editorState.coverage_errors:[error]);
            return [...new Set([...(inspectionError?[inspectionError]:[]),...(editorState?.editable?fieldErrors(model):[]),...detailed])];
        }
        function refreshRuleNames(){
            for(const rule of model?.rules || []){
                const fields=nameFields.get(rule.id);if(!fields)continue;
                fields.heading.textContent=rule.name;
                if(fields.outcome)fields.outcome.textContent=ruleSummary(rule);
                if(fields.input.value!==rule.name)fields.input.value=rule.name;
                const automatic=automaticNames.has(rule.id);
                fields.hint.textContent=automatic?'Updates with your selections. You can rename it.':'Custom name.';
                fields.reset.hidden=automatic;
                fields.reset.title=editorState?.suggested_names[rule.id]?'Use “'+editorState.suggested_names[rule.id]+'”':'Use suggested name';
            }
        }
        function dirty(){
            revision++;touched=true;serverErrors=[];inspectionError='';
            refreshRuleNames();
            if(!storeDraft())return;
            clearTimeout(timer);timer=setTimeout(()=>{timer=null;inspectDraft();},250);updateStatus();
        }
        async function prepare(){
            if(loading)return ['Shipping settings are still loading.'];
            if(!loaded)return [];
            if(!current())return ['The selected account changed. Reload its shipping settings.'];
            const stamp=revision;
            const checked=await inspectDraft(Boolean(inspectionError));
            if(!current() || stamp!==revision)return ['Shipping settings changed while checking. Save again after finishing your edits.'];
            if(!checked || conflict)return errors().length?errors():['Shipping settings changed while checking. Reopen the shipping editor.'];
            return errors();
        }
        function disclosure(parent, label, key) {
            const box = node(parent, 'details', undefined, 'gfs-secondary');
            box.dataset.panel = key; box.open = controller.panels?.[key] || false;
            node(box, 'summary', label); return box;
        }
        function iconButton(parent, label, icon, action) {
            const control = button(parent, '', event => { event.preventDefault(); event.stopPropagation(); action(event); }, 'gfs-icon-button');
            control.title = label; control.setAttribute('aria-label', label);
            if (icon === 'grip') {
                const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
                svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true'); svg.setAttribute('focusable','false');
                const path=document.createElementNS(svg.namespaceURI,'path');
                path.setAttribute('d','M4 6h16M4 12h16M4 18h16'); svg.append(path); control.append(svg);
            } else node(control, 'i', undefined, 'fas fa-' + icon).setAttribute('aria-hidden','true');
            return control;
        }
        function costFields(parent, values) {
            const rate = values.supplier_cost;
            field(parent, 'Shipping cost ($)', !rate?.source && typeof rate?.amount==='number' ? rate.amount : undefined, value => {
                if (value === null) {
                    if (values.supplier_cost) values.supplier_cost.amount = null;
                } else {
                    values.supplier_cost = {amount:value,
                        ...Object.fromEntries(Object.entries(values.supplier_cost || {}).filter(([key]) => ['percent','insurance_per_hundred'].includes(key)))};
                }
                dirty();
            }, 'number');
        }
        function extraSettings(parent, values, key, conditions = null) {
            if (!values.supplier_cost) return;
            const box = disclosure(parent, 'Additional cost settings', key + '-extra');
            if (values.supplier_cost) {
                const grid = node(box,'div',undefined,'gfs-grid');
                for (const [name,label] of [['percent','Percent of distributor cost (%)'],['insurance_per_hundred','Insurance per $100 of cost ($)']]) field(grid,label,values.supplier_cost[name],value => {if(value===null)delete values.supplier_cost[name];else values.supplier_cost[name]=value;dirty();},'number');
            }
            if (conditions) {
                if (Object.keys(conditions).some(key => key.startsWith('exclude_') || compatibilityFilters.includes(key) || key === 'targets')) node(box,'small','Imported listing settings and restrictions are retained.');
            }
        }
        function ruleConditions(parent, rule, shipment = false) {
            const conditions = rule.conditions;
            const grid = node(parent,'div',undefined,'gfs-grid gfs-conditions');
            const labels = {product_classes:'Product classes',categories:'Categories',brands:'Brands',price:'Distributor cost range',upcs:'UPCs',skus:'SKUs',sku_patterns:'SKU patterns',ffl_required:'FFL required',...(!shipment ? {quantity:'Quantity range',weight:'Weight range',profitable_at_map:'MAP profitability'} : {})};
            controller.conditionFields ||= {};
            const added = controller.conditionFields[rule.id] ||= [];
            const visible = Object.keys(labels).filter(key => key in conditions || added.includes(key));
            visible.forEach(key => {
                const group = node(grid,'div',undefined,'gfs-condition');
                const remove = () => {delete conditions[key];controller.conditionFields[rule.id]=added.filter(value=>value!==key);dirty();render();};
                let container;
                if (['price','weight','quantity','ffl_required','profitable_at_map'].includes(key)) {
                    container=node(group,'fieldset');node(container,'legend',labels[key]);
                    if (['price','weight','quantity'].includes(key)) {
                        const rangeGrid=node(container,'div',undefined,'gfs-grid');
                        for (const bound of ['min','max']) field(rangeGrid,(bound==='min'?'Minimum ':'Maximum ')+(key==='price'?'distributor cost ($)':key),conditions[key]?.[bound],value=>{
                            const range=conditions[key]||{...(key==='price'?{basis:'cost'}:{})};if(value===null)delete range[bound];else range[bound]=value;
                            if(range.min===undefined&&range.max===undefined)delete conditions[key];else conditions[key]=range;dirty();
                        },'number');
                        if(key==='price'){
                            const hint=node(container,'p','Shipping applies when: cost ≥ Min Cost AND cost < Max Cost','gfs-range-help');
                            hint.id='gfs-price-range-hint-'+(++nextId);
                            for(const input of rangeGrid.querySelectorAll('input'))input.setAttribute('aria-describedby',hint.id);
                        }
                    } else if (key === 'ffl_required') {
                        const input=select(container,'FFL required','ffl_required' in conditions?String(conditions.ffl_required):'',[['','Any product'],['true','Yes'],['false','No']],value=>{if(value==='')delete conditions.ffl_required;else conditions.ffl_required=value==='true';dirty();});
                        input.parentElement.classList.add('gfs-condition-value');
                    } else check(container,'Require a profitable listing at MAP',conditions.profitable_at_map,value=>{conditions.profitable_at_map=value;dirty();});
                    const clear=button(container,'Remove condition',remove,'add-item gfs-condition-remove');
                    clear.setAttribute('aria-label','Remove '+labels[key].toLowerCase()+' condition');
                } else container=conditionSelector(group,conditions,key,labels[key]);
            });
            const remaining=Object.entries(labels).filter(([key])=>!visible.includes(key));
            if(remaining.length) select(grid,'Add condition','',[['','Choose a condition…'],...remaining],value=>{if(value){added.push(value);render();}});
            const products=visible.filter(key=>['product_classes','categories','brands','upcs','skus','sku_patterns'].includes(key));
            if(products.length>1) select(parent,'Product filter matching',conditions.match||'all',[['all','Match all conditions'],['any','Match any product condition']],value=>{conditions.match=value;dirty();});
            return visible.length>0;
        }
        function ruleCard(parent, rule, index, shipment = false) {
            const entries=orderedRules();
            const openKey='openRule';
            const card=node(parent,'details',undefined,'gfs-rule'+(shipment?' gfs-shipment-rule':''));card.dataset.ruleId=rule.id;card.open=rule.id===controller[openKey];
            const title=()=> rule.name;
            const summary=node(card,'summary');
            const label=node(summary,'span',undefined,'gfs-rule-label');
            const heading=node(label,'span',title(),'gfs-rule-title');
            const outcome=node(label,'small',ruleSummary(rule),'gfs-rule-outcome');
            card.addEventListener('toggle',()=>{if(card.isConnected && card.open)controller[openKey]=rule.id;});
            const actions=node(summary,'span',undefined,'gfs-tools');
            actions.addEventListener('click',event=>event.stopPropagation());
            iconButton(actions,'Duplicate rule','copy',()=>{const twin={...copy(rule),id:rule.id+'_'+uid(),name:rule.name+' copy'};if(automaticNames.has(rule.id))automaticNames.add(twin.id);entries.splice(index+1,0,{rule:twin,shipment});storeOrder(entries);controller[openKey]=twin.id;dirty();render();});
            iconButton(actions,'Delete rule','trash-alt',()=>{
                if (!window.confirm('Delete shipping rule “'+(rule.name.trim() || 'Untitled rule')+'”?\n\nSave Changes to save this removal.')) return;
                storeOrder(entries.filter(entry=>entry.rule.id!==rule.id));dirty();render();
            }).classList.add('gfs-rule-delete');
            reorderHandle(actions,rule,parent);
            const body=node(card,'div',undefined,'gfs-rule-body');
            const basics=node(body,'div',undefined,'gfs-grid gfs-rule-basics');
            const nameInput=field(basics,'Rule name',rule.name,value=>{automaticNames.delete(rule.id);rule.name=value;dirty();});
            const nameHelp=node(nameInput.parentElement,'div',undefined,'gfs-rule-name-help');
            const nameHint=node(nameHelp,'small');
            const resetName=button(nameHelp,'Use suggested name',()=>{automaticNames.add(rule.id);dirty();nameInput.focus();},'gfs-use-name');
            nameFields.set(rule.id,{input:nameInput,heading,outcome,hint:nameHint,reset:resetName});
            refreshRuleNames();
            select(basics,'Fulfillment mode',rule.conditions.fulfillment_modes?.length===1?rule.conditions.fulfillment_modes[0]:'',[['','Both modes'],['dropship','Dropship'],['ship_to_store','Ship to store (inbound)']],value=>{if(value)rule.conditions.fulfillment_modes=[value];else delete rule.conditions.fulfillment_modes;dirty();});
            return body;
        }
        const sortAnimations=new Map();
        const ruleCards=list=>[...list.children].filter(card=>card.classList.contains('gfs-rule'));
        const ruleRects=list=>new Map(ruleCards(list).filter(card=>!card.hidden).map(card=>[card.dataset.ruleId,card.getBoundingClientRect()]));
        function animateRules(before) {
            for(const animation of sortAnimations.values())animation.cancel();
            sortAnimations.clear();
            if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
            for(const card of ruleCards(host.querySelector('.gfs-rule-list'))){
                const previous=before.get(card.dataset.ruleId);
                if(card.hidden || !previous)continue;
                const delta=previous.top-card.getBoundingClientRect().top;
                if(Math.abs(delta)<1)continue;
                const animation=card.animate([{transform:'translateY('+delta+'px)'},{transform:'translateY(0)'}],{duration:180,easing:'cubic-bezier(.2,.8,.2,1)'});
                sortAnimations.set(card,animation);
                animation.onfinish=animation.oncancel=()=>{if(sortAnimations.get(card)===animation)sortAnimations.delete(card);};
            }
        }
        function moveRule(rule, destination, before = null) {
            const list=host.querySelector('.gfs-rule-list'),cards=ruleCards(list);
            const current=cards.findIndex(card=>card.dataset.ruleId===rule.id);
            if(current<0 || destination<0 || destination>=cards.length || current===destination)return false;
            before ||= ruleRects(list);
            const entries=orderedRules(), from=entries.findIndex(entry=>entry.rule.id===rule.id);
            const [entry]=entries.splice(from,1);
            // Resolve visible positions back to the full order, retaining hidden compatibility rules.
            const target=entries.findIndex(entry=>entry.rule.id===cards[destination].dataset.ruleId);
            entries.splice(target+(destination>current?1:0),0,entry);
            const open=new Set(cards.filter(card=>card.open).map(card=>card.dataset.ruleId));
            storeOrder(entries);dirty();render();
            for(const card of ruleCards(host.querySelector('.gfs-rule-list'))){
                card.open=open.has(card.dataset.ruleId);
                if(card.dataset.ruleId===rule.id)card.querySelector('.gfs-rule-grip').focus({preventScroll:true});
            }
            animateRules(before);
            return true;
        }
        function reorderHandle(parent, rule, list) {
            const handle=iconButton(parent,'Reorder rule','grip',()=>{});
            handle.classList.add('gfs-rule-grip');
            handle.title='Drag to reorder, or use the arrow keys';
            handle.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
            const position=()=>ruleCards(list).findIndex(card=>card.dataset.ruleId===rule.id);
            let drag=null;
            const scrollContainer=()=>{
                for(let parent=list.parentElement;parent;parent=parent.parentElement){
                    if(/auto|scroll/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight>parent.clientHeight)return parent;
                }
                return window;
            };
            const update=()=>{
                if(!drag?.moved)return;
                drag.preview.style.transform='translate3d(0,'+(drag.y-drag.startY)+'px,0)';
                const top=element=>list.getBoundingClientRect().top+element.offsetTop-list.scrollTop;
                const slotTop=top(drag.slot);
                // Keep the destination steady while the pointer is inside its open space.
                if(drag.y>=slotTop && drag.y<=slotTop+drag.slot.offsetHeight)return;
                const others=ruleCards(list).filter(card=>card!==drag.card);
                const next=others.find(card=>drag.y<top(card)+card.querySelector('summary').offsetHeight/2);
                const destination=next?others.indexOf(next):others.length;
                if(destination===drag.destination)return;
                const before=ruleRects(list);
                list.insertBefore(drag.slot,next||null);drag.destination=destination;
                animateRules(before);
            };
            const scrollFrame=()=>{
                if(!drag?.moved)return;
                const container=drag.scrollContainer;
                const bounds=container===window?{top:0,bottom:window.innerHeight}:container.getBoundingClientRect();
                const top=Math.max(0,bounds.top),bottom=Math.min(window.innerHeight,bounds.bottom),edge=48;
                const speed=drag.y<top+edge?-Math.min(14,(top+edge-drag.y)/3):drag.y>bottom-edge?Math.min(14,(drag.y-bottom+edge)/3):0;
                if(speed){
                    if(container===window)window.scrollBy(0,speed);else container.scrollTop+=speed;
                    update();
                }
                drag.frame=window.requestAnimationFrame(scrollFrame);
            };
            const start=()=>{
                const before=ruleRects(list),summary=drag.card.querySelector('summary'),rect=summary.getBoundingClientRect();
                list.classList.add('gfs-sorting');
                drag.preview=node(host,'div',undefined,'gfs-drag-preview');
                drag.preview.setAttribute('aria-hidden','true');drag.preview.inert=true;
                Object.assign(drag.preview.style,{left:(rect.left-1)+'px',top:(rect.top-1)+'px',width:(rect.width+2)+'px'});
                const clone=node(drag.preview,'details',undefined,'gfs-rule');clone.append(summary.cloneNode(true));
                drag.slot=node(list,'div','Drop here','gfs-drop-slot');drag.slot.setAttribute('aria-hidden','true');
                drag.slot.style.height=(rect.height+2)+'px';
                list.insertBefore(drag.slot,drag.card);drag.card.hidden=true;
                drag.scrollContainer=scrollContainer();drag.moved=true;
                animateRules(before);update();drag.frame=window.requestAnimationFrame(scrollFrame);
            };
            const finish=event=>{
                if(!drag || event.pointerId!==drag.id)return;
                const pending=drag,before=ruleRects(list);
                if(pending.preview)before.set(rule.id,pending.preview.getBoundingClientRect());
                drag=null;controller.cancelReorder=null;
                window.cancelAnimationFrame(pending.frame);
                pending.preview?.remove();pending.slot?.remove();pending.card.hidden=false;
                list.classList.remove('gfs-sorting');
                window.removeEventListener('scroll',update,true);
                window.removeEventListener('resize',cancel);window.removeEventListener('blur',cancel);
                document.removeEventListener('keydown',escape);
                if(list.hasPointerCapture(event.pointerId))list.releasePointerCapture(event.pointerId);
                const committed=event.type==='pointerup' && pending.moved && moveRule(rule,pending.destination,before);
                if(!committed){if(pending.moved)animateRules(before);if(handle.isConnected)handle.focus({preventScroll:true});}
            };
            const cancel=()=>{if(drag)finish({type:'pointercancel',pointerId:drag.id});};
            const escape=event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancel();}};
            handle.addEventListener('pointerdown',event=>{
                if(event.button!==0 || ruleCards(list).length<2)return;
                controller.cancelReorder?.();
                event.preventDefault();event.stopPropagation();handle.focus();
                drag={id:event.pointerId,startY:event.clientY,y:event.clientY,destination:position(),moved:false,card:handle.closest('.gfs-rule')};
                controller.cancelReorder=cancel;
                // The list retains capture while the source card is hidden behind its preview.
                list.setPointerCapture(event.pointerId);
                window.addEventListener('scroll',update,true);
                window.addEventListener('resize',cancel);window.addEventListener('blur',cancel);
                document.addEventListener('keydown',escape);
            });
            list.addEventListener('pointermove',event=>{
                if(!drag || event.pointerId!==drag.id)return;
                drag.y=event.clientY;
                if(!drag.moved){if(Math.abs(drag.y-drag.startY)<5)return;start();}else update();
            });
            for(const name of ['pointerup','pointercancel','lostpointercapture'])list.addEventListener(name,finish);
            handle.addEventListener('keydown',event=>{
                if(!['ArrowUp','ArrowDown'].includes(event.key))return;
                event.preventDefault();event.stopPropagation();cancel();moveRule(rule,position()+(event.key==='ArrowUp'?-1:1));
            });
        }
        function orderedRules() {
            return model.rules.map(rule=>({rule,shipment:'shipping_cost' in rule}));
        }
        function storeOrder(entries) {
            model.rules=entries.map(entry=>entry.rule);
        }
        function renderRule(parent, rule, index) {
            const body=ruleCard(parent,rule,index);
            costFields(body.querySelector('.gfs-rule-basics'),rule.outputs);
            ruleConditions(body,rule);
            extraSettings(body,rule.outputs,rule.id,rule.conditions);
        }
        function renderShipmentRule(parent,rule,index) {
                const body=ruleCard(parent,rule,index,true), conditions=rule.conditions;
                const grid=node(body,'div',undefined,'gfs-grid');
                field(body.querySelector('.gfs-rule-basics'),'Shipping cost ($)',rule.shipping_cost,value=>{rule.shipping_cost=value;dirty();},'number');
                const range=conditions.subtotal||{};
                const test=range.min!==undefined?(range.max!==undefined?'between':range.min_inclusive===false?'gt':'gte'):(range.max!==undefined?(range.max_inclusive===false?'lt':'lte'):'always');
                select(grid,'When distributor merchandise cost is',test,[['always','Any amount'],['gte','At least'],['gt','More than'],['lt','Less than'],['lte','At most'],['between','Between']],value=>{
                    const amount=range.min??range.max??0;
                    if(value==='always')delete conditions.subtotal;
                    else conditions.subtotal={basis:'distributor_cost',...(value==='between'?{min:range.min??0,max:range.max??Math.max(amount,500),min_inclusive:range.min_inclusive!==false,max_inclusive:range.max_inclusive??false}:value==='gte'||value==='gt'?{min:amount,min_inclusive:value==='gte'}:{max:amount,max_inclusive:value==='lte'})};
                    dirty();render();
                });
                if(test!=='always')for(const bound of test==='between'?['min','max']:['gte','gt'].includes(test)?['min']:['max'])field(grid,test==='between'?(bound==='min'?'Minimum':'Maximum')+' merchandise cost ($)':'Merchandise cost ($)',range[bound],value=>{if(value===null)delete conditions.subtotal[bound];else conditions.subtotal[bound]=value;dirty();},'number');
                if(test==='between')for(const bound of ['min','max'])select(grid,(bound==='min'?'Minimum':'Maximum')+' comparison',String(range[bound+'_inclusive']!==false),bound==='min'?[['true','At least'],['false','More than']]:[['true','At most'],['false','Less than']],value=>{conditions.subtotal[bound+'_inclusive']=value==='true';dirty();});
                const filtered=ruleConditions(body,rule,true);
                if(filtered){
                    const scope=node(body,'div',undefined,'gfs-grid');
                    select(scope,'Threshold merchandise',rule.threshold_basis||'matching_products',[['matching_products','Only included products'],['shipment','Entire distributor order']],value=>{rule.threshold_basis=value;dirty();});
                    select(scope,'Cost applies to',rule.applies_to||'shipment',[['matching_products','Only included products'],['shipment','Whole distributor order']],value=>{rule.applies_to=value;dirty();});
                }
                node(body,'small','Include distributor handling and other fixed fees in this cost. Use $0 when the distributor ships for free.');
                const insurance=disclosure(body,'Insurance (optional)',rule.id+'-insurance');
                field(insurance,'Insurance (% of distributor cost)',rule.insurance_percent,value=>{if(value===null)delete rule.insurance_percent;else rule.insurance_percent=value;dirty();},'number');
                node(insurance,'small','Added to shipping using the distributor cost × quantity of the products covered by this rule. For example, 0.6% of $500 adds $3.00. Leave blank for no insurance.');

        }
        function render() {
            controller.cancelReorder?.();
            controller.panels = Object.fromEntries([...host.querySelectorAll('details[data-panel]')].map(box=>[box.dataset.panel,box.open]));
            nameFields.clear();
            host.replaceChildren(); host.classList.add('gffc-shipping-model');
            const status = node(host, 'p', errors().join(' '), 'gfs-errors'); status.setAttribute('role', 'alert');
            node(host,'p','','gfs-validation-status').setAttribute('role','status');
            button(host,'Retry checking shipping rules',()=>inspectDraft(true),'gfs-retry-check').hidden=!inspectionError || conflict;
            if(loaded && !initialized){updateStatus();return;}
            const classic=options.getConfig().distributors?.[distributor]?.shipping || {};
            const hasClassic=['flat_rate','price_based_shipping','insurance'].some(key=>key in classic);
            if(hasClassic || !model)pendingMigrations.get(owner)?.delete(distributor);
            const staged=pendingMigrations.get(owner)?.get(distributor);
            if(staged){
                wizardSteps(host,2,node);
                const notice=node(host,'div',undefined,'gfs-migration-notice');notice.setAttribute('role','status');
                node(notice,'p','Review these shipping rules, then click Save Changes. Nothing is saved yet.');
                notice.tabIndex=-1;
            }
            if (!model || hasClassic) {
                const migration=node(host,'section',undefined,'gfs-migration');
                wizardSteps(migration,1,node);
                const preview=node(migration,'div');preview.setAttribute('aria-live','polite');
                const isCurrent=()=>!disposed && host.isConnected && migration.isConnected && (!options.getAccount || options.getAccount()===owner);
                function checkSnapshot(configuration) {
                    if (JSON.stringify(shippingConfig(options.getConfig(),distributor)) !== JSON.stringify(configuration))
                        throw new Error('Shipping settings changed while importing. Import again to use the current settings.');
                }
                function back() {
                    preview.replaceChildren();status.textContent='';load.hidden=false;load.focus();
                }
                function requestDefault(configuration,previewState,limitChoice) {
                    load.hidden=true;preview.replaceChildren();status.textContent='';
                    node(preview,'h3','Add a default shipping rule');
                    node(preview,'p','Some products or fulfillment modes are not covered. Set the cost to use when no rule matches.');
                    const amountBox=node(preview,'div',undefined,'gfs-migration-default');
                    let amount=null;
                    const valid=()=>typeof amount==='number' && Number.isFinite(amount) && amount>=0;
                    const input=field(amountBox,'Default shipping cost ($)',amount,value=>{amount=value;add.disabled=!valid();},'number');
                    const hint=node(preview,'p','This will become the last rule, named “'+previewState.default_rule.name+'”. You can edit it after import. Enter 0 for free shipping.','gfs-migration-hint');
                    hint.id='gfs-default-hint-'+(++nextId);input.setAttribute('aria-describedby',hint.id);
                    const actions=node(preview,'div',undefined,'gfs-migration-actions');
                    const add=button(actions,'Import',()=>{if(valid())review(configuration,amount,limitChoice);},'gfs-primary');
                    add.disabled=true;
                    button(actions,'Back',back);
                    input.focus();
                }
                function requestLimitChoice(configuration, limit) {
                    load.hidden=true;preview.replaceChildren();status.textContent='';
                    const title=node(preview,'h3','Does shipping have an upper cost limit?');title.tabIndex=-1;title.focus();
                    const maximum=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(limit.maximum);
                    node(preview,'p',`Your current rules stop at ${maximum}. Was this a real limit or a placeholder?`);
                    node(preview,'p','“No upper limit” extends the same rates to higher-cost products.');
                    const actions=node(preview,'div',undefined,'gfs-migration-actions');
                    button(actions,'No upper limit',()=>review(configuration,null,'remove'),'gfs-primary');
                    button(actions,'Keep '+maximum+' limit',()=>review(configuration,null,'keep'));
                    button(actions,'Back',back);
                }
                async function review(configuration,defaultCost=null,limitChoice=null) {
                    if(loading || !isCurrent())return;
                    const pendingControls=[load,...preview.querySelectorAll('button,input')];
                    pendingControls.forEach(control=>{control.disabled=true;});
                    loading=true;status.textContent='Loading shipping settings…';
                    try {
                        checkSnapshot(configuration);
                        const response=inspection(await send({configuration,distributor,migrate_settings:true,...(limitChoice?{legacy_limit_choice:limitChoice}:{}),...(defaultCost!==null ? {default_shipping_cost:defaultCost} : {})}));
                        if(!isCurrent())return;
                        checkSnapshot(configuration);
                        const importedModel=response.model;
                        const previewState=response.editor;
                        if(response.conflicts?.length && options.navigate){
                            preview.replaceChildren();
                            button(preview,'Review WooCommerce class',()=>options.navigate('woo'));
                        }
                        if(!limitChoice && previewState.legacy_upper_limit){requestLimitChoice(configuration,previewState.legacy_upper_limit);return;}
                        if(defaultCost===null && previewState.request_default){requestDefault(configuration,previewState,limitChoice);return;}
                        if(response.errors.length || !importedModel)throw new Error(response.errors.join(' ') || 'The migration did not return shipping rules.');
                        if(!response.migration?.ready || !Array.isArray(response.changes) || !previewState.editable)
                            throw new Error('Shipping migration is unavailable. Update the backend before migrating classic settings.');
                        if(limitChoice==='remove' && !response.migration_selection)
                            throw new Error('The backend did not confirm the upper-limit change. Update the backend and import again.');
                        const defaultRule=previewState.added_default_rule_id ? importedModel.rules.find(rule=>rule.id===previewState.added_default_rule_id) : null;
                        if(defaultCost!==null && (!defaultRule || defaultRule.outputs?.supplier_cost?.amount!==defaultCost))
                            throw new Error('The migration did not include your default amount. Import again before continuing.');
                        const config=applyChanges(options.getConfig(),response.changes);
                        options.setConfig(config);expectedSaved=savedSignature();
                        if(!pendingMigrations.has(owner))pendingMigrations.set(owner,new Map());
                        pendingMigrations.get(owner).set(distributor,{...copy(response.migration),distid,draft_id:uid()});
                        if(response.migration_selection){
                            if(!migrationChoices.has(owner))migrationChoices.set(owner,new Map());
                            migrationChoices.get(owner).set(distributor,copy(response.migration_selection));
                        }else migrationChoices.get(owner)?.delete(distributor);
                        if(defaultRule)controller.openRule=defaultRule.id;
                        model=copy(importedModel);editorState=response.editor;serverErrors=response.errors;
                        automaticNames.clear();for(const id of editorState.automatic_rule_ids)automaticNames.add(id);
                        loaded=true;initialized=true;touched=true;
                        checkedRevision=++revision;checkedSaved=expectedSaved;render();
                        host.querySelector('.gfs-migration-notice')?.focus();
                    } catch(error) {
                        if(isCurrent())status.textContent=error.message;
                    } finally {
                        loading=false;pendingControls.forEach(control=>{control.disabled=false;});
                    }
                }
                const load=button(migration,'Import',()=>review(shippingConfig(options.getConfig(),distributor)),'gfs-review gfs-primary');
                updateStatus();return;
            }
            if(!editorState?.editable){updateStatus();return;}
            const toolbar=node(host,'div',undefined,'gfs-add-rule');
            const addDefault=button(toolbar,'Add default shipping rule',()=>{
                const rule=copy(editorState.default_rule);rule.id+='_'+uid();
                model.rules.push(rule);automaticNames.add(rule.id);
                controller.openRule=rule.id;dirty();render();
            },'gfs-primary gfs-add-default');
            addDefault.hidden=!editorState.needs_default;
            button(toolbar,'Add shipping rule',()=>{
                const rule=copy(editorState.new_rule);rule.id+='_'+uid();
                automaticNames.add(rule.id);
                storeOrder([{rule,shipment:true},...orderedRules()]);controller.openRule=rule.id;dirty();render();
            },'gfs-target-add');
            const list=node(host,'div',undefined,'gfs-rule-list');
            const ruleOrderHelp=node(host,'small');
            node(ruleOrderHelp,'strong','Rules run from top to bottom.');
            ruleOrderHelp.append(' Earlier rules cover matching products; later rules cover the rest.');
            orderedRules().forEach(({rule,shipment},index)=>{
                if(shipment)renderShipmentRule(list,rule,index);
                else if(rule.outputs.supplier_cost)renderRule(list,rule,index);
            });
            if(staged){
                for(const change of staged.pricing_changes || [])node(host,'p','Product pricing may change: shipping input '+money(change.before)+' → '+money(change.after)+'.','gfs-migration-hint');
                checkoutNotice(host,staged,node,options);
            }
            list.querySelectorAll('.gfs-rule-grip').forEach(handle=>{handle.disabled=list.children.length<2;});
            updateStatus();

        }
        render();controller.ready=loaded?inspectDraft():Promise.resolve(true);return controller;
    }
    async function prepareSave(){
        const errors=[];errors.groups=[];
        for(const [host,controller] of controllers){
            if(!host.isConnected && (!controller.hasChanges || !controller.currentAccount)){
                controller.dispose();controllers.delete(host);continue;
            }
            // Name the distributor: the save dialog shows these outside the editor.
            const found=await controller.prepare();
            if(found.length)errors.groups.push({distributor:controller.distributor,errors:found});
            errors.push(...found.map(error=>controller.distributor+': '+error));
            if(!host.isConnected && !errors.length){controller.dispose();controllers.delete(host);}
        }
        return errors;
    }
    return {mount,prepareSave,saveMigrations,migrationsSaved,shippingConfig,controls,ruleSummary,configurationLoaded,hasPendingMigrations,pendingForSave};
}));
