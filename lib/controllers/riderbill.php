<?php
declare(strict_types=1);

/*
 * Palihog daily rider bill.
 * Each completed Palihog delivery adds the platform fee (default PHP 2) to the rider's running total.
 * At midnight the day closes into a bill. The rider pays it to Cafresco's GCash and uploads the
 * screenshot; staff verify it like a customer payment. A bill still unpaid after the due time
 * (default 12:00 noon the next day) locks the rider out of new jobs until they pay.
 * An uploaded payment waiting for staff does not lock them; a rejected one does again.
 */

function bill_due_hour(): int
{
    $h = (int)setting('palihog_bill_due_hour', 12);
    return $h >= 1 && $h <= 23 ? $h : 12;
}

/** Close every finished day into bills. Cheap enough to run on each rider/staff request. */
function rider_bills_close(): void
{
    palihog_schema();
    $today = date('Y-m-d 00:00:00');
    $groups = qall('SELECT rider_id, DATE(completed_at) d, COUNT(*) n, SUM(platform_fee) s FROM errands
        WHERE fee_status = "owed" AND rider_id IS NOT NULL AND completed_at < ? GROUP BY rider_id, DATE(completed_at)', [$today]);
    foreach ($groups as $g) {
        $pdo = db();
        $pdo->beginTransaction();
        try {
            $due = date('Y-m-d H:i:s', strtotime($g['d'] . ' +1 day') + bill_due_hour() * 3600);
            $amount = round((float)$g['s'], 2);
            if ($amount <= 0) {
                q('UPDATE errands SET fee_status = "waived" WHERE fee_status = "owed" AND rider_id = ? AND DATE(completed_at) = ?', [$g['rider_id'], $g['d']]);
                $pdo->commit();
                continue;
            }
            q('INSERT INTO rider_bills (rider_id, bill_date, trips, amount, due_at) VALUES (?, ?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE trips = trips + VALUES(trips), amount = amount + VALUES(amount), status = IF(status = "paid", "unpaid", status)',
                [$g['rider_id'], $g['d'], (int)$g['n'], $amount, $due]);
            $bill = q1('SELECT id FROM rider_bills WHERE rider_id = ? AND bill_date = ?', [$g['rider_id'], $g['d']]);
            q('UPDATE errands SET fee_status = "billed", bill_id = ? WHERE fee_status = "owed" AND rider_id = ? AND DATE(completed_at) = ?', [$bill['id'], $g['rider_id'], $g['d']]);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
        notify_user((int)$g['rider_id'], 'Palihog bill: PHP ' . number_format($amount, 2),
            "{$g['n']} delivery(ies) on " . date('M j', strtotime($g['d'])) . '. Please pay by ' . date('g:i A, M j', strtotime($due)) . ' to keep receiving jobs.');
    }
}

/** True when the rider has a bill past its due time that is not paid or waiting for staff. */
function rider_bill_locked(int $riderId): bool
{
    rider_bills_close();
    return (bool)q1('SELECT id FROM rider_bills WHERE rider_id = ? AND status = "unpaid" AND due_at < ? LIMIT 1', [$riderId, now()]);
}

function require_rider_bill_clear(int $riderId): void
{
    if (rider_bill_locked($riderId)) {
        $due = (float)q1('SELECT COALESCE(SUM(amount),0) s FROM rider_bills WHERE rider_id = ? AND status = "unpaid"', [$riderId])['s'];
        fail(402, 'Your Palihog bill of PHP ' . number_format($due, 2) . ' is overdue. Pay it in the app to receive jobs again.');
    }
}

function rider_bill_summary(int $riderId): array
{
    rider_bills_close();
    $unpaid = qall('SELECT id, bill_date, trips, amount, due_at FROM rider_bills WHERE rider_id = ? AND status = "unpaid" ORDER BY bill_date', [$riderId]);
    $pending = q1('SELECT id, amount, created_at FROM rider_bill_payments WHERE rider_id = ? AND status = "pending" ORDER BY id DESC LIMIT 1', [$riderId]);
    $rejected = q1('SELECT staff_note, reviewed_at FROM rider_bill_payments WHERE rider_id = ? AND status = "rejected" ORDER BY id DESC LIMIT 1', [$riderId]);
    $today = q1('SELECT COUNT(*) n, COALESCE(SUM(platform_fee),0) s FROM errands WHERE rider_id = ? AND fee_status = "owed"', [$riderId]);
    $history = qall('SELECT bill_date, trips, amount, status FROM rider_bills WHERE rider_id = ? ORDER BY bill_date DESC LIMIT 7', [$riderId]);
    $total = array_sum(array_map(fn($b) => (float)$b['amount'], $unpaid));
    $now = time();
    $overdue = (bool)array_filter($unpaid, fn($b) => strtotime($b['due_at']) < $now);
    // Show the rejection only if nothing newer replaced it.
    $showRejected = $rejected && $unpaid && (!$pending);
    return [
        'fee' => palihog_fee(),
        'today_trips' => (int)$today['n'], 'today_amount' => (float)$today['s'],
        'due_amount' => round($total, 2),
        'due_at' => $unpaid ? min(array_map(fn($b) => $b['due_at'], $unpaid)) : null,
        'locked' => $overdue,
        'bills' => array_map(fn($b) => ['id' => (int)$b['id'], 'date' => $b['bill_date'], 'trips' => (int)$b['trips'], 'amount' => (float)$b['amount'], 'due_at' => $b['due_at']], $unpaid),
        'pending' => $pending ? ['amount' => (float)$pending['amount'], 'at' => $pending['created_at']] : null,
        'rejected_note' => $showRejected ? ($rejected['staff_note'] ?: 'Cafresco could not find this payment.') : null,
        'history' => array_map(fn($b) => ['date' => $b['bill_date'], 'trips' => (int)$b['trips'], 'amount' => (float)$b['amount'], 'status' => $b['status']], $history),
        'cutoff' => 'midnight', 'due_hour' => bill_due_hour(),
        'gcash_name' => setting('gcash_name', ''), 'gcash_number' => setting('gcash_number', ''),
        'gcash_qr_payload' => setting('gcash_qr_payload', ''),
    ];
}

function rider_bill_get(): array
{
    $u = require_approved_rider();
    return ['bill' => rider_bill_summary((int)$u['id'])];
}

/** Rider uploads the GCash screenshot for all their unpaid bills at once. */
function rider_bill_pay(): array
{
    $u = require_approved_rider();
    rate_limit('billpay:' . $u['id'], 10, 3600);
    rider_bills_close();
    $bills = qall('SELECT id, amount FROM rider_bills WHERE rider_id = ? AND status = "unpaid"', [$u['id']]);
    if (!$bills) fail(409, 'You have no unpaid bill right now.');
    $ref = preg_replace('/\D+/', '', (string)in('gcash_ref', ''));
    if ($ref !== '' && (strlen($ref) < 10 || strlen($ref) > 20)) fail(422, 'The GCash reference number is usually 13 digits. Leave it blank if you are not sure.');
    if ($ref !== '' && (q1('SELECT id FROM rider_bill_payments WHERE gcash_ref = ?', [$ref]) || q1('SELECT id FROM orders WHERE gcash_ref = ?', [$ref]))) {
        fail(422, 'This GCash reference was already used. Please upload the receipt for this payment.');
    }
    $file = store_upload('proof', 'rbill');
    $hash = sha1_file(upload_dir() . '/' . basename($file)) ?: null;
    if ($hash && (q1('SELECT id FROM rider_bill_payments WHERE proof_hash = ?', [$hash]) || q1('SELECT id FROM orders WHERE proof_hash = ?', [$hash]))) {
        @unlink(upload_dir() . '/' . basename($file));
        fail(422, 'This screenshot was already used. Please upload the receipt for this payment.');
    }
    $amount = round(array_sum(array_map(fn($b) => (float)$b['amount'], $bills)), 2);
    $pdo = db();
    $pdo->beginTransaction();
    try {
        q('INSERT INTO rider_bill_payments (rider_id, amount, proof_file, proof_hash, gcash_ref) VALUES (?, ?, ?, ?, ?)', [$u['id'], $amount, $file, $hash, $ref ?: null]);
        $pid = (int)$pdo->lastInsertId();
        $ids = array_map(fn($b) => (int)$b['id'], $bills);
        q('UPDATE rider_bills SET status = "submitted", payment_id = ? WHERE status = "unpaid" AND id IN (' . implode(',', $ids) . ')', [$pid]);
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    notify_staff('Rider bill payment to check', $u['name'] . ' · PHP ' . number_format($amount, 2) . ($ref ? " · Ref $ref" : ''));
    return ['bill' => rider_bill_summary((int)$u['id'])];
}

// ---------- Staff ----------

function admin_rider_bills(): array
{
    require_staff();
    rider_bills_close();
    $pay = qall('SELECT p.id, p.rider_id, p.amount, p.gcash_ref, p.status, p.staff_note, p.created_at, p.reviewed_at, u.name AS rider_name, u.mobile AS rider_mobile
        FROM rider_bill_payments p JOIN users u ON u.id = p.rider_id ORDER BY p.status = "pending" DESC, p.id DESC LIMIT 60');
    foreach ($pay as &$p) { $p['amount'] = (float)$p['amount']; $p['id'] = (int)$p['id']; }
    unset($p);
    $unpaid = qall('SELECT b.id, b.rider_id, b.bill_date, b.trips, b.amount, b.due_at, b.status, u.name AS rider_name FROM rider_bills b JOIN users u ON u.id = b.rider_id
        WHERE b.status IN ("unpaid","submitted") ORDER BY b.due_at');
    foreach ($unpaid as &$b) { $b['amount'] = (float)$b['amount']; $b['id'] = (int)$b['id']; $b['overdue'] = $b['status'] === 'unpaid' && strtotime($b['due_at']) < time(); }
    unset($b);
    $month = date('Y-m-01');
    $collected = (float)q1('SELECT COALESCE(SUM(amount),0) s FROM rider_bills WHERE status = "paid" AND bill_date >= ?', [$month])['s'];
    return ['payments' => $pay, 'open_bills' => $unpaid, 'collected_month' => $collected];
}

function file_bill_proof(array $p): never
{
    require_staff();
    $row = q1('SELECT proof_file FROM rider_bill_payments WHERE id = ?', [(int)$p['id']]);
    if (!$row) fail(404, 'Not found');
    send_upload($row['proof_file']);
}

function admin_bill_payment_review(array $p): array
{
    $s = require_staff();
    $pay = q1('SELECT * FROM rider_bill_payments WHERE id = ?', [(int)$p['id']]);
    if (!$pay) fail(404, 'Payment not found.');
    if ($pay['status'] !== 'pending') fail(409, 'This payment was already checked.');
    $approve = (bool)in('approve');
    $note = str_in('note', 200) ?: null;
    $pdo = db();
    $pdo->beginTransaction();
    try {
        q('UPDATE rider_bill_payments SET status = ?, staff_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?', [$approve ? 'approved' : 'rejected', $note, $s['id'], now(), $pay['id']]);
        if ($approve) {
            q('UPDATE errands SET fee_status = "paid" WHERE bill_id IN (SELECT id FROM rider_bills WHERE payment_id = ?)', [$pay['id']]);
            q('UPDATE rider_bills SET status = "paid" WHERE payment_id = ?', [$pay['id']]);
        } else {
            q('UPDATE rider_bills SET status = "unpaid", payment_id = NULL WHERE payment_id = ? AND status = "submitted"', [$pay['id']]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        throw $e;
    }
    $amt = number_format((float)$pay['amount'], 2);
    notify_user((int)$pay['rider_id'], $approve ? "Bill paid ✓ PHP $amt" : 'Bill payment not accepted',
        $approve ? 'Thank you! Your Palihog bill is settled.' : 'Cafresco could not confirm your GCash payment' . ($note ? ": $note" : '.') . ' Please upload the right receipt.');
    return admin_rider_bills();
}

function admin_bill_waive(array $p): array
{
    $s = require_admin();
    $b = q1('SELECT * FROM rider_bills WHERE id = ?', [(int)$p['id']]);
    if (!$b || !in_array($b['status'], ['unpaid', 'submitted'], true)) fail(409, 'Only an open bill can be waived.');
    q('UPDATE rider_bills SET status = "waived" WHERE id = ?', [$b['id']]);
    q('UPDATE errands SET fee_status = "waived" WHERE bill_id = ?', [$b['id']]);
    notify_user((int)$b['rider_id'], 'Bill waived', 'Cafresco waived your Palihog bill for ' . date('M j', strtotime($b['bill_date'])) . '.');
    return admin_rider_bills();
}
