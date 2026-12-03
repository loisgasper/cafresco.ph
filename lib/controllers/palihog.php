<?php
declare(strict_types=1);

/*
 * Palihog Riders: anyone can book Cafresco's partner riders for an errand or delivery.
 * The customer pays the rider directly (rider's GCash QR or cash). Cafresco earns a small
 * flat platform fee per completed delivery (setting palihog_fee, default PHP 2).
 *
 * Errand status flow:
 *   finding   -> a rider may have sent a rate (quote_status = pending), waiting for the customer
 *   assigned  -> customer accepted the rider's rate
 *   picked_up -> rider has the item
 *   delivered -> rider says it was handed over, customer has not confirmed yet
 *   completed -> customer confirmed, or the rider entered the customer's 4-digit drop-off code
 *   cancelled / expired
 */

const ERRAND_STATUS_LABELS = [
    'finding' => 'Finding a rider',
    'assigned' => 'Rider on the way to pickup',
    'picked_up' => 'Picked up, on the way',
    'delivered' => 'Delivered, please confirm',
    'completed' => 'Completed',
    'cancelled' => 'Cancelled',
    'expired' => 'No rider found',
];
const ERRAND_ACTIVE = ['assigned', 'picked_up', 'delivered'];

/** Create the errand tables on first use, so a deploy needs no manual migration step. */
function palihog_schema(): void
{
    static $done = false;
    if ($done) return;
    $done = true;
    if (setting('palihog_schema', '') === '4') return;
    $sql = file_get_contents(APP_ROOT . '/sql/schema.sql');
    foreach (['errands', 'errand_events', 'rider_bills', 'rider_bill_payments'] as $t) {
        if (preg_match('/CREATE TABLE IF NOT EXISTS ' . $t . ' \(.*?\) ENGINE=[^;]*;/s', $sql, $mm)) db()->exec(rtrim($mm[0], ';'));
    }
    if (!q1('SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = "errands" AND COLUMN_NAME = "preferred_rider_id"')) {
        db()->exec('ALTER TABLE errands ADD COLUMN preferred_rider_id INT UNSIGNED NULL AFTER recipient_mobile, ADD COLUMN open_at DATETIME NULL AFTER preferred_rider_id');
    }
    set_setting('palihog_schema', '4');
}

/** Palihog Riders is off until the owner turns it on in Settings. */
function palihog_enabled(): bool
{
    return setting('palihog_open', '0') === '1';
}

function palihog_fee(): float
{
    // Free for riders unless the owner sets a fee in Settings.
    $v = setting('palihog_fee', '0');
    return is_numeric($v) && (float)$v >= 0 ? round((float)$v, 2) : 0.0;
}

function new_errand_code(): string
{
    $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    do {
        $c = 'PR-';
        for ($i = 0; $i < 6; $i++) $c .= $alphabet[random_int(0, strlen($alphabet) - 1)];
    } while (q1('SELECT id FROM errands WHERE code = ?', [$c]));
    return $c;
}

function log_errand_event(int $id, string $status, ?string $note, ?int $actorId): void
{
    q('INSERT INTO errand_events (errand_id, status, note, actor_id) VALUES (?, ?, ?, ?)', [$id, $status, $note, $actorId]);
}

/** Expire errands nobody took, and close deliveries the customer never confirmed. */
function errand_housekeeping(): void
{
    $mins = max(15, (int)setting('palihog_expire_minutes', 90));
    foreach (qall('SELECT id, user_id, code FROM errands WHERE status = "finding" AND (quote_status IS NULL OR quote_status = "pending") AND created_at < ?', [date('Y-m-d H:i:s', time() - $mins * 60)]) as $e) {
        $ok = q('UPDATE errands SET status = "expired", rider_id = NULL, rider_fee = NULL, quote_status = NULL WHERE id = ? AND status = "finding"', [$e['id']])->rowCount();
        if (!$ok) continue;
        log_errand_event((int)$e['id'], 'expired', 'No rider accepted in time.', null);
        notify_user((int)$e['user_id'], 'No rider found · ' . $e['code'], 'Sorry, no rider took your Palihog request in time. You can book again anytime.');
    }
    foreach (qall('SELECT id, code, declined_riders FROM errands WHERE status = "finding" AND rider_id IS NULL AND preferred_rider_id IS NOT NULL AND open_at < ?', [now()]) as $e) {
        errand_open_to_all($e, 'Your chosen rider did not answer in time, so all available riders were asked.');
    }
    // A delivery the rider marked done and the customer never disputed completes after 12 hours.
    foreach (qall('SELECT id FROM errands WHERE status = "delivered" AND delivered_at < ?', [date('Y-m-d H:i:s', time() - 12 * 3600)]) as $e) {
        errand_complete((int)$e['id'], 'Auto-completed: the customer did not report a problem within 12 hours.', null);
    }
}

