<?php
/**
 * Super-Admin API
 * Lives at /sa/api.php — completely separate from the tenant-facing api.php.
 * Uses its own users table (super_admins) and session table (sa_sessions),
 * so a tenant-admin token can never authenticate against this endpoint.
 */
declare(strict_types=1);

$config = require __DIR__ . '/../config.php';
date_default_timezone_set($config['timezone'] ?? 'UTC');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, max-age=0');
header('X-Content-Type-Options: nosniff');

try {
    $pdo = new PDO(
        "mysql:host={$config['db_host']};dbname={$config['db_name']};charset=utf8mb4",
        $config['db_user'], $config['db_pass'],
        [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]
    );
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error'=>'Database unavailable']);
    exit;
}

function body(): array {
    $raw = file_get_contents('php://input');
    if (!$raw) return [];
    $j = json_decode($raw, true);
    return is_array($j) ? $j : [];
}
function ok($d=[])   { echo json_encode(array_merge(['ok'=>true], $d)); exit; }
function fail($c,$m) { http_response_code($c); echo json_encode(['error'=>$m]); exit; }
function uid()       { return bin2hex(random_bytes(12)); }

// ── Auto-install: super-admin tables ──────────────────────────────
$pdo->exec("CREATE TABLE IF NOT EXISTS super_admins (
    id VARCHAR(24) PRIMARY KEY,
    username VARCHAR(60) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    name VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

$pdo->exec("CREATE TABLE IF NOT EXISTS sa_sessions (
    token CHAR(64) PRIMARY KEY,
    super_admin_id VARCHAR(24) NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX(super_admin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

// ── Auth helpers ─────────────────────────────────────────────────
function sa_current(PDO $pdo): ?array {
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/Bearer\s+([a-f0-9]{64})/', $hdr, $m)) return null;
    $s = $pdo->prepare("SELECT a.id, a.username, a.name FROM sa_sessions s JOIN super_admins a ON a.id=s.super_admin_id WHERE s.token=? AND s.expires_at>NOW() LIMIT 1");
    $s->execute([$m[1]]);
    return $s->fetch() ?: null;
}
function sa_need(PDO $pdo): array {
    $u = sa_current($pdo);
    if (!$u) fail(401, 'Not signed in');
    return $u;
}

function valid_slug(string $s): bool {
    return (bool)preg_match('/^[a-z][a-z0-9_-]{1,59}$/', $s);
}
function strong_password(): string {
    $alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
    $sym = '!@#$%&*-+';
    $out = '';
    for ($i = 0; $i < 10; $i++) $out .= $alphabet[random_int(0, strlen($alphabet)-1)];
    $out .= $sym[random_int(0, strlen($sym)-1)];
    $out .= random_int(10, 99);
    return str_shuffle($out);
}

// Suggest a globally-unique username — strips trailing digits, tries 02..99
function suggest_username(PDO $pdo, string $base): string {
    $base = preg_replace('/\d+$/', '', $base);
    $base = $base ?: 'user';
    for ($i = 2; $i <= 99; $i++) {
        $candidate = $base . sprintf('%02d', $i);
        $stmt = $pdo->prepare("SELECT 1 FROM users WHERE username=? LIMIT 1");
        $stmt->execute([$candidate]);
        if (!$stmt->fetch()) return $candidate;
    }
    return $base . substr((string)time(), -4);
}

// ── Routes ────────────────────────────────────────────────────────
$action = $_GET['action'] ?? '';

try { switch ($action) {

case 'bootstrap_check': {
    // Public endpoint — tells the UI if first-time setup is needed
    $cnt = (int)$pdo->query("SELECT COUNT(*) FROM super_admins")->fetchColumn();
    ok(['needs_bootstrap' => $cnt === 0]);
}

case 'bootstrap_create': {
    // First-time super-admin creation. Self-locks once one exists.
    $cnt = (int)$pdo->query("SELECT COUNT(*) FROM super_admins")->fetchColumn();
    if ($cnt > 0) fail(403, 'Super-admin already exists');
    $b = body();
    $name = trim($b['name'] ?? '');
    $un   = trim($b['username'] ?? '');
    $pw   = (string)($b['password'] ?? '');
    if (!$name || !$un || strlen($pw) < 8) fail(400, 'Name, username, and 8+ char password required');
    if (!preg_match('/^[a-z0-9_]{3,60}$/i', $un)) fail(400, 'Username: 3-60 chars, letters/digits/_ only');
    $id = uid();
    $pdo->prepare("INSERT INTO super_admins (id, username, password_hash, name) VALUES (?,?,?,?)")
        ->execute([$id, $un, password_hash($pw, PASSWORD_DEFAULT), $name]);
    ok(['id' => $id]);
}

case 'login': {
    $b  = body();
    $un = trim($b['username'] ?? '');
    $pw = (string)($b['password'] ?? '');
    if (!$un || !$pw) fail(400, 'Username and password required');
    $s = $pdo->prepare("SELECT * FROM super_admins WHERE username=? LIMIT 1");
    $s->execute([$un]);
    $u = $s->fetch();
    if (!$u || !password_verify($pw, $u['password_hash'])) fail(401, 'Invalid credentials');
    $token = bin2hex(random_bytes(32));
    $exp   = date('Y-m-d H:i:s', time() + 60*60*24*30);
    $pdo->prepare("INSERT INTO sa_sessions (token, super_admin_id, expires_at) VALUES (?,?,?)")
        ->execute([$token, $u['id'], $exp]);
    unset($u['password_hash']);
    ok(['token' => $token, 'me' => ['id'=>$u['id'], 'username'=>$u['username'], 'name'=>$u['name']]]);
}

case 'logout': {
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/Bearer\s+([a-f0-9]{64})/', $hdr, $m)) {
        $pdo->prepare("DELETE FROM sa_sessions WHERE token=?")->execute([$m[1]]);
    }
    ok();
}

case 'me': {
    $me = sa_need($pdo);
    ok(['me' => $me]);
}

case 'change_password': {
    $me = sa_need($pdo);
    $b  = body();
    $old = (string)($b['old_password'] ?? '');
    $new = (string)($b['new_password'] ?? '');
    if (strlen($new) < 8) fail(400, 'New password must be at least 8 characters');
    $row = $pdo->prepare("SELECT password_hash FROM super_admins WHERE id=?");
    $row->execute([$me['id']]); $row = $row->fetch();
    if (!$row || !password_verify($old, $row['password_hash'])) fail(401, 'Current password wrong');
    $pdo->prepare("UPDATE super_admins SET password_hash=? WHERE id=?")
        ->execute([password_hash($new, PASSWORD_DEFAULT), $me['id']]);
    // Invalidate all other sessions for this super-admin
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/Bearer\s+([a-f0-9]{64})/', $hdr, $m)) {
        $pdo->prepare("DELETE FROM sa_sessions WHERE super_admin_id=? AND token!=?")->execute([$me['id'], $m[1]]);
    }
    ok();
}

// ─── Tenants ────────────────────────────────────────────────────
case 'tenants.list': {
    sa_need($pdo);
    $rows = $pdo->query("
        SELECT
          t.id, t.slug, t.name, t.owner_name, t.owner_phone, t.status, t.notes, t.created_at,
          (SELECT COUNT(*) FROM customers WHERE tenant_id=t.id AND active=1) AS customer_count,
          (SELECT COUNT(*) FROM users WHERE tenant_id=t.id AND role='employee' AND active=1) AS employee_count,
          (SELECT MAX(created_at) FROM payments WHERE tenant_id=t.id) AS last_payment_at,
          (SELECT COALESCE(SUM(amount),0) FROM payments
             WHERE tenant_id=t.id AND status='verified'
               AND DATE_FORMAT(pay_date,'%Y-%m')=DATE_FORMAT(CURDATE(),'%Y-%m')
          ) AS revenue_this_month,
          (SELECT username FROM users WHERE tenant_id=t.id AND role='admin' ORDER BY created_at LIMIT 1) AS admin_username
        FROM tenants t
        ORDER BY t.created_at DESC
    ")->fetchAll();
    ok(['tenants' => $rows]);
}

case 'tenants.create': {
    sa_need($pdo);
    $b = body();
    $name      = trim($b['name'] ?? '');
    $slug      = strtolower(trim($b['slug'] ?? ''));
    $owner     = trim($b['owner_name'] ?? '');
    $ownerPh   = trim($b['owner_phone'] ?? '');
    $notes     = trim($b['notes'] ?? '');
    $adminName = trim($b['admin_name'] ?? $owner);
    $adminUser = trim($b['admin_username'] ?? '');
    $adminPass = (string)($b['admin_password'] ?? '');
    if (!$name)              fail(400, 'Business name required');
    if (!valid_slug($slug))  fail(400, 'Slug must be lowercase, start with a letter, 2-60 chars (a-z, 0-9, _, -)');
    if (!$adminUser)         fail(400, 'Admin username required');
    if (!preg_match('/^[a-z0-9_]{3,50}$/i', $adminUser)) fail(400, 'Admin username: 3-50 chars, letters/digits/_ only');
    if (strlen($adminPass) < 6) fail(400, 'Admin password must be at least 6 characters');
    if (!$adminName)         $adminName = 'Admin';

    // Slug must be unique
    $st = $pdo->prepare("SELECT 1 FROM tenants WHERE slug=? LIMIT 1");
    $st->execute([$slug]);
    if ($st->fetch()) fail(400, 'Slug already taken');

    // Username must be globally unique (with suggestion if not)
    $st = $pdo->prepare("SELECT 1 FROM users WHERE username=? LIMIT 1");
    $st->execute([$adminUser]);
    if ($st->fetch()) {
        ok(['error'=>'Admin username already taken','username_taken'=>true,'suggestion'=>suggest_username($pdo, $adminUser)]);
    }

    $tid = 't_' . substr(bin2hex(random_bytes(8)), 0, 12);
    $aid = uid();
    $pdo->beginTransaction();
    try {
        $pdo->prepare("INSERT INTO tenants (id, slug, name, owner_name, owner_phone, status, notes) VALUES (?,?,?,?,?,'active',?)")
            ->execute([$tid, $slug, $name, $owner ?: null, $ownerPh ?: null, $notes ?: null]);
        $pdo->prepare("INSERT INTO users (id, tenant_id, name, username, password_hash, role, phone) VALUES (?,?,?,?,?,?,?)")
            ->execute([$aid, $tid, $adminName, $adminUser, password_hash($adminPass, PASSWORD_DEFAULT), 'admin', $ownerPh ?: null]);
        // Seed tenant's business_name from the tenant name
        $pdo->prepare("INSERT INTO _meta (tenant_id, k, v) VALUES (?, 'business_name', ?)")
            ->execute([$tid, $name]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500, 'Create failed: ' . $e->getMessage());
    }
    ok([
        'tenant' => ['id'=>$tid, 'slug'=>$slug, 'name'=>$name],
        'admin'  => ['id'=>$aid, 'username'=>$adminUser, 'password'=>$adminPass],
    ]);
}

case 'tenants.update': {
    sa_need($pdo);
    $b  = body();
    $id = (string)($b['id'] ?? '');
    if (!$id) fail(400, 'id required');
    $cur = $pdo->prepare("SELECT * FROM tenants WHERE id=?");
    $cur->execute([$id]); $cur = $cur->fetch();
    if (!$cur) fail(404, 'Tenant not found');
    $name    = trim($b['name'] ?? $cur['name']);
    $owner   = trim($b['owner_name'] ?? ($cur['owner_name']??''));
    $ownerPh = trim($b['owner_phone'] ?? ($cur['owner_phone']??''));
    $notes   = trim($b['notes'] ?? ($cur['notes']??''));
    $pdo->prepare("UPDATE tenants SET name=?, owner_name=?, owner_phone=?, notes=? WHERE id=?")
        ->execute([$name, $owner ?: null, $ownerPh ?: null, $notes ?: null, $id]);
    ok();
}

case 'tenants.set_status': {
    sa_need($pdo);
    $b = body();
    $id     = (string)($b['id'] ?? '');
    $status = (string)($b['status'] ?? '');
    if (!$id) fail(400, 'id required');
    if (!in_array($status, ['active','suspended','trial'], true)) fail(400, 'invalid status');
    $pdo->prepare("UPDATE tenants SET status=? WHERE id=?")->execute([$status, $id]);
    // If suspending, kill all active sessions for this tenant's users so they're logged out immediately
    if ($status === 'suspended') {
        $pdo->prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tenant_id=?)")
            ->execute([$id]);
    }
    ok();
}

case 'tenants.reset_admin_password': {
    sa_need($pdo);
    $b  = body();
    $id = (string)($b['id'] ?? '');
    if (!$id) fail(400, 'id required');
    $newPass = (string)($b['password'] ?? '');
    if ($newPass === '') $newPass = strong_password();
    if (strlen($newPass) < 6) fail(400, 'Password must be at least 6 characters');
    // Reset the FIRST admin user of this tenant
    $admin = $pdo->prepare("SELECT id, username FROM users WHERE tenant_id=? AND role='admin' ORDER BY created_at LIMIT 1");
    $admin->execute([$id]); $admin = $admin->fetch();
    if (!$admin) fail(404, 'No admin user for this tenant');
    $pdo->prepare("UPDATE users SET password_hash=? WHERE id=?")
        ->execute([password_hash($newPass, PASSWORD_DEFAULT), $admin['id']]);
    // Drop their sessions — force re-login with new password
    $pdo->prepare("DELETE FROM sessions WHERE user_id=?")->execute([$admin['id']]);
    ok(['username' => $admin['username'], 'password' => $newPass]);
}

case 'tenants.delete': {
    sa_need($pdo);
    $b  = body();
    $id     = (string)($b['id'] ?? '');
    $confirm= (string)($b['confirm_slug'] ?? '');
    if (!$id) fail(400, 'id required');
    $cur = $pdo->prepare("SELECT slug FROM tenants WHERE id=?");
    $cur->execute([$id]); $cur = $cur->fetch();
    if (!$cur) fail(404, 'Tenant not found');
    if ($confirm !== $cur['slug']) fail(400, 'Slug confirmation does not match');
    // Hard delete everything tenant-scoped, then the users + sessions, then the tenant.
    $pdo->beginTransaction();
    try {
        // Sessions for tenant users
        $pdo->prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE tenant_id=?)")->execute([$id]);
        // Per-customer cascading data
        $tables = ['customer_badges','payments','reminders','installations','attendance','ledger','customer_groups','_meta','customers','users'];
        foreach ($tables as $t) {
            try { $pdo->prepare("DELETE FROM `$t` WHERE tenant_id=?")->execute([$id]); } catch (Exception $e) {}
        }
        $pdo->prepare("DELETE FROM tenants WHERE id=?")->execute([$id]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500, 'Delete failed: ' . $e->getMessage());
    }
    ok();
}

case 'username.check': {
    sa_need($pdo);
    $u = trim($_GET['username'] ?? '');
    if (!$u) fail(400, 'username required');
    $st = $pdo->prepare("SELECT 1 FROM users WHERE username=? LIMIT 1");
    $st->execute([$u]);
    $taken = (bool)$st->fetch();
    ok(['username'=>$u, 'taken'=>$taken, 'suggestion'=>$taken?suggest_username($pdo,$u):$u]);
}

case 'slug.check': {
    sa_need($pdo);
    $s = strtolower(trim($_GET['slug'] ?? ''));
    if (!$s) fail(400, 'slug required');
    if (!valid_slug($s)) ok(['slug'=>$s, 'valid'=>false, 'taken'=>false]);
    $st = $pdo->prepare("SELECT 1 FROM tenants WHERE slug=? LIMIT 1");
    $st->execute([$s]);
    ok(['slug'=>$s, 'valid'=>true, 'taken'=>(bool)$st->fetch()]);
}

case 'gen_password': {
    sa_need($pdo);
    ok(['password' => strong_password()]);
}

case 'stats': {
    sa_need($pdo);
    $stats = [
        'tenants_total'      => (int)$pdo->query("SELECT COUNT(*) FROM tenants")->fetchColumn(),
        'tenants_active'     => (int)$pdo->query("SELECT COUNT(*) FROM tenants WHERE status='active'")->fetchColumn(),
        'tenants_suspended'  => (int)$pdo->query("SELECT COUNT(*) FROM tenants WHERE status='suspended'")->fetchColumn(),
        'customers_total'    => (int)$pdo->query("SELECT COUNT(*) FROM customers WHERE active=1")->fetchColumn(),
        'employees_total'    => (int)$pdo->query("SELECT COUNT(*) FROM users WHERE role='employee' AND active=1")->fetchColumn(),
        'revenue_this_month' => (float)$pdo->query("SELECT COALESCE(SUM(amount),0) FROM payments WHERE status='verified' AND DATE_FORMAT(pay_date,'%Y-%m')=DATE_FORMAT(CURDATE(),'%Y-%m')")->fetchColumn(),
    ];
    ok(['stats' => $stats]);
}

default:
    fail(404, "Unknown action: $action");

}} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error'=>$e->getMessage()]);
}
