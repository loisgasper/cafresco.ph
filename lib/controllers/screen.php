<?php
declare(strict_types=1);

/*
 * Customer-facing screen for the POS (a tablet on the counter).
 * The owner pairs a tablet with a one-time 6-digit code; the tablet then holds a long random token.
 * The POS pushes its live ticket here; the tablet polls it, and shows the prep queue (sticky notes) between sales.
 */

function screen_tables(): void
{
    db()->exec("CREATE TABLE IF NOT EXISTS pos_screens (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      token_hash CHAR(64) NULL UNIQUE,
      code CHAR(6) NULL,
      code_expires DATETIME NULL,
      created_by INT UNSIGNED NOT NULL,
      paired_at DATETIME NULL,
      last_seen DATETIME NULL,
      created_at DATETIME NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
    $has = fn(string $col) => (bool)q1('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "pos_sales" AND COLUMN_NAME = ?', [$col]);
    if (!$has('prep_status')) db()->exec("ALTER TABLE pos_sales ADD COLUMN prep_status ENUM('preparing','ready','served') NOT NULL DEFAULT 'served' AFTER status, ADD COLUMN ready_at DATETIME NULL AFTER prep_status");
}

/** Owner: get a fresh pairing code for a new tablet (valid 10 minutes). */
function screen_pair_code(): array
{
    $u = require_admin();
    q('DELETE FROM pos_screens WHERE token_hash IS NULL AND code_expires < ?', [now()]);
    $code = str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);
    q('INSERT INTO pos_screens (code, code_expires, created_by, created_at) VALUES (?, ?, ?, ?)', [$code, date('Y-m-d H:i:s', time() + 600), $u['id'], now()]);
    $paired = (int)q1('SELECT COUNT(*) c FROM pos_screens WHERE token_hash IS NOT NULL')['c'];
    return ['code' => $code, 'expires_in' => 600, 'paired_screens' => $paired];
}

/** Owner: unpair every tablet (e.g. a tablet was lost). */
function screen_unpair_all(): array
{
    require_admin();
    q('DELETE FROM pos_screens');
    return ['ok' => true];
}

/** Tablet: trade the code for a token. */
function screen_pair(): array
{
    rate_limit('screenpair:' . client_ip(), 10, 600);
    $code = preg_replace('/\D+/', '', (string)in('code', ''));
    $row = strlen($code) === 6 ? q1('SELECT * FROM pos_screens WHERE code = ? AND token_hash IS NULL AND code_expires >= ?', [$code, now()]) : null;
    if (!$row) fail(422, 'That code is wrong or expired. Get a new one from the POS (Customer screen button).');
    $token = bin2hex(random_bytes(32));
    q('UPDATE pos_screens SET token_hash = ?, code = NULL, code_expires = NULL, paired_at = ?, last_seen = ? WHERE id = ?', [hash('sha256', $token), now(), now(), $row['id']]);
    return ['token' => $token];
}

function screen_auth(): array
{
    $t = (string)($_SERVER['HTTP_X_SCREEN_TOKEN'] ?? '');
    $row = strlen($t) === 64 ? q1('SELECT * FROM pos_screens WHERE token_hash = ?', [hash('sha256', $t)]) : null;
    if (!$row) fail(401, 'This screen is not paired.');
    if (!$row['last_seen'] || strtotime($row['last_seen']) < time() - 60) q('UPDATE pos_screens SET last_seen = ? WHERE id = ?', [now(), $row['id']]);
    return $row;
}

/** Owner's POS pushes what the customer should see. */
function screen_push(): array
{
    require_admin();
    $phase = in_array(in('phase'), ['idle', 'cart', 'charging', 'done'], true) ? in('phase') : 'idle';
    $lines = [];
    foreach (array_slice((array)in('lines', []), 0, 40) as $l) {
        $lines[] = [
            'name' => mb_substr((string)($l['name'] ?? ''), 0, 120), 'variant' => mb_substr((string)($l['variant'] ?? ''), 0, 80),
            'addons' => mb_substr((string)($l['addons'] ?? ''), 0, 200), 'qty' => max(1, min(50, (int)($l['qty'] ?? 1))),
            'amount' => money($l['amount'] ?? 0),
        ];
    }
    $state = [
        'phase' => $phase, 'lines' => $lines,
        'subtotal' => money(in('subtotal', 0)), 'discount' => money(in('discount', 0)), 'total' => money(in('total', 0)),
        'type' => in('type') === 'dine_in' ? 'dine_in' : 'take_out',
        'customer' => mb_substr((string)in('customer', ''), 0, 60), 'stamps' => mb_substr((string)in('stamps', ''), 0, 40),
        'method' => in('method') === 'gcash' ? 'gcash' : 'cash',
        'tendered' => in('tendered') !== null ? money(in('tendered')) : null, 'change' => in('change') !== null ? money(in('change')) : null,
        'code' => mb_substr((string)in('code', ''), 0, 20),
        'at' => time(),
    ];
    set_setting('pos_screen_state', json_encode($state));
    return ['ok' => true];
}