function errand_complete(int $id, string $note, ?int $actorId): void
{
    $ok = q('UPDATE errands SET status = "completed", completed_at = ?, fee_status = IF(fee_status = "none", "owed", fee_status)
        WHERE id = ? AND status IN ("picked_up","delivered")', [now(), $id])->rowCount();
    if (!$ok) return;
    $e = q1('SELECT * FROM errands WHERE id = ?', [$id]);
    log_errand_event($id, 'completed', $note, $actorId);
    notify_user((int)$e['user_id'], 'Delivered · ' . $e['code'], 'Your Palihog delivery is complete. Salamat!');
    if ($e['rider_id']) notify_user((int)$e['rider_id'], 'Completed · ' . $e['code'], 'Delivery confirmed. Thank you!');
}

/** Stop waiting for the customer's chosen rider and let every online rider see the booking. */
function errand_open_to_all(array $e, string $note): void
{
    $ok = q('UPDATE errands SET preferred_rider_id = NULL, open_at = NULL WHERE id = ? AND status = "finding" AND rider_id IS NULL AND preferred_rider_id IS NOT NULL', [$e['id']])->rowCount();
    if (!$ok) return;
    log_errand_event((int)$e['id'], 'opened', $note, null);
    $declined = array_filter(array_map('intval', explode(',', (string)($e['declined_riders'] ?? ''))));
    notify_online_riders('Palihog job', $e['code'] . ' needs a rider. Send your rate.', null, $declined);
}

/** Riders a customer can choose from right now: approved, online, active in the last 10 minutes, not full or paused. */
function available_riders(?float $lat = null, ?float $lng = null, ?int $only = null): array
{
    palihog_schema();
    $rows = qall('SELECT u.id, u.name, rp.vehicle, rp.plate_no, rp.lat, rp.lng, rp.loc_at, rc.name AS company,
        (SELECT COUNT(*) FROM errands e WHERE e.rider_id = u.id AND e.status = "completed") AS trips,
        (SELECT COUNT(*) FROM orders o WHERE o.rider_id = u.id AND o.status = "completed") AS cafe_trips
        FROM rider_profiles rp JOIN users u ON u.id = rp.user_id JOIN rider_companies rc ON rc.id = rp.company_id
        WHERE rp.approval = "approved" AND rp.is_online = 1 AND u.status = "active" AND rp.gcash_qr IS NOT NULL AND rp.last_seen_at >= ?'
        . ($only ? ' AND u.id = ' . (int)$only : '') . ' ORDER BY rc.name, u.name', [date('Y-m-d H:i:s', time() - 600)]);
    $out = [];
    foreach ($rows as $r) {
        $rid = (int)$r['id'];
        if (rider_active_jobs($rid) >= 3 || rider_bill_locked($rid)) continue;
        $fresh = $r['lat'] !== null && $r['loc_at'] && strtotime($r['loc_at']) > time() - 1800;
        $parts = preg_split('/\s+/', trim($r['name']));
        $out[] = [
            'id' => $rid,
            // First name and last initial only: enough to choose, without publishing full names.
            'name' => $parts[0] . (count($parts) > 1 ? ' ' . mb_strtoupper(mb_substr($parts[1], 0, 1)) . '.' : ''),
            'company' => $r['company'], 'vehicle' => $r['vehicle'],
            'trips' => (int)$r['trips'] + (int)$r['cafe_trips'],
            'km' => $fresh && $lat !== null ? round(km_between($lat, $lng, (float)$r['lat'], (float)$r['lng']), 1) : null,
        ];
    }
    if ($lat !== null) usort($out, fn($a, $b) => ($a['km'] ?? 999) <=> ($b['km'] ?? 999));
    return $out;
}

/** Public list for the Palihog page. */
function errand_riders(): array
{
    rate_limit('riders:' . client_ip(), 120, 600);
    [$lat, $lng] = [isset($_GET['lat']) && is_numeric($_GET['lat']) ? (float)$_GET['lat'] : null, isset($_GET['lng']) && is_numeric($_GET['lng']) ? (float)$_GET['lng'] : null];
    if ($lat === null || $lng === null) [$lat, $lng] = [null, null];
    $riders = palihog_enabled() ? available_riders($lat, $lng) : [];
    $groups = [];
    foreach ($riders as $r) $groups[$r['company']] = ($groups[$r['company']] ?? 0) + 1;
    return ['riders' => $riders, 'groups' => $groups, 'wait_minutes' => palihog_pick_wait()];
}

function palihog_pick_wait(): int
{
    return 10;
}

function latlng_in(string $latKey, string $lngKey): array
{
    [$a, $o] = [in($latKey), in($lngKey)];
    if (!is_numeric($a) || !is_numeric($o)) return [null, null];
    [$a, $o] = [(float)$a, (float)$o];
    if (abs($a) > 90 || abs($o) > 180 || ($a == 0 && $o == 0)) return [null, null];
    return [round($a, 6), round($o, 6)];
}

function errand_km(array $e): ?float
{
    if ($e['pickup_lat'] === null || $e['dropoff_lat'] === null) return null;
    return round(km_between((float)$e['pickup_lat'], (float)$e['pickup_lng'], (float)$e['dropoff_lat'], (float)$e['dropoff_lng']), 1);
}

/** Customer view of one errand. */
function errand_full(int $id, bool $forStaff = false): ?array
{
    $e = q1('SELECT e.*, u.name AS customer_name, u.mobile AS customer_mobile FROM errands e JOIN users u ON u.id = e.user_id WHERE e.id = ?', [$id]);
    if (!$e) return null;
    $out = [
        'id' => (int)$e['id'], 'code' => $e['code'], 'user_id' => (int)$e['user_id'], 'kind' => $e['kind'],
        'status' => $e['status'], 'status_label' => ERRAND_STATUS_LABELS[$e['status']] ?? $e['status'],
        'details' => $e['details'], 'item_budget' => $e['item_budget'] !== null ? (float)$e['item_budget'] : null,
        'pickup_address' => $e['pickup_address'], 'pickup_contact' => $e['pickup_contact'],
        'pickup_lat' => $e['pickup_lat'] !== null ? (float)$e['pickup_lat'] : null, 'pickup_lng' => $e['pickup_lng'] !== null ? (float)$e['pickup_lng'] : null,
        'dropoff_address' => $e['dropoff_address'],
        'dropoff_lat' => $e['dropoff_lat'] !== null ? (float)$e['dropoff_lat'] : null, 'dropoff_lng' => $e['dropoff_lng'] !== null ? (float)$e['dropoff_lng'] : null,
        'recipient_name' => $e['recipient_name'], 'recipient_mobile' => $e['recipient_mobile'], 'note' => $e['note'],
        'pay_when' => $e['pay_when'], 'distance_km' => errand_km($e),
        'quote_status' => $e['quote_status'], 'rider_fee' => $e['rider_fee'] !== null ? (float)$e['rider_fee'] : null,
        'drop_code' => $e['drop_code'],
        'declined_count' => count(array_filter(explode(',', (string)$e['declined_riders']))),
        'created_at' => $e['created_at'], 'completed_at' => $e['completed_at'],
        'events' => qall('SELECT status, note, created_at FROM errand_events WHERE errand_id = ? ORDER BY id', [$id]),
        'rider' => null, 'rider_loc' => null,
        'preferred' => null, 'open_at' => $e['open_at'],
    ];
    if ($e['preferred_rider_id'] && !$e['rider_id']) {
        $pr = q1('SELECT u.name, rc.name AS company FROM users u JOIN rider_profiles rp ON rp.user_id = u.id JOIN rider_companies rc ON rc.id = rp.company_id WHERE u.id = ?', [$e['preferred_rider_id']]);
        if ($pr) $out['preferred'] = ['name' => $pr['name'], 'company' => $pr['company']];
    }
    if ($e['rider_id']) {
        $r = q1('SELECT u.name, u.mobile, rp.plate_no, rp.vehicle, rp.gcash_qr, rp.lat, rp.lng, rp.loc_at, rc.name AS company FROM users u
            JOIN rider_profiles rp ON rp.user_id = u.id JOIN rider_companies rc ON rc.id = rp.company_id WHERE u.id = ?', [$e['rider_id']]);
        if ($r) {
            $accepted = $e['quote_status'] === 'accepted';
            $out['rider'] = [
                'name' => $r['name'], 'company' => $r['company'], 'vehicle' => $r['vehicle'], 'plate_no' => $r['plate_no'],
                'mobile' => $accepted || $forStaff ? $r['mobile'] : null,
                'gcash_qr' => $accepted ? $r['gcash_qr'] : null,
                'gcash_name' => $accepted ? emv_name($r['gcash_qr']) : null,
                'trips' => (int)q1('SELECT COUNT(*) c FROM errands WHERE rider_id = ? AND status = "completed"', [$e['rider_id']])['c'],
            ];
            // Live location only while the trip is running, and only if the rider's phone reported in the last 10 minutes.
            if (in_array($e['status'], ['assigned', 'picked_up'], true) && $r['lat'] !== null && $r['loc_at'] && strtotime($r['loc_at']) > time() - 600) {
                $out['rider_loc'] = ['lat' => (float)$r['lat'], 'lng' => (float)$r['lng'], 'at' => $r['loc_at']];
            }
        }
    }
    if ($forStaff) {
        $out['customer_name'] = $e['customer_name'];
        $out['customer_mobile'] = $e['customer_mobile'];
        $out['platform_fee'] = (float)$e['platform_fee'];
        $out['fee_status'] = $e['fee_status'];
        $out['rider_id'] = $e['rider_id'] !== null ? (int)$e['rider_id'] : null;
    }
    return $out;
}

function own_errand(array $u, int $id): array
{
    $e = q1('SELECT * FROM errands WHERE id = ? AND user_id = ?', [$id, $u['id']]);
    if (!$e) fail(404, 'Booking not found.');
    return $e;
}

// ---------- Customer ----------

function errand_create(): array
{
    palihog_schema();
    $u = require_role('customer', 'staff', 'admin');
    rate_limit('errand:' . $u['id'], 6, 3600);
    errand_housekeeping();
    if (!palihog_enabled()) fail(409, 'Palihog Riders is not open yet. Please check back soon.');
    if (!$u['email_verified_at']) fail(403, 'Please verify your email before booking a rider.');
    if (require_mobile_verification() && !$u['mobile_verified_at']) fail(403, 'Please verify your mobile number before booking a rider.');
    $open = (int)q1('SELECT COUNT(*) c FROM errands WHERE user_id = ? AND status IN ("finding","assigned","picked_up")', [$u['id']])['c'];
    if ($open >= 2) fail(409, 'You already have 2 bookings in progress. Please wait for them to finish first.');

    $kind = in('kind') === 'pabili' ? 'pabili' : 'padala';
    $details = str_in('details', 500);
    if (mb_strlen($details) < 3) fail(422, $kind === 'pabili' ? 'Tell the rider what to buy.' : 'Tell the rider what to pick up.');
    $budget = trim((string)in('item_budget', ''));
    if ($budget !== '' && (!is_numeric($budget) || (float)$budget < 0 || (float)$budget > 5000)) fail(422, 'Item cost must be a peso amount up to PHP 5,000.');
    $pickup = str_in('pickup_address', 500);
    $dropoff = str_in('dropoff_address', 500);
    if (mb_strlen($pickup) < 8) fail(422, 'Enter the full pickup address (street, barangay, city).');
    if (mb_strlen($dropoff) < 8) fail(422, 'Enter the full drop-off address (street, barangay, city).');
    [$pLat, $pLng] = latlng_in('pickup_lat', 'pickup_lng');
    [$dLat, $dLng] = latlng_in('dropoff_lat', 'dropoff_lng');
    if ($pLat === null || $dLat === null) fail(422, 'Pin both the pickup and drop-off on the map, so the rider can find them.');
    if (km_between($pLat, $pLng, $dLat, $dLng) > 60) fail(422, 'Pickup and drop-off are more than 60 km apart. Please check the map pins.');
    $recName = str_in('recipient_name', 120);
    $recMobile = normalize_mobile(str_in('recipient_mobile', 20));
    if ($recName === '') fail(422, 'Who will receive it? Enter the receiver\'s name.');
    if (!$recMobile) fail(422, 'Enter the receiver\'s mobile number (09XX XXX XXXX).');
    $payWhen = (string)in('pay_when', 'dropoff');
    if (!in_array($payWhen, ['upfront', 'pickup', 'dropoff'], true)) $payWhen = 'dropoff';
    $pref = (int)in('rider_id', 0) ?: null;
    if ($pref !== null) {
        $pr = available_riders(null, null, $pref);
        if (!$pr) fail(409, 'That rider just became unavailable. Please choose another rider, or any available rider.');
        if ($pref === (int)$u['id']) fail(422, 'You cannot book yourself.');
    }

    $code = new_errand_code();
    q('INSERT INTO errands (code, user_id, kind, details, item_budget, pickup_address, pickup_lat, pickup_lng, pickup_contact, dropoff_address, dropoff_lat, dropoff_lng,
        recipient_name, recipient_mobile, note, pay_when, drop_code, platform_fee, preferred_rider_id, open_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        $code, $u['id'], $kind, $details, $budget === '' ? null : round((float)$budget, 2), $pickup, $pLat, $pLng, str_in('pickup_contact', 160) ?: null,
        $dropoff, $dLat, $dLng, $recName, $recMobile, str_in('note', 500) ?: null, $payWhen, sprintf('%04d', random_int(0, 9999)), palihog_fee(),
        $pref, $pref ? date('Y-m-d H:i:s', time() + palihog_pick_wait() * 60) : null,
    ]);
    $id = (int)db()->lastInsertId();
    $km = round(km_between($pLat, $pLng, $dLat, $dLng), 1);
    if ($pref) {
        log_errand_event($id, 'finding', 'Asked ' . $pr[0]['name'] . ' (' . $pr[0]['company'] . ') first', (int)$u['id']);
        notify_user($pref, 'You were chosen! · ' . $code, "A customer picked you for a Palihog " . ($kind === 'pabili' ? 'Pabili' : 'Padala') . ", about $km km. Send your rate within " . palihog_pick_wait() . ' minutes.');
        notify_staff('Palihog booking ' . $code, $u['name'] . " · $km km · chose " . $pr[0]['name']);
    } else {
        log_errand_event($id, 'finding', null, (int)$u['id']);
        $n = notify_online_riders('Palihog job · ' . ($kind === 'pabili' ? 'Pabili' : 'Padala'), "$code · about $km km. Open the rider app to send your rate.", null);
        notify_staff('Palihog booking ' . $code, $u['name'] . " · $km km · $n rider(s) online");
    }
    return ['errand' => errand_full($id)];
}

function errand_list(): array
{
    palihog_schema();
    $u = require_user();
    errand_housekeeping();
    $rows = qall('SELECT id, code, kind, status, details, dropoff_address, rider_fee, created_at FROM errands WHERE user_id = ? ORDER BY id DESC LIMIT 30', [$u['id']]);
    foreach ($rows as &$r) { $r['id'] = (int)$r['id']; $r['status_label'] = ERRAND_STATUS_LABELS[$r['status']]; $r['rider_fee'] = $r['rider_fee'] !== null ? (float)$r['rider_fee'] : null; }
    return ['errands' => $rows];
}

function errand_get(array $p): array
{
    palihog_schema();
    $u = require_user();
    errand_housekeeping();
    $e = own_errand($u, (int)$p['id']);
    return ['errand' => errand_full((int)$e['id'])];
}

/** Customer accepts or declines a rider's rate. */
function errand_quote(array $p): array
{
    palihog_schema();
    $u = require_user();
    $e = own_errand($u, (int)$p['id']);
    if ($e['status'] !== 'finding' || !$e['rider_id'] || $e['quote_status'] !== 'pending') fail(409, 'There is no rider offer waiting on this booking.');
    $riderId = (int)$e['rider_id'];
    $fee = number_format((float)$e['rider_fee'], 2);
    $rname = q1('SELECT name FROM users WHERE id = ?', [$riderId])['name'] ?? 'Rider';
    if (in('accept')) {
        $ok = q("UPDATE errands SET quote_status = 'accepted', status = 'assigned', assigned_at = ? WHERE id = ? AND rider_id = ? AND quote_status = 'pending' AND status = 'finding'",
            [now(), $e['id'], $riderId])->rowCount();
        if (!$ok) fail(409, 'This offer changed. Please refresh.');
        log_errand_event((int)$e['id'], 'assigned', "$rname · rider fee PHP $fee", (int)$u['id']);
        notify_user($riderId, 'Booked! · ' . $e['code'], "The customer accepted your PHP $fee rate. Head to the pickup point.");
    } else {
        $declined = array_filter(array_map('intval', explode(',', (string)$e['declined_riders'])));
        $declined[] = $riderId;
        $declined = array_slice(array_values(array_unique($declined)), -60);
        $ok = q("UPDATE errands SET rider_id = NULL, rider_fee = NULL, quote_status = NULL, quote_at = NULL, declined_riders = ? WHERE id = ? AND rider_id = ? AND quote_status = 'pending'",
            [implode(',', $declined), $e['id'], $riderId])->rowCount();
        if (!$ok) fail(409, 'This offer changed. Please refresh.');
        log_errand_event((int)$e['id'], 'declined', "Declined PHP $fee from $rname", (int)$u['id']);
        notify_user($riderId, 'Rate declined · ' . $e['code'], 'The customer chose another rider. Thanks for offering!');
        if ($e['preferred_rider_id']) errand_open_to_all(['declined_riders' => implode(',', $declined)] + $e, 'Asking all available riders.');
        else notify_online_riders('Palihog job still open', $e['code'] . ' still needs a rider. Send your rate.', null, $declined);
    }
    return ['errand' => errand_full((int)$e['id'])];
}

/** Customer stops waiting for their chosen rider. */
function errand_open(array $p): array
{
    palihog_schema();
    $u = require_user();
    $e = own_errand($u, (int)$p['id']);
    if ($e['status'] !== 'finding' || !$e['preferred_rider_id'] || $e['rider_id']) fail(409, 'This booking is already open to all riders.');
    errand_open_to_all($e, 'You asked all available riders.');
    if ($e['preferred_rider_id']) notify_user((int)$e['preferred_rider_id'], 'Booking moved on · ' . $e['code'], 'The customer asked all riders instead.');
    return ['errand' => errand_full((int)$e['id'])];
}

/** Customer confirms they (or the receiver) got the item. */
function errand_confirm(array $p): array
{
    palihog_schema();
    $u = require_user();
    $e = own_errand($u, (int)$p['id']);
    if (!in_array($e['status'], ['picked_up', 'delivered'], true)) fail(409, 'You can confirm once the rider has picked up the item.');
    errand_complete((int)$e['id'], 'Receipt confirmed by the customer.', (int)$u['id']);
    return ['errand' => errand_full((int)$e['id'])];
}

function errand_cancel(array $p): array
{
    palihog_schema();
    $u = require_user();
    $e = own_errand($u, (int)$p['id']);
    if (!in_array($e['status'], ['finding', 'assigned'], true)) fail(409, 'The rider already picked it up, so it can no longer be cancelled in the app. Please call your rider.');
    $reason = str_in('reason', 200) ?: 'Cancelled by customer';
    $ok = q('UPDATE errands SET status = "cancelled", cancel_reason = ? WHERE id = ? AND status IN ("finding","assigned")', [$reason, $e['id']])->rowCount();
    if (!$ok) fail(409, 'This booking changed. Please refresh.');
    log_errand_event((int)$e['id'], 'cancelled', $reason, (int)$u['id']);
    if ($e['rider_id']) notify_user((int)$e['rider_id'], 'Cancelled · ' . $e['code'], 'The customer cancelled this Palihog booking.');
    return ['errand' => errand_full((int)$e['id'])];
}


// ---------- Rider ----------

function rider_errand_shape(array $e, bool $mine): array
{
    $accepted = $mine && $e['quote_status'] === 'accepted';
    return [
        'id' => (int)$e['id'], 'code' => $e['code'], 'kind' => $e['kind'], 'status' => $e['status'],
        'status_label' => ERRAND_STATUS_LABELS[$e['status']] ?? $e['status'],
        'details' => $e['details'], 'item_budget' => $e['item_budget'] !== null ? (float)$e['item_budget'] : null,
        'pickup_address' => $e['pickup_address'], 'dropoff_address' => $e['dropoff_address'],
        'distance_km' => errand_km($e), 'pay_when' => $e['pay_when'], 'created_at' => $e['created_at'],
        'chosen' => !$mine && (int)($e['preferred_rider_id'] ?? 0) > 0, 'open_at' => $e['open_at'],
        'quote_status' => $mine ? $e['quote_status'] : null,
        'rider_fee' => $mine && $e['rider_fee'] !== null ? (float)$e['rider_fee'] : null,
        // Exact pins, names and numbers only once the customer has accepted this rider.
        'pickup_lat' => $accepted ? (float)$e['pickup_lat'] : null, 'pickup_lng' => $accepted ? (float)$e['pickup_lng'] : null,
        'dropoff_lat' => $accepted ? (float)$e['dropoff_lat'] : null, 'dropoff_lng' => $accepted ? (float)$e['dropoff_lng'] : null,
        'pickup_contact' => $accepted ? $e['pickup_contact'] : null,
        'recipient_name' => $accepted ? $e['recipient_name'] : null, 'recipient_mobile' => $accepted ? $e['recipient_mobile'] : null,
        'customer_name' => $accepted ? $e['customer_name'] : null, 'customer_mobile' => $accepted ? $e['customer_mobile'] : null,
        'note' => $accepted ? $e['note'] : null,
    ];
}

/** Errand lists for the rider portal (merged into rider/jobs). */
function rider_errands(array $u): array
{
    palihog_schema();
    errand_housekeeping();
    $sel = 'SELECT e.*, u.name AS customer_name, u.mobile AS customer_mobile FROM errands e JOIN users u ON u.id = e.user_id';
    $available = $u['rider_profile']['is_online'] && palihog_enabled()
        ? qall("$sel WHERE e.status = 'finding' AND e.rider_id IS NULL AND e.user_id <> ? AND NOT FIND_IN_SET(?, IFNULL(e.declined_riders, ''))
            AND (e.preferred_rider_id IS NULL OR e.preferred_rider_id = ?) ORDER BY e.preferred_rider_id = ? DESC, e.id", [$u['id'], (string)$u['id'], $u['id'], $u['id']])
        : [];
    // Running jobs, plus the last few finished ones from today so the rider can look back.
    $mine = array_merge(
        qall("$sel WHERE e.rider_id = ? AND e.status IN ('finding','assigned','picked_up','delivered') ORDER BY e.id DESC LIMIT 20", [$u['id']]),
        qall("$sel WHERE e.rider_id = ? AND e.status IN ('completed','cancelled','expired') AND e.updated_at > ? ORDER BY e.updated_at DESC LIMIT 3", [$u['id'], date('Y-m-d H:i:s', time() - 6 * 3600)])
    );
    return [
        'errands_available' => array_map(fn($e) => rider_errand_shape($e, false), $available),
        'errands_mine' => array_map(fn($e) => rider_errand_shape($e, true), $mine),
        'palihog_fee' => palihog_fee(),
    ];
}

function rider_active_jobs(int $riderId): int
{
    palihog_schema();
    return (int)q1("SELECT COUNT(*) c FROM orders WHERE rider_id = ? AND status IN ('confirmed','preparing','ready','out_for_delivery')", [$riderId])['c']
        + (int)q1("SELECT COUNT(*) c FROM errands WHERE rider_id = ? AND status IN ('finding','assigned','picked_up')", [$riderId])['c'];
}

function rider_errand_owned(array $u, int $id): array
{
    $e = q1('SELECT * FROM errands WHERE id = ? AND rider_id = ?', [$id, $u['id']]);
    if (!$e) fail(404, 'Job not found.');
    return $e;
}

function rider_errand_accept(array $p): array
{
    palihog_schema();
    $u = require_approved_rider();
    if (!$u['rider_profile']['is_online']) fail(409, 'Go online first to accept jobs.');
    if (empty($u['rider_profile']['gcash_qr'])) fail(409, 'Add your GCash QR code first. Customers pay you with it.');
    require_rider_bill_clear((int)$u['id']);
    if (rider_active_jobs((int)$u['id']) >= 3) fail(409, 'Finish your current jobs first (max 3 at a time).');
    $fee = in('fee');
    if (!is_numeric($fee) || (float)$fee <= 0 || (float)$fee > 3000) fail(422, 'Enter your delivery rate in pesos.');
    $fee = round((float)$fee, 2);
    $base = q1('SELECT base_rate FROM rider_companies WHERE id = ?', [$u['rider_profile']['company_id']])['base_rate'] ?? null;
    if ($base !== null && $fee < (float)$base) fail(422, 'Your rate cannot be lower than your company starting rate of PHP ' . number_format((float)$base, 2) . '.');
    $ok = q("UPDATE errands SET rider_id = ?, rider_fee = ?, quote_status = 'pending', quote_at = ?
        WHERE id = ? AND rider_id IS NULL AND status = 'finding' AND user_id <> ? AND NOT FIND_IN_SET(?, IFNULL(declined_riders, ''))
        AND (preferred_rider_id IS NULL OR preferred_rider_id = ?)",
        [$u['id'], $fee, now(), (int)$p['id'], $u['id'], (string)$u['id'], $u['id']])->rowCount();
    if (!$ok) fail(409, 'Another rider already took this job.');
    $e = q1('SELECT * FROM errands WHERE id = ?', [(int)$p['id']]);
    $f = number_format($fee, 2);
    log_errand_event((int)$e['id'], 'quote', "{$u['name']} offered PHP $f", (int)$u['id']);
    notify_user((int)$e['user_id'], 'Rider offer: PHP ' . $f, "{$e['code']}: {$u['name']} can do it for PHP $f. Open Palihog Riders to accept or decline.");
    return rider_jobs();
}

/** The chosen rider can't take it: open it to everyone right away. */
function rider_errand_pass(array $p): array
{
    palihog_schema();
    $u = require_approved_rider();
    $e = q1('SELECT * FROM errands WHERE id = ? AND preferred_rider_id = ? AND rider_id IS NULL AND status = "finding"', [(int)$p['id'], $u['id']]);
    if (!$e) fail(404, 'Job not found.');
    $declined = array_filter(array_map('intval', explode(',', (string)$e['declined_riders'])));
    $declined[] = (int)$u['id'];
    q('UPDATE errands SET declined_riders = ? WHERE id = ?', [implode(',', array_unique($declined)), $e['id']]);
    $e['declined_riders'] = implode(',', $declined);
    errand_open_to_all($e, $u['name'] . ' is not available, so all available riders were asked.');
    notify_user((int)$e['user_id'], 'Asking other riders · ' . $e['code'], 'Your chosen rider is not available right now. We asked all available riders.');
    return rider_jobs();
}

function rider_errand_withdraw(array $p): array
{
    palihog_schema();
    $u = require_approved_rider();
    $e = rider_errand_owned($u, (int)$p['id']);
    if ($e['quote_status'] !== 'pending') fail(409, 'The customer already accepted your rate. Call the customer if you cannot continue.');
    q("UPDATE errands SET rider_id = NULL, rider_fee = NULL, quote_status = NULL, quote_at = NULL WHERE id = ? AND rider_id = ? AND quote_status = 'pending'", [$e['id'], $u['id']]);
    log_errand_event((int)$e['id'], 'withdrew', $u['name'] . ' withdrew the offer', (int)$u['id']);
    notify_user((int)$e['user_id'], 'Still looking for a rider', $e['code'] . ': the rider withdrew the offer. We are asking other riders.');
    if ($e['preferred_rider_id']) errand_open_to_all($e, 'Asking all available riders.');
    else notify_online_riders('Palihog job still open', $e['code'] . ' needs a rider. Send your rate.', null, [(int)$u['id']]);
    return rider_jobs();
}

function rider_errand_pickup(array $p): array
{
    palihog_schema();
    $u = require_approved_rider();
    $e = rider_errand_owned($u, (int)$p['id']);
    if ($e['status'] !== 'assigned') fail(409, 'Wait for the customer to accept your rate first.');
    q('UPDATE errands SET status = "picked_up", picked_up_at = ? WHERE id = ? AND status = "assigned"', [now(), $e['id']]);
    log_errand_event((int)$e['id'], 'picked_up', 'Picked up by ' . $u['name'], (int)$u['id']);
    notify_user((int)$e['user_id'], 'Picked up · ' . $e['code'], $u['name'] . ' has it and is on the way. Track the rider live in Palihog Riders.');
    return rider_jobs();
}

/** Rider hands it over. With the customer's 4-digit code it completes now; without it, the customer confirms. */
function rider_errand_deliver(array $p): array
{
    palihog_schema();
    $u = require_approved_rider();
    rate_limit('dropcode:' . $u['id'], 12, 3600);
    $e = rider_errand_owned($u, (int)$p['id']);
    if ($e['status'] !== 'picked_up') fail(409, 'Mark it as picked up first.');
    $code = preg_replace('/\D+/', '', (string)in('code', ''));
    if ($code !== '') {
        if (!hash_equals($e['drop_code'], $code)) fail(422, 'That drop-off code is not right. Ask the receiver to check the code in their Palihog booking.');
        errand_complete((int)$e['id'], 'Delivered by ' . $u['name'] . ' with the drop-off code.', (int)$u['id']);
    } else {
        q('UPDATE errands SET status = "delivered", delivered_at = ? WHERE id = ? AND status = "picked_up"', [now(), $e['id']]);
        log_errand_event((int)$e['id'], 'delivered', 'Delivered by ' . $u['name'] . ', waiting for the customer to confirm.', (int)$u['id']);
        notify_user((int)$e['user_id'], 'Delivered? · ' . $e['code'], 'The rider says it was delivered. Open your booking and tap "Received" to confirm.');
    }
    return rider_jobs();
}

/** The rider's phone reports its position while they have an active trip. */
function rider_location(): array
{
    $u = require_approved_rider();
    rate_limit('loc:' . $u['id'], 120, 600);
    [$lat, $lng] = latlng_in('lat', 'lng');
    if ($lat === null) fail(422, 'Bad location.');
    q('UPDATE rider_profiles SET lat = ?, lng = ?, loc_at = ? WHERE user_id = ?', [$lat, $lng, now(), $u['id']]);
    return ['ok' => true];
}

// ---------- Staff ----------

function admin_errands(): array
{
    require_staff();
    palihog_schema();
    errand_housekeeping();
    $status = (string)($_GET['status'] ?? '');
    $where = $status !== '' && isset(ERRAND_STATUS_LABELS[$status]) ? 'WHERE e.status = ?' : '';
    $rows = qall("SELECT e.id, e.code, e.kind, e.status, e.details, e.pickup_address, e.dropoff_address, e.rider_fee, e.platform_fee, e.fee_status, e.created_at, e.completed_at,
        u.name AS customer_name, u.mobile AS customer_mobile, r.name AS rider_name
        FROM errands e JOIN users u ON u.id = e.user_id LEFT JOIN users r ON r.id = e.rider_id $where ORDER BY e.id DESC LIMIT 100", $where ? [$status] : []);
    foreach ($rows as &$r) { $r['status_label'] = ERRAND_STATUS_LABELS[$r['status']]; $r['rider_fee'] = $r['rider_fee'] !== null ? (float)$r['rider_fee'] : null; $r['platform_fee'] = (float)$r['platform_fee']; }
    unset($r);
    $month = date('Y-m-01 00:00:00');
    $sum = fn(string $since) => q1('SELECT COUNT(*) n, COALESCE(SUM(platform_fee),0) s FROM errands WHERE status = "completed" AND completed_at >= ?', [$since]);
    $m = $sum($month); $t = $sum(date('Y-m-d 00:00:00'));
    $byRider = qall('SELECT r.id, r.name, COUNT(*) trips, SUM(e.platform_fee) fees, SUM(e.fee_status = "owed") owed_trips, COALESCE(SUM(IF(e.fee_status = "owed", e.platform_fee, 0)),0) owed
        FROM errands e JOIN users r ON r.id = e.rider_id WHERE e.status = "completed" AND e.completed_at >= ? GROUP BY r.id, r.name ORDER BY trips DESC', [$month]);
    return [
        'errands' => $rows,
        'month' => ['trips' => (int)$m['n'], 'fees' => (float)$m['s']],
        'today' => ['trips' => (int)$t['n'], 'fees' => (float)$t['s']],
        'by_rider' => array_map(fn($r) => ['id' => (int)$r['id'], 'name' => $r['name'], 'trips' => (int)$r['trips'], 'fees' => (float)$r['fees'], 'owed' => (float)$r['owed']], $byRider),
        'fee' => palihog_fee(),
    ];
}

function admin_errand_get(array $p): array
{
    require_staff();
    palihog_schema();
    $e = errand_full((int)$p['id'], true);
    if (!$e) fail(404, 'Booking not found.');
    return ['errand' => $e];
}

/** Staff can cancel a stuck booking or mark it completed (e.g. after a phone check). */
function admin_errand_status(array $p): array
{
    $s = require_staff();
    palihog_schema();
    $id = (int)$p['id'];
    $e = q1('SELECT * FROM errands WHERE id = ?', [$id]);
    if (!$e) fail(404, 'Booking not found.');
    $to = (string)in('status');
    $note = str_in('note', 200);
    if ($to === 'completed') {
        if (!in_array($e['status'], ['picked_up', 'delivered'], true)) fail(409, 'Only a picked-up or delivered booking can be completed.');
        errand_complete($id, 'Completed by ' . $s['name'] . ($note ? ": $note" : ''), (int)$s['id']);
    } elseif ($to === 'cancelled') {
        if (!in_array($e['status'], ['finding', 'assigned', 'picked_up', 'delivered'], true)) fail(409, 'This booking is already closed.');
        q('UPDATE errands SET status = "cancelled", cancel_reason = ? WHERE id = ?', [$note ?: 'Cancelled by Cafresco', $id]);
        log_errand_event($id, 'cancelled', 'Cancelled by ' . $s['name'] . ($note ? ": $note" : ''), (int)$s['id']);
        notify_user((int)$e['user_id'], 'Cancelled · ' . $e['code'], 'Cafresco cancelled this Palihog booking.' . ($note ? " $note" : ''));
        if ($e['rider_id']) notify_user((int)$e['rider_id'], 'Cancelled · ' . $e['code'], 'Cafresco cancelled this Palihog booking.');
    } else {
        fail(422, 'Unknown status.');
    }
    return admin_errand_get($p);
}
