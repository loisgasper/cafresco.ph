#!/usr/bin/env bash
# Palihog Riders + daily rider bill smoke test. Run after tests/smoke.sh against the same local server and database.
set -euo pipefail
B=${BASE:-http://127.0.0.1:8080/api}
T=$(mktemp -d)
MAILLOG=${MAILLOG:-.dev/uploads/mail.log}
# Runs SQL in Manila time, like the app does.
DB() { shift; ${MYSQL:-mysql -h127.0.0.1 -ucf -pcfpass cafresco} -e "SET time_zone = '+08:00'; $1"; }
req() { local jar=$1 m=$2 p=$3; shift 3; curl -s -b "$T/$jar" -c "$T/$jar" -X "$m" -H 'X-Requested-With: cafresco' "$@" "$B/$p"; }
post() { local jar=$1 p=$2 d=$3; req "$jar" POST "$p" -H 'Content-Type: application/json' -d "$d"; }
get() { req "$1" GET "$2"; }
j() { php -r '$d=json_decode(stream_get_contents(STDIN),true); $v=$d; foreach(explode(".",$argv[1]) as $k){ $v=$v[$k]??null; } if(isset($d["error"])) { fwrite(STDERR,"API error: ".$d["error"]."\n"); exit(1);} echo is_array($v)?json_encode($v):$v;' "$1"; }
ok() { echo "✓ $*"; }
U=$(printf %05d $((RANDOM % 100000)))
GQ='00020101021127830012com.p2pqrpay0111GXCHPHM2XXX02089996440303152170200000006560417DWQM4TK3JDNWJ1V4B5204601653036085802PH5908Cafresco6009ZONE 12-A610412346304F8E7'

post admin auth/login '{"login":"admin@cafresco.test","password":"adminpass1"}' >/dev/null
post admin admin/settings '{"palihog_open":"0","palihog_fee":"0"}' >/dev/null
[ -z "$(get anon config | j palihog_open)" ] && ok "Palihog is off until turned on"
post admin admin/settings '{"palihog_open":"1"}' >/dev/null
get anon config | j palihog_fee | grep -qx 0 && ok "free for riders when the fee is 0"
post admin admin/settings '{"palihog_fee":"2"}' >/dev/null
CO=$(post admin admin/rider-companies "{\"name\":\"Palihog Co $U\",\"base_rate\":\"40\",\"active\":true}" | php -r '$d=json_decode(stream_get_contents(STDIN),true); foreach($d["companies"] as $c) if(str_contains($c["name"],"'$U'")) echo $c["id"];')
post rider rider/register "{\"company_id\":$CO,\"name\":\"Jun $U\",\"email\":\"jun$U@test.ph\",\"mobile\":\"0920${U}00\",\"password\":\"secret123\",\"gcash_qr\":\"$GQ\"}" >/dev/null
RID=$(get rider auth/me | j user.id); post admin "admin/riders/$RID" '{"approval":"approved"}' >/dev/null; post rider rider/online '{"online":true}' >/dev/null
ok "rider $RID ready"

post cust auth/register "{\"name\":\"Bea $U\",\"email\":\"bea$U@test.ph\",\"mobile\":\"0921${U}00\",\"password\":\"secret123\",\"facebook_url\":\"https://facebook.com/bea$U\"}" >/dev/null
TOKEN=$(grep -o 'verify-email/[a-f0-9]*' "$MAILLOG" | tail -1 | cut -d/ -f2); post cust auth/verify-email "{\"token\":\"$TOKEN\"}" >/dev/null
BOOK='"kind":"padala","details":"1 box of documents","pickup_address":"12 Mabini St, Brgy 3, Lucena","pickup_lat":13.9373,"pickup_lng":121.6170,"dropoff_address":"45 Quezon Ave, Brgy 7, Lucena","dropoff_lat":13.9420,"dropoff_lng":121.6230,"recipient_name":"Lito","recipient_mobile":"09181234567","pay_when":"dropoff"'
post cust errands "{\"kind\":\"padala\",\"details\":\"docs\",\"pickup_address\":\"12 Mabini St, Lucena\",\"dropoff_address\":\"45 Quezon Ave, Lucena\",\"recipient_name\":\"Lito\",\"recipient_mobile\":\"09181234567\"}" | grep -q 'Pin both' && ok "map pins required"
post cust errands "{${BOOK/\"recipient_mobile\":\"09181234567\"/\"recipient_mobile\":\"123\"}}" | grep -q "receiver's mobile" && ok "receiver mobile required"
EID=$(post cust errands "{$BOOK}" | j errand.id); ok "booking $EID created"
get rider rider/jobs | j errands_available | grep -q "\"id\":$EID" && ok "rider sees Palihog job"
get rider rider/jobs | j errands_available | grep -q '"recipient_mobile":null' && ok "receiver number hidden before acceptance"
post rider "rider/errands/$EID/accept" '{"fee":20}' | grep -q 'starting rate' && ok "company starting rate applies"
post rider "rider/errands/$EID/accept" '{"fee":70}' | j errands_mine | grep -q '"quote_status":"pending"' && ok "rider sent ₱70"
[ -z "$(get cust errands/$EID | j errand.rider.mobile)" ] && ok "rider number hidden before acceptance"
post cust "errands/$EID/quote" '{"accept":true}' | j errand.status | grep -q assigned && ok "customer accepted, assigned"
get cust errands/$EID | grep -q 'p2pqrpay' && ok "customer gets rider GCash QR"
CODE=$(get cust errands/$EID | j errand.drop_code); ok "drop-off code $CODE"
post rider rider/location '{"lat":13.9380,"lng":121.6180}' | j ok >/dev/null
get cust errands/$EID | j errand.rider_loc.lat | grep -q 13.938 && ok "customer sees live rider location"
post rider "rider/errands/$EID/deliver" "{\"code\":\"$CODE\"}" | grep -q 'picked up first' && ok "deliver needs pickup first"
post rider "rider/errands/$EID/pickup" '{}' | j errands_mine | grep -q picked_up && ok "picked up"
post rider "rider/errands/$EID/deliver" '{"code":"0000"}' | grep -q 'not right' && [ "$CODE" != "0000" ] && ok "wrong code refused"
post rider "rider/errands/$EID/deliver" "{\"code\":\"$CODE\"}" >/dev/null
get cust errands/$EID | j errand.status | grep -q completed && ok "completed with drop-off code"
get rider rider/jobs | j bill.today_amount | grep -qx 2 && ok "₱2 added to today's running bill"

# customer picks a preferred rider
post rider2 rider/register "{\"company_id\":$CO,\"name\":\"Mila $U Reyes\",\"email\":\"mila$U@test.ph\",\"mobile\":\"0922${U}00\",\"password\":\"secret123\",\"gcash_qr\":\"$GQ\"}" >/dev/null
R2=$(get rider2 auth/me | j user.id); post admin "admin/riders/$R2" '{"approval":"approved"}' >/dev/null; post rider2 rider/online '{"online":true}' >/dev/null
get rider2 rider/jobs >/dev/null
get anon "errands/riders?lat=13.9373&lng=121.6170" | j riders | grep -q "Mila" && ok "available riders listed with company, short name"
get anon "errands/riders" | j groups | grep -q "Palihog Co $U" && ok "riders grouped by company"
EP=$(post cust errands "{$BOOK,\"rider_id\":$R2}" | j errand.id)
get cust errands/$EP | j errand.preferred.name | grep -q "Mila" && ok "booking waits for the chosen rider"
get rider rider/jobs | j errands_available | grep -vq "\"id\":$EP," && ok "other riders don't see it yet"
get rider2 rider/jobs | j errands_available | grep -q '"chosen":true' && ok "chosen rider sees it marked as chosen"
post rider "rider/errands/$EP/accept" '{"fee":60}' | grep -q 'already took' && ok "other rider cannot grab it"
post rider2 "rider/errands/$EP/pass" '{}' >/dev/null
get rider rider/jobs | j errands_available | grep -q "\"id\":$EP," && ok "after pass, all riders see it"
get rider2 rider/jobs | j errands_available | grep -vq "\"id\":$EP," && ok "rider who passed no longer sees it"
DB -e "DELETE FROM rate_limits" 2>/dev/null
EP2=$(post cust errands "{$BOOK,\"rider_id\":$R2}" | j errand.id)
[ -z "$(post cust "errands/$EP2/open" '{}' | j errand.preferred)" ] && ok "customer can ask all riders now"
post cust "errands/$EP/cancel" '{}' >/dev/null; post cust "errands/$EP2/cancel" '{}' >/dev/null

DB -e "DELETE FROM rate_limits" 2>/dev/null
# second trip, confirmed by the customer instead of a code
E2=$(post cust errands "{$BOOK}" | j errand.id)
post rider "rider/errands/$E2/accept" '{"fee":60}' >/dev/null; post cust "errands/$E2/quote" '{"accept":true}' >/dev/null
post rider "rider/errands/$E2/pickup" '{}' >/dev/null; post rider "rider/errands/$E2/deliver" '{"code":""}' >/dev/null
get cust errands/$E2 | j errand.status | grep -q delivered && ok "delivered, waiting for customer"
post cust "errands/$E2/confirm" '{}' | j errand.status | grep -q completed && ok "customer confirmed receipt"
# cancelled booking adds nothing
E3=$(post cust errands "{$BOOK}" | j errand.id); post cust "errands/$E3/cancel" '{}' | j errand.status | grep -q cancelled && ok "customer cancelled"

# close the day: pretend both trips were yesterday
DB -e "UPDATE errands SET completed_at = NOW() - INTERVAL 1 DAY WHERE rider_id = $RID AND status = 'completed'" 2>/dev/null
get rider rider/bill >/dev/null
DB -e "UPDATE rider_bills SET due_at = NOW() + INTERVAL 3 HOUR WHERE rider_id = $RID" 2>/dev/null
BILL=$(get rider rider/bill); echo "$BILL" | j bill.due_amount | grep -qx 4 && ok "yesterday's bill is ₱4"
[ -z "$(echo "$BILL" | j bill.locked)" ] && ok "not locked before the due time"
DB -e "UPDATE rider_bills SET due_at = NOW() - INTERVAL 1 HOUR WHERE rider_id = $RID" 2>/dev/null
get rider rider/bill | j bill.locked | grep -q 1 && ok "overdue bill locks the rider"
E4=$(post cust errands "{$BOOK}" | j errand.id)
post rider "rider/errands/$E4/accept" '{"fee":60}' | grep -q 'overdue' && ok "locked rider cannot send rates"
php -r '$i=imagecreatetruecolor(40,40); imagesetpixel($i, 1, 1, random_int(1, 0xffffff)); imagepng($i,"'$T'/a.png"); imagesetpixel($i, 3, 3, random_int(1, 0xffffff)); imagepng($i,"'$T'/b.png");'
req rider POST rider/bill/pay -F "proof=@$T/a.png" | j bill.pending.amount | grep -qx 4 && ok "rider uploaded ₱4 receipt"
[ -z "$(get rider rider/bill | j bill.locked)" ] && ok "unlocked while staff checks"
PAY=$(get admin admin/rider-bills | php -r '$d=json_decode(stream_get_contents(STDIN),true); foreach($d["payments"] as $p) if($p["rider_id"]=='$RID' && $p["status"]=="pending") { echo $p["id"]; break; }')
[ "$(req admin GET files/bill-proof/$PAY -o /dev/null -w '%{http_code}')" = 200 ] && ok "staff can view the receipt"
[ "$(req rider GET files/bill-proof/$PAY -o /dev/null -w '%{http_code}')" = 403 ] && ok "riders cannot open receipts"
post admin "admin/rider-bills/payments/$PAY" '{"approve":false,"note":"No matching GCash payment"}' >/dev/null
get rider rider/bill | j bill.locked | grep -q 1 && ok "rejected receipt locks again"
get rider rider/bill | j bill.rejected_note | grep -q 'No matching' && ok "rider sees why"
req rider POST rider/bill/pay -F "proof=@$T/a.png" | grep -q 'already used' && ok "same screenshot refused"
req rider POST rider/bill/pay -F "proof=@$T/b.png" >/dev/null
PAY2=$(get admin admin/rider-bills | php -r '$d=json_decode(stream_get_contents(STDIN),true); foreach($d["payments"] as $p) if($p["rider_id"]=='$RID' && $p["status"]=="pending") { echo $p["id"]; break; }')
post admin "admin/rider-bills/payments/$PAY2" '{"approve":true}' | j collected_month >/dev/null
get rider rider/bill | j bill.due_amount | grep -qx 0 && ok "bill paid"
post rider "rider/errands/$E4/accept" '{"fee":60}' | j errands_mine | grep -q "\"id\":$E4" && ok "rider can take jobs again"
get admin admin/errands | j month.trips | grep -Eq '^[0-9]+$' && ok "admin sees Palihog totals"
post admin admin/settings '{"palihog_fee":"0","palihog_open":"0"}' >/dev/null
echo "All Palihog tests passed"
