<?php

/**
 * The public-facing functionality of the plugin.
 *
 * @link       garidium.com
 * @since      1.0.0
 *
 * @package    G_ffl_Cockpit
 * @subpackage G_ffl_Cockpit/public
 */

/**
 * The public-facing functionality of the plugin.
 *
 * Defines the plugin name, version, and two examples hooks for how to
 * enqueue the public-facing stylesheet and JavaScript.
 *
 * @package    G_ffl_Cockpit
 * @subpackage G_ffl_Cockpit/public
 * @author     Big G <sales@garidium.com>
 */
class G_ffl_Cockpit_Public
{

    /**
     * The ID of this plugin.
     *
     * @since    1.0.0
     * @access   private
     * @var      string $plugin_name The ID of this plugin.
     */
    private $plugin_name;

    /**
     * The version of this plugin.
     *
     * @since    1.0.0
     * @access   private
     * @var      string $version The current version of this plugin.
     */
    private $version;

    /**
     * Initialize the class and set its properties.
     *
     * @param string $plugin_name The name of the plugin.
     * @param string $version The version of this plugin.
     * @since    1.0.0
     */
    public function __construct($plugin_name, $version)
    {

        $this->plugin_name = $plugin_name;
        $this->version = $version;

    }

    /**
     * Register the stylesheets for the public-facing side of the site.
     *
     * @since    1.0.0
     */
    public function enqueue_styles()
    {

        /**
         * This function is provided for demonstration purposes only.
         *
         * An instance of this class should be passed to the run() function
         * defined in Ffl_Cockpit_Loader as all of the hooks are defined
         * in that particular class.
         *
         * The Ffl_Cockpit_Loader will then create the relationship
         * between the defined hooks and the functions defined in this
         * class.
         */

//		wp_enqueue_style( $this->plugin_name, plugin_dir_url( __FILE__ ) . 'css/ffl-api-public.css', array(), $this->version, 'all' );

    }

    /**
     * Register the JavaScript for the public-facing side of the site.
     *
     * @since    1.0.0
     */
    public function enqueue_scripts()
    {

        /**
         * This function is provided for demonstration purposes only.
         *
         * An instance of this class should be passed to the run() function
         * defined in Ffl_Cockpit_Loader as all of the hooks are defined
         * in that particular class.
         *
         * The Ffl_Cockpit_Loader will then create the relationship
         * between the defined hooks and the functions defined in this
         * class.
         */

        //wp_enqueue_script( $this->plugin_name, plugin_dir_url( __FILE__ ) . 'js/ffl-api-widget.js', array( 'jquery' ), $this->version, false );
        //wp_enqueue_script($this->plugin_name . '_init', plugin_dir_url(__FILE__) . 'js/ffl-api-public.js', array('jquery', $this->plugin_name), $this->version, false);
    }

    /**
     * For logged-in store managers/admins, turn the UPC value in the product
     * page's attributes table ("Additional information") into a link that opens
     * the FFL Cockpit Product Search tool pre-searched for that UPC.
     *
     * Hooked on the `woocommerce_display_product_attributes` filter.
     *
     * @param array      $product_attributes Rows of ['label' => ..., 'value' => ...].
     * @param WC_Product $product            The product being rendered.
     * @return array
     */
    public function link_upc_attribute_to_product_search($product_attributes, $product)
    {
        if (!is_user_logged_in() || !(current_user_can('manage_woocommerce') || current_user_can('manage_options'))) {
            return $product_attributes;
        }

        foreach ($product_attributes as $key => $row) {
            if (!is_array($row) || !isset($row['label'], $row['value'])) continue;
            if (strtoupper(trim(wp_strip_all_tags((string) $row['label']))) !== 'UPC') continue;

            $upc = trim(wp_strip_all_tags((string) $row['value']));
            if ($upc === '' || !preg_match('/^[0-9]{8,14}$/', $upc)) continue;

            $search_url = admin_url('admin.php?page=g-ffl-cockpit-settings&search_upc=' . rawurlencode($upc));
            $product_attributes[$key]['value'] = '<a href="' . esc_url($search_url) . '" '
                . 'target="_blank" rel="noopener" '
                . 'title="Search FFL Cockpit distributors for this UPC" '
                . 'style="text-decoration:underline;">' . esc_html($upc) . '</a>';
        }

        return $product_attributes;
    }

    /**
     * DOM-based fallback for themes/builders (e.g. Elementor custom product
     * templates) that render the UPC outside the standard WooCommerce
     * attributes template, where the woocommerce_display_product_attributes
     * filter never runs. Emits a small script for store managers/admins on
     * single product pages that linkifies UPC values wherever they appear:
     * attribute tables (th "UPC" -> td) and "UPC: <digits>" label patterns.
     *
     * Hooked on `wp_footer`.
     */
    public function output_upc_search_link_script()
    {
        if (!function_exists('is_product') || !is_product()) {
            return;
        }
        if (!is_user_logged_in() || !(current_user_can('manage_woocommerce') || current_user_can('manage_options'))) {
            return;
        }

        $search_base = esc_js(admin_url('admin.php?page=g-ffl-cockpit-settings&search_upc='));
        ?>
        <script>
        (function () {
            var SEARCH_BASE = "<?php echo $search_base; ?>";
            var UPC_RE = /^[0-9]{8,14}$/;

            function makeLink(upc) {
                var a = document.createElement("a");
                a.href = SEARCH_BASE + encodeURIComponent(upc);
                a.target = "_blank";
                a.rel = "noopener";
                a.title = "Search FFL Cockpit distributors for this UPC";
                a.style.textDecoration = "underline";
                a.textContent = upc;
                return a;
            }

            // Case 1: attribute tables — a th/label cell reading "UPC" with the
            // value in the adjacent cell. Covers WooCommerce's table and custom
            // shop_attributes tables alike.
            document.querySelectorAll("th, .woocommerce-product-attributes-item__label").forEach(function (th) {
                if (th.textContent.trim().toUpperCase() !== "UPC") return;
                var td = th.nextElementSibling;
                if (!td || td.querySelector("a")) return;
                var upc = td.textContent.trim();
                if (!UPC_RE.test(upc)) return;
                td.textContent = "";
                td.appendChild(makeLink(upc));
            });

            // Case 2: "UPC:" label elements (e.g. <strong>UPC:</strong> 076683236173)
            // followed by the number as a sibling text node.
            document.querySelectorAll("strong, b, span.label, dt").forEach(function (label) {
                var t = label.textContent.trim().toUpperCase();
                if (t !== "UPC:" && t !== "UPC") return;
                var node = label.nextSibling;
                while (node && node.nodeType === Node.TEXT_NODE && node.textContent.trim() === "") {
                    node = node.nextSibling;
                }
                if (!node || node.nodeType !== Node.TEXT_NODE) return;
                var m = node.textContent.match(/([0-9]{8,14})/);
                if (!m) return;
                var upc = m[1];
                var idx = node.textContent.indexOf(upc);
                var after = node.splitText(idx);
                after.textContent = after.textContent.substring(upc.length);
                node.parentNode.insertBefore(makeLink(upc), after);
            });
        })();
        </script>
        <?php
    }

}
