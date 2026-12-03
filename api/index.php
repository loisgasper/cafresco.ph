<?php
declare(strict_types=1);

require dirname(__DIR__) . '/lib/bootstrap.php';
foreach (glob(dirname(__DIR__) . '/lib/controllers/*.php') as $f) require $f;

$routes = [
    // public
    ['GET',  'config',                       'public_config'],
    ['GET',  'menu',                         'menu'],
    ['GET',  'files/public/{name}',          'file_public'],
    ['GET',  'rider/companies',              'rider_companies_public'],
    ['POST', 'setup',                        'setup_install'],
    ['POST', 'setup/seed-menu',              'setup_seed_menu'],
    ['POST', 'setup/fill-descriptions',      'setup_fill_descriptions'],
    ['POST', 'setup/normalize-menu',         'setup_normalize_menu'],
    // auth
    ['GET',  'auth/me',                      'auth_me'],
    ['POST', 'auth/register',                'auth_register'],
    ['POST', 'auth/login',                   'auth_login'],
    ['POST', 'auth/logout',                  'auth_logout'],
    ['POST', 'auth/verify-email',            'auth_verify_email'],
    ['POST', 'auth/resend-email',            'auth_resend_email'],
    ['POST', 'auth/send-mobile-otp',         'auth_send_mobile_otp'],
    ['POST', 'auth/verify-mobile',           'auth_verify_mobile'],
    ['POST', 'auth/forgot',                  'auth_forgot'],
    ['POST', 'auth/reset',                   'auth_reset'],
    ['POST', 'auth/profile',                 'auth_profile'],
    // customer
    ['POST', 'cart/quote',                   'cart_quote'],
    ['POST', 'orders',                       'order_create'],
    ['GET',  'orders',                       'order_list'],
    ['GET',  'orders/{id}',                  'order_get'],
    ['POST', 'orders/{id}/payment',          'order_payment'],
    ['POST', 'orders/{id}/cancel',           'order_cancel'],
    ['POST', 'orders/{id}/rider-quote',      'order_rider_quote'],
    ['GET',  'files/proof/{id}',             'file_proof'],
    ['GET',  'points',                       'points_history'],
    ['GET',  'notifications',                'notifications_list'],
    ['GET',  'loyalty',                      'loyalty_get'],
    ['GET',  'chat',                         'chat_get'],
    ['POST', 'chat',                         'chat_send'],
    ['GET',  'admin/chats',                  'admin_chats'],
    ['GET',  'admin/chats/{id}',             'admin_chat_get'],
    ['POST', 'admin/chats/{id}',             'admin_chat_send'],
    ['POST', 'notifications/read',           'notifications_read'],
    // rider
    ['POST', 'rider/register',               'rider_register'],
    ['POST', 'rider/online',                 'rider_online'],
    ['POST', 'rider/gcash',                  'rider_gcash_save'],
    ['GET',  'rider/jobs',                   'rider_jobs'],
    ['POST', 'rider/jobs/{id}/accept',       'rider_accept'],
    ['POST', 'rider/jobs/{id}/withdraw',     'rider_withdraw'],
    ['POST', 'rider/jobs/{id}/pickup',       'rider_pickup'],
    ['POST', 'rider/jobs/{id}/deliver',      'rider_deliver'],
    ['POST', 'rider/location',               'rider_location'],
    ['POST', 'rider/errands/{id}/accept',    'rider_errand_accept'],
    ['POST', 'rider/errands/{id}/withdraw',  'rider_errand_withdraw'],
    ['POST', 'rider/errands/{id}/pass',      'rider_errand_pass'],
    ['POST', 'rider/errands/{id}/pickup',    'rider_errand_pickup'],
    ['POST', 'rider/errands/{id}/deliver',   'rider_errand_deliver'],
    ['GET',  'rider/bill',                   'rider_bill_get'],
    ['POST', 'rider/bill/pay',               'rider_bill_pay'],
    // palihog riders (customer)
    ['POST', 'errands',                      'errand_create'],
    ['GET',  'errands',                      'errand_list'],
    ['GET',  'errands/riders',               'errand_riders'],
    ['GET',  'errands/{id}',                 'errand_get'],
    ['POST', 'errands/{id}/quote',           'errand_quote'],
    ['POST', 'errands/{id}/confirm',         'errand_confirm'],
    ['POST', 'errands/{id}/open',            'errand_open'],
    ['POST', 'errands/{id}/cancel',          'errand_cancel'],
    // admin / staff
    ['GET',  'admin/dashboard',              'admin_dashboard'],
    ['GET',  'admin/feed',                   'admin_feed'],
    ['GET',  'admin/orders',                 'admin_orders'],
    ['GET',  'admin/pos/customers',          'pos_customers'],
    ['GET',  'admin/pos/sales',              'pos_sales_list'],
    ['POST', 'admin/pos/sales',              'pos_sale_create'],
    ['GET',  'admin/pos/sales/{id}',         'pos_sale_get'],
    ['POST', 'admin/pos/sales/{id}/void',    'pos_sale_void'],
    ['GET',  'admin/eod',                    'eod_report'],
    ['POST', 'admin/pos/screen',             'screen_push'],
    ['POST', 'admin/pos/pair',               'screen_pair_code'],
    ['POST', 'admin/pos/unpair',             'screen_unpair_all'],
    ['GET',  'admin/pos/queue',              'pos_queue'],
    ['POST', 'admin/pos/sales/{id}/prep',    'pos_sale_prep'],
    ['POST', 'screen/pair',                  'screen_pair'],
    ['GET',  'screen/state',                 'screen_state'],
    ['GET',  'admin/orders/{id}',            'admin_order_get'],
    ['POST', 'admin/orders/{id}/status',     'admin_order_status'],
    ['POST', 'admin/orders/{id}/note',       'admin_order_note'],
    ['GET',  'admin/catalog',                'admin_catalog'],
    ['POST', 'admin/categories',             'admin_category_save'],
    ['POST', 'admin/categories/{id}/delete', 'admin_category_delete'],
    ['POST', 'admin/products',               'admin_product_save'],
    ['POST', 'admin/products/{id}/delete',   'admin_product_delete'],
    ['POST', 'admin/products/{id}/toggle',   'admin_product_toggle'],
    ['POST', 'admin/addon-groups',           'admin_addon_group_save'],
    ['POST', 'admin/addon-groups/{id}/delete','admin_addon_group_delete'],
    ['GET',  'admin/discounts',              'admin_discounts'],
    ['POST', 'admin/discounts',              'admin_discount_save'],
    ['POST', 'admin/discounts/{id}/delete',  'admin_discount_delete'],
    ['POST', 'admin/upload',                 'admin_upload'],
    ['GET',  'admin/customers',              'admin_customers'],
    ['POST', 'admin/customers/{id}',         'admin_customer_update'],
    ['GET',  'admin/riders',                 'admin_riders'],
    ['POST', 'admin/riders/{id}',            'admin_rider_update'],
    ['POST', 'admin/rider-companies',        'admin_rider_company_save'],
    ['GET',  'admin/errands',                'admin_errands'],
    ['GET',  'admin/errands/{id}',           'admin_errand_get'],
    ['POST', 'admin/errands/{id}/status',    'admin_errand_status'],
    ['GET',  'admin/rider-bills',            'admin_rider_bills'],
    ['GET',  'files/bill-proof/{id}',        'file_bill_proof'],
    ['POST', 'admin/rider-bills/payments/{id}', 'admin_bill_payment_review'],
    ['POST', 'admin/rider-bills/{id}/waive', 'admin_bill_waive'],
    ['GET',  'admin/staff',                  'admin_staff'],
    ['POST', 'admin/staff',                  'admin_staff_save'],
    ['GET',  'admin/settings',               'admin_settings'],
    ['POST', 'admin/settings',               'admin_settings_save'],
    ['POST', 'admin/loyverse/sync',          'admin_loyverse_sync'],
];

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

try {
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    $path = $_GET['r'] ?? '';
    if ($path === '') {
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
        $path = preg_replace('#^.*?/api/?#', '', $uri);
    }
    $path = trim($path, '/');
    if ($path === 'index.php') $path = '';
    check_csrf();
    foreach ($routes as [$m, $pattern, $handler]) {
        if ($m !== $method) continue;
        $re = '#^' . preg_replace('#\{(\w+)\}#', '(?P<$1>[^/]+)', $pattern) . '$#';
        if (preg_match($re, $path, $mm)) {
            $params = array_filter($mm, 'is_string', ARRAY_FILTER_USE_KEY);
            $result = $handler($params);
            json_out($result ?? ['ok' => true]);
        }
    }
    fail(404, 'Not found');
} catch (HttpError $e) {
    json_out(['error' => $e->getMessage()], $e->status);
} catch (Throwable $e) {
    error_log('[cafresco] ' . $e);
    json_out(['error' => config('debug') ? $e->getMessage() : 'Something went wrong. Please try again.'], 500);
}
