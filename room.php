<?php
/* room.php - Sine Rider multiplayer room server.
 *
 * Every player's browser POSTs JSON here about 10 times a second. The same request sends that
 * player's car position and returns everyone else's, so no WebSocket server is needed (plain PHP works
 * on a laptop with "php -S 0.0.0.0:8000", on XAMPP, or on free PHP hosting).
 *
 * Actions: create, join, state, start, reset, leave
 * Each room is one JSON file in data/rooms/, locked with flock while it is read and written.
 * The hills are the same formula on every device, so only x, y, angle and wheel rotation travel. */

ini_set('display_errors', '0');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

define('ROOMS', __DIR__ . '/data/rooms');
define('MAX_PLAYERS', 4);
define('COUNTDOWN', 4);        // seconds between "Start" and "GO!"
define('MAX_MPS', 40);         // fastest believable average speed, metres per second (the car tops out near 21)
define('ABSENT', 6);           // seconds without a message before a player counts as offline
define('LOBBY_DROP', 25);      // seconds without a message before a player is removed from the lobby
define('RACE_TIMEOUT', 240);   // a race is closed after this many seconds

function out($data, $code = 200) {
    http_response_code($code);
    echo json_encode($data);
    exit;
}

function clean_name($s) {
    $s = preg_replace('/[^A-Za-z0-9 _-]/', '', (string)$s);
    $s = trim(substr($s, 0, 12));
    return $s === '' ? 'Guest' : $s;
}

function new_player($id, $pid, $name) {
    return ['id' => $id, 'pid' => $pid, 'name' => $name, 'x' => null, 'y' => 0, 'a' => 0, 'wr' => 0,
            'dist' => 0, 'crashes' => 0, 'finish' => null, 'seen' => microtime(true)];
}

function find_player($room, $pid) {
    if (!is_string($pid) || $pid === '') { return -1; }
    foreach ($room['players'] as $i => $p) {
        if (hash_equals($p['pid'], $pid)) { return $i; }
    }
    return -1;
}

function fix_host(&$room) {
    $ids = array_column($room['players'], 'id');
    if ($ids && !in_array($room['host'], $ids, true)) { $room['host'] = $ids[0]; }
}

function drop_stale(&$room) {                    // only in the lobby: forget people who closed their tab
    if ($room['status'] !== 'lobby') { return; }
    $now = microtime(true);
    $room['players'] = array_values(array_filter($room['players'], function ($p) use ($now) {
        return $now - $p['seen'] <= LOBBY_DROP;
    }));
    fix_host($room);
}

function reset_players(&$room) {
    foreach ($room['players'] as &$q) {
        $q['x'] = null; $q['y'] = 0; $q['a'] = 0; $q['wr'] = 0; $q['dist'] = 0; $q['crashes'] = 0; $q['finish'] = null;
    }
    unset($q);
    $room['winner'] = null;
}

/* open a room file under an exclusive lock, run $fn on it, save it, print the result */
function with_room($code, $fn) {
    $code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', (string)$code));
    $path = ROOMS . '/' . $code . '.json';
    if (strlen($code) !== 4 || !is_file($path)) { out(['ok' => false, 'error' => 'Room not found. Check the code.'], 404); }
    $fp = fopen($path, 'c+');
    if (!$fp) { out(['ok' => false, 'error' => 'Server storage error'], 500); }
    flock($fp, LOCK_EX);
    $room = json_decode((string)stream_get_contents($fp), true);
    if (!is_array($room)) { flock($fp, LOCK_UN); fclose($fp); out(['ok' => false, 'error' => 'Room data damaged'], 500); }
    $res = $fn($room);
    ftruncate($fp, 0); rewind($fp);
    fwrite($fp, json_encode($room));
    fflush($fp); flock($fp, LOCK_UN); fclose($fp);
    out($res);
}

if (!is_dir(ROOMS)) { @mkdir(ROOMS, 0755, true); }
$ht = __DIR__ . '/data/.htaccess';
if (!file_exists($ht)) { @file_put_contents($ht, "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n"); }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') { out(['ok' => false, 'error' => 'POST only'], 405); }
$in = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($in)) { out(['ok' => false, 'error' => 'Bad request'], 400); }
$action = isset($in['action']) ? (string)$in['action'] : '';
$code   = isset($in['code'])   ? (string)$in['code']   : '';

/* ---------------------------------------------------------------- create */
if ($action === 'create') {
    foreach (glob(ROOMS . '/*.json') ?: [] as $f) {            // sweep rooms older than 2 hours
        if (@filemtime($f) < time() - 7200) { @unlink($f); }
    }
    $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';           // no O/0 or I/1 mix-ups
    for ($try = 0; $try < 30; $try++) {
        $newcode = '';
        for ($i = 0; $i < 4; $i++) { $newcode .= $alphabet[random_int(0, strlen($alphabet) - 1)]; }
        if (!file_exists(ROOMS . '/' . $newcode . '.json')) { break; }
    }
    $len = isset($in['len']) && is_numeric($in['len']) ? (int)max(100, min(1000, (int)$in['len'])) : 400;
    $pid = bin2hex(random_bytes(8));
    $room = ['code' => $newcode, 'host' => 0, 'status' => 'lobby', 'start_at' => 0, 'len' => $len, 'winner' => null,
             'players' => [new_player(0, $pid, clean_name(isset($in['name']) ? $in['name'] : ''))]];
    if (@file_put_contents(ROOMS . '/' . $newcode . '.json', json_encode($room), LOCK_EX) === false) {
        out(['ok' => false, 'error' => 'Server cannot write to the data folder'], 500);
    }
    out(['ok' => true, 'code' => $newcode, 'pid' => $pid, 'you' => 0]);
}

