<?php
declare(strict_types=1);

/*
 * Cup stamp card. Every drink (cup) in a completed online order earns one stamp.
 * Rewards unlock at milestones on a card (default 5th cup PHP 40 off, 10th PHP 50 off, 15th PHP 50 off, 20th free),
 * then the card starts over. A reward takes a peso amount off one cup in a later order (or makes it free).
 */

function stamps_mode(): bool
{
    return setting('loyalty_mode', 'stamps') !== 'points';
}

/**
 * Milestone ladder from the "stamp_rewards" setting, e.g. "5:40,10:50,15:50,20:free".
 * Each value is pesos off one cup, or "free". Returns [cup number => pesos, 0 meaning a free cup].
 */
function stamp_ladder(): array
{
    $ladder = [];
    foreach (explode(',', (string)setting('stamp_rewards', '5:40,10:50,15:50,20:free')) as $part) {
        if (!preg_match('/^\s*(\d+)\s*:\s*(free|\d+)\s*$/i', $part, $m)) continue;
        $at = (int)$m[1];
        $amt = strtolower($m[2]) === 'free' ? 0 : (int)$m[2];
        if ($at >= 1 && $at <= 100 && ($amt === 0 || ($amt >= 1 && $amt <= 1000))) $ladder[$at] = $amt;
    }
    if (!$ladder) $ladder = [5 => 40, 10 => 50, 15 => 50, 20 => 0];
    ksort($ladder);
    return $ladder;
}

function stamp_card_size(): int
{
    return (int)max(array_keys(stamp_ladder()));
}

/** Rewards are stored as amount (pesos off one cup) with percent = 100 meaning a free cup. */
function reward_label(int $pct, ?float $amount = null): string
{
    if ($pct >= 100) return 'Free cup';
    if ($amount !== null) return '₱' . rtrim(rtrim(number_format($amount, 2, '.', ''), '0'), '.') . ' off a cup';
    return $pct . '% off a cup';
}

function reward_short(int $pct, ?float $amount = null): string
{
    if ($pct >= 100) return 'FREE';
    if ($amount !== null) return '₱' . rtrim(rtrim(number_format($amount, 2, '.', ''), '0'), '.');
    return $pct . '%';
}

function reward_row_label(array $r): string
{
    return reward_label((int)$r['percent'], $r['amount'] !== null ? (float)$r['amount'] : null);
}

function ordinal(int $n): string
{
    $s = ['th', 'st', 'nd', 'rd'];
    $v = $n % 100;
    return $n . ($s[($v - 20) % 10] ?? $s[$v] ?? $s[0]);
}

/** True when a cart line / order item is a drink that earns a stamp. */
function is_cup(?string $drinkType, ?string $variantName): bool
{
    return $drinkType !== null || ($variantName !== null && preg_match('/\b(hot|iced|\d+\s*oz)\b/i', $variantName));
}

function order_cups(int $orderId): int
{
    $rows = qall('SELECT oi.qty, oi.variant_name, p.drink_type FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id WHERE oi.order_id = ?', [$orderId]);
    $n = 0;
    foreach ($rows as $r) if (is_cup($r['drink_type'], $r['variant_name'])) $n += (int)$r['qty'];
    return $n;
}

/** Add stamps to a customer and unlock any rewards they pass. Returns the new rewards. */
function add_stamps(int $userId, int $cups, ?int $orderId): array
{
    if ($cups <= 0) return [];
    $before = (int)q1('SELECT stamps FROM users WHERE id = ? FOR UPDATE', [$userId])['stamps'];
    $after = $before + $cups;
    q('UPDATE users SET stamps = ? WHERE id = ?', [$after, $userId]);
    $ladder = stamp_ladder();
    $size = stamp_card_size();
    $new = [];
    for ($k = $before + 1; $k <= $after; $k++) {
        $pos = (($k - 1) % $size) + 1;
        if (!isset($ladder[$pos])) continue;
        $free = $ladder[$pos] === 0;
        $amt = $free ? null : (float)$ladder[$pos];
        q('INSERT INTO loyalty_rewards (user_id, milestone, percent, amount, stamp_no, earned_order_id) VALUES (?, ?, ?, ?, ?, ?)', [$userId, $pos, $free ? 100 : 0, $amt, $k, $orderId]);
        $new[] = ['milestone' => $pos, 'free' => $free, 'amount' => $amt, 'label' => reward_label($free ? 100 : 0, $amt)];
    }
    return $new;
}

