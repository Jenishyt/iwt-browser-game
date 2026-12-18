<?php
/* api.php - Sine Rider score server.
 *   GET  api.php?action=start  -> starts a run, returns a one-time token (stored in the PHP session)
 *   GET  api.php?action=top    -> returns the top 10 scores
 *   POST api.php (JSON)        -> {name, score, dist, coins, token} validates and saves a score
 * Scores live in data/scores.json (no database setup needed, works on any free PHP host). */

session_start();
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

define('DATA_DIR', __DIR__ . '/data');
define('DB_FILE', DATA_DIR . '/scores.json');
define('KEEP', 100);          // scores kept on the server
define('MAX_MPS', 60);        // fastest believable average speed in metres per second (game top speed is about 21)
define('MIN_SECONDS', 3);     // a run shorter than this is not accepted

function out($data, $code = 200) {
    http_response_code($code);
    echo json_encode($data);
    exit;
}

function ensure_store() {
    if (!is_dir(DATA_DIR)) { @mkdir(DATA_DIR, 0755, true); }
    $ht = DATA_DIR . '/.htaccess';
    if (!file_exists($ht)) { @file_put_contents($ht, "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n"); }
    if (!file_exists(DB_FILE)) { @file_put_contents(DB_FILE, '[]'); }
}

function top($rows, $n = 10) {
    $res = [];
    foreach (array_slice($rows, 0, $n) as $r) {
        $res[] = ['id' => $r['id'], 'name' => $r['name'], 'score' => (int)$r['score'], 'dist' => (int)$r['dist']];
    }
    return $res;
}

ensure_store();
$method = $_SERVER['REQUEST_METHOD'];
$action = isset($_GET['action']) ? $_GET['action'] : 'top';

/* ---- start a run ---- */
if ($method === 'GET' && $action === 'start') {
    $_SESSION['token'] = bin2hex(random_bytes(8));
    $_SESSION['t0'] = microtime(true);
    out(['token' => $_SESSION['token']]);
}

/* ---- read the leaderboard ---- */
if ($method === 'GET') {
    $rows = json_decode((string)@file_get_contents(DB_FILE), true);
    if (!is_array($rows)) { $rows = []; }
    out(['ok' => true, 'top' => top($rows)]);
}

/* ---- save a score ---- */
if ($method !== 'POST') { out(['ok' => false, 'error' => 'Method not allowed'], 405); }

$in = json_decode((string)file_get_contents('php://input'), true);
if (!is_array($in)) { out(['ok' => false, 'error' => 'Bad request'], 400); }

$token = isset($in['token']) ? (string)$in['token'] : '';
if ($token === '' || empty($_SESSION['token']) || !hash_equals($_SESSION['token'], $token)) {
    out(['ok' => false, 'error' => 'No active run (token missing or already used)'], 403);
}
$elapsed = microtime(true) - (float)$_SESSION['t0'];
unset($_SESSION['token']);                       // one score per run

$name = isset($in['name']) ? (string)$in['name'] : '';
$name = preg_replace('/[^A-Za-z0-9 _-]/', '', $name);
$name = trim(substr($name, 0, 12));
if ($name === '') { $name = 'Guest'; }

$score = isset($in['score']) ? (int)$in['score'] : -1;
$dist  = isset($in['dist'])  ? (int)$in['dist']  : -1;
$coins = isset($in['coins']) ? (int)$in['coins'] : -1;

if ($score < 0 || $dist < 0 || $coins < 0 || $score > 200000) { out(['ok' => false, 'error' => 'Invalid numbers'], 422); }
if ($elapsed < MIN_SECONDS)                                   { out(['ok' => false, 'error' => 'Run too short'], 422); }
if ($dist > $elapsed * MAX_MPS + 20)                          { out(['ok' => false, 'error' => 'Distance not plausible'], 422); }
if ($score > $dist + $coins * 5 + $elapsed * 40 + 100)       { out(['ok' => false, 'error' => 'Score not plausible'], 422); }

$entry = ['id' => bin2hex(random_bytes(4)), 'name' => $name, 'score' => $score, 'dist' => $dist, 'coins' => $coins, 'date' => date('Y-m-d H:i')];

$fp = fopen(DB_FILE, 'c+');
if (!$fp) { out(['ok' => false, 'error' => 'Server storage error'], 500); }
flock($fp, LOCK_EX);
$rows = json_decode((string)stream_get_contents($fp), true);
if (!is_array($rows)) { $rows = []; }
$rows[] = $entry;
usort($rows, function ($a, $b) { return $b['score'] <=> $a['score']; });
$rows = array_slice($rows, 0, KEEP);
ftruncate($fp, 0); rewind($fp);
fwrite($fp, json_encode($rows));
fflush($fp); flock($fp, LOCK_UN); fclose($fp);

$rank = 0;
foreach ($rows as $i => $r) { if ($r['id'] === $entry['id']) { $rank = $i + 1; break; } }
out(['ok' => true, 'id' => $entry['id'], 'rank' => $rank ?: count($rows) + 1, 'total' => count($rows), 'top' => top($rows)]);
