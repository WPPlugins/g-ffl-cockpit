/* Customer shipping belongs to targets; supplier expenses belong to distributors. */
(function (root) {
    'use strict';
    const copy=value=>JSON.parse(JSON.stringify(value)), editors=new Map();
    let sequence=0;
    function mount(host, options) {
        for (const [element,controller] of editors) if(!element.isConnected || element===host){controller.dispose();editors.delete(element);}
        const path=['targets','gunbroker','shipping_charges'];
        const owner=options.getAccount?.();
        const current=()=>!options.getAccount || options.getAccount()===owner;
        const read=config=>path.reduce((value,key)=>value?.[key],config);
        let schedule=copy(read(options.getConfig()) || {rules:[]});
        for(const rule of schedule.rules)delete rule.enabled;
        const ui=root.GFFCShippingModel.controls(host,options);
        const {node,button,field,selector}=ui;
        function summary(rule){
            const c=rule.conditions || {},parts=[typeof rule.amount==='number'?'$'+rule.amount.toFixed(2):'Amount required',c.distributors?.length?c.distributors.join(', '):'All distributors'];
            if(c.price?.min!==undefined)parts.push('cost ≥ $'+c.price.min);
            if(c.price?.max!==undefined)parts.push('cost '+(c.price.max_inclusive===false?'<':'≤')+' $'+c.price.max);
            if(c.product_classes?.length)parts.push(c.product_classes.join(', '));
            if(rule.insurance_per_hundred)parts.push('$'+rule.insurance_per_hundred+' insurance per $100');
            return parts.join(' · ');
        }
        let openId=null, disposed=false;
        host.classList.add('gffc-shipping-model');
        const controller={dispose:()=>{disposed=true;ui.dispose()}};
        editors.set(host,controller);
        function write() {
            if(disposed || !current())return;
            const config=options.getConfig();
            let parent=config;
            for(const key of path.slice(0,-1))parent=parent[key] ||= {};
            if(options.externalDefault){
                const latest=read(config);
                if(latest && 'default' in latest)schedule.default=latest.default;else delete schedule.default;
            }
            parent[path.at(-1)]=copy(schedule);options.setConfig(config);
            const status=host.querySelector('[role="alert"]');if(status)status.textContent=validate(schedule).join(' ');
            schedule.rules.forEach((rule,index)=>{const output=host.querySelector('[data-rule-index="'+index+'"] .gfs-rule-outcome');if(output)output.textContent=summary(rule)});
        }
        function icon(parent,label,kind,action) {
            const b=button(parent,'',event=>{event.preventDefault();event.stopPropagation();action?.()},'gfs-icon-button'+(kind==='trash-alt'?' gfs-rule-delete':''));
            b.title=label;b.setAttribute('aria-label',label);node(b,'i',undefined,'fas fa-'+kind);return b;
        }
        function move(id,to) {
            const from=schedule.rules.findIndex(rule=>rule.id===id);
            if(to<0 || to>=schedule.rules.length || from===to)return;
            schedule.rules.splice(to,0,schedule.rules.splice(from,1)[0]);write();render();
            host.querySelector(`[data-rule-index="${to}"] .gfs-rule-grip`)?.focus();
        }
        function render() {
            host.replaceChildren();
            node(host,'p',options.description,'gfs-target-description');
            node(host,'small','First matching rate wins. No filters means all products without a matching profile.');
            node(host,'p',validate(schedule).join(' '),'gfs-errors').setAttribute('role','alert');
            if(!options.externalDefault){
            const defaultInput=field(host,'Default shipping charge ($)',schedule.default,value=>{
                if(value===null)delete schedule.default;else schedule.default=value;write();
            },'number');
            defaultInput.placeholder='Enter amount';
            node(host,'small','Required to activate GunBroker. Used when no rate matches. Enter $0 for free shipping.');
            }
            button(host,options.addLabel || 'Add shipping charge rule',()=>{
                const entered=root.prompt('Enter shipping rate name (ex: Standard, Expedited):');
                if(entered===null || !entered.trim())return;
                const name=entered.trim();
                const rule={id:'target_shipping_'+Date.now()+'_'+(++sequence),name,conditions:{},amount:null};
                schedule.rules.unshift(rule);openId=rule.id;write();render();
            },'gfs-primary gfs-target-add');
            const list=node(host,'div',undefined,'gfs-rule-list');
            schedule.rules.forEach((rule,index)=>{
                const card=node(list,'details',undefined,'gfs-rule');card.dataset.ruleIndex=index;card.open=rule.id===openId;
                card.addEventListener('toggle',()=>{if(card.open)openId=rule.id});
                const header=node(card,'summary'),label=node(header,'span',undefined,'gfs-rule-label');
                const title=node(label,'span',rule.name,'gfs-rule-title');node(label,'small',summary(rule),'gfs-rule-outcome');
                const actions=node(header,'div',undefined,'gfs-tools');actions.addEventListener('click',e=>e.stopPropagation());
                icon(actions,'Duplicate rule','copy',()=>{const duplicate=copy(rule);duplicate.id='target_shipping_'+Date.now()+'_'+(++sequence);duplicate.name+=' (copy)';schedule.rules.splice(index+1,0,duplicate);openId=duplicate.id;write();render()});
                icon(actions,'Delete rule','trash-alt',()=>{if(window.confirm('Delete “'+rule.name+'”?')){schedule.rules.splice(index,1);write();render()}});
                const grip=icon(actions,'Reorder rule','bars');grip.classList.add('gfs-rule-grip');grip.title='Drag to reorder, or use the arrow keys';
                grip.addEventListener('keydown',event=>{if(['ArrowUp','ArrowDown'].includes(event.key)){event.preventDefault();move(rule.id,index+(event.key==='ArrowUp'?-1:1))}});
                const body=node(card,'div',undefined,'gfs-rule-body'),grid=node(body,'div',undefined,'gfs-grid');
                field(grid,'Rule name',rule.name,value=>{rule.name=value;title.textContent=value;write()});
                const amount=field(grid,'Shipping charge ($)',rule.amount,value=>{rule.amount=value;write()},'number');
                amount.placeholder='Enter amount; 0 means free';
                const filters=node(body,'div',undefined,'gfs-grid');
                for(const [key,label] of [['distributors','Distributors'],['product_classes','Product classes'],['categories','Categories'],['brands','Brands'],['upcs','UPCs']]) {
                    const box=node(filters,'fieldset');node(box,'legend',label);
                    selector(box,key,label,()=>rule.conditions[key] || [],values=>{if(values.length)rule.conditions[key]=values;else delete rule.conditions[key];write()});
                }
                const range=node(body,'div',undefined,'gfs-grid');
                for(const [key,label] of [['min','Minimum distributor cost ($)'],['max','Maximum distributor cost ($)']])field(range,label,rule.conditions.price?.[key],value=>{
                    rule.conditions.price ||= {max_inclusive:false};if(value===null)delete rule.conditions.price[key];else rule.conditions.price[key]=value;write();
                },'number');
                const rangeHint=node(body,'p',rule.conditions.price?.max_inclusive===false || !rule.conditions.price ?
                    'Shipping applies when: cost ≥ Min Cost AND cost < Max Cost' :
                    'Shipping applies when: cost ≥ Min Cost AND cost ≤ Max Cost','gfs-range-help');
                rangeHint.id='gfs-target-range-hint-'+(++sequence);
                for(const input of range.querySelectorAll('input'))input.setAttribute('aria-describedby',rangeHint.id);
                field(body,'Insurance per $100 of distributor cost ($)',rule.insurance_per_hundred,value=>{if(value===null)delete rule.insurance_per_hundred;else rule.insurance_per_hundred=value;write()},'number');
            });
            if(root.jQuery?.fn.sortable)root.jQuery(list).sortable({handle:'.gfs-rule-grip',axis:'y',tolerance:'pointer',distance:6,
                forcePlaceholderSize:true,placeholder:'gfs-rule gfs-sort-placeholder',
                helper:(_event,item)=>{const helper=item.clone();helper.removeAttr('open');helper.width(item.width());return helper},
                update:(_event,event)=>move(schedule.rules[Number(event.item.attr('data-rule-index'))].id,event.item.index())});
        }
        render();return controller;
    }
    function validate(schedule) {
        const errors=[],numeric=value=>typeof value==='number' && Number.isFinite(value) && value>=0;
        if(!schedule || !Array.isArray(schedule.rules))return ['Shipping rules must be a list.'];
        if('default' in schedule && !(numeric(schedule.default)))errors.push('Enter a valid default shipping value.');
        const ids=new Set();
        for(const rule of schedule.rules){
            if('enabled' in rule)errors.push(rule.name+': remove the enabled field; GunBroker shipping rates are active whenever they exist.');
            if(!rule.id || ids.has(rule.id) || !rule.name?.trim())errors.push('Each shipping rule needs a name and unique ID.');ids.add(rule.id);
            if(!(numeric(rule.amount)))errors.push(rule.name+': enter a valid shipping value.');
            if('insurance_per_hundred' in rule && !numeric(rule.insurance_per_hundred))errors.push(rule.name+': enter valid insurance.');
            const range=rule.conditions?.price || {};
            if(Object.entries(range).some(([key,value])=>key==='max_inclusive'?typeof value!=='boolean':!['min','max'].includes(key) || !numeric(value)) || range.min>range.max ||
                (range.max_inclusive===false && range.max!==undefined && (range.min??0)===range.max))errors.push(rule.name+': enter a valid distributor-cost range.');
        }
        return errors;
    }
    function validateConfig(config) {
        const errors=[];
        if(config.targets?.gunbroker?.shipping_charges)errors.push(...validate(config.targets.gunbroker.shipping_charges));
        return errors;
    }
    function mountGunBroker(host, options) {
        editors.get(host)?.dispose();
        const owner=options.getAccount?.(),ui=root.GFFCShippingModel.controls(host,options);
        const {node,button,field}=ui;let disposed=false,ratesController;
        host.replaceChildren();host.classList.add('gffc-shipping-model','gfs-gunbroker-shipping');
        const controller={dispose:()=>{disposed=true;ui.dispose();ratesController?.dispose()}};
        editors.set(host,controller);
        node(host,'p','Set customer rates here or link GunBroker shipping profiles. Matching profiles take priority.');
        node(host,'p','Rates here apply to new listings. Review existing listings in GunBroker after changing shipping.','gfs-checkout-action');
        const help=node(host,'details',undefined,'gfs-shipping-help');
        node(help,'summary','Compare methods and set up shipping');
        const helpBody=node(help,'div',undefined,'gfs-shipping-help-body');
        helpBody.innerHTML = `
            <table aria-label="Shipping profiles and shipping rates comparison">
                <thead><tr><th scope="col">Shipping profiles</th><th scope="col">Shipping rates</th></tr></thead>
                <tbody>
                    <tr><td>Create the shipping terms in GunBroker and assign their profile ID here.</td><td>Enter a shipping charge here and choose the products it applies to.</td></tr>
                    <tr><td>Useful for first/additional-item charges, sale-price tiers, and multiple shipping services.</td><td>Useful for simple charges, such as $20 for selected rifles, with optional insurance.</td></tr>
                    <tr><td>Reuse a profile across many listings and maintain its charges in GunBroker.</td><td>FFL Cockpit sends the calculated dollar charge with each matching listing. These rules do not define combined-order discounts.</td></tr>
                </tbody>
            </table>
            <p><strong>Why use a profile?</strong> It can account for multiple items instead of using the same charge for every purchase. For example, a First Item Plus profile with $15 for the first item and $3 for each additional item charges $21 for three items, before any handling or insurance.</p>
            <p><strong>Set up a shipping profile</strong></p>
            <ol>
                <li>In GunBroker, open <strong>Welcome → Toolbox → Listing Tools → Shipping Profiles</strong>.</li>
                <li>Create and name a profile. Choose First Item Plus or Sale Price, enable the shipping services you offer, enter their charges, and save. Add handling or insurance if needed.</li>
                <li>Use <strong>More Options → Test Profiles</strong> to check sample purchases.</li>
                <li>Back here, choose <strong>Shipping profiles → Add Shipping Profile</strong>. Name the rule, enter the numeric GunBroker <strong>Profile ID</strong>, choose the matching products, and save your FFL Cockpit configuration. This links an existing GunBroker profile; it does not create one there.</li>
            </ol>
            <p>Changing a profile assignment here applies to new listings. To change an existing listing's assignment, edit it in GunBroker where allowed. Updating a profile's charges in GunBroker is separate from changing which profile a listing uses.</p>
            <p>Weight profiles require listing weights. FFL Cockpit's distributor listings do not currently send shipping weights, so use First Item Plus or Sale Price for these listings.</p>
            <p><strong>To use rates instead:</strong> choose <strong>Shipping rates → Add Shipping Rate</strong>, enter the charge and product filters, then save. Product cost filters use distributor cost. Set the shared fallback for products without a matching profile or rate.</p>
            <p><a href="https://support.gunbroker.com/hc/en-us/articles/223762568-Creating-and-Testing-Shipping-Profiles" target="_blank" rel="noopener">GunBroker's profile setup and testing guide</a> · <a href="https://support.gunbroker.com/hc/en-us/articles/223764848-Assigning-Shipping-Profiles-to-Listings" target="_blank" rel="noopener">Assign profiles to existing listings</a></p>`;
        const tabs=node(host,'div',undefined,'gfs-shipping-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','GunBroker shipping setup');
        const views={profiles:options.profilePanel || document.createElement('div'),rates:document.createElement('div')};
        const controls={},id='gfs-gb-shipping-'+(++sequence);
        for(const [key,label] of [['profiles','Shipping profiles'],['rates','Shipping rates']]){
            const tab=button(tabs,label,()=>show(key));tab.id=id+'-'+key+'-tab';tab.setAttribute('role','tab');
            tab.setAttribute('aria-controls',id+'-'+key);controls[key]=tab;
            const view=views[key];view.id=id+'-'+key;view.classList.add('gfs-shipping-view');view.setAttribute('role','tabpanel');
            view.setAttribute('aria-labelledby',tab.id);host.append(view);
            tab.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key)){
                event.preventDefault();const next=event.key==='Home'?'profiles':event.key==='End'?'rates':key==='profiles'?'rates':'profiles';show(next);controls[next].focus();
            }});
        }
        function show(key){for(const name of Object.keys(views)){views[name].hidden=name!==key;controls[name].setAttribute('aria-selected',String(name===key));controls[name].tabIndex=name===key?0:-1}}
        options.renderProfiles?.(views.profiles);
        ratesController=mount(views.rates,{...options,externalDefault:true,addLabel:'Add Shipping Rate',
            description:'Set customer shipping rates for products without a matching profile.'});
        const fallback=node(host,'div',undefined,'gfs-gb-fallback');
        const status=node(fallback,'p','','gfs-errors');status.setAttribute('role','alert');
        const input=field(fallback,'Fallback shipping charge ($)',options.getConfig().targets?.gunbroker?.shipping_charges?.default,value=>{
            if(disposed || (options.getAccount && options.getAccount()!==owner))return;
            const config=options.getConfig();config.targets.gunbroker.shipping_charges ||= {rules:[]};
            const schedule=config.targets.gunbroker.shipping_charges;
            if(value===null)delete schedule.default;else schedule.default=value;
            options.setConfig(config);status.textContent=validate(schedule).join(' ');
        },'number');
        input.placeholder='Enter amount';
        node(fallback,'small','Required to activate GunBroker. Used when no profile or rate matches. Enter $0 for free shipping.');
        const config=options.getConfig(),hasProfiles=Object.keys(config.targets?.gunbroker?.shipping_profiles || {}).length>0;
        show(!hasProfiles && config.targets?.gunbroker?.shipping_charges?.rules?.length?'rates':'profiles');
        return controller;
    }
    function applySavedSettings(config,submitted,saved) {
        // Reconcile only unchanged fields: preserve edits made during the save.
        function apply(path,value) {
            const read=object=>path.reduce((part,key)=>part?.[key],object);
            if(JSON.stringify(read(config))!==JSON.stringify(read(submitted)))return;
            if(value===null || value===undefined){
                const parent=path.slice(0,-1).reduce((part,key)=>part?.[key],config);
                if(parent)delete parent[path.at(-1)];return;
            }
            let parent=config;for(const key of path.slice(0,-1))parent=parent[key] ||= {};
            parent[path.at(-1)]=copy(value);
        }
        for(const [name,shipping] of Object.entries(saved.distributors))for(const key of ['cost_model','flat_rate','price_based_shipping','insurance','migration'])apply(['distributors',name,'shipping',key],shipping[key]);
        apply(['targets','gunbroker','shipping_charges'],saved.gunbroker_charges);
        if(Object.prototype.hasOwnProperty.call(saved,'woo_classes'))apply(['targets','woo','shipping_classes'],saved.woo_classes);
        return config;
    }
    root.GFFCTargetShipping={mount,mountGunBroker,validateConfig,applySavedSettings};
}(window));