function rewards_available(int $userId): array
{
    $rows = qall('SELECT id, milestone, percent, amount, created_at FROM loyalty_rewards WHERE user_id = ? AND status = "available" ORDER BY percent DESC, amount DESC, id', [$userId]);
    return array_map(fn($r) => [
        'id' => (int)$r['id'], 'milestone' => (int)$r['milestone'], 'free' => (int)$r['percent'] >= 100,
        'label' => reward_row_label($r), 'short' => reward_short((int)$r['percent'], $r['amount'] !== null ? (float)$r['amount'] : null),
        'earned_on' => ordinal((int)$r['milestone']) . ' cup', 'created_at' => $r['created_at'],
    ], $rows);
}

/** Card summary for the customer app. */
function loyalty_summary(array $u): array
{
    $ladder = stamp_ladder();
    $size = stamp_card_size();
    $total = (int)($u['stamps'] ?? 0);
    $onCard = $total % $size;
    $next = null;
    $lab = fn($v) => $v === 0 ? reward_label(100) : reward_label(0, (float)$v);
    $short = fn($v) => $v === 0 ? reward_short(100) : reward_short(0, (float)$v);
    foreach ($ladder as $at => $v) if ($at > $onCard) { $next = ['at' => $at, 'cups_left' => $at - $onCard, 'label' => $lab($v)]; break; }
    return [
        'enabled' => stamps_mode(),
        'card_size' => $size,
        'on_card' => $onCard,
        'total_cups' => $total,
        'cards_completed' => intdiv($total, $size),
        'ladder' => array_map(fn($at, $v) => ['at' => $at, 'free' => $v === 0, 'label' => $lab($v), 'short' => $short($v)], array_keys($ladder), $ladder),
        'next' => $next,
        'rewards' => rewards_available((int)$u['id']),
    ];
}

function loyalty_get(): array
{
    $u = require_user();
    $hist = qall('SELECT r.percent, r.amount, r.milestone, r.status, r.created_at, r.used_at, o.code AS used_on FROM loyalty_rewards r LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 20', [$u['id']]);
    foreach ($hist as &$h) { $h['label'] = reward_row_label($h); unset($h['percent'], $h['amount']); }
    return ['card' => loyalty_summary($u), 'history' => $hist];
}

/**
 * Value of a reward on a priced cart: pesos off the priciest cup, or that cup free (size + add-ons, one cup only).
 * Returns [reward row, value, cup name] or fails with a friendly message.
 */
function reward_apply(int $rewardId, array $u, array $lines): array
{
    $r = q1('SELECT * FROM loyalty_rewards WHERE id = ? AND user_id = ? AND status = "available"', [$rewardId, $u['id']]);
    if (!$r) fail(422, 'This reward is no longer available.');
    $best = null;
    foreach ($lines as $l) if (!empty($l['is_cup']) && (!$best || $l['unit_price'] > $best['unit_price'])) $best = $l;
    if (!$best) fail(422, 'Add a drink to your order to use your cup reward.');
    $unit = (float)$best['unit_price'];
    if ((int)$r['percent'] >= 100) $value = $unit;
    elseif ($r['amount'] !== null) $value = min((float)$r['amount'], $unit);
    else $value = $unit * ((int)$r['percent'] / 100);
    $value = money($value);
    return ['reward' => $r, 'value' => $value, 'cup' => $best['name'] . ($best['variant_name'] ? ' · ' . $best['variant_name'] : '')];
}
