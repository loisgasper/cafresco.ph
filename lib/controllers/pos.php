<?php
declare(strict_types=1);

/*
 * In-store POS for the owner (admin role only), plus the end-of-day sales report.
 * POS sales live in their own tables so they never touch the online order flow, riders or auto-print rules.
 * Loyverse stays the product back end; prices come from this app's menu like online orders.
 */

function pos_tables(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS pos_sales (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      code VARCHAR(20) NOT NULL UNIQUE,
      staff_id INT UNSIGNED NOT NULL,
      customer_id INT UNSIGNED NULL,
      order_type ENUM('dine_in','take_out') NOT NULL DEFAULT 'take_out',
      payment_method ENUM('cash','gcash') NOT NULL,
      subtotal DECIMAL(10,2) NOT NULL,
      discount DECIMAL(10,2) NOT NULL DEFAULT 0,
      total DECIMAL(10,2) NOT NULL,
      tendered DECIMAL(10,2) NULL,
      change_due DECIMAL(10,2) NULL,
      gcash_ref VARCHAR(30) NULL,
      note VARCHAR(200) NULL,
      stamps_earned INT NOT NULL DEFAULT 0,
      status ENUM('paid','voided') NOT NULL DEFAULT 'paid',
      voided_at DATETIME NULL,
      voided_by INT UNSIGNED NULL,
      created_at DATETIME NOT NULL,
      INDEX idx_pos_created (created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    db()->exec("CREATE TABLE IF NOT EXISTS pos_sale_items (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      sale_id INT UNSIGNED NOT NULL,
      product_id INT UNSIGNED NULL,
      name VARCHAR(160) NOT NULL,
      variant_name VARCHAR(120) NULL,
      qty INT NOT NULL,
      unit_price DECIMAL(10,2) NOT NULL,
      line_total DECIMAL(10,2) NOT NULL,
      addons_json TEXT NULL,
      note VARCHAR(200) NULL,
      is_cup TINYINT(1) NOT NULL DEFAULT 0,
      INDEX idx_pos_items_sale (sale_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    // Same collation as the other tables, so reports can combine POS and online items.
    foreach (['pos_sales', 'pos_sale_items'] as $t) {
        $c = q1('SELECT TABLE_COLLATION c FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [$t]);
        if ($c && $c['c'] !== 'utf8mb4_unicode_ci') db()->exec("ALTER TABLE $t CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    }
}

function pos_sale_full(int $id): array
{
    $s = q1('SELECT s.*, st.name AS staff_name, c.name AS customer_name, c.mobile AS customer_mobile, c.stamps AS customer_stamps
        FROM pos_sales s JOIN users st ON st.id = s.staff_id LEFT JOIN users c ON c.id = s.customer_id WHERE s.id = ?', [$id]);
    if (!$s) fail(404, 'Sale not found.');
    $items = qall('SELECT * FROM pos_sale_items WHERE sale_id = ? ORDER BY id', [$id]);
    foreach ($items as &$it) {
        $it['addons'] = json_decode($it['addons_json'] ?: '[]', true);
        unset($it['addons_json']);
        foreach (['unit_price', 'line_total'] as $k) $it[$k] = (float)$it[$k];
        $it['qty'] = (int)$it['qty'];
    }
    unset($it);
    $s['items'] = $items;
    foreach (['subtotal', 'discount', 'total'] as $k) $s[$k] = (float)$s[$k];
    foreach (['tendered', 'change_due'] as $k) $s[$k] = $s[$k] !== null ? (float)$s[$k] : null;
    foreach (['id', 'stamps_earned'] as $k) $s[$k] = (int)$s[$k];
    $s['pos'] = true;
    return $s;
}

function pos_customers(): array
{
    require_admin();
    $q = trim((string)($_GET['q'] ?? ''));
    if (mb_strlen($q) < 2) return ['customers' => []];
    $digits = preg_replace('/\D+/', '', $q);
    $like = '%' . $q . '%';
    $rows = qall('SELECT id, name, mobile, email, stamps FROM users WHERE role = "customer" AND status = "active"
        AND (name LIKE ? OR email LIKE ?' . (strlen($digits) >= 4 ? ' OR REPLACE(REPLACE(mobile, " ", ""), "+63", "0") LIKE ? OR mobile LIKE ?' : '') . ')
        ORDER BY name LIMIT 8', strlen($digits) >= 4 ? [$like, $like, '%' . $digits . '%', '%' . $digits . '%'] : [$like, $like]);
    $size = function_exists('stamp_card_size') ? stamp_card_size() : 20;
    return ['customers' => array_map(fn($r) => [
        'id' => (int)$r['id'], 'name' => $r['name'], 'mobile' => $r['mobile'],
        'stamps' => (int)$r['stamps'], 'on_card' => (int)$r['stamps'] % $size, 'card_size' => $size,
    ], $rows)];
}

function pos_sale_create(): array
{
    $u = require_admin();
    $priced = price_cart((array)in('items', []));
    $type = in('order_type') === 'dine_in' ? 'dine_in' : 'take_out';
    $method = in('payment_method') === 'gcash' ? 'gcash' : 'cash';
    $subtotal = $priced['subtotal'];
    $discount = money(max(0, (float)in('discount', 0)));
    if ($discount > $subtotal) fail(422, 'The discount is bigger than the total.');
    $total = money($subtotal - $discount);
    $tendered = null; $change = null;
    if ($method === 'cash') {
        $raw = in('tendered');
        $tendered = ($raw === null || $raw === '') ? $total : money((float)$raw);
        if ($tendered + 0.001 < $total) fail(422, 'Cash received is less than the total.');
        if ($tendered > 100000) fail(422, 'Check the cash received.');
        $change = money($tendered - $total);
    }
    $ref = preg_replace('/\D+/', '', (string)in('gcash_ref', '')) ?: null;
    $customerId = (int)in('customer_id', 0) ?: null;
    if ($customerId && !q1('SELECT id FROM users WHERE id = ? AND role = "customer"', [$customerId])) fail(422, 'That customer was not found.');

    $pdo = db();
    $pdo->beginTransaction();
    try {
        $n = (int)q1('SELECT COUNT(*) c FROM pos_sales WHERE DATE(created_at) = CURDATE()')['c'] + 1;
        $code = 'POS-' . date('md') . '-' . str_pad((string)$n, 3, '0', STR_PAD_LEFT);
        while (q1('SELECT id FROM pos_sales WHERE code = ?', [$code])) { $n++; $code = 'POS-' . date('md') . '-' . str_pad((string)$n, 3, '0', STR_PAD_LEFT); }
        q('INSERT INTO pos_sales (code, staff_id, customer_id, order_type, payment_method, subtotal, discount, total, tendered, change_due, gcash_ref, note, created_at, prep_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, "preparing")',
            [$code, $u['id'], $customerId, $type, $method, $subtotal, $discount, $total, $tendered, $change, $ref, str_in('note', 200) ?: null, now()]);
        $id = (int)$pdo->lastInsertId();
        $cups = 0;
        foreach ($priced['lines'] as $l) {
            q('INSERT INTO pos_sale_items (sale_id, product_id, name, variant_name, qty, unit_price, line_total, addons_json, note, is_cup) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [$id, $l['product_id'], $l['name'], $l['variant_name'], $l['qty'], $l['unit_price'], $l['line_total'], json_encode($l['addons']), $l['note'], $l['is_cup'] ? 1 : 0]);
            if ($l['is_cup']) $cups += $l['qty'];
        }
        $new = [];
        if ($customerId && $cups && stamps_mode()) {
            $new = add_stamps($customerId, $cups, null);
            q('UPDATE pos_sales SET stamps_earned = ? WHERE id = ?', [$cups, $id]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        throw $e;
    }
    if ($customerId && $cups && stamps_mode()) {
        notify_user($customerId, 'Cup Club', "+$cups stamp" . ($cups > 1 ? 's' : '') . ' from your in-store order.' . ($new ? ' You unlocked: ' . implode(', ', array_column($new, 'label')) . '!' : ''), null);
    }
    return ['sale' => pos_sale_full($id)];
}

function pos_sales_list(): array
{
    require_admin();
    $date = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['date'] ?? '')) ? $_GET['date'] : date('Y-m-d');
    $rows = qall('SELECT s.id, s.code, s.order_type, s.payment_method, s.total, s.status, s.created_at, s.stamps_earned, c.name AS customer_name,
        (SELECT GROUP_CONCAT(CONCAT(i.qty, "× ", i.name) SEPARATOR ", ") FROM pos_sale_items i WHERE i.sale_id = s.id) AS summary
        FROM pos_sales s LEFT JOIN users c ON c.id = s.customer_id WHERE DATE(s.created_at) = ? ORDER BY s.id DESC LIMIT 300', [$date]);
    foreach ($rows as &$r) { $r['id'] = (int)$r['id']; $r['total'] = (float)$r['total']; }
    return ['sales' => $rows, 'date' => $date];
}

function pos_sale_get(array $p): array
{
    require_admin();
    return ['sale' => pos_sale_full((int)$p['id'])];
}

function pos_sale_void(array $p): array
{
    $u = require_admin();
    $s = q1('SELECT * FROM pos_sales WHERE id = ?', [(int)$p['id']]);
    if (!$s) fail(404, 'Sale not found.');
    if ($s['status'] === 'voided') fail(409, 'This sale is already voided.');
    q('UPDATE pos_sales SET status = "voided", voided_at = ?, voided_by = ? WHERE id = ?', [now(), $u['id'], $s['id']]);
    if ($s['customer_id'] && (int)$s['stamps_earned'] > 0) {
        q('UPDATE users SET stamps = GREATEST(0, stamps - ?) WHERE id = ?', [(int)$s['stamps_earned'], $s['customer_id']]);
    }
    return ['sale' => pos_sale_full((int)$s['id'])];
}

/** End-of-day report: in-store POS sales plus online orders completed that day. */
function eod_report(): array
{
    require_admin();
    $date = preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)($_GET['date'] ?? '')) ? $_GET['date'] : date('Y-m-d');
    $pos = q1('SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) gross, COALESCE(SUM(discount),0) disc, COALESCE(SUM(total),0) net,
        COALESCE(SUM(CASE WHEN payment_method = "cash" THEN total END),0) cash, COALESCE(SUM(CASE WHEN payment_method = "gcash" THEN total END),0) gcash,
        COALESCE(SUM(CASE WHEN payment_method = "cash" THEN 1 END),0) cash_n, COALESCE(SUM(CASE WHEN payment_method = "gcash" THEN 1 END),0) gcash_n,
        COALESCE(SUM(CASE WHEN order_type = "dine_in" THEN 1 END),0) dine_in, MIN(created_at) first_at, MAX(created_at) last_at
        FROM pos_sales WHERE status = "paid" AND DATE(created_at) = ?', [$date]);
    $voids = q1('SELECT COUNT(*) n, COALESCE(SUM(total),0) amt FROM pos_sales WHERE status = "voided" AND DATE(created_at) = ?', [$date]);
    $online = q1('SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) gross, COALESCE(SUM(discount_total + points_value + reward_value),0) disc, COALESCE(SUM(total),0) net,
        COALESCE(SUM(CASE WHEN payment_method = "gcash" THEN total END),0) gcash, COALESCE(SUM(CASE WHEN payment_method <> "gcash" THEN total END),0) pickup,
        COALESCE(SUM(CASE WHEN payment_method = "gcash" THEN 1 END),0) gcash_n, COALESCE(SUM(CASE WHEN payment_method <> "gcash" THEN 1 END),0) pickup_n
        FROM orders WHERE status = "completed" AND DATE(created_at) = ?', [$date]);
    $cancelled = (int)q1('SELECT COUNT(*) c FROM orders WHERE status IN ("cancelled","rejected") AND DATE(created_at) = ?', [$date])['c'];
    $items = qall('SELECT name, SUM(qty) qty, SUM(amt) amt FROM (
          SELECT i.name, i.qty, i.line_total amt FROM pos_sale_items i JOIN pos_sales s ON s.id = i.sale_id WHERE s.status = "paid" AND DATE(s.created_at) = ?
          UNION ALL
          SELECT oi.name, oi.qty, oi.line_total amt FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status = "completed" AND DATE(o.created_at) = ?
        ) t GROUP BY name ORDER BY qty DESC, amt DESC', [$date, $date]);
    $hours = qall('SELECT HOUR(created_at) h, SUM(total) amt, COUNT(*) n FROM (
          SELECT created_at, total FROM pos_sales WHERE status = "paid" AND DATE(created_at) = ?
          UNION ALL SELECT created_at, total FROM orders WHERE status = "completed" AND DATE(created_at) = ?) t GROUP BY HOUR(created_at) ORDER BY h', [$date, $date]);
    $cups = (int)q1('SELECT COALESCE(SUM(i.qty),0) c FROM pos_sale_items i JOIN pos_sales s ON s.id = i.sale_id WHERE s.status = "paid" AND i.is_cup = 1 AND DATE(s.created_at) = ?', [$date])['c'];
    $f = fn($v) => money($v);
    $posOut = ['count' => (int)$pos['n'], 'gross' => $f($pos['gross']), 'discount' => $f($pos['disc']), 'net' => $f($pos['net']),
        'cash' => $f($pos['cash']), 'gcash' => $f($pos['gcash']), 'cash_count' => (int)$pos['cash_n'], 'gcash_count' => (int)$pos['gcash_n'],
        'dine_in' => (int)$pos['dine_in'], 'take_out' => (int)$pos['n'] - (int)$pos['dine_in'], 'voids' => (int)$voids['n'], 'void_amount' => $f($voids['amt']),
        'first_at' => $pos['first_at'], 'last_at' => $pos['last_at']];
    $onOut = ['count' => (int)$online['n'], 'gross' => $f($online['gross']), 'discount' => $f($online['disc']), 'net' => $f($online['net']),
        'gcash' => $f($online['gcash']), 'pickup' => $f($online['pickup']), 'gcash_count' => (int)$online['gcash_n'], 'pickup_count' => (int)$online['pickup_n'], 'cancelled' => $cancelled];
    return [
        'date' => $date,
        'pos' => $posOut,
        'online' => $onOut,
        'total' => ['count' => $posOut['count'] + $onOut['count'], 'net' => $f($posOut['net'] + $onOut['net']),
            'cash' => $posOut['cash'], 'gcash' => $f($posOut['gcash'] + $onOut['gcash']), 'pickup' => $onOut['pickup'], 'cups_in_store' => $cups],
        'items' => array_map(fn($r) => ['name' => $r['name'], 'qty' => (int)$r['qty'], 'amount' => $f($r['amt'])], $items),
        'hours' => array_map(fn($r) => ['hour' => (int)$r['h'], 'amount' => $f($r['amt']), 'count' => (int)$r['n']], $hours),
    ];
}
