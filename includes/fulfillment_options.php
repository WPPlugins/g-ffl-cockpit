<?php
// no outside access
if (!defined('WPINC')) die('No access outside of wordpress.');

use Automattic\WooCommerce\Internal\DataStores\Orders\CustomOrdersTableController;
add_action('add_meta_boxes', 'g_ffl_cockpit_fulfillment_options_box');
function g_ffl_cockpit_fulfillment_options_box()
{
    $screen = wc_get_container()->get( CustomOrdersTableController::class )->custom_orders_table_usage_is_enabled()
    ? wc_get_page_screen_id( 'shop-order' )
    : 'shop_order';

    add_meta_box(
        'g_ffl_cockpit_fulfillment_options_box',
        __('FFL Cockpit', 'g-ffl-cockpit'),
        'g_ffl_cockpit_fulfillment_options_html',
        $screen,
        'normal',
        'high'
    );
}

function g_ffl_cockpit_fulfillment_options_html($post_or_order_object)
{
    $order = ( $post_or_order_object instanceof WP_Post ) ? wc_get_order( $post_or_order_object->ID ) : $post_or_order_object;
    $aKey = get_option('g_ffl_cockpit_key');
    $orderId = $order->get_id();
    // REST URL + nonce for the FFL Cockpit internal cart endpoint (used by the
    // Add to Cart button in this metabox). The cart endpoints require admin
    // capability checks, which order-edit users already satisfy.
    $cockpit_rest_url = esc_url_raw(rest_url('fflcockpit/v1'));
    $cockpit_rest_nonce = wp_create_nonce('wp_rest');
    $cockpit_cart_enabled = current_user_can('manage_woocommerce') || current_user_can('manage_options');
    // Deep-link the "View Cart" affordance straight to the Product Search Cart tab.
    $cockpit_cart_url = admin_url('admin.php?page=g-ffl-cockpit-settings&open_tab=cart');

    // Enqueue Font Awesome for this admin page
    wp_enqueue_style('font-awesome-fulfillment', plugin_dir_url(__FILE__) . '../admin/css/fa.css', array(), '6.0.0-beta3');
    wp_enqueue_style('gffc-fulfillment-confirmation', plugin_dir_url(__FILE__) . '../admin/css/gffc-fulfillment-confirmation.css', array(), (string) filemtime(__DIR__ . '/../admin/css/gffc-fulfillment-confirmation.css'));
    wp_enqueue_script('gffc-fulfillment-confirmation', plugin_dir_url(__FILE__) . '../admin/js/gffc-fulfillment-confirmation.js', array(), (string) filemtime(__DIR__ . '/../admin/js/gffc-fulfillment-confirmation.js'), true);

    // Customer identity signals used by the crowdsourced fraud database check.
    // Shipping address = where the criminal wants the item sent (drop point);
    // billing address = the stolen cardholder's (victim's) address, the one
    // thing a fraudster can't rotate while the card still works. IP is captured
    // as corroborating evidence. Fall back to billing when there is no shipping
    // address on the order.
    $gffc_fraud_customer = array(
        'order_source'       => 'woocommerce',
        'order_id'           => $orderId,
        'shipping_name'      => trim($order->get_shipping_first_name() . ' ' . $order->get_shipping_last_name()),
        'shipping_address_1' => $order->get_shipping_address_1(),
        'shipping_address_2' => $order->get_shipping_address_2(),
        'shipping_city'      => $order->get_shipping_city(),
        'shipping_state'     => $order->get_shipping_state(),
        'shipping_postcode'  => $order->get_shipping_postcode(),
        'shipping_country'   => $order->get_shipping_country(),
        'email'              => $order->get_billing_email(),
        'phone'              => $order->get_billing_phone(),
        'ip_address'         => $order->get_customer_ip_address(),
        'billing_name'       => trim($order->get_billing_first_name() . ' ' . $order->get_billing_last_name()),
        'billing_address_1'  => $order->get_billing_address_1(),
        'billing_address_2'  => $order->get_billing_address_2(),
        'billing_city'       => $order->get_billing_city(),
        'billing_state'      => $order->get_billing_state(),
        'billing_postcode'   => $order->get_billing_postcode(),
        'billing_country'    => $order->get_billing_country(),
        // FFL-destination orders ship to a licensed dealer's premises — they are
        // never recorded in the fraud database and their shipping address is
        // excluded from matching (billing/email/phone still match).
        'shipping_is_ffl'    => (bool) $order->get_meta('_shipping_fflno'),
    );
    if ($gffc_fraud_customer['shipping_name'] === '') {
        $gffc_fraud_customer['shipping_name'] = $gffc_fraud_customer['billing_name'];
    }
    if ($gffc_fraud_customer['shipping_address_1'] === '' || $gffc_fraud_customer['shipping_address_1'] === null) {
        $gffc_fraud_customer['shipping_address_1'] = $order->get_billing_address_1();
        $gffc_fraud_customer['shipping_address_2'] = $order->get_billing_address_2();
        $gffc_fraud_customer['shipping_city']      = $order->get_billing_city();
        $gffc_fraud_customer['shipping_state']     = $order->get_billing_state();
        $gffc_fraud_customer['shipping_postcode']  = $order->get_billing_postcode();
        $gffc_fraud_customer['shipping_country']   = $order->get_billing_country();
    }
    // Items on the order (with UPCs) — stored on fraud reports as evidence and
    // used as a corroborating "same items as reported fraud" indicator.
    $gffc_fraud_customer['order_items'] = array_values(array_filter(array_map(function($item) {
        $product = $item->get_product();
        if (!$product) return null;
        return array(
            'upc'   => get_post_meta($product->get_id(), 'upc', true),
            'sku'   => $product->get_sku(),
            'name'  => $item->get_name(),
            'qty'   => $item->get_quantity(),
            'price' => $item->get_total(),
        );
    }, $order->get_items())));

    echo '
        <div class="table-container" style="position: relative;">
            <div class="overlay" id="fulfillment_options_overlay" style="display:flex;position: absolute;top: 0;left: 0;width: 100%;height: 100%;background-color: rgba(255, 255, 255, 0.7);justify-content: center;align-items: center;">
                <div class="loader" style="border: 8px solid #f3f3f3;border-top: 8px solid #3498db;border-radius: 50%;width: 50px;height: 50px;animation: spin 1s linear infinite;"></div>
            </div>
            <table style="width:100%;table-layout:fixed;">
                <tr>
                    <td align="right">
                        <div style="width:99%;padding:5px;" id="fulfillment_status"></div>
                    </td>
                </tr>
                <tr>
                    <td>
                        <div id="gffc_fraud_alert"></div>
                        <div id="gffc_fraud_alert_mini"></div>
                    </td>
                </tr>
                <tr>
                    <td style="font-weight:bold;">
                        <div class="gffc-fulfillment-heading">
                            <span>Fulfillment Options</span>
                        </div>
                    </td>
                </tr>
                <tr>
                    <td align="center">
                        <div class="fulfillment_grid" id="product_fulfillment_table"></div>  
                    </td>
                </tr>
                <tr>
                    <td>
                        <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:16px; flex-wrap:wrap; margin-top:12px;">
                            <div id="gffc_cockpit_cart_actions" style="display:flex; align-items:center; gap:6px;">
                                ' . ($cockpit_cart_enabled ? '<button style="background-color:#d1fae5;color:#065f46;border:1px solid #9ca3af;display:none;" id="add_to_cockpit_cart_button" class="button alt" onclick="addToCockpitCart();">Add to Cart</button><a id="view_cockpit_cart_link" href="' . esc_url($cockpit_cart_url) . '" style="display:none;text-decoration:none;color:#065f46;background:#ecfdf5;border:1px solid #6ee7b7;padding:5px 12px;border-radius:4px;font-size:13px;" title="Open the FFL Cockpit cart in Product Search">View Cart &rarr;</a>' : '') . '
                            </div>
                            <div id="gffc_distributor_order_actions" role="group" aria-label="Distributor order options">
                                <section class="gffc-order-option" data-mode="ship_to_store" aria-labelledby="gffc-store-title">
                                    <div class="gffc-order-option-heading">
                                        <span class="gffc-order-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 10V6l2-3h14l2 3v4M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0M4 13v8h16v-8M9 21v-6h6v6"/></svg></span>
                                        <label id="gffc-store-title"><input type="radio" name="gffc_fulfillment_mode" value="ship_to_store" onchange="gffcChooseFulfillmentMode(this.value);"> Ship to store</label>
                                        <button type="button" class="button gffc-select-best-options" title="Select best ship-to-store options" aria-label="Select best ship-to-store options" onclick="gffcSelectBestOptions(\'ship_to_store\');" disabled><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3a9 9 0 1 0 9 9M7 12l3 3 6-6M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1z"/></svg></button>
                                    </div>
                                    <div class="gffc-best-options-status" role="status"></div>
                                    <div class="gffc-order-estimate" aria-live="polite">
                                        <div class="gffc-order-costs" hidden>
                                            <div><span>Est. shipping</span><b data-cost="shipping">&mdash;</b></div>
                                            <div><span>Est. total</span><b data-cost="total">&mdash;</b></div>
                                        </div>
                                        <p class="gffc-order-estimate-note">Choose a shipping option and select items.</p>
                                    </div>
                                    <button type="button" disabled id="ship_to_store_order_button" class="button gffc-create-order" aria-label="Create ship-to-store order" onclick="createOrder(true);">Create order <span aria-hidden="true">&rarr;</span></button>
                                </section>
                                <section class="gffc-order-option" data-mode="dropship" aria-labelledby="gffc-dropship-title">
                                    <div class="gffc-order-option-heading">
                                        <span class="gffc-order-option-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 16H2V4h12v12H8m6-9h4l4 5v4h-2m-6 0h2M14 12h8"/><circle cx="5.5" cy="17" r="2.5"/><circle cx="18" cy="17" r="2.5"/></svg></span>
                                        <label id="gffc-dropship-title"><input type="radio" name="gffc_fulfillment_mode" value="dropship" onchange="gffcChooseFulfillmentMode(this.value);"> Drop-ship</label>
                                        <button type="button" class="button gffc-select-best-options" title="Select best drop-ship options" aria-label="Select best drop-ship options" onclick="gffcSelectBestOptions(\'dropship\');" disabled><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3a9 9 0 1 0 9 9M7 12l3 3 6-6M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1z"/></svg></button>
                                    </div>
                                    <div class="gffc-best-options-status" role="status"></div>
                                    <div class="gffc-order-estimate" aria-live="polite">
                                        <div class="gffc-order-costs" hidden>
                                            <div><span>Est. shipping</span><b data-cost="shipping">&mdash;</b></div>
                                            <div><span>Est. total</span><b data-cost="total">&mdash;</b></div>
                                        </div>
                                        <p class="gffc-order-estimate-note">Choose a shipping option and select items.</p>
                                    </div>
                                    <button type="button" disabled id="create_order_button" class="button gffc-create-order" aria-label="Create drop-ship order" onclick="createOrder(false);">Create order <span aria-hidden="true">&rarr;</span></button>
                                </section>
                                <p class="gffc-order-estimate-help" id="gffc_selection_estimate_summary">Estimates reflect your selected items and quantities.</p>
                            </div>
                        </div>
                    </td>
                </tr>
                <tr><td>&nbsp;</td></tr>
                <tr>
                    <td style="font-weight:bold;">
                        Distributor Orders
                    </td>
                </tr>
                <tr>
                    <td align="center">
                        <div class="order_grid" id="distributor_order_table"></div>  
                    </td>
                </tr>
            </table>
        </div>';
    echo '
        <style>
            #product_fulfillment_table, #distributor_order_table { max-width: 100%; overflow-x: auto; }
            #product_fulfillment_table .gffc-shipping-column-heading { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
            #product_fulfillment_table .gffc-shipping-column-heading svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
            .gffc-fulfillment-heading { margin-bottom: 8px; }
            #gffc_distributor_order_actions .gffc-best-options-status { color: #52616b; font-size: 12px; font-weight: normal; line-height: 1.5; margin-bottom: 12px; }
            #gffc_distributor_order_actions .gffc-best-options-status:empty { display: none; }
            #gffc_distributor_order_actions {
                display: flex;
                align-items: stretch;
                flex: 0 1 680px;
                flex-wrap: wrap;
                gap: 12px;
                max-width: 100%;
                margin-left: auto;
                color: #263238;
                text-align: left;
            }
            #gffc_distributor_order_actions [hidden] { display: none !important; }
            #gffc_distributor_order_actions .gffc-order-option {
                display: flex;
                flex-direction: column;
                flex: 1 1 270px;
                min-width: 0;
                box-sizing: border-box;
                padding: 16px;
                border: 1px solid #d7dce0;
                border-radius: 10px;
                background: #fff;
                box-shadow: 0 2px 5px rgba(26, 35, 41, .04);
            }
            #gffc_distributor_order_actions .gffc-order-option.is-selected {
                border-color: #9bc888;
                box-shadow: inset 0 3px 0 #6cf549, 0 2px 5px rgba(26, 35, 41, .04);
            }
            #gffc_distributor_order_actions .gffc-order-option-heading {
                display: flex;
                align-items: center;
                gap: 8px;
                margin-bottom: 14px;
            }
            #gffc_distributor_order_actions .gffc-order-option-heading label {
                min-width: 0;
                margin: 0;
                padding: 0;
                color: #263238;
                font-size: 14px;
                font-weight: 600;
                line-height: 1.3;
                cursor: pointer;
            }
            #gffc_distributor_order_actions input[type=radio] { accent-color: #3f57e1; margin: 0 4px 0 0; vertical-align: middle; }
            #gffc_distributor_order_actions .gffc-order-option-icon {
                display: inline-flex;
                flex-shrink: 0;
                padding: 6px;
                border-radius: 7px;
                background: #f1f4f5;
                color: #52616b;
            }
            #gffc_distributor_order_actions svg {
                width: 18px;
                height: 18px;
                fill: none;
                stroke: currentColor;
                stroke-width: 1.6;
                stroke-linecap: round;
                stroke-linejoin: round;
            }
            #gffc_distributor_order_actions .gffc-order-costs {
                display: grid;
                grid-template-columns: 1fr 1fr;
                gap: 12px;
                margin-bottom: 14px;
            }
            #gffc_distributor_order_actions .gffc-order-costs > div + div {
                padding-left: 12px;
                border-left: 1px solid #e5e8eb;
            }
            #gffc_distributor_order_actions .gffc-order-costs span {
                display: block;
                margin-bottom: 4px;
                color: #66727c;
                font-size: 12px;
                line-height: 1.4;
            }
            #gffc_distributor_order_actions .gffc-order-costs b {
                display: block;
                font-size: 20px;
                font-weight: 600;
                line-height: 1.2;
                font-variant-numeric: tabular-nums;
                overflow-wrap: anywhere;
            }
            #gffc_distributor_order_actions .gffc-order-estimate-note {
                margin: 0 0 12px;
                color: #66727c;
                font-size: 12px;
                line-height: 1.5;
                overflow-wrap: anywhere;
            }
            #gffc_distributor_order_actions .gffc-order-estimate-note.is-unavailable { color: #8a5318; }
            #gffc_distributor_order_actions .gffc-order-estimate-help {
                flex: 0 0 100%;
                margin: 0;
                color: #66727c;
                font-size: 12px;
                line-height: 1.5;
            }
            #gffc_distributor_order_actions .button {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                width: 100%;
                min-width: 0;
                min-height: 36px;
                height: auto;
                margin: auto 0 0;
                padding: 7px 12px;
                border: 1px solid #b7c0c7;
                border-radius: 6px;
                background: #fff;
                color: #34414b;
                box-shadow: none;
                font-size: 13px;
                font-weight: 600;
                line-height: 1.4;
                white-space: normal;
                text-align: left;
                transition: background .15s, border-color .15s;
            }
            #gffc_distributor_order_actions .button:hover { background: #f3f5f6; border-color: #70818d; }
            #gffc_distributor_order_actions .is-selected .gffc-create-order:enabled { background: #3f57e1; border-color: #3f57e1; color: #fff; }
            #gffc_distributor_order_actions .is-selected .gffc-create-order:enabled:hover { background: #3046c6; border-color: #3046c6; }
            #gffc_distributor_order_actions .gffc-select-best-options { flex: 0 0 32px; justify-content: center; width: 32px; height: 32px; min-height: 32px; margin: 0 0 0 auto; padding: 6px; background: #f5f7ff; border-color: #cbd3f5; color: #344bc2; cursor: pointer; }
            #gffc_distributor_order_actions .gffc-select-best-options:enabled:hover { background: #e9edff; border-color: #3f57e1; }
            #gffc_distributor_order_actions .button:focus-visible {
                outline: 2px solid #3973a8;
                outline-offset: 3px;
            }
            #gffc_distributor_order_actions .button:disabled {
                opacity: .6;
                cursor: not-allowed;
            }
            @keyframes gffcCockpitAddedPulse {
                0%   { transform: scale(1);    background-color: #d1fae5; }
                40%  { transform: scale(1.06); background-color: #34d399; color: #ffffff; border-color: #10b981; }
                100% { transform: scale(1);    background-color: #34d399; color: #ffffff; border-color: #10b981; }
            }
            #add_to_cockpit_cart_button.gffc-added-anim {
                animation: gffcCockpitAddedPulse 600ms ease-out forwards;
            }
            #view_cockpit_cart_link {
                transition: background-color 0.15s ease, color 0.15s ease, transform 0.2s ease;
            }
            #view_cockpit_cart_link:hover {
                background:#d1fae5 !important;
                color:#064e3b !important;
                transform: translateY(-1px);
            }
        </style>
        <script>
            // Define image base URL
            const imageBaseUrl = "' . esc_url(plugin_dir_url(__FILE__) . '../admin/images/') . '";
            // REST URL + nonce for FFL Cockpit internal cart (Add to Cart button below).
            const gffcCockpitRestBase = "' . esc_js($cockpit_rest_url) . '";
            const gffcCockpitRestNonce = "' . esc_js($cockpit_rest_nonce) . '";
            const gffcCockpitCartEnabled = ' . ($cockpit_cart_enabled ? 'true' : 'false') . ';
            const gffcCockpitCartUrl = "' . esc_js($cockpit_cart_url) . '";
            const gffcOrderReviewContext = ' . wp_json_encode(array(
                'orderNumber' => (string) $order->get_order_number(),
                'customer' => array(
                    'name' => trim($order->get_billing_first_name() . ' ' . $order->get_billing_last_name()),
                    'email' => $order->get_billing_email(),
                    'phone' => $order->get_billing_phone(),
                ),
                'order' => array(
                    'total' => (float) $order->get_total(),
                    'refunded' => (float) $order->get_total_refunded(),
                    'paid' => $order->is_paid() || (bool) $order->get_date_paid(),
                    'currency' => $order->get_currency(),
                    'status' => $order->get_status(),
                    'lineItems' => array_values(array_map(function($item) use ($order) {
                        $product = $item->get_product();
                        return array(
                            'sku' => $product ? $product->get_sku() : '',
                            'upc' => $product ? (string) get_post_meta($product->get_id(), 'upc', true) : '',
                            'quantity' => (float) $item->get_quantity(),
                            'refundedQuantity' => abs((float) $order->get_qty_refunded_for_item($item->get_id())),
                        );
                    }, $order->get_items())),
                ),
            ), JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) . ';

            function addFFlToHoldOrder(distid, distributor_order_id){
                if (window.confirm("Have you uploaded a copy of the FFL within the FFL Information section of this page? If so, hit Ok. Otherwise upload the FFL first, then try again.")){
                    try{
                        fetch("https://ffl-api.garidium.com", {
                            method: "POST",
                            headers: {
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                            "x-api-key": "',esc_attr($aKey),'",
                            },
                            body: JSON.stringify({"action": "add_ffl_to_hold_order", "data": {"api_key": "',esc_attr($aKey),'" , "order_id": ',esc_attr($orderId),', "distributor_order_id": distributor_order_id, "distid": distid}})
                        })
                        .then(response=>response.json())
                        .then(data=>{
                            if (!data.success["status"]){
                                alert("Failed to add FFL to hold-order, please make sure to upload the FFL documentation and try again. If this still fails, email the FFL documentation to your distributor sales rep and contact support@garidium.com so we can address the problem ASAP.");
                            }   
                            load_order_grid(data.fulfillment_orders); 
                        });
                    } catch (error) {
                        console.error(error);
                    }
                }
            }

            function createOrder(ship_to_store){
                const mode = ship_to_store ? "ship_to_store" : "dropship";
                const action = document.getElementById(ship_to_store ? "ship_to_store_order_button" : "create_order_button");
                if (gffcOrderPending || gffcOrderUnconfirmed || gffcFulfillmentMode !== mode || action.disabled) return;
                const selected = gffcSelectedFulfillmentItems();
                const selectionKey = JSON.stringify([mode, selected]);
                const scenario = gffcSelectionEstimate?.scenarios?.[mode];
                // A failed or unavailable estimate must not block ordering; the review dialog warns instead.
                const estimated = !!scenario?.available && scenario.complete !== false;
                if (!selected.length || selectionKey !== gffcSelectionKey || !(gffcSelectionEstimate || gffcEstimateFailed)) return;
                const checkboxes = Array.from(document.querySelectorAll("#product_fulfillment_table input[type=checkbox]:checked"));
                const reviewItems = selected.map((item, index) => {
                    const row = checkboxes[index].closest("tr");
                    let orderSku = "";
                    try { orderSku = JSON.parse(row.closest("tbody").dataset.orderItem || "{}").sku || ""; } catch (error) {}
                    return {...item, qty: item.quantity, name: row.cells[1].textContent.trim(),
                        orderSku, logoUrl: row.cells[0].querySelector("img")?.src || "",
                        unit_price: Number(row.dataset.unitPrice), ffl_req: row.dataset.fflRequired === "true"};
                });
                // Capture the exact items being reviewed, rather than rebuilding them at submission time.
                const orderItems = reviewItems.map(item => ({distid: item.distid, distsku: item.distsku,
                    upc: item.upc, ffl_req: item.ffl_req, qty: item.qty}));
                if (!window.GFFCFulfillmentConfirmation) {
                    document.getElementById("fulfillment_status").textContent = "The order review could not load. Refresh the page and try again.";
                    return;
                }
                gffcOrderPending = true;
                gffcUpdateOrderControls();
                try {
                    window.GFFCFulfillmentConfirmation.open({
                        ...gffcOrderReviewContext, mode, items: reviewItems, scenario: estimated ? scenario : null, trigger: action,
                        distributorOrders: gffcReviewDistributorOrders,
                        onClose: () => {
                            gffcOrderPending = false;
                            gffcUpdateOrderControls();
                        },
                        onSubmit: async () => {
                            if (selectionKey !== JSON.stringify([gffcFulfillmentMode, gffcSelectedFulfillmentItems()])) {
                                throw new Error("Your selection changed. Close this dialog and review the updated items before submitting.");
                            }
                            let data;
                            try {
                                const response = await fetch("https://ffl-api.garidium.com", {
                                method: "POST",
                                headers: {
                                    "Accept": "application/json",
                                    "Content-Type": "application/json",
                                    "x-api-key": "',esc_attr($aKey),'",
                                },
                                body: JSON.stringify({action: "place_distributor_order", data: {api_key: "',esc_attr($aKey),'",
                                    order_source: "woocommerce", order_id: ',esc_attr($orderId),', items: orderItems, ship_to_store}})
                                });
                                data = await response.json();
                                if (!response.ok || !data || typeof data.status !== "boolean") throw new Error("Unexpected response");
                            } catch (error) {
                                // The distributor may have accepted the order. Keep ordering locked
                                // until the page reloads with the current Distributor Orders.
                                gffcOrderUnconfirmed = true;
                                gffcReviewDistributorOrders = null;
                                document.getElementById("fulfillment_status").textContent = "The last order result could not be confirmed. Reload this page and check Distributor Orders before ordering again.";
                                throw new Error("The order result could not be confirmed. Check Distributor Orders and your distributor account before trying again. Reload this page first.");
                            }
                            // Clear only confirmed orders, including successful portions of a partial result.
                            const results = Array.isArray(data.distributor_results) ? data.distributor_results : [];
                            checkboxes.forEach((checkbox, index) => {
                                const item = orderItems[index];
                                const succeeded = data.status || results.some(result => result.success && result.distid === item.distid &&
                                    Array.isArray(result.items) && result.items.some(ordered => ordered.distsku === item.distsku && String(ordered.upc) === item.upc && Number(ordered.qty) === item.qty));
                                if (succeeded) {
                                    checkbox.checked = false;
                                    checkbox.closest("tr").style.background = "";
                                    checkbox.closest("tr").querySelector("input[type=number]").style.background = "";
                                }
                            });
                            showHideOrderButton();
                            if (data.fulfillment_orders != null) load_order_grid(data.fulfillment_orders);
                            else if (data.status || results.some(result => result.success)) gffcReviewDistributorOrders = null;
                            return data;
                        }
                    });
                } catch (error) {
                    gffcOrderPending = false;
                    gffcUpdateOrderControls();
                    document.getElementById("fulfillment_status").textContent = "The order review could not open. Refresh the page and try again.";
                }
            }

            function cancelOrder(distid, distributor_order_id){
                if (window.confirm("Are you sure you want to cancel order: " + distributor_order_id)){
                    try{
                        fetch("https://ffl-api.garidium.com", {
                            method: "POST",
                            headers: {
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                            "x-api-key": "',esc_attr($aKey),'",
                            },
                            body: JSON.stringify({"action": "cancel_distributor_order", "data": {"api_key": "',esc_attr($aKey),'", "distid": distid, "order_id": ',esc_attr($orderId),', "distributor_order_id": distributor_order_id}})
                        })
                        .then(response=>response.json())
                        .then(data=>{  
                            if (!data.success){
                                alert("Failed to Cancel the Order, please try again, and if it continues to fail email the cancellation request to your distributor sales rep and contact support@garidium.com so we can address the problem ASAP.");
                            }  
                            load_order_grid(data.fulfillment_orders); 
                        });
                    } catch (error) {
                        console.error(error);
                    }
                }
            }

            function hideOrder(distid, distributor_order_id){
                if (window.confirm("Are you sure you want to hide this order, disassociating it from this WooCommerce Order? It will be erased from your view (but still in the database). It will be ignored from Cockpit from now until the end of time. This action WILL NOT CANCEL the order with the distributor.")){
                    if (window.confirm("Are you REALLY SURE?? We will not take requests to unhide an order because you did it by mistake..., and again.. this WILl NOT CANCEL the order with your distributor.")){
                        try{
                            fetch("https://ffl-api.garidium.com", {
                                method: "POST",
                                headers: {
                                "Accept": "application/json",
                                "Content-Type": "application/json",
                                "x-api-key": "',esc_attr($aKey),'",
                                },
                                body: JSON.stringify({"action": "hide_distributor_order", "data": {"api_key": "',esc_attr($aKey),'", "distid": distid, "order_id": ',esc_attr($orderId),', "distributor_order_id": distributor_order_id}})
                            })
                            .then(response=>response.json())
                            .then(data=>{  
                                if (!data.success){
                                    alert("Failed to Hide the Order, contact support@garidium.com so we can address the problem ASAP.");
                                }  
                                load_order_grid(data.fulfillment_orders); 
                            });
                        } catch (error) {
                            console.error(error);
                        }
                    }
                }
            }

            // Clamp a fulfillment-row qty input to its max/min. Called from onchange/oninput
            // on the input itself; also used as a safety net by addToCockpitCart/createOrder
            // before submitting.
            function clampFulfillmentQty(input){
                if (!input) return;
                var max = parseInt(input.max, 10);
                var min = parseInt(input.min, 10);
                if (!isFinite(max) || max < 1) max = 1;
                if (!isFinite(min) || min < 1) min = 1;
                var v = parseInt(input.value, 10);
                if (!isFinite(v) || v < min) v = min;
                if (v > max) v = max;
                if (String(v) !== input.value) input.value = String(v);
            }

            function showHideOrderButton(){
                var checkedCbs = document.querySelectorAll(\'#product_fulfillment_table input[type="checkbox"]:checked\');
                var ids = [];
                var hasChecks = false;
                for (var i = 0; i < checkedCbs.length; i++)
                    hasChecks = true;
                var addToCartBtn = document.getElementById("add_to_cockpit_cart_button");
                if (hasChecks){
                    if (addToCartBtn) addToCartBtn.style.display = "";
                }else{
                    if (addToCartBtn) addToCartBtn.style.display = "none";
                }
                gffcScheduleSelectionEstimate();
            }

            function addToCockpitCart(){
                if (!gffcCockpitCartEnabled) {
                    alert("Add to Cart is not available for this user. You need WooCommerce manager access.");
                    return;
                }
                var checkedCbs = document.querySelectorAll(\'#product_fulfillment_table input[type="checkbox"]:checked\');
                if (checkedCbs.length === 0) return;

                var btn = document.getElementById("add_to_cockpit_cart_button");
                var originalLabel = btn ? btn.innerHTML : "";
                if (btn) {
                    btn.disabled = true;
                    btn.innerHTML = "Adding...";
                }

                // Collect items: read full payload from each checkbox\'s data attribute, plus
                // the qty input adjacent to it (same row).
                var items = [];
                for (var i = 0; i < checkedCbs.length; i++) {
                    var cb = checkedCbs[i];
                    var payload = cb.getAttribute("data-gffc-cart-item");
                    if (!payload) continue;
                    var item;
                    try {
                        item = JSON.parse(decodeURIComponent(escape(atob(payload))));
                    } catch (e) {
                        console.error("Failed to decode cart payload for", cb.id, e);
                        continue;
                    }
                    var qtyInput = document.getElementById(cb.id.replace("check_", "qty_"));
                    var qty = 1;
                    if (qtyInput) {
                        clampFulfillmentQty(qtyInput);
                        qty = parseInt(qtyInput.value, 10);
                        if (!isFinite(qty) || qty < 1) qty = 1;
                    }
                    // Final safety: never request more than this distributor row\'s on-hand qty.
                    var available = parseInt(item.qty_on_hand, 10);
                    if (isFinite(available) && available > 0 && qty > available) qty = available;
                    item.qty = qty;
                    items.push(item);
                }

                if (items.length === 0) {
                    if (btn) { btn.disabled = false; btn.innerHTML = originalLabel; }
                    return;
                }

                // POST each item to /cart/add sequentially so the cart summary updates monotonically
                // and so a partial failure doesn\'t silently drop items.
                var added = 0;
                var addedQty = 0;
                var totalQty = 0;
                for (var t = 0; t < items.length; t++) totalQty += (parseInt(items[t].qty, 10) || 0);
                var failures = [];
                var addNext = function(idx) {
                    if (idx >= items.length) {
                        var unitWord = (addedQty === 1) ? "unit" : "units";
                        var itemWord = (added === 1) ? "item" : "items";
                        var summaryLabel;
                        if (added === 0) {
                            summaryLabel = "Nothing added";
                        } else if ((added === items.length) && (addedQty === totalQty)) {
                            summaryLabel = "Added " + addedQty + " " + unitWord + " (" + added + " " + itemWord + ")";
                        } else {
                            summaryLabel = "Added " + addedQty + " of " + totalQty + " units (" + added + " of " + items.length + " items)";
                        }

                        if (btn) {
                            btn.disabled = false;
                            if (added > 0) {
                                // Pulse animation + green confirmation state on the button itself.
                                btn.classList.remove("gffc-added-anim");
                                // Force reflow so the animation restarts even on repeated clicks.
                                void btn.offsetWidth;
                                btn.classList.add("gffc-added-anim");
                                btn.innerHTML = "&#10003; " + summaryLabel;
                                // Surface the "View Cart" link beside the button.
                                var viewLink = document.getElementById("view_cockpit_cart_link");
                                if (viewLink) viewLink.style.display = "";
                                // Reset the button label after a short delay so it can be used again.
                                setTimeout(function () {
                                    btn.classList.remove("gffc-added-anim");
                                    // Animation\'s end-state inline color overrides need to be cleared.
                                    btn.style.backgroundColor = "#d1fae5";
                                    btn.style.color = "#065f46";
                                    btn.style.borderColor = "#9ca3af";
                                    btn.style.transform = "";
                                    btn.innerHTML = originalLabel;
                                    // Reconcile visibility with current checkbox state (in case the
                                    // user unchecked everything during the animation window).
                                    showHideOrderButton();
                                }, 3000);
                            } else {
                                btn.innerHTML = originalLabel;
                            }
                        }

                        // Quietly log non-fatal partial failures to the console so the success UI
                        // stays clean. A console message is enough for debugging — these are usually
                        // benign (e.g. validation rejections on a single line).
                        if (failures.length > 0) {
                            console.warn("Add to Cart partial/total failures:", failures);
                        }
                        return;
                    }
                    fetch(gffcCockpitRestBase + "/cart/add", {
                        method: "POST",
                        credentials: "same-origin",
                        headers: {
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                            "X-WP-Nonce": gffcCockpitRestNonce
                        },
                        body: JSON.stringify({ item: items[idx] })
                    }).then(function(resp){
                        return resp.json().catch(function(){ return {}; }).then(function(data){
                            if (resp.ok) {
                                added++;
                                addedQty += (parseInt(items[idx].qty, 10) || 0);
                            } else {
                                failures.push("- " + (items[idx].distsku || items[idx].upc || "item") + " (qty " + (items[idx].qty || 1) + "): " + (data.message || data.code || ("HTTP " + resp.status)));
                            }
                            addNext(idx + 1);
                        });
                    }).catch(function(err){
                        failures.push("- " + (items[idx].distsku || items[idx].upc || "item") + " (qty " + (items[idx].qty || 1) + "): " + (err && err.message ? err.message : String(err)));
                        addNext(idx + 1);
                    });
                };
                addNext(0);
            }

            function get_distributor_logo(code){
                if (code == "POS" || (code && code.toString().startsWith("POS-"))){
                    return imageBaseUrl + "store.png";
                }else if (code == "ZND"){
                    return imageBaseUrl + "distributor_logo_zanders.jpeg";
                }else if (code == "2AW"){
                    return imageBaseUrl + "distributor_logo_2AW.png";
                }else if (code == "CSSI"){
                    return imageBaseUrl + "distributor_logo_CSSI.png";
                }else if (code == "DAV"){
                    return imageBaseUrl + "distributor_logo_davidsons.jpeg";
                }else if (code == "LIP"){
                    return imageBaseUrl + "distributor_logo_lipseys.jpeg";
                }else if (code == "RSR"){
                    return imageBaseUrl + "distributor_logo_RSR.png";
                }else if (code == "TSW"){
                    return imageBaseUrl + "distributor_logo_sports_south.png";
                }else {
                    return imageBaseUrl + "distributor_logo_" + code + ".png";
                }
                return "";
            }

            function load_fulfillment_options_grid(data) {
                if (data.order == null || data.order == "undefined") {
                    // Clear the fulfillment and distributor order sections
                    document.getElementById("product_fulfillment_table").innerHTML = "";
                    
                    // Show a styled error message in the fulfillment section
                    document.getElementById("product_fulfillment_table").innerHTML = `
                        <div style="padding: 30px; margin: 20px 0; background: #fff3cd; color: #856404; border: 1px solid #ffeeba; border-radius: 6px; font-size: 1.1em; text-align: center;">
                            <strong>There was a problem retrieving Order Data.</strong><br>
                            Please refresh and try again.<br>
                            Contact <a href="mailto:support@garidium.com">support@garidium.com</a> if this error persists.
                        </div>
                    `;
                    return;
                }
                var fulfillment_options = data.fulfillment_options;
                var order_details = JSON.parse(data.order);
                var distributor_orders = data.fulfillment_orders;
                let table = document.createElement("table");
                table.style.cssText = "width:100%;border-collapse: collapse;";

                // Adding the entire table to the body tag
                document.getElementById("product_fulfillment_table").appendChild(table);

                let columns = ["Dist", "Name", "SKU", "UPC", "Qty Avail", "Cost", "Ship", "Total", "Qty", "Order"];
                let fields = ["distid", "name", "distsku", "upc", "qty_on_hand", "unit_price", "shipping_cost", "total_cost"];

                // Parse fulfillment options if needed
                if (fulfillment_options != null && fulfillment_options != "undefined") {
                    fulfillment_options = JSON.parse(fulfillment_options);
                }

                // Parse distributor orders if needed
                if (distributor_orders != null && distributor_orders != "undefined") {
                    distributor_orders = JSON.parse(distributor_orders);
                }

                // Iterate over each line_item in order_details
                for (let itemIndex = 0; itemIndex < order_details.line_items.length; itemIndex++) {
                    let item = order_details.line_items[itemIndex];
                    let quantity = item.quantity;
                    let line_item_sku = item.order_line_item_sku;

                    let matchingOptions = []
                    // Create a new tbody for the new UPC group
                    let tbody = document.createElement("tbody");
                    let fulfilledQty = 0;
                    let fulfillmentStatus = "No";
                    let currentUPC = "Not Found";
                    let statusColor = "#ffffff"; 
                    let item_fulfilled = false;
                    let item_has_fulfillment_options = false;
                    let needs_validation = false;

                    if (fulfillment_options != null && fulfillment_options != "undefined") {
                        // Find the first fulfillment option that matches the SKU to get the UPC
                        let matchingOption = fulfillment_options.find(option => option.order_line_item_sku === item.sku);
                        currentUPC = matchingOption ? matchingOption.upc : null;

                        // Check if there are any matching fulfillment options for this UPC
                        matchingOptions = fulfillment_options.filter(option => option.upc === currentUPC);

                        // Sort matching options by total_cost in ascending order
                        matchingOptions.sort((a, b) => a.total_cost - b.total_cost);

                        if (matchingOptions.length > 0) {
                            item_has_fulfillment_options = true;
                        }

                        // Check if the UPC is fulfilled
                        for (let order of distributor_orders) {
                            let distOrderItems = JSON.parse(order.dist_order_items);
                            for (let distItem of distOrderItems) {
                                if (distItem.upc === currentUPC) {
                                    if (order.order_status.includes("Pending") || order.order_status.includes("Not Fulfilled") || order.order_status.includes("Partially Fulfilled")){
                                        needs_validation = true;
                                    }else{
                                        fulfilledQty += distItem.qty;
                                        if (fulfilledQty == quantity){
                                            item_fulfilled = true;
                                        }
                                    }   
                                }
                            }
                        }

                        if (needs_validation && !item_fulfilled){
                            fulfillmentStatus = "Validate with Distributor";
                            statusColor = "yellow"; 
                        }else{
                            if (fulfilledQty == 0) {
                                fulfillmentStatus = "No";
                                statusColor = "red"; 
                            } else if (fulfilledQty >= quantity) {
                                fulfillmentStatus = "Yes";
                                statusColor = "#00ff00"; 
                            } else if (fulfilledQty > 0 && fulfilledQty < quantity) {
                                fulfillmentStatus = "Partially";
                                let statusColor = "orange"; 
                            }   
                        }
                    }
                    // Add a single product information header row with darker background
                    let product_info_row = document.createElement("tr");
                    let product_info_cell = document.createElement("td");
                    product_info_cell.colSpan = columns.length;
                    
                    if (item_has_fulfillment_options){
                        product_info_cell.innerHTML = `
                            <strong>Line Item SKU:</strong> ${item.sku==null?"Not Found":item.sku} &nbsp; | &nbsp;
                            <strong>UPC:</strong> ${(currentUPC && String(currentUPC).toLowerCase() !== "nan" && String(currentUPC).toLowerCase() !== "none") ? currentUPC : "N/A"} &nbsp; | &nbsp;
                            <strong>Requested:</strong> ${quantity} &nbsp; | &nbsp;
                            <strong>Fulfilled:</strong> ${fulfilledQty} &nbsp; | &nbsp;
                            <strong>Line Item Fulfilled:</strong> <span style="color:${statusColor}">${fulfillmentStatus}</span>
                        `;
                    }else{
                        product_info_cell.innerHTML = `
                            <strong>Line Item SKU:</strong> ${item.sku==null?"Not Found":item.sku} &nbsp; | &nbsp;
                            <strong>UPC:</strong> ${(currentUPC && String(currentUPC).toLowerCase() !== "nan" && String(currentUPC).toLowerCase() !== "none") ? currentUPC : "N/A"} &nbsp; | &nbsp;
                            <strong>Requested:</strong> Unknown | &nbsp;
                            <strong>Fulfilled:</strong> Unknown &nbsp; | &nbsp;
                            <strong>Line Item Fulfilled:</strong> <span style="color:yellow">Review existing Distributor Orders</span>
                        `;
                    }

                    product_info_cell.style.cssText = "padding: 5px; background-color: #4a4a4a; color: #ffffff; border: 1px solid #e5e7eb;";
                    product_info_row.appendChild(product_info_cell);
                    tbody.appendChild(product_info_row);

                    // Add the colored line underneath the product information
                    let status_line_row = document.createElement("tr");
                    let status_line_cell = document.createElement("td");
                    status_line_cell.colSpan = columns.length;
                    status_line_cell.style.cssText = `height: 3px; background-color: ${statusColor};`;
                    status_line_row.appendChild(status_line_cell);
                    tbody.appendChild(status_line_row);

                    // Keep the remaining line quantities for the explicit best-options action.
                    tbody.dataset.remaining = String(Math.max(0, quantity - fulfilledQty));
                    tbody.dataset.needsReview = needs_validation ? "1" : "0";
                    tbody.dataset.orderItem = JSON.stringify({...item, upc: currentUPC || item.upc});

                    // Create and append a new header row for the new UPC group
                    let header_row = document.createElement("tr");
                    for (var j = 0; j < columns.length; j++) {
                        let heading = document.createElement("th");
                        heading.innerHTML = columns[j];
                        heading.style.cssText = "background:#eeeeee;color:#6b7280;text-align:left;border: 1px solid #e5e7eb;";
                        header_row.append(heading);
                    }
                    tbody.appendChild(header_row);
                    
                    if (matchingOptions.length > 0) {
                        item_has_fulfillment_options = true;
                        // Iterate over the matching fulfillment options
                        for (var i = 0; i < matchingOptions.length; i++) {
                            let option = matchingOptions[i];
                            let isPosLocal = !!(option.is_pos_local) || (option.distid && option.distid.toString().startsWith("POS"));
                            let row = document.createElement("tr");
                            let row_key = "item" + itemIndex + "_" + i + "::" + option.distid + "|" + option.distsku + "|" + option.upc + "|" + option.ffl_req;
                            row.id = row_key;
                            row.dataset.upc = option.upc;
                            row.dataset.distid = option.distid;
                            row.dataset.distsku = option.distsku;
                            row.dataset.unitPrice = option.unit_price;
                            row.dataset.fflRequired = [true, 1, "1", "true"].includes(option.ffl_req) ? "true" : "false";

                            if (isPosLocal) {
                                row.style.cssText = "background:#eff6ff;border-left:3px solid #3b82f6;";
                            }

                            for (var c = 0; c < fields.length; c++) {
                                let col = document.createElement("td");
                                if (fields[c] == "distid") {
                                    if (isPosLocal) {
                                        col.innerHTML = "<img width=\"32\" src=\"" + get_distributor_logo("POS") + "\" onerror=\"this.style.display=&apos;none&apos;\"/>";
                                    } else {
                                        col.innerHTML = "<img width=\"40\" src=\"" + get_distributor_logo(option[fields[c]]) + "\"/>";
                                    }
                                    col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                } else if (fields[c] == "unit_price" || fields[c] == "shipping_cost" || fields[c] == "total_cost") {
                                    if (isPosLocal && fields[c] == "shipping_cost") {
                                        col.innerHTML = "--";
                                    } else {
                                        col.innerHTML = "$" + (option[fields[c]] || 0).toFixed(2);
                                    }
                                    col.style.cssText = "width:70px;text-align:left;border: 1px solid #e5e7eb;";
                                } else if (fields[c] == "qty_on_hand") {
                                    col.innerHTML = option[fields[c]];
                                    col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                } else {
                                    var val = option[fields[c]];
                                    col.innerHTML = (val && String(val).toLowerCase() !== "nan" && String(val).toLowerCase() !== "none") ? val : "";
                                    col.style.cssText = "text-align:left;border: 1px solid #e5e7eb;";
                                }
                                row.appendChild(col);
                            }

                            if (isPosLocal) {
                                // POS rows: no qty input, no checkbox — informational only
                                let qty_col = document.createElement("td");
                                qty_col.innerHTML = "<span style=\"color:#94a3b8;\">--</span>";
                                qty_col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                row.appendChild(qty_col);

                                let order_col = document.createElement("td");
                                order_col.innerHTML = "<span>--</span>";
                                order_col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                row.appendChild(order_col);
                            } else {
                                // Add quantity box — cap at this distributor row\'s on-hand qty
                                // so a user can\'t request more than the distributor has available.
                                let qty_col = document.createElement("td");
                                let availableQty = Math.max(1, parseInt(option.qty_on_hand, 10) || 0);
                                let defaultQty = Math.min(Math.max(1, parseInt(quantity, 10) || 1), availableQty);
                                qty_col.innerHTML = "<input style=\"padding:5px;width:47px;height:25px;\" id=\"qty_" + row_key + "\" type=\"number\" min=\"1\" max=\"" + availableQty + "\" value=\"" + defaultQty + "\" title=\"Max " + availableQty + " available from this distributor\" onchange=\"clampFulfillmentQty(this);\" oninput=\"clampFulfillmentQty(this);\">";
                                qty_col.style.cssText = "width:50px;text-align:left;border: 1px solid #e5e7eb;";
                                row.appendChild(qty_col);

                                // Add selection box
                                let col = document.createElement("td");
                                if (option.qty_on_hand > 0 && option.cockpit_fulfillable) {
                                    // Encode the full option data so the Add to Cart button can
                                    // rebuild a complete cart-item payload without round-tripping
                                    // to the server for a lookup.
                                    let cartPayload = "";
                                    try {
                                        cartPayload = btoa(unescape(encodeURIComponent(JSON.stringify({
                                            distid: option.distid,
                                            distsku: option.distsku,
                                            upc: option.upc,
                                            name: option.name,
                                            mfg_name: option.mfg_name || "",
                                            mpn: option.mpn || "",
                                            qty_on_hand: option.qty_on_hand || 0,
                                            unit_price: option.unit_price || 0,
                                            shipping_cost: option.shipping_cost || 0,
                                            total_cost: option.total_cost || 0,
                                            map_price: option.map_price || 0,
                                            msrp: option.msrp || 0,
                                            product_class: option.product_class || "",
                                            product_class_description: option.product_class_description || "",
                                            category: option.category || option.item_gb_cat_name || "",
                                            drop_ship_flg: option.drop_ship_flg || 0,
                                            product_url: option.product_url || "",
                                            permalink: option.permalink || "",
                                            images: Array.isArray(option.images) ? option.images : (typeof option.images === "string" ? JSON.parse(option.images || "[]") : []),
                                            ffl_req: option.ffl_req
                                        }))));
                                    } catch (e) { cartPayload = ""; }
                                    col.innerHTML = "<input id=\"check_" + row_key + "\" type=\"checkbox\" value=\"" + row_key + "\" data-gffc-cart-item=\"" + cartPayload + "\">";
                                    col.addEventListener("click", function(e) {
                                        let current_row_key = row_key;
                                        let row = document.getElementById(current_row_key);
                                        let checkbox = document.getElementById("check_" + current_row_key);
                                        if (checkbox.checked) {
                                            row.style.cssText = "background:#e8f8e6;";
                                            document.getElementById("qty_" + current_row_key).style.background = "#cddfca";
                                        } else {
                                            row.style.cssText = "";
                                            document.getElementById("qty_" + current_row_key).style.background = "#ffffff";
                                        }
                                        showHideOrderButton();
                                    }, false);
                                    col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                } else {
                                    col.innerHTML = "<span>--</span>";
                                    col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                                }
                                row.appendChild(col);
                            }

                            tbody.appendChild(row);
                        }
                    } else {
                        // If no matching fulfillment options, show a "No Fulfillment Options Available" row
                        let row = document.createElement("tr");
                        let col = document.createElement("td");
                        col.colSpan = columns.length;
                        col.innerHTML = "No Fulfillment Options Available";
                        col.style.cssText = "font-style:italic;color:#bbbbbb;text-align:center;border: 1px solid #e5e7eb;";
                        row.appendChild(col);
                        tbody.appendChild(row);
                    }
                    
                    // Append the tbody for this line item to the main table
                    table.appendChild(tbody);
                }
            }

            function load_order_grid(orders){
                // Keep the latest history for duplicate-quantity warnings in the review dialog.
                if (typeof orders === "string" && orders !== "undefined") orders = JSON.parse(orders);
                gffcReviewDistributorOrders = Array.isArray(orders) ? orders : null;
                let table = document.createElement("table");
                let thead = document.createElement("thead");
                let tbody = document.createElement("tbody");
                table.style.cssText = "width:100%;border-collapse: collapse;";

                table.appendChild(thead);
                table.appendChild(tbody);

                // Adding the entire table to the body tag
                document.getElementById("distributor_order_table").innerHTML = "";
                document.getElementById("distributor_order_table").appendChild(table);

                let columns = ["Dist", "Order ID", "Order Details", "Ordered", "Status", "Shipped", "Ship Status", "Actions"];
                let fields = ["distid", "distributor_order_id", "dist_order_items", "order_date", "order_status", "ship_date", "ship_status"];
                let header_row = document.createElement("tr");     
                for (var i = 0; i < columns.length; i++) {
                    heading = document.createElement("th");
                    heading.innerHTML = columns[i];
                    heading.style.cssText = "background:#eeeeee;color:#6b7280;text-align:left;border: 1px solid #e5e7eb;";
                    header_row.append(heading);
                }
                thead.appendChild(header_row);
                
                if (orders == null || orders == "undefined" || orders.length == 0){
                    let row = document.createElement("tr");
                    let col = document.createElement("td");
                    col.colSpan = columns.length;
                    col.innerHTML = "No Distributor Orders Created";
                    col.style.cssText = "font-style:italic;color:#bbbbbb;text-align:center;";
                    row.appendChild(col);
                    tbody.appendChild(row);
                }else{
                    for (var i = 0; i < orders.length; i++) {
                        let row = document.createElement("tr");
                        let row_key = orders[i].order_id + "|" + orders[i].distributor_order_id;
                        row.id = row_key
                        for (var c = 0; c < fields.length; c++) {
                            let col = document.createElement("td");
                            if (fields[c] == "distributor_order_id"){
                                col.innerHTML = orders[i].distributor_order_id + (orders[i].ship_to_store?"&nbsp;<img title=\"Shipped to Store\" width=\"20\" src=\"" + imageBaseUrl + "store.png\"/>":"");
                                col.style.cssText = "text-align:left;vertical-align:middle;border: 1px solid #e5e7eb;";
                            }else if (fields[c] == "distid"){
                                col.innerHTML = "<img width=\"40\" src=\"" + get_distributor_logo(orders[i][fields[c]]) + "\"/>";
                                col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                            }else if (fields[c] == "dist_order_items"){
                                let oi_innerHTML = "<span style=\'font-size:8pt;\'>PO: " + orders[i].po_number + "</span>";
                                if (orders[i].dist_order_items != null){
                                    oi_innerHTML += "<table style=\'align:center;font-size:8pt;width:95%;margin:5px;border: 1px solid #e5e7eb;\'><tr style=\'background:#dddddd;\'><td>SKU</td><td>UPC</td><td>QTY</td></tr>";
                                    let order_items = JSON.parse(orders[i].dist_order_items);
                                    for (var oi = 0; oi < order_items.length; oi++) {
                                        oi_innerHTML += "<tr><td>" + order_items[oi].distsku + "</td><td>" + order_items[oi].upc + "</td><td>" + order_items[oi].qty +  "</td></tr>";
                                    }
                                    oi_innerHTML += "</table>";
                                }
                                col.innerHTML = oi_innerHTML;
                                col.style.cssText = "border: 1px solid #e5e7eb;";
                            }else if (fields[c] == "order_status"){
                                col.innerHTML = orders[i].order_status;
                                if (orders[i].distid == "ZND" && orders[i].order_status != null && orders[i].order_status == "FFL Hold"){
                                    col.innerHTML = "<span style=\"color:red;font-weight:bold;\">" + orders[i].order_status + "</span> | <a style=\"text-decoration:underline;cursor:pointer;\" onclick=\"addFFlToHoldOrder(\'" + orders[i].distid + "\', \'" + orders[i].distributor_order_id + "\');\">Update</a>"; 
                                }
                                col.style.cssText = "text-align:left;border: 1px solid #e5e7eb;";
                            }else if (fields[c] == "ship_date"){
                                col.innerHTML = "";
                                if (orders[i].ship_date != null){
                                    col.innerHTML = orders[i].ship_date.substring(0,10);
                                }
                                col.style.cssText = "text-align:left;border: 1px solid #e5e7eb;";
                            }else if (fields[c] == "ship_status"){
                                col.innerHTML = "";
                                if (orders[i].ship_status!=null){
                                    if (orders[i].ship_status == "delivered"){
                                        col.innerHTML = "<a target=_blank href=\"" + orders[i].ship_tracking_url + "\"><span style=\"color:green;\">Delivered</span></a>";
                                    }else if (orders[i].ship_status == "return_to_sender"){
                                        col.innerHTML = "<a target=_blank href=\"" + orders[i].ship_tracking_url + "\"><span style=\"color:red;\">Return to Sender</span></a>";
                                    }else{
                                        if (orders[i].ship_tracking_url!=null){
                                            col.innerHTML = "<a target=_blank href=\"" + orders[i].ship_tracking_url + "\">In-Transit</a>";
                                        }else{
                                            col.innerHTML = "In-Transit";
                                        }
                                    }
                                }else{
                                    if (orders[i].ship_tracking_url!=null){
                                        col.innerHTML = "<a target=_blank href=\"" + orders[i].ship_tracking_url + "\">In-Transit</a>";
                                    }else{
                                        col.innerHTML = "";
                                    }
                                }
                                col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                            }else{
                                col.innerHTML = orders[i][fields[c]];
                                col.style.cssText = "text-align:left;border: 1px solid #e5e7eb;";
                            }
                            row.appendChild(col);
                        }
                        
                        // add actions column
                        let col = document.createElement("td");
                        col.innerHTML = "<a target=_blank href=\"" + orders[i].order_url + "\">View</a>";
                        if (orders[i].ship_date == null && (orders[i].distid == "ZND")){
                            col.innerHTML += " | <a style=\"text-decoration:underline;cursor:pointer;\" onclick=\"cancelOrder(\'" + orders[i].distid + "\', \'" + orders[i].distributor_order_id + "\');\">Cancel</a>";
                        }
                        col.style.cssText = "text-align:center;border: 1px solid #e5e7eb;";
                        col.innerHTML += ` | <a style="cursor:pointer; float:right;" onclick="hideOrder(\'${orders[i].distid}\', \'${orders[i].distributor_order_id}\')">
                                            <i class="fas fa-eye-slash" style="color:gray;"></i>
                                        </a>`;     
                        row.appendChild(col);
                        tbody.appendChild(row);                      
                    }    
                }
            }

            const gffcFulfillmentLineItems = ' . wp_json_encode(array_values(array_filter(array_map(function($item) {
                $product = $item->get_product();
                if (!$product) return null;
                return [
                    'product_id' => $item->get_product_id(),
                    'variation_id' => $item->get_variation_id(),
                    'quantity' => $item->get_quantity(),
                    'name' => $item->get_name(),
                    'sku' => $product->get_sku(),
                    'price' => $item->get_total(),
                    'upc' => get_post_meta($product->get_id(), 'upc', true)
                ];
            }, $order->get_items())))) . ';

            let gffcEstimateVersion = 0;
            let gffcEstimateTimer = null;
            let gffcEstimateController = null;
            let gffcSelectionKey = null;
            let gffcEstimateKey = null;
            let gffcFulfillmentMode = null;
            let gffcSelectionEstimate = null;
            let gffcRowEstimates = [];
            let gffcGridReady = false;
            let gffcBestOptionsPending = false;
            let gffcOrderPending = false;
            let gffcOrderUnconfirmed = false;
            let gffcEstimateFailed = false;
            let gffcReviewDistributorOrders = null;

            function gffcUpdateOrderControls() {
                const selected = gffcSelectedFulfillmentItems();
                document.querySelectorAll("#gffc_distributor_order_actions .gffc-order-option").forEach(card => {
                    const mode = card.dataset.mode;
                    const scenario = gffcSelectionEstimate?.scenarios?.[mode];
                    // Ordering waits for the estimate request to settle, not for it to succeed.
                    const ready = selected.length > 0 && !!(gffcSelectionEstimate || gffcEstimateFailed);
                    card.classList.toggle("is-selected", gffcFulfillmentMode === mode);
                    card.querySelector("input[type=radio]").disabled = gffcOrderPending;
                    card.querySelector(".gffc-create-order").disabled = gffcOrderPending || gffcOrderUnconfirmed || gffcFulfillmentMode !== mode || !ready;
                    card.querySelector(".gffc-select-best-options").disabled = !gffcGridReady || gffcFulfillmentMode !== mode || gffcBestOptionsPending || gffcOrderPending;
                });
            }

            function gffcChooseFulfillmentMode(mode) {
                if (!["dropship", "ship_to_store"].includes(mode) || gffcOrderPending) return;
                if (mode !== gffcFulfillmentMode) {
                    document.querySelectorAll("#gffc_distributor_order_actions .gffc-best-options-status").forEach(status => { status.textContent = ""; });
                }
                gffcFulfillmentMode = mode;
                document.querySelectorAll("input[name=gffc_fulfillment_mode]").forEach(input => { input.checked = input.value === mode; });
                gffcUpdateOrderControls();
                gffcScheduleSelectionEstimate();
            }

            function gffcUpdateShippingColumn() {
                const name = gffcFulfillmentMode === "ship_to_store" ? "Ship to store" : "Drop-ship";
                const modeIcon = gffcFulfillmentMode ? document.querySelector("#gffc_distributor_order_actions [data-mode=" + gffcFulfillmentMode + "] svg") : null;
                const money = value => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US", {style:"currency", currency:"USD"}) : "—";
                document.querySelectorAll("#product_fulfillment_table tr").forEach(row => {
                    const headers = row.querySelectorAll("th");
                    if (headers.length > 6) {
                        const heading = document.createElement("span");
                        heading.className = "gffc-shipping-column-heading";
                        heading.textContent = "Ship";
                        if (modeIcon) {
                            const icon = modeIcon.cloneNode(true);
                            icon.setAttribute("aria-hidden", "true");
                            icon.setAttribute("focusable", "false");
                            heading.appendChild(icon);
                        }
                        headers[6].replaceChildren(heading);
                        headers[6].title = gffcFulfillmentMode ? name : "Shipping";
                        headers[6].setAttribute("aria-label", gffcFulfillmentMode ? "Shipping: " + name : "Shipping");
                    }
                    const quantity = row.querySelector("input[type=number]");
                    if (!row.dataset.upc || !quantity) return;
                    const item = gffcRowEstimates.find(item => String(item.upc) === row.dataset.upc && String(item.distid) === row.dataset.distid && String(item.distsku) === row.dataset.distsku);
                    // Prefer the estimate priced at this row\'s quantity, so order-total
                    // thresholds (such as free shipping above an amount) are reflected.
                    const lineShipping = item?.[gffcFulfillmentMode + "_line_shipping_cost"];
                    const atQuantity = typeof lineShipping === "number" && Number(item.line_quantity) === Number(quantity.value);
                    const shipping = atQuantity ? lineShipping : item?.[gffcFulfillmentMode + "_shipping_cost"];
                    row.cells[6].textContent = gffcFulfillmentMode ? money(shipping) : "Choose mode";
                    row.cells[6].title = atQuantity
                        ? "Estimated shipping for this row at quantity " + quantity.value + ", shipped on its own. Order totals account for combined shipments."
                        : "Estimated shipping for this row. Order totals account for combined shipments.";
                    const total = gffcFulfillmentMode && typeof shipping === "number" ? Number(row.dataset.unitPrice) * Number(quantity.value) + shipping : null;
                    row.cells[7].textContent = total === null ? "—" : money(total);
                    if (total === null || !Number.isFinite(total)) delete row.dataset.estimatedTotal;
                    else row.dataset.estimatedTotal = String(total);
                });
                gffcSortFulfillmentRows();
            }

            // Keep each line item\'s options in order of the totals now shown: lowest first,
            // options without an estimate last. Ties and unpriced options keep their order.
            function gffcSortFulfillmentRows() {
                document.querySelectorAll("#product_fulfillment_table tbody").forEach(tbody => {
                    const rows = Array.from(tbody.querySelectorAll("tr[data-upc]"));
                    if (rows.length < 2 || !rows.some(row => row.dataset.estimatedTotal !== undefined)) return;
                    // A row being typed in is not moved from under the cursor; it is sorted when focus leaves.
                    if (tbody.contains(document.activeElement) && document.activeElement.matches("input[type=number]")) return;
                    const total = row => row.dataset.estimatedTotal === undefined ? Infinity : Number(row.dataset.estimatedTotal);
                    const sorted = rows.map((row, index) => ({row, index}))
                        .sort((a, b) => (total(a.row) === total(b.row) ? 0 : total(a.row) < total(b.row) ? -1 : 1) || a.index - b.index)
                        .map(entry => entry.row);
                    if (sorted.every((row, index) => row === rows[index])) return;
                    const after = rows[rows.length - 1].nextSibling;
                    sorted.forEach(row => tbody.insertBefore(row, after));
                });
            }

            function gffcRowQuantities() {
                return Array.from(document.querySelectorAll("#product_fulfillment_table tr[data-upc] input[type=number]")).map(input => {
                    const row = input.closest("tr");
                    return {distid: row.dataset.distid, distsku: row.dataset.distsku, upc: row.dataset.upc, quantity: Number(input.value)};
                }).filter(item => item.distid && item.distsku && Number.isInteger(item.quantity) && item.quantity > 0);
            }

            function gffcSelectedFulfillmentItems() {
                return Array.from(document.querySelectorAll("#product_fulfillment_table input[type=checkbox]:checked")).map(checkbox => {
                    const row = checkbox.closest("tr");
                    return {distid: row.dataset.distid, distsku: row.dataset.distsku, upc: row.dataset.upc,
                        quantity: Number(row.querySelector("input[type=number]").value)};
                });
            }

            function gffcClearSelectionEstimate(message, unavailable = false) {
                gffcSelectionEstimate = null;
                gffcRowEstimates = [];
                document.querySelectorAll("#gffc_distributor_order_actions .gffc-order-option").forEach(card => {
                    card.querySelector(".gffc-order-costs").hidden = true;
                    const note = card.querySelector(".gffc-order-estimate-note");
                    note.textContent = message;
                    note.classList.toggle("is-unavailable", unavailable);
                    note.hidden = false;
                    note.title = "";
                });
                gffcUpdateShippingColumn();
                gffcUpdateOrderControls();
            }

            function gffcScheduleSelectionEstimate() {
                const selected = gffcSelectedFulfillmentItems();
                // gffcSelectionKey identifies the reviewed selection and must match the key
                // createOrder builds; row quantities only decide when to refresh estimates.
                const estimateKey = JSON.stringify([gffcFulfillmentMode, selected, gffcRowQuantities()]);
                if (estimateKey === gffcEstimateKey) { gffcUpdateShippingColumn(); return; }
                gffcEstimateKey = estimateKey;
                gffcSelectionKey = JSON.stringify([gffcFulfillmentMode, selected]);
                const version = ++gffcEstimateVersion;
                gffcEstimateFailed = false;
                clearTimeout(gffcEstimateTimer);
                if (gffcEstimateController) gffcEstimateController.abort();
                gffcClearSelectionEstimate(!gffcFulfillmentMode ? "Choose a shipping option to continue." : selected.length ? "Updating estimate…" : "Select items or use Select best options.");
                const quantity = selected.reduce((sum, item) => sum + item.quantity, 0);
                document.getElementById("gffc_selection_estimate_summary").textContent = quantity + " item" + (quantity === 1 ? "" : "s") + " selected · Estimates include shipping.";
                if (!gffcFulfillmentMode || !gffcGridReady) return;
                if (!selected.length) {
                    gffcEstimateTimer = setTimeout(async () => {
                        try {
                            gffcEstimateController = new AbortController();
                            const estimate = await gffcRequestFulfillmentEstimate(gffcFulfillmentLineItems, null, gffcEstimateController.signal);
                            if (version !== gffcEstimateVersion) return;
                            gffcRowEstimates = estimate.item_estimates || [];
                            gffcUpdateShippingColumn();
                        } catch (error) {
                            if (version === gffcEstimateVersion && error.name !== "AbortError") console.warn("Row shipping estimates unavailable:", error);
                        }
                    }, 250);
                    return;
                }
                if (selected.some(item => !Number.isInteger(item.quantity) || item.quantity < 1)) {
                    gffcClearSelectionEstimate("Enter a valid quantity to see an estimate", true);
                    return;
                }
                gffcEstimateTimer = setTimeout(() => gffcLoadFulfillmentEstimate(selected, version), 250);
            }

            async function gffcRequestFulfillmentEstimate(lineItems, selectedItems, signal) {
                    const payload = {order_id: "',esc_attr($orderId),'", order_source: "woocommerce", line_items: lineItems};
                    if (selectedItems) payload.selected_items = selectedItems;
                    const rowQuantities = gffcRowQuantities();
                    if (rowQuantities.length) payload.row_quantities = rowQuantities;
                    const response = await fetch("https://ffl-api.garidium.com", {
                        method: "POST",
                        headers: {
                            "Accept": "application/json",
                            "Content-Type": "application/json",
                            "x-api-key": "',esc_attr($aKey),'",
                        },
                        body: JSON.stringify({action: "get_fulfillment_estimate", data: payload}), signal
                    });
                    const data = await response.json();
                    if (!response.ok || !data || data.success !== true || !data.estimate || !data.estimate.scenarios) {
                        throw new Error("Fulfillment estimate unavailable");
                    }
                    if (selectedItems && data.estimate.selection_applied !== true) {
                        throw new Error("Selected-item estimates require the updated estimate service.");
                    }
                    return data.estimate;
            }

            async function gffcSelectBestOptions(mode) {
                if (!["dropship", "ship_to_store"].includes(mode) || mode !== gffcFulfillmentMode || !gffcGridReady || gffcBestOptionsPending || gffcOrderPending) return;
                const status = document.querySelector("#gffc_distributor_order_actions [data-mode=" + mode + "] .gffc-best-options-status");
                const open = Array.from(document.querySelectorAll("#product_fulfillment_table tbody[data-remaining]"))
                    .filter(group => Number(group.dataset.remaining) > 0 && group.dataset.needsReview !== "1");
                // Items with no orderable distributor row cannot be part of a
                // recommendation; select the best options for everything else.
                const groups = open.filter(group => group.querySelector("tr[data-upc] input[type=checkbox]:not(:disabled)"));
                const unavailable = open.length - groups.length;
                if (!groups.length) {
                    status.textContent = unavailable
                        ? "None of the unfulfilled items have a fulfillment option to select."
                        : "No unfulfilled items are ready for automatic selection. Review the fulfillment status above.";
                    return;
                }
                gffcBestOptionsPending = true;
                gffcUpdateOrderControls();
                status.textContent = "Finding the best fulfillment options…";
                const version = gffcEstimateVersion;
                try {
                    const lineItems = groups.map(group => ({...JSON.parse(group.dataset.orderItem), quantity: Number(group.dataset.remaining)}));
                    const estimate = await gffcRequestFulfillmentEstimate(lineItems);
                    if (version !== gffcEstimateVersion) {
                        status.textContent = "Your selection changed. Choose Select best options again when ready.";
                        return;
                    }
                    const scenario = estimate.scenarios[mode];
                    if (!scenario?.available || scenario.complete === false || !scenario.items?.length) {
                        throw new Error("A complete recommendation is unavailable. Select distributor rows manually.");
                    }
                    // Validate the entire plan before changing any selections.
                    const plan = new Map();
                    const budgets = new Map(groups.map(group => [group, Number(group.dataset.remaining)]));
                    for (const item of scenario.items) {
                        let remaining = Number(item.qty);
                        if (!Number.isInteger(remaining) || remaining < 1) throw new Error("The recommended quantities need review. Select rows manually.");
                        for (const group of groups) {
                            for (const row of group.querySelectorAll("tr[data-upc]")) {
                                if (!remaining || row.dataset.upc !== String(item.upc) || row.dataset.distid !== String(item.distid) || row.dataset.distsku !== String(item.distsku)) continue;
                                const checkbox = row.querySelector("input[type=checkbox]");
                                const input = row.querySelector("input[type=number]");
                                if (!checkbox || checkbox.disabled || !input) continue;
                                const qty = Math.min(remaining, budgets.get(group), Number(input.max) - (plan.get(checkbox) || 0));
                                if (qty <= 0) continue;
                                plan.set(checkbox, (plan.get(checkbox) || 0) + qty);
                                budgets.set(group, budgets.get(group) - qty);
                                remaining -= qty;
                            }
                        }
                        if (remaining) throw new Error("A recommended option is no longer available in this view. Refresh and try again.");
                    }
                    if (Array.from(budgets.values()).some(qty => qty > 0)) throw new Error("The recommendation does not cover every remaining item. Select rows manually.");
                    document.querySelectorAll("#product_fulfillment_table input[type=checkbox]").forEach(checkbox => {
                        const row = checkbox.closest("tr");
                        const input = row.querySelector("input[type=number]");
                        checkbox.checked = plan.has(checkbox);
                        if (checkbox.checked) input.value = plan.get(checkbox);
                        row.style.background = checkbox.checked ? "#e8f8e6" : "";
                        input.style.background = checkbox.checked ? "#cddfca" : "#ffffff";
                    });
                    showHideOrderButton();
                    const needsReview = document.querySelector("#product_fulfillment_table tbody[data-needs-review=\"1\"]");
                    status.textContent = "Best options selected for " + (mode === "ship_to_store" ? "ship to store" : "drop-ship") + ". Review the selection before creating an order." + (needsReview ? " Items awaiting distributor validation were skipped." : "")
                        + (unavailable ? " " + unavailable + (unavailable === 1 ? " item has" : " items have") + " no fulfillment options and " + (unavailable === 1 ? "was" : "were") + " skipped." : "");
                } catch (error) {
                    status.textContent = error.message || "Could not load the recommendation. Select rows manually.";
                } finally {
                    gffcBestOptionsPending = false;
                    gffcUpdateOrderControls();
                }
            }

            async function gffcLoadFulfillmentEstimate(selectedItems, version) {
                try {
                    gffcEstimateController = new AbortController();
                    // All lines supply catalog choices for the shipping column;
                    // selected_items exclusively determines the order totals.
                    const lineItems = gffcFulfillmentLineItems;
                    const estimate = await gffcRequestFulfillmentEstimate(lineItems, selectedItems, gffcEstimateController.signal);
                    if (version !== gffcEstimateVersion) return;
                    const money = value => typeof value === "number" && Number.isFinite(value) ? value.toLocaleString("en-US", {style: "currency", currency: "USD"}) : null;
                    const isIncomplete = scenario => scenario.complete === false || scenario.reason === "missing_items";
                    const isAvailable = scenario => scenario && scenario.available && !isIncomplete(scenario);
                    const itemName = item => [item.order_line_item_sku ? "SKU " + item.order_line_item_sku : "", item.upc ? "UPC " + item.upc : ""].filter(Boolean).join(" / ") || "Unknown item";
                    Object.entries({dropship: "create_order_button", ship_to_store: "ship_to_store_order_button"}).forEach(([mode, id]) => {
                        const scenario = estimate.scenarios[mode];
                        const button = document.getElementById(id);
                        const card = button?.closest(".gffc-order-option");
                        if (!card) return;
                        const costs = card.querySelector(".gffc-order-costs");
                        const note = card.querySelector(".gffc-order-estimate-note");
                        const notes = [];
                        costs.hidden = true;
                        note.classList.toggle("is-unavailable", !isAvailable(scenario));
                        note.title = "";
                        if (!scenario) {
                            note.textContent = "Estimate unavailable";
                            note.hidden = false;
                            return;
                        }
                        if (!isAvailable(scenario)) {
                            const incomplete = isIncomplete(scenario);
                            const reason = scenario.reason === "estimate_failed" ? "Estimate failed" : scenario.reason === "missing_items" ? "" : scenario.reason;
                            const missing = incomplete && Array.isArray(scenario.missing_items) ? scenario.missing_items.filter(Boolean) : [];
                            const details = [reason, ...missing.map(item => itemName(item) + " (qty " + (item.qty ?? "?") + ")")].filter(Boolean).join("; ");
                            notes.push((incomplete ? "Incomplete estimate" : "Estimate unavailable") + (details ? " · " + details : ""));
                            notes.push("You can still create the order");
                        } else {
                            const shipping = money(scenario.total_shipping_cost);
                            const total = money(scenario.total_cost);
                            card.querySelector("[data-cost=shipping]").textContent = shipping ?? "—";
                            card.querySelector("[data-cost=total]").textContent = total ?? "—";
                            costs.hidden = shipping === null && total === null;
                            if (costs.hidden) notes.push("Estimate unavailable");
                        }
                        const forced = Array.isArray(scenario.forced_ship_to_store_items) ? scenario.forced_ship_to_store_items.filter(Boolean) : [];
                        if (mode === "dropship" && (scenario.mixed_mode || forced.length)) {
                            const storeItems = forced.length ? forced : (Array.isArray(scenario.items) ? scenario.items.filter(item => item && item.fulfillment_mode === "ship_to_store") : []);
                            const count = storeItems.length;
                            notes.push("Includes " + (count ? count + " item" + (count === 1 ? "" : "s") : "items") + " shipped to store");
                            note.title = storeItems.map(itemName).join(", ");
                        }
                        note.textContent = notes.join(". ");
                        note.hidden = notes.length === 0;
                    });
                    gffcSelectionEstimate = estimate;
                    gffcRowEstimates = Array.isArray(estimate.item_estimates) ? estimate.item_estimates : [];
                    gffcUpdateShippingColumn();
                    gffcUpdateOrderControls();
                } catch (error) {
                    if (version !== gffcEstimateVersion || error.name === "AbortError") return;
                    gffcClearSelectionEstimate("Estimate unavailable for this selection. You can still create the order.", true);
                    gffcEstimateFailed = true;
                    gffcUpdateOrderControls();
                    console.warn("Fulfillment estimate unavailable:", error);
                }
            }

            fetch("https://ffl-api.garidium.com", {
                method: "POST",
                headers: {
                "Accept": "application/json",
                "Content-Type": "application/json",
                "x-api-key": "',esc_attr($aKey),'",
                },
                body: JSON.stringify({
                    "action": "get_fulfillment_summary", 
                    "data": {
                        "api_key": "',esc_attr($aKey),'", 
                        "order_id": "',esc_attr($orderId),'",
                        "line_items": gffcFulfillmentLineItems
                    }
                })
            })
            .then(response=>response.json())
            .then(data=>{
                if ("status" in data){
                    document.getElementById("fulfillment_status").innerHTML = "Status: <span style=\"font-weight:bold;\">" + data.status + "</span>";
                }
                load_fulfillment_options_grid(data);
                load_order_grid(data.fulfillment_orders);
                document.getElementById("fulfillment_options_overlay").style.display="none";
                gffcGridReady = true;
                gffcSelectionKey = null;
                gffcEstimateKey = null;
                showHideOrderButton();
            });

            document.getElementById("product_fulfillment_table").addEventListener("input", event => {
                if (event.target.matches("input[type=number]")) gffcScheduleSelectionEstimate();
            });
            document.getElementById("product_fulfillment_table").addEventListener("change", event => {
                if (event.target.matches("input[type=checkbox]")) showHideOrderButton();
                else if (event.target.matches("input[type=number]")) gffcScheduleSelectionEstimate();
            });
            document.getElementById("product_fulfillment_table").addEventListener("focusout", event => {
                if (event.target.matches("input[type=number]")) setTimeout(gffcSortFulfillmentRows, 0);
            });

        </script>';
    echo '
        <script>
            // ---------------------------------------------------------------
            // Crowdsourced fraud database (keyed on shipping address).
            // Checks this order\'s shipping address against reports from all
            // FFL Cockpit dealers; a match blocks auto-fulfillment server-side
            // and is surfaced prominently here.
            // ---------------------------------------------------------------
            const gffcFraudCustomer = ' . wp_json_encode($gffc_fraud_customer) . ';
            const gffcFraudApiKey = "' . esc_js($aKey) . '";
            // Complete raw order payload, stored on fraud reports for future
            // fraud-scoring flexibility. Sent only when reporting, not on checks.
            const gffcFraudOrderJson = ' . wp_json_encode($order->get_data()) . ';

            function gffcFraudEsc(str){
                return String(str == null ? "" : str)
                    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
            }

            // The fraud UI renders inside the main WooCommerce "Order details"
            // panel (below the General/Billing/Shipping columns) so it sits with
            // the customer data it describes; the metabox div is the fallback
            // home if that panel is not on the page.
            function gffcGetFraudContainer(){
                var el = document.getElementById("gffc_fraud_alert");
                var panel = document.getElementById("order_data");
                if (el && panel && el.parentElement !== panel){
                    panel.appendChild(el);
                    el.style.cssText = "clear:both;margin-top:12px;";
                }
                return el;
            }

            function gffcRenderFraudStatus(fraud){
                var el = gffcGetFraudContainer();
                if (!el) return;
                // Compact companion strip inside the FFL Cockpit metabox, next to
                // the fulfillment/ordering controls.
                var mini = document.getElementById("gffc_fraud_alert_mini");
                if (mini) mini.innerHTML = "";
                if (!gffcFraudCustomer.shipping_address_1 && !gffcFraudCustomer.email && !gffcFraudCustomer.phone){
                    el.innerHTML = "";
                    return;
                }
                if (fraud && fraud.matched){
                    // Severity tiers: one report is a warning (amber); reports from
                    // multiple independent dealers are a full alert (red).
                    var single = (fraud.report_count == 1);
                    var theme = single
                        ? {border: "#f59e0b", bg: "#fffbeb", strong: "#92400e", text: "#78350f", icon: "fa-exclamation-circle"}
                        : {border: "#dc2626", bg: "#fef2f2", strong: "#991b1b", text: "#7f1d1d", icon: "fa-exclamation-triangle"};
                    var heading = single
                        ? "FRAUD WARNING: 1 dealer has reported this customer as fraudulent"
                        : "FRAUD ALERT: " + fraud.report_count + " dealers have reported this customer as fraudulent";
                    var matchedLabels = {"shipping_address": "Shipping Address", "billing_address": "Billing Address", "email": "Email", "phone": "Phone Number", "name": "Customer Name", "ip": "IP Address", "items": "Items Purchased"};
                    var divider = single ? "#fde68a" : "#fecaca";
                    var joinEsc = function(list, sep){ return (list || []).map(gffcFraudEsc).join(sep); };

                    // "Matched on" rendered as pill badges instead of a comma run-on.
                    var chips = (fraud.matched_on || []).map(function(m){
                        return "<span style=\"display:inline-block;background:#ffffff;border:1px solid " + theme.border + ";color:" + theme.strong + ";border-radius:999px;padding:2px 10px;font-size:11px;font-weight:600;\">" + gffcFraudEsc(matchedLabels[m] || m) + "</span>";
                    }).join("");

                    var dates = [];
                    if (fraud.first_reported) dates.push("First reported " + gffcFraudEsc(String(fraud.first_reported).substring(0,10)));
                    if (fraud.last_reported) dates.push("Last reported " + gffcFraudEsc(String(fraud.last_reported).substring(0,10)));

                    // Evidence as an aligned label/value grid.
                    var rows = [];
                    if (fraud.names_used && fraud.names_used.length > 0) rows.push(["Name(s) used", joinEsc(fraud.names_used, ", ")]);
                    if (fraud.emails_used && fraud.emails_used.length > 0) rows.push(["Email(s) used", joinEsc(fraud.emails_used, ", ")]);
                    if (fraud.phones_used && fraud.phones_used.length > 0) rows.push(["Phone(s) used", joinEsc(fraud.phones_used, ", ")]);
                    if (fraud.ips_used && fraud.ips_used.length > 0) rows.push(["IP(s) used", joinEsc(fraud.ips_used, ", ")]);
                    if (fraud.addresses_used && fraud.addresses_used.length > 0) rows.push(["Drop address(es)", joinEsc(fraud.addresses_used, "<br>")]);
                    if (fraud.billing_used && fraud.billing_used.length > 0) rows.push(["Cardholder (victim)", joinEsc(fraud.billing_used, "<br>")]);
                    var hasItemOverlap = fraud.items_overlap && fraud.items_overlap.length > 0;
                    if (fraud.items_used && fraud.items_used.length > 0 && !hasItemOverlap) rows.push(["Item(s) reported", joinEsc(fraud.items_used, "<br>")]);
                    if (fraud.notes && fraud.notes.length > 0) rows.push(["Dealer notes", joinEsc(fraud.notes, "<br>")]);
                    var rowsHtml = rows.map(function(r){
                        return "<div style=\"display:flex;gap:12px;padding:3px 0;\">" +
                                   "<div style=\"flex:0 0 145px;font-size:12px;font-weight:600;color:" + theme.strong + ";\">" + r[0] + "</div>" +
                                   "<div style=\"flex:1;font-size:12px;color:" + theme.text + ";line-height:1.5;\">" + r[1] + "</div>" +
                               "</div>";
                    }).join("");

                    // Item matches get their own callouts rather than shouting caps in the list.
                    var callouts = "";
                    if (hasItemOverlap){
                        callouts += "<div style=\"background:#ffffff;border:1px solid " + theme.border + ";border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;font-weight:600;color:" + theme.strong + ";\">" +
                                        "<i class=\"fas fa-box-open\" style=\"margin-right:6px;\"></i>This order contains item(s) from reported fraud orders: " + joinEsc(fraud.items_overlap, " | ") +
                                    "</div>";
                    }
                    if (fraud.items_similar && fraud.items_similar.length > 0){
                        callouts += "<div style=\"background:#ffffff;border:1px dashed " + theme.border + ";border-radius:6px;padding:8px 12px;margin-top:10px;font-size:12px;color:" + theme.strong + ";\">" +
                                        "<i class=\"fas fa-box-open\" style=\"margin-right:6px;\"></i>Similar item(s) to reported fraud orders (possible variant): " + joinEsc(fraud.items_similar, " | ") +
                                    "</div>";
                    }
                    var billingNote = "";
                    if ((fraud.matched_on || []).indexOf("billing_address") >= 0){
                        billingNote = "A billing-address match usually means the <b>same stolen card</b> is being reused &mdash; " +
                                      "the billing address belongs to the cardholder (the victim), not the fraudster; the shipping " +
                                      "address is where the criminal wants the item sent. ";
                    }
                    var actionBtn = "";
                    if (fraud.reported_by_you){
                        actionBtn = "<button type=\"button\" class=\"button\" onclick=\"gffcRemoveFraudReport();\" style=\"border-color:" + theme.border + ";color:" + theme.strong + ";\">Remove My Fraud Report</button>";
                    } else if (!gffcFraudCustomer.shipping_is_ffl){
                        actionBtn = "<button type=\"button\" onclick=\"gffcReportFraud();\" title=\"Add your own fraud report for this order, on top of the existing report(s) from other dealers\" " +
                            "style=\"background:" + theme.border + ";color:#ffffff;border:none;padding:10px 18px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:700;box-shadow:0 2px 6px rgba(0,0,0,0.2);transition:all 0.15s ease;\" " +
                            "onmouseover=\"this.style.background=\'" + theme.strong + "\';this.style.transform=\'translateY(-1px)\';\" onmouseout=\"this.style.background=\'" + theme.border + "\';this.style.transform=\'\';\">" +
                            "<i class=\"fas fa-flag\" style=\"margin-right:7px;\"></i>Report This Order as Fraud Too</button>";
                    }
                    el.innerHTML =
                        "<div style=\"background:" + theme.bg + ";border:1px solid " + theme.border + ";border-left:4px solid " + theme.border + ";border-radius:8px;padding:14px 18px;margin:5px 0;\">" +
                            "<div style=\"display:flex;align-items:center;gap:12px;flex-wrap:wrap;\">" +
                                "<i class=\"fas " + theme.icon + "\" style=\"color:" + theme.border + ";font-size:22px;\"></i>" +
                                "<div style=\"flex:1;min-width:240px;\">" +
                                    "<div style=\"font-size:15px;font-weight:700;color:" + theme.strong + ";\">" + heading + "</div>" +
                                    (dates.length > 0 ? "<div style=\"font-size:11px;color:" + theme.text + ";opacity:0.8;margin-top:2px;\">" + dates.join(" &nbsp;&middot;&nbsp; ") + "</div>" : "") +
                                "</div>" +
                                (actionBtn ? "<div style=\"flex-shrink:0;\">" + actionBtn + "</div>" : "") +
                            "</div>" +
                            (chips ? "<div style=\"margin-top:12px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;\">" +
                                        "<span style=\"font-size:10px;font-weight:700;letter-spacing:0.05em;color:" + theme.text + ";opacity:0.8;margin-right:2px;\">MATCHED ON</span>" + chips +
                                     "</div>" : "") +
                            (rowsHtml ? "<div style=\"margin-top:12px;padding-top:10px;border-top:1px solid " + divider + ";\">" + rowsHtml + "</div>" : "") +
                            callouts +
                            "<div style=\"margin-top:12px;padding-top:10px;border-top:1px solid " + divider + ";color:" + theme.text + ";opacity:0.9;font-size:11px;font-style:italic;line-height:1.5;\">" +
                                billingNote +
                                "Auto-fulfillment is disabled for this order. Review it carefully before fulfilling manually. " +
                                "Reports are crowdsourced from FFL Cockpit dealers and may contain mistakes &mdash; use your judgment." +
                            "</div>" +
                            "<div style=\"margin-top:8px;display:flex;flex-wrap:wrap;gap:4px 16px;align-items:center;font-size:10px;color:" + theme.text + ";opacity:0.75;\">" +
                                "<span style=\"font-weight:700;letter-spacing:0.05em;\">SEVERITY</span>" +
                                "<span style=\"display:inline-flex;align-items:center;gap:5px;\"><span style=\"width:9px;height:9px;border-radius:50%;background:#f59e0b;display:inline-block;\"></span>Warning &mdash; reported by 1 dealer</span>" +
                                "<span style=\"display:inline-flex;align-items:center;gap:5px;\"><span style=\"width:9px;height:9px;border-radius:50%;background:#dc2626;display:inline-block;\"></span>Alert &mdash; reported by 2+ dealers</span>" +
                            "</div>" +
                        "</div>";
                    if (mini){
                        mini.innerHTML =
                            "<div style=\"display:flex;align-items:center;gap:8px;background:" + theme.bg + ";border:1px solid " + theme.border + ";border-left:4px solid " + theme.border + ";border-radius:6px;padding:8px 12px;margin:6px 0 10px 0;font-size:12px;font-weight:600;color:" + theme.strong + ";text-align:left;\">" +
                                "<i class=\"fas " + theme.icon + "\" style=\"color:" + theme.border + ";font-size:14px;\"></i>" +
                                "<span>" + heading + " &mdash; review the fraud alert in the Order details section before creating distributor orders.</span>" +
                            "</div>";
                    }
                } else if (gffcFraudCustomer.shipping_is_ffl){
                    // FFL-destination orders are not reportable; show nothing.
                    el.innerHTML = "";
                } else {
                    // No match: no status noise, just a clear report entry point.
                    el.innerHTML =
                        "<div style=\"display:flex;justify-content:flex-end;padding:2px 0;\">" +
                            "<button type=\"button\" onclick=\"gffcReportFraud();\" title=\"Report this order to the crowdsourced FFL Cockpit fraud database\" " +
                                "style=\"display:inline-flex;align-items:center;gap:7px;background:#ffffff;border:1px solid #d1d5db;border-radius:8px;padding:6px 12px;cursor:pointer;font-size:12px;font-weight:600;color:#b91c1c;box-shadow:0 1px 2px rgba(0,0,0,0.05);transition:all 0.15s ease;\" " +
                                "onmouseover=\"this.style.background=\'#fef2f2\';this.style.borderColor=\'#fca5a5\';\" onmouseout=\"this.style.background=\'#ffffff\';this.style.borderColor=\'#d1d5db\';\">" +
                                "<img src=\"" + (typeof imageBaseUrl !== "undefined" ? imageBaseUrl : "") + "ffl-cockpit-logo.svg\" alt=\"FFL Cockpit\" style=\"height:16px;width:auto;display:block;\" onerror=\"this.style.display=\'none\'\"/>" +
                                "<i class=\"fas fa-flag\" style=\"font-size:11px;\"></i>" +
                                "Report Fraud" +
                            "</button>" +
                        "</div>";
                }
            }

            function gffcFraudApiCall(action, extraData){
                var payload = Object.assign({"api_key": gffcFraudApiKey}, gffcFraudCustomer, extraData || {});
                return fetch("https://ffl-api.garidium.com", {
                    method: "POST",
                    headers: {
                        "Accept": "application/json",
                        "Content-Type": "application/json",
                        "x-api-key": gffcFraudApiKey
                    },
                    body: JSON.stringify({"action": action, "data": payload})
                }).then(function(r){ return r.json(); });
            }

            function gffcReportFraud(){
                if (gffcFraudCustomer.shipping_is_ffl){
                    alert("This order ships to an FFL dealer\'s premises. FFL-destination orders are not recorded in the fraud database (fraud pickup at a licensed dealer requires ID, and recording the FFL\'s business address would wrongly flag every order to that FFL).");
                    return;
                }
                if (!gffcFraudCustomer.shipping_address_1){
                    alert("This order has no shipping address to report.");
                    return;
                }
                gffcShowFraudReportModal();
            }

            function gffcCloseFraudReportModal(){
                var m = document.getElementById("gffc-fraud-report-modal");
                if (m) m.remove();
            }

            function gffcShowFraudReportModal(){
                gffcCloseFraudReportModal();
                var c = gffcFraudCustomer;
                var shippingLine = [c.shipping_address_1, c.shipping_city, c.shipping_state].filter(Boolean).join(", ")
                    + (c.shipping_postcode ? " " + c.shipping_postcode : "");
                var billingLine = c.billing_address_1
                    ? [c.billing_address_1, c.billing_city, c.billing_state].filter(Boolean).join(", ")
                      + (c.billing_postcode ? " " + c.billing_postcode : "")
                    : "n/a";
                var modal = document.createElement("div");
                modal.id = "gffc-fraud-report-modal";
                modal.style.cssText = "position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(15,23,42,0.55);z-index:100100;display:flex;align-items:center;justify-content:center;";
                modal.innerHTML = `
                    <div style="background:#ffffff;border-radius:12px;max-width:560px;width:92%;max-height:90vh;overflow-y:auto;box-shadow:0 20px 60px rgba(0,0,0,0.35);font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;">
                        <div style="background:linear-gradient(135deg,#dc2626 0%,#991b1b 100%);color:#ffffff;padding:16px 20px;border-radius:12px 12px 0 0;display:flex;justify-content:space-between;align-items:center;">
                            <div style="font-size:17px;font-weight:700;"><i class="fas fa-flag" style="margin-right:8px;"></i>Report Fraudulent Order</div>
                            <button type="button" onclick="gffcCloseFraudReportModal()" style="background:rgba(255,255,255,0.15);border:none;color:#ffffff;width:30px;height:30px;border-radius:6px;cursor:pointer;font-size:16px;line-height:1;" onmouseover="this.style.background=\'rgba(255,255,255,0.3)\'" onmouseout="this.style.background=\'rgba(255,255,255,0.15)\'">&times;</button>
                        </div>
                        <div style="padding:20px;">
                            <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;font-size:13px;color:#334155;line-height:1.7;">
                                <div><span style="display:inline-block;width:150px;color:#64748b;font-weight:600;">Customer</span>${gffcFraudEsc(c.shipping_name || "Unknown")}</div>
                                <div><span style="display:inline-block;width:150px;color:#64748b;font-weight:600;">Shipping (drop point)</span>${gffcFraudEsc(shippingLine)}</div>
                                <div><span style="display:inline-block;width:150px;color:#64748b;font-weight:600;">Billing (cardholder)</span>${gffcFraudEsc(billingLine)}</div>
                            </div>
                            <div style="background:#fffbeb;border-left:4px solid #f59e0b;border-radius:6px;padding:10px 14px;margin-top:14px;font-size:12px;color:#78350f;line-height:1.6;">
                                All FFL Cockpit dealers will see a fraud alert for orders matching this shipping/billing address,
                                email, or phone, and auto-fulfillment will be disabled for those orders. Only report orders you
                                truly believe are fraudulent (e.g. confirmed stolen card / chargeback). You can remove your report later.
                            </div>
                            <label for="gffc-fraud-notes" style="display:block;margin:16px 0 6px 0;font-size:13px;font-weight:600;color:#334155;">Note for other dealers <span style="font-weight:400;color:#94a3b8;">(optional)</span></label>
                            <textarea id="gffc-fraud-notes" rows="3" maxlength="500" placeholder="e.g. Chargeback on stolen Visa, June 2026" style="width:100%;box-sizing:border-box;border:1px solid #cbd5e1;border-radius:8px;padding:10px 12px;font-size:13px;color:#334155;resize:vertical;font-family:inherit;"></textarea>
                            <div style="margin-top:12px;font-size:11px;color:#94a3b8;line-height:1.5;">
                                By reporting, the customer details on this order (name, addresses, email, phone, IP, and items)
                                are shared with other FFL Cockpit dealers for fraud-prevention purposes. Mistaken reports can be
                                disputed at support@garidium.com.
                            </div>
                            <div id="gffc-fraud-modal-error" style="display:none;background:#fef2f2;border:1px solid #fecaca;border-radius:6px;padding:8px 12px;margin-top:12px;font-size:12px;color:#991b1b;"></div>
                            <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
                                <button type="button" onclick="gffcCloseFraudReportModal()" style="background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;padding:9px 18px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:500;" onmouseover="this.style.background=\'#e2e8f0\'" onmouseout="this.style.background=\'#f1f5f9\'">Cancel</button>
                                <button type="button" id="gffc-fraud-submit-btn" onclick="gffcSubmitFraudReport()" style="background:#dc2626;color:#ffffff;border:none;padding:9px 18px;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600;" onmouseover="this.style.background=\'#b91c1c\'" onmouseout="this.style.background=\'#dc2626\'"><i class="fas fa-flag" style="margin-right:6px;"></i>Report Fraud</button>
                            </div>
                        </div>
                    </div>
                `;
                modal.addEventListener("click", function(e){
                    if (e.target === modal) gffcCloseFraudReportModal();
                });
                document.body.appendChild(modal);
                var notesInput = document.getElementById("gffc-fraud-notes");
                if (notesInput) notesInput.focus();
            }

            function gffcSubmitFraudReport(){
                var btn = document.getElementById("gffc-fraud-submit-btn");
                var errDiv = document.getElementById("gffc-fraud-modal-error");
                var notesInput = document.getElementById("gffc-fraud-notes");
                var notes = notesInput ? notesInput.value.trim() : "";
                if (btn){
                    btn.disabled = true;
                    btn.innerHTML = "<i class=\"fas fa-spinner fa-spin\" style=\"margin-right:6px;\"></i>Reporting...";
                }
                if (errDiv) errDiv.style.display = "none";
                var fail = function(){
                    if (errDiv){
                        errDiv.innerHTML = "Failed to save the fraud report, please try again. Contact support@garidium.com if this persists.";
                        errDiv.style.display = "block";
                    }
                    if (btn){
                        btn.disabled = false;
                        btn.innerHTML = "<i class=\"fas fa-flag\" style=\"margin-right:6px;\"></i>Report Fraud";
                    }
                };
                gffcFraudApiCall("report_fraud_order", {"notes": notes, "order_json": gffcFraudOrderJson})
                    .then(function(data){
                        if (data && data.success){
                            gffcCloseFraudReportModal();
                            gffcRenderFraudStatus(data.fraud);
                        } else {
                            if (data && data.message && errDiv){
                                errDiv.innerHTML = gffcFraudEsc(data.message);
                                errDiv.style.display = "block";
                                if (btn){
                                    btn.disabled = false;
                                    btn.innerHTML = "<i class=\"fas fa-flag\" style=\"margin-right:6px;\"></i>Report Fraud";
                                }
                            } else {
                                fail();
                            }
                        }
                    })
                    .catch(function(err){
                        console.error(err);
                        fail();
                    });
            }

            function gffcRemoveFraudReport(){
                if (!window.confirm("Remove YOUR fraud report(s) matching this customer (by shipping/billing address, email, or phone)?\n\nReports from other dealers (if any) will remain.")){
                    return;
                }
                gffcFraudApiCall("remove_fraud_report")
                    .then(function(data){
                        if (data && data.success){
                            gffcRenderFraudStatus(data.fraud);
                        } else {
                            alert("Failed to remove the fraud report, please try again. Contact support@garidium.com if this persists.");
                        }
                    })
                    .catch(function(err){
                        console.error(err);
                        alert("Failed to remove the fraud report, please try again. Contact support@garidium.com if this persists.");
                    });
            }

            // Initial check on page load.
            if (gffcFraudCustomer.shipping_address_1 || gffcFraudCustomer.email || gffcFraudCustomer.phone){
                gffcFraudApiCall("check_fraud_address")
                    .then(function(data){
                        if (data && data.success){
                            gffcRenderFraudStatus(data.fraud);
                        }
                    })
                    .catch(function(err){ console.error("Fraud check failed:", err); });
            }
        </script>';
}