/* ---------------------------------------------------------------- join */
if ($action === 'join') {
    with_room($code, function (&$room) use ($in) {
        drop_stale($room);
        if ($room['status'] !== 'lobby') { return ['ok' => false, 'error' => 'That race has already started'];  }
        if (count($room['players']) >= MAX_PLAYERS) { return ['ok' => false, 'error' => 'Room is full (4 players)']; }
        $used = array_column($room['players'], 'id');
        $id = 0;
        while (in_array($id, $used, true)) { $id++; }
        $pid = bin2hex(random_bytes(8));
        $room['players'][] = new_player($id, $pid, clean_name(isset($in['name']) ? $in['name'] : ''));
        return ['ok' => true, 'code' => $room['code'], 'pid' => $pid, 'you' => $id];
    });
}

/* ---------------------------------------------------------------- everything below needs a valid player */
$pid = isset($in['pid']) ? $in['pid'] : '';

if ($action === 'state') {
    with_room($code, function (&$room) use ($in, $pid) {
        $now = microtime(true);
        $i = find_player($room, $pid);
        if ($i < 0) { return ['ok' => false, 'error' => 'You are no longer in this room']; }
        $room['players'][$i]['seen'] = $now;
        drop_stale($room);
        $i = find_player($room, $pid);
        $p =& $room['players'][$i];

        if ($room['status'] === 'racing') {
            $limits = ['x' => [0, 2000000], 'y' => [-5000, 5000], 'a' => [-60, 60], 'wr' => [-1000000, 1000000], 'dist' => [0, 2000]];
            foreach ($limits as $k => $r) {
                if (isset($in[$k]) && is_numeric($in[$k])) { $p[$k] = max($r[0], min($r[1], (float)$in[$k])); }
            }
            if (isset($in['crashes']) && is_numeric($in['crashes'])) { $p['crashes'] = (int)max(0, min(999, $in['crashes'])); }

            /* finish: accepted only if the time since the GO signal makes the distance believable */
            if (!empty($in['finish']) && $p['finish'] === null) {
                $el = $now - $room['start_at'];
                $dist = isset($in['dist']) && is_numeric($in['dist']) ? (float)$in['dist'] : 0;
                if ($el > 0 && $dist >= $room['len'] - 2 && $el * MAX_MPS >= $room['len']) {
                    $p['finish'] = round($el, 2);
                    if ($room['winner'] === null) { $room['winner'] = $p['id']; }
                }
            }

            /* close the race when every online player has finished, or after the time limit */
            $el = $now - $room['start_at'];
            $all = true;
            foreach ($room['players'] as $q) {
                if ($q['finish'] === null && ($now - $q['seen']) < ABSENT) { $all = false; }
            }
            if (($all && $el > 0) || $el > RACE_TIMEOUT) { $room['status'] = 'done'; }
        }
        unset($p);

        $pub = [];
        foreach ($room['players'] as $q) {
            $pub[] = ['id' => $q['id'], 'name' => $q['name'],
                      'x' => $q['x'] === null ? null : round($q['x'], 1), 'y' => round($q['y'], 1),
                      'a' => round($q['a'], 3), 'wr' => round($q['wr'], 2), 'dist' => round($q['dist'], 1),
                      'crashes' => $q['crashes'], 'finish' => $q['finish'], 'online' => ($now - $q['seen']) < ABSENT];
        }
        return ['ok' => true, 'now' => $now, 'code' => $room['code'], 'status' => $room['status'],
                'start_at' => $room['start_at'], 'len' => $room['len'], 'host' => $room['host'],
                'you' => $room['players'][$i]['id'], 'winner' => $room['winner'], 'players' => $pub];
    });
}

if ($action === 'start' || $action === 'reset') {
    with_room($code, function (&$room) use ($pid, $action) {
        $i = find_player($room, $pid);
        if ($i < 0) { return ['ok' => false, 'error' => 'You are no longer in this room']; }
        if ($room['players'][$i]['id'] !== $room['host']) { return ['ok' => false, 'error' => 'Only the host can do that']; }
        if ($action === 'start') {
            drop_stale($room);
            if ($room['status'] !== 'lobby') { return ['ok' => false, 'error' => 'Race already started']; }
            reset_players($room);
            $room['status'] = 'racing';
            $room['start_at'] = microtime(true) + COUNTDOWN;   // everyone counts down to the same server time
        } else {
            reset_players($room);
            $room['status'] = 'lobby';
        }
        return ['ok' => true];
    });
}

if ($action === 'leave') {
    with_room($code, function (&$room) use ($pid) {
        $i = find_player($room, $pid);
        if ($i >= 0) { array_splice($room['players'], $i, 1); fix_host($room); }
        return ['ok' => true];
    });
}

out(['ok' => false, 'error' => 'Unknown action'], 400);
