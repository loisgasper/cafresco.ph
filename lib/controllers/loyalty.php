<?php
declare(strict_types=1);

/*
 * Cup stamp card. Every drink (cup) in a completed online order earns one stamp.
 * Rewards unlock at milestones on a card (default 5th cup 40% off, 10th 50%, 15th 50%, 20th free),
 * then the card starts over. A reward takes a percentage off one cup in a later order.
 */

function stamps_mode(): bool
{
    return setting('loyalty_mode', 'stamps') !== 'points';
}

/** Milestone ladder from the "stamp_rewards" setting, e.g. "5:40,10:50,15:50,20:100". */
function stamp_ladder(): array
{
    $ladder = [];
    foreach (explode(',', (string)setting('stamp_rewards', '5:40,10:50,15:50,20:100')) as $part) {
        if (!preg_match('/^\s*(\d+)\s*:\s*(\d+)\s*$/', $part, $m)) continue;
        $at = (int)$m[1]; $pct = (int)$m[2];
        if ($at >= 1 && $at <= 100 && $pct >= 1 && $pct <= 100) $ladder[$at] = $pct;
    }
    if (!$ladder) $ladder = [5 => 40, 10 => 50, 15 => 50, 20 => 100];
    ksort($ladder);
    return $ladder;
}

function stamp_card_size(): int
{
    return (int)max(array_keys(stamp_ladder()));
}

function reward_label(int $pct): string
{
    return $pct >= 100 ? 'Free cup' : $pct . '% off a cup';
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
        q('INSERT INTO loyalty_rewards (user_id, milestone, percent, stamp_no, earned_order_id) VALUES (?, ?, ?, ?, ?)', [$userId, $pos, $ladder[$pos], $k, $orderId]);
        $new[] = ['milestone' => $pos, 'percent' => $ladder[$pos], 'label' => reward_label($ladder[$pos])];
    }
    return $new;
}

function rewards_available(int $userId): array
{
    $rows = qall('SELECT id, milestone, percent, created_at FROM loyalty_rewards WHERE user_id = ? AND status = "available" ORDER BY percent DESC, id', [$userId]);
    return array_map(fn($r) => [
        'id' => (int)$r['id'], 'milestone' => (int)$r['milestone'], 'percent' => (int)$r['percent'],
        'label' => reward_label((int)$r['percent']), 'earned_on' => ordinal((int)$r['milestone']) . ' cup', 'created_at' => $r['created_at'],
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
    foreach ($ladder as $at => $pct) if ($at > $onCard) { $next = ['at' => $at, 'cups_left' => $at - $onCard, 'label' => reward_label($pct)]; break; }
    return [
        'enabled' => stamps_mode(),
        'card_size' => $size,
        'on_card' => $onCard,
        'total_cups' => $total,
        'cards_completed' => intdiv($total, $size),
        'ladder' => array_map(fn($at, $pct) => ['at' => $at, 'percent' => $pct, 'label' => reward_label($pct), 'short' => $pct >= 100 ? 'FREE' : $pct . '%'], array_keys($ladder), $ladder),
        'next' => $next,
        'rewards' => rewards_available((int)$u['id']),
    ];
}

function loyalty_get(): array
{
    $u = require_user();
    $hist = qall('SELECT r.percent, r.milestone, r.status, r.created_at, r.used_at, o.code AS used_on FROM loyalty_rewards r LEFT JOIN orders o ON o.id = r.order_id
        WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 20', [$u['id']]);
    foreach ($hist as &$h) { $h['label'] = reward_label((int)$h['percent']); $h['percent'] = (int)$h['percent']; }
    return ['card' => loyalty_summary($u), 'history' => $hist];
}

/**
 * Value of a reward on a priced cart: a percentage off the priciest cup (size + add-ons, one cup only).
 * Returns [reward row, value, cup name] or fails with a friendly message.
 */
function reward_apply(int $rewardId, array $u, array $lines): array
{
    $r = q1('SELECT * FROM loyalty_rewards WHERE id = ? AND user_id = ? AND status = "available"', [$rewardId, $u['id']]);
    if (!$r) fail(422, 'This reward is no longer available.');
    $best = null;
    foreach ($lines as $l) if (!empty($l['is_cup']) && (!$best || $l['unit_price'] > $best['unit_price'])) $best = $l;
    if (!$best) fail(422, 'Add a drink to your order to use your cup reward.');
    $value = money($best['unit_price'] * ((int)$r['percent'] / 100));
    return ['reward' => $r, 'value' => $value, 'cup' => $best['name'] . ($best['variant_name'] ? ' · ' . $best['variant_name'] : '')];
}
