<?php
/** WooCommerce selectors and local GunBroker posting-block management. */
defined('ABSPATH') || exit;

class GFFC_GunBroker_Local_Admin
{
    public function register()
    {
        add_action('wp_ajax_gffc_gunbroker_local_options', array($this, 'options'));
        add_action('wp_ajax_gffc_gunbroker_local_blocks', array($this, 'blocks'));
        add_action('wp_ajax_gffc_gunbroker_rule_remove', array($this, 'remove_rule_listings'));
        add_action('wp_ajax_gffc_gunbroker_local_mapping_products', array($this, 'mapping_products'));
    }

    /** Read the eligible products selected by the unsaved rule draft, in pages. */
    public function mapping_products()
    {
        if (!current_user_can('manage_options') ||
            !check_ajax_referer('gffc_gunbroker_local', '_ajax_nonce', false)) {
            wp_send_json_error(array('message' => 'Reload the page and sign in as an administrator.'), 403);
            return;
        }
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' ||
            !is_string($_POST['rules'] ?? null) || strlen($_POST['rules']) > 200000 ||
            !is_string($_POST['page'] ?? null) || !preg_match('/^[1-9][0-9]{0,4}$/', $_POST['page'])) {
            wp_send_json_error(array('message' => 'Invalid mapping preview request.'), 400);
            return;
        }
        $rules = json_decode(wp_unslash($_POST['rules']), true);
        if (!is_array($rules) || count($rules) > 200 || ($rules && array_keys($rules) !== range(0, count($rules) - 1))) {
            wp_send_json_error(array('message' => 'Choose valid product rules.'), 400);
            return;
        }
        foreach ($rules as $rule) {
            if (!is_array($rule)) {
                wp_send_json_error(array('message' => 'Invalid product rule.'), 400);
                return;
            }
            foreach (array('tags', 'categories', 'skus') as $field) {
                if (!isset($rule[$field])) continue;
                if (!is_array($rule[$field]) || count($rule[$field]) > 1000) {
                    wp_send_json_error(array('message' => 'Invalid product selector.'), 400);
                    return;
                }
                foreach ($rule[$field] as $value) {
                    if (!is_string($value) || strlen($value) > 250 || trim($value) === '') {
                        wp_send_json_error(array('message' => 'Invalid product selector.'), 400);
                        return;
                    }
                }
            }
        }
        if (!function_exists('wc_get_product')) {
            wp_send_json_error(array('message' => 'WooCommerce must be active.'), 400);
            return;
        }
        $ids = self::local_product_ids('', (int) $_POST['page'], $rules, 200);
        if ($ids === null) {
            wp_send_json_error(array('message' => 'Could not check website products. Try again.'), 500);
            return;
        }
        $products = array();
        $categories = array();
        // Use the entire taxonomy: a parent is still a parent when its children
        // have no selected products, or appear on a later product page.
        $taxonomy = self::website_category_tree();
        if ($taxonomy === null) {
            wp_send_json_error(array('message' => 'Could not read the website category tree. Try again.'), 500);
            return;
        }
        foreach (array_slice($ids, 0, 200) as $id) {
            $product = wc_get_product($id);
            if (!$product || self::exclusion($product) !== '') continue;
            $terms = wp_get_object_terms($id, 'product_cat');
            if (is_wp_error($terms)) {
                wp_send_json_error(array('message' => 'Could not read product categories. Try again.'), 500);
                return;
            }
            $category_ids = array();
            foreach ($terms as $term) {
                $key = (string) $term->term_id;
                $category_ids[] = $key;
                if (!isset($taxonomy[$key])) {
                    wp_send_json_error(array('message' => 'Website categories changed. Refresh and try again.'), 409);
                    return;
                }
                // Include ancestors even when products are assigned only to a child.
                foreach ($taxonomy[$key]['ancestor_ids'] as $ancestor) $categories[$ancestor] = $taxonomy[$ancestor];
                $categories[$key] = $taxonomy[$key];
            }
            $products[] = array('id' => (int) $id, 'sku' => (string) $product->get_sku(),
                'name' => html_entity_decode(wp_strip_all_tags($product->get_name()), ENT_QUOTES, 'UTF-8'),
                'category_ids' => $category_ids);
        }
        $excluded = array(); $excluded_more = false;
        if (!$products && !$ids && (int) $_POST['page'] === 1) {
            // Explain an empty scan using the same selectors, without weakening
            // the eligibility filter used for mapping and listing products.
            $candidates = self::local_product_ids('', 1, $rules, 20, false);
            if ($candidates === null) {
                wp_send_json_error(array('message' => 'Could not check excluded products. Try again.'), 500);
                return;
            }
            $excluded_more = count($candidates) > 20;
            foreach (array_slice($candidates, 0, 20) as $id) {
                $product = wc_get_product($id);
                if (!$product) continue;
                $reason = self::exclusion($product);
                $excluded[] = array('id' => (int) $id,
                    'name' => html_entity_decode(wp_strip_all_tags($product->get_name()), ENT_QUOTES, 'UTF-8'),
                    'reason' => $reason !== '' ? $reason : 'WooCommerce product lookup data needs to be refreshed',
                    'edit_url' => get_edit_post_link($id, 'raw'));
            }
        }
        wp_send_json_success(array('products' => $products, 'categories' => array_values($categories),
            'more' => count($ids) > 200, 'excluded' => $excluded, 'excluded_more' => $excluded_more));
    }

    private static function website_category_tree()
    {
        $terms = get_terms(array('taxonomy' => 'product_cat', 'hide_empty' => false));
        if (is_wp_error($terms)) return null;
        $rows = array();
        foreach ($terms as $term) {
            $id = (string) $term->term_id;
            $rows[$id] = array('id' => $id,
                'name' => html_entity_decode(wp_strip_all_tags($term->name), ENT_QUOTES, 'UTF-8'),
                'parent_id' => (string) $term->parent, 'is_leaf' => true);
        }
        foreach ($rows as $row) {
            if (isset($rows[$row['parent_id']])) $rows[$row['parent_id']]['is_leaf'] = false;
        }
        foreach ($rows as $id => &$row) {
            $parts = array($row['name']); $ancestors = array(); $seen = array($id => true);
            $parent = $row['parent_id'];
            while ($parent !== '0') {
                if (isset($seen[$parent]) || !isset($rows[$parent])) return null;
                $seen[$parent] = true;
                array_unshift($parts, $rows[$parent]['name']);
                array_unshift($ancestors, (string) $parent);
                $parent = $rows[$parent]['parent_id'];
            }
            $row['path'] = implode(' > ', $parts);
            $row['ancestor_ids'] = $ancestors;
        }
        unset($row);
        return $rows;
    }

    public function remove_rule_listings()
    {
        if (!current_user_can('manage_options') ||
            !check_ajax_referer('gffc_gunbroker_local', '_ajax_nonce', false)) {
            wp_send_json_error(array('message' => 'Reload the page and sign in as an administrator.'), 403);
            return;
        }
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST' ||
            !is_string($_POST['rule_index'] ?? null) || !preg_match('/^(0|[1-9][0-9]{0,4})$/', $_POST['rule_index']) ||
            !is_string($_POST['rules'] ?? null) || !is_string($_POST['account'] ?? null)) {
            wp_send_json_error(array('message' => 'Choose a saved local inventory rule.'), 400);
            return;
        }
        $rules = json_decode(wp_unslash($_POST['rules']), true);
        $account = json_decode(wp_unslash($_POST['account']), true);
        $index = (int) $_POST['rule_index'];
        if (!is_array($rules) || !$rules || array_keys($rules) !== range(0, count($rules) - 1) ||
            !isset($rules[$index]) || !is_array($rules[$index]) || !is_array($account)) {
            wp_send_json_error(array('message' => 'Save your rule changes before removing listings.'), 400);
            return;
        }
        $key = trim((string) get_option('g_ffl_cockpit_key', ''));
        if ($key === '') {
            wp_send_json_error(array('message' => 'Save your Cockpit API key before removing listings.'), 400);
            return;
        }
        $response = wp_remote_post('https://ffl-api.garidium.com', array(
            'headers' => array('x-api-key' => $key, 'Content-Type' => 'application/json', 'Origin' => home_url()),
            'body' => wp_json_encode(array('action' => 'remove_gunbroker_rule_listings', 'data' => array(
                'site_url' => home_url(), 'rule_index' => $index, 'rules' => $rules, 'account' => $account))), 'timeout' => 28,
        ));
        $result = is_wp_error($response) ? null : json_decode(wp_remote_retrieve_body($response), true);
        $status = is_wp_error($response) ? 0 : wp_remote_retrieve_response_code($response);
        if ($status === 200 && is_array($result) && ($result['success'] ?? false) === true &&
            is_string($result['job_id'] ?? null) && $result['job_id'] !== '') {
            wp_send_json_success(array('job_id' => $result['job_id']));
            return;
        }
        $rejected = is_array($result) && ($result['success'] ?? null) === false && $status >= 400 && $status < 500;
        $message = $rejected && is_string($result['message'] ?? null) ? $result['message'] :
            'Could not confirm the removal request. Check Cockpit Logs before trying again; the job may already be queued.';
        wp_send_json_error(array('message' => $message, 'outcome_unknown' => !$rejected), $rejected ? $status : 502);
    }

    public function blocks()
    {
        if (!current_user_can('manage_options') ||
            !check_ajax_referer('gffc_gunbroker_local', '_ajax_nonce', false)) {
            wp_send_json_error(array('message' => 'Reload the page and sign in as an administrator.'), 403);
            return;
        }
        $method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $input = $method === 'POST' ? $_POST : $_GET;
        foreach (array('operation', 'page', 'id', 'version') as $field) {
            if (isset($input[$field]) && !is_scalar($input[$field])) {
                wp_send_json_error(array('message' => 'Invalid blocked-product request.'), 400);
                return;
            }
        }
        $operation = (string) wp_unslash($input['operation'] ?? 'list');
        $actions = array('list' => 'get_gunbroker_local_blocks',
            'clear' => 'clear_gunbroker_local_block', 'clear_all' => 'clear_all_gunbroker_local_blocks');
        if (!isset($actions[$operation]) || !in_array($method, array('GET', 'POST'), true) ||
            ($operation !== 'list' && $method !== 'POST')) {
            wp_send_json_error(array('message' => 'Use the clear-block controls to request a retry.'), 400);
            return;
        }
        $key = trim((string) get_option('g_ffl_cockpit_key', ''));
        if ($key === '') {
            wp_send_json_error(array('message' => 'Save your Cockpit API key before managing blocked products.'), 400);
            return;
        }
        $data = array('site_url' => home_url());
        if ($operation === 'list') {
            $page = (string) ($input['page'] ?? '1');
            if (!preg_match('/^[1-9][0-9]{0,4}$/', $page) || (int) $page > 10000) {
                wp_send_json_error(array('message' => 'Invalid page.'), 400);
                return;
            }
            $data['page'] = (int) $page;
        } elseif ($operation === 'clear') {
            $data['id'] = (string) wp_unslash($input['id'] ?? '');
            $data['version'] = (string) wp_unslash($input['version'] ?? '');
            if (!preg_match('/^L[0-9a-f]{13}$/', $data['id']) || !preg_match('/^[0-9a-f]{64}$/', $data['version'])) {
                wp_send_json_error(array('message' => 'Refresh the blocked-product list and try again.'), 400);
                return;
            }
        }
        $response = wp_remote_post('https://ffl-api.garidium.com', array(
            'headers' => array('x-api-key' => $key, 'Content-Type' => 'application/json', 'Origin' => home_url()),
            'body' => wp_json_encode(array('action' => $actions[$operation], 'data' => $data)), 'timeout' => 28,
        ));
        $result = is_wp_error($response) ? null : json_decode(wp_remote_retrieve_body($response), true);
        $status = is_wp_error($response) ? 0 : wp_remote_retrieve_response_code($response);
        if (is_wp_error($response) || $status !== 200 ||
            !is_array($result) || ($result['success'] ?? false) !== true) {
            $message = is_array($result) && is_string($result['message'] ?? null) ? $result['message'] :
                'Blocked local inventory is unavailable. Check that the Cockpit service is up to date, then retry.';
            // Keep expected API rejections (e.g. a changed block) as client errors.
            // Converting these to 502 can cause a hosting proxy to replace our JSON with HTML.
            $rejected = is_array($result) && ($result['success'] ?? null) === false && $status >= 400 && $status < 500;
            wp_send_json_error(array('message' => $message,
                'outcome_unknown' => $operation !== 'list' && !$rejected), $rejected ? $status : 502);
            return;
        }
        if ($operation !== 'list') {
            if (!is_int($result['cleared'] ?? null) || $result['cleared'] < 0) {
                wp_send_json_error(array('message' => 'The Cockpit service did not confirm the clear result. Refresh blocked products to check their current status.',
                    'outcome_unknown' => true), 502);
                return;
            }
            $reply = array('cleared' => $result['cleared']);
            if (array_key_exists('retry_delay_seconds', $result)) {
                if (!is_int($result['queued'] ?? null) || $result['queued'] < 0 ||
                    !is_int($result['retry_delay_seconds']) || $result['retry_delay_seconds'] <= 0) {
                    wp_send_json_error(array('message' => 'The retry result could not be confirmed. Refresh blocked products.',
                        'outcome_unknown' => true), 502);
                    return;
                }
                $reply['queued'] = $result['queued'];
                $reply['retry_delay_seconds'] = $result['retry_delay_seconds'];
            }
            wp_send_json_success($reply);
            return;
        }
        if (!is_array($result['blocks'] ?? null) || !is_int($result['total'] ?? null)) {
            wp_send_json_error(array('message' => 'Invalid blocked-product response. Try again shortly.'), 502);
            return;
        }
        $rows = array();
        foreach ($result['blocks'] as $block) {
            if (!is_array($block) || !is_int($block['product_id'] ?? null) || $block['product_id'] <= 0 ||
                !is_string($block['id'] ?? null) || !preg_match('/^L[0-9a-f]{13}$/', $block['id']) ||
                !is_string($block['version'] ?? null) || !preg_match('/^[0-9a-f]{64}$/', $block['version']) ||
                !is_string($block['reason'] ?? null)) {
                wp_send_json_error(array('message' => 'Invalid blocked-product response. Refresh and try again.'), 502);
                return;
            }
            $product = function_exists('wc_get_product') ? wc_get_product($block['product_id']) : null;
            $block['label'] = $product ? html_entity_decode(wp_strip_all_tags($product->get_name()), ENT_QUOTES, 'UTF-8') :
                'Product #' . $block['product_id'] . ' (unavailable)';
            $block['sku'] = $product ? (string) $product->get_sku() : '';
            $block['edit_url'] = $product ? get_edit_post_link($block['product_id'], 'raw') : null;
            $rows[] = $block;
        }
        wp_send_json_success(array('blocks' => $rows, 'total' => $result['total'], 'more' => !empty($result['more']),
            'pending_total' => is_int($result['pending_total'] ?? null) ? $result['pending_total'] : 0));
    }

    public function options()
    {
        if (!current_user_can('manage_options') ||
            !check_ajax_referer('gffc_gunbroker_local', '_ajax_nonce', false)) {
            wp_send_json_error(array('message' => 'Reload the page and sign in as an administrator.'), 403);
            return;
        }
        if (!function_exists('wc_get_product')) {
            wp_send_json_error(array('message' => 'WooCommerce must be active to choose local products.'), 400);
            return;
        }
        foreach (array('kind', 'q', 'page', 'ids', 'tree', 'description') as $parameter) {
            if (isset($_GET[$parameter]) && !is_scalar($_GET[$parameter])) {
                wp_send_json_error(array('message' => 'Invalid search parameters.'), 400);
                return;
            }
        }
        $kind = sanitize_key(wp_unslash($_GET['kind'] ?? ''));
        if ($kind === 'gunbroker_categories') {
            $this->gunbroker_categories();
            return;
        }
        if ($kind === 'override_products') {
            $this->override_products();
            return;
        }
        $search =sanitize_text_field(wp_unslash($_GET['q'] ?? ''));
        if (!is_string($search) || strlen($search) > 150) {
            wp_send_json_error(array('message' => 'Use a shorter search.'), 400);
            return;
        }
        if ($kind === 'categories' && ($_GET['tree'] ?? '') === '1') {
            // Return the complete hierarchy so searching and paging cannot
            // separate children from their parents in the category picker.
            $tree = self::website_category_tree();
            if ($tree === null) {
                wp_send_json_error(array('message' => 'Could not load website categories. Try again.'), 500);
                return;
            }
            $results = array();
            foreach ($tree as $row) {
                $results[] = array('value' => $row['id'], 'label' => $row['name'],
                    'path' => $row['path'], 'parent_id' => $row['parent_id'],
                    'ancestor_ids' => $row['ancestor_ids'], 'is_leaf' => $row['is_leaf']);
            }
            wp_send_json_success(array('results' => $results, 'more' => false));
            return;
        }
        if ($kind === 'products') {
            if (strlen(trim($search)) < 2) {
                wp_send_json_success(array('results' => array(), 'more' => false));
                return;
            }
            $page = max(1, min(500, absint($_GET['page'] ?? 1)));
            // Filter eligibility before LIMIT so distributor matches cannot crowd out local stock.
            $ids = self::local_product_ids($search, $page);
            if ($ids === null) {
                wp_send_json_error(array('message' => 'Could not search local products. Try again shortly.'), 500);
                return;
            }
            $results = array();
            foreach (array_slice($ids, 0, 40) as $id) {
                $product = wc_get_product($id);
                if (!$product) {
                    continue;
                }
                if (self::exclusion($product) !== '') {
                    continue;
                }
                $results[] = array(
                    'id' => (int) $id,
                    'value' => (string) $product->get_sku(),
                    'label' => html_entity_decode(wp_strip_all_tags($product->get_name()), ENT_QUOTES, 'UTF-8'),
                    'sku' => (string) $product->get_sku(),
                    'stock' => $product->get_stock_quantity(),
                    'disabled' => false,
                );
            }
            wp_send_json_success(array('results' => $results, 'more' => count($ids) > 40));
            return;
        }
        $taxonomies = array('tags' => 'product_tag', 'categories' => 'product_cat');
        if (!isset($taxonomies[$kind])) {
            wp_send_json_error(array('message' => 'Unknown product selector.'), 400);
            return;
        }
        $page = max(1, min(500, absint($_GET['page'] ?? 1)));
        $args = array(
            'taxonomy' => $taxonomies[$kind], 'hide_empty' => false,
            'search' => $search, 'number' => 21, 'offset' => ($page - 1) * 20,
            'orderby' => 'name', 'order' => 'ASC',
        );
        $resolve_ids = isset($_GET['ids']);
        if ($resolve_ids) {
            $raw = (string) wp_unslash($_GET['ids']);
            if (!preg_match('/^[1-9][0-9]*(,[1-9][0-9]*)*$/', $raw) || count(explode(',', $raw)) > 100) {
                wp_send_json_error(array('message' => 'Invalid selected term IDs.'), 400);
                return;
            }
            $args['include'] = array_map('absint', explode(',', $raw));
            $args['number'] = 100;
            $args['offset'] = 0;
        }
        $terms = get_terms($args);
        if (is_wp_error($terms)) {
            wp_send_json_error(array('message' => 'Could not load product tags or categories. Try again.'), 500);
            return;
        }
        $results = array();
        foreach (array_slice($terms, 0, $resolve_ids ? 100 : 20) as $term) {
            $results[] = array(
                'value' => (string) $term->term_id,
                'label' => html_entity_decode($term->name, ENT_QUOTES, 'UTF-8'),
            );
        }
        wp_send_json_success(array('results' => $results, 'more' => !$resolve_ids && count($terms) > 20));
    }

    private static function local_product_ids($search, $page, $rules = null, $limit = 40, $eligible_only = true)
    {
        global $wpdb;
        $terms = preg_split('/\s+/', trim($search));
        if (count($terms) > 10) {
            $terms = array($search);
        }
        $matches = array();
        $values = array();
        foreach ($terms as $term) {
            $like = '%' . $wpdb->esc_like($term) . '%';
            $matches[] = '(p.post_title LIKE %s OR lookup.sku LIKE %s)';
            $values[] = $like;
            $values[] = $like;
        }
        if ($rules !== null) {
            $matches = array(); $values = array();
            foreach ($rules as $rule) {
                $taxonomy_matches = array(); $sku_match = null;
                foreach (array('tags' => 'product_tag', 'categories' => 'product_cat', 'skus' => null) as $field => $taxonomy) {
                    $wanted = array_values(array_unique(array_map('strtolower', array_map('trim', $rule[$field] ?? array()))));
                    if (!$wanted) continue;
                    $placeholders = implode(',', array_fill(0, count($wanted), '%s'));
                    if ($field === 'skus') {
                        $sku_match = "LOWER(TRIM(lookup.sku)) IN ($placeholders)";
                        $values = array_merge($values, $wanted);
                    } else {
                        $taxonomy_matches[] = "EXISTS (SELECT 1 FROM {$wpdb->term_relationships} selected_rel
                            INNER JOIN {$wpdb->term_taxonomy} selected_tax ON selected_tax.term_taxonomy_id = selected_rel.term_taxonomy_id
                            INNER JOIN {$wpdb->terms} selected_term ON selected_term.term_id = selected_tax.term_id
                            WHERE selected_rel.object_id = p.ID AND selected_tax.taxonomy = %s
                            AND (CAST(selected_term.term_id AS CHAR) IN ($placeholders)
                                OR LOWER(TRIM(selected_term.name)) IN ($placeholders)
                                OR LOWER(TRIM(selected_term.slug)) IN ($placeholders)))";
                        $values = array_merge($values, array($taxonomy), $wanted, $wanted, $wanted);
                    }
                }
                // Tags and categories constrain each other within a rule;
                // explicitly selected SKUs are an independent inclusion.
                $rule_matches = array();
                if ($taxonomy_matches) $rule_matches[] = '(' . implode(' AND ', $taxonomy_matches) . ')';
                if ($sku_match !== null) $rule_matches[] = $sku_match;
                if ($rule_matches) $matches[] = '(' . implode(' OR ', $rule_matches) . ')';
            }
            if (!$matches) return array();
        }
        $values[] = ($page - 1) * $limit;
        // WooCommerce's lookup table supplies SKU/stock without loading whole products.
        // All exclusions happen in SQL; PHP rechecks each displayed product for races/filters.
        $sql = "SELECT p.ID FROM {$wpdb->posts} p
            INNER JOIN {$wpdb->wc_product_meta_lookup} lookup ON lookup.product_id = p.ID
            WHERE p.post_type = 'product' AND p.post_status = 'publish'
            AND lookup.virtual = 0 AND TRIM(lookup.sku) <> '' AND lookup.stock_quantity IS NOT NULL
            AND EXISTS (SELECT 1 FROM {$wpdb->postmeta} tracked
                WHERE tracked.post_id = p.ID AND tracked.meta_key = '_manage_stock' AND tracked.meta_value = 'yes')
            AND NOT EXISTS (SELECT 1 FROM {$wpdb->postmeta} managed
                WHERE managed.post_id = p.ID AND managed.meta_key IN ('automated_listing', 'cockpit_automated_listing')
                AND LOWER(TRIM(managed.meta_value)) IN ('true', '1', 'yes'))
            AND NOT EXISTS (SELECT 1 FROM {$wpdb->term_relationships} rel
                INNER JOIN {$wpdb->term_taxonomy} tax ON tax.term_taxonomy_id = rel.term_taxonomy_id
                INNER JOIN {$wpdb->terms} term ON term.term_id = tax.term_id
                WHERE rel.object_id = p.ID AND tax.taxonomy = 'product_type' AND term.slug <> 'simple')
            AND (" . implode($rules === null ? ' AND ' : ' OR ', $matches) . ")
            ORDER BY p.post_title ASC, p.ID ASC LIMIT " . ($limit + 1) . " OFFSET %d";
        if (!$eligible_only) {
            $sql = "SELECT p.ID FROM {$wpdb->posts} p
                LEFT JOIN {$wpdb->wc_product_meta_lookup} lookup ON lookup.product_id = p.ID
                WHERE p.post_type = 'product' AND p.post_status NOT IN ('trash', 'auto-draft')
                AND (" . implode($rules === null ? ' AND ' : ' OR ', $matches) . ")
                ORDER BY p.post_title ASC, p.ID ASC LIMIT " . ($limit + 1) . " OFFSET %d";
        }
        $ids = $wpdb->get_col($wpdb->prepare($sql, $values));
        return $wpdb->last_error ? null : $ids;
    }

    /**
     * Names for the products that have their own GunBroker title or description.
     * A product that was deleted or is no longer eligible is still returned, so
     * its saved wording stays visible and can be removed.
     */
    private function override_products()
    {
        $raw = (string) wp_unslash($_GET['ids'] ?? '');
        if (!preg_match('/^[1-9][0-9]{0,11}(,[1-9][0-9]{0,11})*$/', $raw) || count(explode(',', $raw)) > 100) {
            wp_send_json_error(array('message' => 'Invalid product IDs.'), 400);
            return;
        }
        $ids = array_values(array_unique(array_map('absint', explode(',', $raw))));
        // The website description is only sent for the one product being edited.
        $with_description = ($_GET['description'] ?? '') === '1' && count($ids) === 1;
        $results = array();
        foreach ($ids as $id) {
            $product = wc_get_product($id);
            if (!$product) {
                $results[] = array('id' => $id, 'label' => 'Product #' . $id, 'sku' => '',
                    'note' => 'This product is no longer on the website', 'edit_url' => null);
                continue;
            }
            $row = array('id' => $id,
                'label' => html_entity_decode(wp_strip_all_tags($product->get_name()), ENT_QUOTES, 'UTF-8'),
                'sku' => (string) $product->get_sku(), 'note' => self::exclusion($product),
                'edit_url' => get_edit_post_link($id, 'raw'));
            if ($with_description) {
                // Same choice as the listing sync: the description, else the short description.
                $description = (string) $product->get_description();
                $row['description'] = trim($description) !== '' ? $description : (string) $product->get_short_description();
            }
            $results[] = $row;
        }
        wp_send_json_success(array('results' => $results));
    }

    private function gunbroker_categories()
    {
        $key = trim((string) get_option('g_ffl_cockpit_key', ''));
        if ($key === '') {
            wp_send_json_error(array('message' => 'Save your Cockpit API key before loading GunBroker categories.'), 400);
            return;
        }
        $cache_key = 'gffc_gb_categories_v2_' . md5($key . ':production');
        $cached = get_transient($cache_key);
        if (is_array($cached) && !empty($cached['categories'])) {
            wp_send_json_success($cached);
            return;
        }
        $response = wp_remote_post('https://ffl-api.garidium.com', array(
            'headers' => array('x-api-key' => $key, 'Content-Type' => 'application/json', 'Origin' => home_url()),
            'body' => wp_json_encode(array('action' => 'get_gunbroker_listing_categories',
                'data' => new stdClass())),
            'timeout' => 28,
        ));
        if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) {
            wp_send_json_error(array('message' => 'Could not load GunBroker categories. Try again shortly.'), 502);
            return;
        }
        $data = json_decode(wp_remote_retrieve_body($response), true);
        if (!is_array($data) || ($data['success'] ?? false) !== true ||
            ($data['environment'] ?? '') !== 'production' || !is_array($data['categories'] ?? null)) {
            wp_send_json_error(array('message' => 'GunBroker categories are unavailable. Check that the Cockpit service is up to date.'), 502);
            return;
        }
        $categories = array();
        $parents = array();
        foreach ($data['categories'] as $category) {
            if (!is_array($category) || !is_string($category['path'] ?? null)) continue;
            $parts = explode(' > ', $category['path']);
            while (count($parts) > 1) { array_pop($parts); $parents[implode(' > ', $parts)] = true; }
        }
        foreach ($data['categories'] as $category) {
            if (is_array($category) && ($category['canContainItems'] ?? false) === true &&
                is_int($category['id'] ?? null) && $category['id'] > 0 &&
                is_string($category['name'] ?? null) && is_string($category['path'] ?? null) &&
                empty($category['subCategories']) && !isset($parents[$category['path']])) {
                $categories[] = array('id' => $category['id'], 'name' => $category['name'],
                    'path' => $category['path'], 'canContainItems' => true);
            }
        }
        if (!$categories) {
            wp_send_json_error(array('message' => 'No assignable GunBroker categories were returned. Try again shortly.'), 502);
            return;
        }
        $result = array('categories' => $categories, 'environment' => 'production');
        set_transient($cache_key, $result, DAY_IN_SECONDS);
        wp_send_json_success($result);
    }

    public static function exclusion($product)
    {
        foreach (array('automated_listing', 'cockpit_automated_listing') as $key) {
            if (in_array(strtolower(trim((string) $product->get_meta($key))), array('true', '1', 'yes'), true)) {
                return 'Managed by distributor synchronization';
            }
        }
        if (!$product->is_type('simple') || $product->is_virtual()) {
            return 'Only standalone physical products are supported';
        }
        if ($product->get_status() !== 'publish') {
            return 'Publish this product first';
        }
        if (!$product->get_manage_stock() || $product->get_stock_quantity() === null) {
            return 'Enable inventory tracking for this product';
        }
        if (trim((string) $product->get_sku()) === '') {
            return 'Add a SKU to this product first';
        }
        return '';
    }
}