/** Orders being made and ready, for the sticky notes. First names only. */
function prep_queue(bool $forStaff = false): array
{
    $first = fn($n) => $n ? explode(' ', trim($n))[0] : '';
    $short = fn($code) => preg_match('/(\d{3})$/', $code, $m) ? '#' . $m[1] : $code;
    $notes = [];
    $pos = qall('SELECT s.id, s.code, s.prep_status, s.order_type, s.created_at, s.ready_at, c.name AS customer_name FROM pos_sales s LEFT JOIN users c ON c.id = s.customer_id
        WHERE s.status = "paid" AND (s.prep_status = "preparing" OR (s.prep_status = "ready" AND s.ready_at > ?)) AND s.created_at > ? ORDER BY s.id',
        [date('Y-m-d H:i:s', time() - 3600), date('Y-m-d H:i:s', time() - 43200)]);
    foreach ($pos as $s) {
        $items = qall('SELECT qty, name, variant_name FROM pos_sale_items WHERE sale_id = ? ORDER BY id', [$s['id']]);
        $notes[] = ['src' => 'pos', 'id' => (int)$s['id'], 'code' => $s['code'], 'label' => $short($s['code']), 'name' => $first($s['customer_name']),
            'status' => $s['prep_status'], 'type' => $s['order_type'] === 'dine_in' ? 'Dine in' : 'Take out', 'at' => $s['created_at'],
            'items' => array_map(fn($i) => ['qty' => (int)$i['qty'], 'name' => $i['name'], 'variant' => $i['variant_name']], $items)];
    }
    $online = qall('SELECT o.id, o.code, o.status, o.fulfillment, o.created_at, o.updated_at, u.name FROM orders o JOIN users u ON u.id = o.user_id
        WHERE o.status IN ("confirmed","preparing") OR (o.status = "ready" AND o.updated_at > ?) ORDER BY o.id', [date('Y-m-d H:i:s', time() - 3600)]);
    foreach ($online as $o) {
        $items = qall('SELECT qty, name, variant_name FROM order_items WHERE order_id = ? ORDER BY id', [$o['id']]);
        $notes[] = ['src' => 'online', 'id' => (int)$o['id'], 'code' => $o['code'], 'label' => $o['code'], 'name' => $first($o['name']),
            'status' => $o['status'] === 'ready' ? 'ready' : 'preparing', 'type' => ['pickup' => 'Pickup', 'own_rider' => 'Rider', 'partner_rider' => 'Rider'][$o['fulfillment']] ?? 'Online',
            'at' => $o['created_at'], 'items' => array_map(fn($i) => ['qty' => (int)$i['qty'], 'name' => $i['name'], 'variant' => $i['variant_name']], $items)];
    }
    if (!$forStaff) foreach ($notes as &$n) unset($n['id']);
    return $notes;
}

/** Tablet polls this. */
function screen_state(): array
{
    screen_auth();
    $state = json_decode((string)setting('pos_screen_state', ''), true) ?: ['phase' => 'idle'];
    // A ticket left untouched for 15 minutes goes back to the queue.
    if (($state['at'] ?? 0) < time() - 900) $state = ['phase' => 'idle'];
    return [
        'screen' => $state,
        'queue' => prep_queue(),
        'store' => ['name' => setting('store_name', 'Cafresco'), 'gcash_qr_payload' => setting('gcash_qr_payload', '')],
        'now' => time(),
    ];
}

function pos_queue(): array
{
    require_admin();
    return ['queue' => prep_queue(true)];
}

function pos_sale_prep(array $p): array
{
    require_admin();
    $st = in('status');
    if (!in_array($st, ['preparing', 'ready', 'served'], true)) fail(422, 'Unknown status.');
    q('UPDATE pos_sales SET prep_status = ?, ready_at = ? WHERE id = ?', [$st, $st === 'ready' ? now() : null, (int)$p['id']]);
    return ['queue' => prep_queue(true)];
}
