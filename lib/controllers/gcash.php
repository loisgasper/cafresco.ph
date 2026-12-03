<?php
declare(strict_types=1);

/*
 * GCash QR Ph codes (EMVCo merchant-presented QR). We store the text inside the café's and each rider's
 * own GCash QR, and the browser rebuilds it with the exact amount filled in (tag 54). No gateway involved.
 */

function emv_crc(string $s): string
{
    $crc = 0xFFFF;
    for ($i = 0, $n = strlen($s); $i < $n; $i++) {
        $crc ^= ord($s[$i]) << 8;
        for ($b = 0; $b < 8; $b++) $crc = ($crc & 0x8000) ? (($crc << 1) ^ 0x1021) & 0xFFFF : ($crc << 1) & 0xFFFF;
    }
    return sprintf('%04X', $crc);
}

/** Top-level tag => value map, or null when the text is not a well-formed EMV QR. */
function emv_parse(string $s): ?array
{
    $out = [];
    $i = 0; $n = strlen($s);
    while ($i < $n) {
        if ($i + 4 > $n) return null;
        $tag = substr($s, $i, 2); $len = substr($s, $i + 2, 2);
        if (!ctype_digit($tag) || !ctype_digit($len)) return null;
        $len = (int)$len;
        if ($i + 4 + $len > $n) return null;
        $out[$tag] = substr($s, $i + 4, $len);
        $i += 4 + $len;
    }
    return $out;
}

/** Clean and check a QR payload. Returns it, '' for empty, or fails with a friendly message. */
function gcash_payload_in(string $v): string
{
    $v = trim($v);
    if ($v === '') return '';
    $bad = 'That QR code is not a GCash / QR Ph payment code. Upload the QR from GCash (Profile > My QR code, or "Receive money").';
    if (strlen($v) > 512 || !preg_match('/^[\x20-\x7e]+$/', $v) || !str_starts_with($v, '000201')) fail(422, $bad);
    $t = emv_parse($v);
    if (!$t || !isset($t['63']) || substr($v, -8, 4) !== '6304') fail(422, $bad);
    if (strtoupper($t['63']) !== emv_crc(substr($v, 0, -4))) fail(422, 'That QR code could not be read correctly. Try a clearer screenshot of it.');
    if (($t['53'] ?? '608') !== '608') fail(422, 'That QR code is not for Philippine pesos.');
    return $v;
}

function emv_name(?string $payload): ?string
{
    if (!$payload) return null;
    $t = emv_parse($payload);
    return $t['59'] ?? null;
}

/** Rider saves (or replaces) their own GCash QR. */
function rider_gcash_save(): array
{
    $u = require_role('rider');
    $v = gcash_payload_in((string)in('gcash_qr', ''));
    if ($v === '') fail(422, 'Upload your GCash QR code. Customers pay your delivery fee with it.');
    q('UPDATE rider_profiles SET gcash_qr = ? WHERE user_id = ?', [$v, $u['id']]);
    return ['user' => user_public(q1('SELECT * FROM users WHERE id = ?', [$u['id']]))];
}
