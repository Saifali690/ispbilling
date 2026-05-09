<?php
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

$config = require __DIR__ . '/config.php';
date_default_timezone_set($config['timezone']);

// ── DB ───────────────────────────────────────────────────────
try {
    $pdo = new PDO(
        "mysql:host={$config['db_host']};dbname={$config['db_name']};charset=utf8mb4",
        $config['db_user'], $config['db_pass'],
        [PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,
         PDO::ATTR_EMULATE_PREPARES=>false,
         PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]
    );
    // Force MySQL to use IST so NOW(), CURDATE(), and stored DATETIMEs match what
    // PHP's date() returns and what the user expects on screen. Without this,
    // Hostinger's MySQL runs in UTC and timestamps drift by 5h30m.
    try { $pdo->exec("SET time_zone = '+05:30'"); } catch (Exception $e) {}
} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error'=>'Database unavailable: '.$e->getMessage()]);
    exit;
}

// ── Helpers ──────────────────────────────────────────────────
function body()       { $r=json_decode(file_get_contents('php://input'),true); return is_array($r)?$r:[]; }
function ok($d=[])    { echo json_encode(array_merge(['ok'=>true],$d)); exit; }
function fail($c,$m)  { http_response_code($c); echo json_encode(['error'=>$m]); exit; }
function uid()        { return bin2hex(random_bytes(12)); }
function now_ist()    { return date('Y-m-d H:i:s'); }
function today_ist()  { return date('Y-m-d'); }

function current_user(PDO $pdo): ?array {
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (!preg_match('/Bearer\s+([a-f0-9]{64})/', $hdr, $m)) return null;
    // Join through tenant so we can validate the business is still active
    $s = $pdo->prepare("
        SELECT u.*, t.status AS tenant_status, t.name AS tenant_name, t.slug AS tenant_slug
        FROM sessions s
        JOIN users u   ON u.id = s.user_id
        LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE s.token=? AND s.expires_at>NOW() AND u.active=1
        LIMIT 1
    ");
    $s->execute([$m[1]]);
    $u = $s->fetch();
    if ($u) unset($u['password_hash']);
    return $u ?: null;
}
function need_auth(PDO $pdo): array {
    $u = current_user($pdo);
    if (!$u) fail(401, 'Not signed in');
    // Block API access for users whose tenant is suspended
    if (!empty($u['tenant_status']) && $u['tenant_status'] === 'suspended') {
        fail(403, 'Your business account has been suspended. Please contact support.');
    }
    if (empty($u['tenant_id'])) {
        // Should never happen after migration, but fail loud rather than leak across tenants
        fail(500, 'User is not associated with any business. Contact support.');
    }
    return $u;
}
function need_admin(PDO $pdo): array { $u=need_auth($pdo); if($u['role']!=='admin') fail(403,'Admin only'); return $u; }

// Helper: validate and normalise an admin-supplied next_bill_at value.
// Accepts 'YYYY-MM-DD HH:MM' or 'YYYY-MM-DD HH:MM:SS' or 'YYYY-MM-DDTHH:MM' (browser).
// Returns canonical 'YYYY-MM-DD HH:MM:SS' or '' if input is empty or invalid.
function normalize_next_bill(string $s): string {
    $s = trim($s);
    if ($s === '') return '';
    $s = str_replace('T', ' ', $s);
    if (preg_match('/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})(?::(\d{2}))?$/', $s, $m)) {
        return $m[1].' '.$m[2].':'.($m[3] ?? '00');
    }
    if (preg_match('/^(\d{4}-\d{2}-\d{2})$/', $s, $m)) return $m[1].' 00:00:00';
    return '';
}

// Helper: suggest a free username when one is taken (e.g. "ganesh" → "ganesh02")
function suggest_username(PDO $pdo, string $base): string {
    $base = preg_replace('/\d+$/', '', $base); // strip trailing digits if user typed e.g. "ganesh01"
    $base = $base ?: 'user';
    for ($i = 2; $i <= 99; $i++) {
        $candidate = $base . sprintf('%02d', $i);
        $stmt = $pdo->prepare("SELECT 1 FROM users WHERE username=? LIMIT 1");
        $stmt->execute([$candidate]);
        if (!$stmt->fetch()) return $candidate;
    }
    return $base . substr((string)time(), -4);
}

// ── Auto-install: creates all tables if missing ──────────────
function auto_install(PDO $pdo): void {
    $pdo->exec("CREATE TABLE IF NOT EXISTS users (
        id VARCHAR(24) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        username VARCHAR(50) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('admin','employee') NOT NULL DEFAULT 'employee',
        phone VARCHAR(30),
        active TINYINT(1) DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX(role)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS sessions (
        token CHAR(64) PRIMARY KEY,
        user_id VARCHAR(24) NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX(user_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS customers (
        id VARCHAR(24) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        phone VARCHAR(30) NOT NULL,
        address TEXT,
        maps_link TEXT,
        package_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        opening_balance DECIMAL(10,2) NOT NULL DEFAULT 0,
        balance DECIMAL(10,2) NOT NULL DEFAULT 0,
        last_billed_on VARCHAR(7) NULL COMMENT 'YYYY-MM of last auto-billing',
        is_recurring TINYINT(1) NOT NULL DEFAULT 1 COMMENT '1=monthly auto-bill, 0=one-time manual only',
        active TINYINT(1) DEFAULT 1,
        created_by VARCHAR(24),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX(active)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS payments (
        id VARCHAR(24) PRIMARY KEY,
        customer_id VARCHAR(24) NOT NULL,
        collector_id VARCHAR(24) NOT NULL,
        amount DECIMAL(10,2) NOT NULL,
        method ENUM('cash','upi','other') DEFAULT 'cash',
        note TEXT,
        status ENUM('pending','verified','rejected') DEFAULT 'pending',
        verified_by VARCHAR(24) NULL,
        verified_at DATETIME NULL,
        pay_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX(customer_id), INDEX(collector_id), INDEX(status), INDEX(pay_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    $pdo->exec("CREATE TABLE IF NOT EXISTS reminders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        customer_id VARCHAR(24) NOT NULL,
        employee_id VARCHAR(24) NOT NULL,
        remind_date DATE NOT NULL,
        note TEXT,
        status ENUM('pending','done') DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX(remind_date), INDEX(customer_id), INDEX(status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Meta table for billing lock
    $pdo->exec("CREATE TABLE IF NOT EXISTS _meta (
        k VARCHAR(64) PRIMARY KEY,
        v TEXT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Add columns if upgrading from older version
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN is_recurring TINYINT(1) NOT NULL DEFAULT 1 AFTER last_billed_on"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN maps_link TEXT NULL AFTER address"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN customer_group VARCHAR(100) NULL AFTER address"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN bill_start_date DATE NULL AFTER is_recurring"); } catch(Exception $e) {}
    // Authoritative recurring schedule — exact next bill moment, IST DATETIME
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN next_bill_at DATETIME NULL AFTER bill_start_date"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD INDEX idx_next_bill (next_bill_at)"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN db_power VARCHAR(50) NULL"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN mac_address VARCHAR(50) NULL"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN router_name VARCHAR(100) NULL"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE customers ADD COLUMN user_id_assigned VARCHAR(100) NULL"); } catch(Exception $e) {}

    // Attendance (per user per day)
    $pdo->exec("CREATE TABLE IF NOT EXISTS attendance (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(24) NOT NULL,
        date DATE NOT NULL,
        punch_in DATETIME NULL,
        punch_time VARCHAR(20) NULL,
        status ENUM('pending','present','absent','holiday') NOT NULL DEFAULT 'pending',
        note VARCHAR(200) NULL,
        approved_by VARCHAR(24) NULL,
        approved_at DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uk_user_date (user_id, date),
        INDEX(user_id), INDEX(date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Customer badges (admin-set tags like Today / Important / Not-Answering)
    $pdo->exec("CREATE TABLE IF NOT EXISTS customer_badges (
        id INT AUTO_INCREMENT PRIMARY KEY,
        customer_id VARCHAR(24) NOT NULL,
        badge_code VARCHAR(40) NOT NULL,
        set_by VARCHAR(24) NULL,
        set_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at DATETIME NULL,
        UNIQUE KEY uk_customer_badge (customer_id, badge_code),
        INDEX(customer_id), INDEX(expires_at), INDEX(badge_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Predefined customer groups
    $pdo->exec("CREATE TABLE IF NOT EXISTS customer_groups (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Payroll ledger (credit/debit entries per user)
    $pdo->exec("CREATE TABLE IF NOT EXISTS ledger (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id VARCHAR(24) NOT NULL,
        entry_date DATE NOT NULL,
        type ENUM('credit','debit') NOT NULL,
        amount DECIMAL(10,2) NOT NULL,
        note VARCHAR(200) NULL,
        created_by VARCHAR(24) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX(user_id), INDEX(entry_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Reminder workflow upgrade columns
    try { $pdo->exec("ALTER TABLE reminders ADD COLUMN verify_status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'approved' AFTER status"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE reminders ADD COLUMN assigned_to VARCHAR(24) NULL AFTER employee_id"); } catch(Exception $e) {}
    // Backfill assigned_to for old rows
    try { $pdo->exec("UPDATE reminders SET assigned_to=employee_id WHERE assigned_to IS NULL"); } catch(Exception $e) {}

    // Installations / new-connection workflow
    $pdo->exec("CREATE TABLE IF NOT EXISTS installations (
        id VARCHAR(24) PRIMARY KEY,
        customer_name VARCHAR(100) NOT NULL,
        phone VARCHAR(30) NOT NULL,
        address TEXT,
        maps_link TEXT,
        amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        monthly_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
        assigned_to VARCHAR(24) NULL,
        status ENUM('booked','installed','verified','rejected') NOT NULL DEFAULT 'booked',
        db_power VARCHAR(50) NULL,
        mac_address VARCHAR(50) NULL,
        router_name VARCHAR(100) NULL,
        user_id_assigned VARCHAR(100) NULL,
        notes TEXT NULL,
        installed_at DATETIME NULL,
        verified_at DATETIME NULL,
        customer_id VARCHAR(24) NULL,
        created_by VARCHAR(24) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX(assigned_to), INDEX(status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    // Upgrades for installations
    try { $pdo->exec("ALTER TABLE installations ADD COLUMN maps_link TEXT NULL AFTER address"); } catch(Exception $e) {}
    try { $pdo->exec("ALTER TABLE installations MODIFY assigned_to VARCHAR(24) NULL"); } catch(Exception $e) {}

    // ────────────────────────────────────────────────────────────
    // MULTI-TENANT FOUNDATION (Step 1+2)
    // Adds the `tenants` table + a `tenant_id` column to every business-data
    // table, then bootstraps a single default tenant and backfills it onto
    // every existing row. This is a non-disruptive migration: behavior stays
    // identical until step 3 starts using $tenant_id in queries.
    // ────────────────────────────────────────────────────────────
    $pdo->exec("CREATE TABLE IF NOT EXISTS tenants (
        id VARCHAR(24) PRIMARY KEY,
        slug VARCHAR(60) UNIQUE NOT NULL,
        name VARCHAR(200) NOT NULL,
        owner_name VARCHAR(100) NULL,
        owner_phone VARCHAR(30) NULL,
        status ENUM('active','suspended','trial') NOT NULL DEFAULT 'active',
        plan VARCHAR(50) NULL,
        trial_ends_at DATE NULL,
        notes TEXT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX(status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");

    // Add tenant_id column (NULLABLE for now so step 1 is safe to deploy).
    // We add the column + a non-unique index to every business-data table.
    $tenantCols = [
        'users', 'customers', 'payments', 'reminders', 'installations',
        'attendance', 'ledger', 'customer_groups', 'customer_badges', '_meta',
        'sessions',
    ];
    foreach ($tenantCols as $tbl) {
        try { $pdo->exec("ALTER TABLE `$tbl` ADD COLUMN tenant_id VARCHAR(24) NULL"); } catch (Exception $e) {}
        try { $pdo->exec("ALTER TABLE `$tbl` ADD INDEX idx_tenant_id (tenant_id)"); } catch (Exception $e) {}
    }

    // _meta: was (k) PRIMARY KEY — switch to composite UNIQUE (tenant_id, k) so each
    // tenant can have its own business_name, settings, etc. Billing locks keep tenant_id
    // NULL (global) and continue to work because MySQL allows multiple NULLs in a UNIQUE.
    try { $pdo->exec("ALTER TABLE _meta DROP PRIMARY KEY"); } catch (Exception $e) {}
    try { $pdo->exec("ALTER TABLE _meta ADD UNIQUE KEY uk_meta_tenant_k (tenant_id, k)"); } catch (Exception $e) {}
    try { $pdo->exec("ALTER TABLE _meta ADD COLUMN id INT AUTO_INCREMENT PRIMARY KEY FIRST"); } catch (Exception $e) {}
    // Allow large values for the base64 logo
    try { $pdo->exec("ALTER TABLE _meta MODIFY v MEDIUMTEXT"); } catch (Exception $e) {}

    // customer_groups: uniqueness is now per-tenant (different tenants can share
    // group names like "Sector 5"). Drop the old global UNIQUE on `name` and add
    // a composite UNIQUE on (tenant_id, name).
    try { $pdo->exec("ALTER TABLE customer_groups DROP INDEX name"); } catch (Exception $e) {}
    try { $pdo->exec("ALTER TABLE customer_groups ADD UNIQUE KEY uk_tenant_group (tenant_id, name)"); } catch (Exception $e) {}

    // Bootstrap a default tenant if none exists, then backfill tenant_id on every
    // existing row that's still NULL. Idempotent — safe to run on every request.
    $tcnt = (int)$pdo->query("SELECT COUNT(*) FROM tenants")->fetchColumn();
    if ($tcnt === 0) {
        $defaultTid = 't_' . substr(bin2hex(random_bytes(8)), 0, 12);
        $pdo->prepare("INSERT INTO tenants (id, slug, name, status, notes) VALUES (?,?,?,?,?)")
            ->execute([$defaultTid, 'default', 'Global Networks', 'active', 'Auto-created during multi-tenant migration']);
    }
    // Always look up the lowest-id tenant as the migration target — there's exactly
    // one until you onboard the second business through the super-admin tool.
    $migrTid = $pdo->query("SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1")->fetchColumn();
    if ($migrTid) {
        foreach ($tenantCols as $tbl) {
            try {
                $pdo->prepare("UPDATE `$tbl` SET tenant_id=? WHERE tenant_id IS NULL")
                    ->execute([$migrTid]);
            } catch (Exception $e) { /* table may not yet have rows or column */ }
        }
    }

    // ────────────────────────────────────────────────────────────
    // One-time backfill of next_bill_at for any customer that doesn't have it.
    // Anchor day-of-month comes from bill_start_date or created_at.
    // If last_billed_on is set: next bill = month AFTER last_billed_on, on anchor day.
    // Else: next bill = current month on anchor day (so they bill immediately if
    // the day has already arrived this month).
    // ────────────────────────────────────────────────────────────
    try {
        $needsBackfill = $pdo->query("SELECT id, bill_start_date, created_at, last_billed_on FROM customers WHERE next_bill_at IS NULL");
        $upd = $pdo->prepare("UPDATE customers SET next_bill_at=? WHERE id=?");
        foreach ($needsBackfill->fetchAll() as $r) {
            $anchor = $r['bill_start_date'] ?: substr((string)$r['created_at'], 0, 10);
            if (!$anchor) $anchor = date('Y-m-d');
            $day = (int)date('d', strtotime($anchor));
            if (!empty($r['last_billed_on']) && preg_match('/^\d{4}-\d{2}$/', $r['last_billed_on'])) {
                $ts = strtotime($r['last_billed_on'].'-01 +1 month');
            } else {
                $ts = strtotime(date('Y-m').'-01');
            }
            $year = (int)date('Y', $ts);
            $mon  = (int)date('n', $ts);
            $daysIn = (int)date('t', mktime(0,0,0,$mon,1,$year));
            $eff   = min($day, $daysIn);
            $next  = sprintf('%04d-%02d-%02d 00:00:00', $year, $mon, $eff);
            $upd->execute([$next, $r['id']]);
        }
    } catch (Exception $e) { /* keep going — non-fatal */ }

    // Seed default admin if no users (and link them to the default tenant)
    $cnt = (int)$pdo->query("SELECT COUNT(*) FROM users")->fetchColumn();
    if ($cnt === 0) {
        $pdo->prepare("INSERT INTO users (id,tenant_id,name,username,password_hash,role) VALUES (?,?,?,?,?,?)")
            ->execute([uid(),$migrTid,'Admin','admin',password_hash('admin123',PASSWORD_DEFAULT),'admin']);
    }
}

// ── Billing engine ───────────────────────────────────────────
// Each customer carries an exact `next_bill_at` DATETIME (IST). When NOW() reaches
// that moment, the customer's package_amount is added to their balance and
// next_bill_at is advanced by exactly 1 month. The loop below catches up customers
// who are multiple months overdue (one bill per pass, max 24 passes / 2 years).
// Throttled to run at most once every 30 seconds via a global _meta key.
function run_billing(PDO $pdo): void {
    // Throttle — billing_run is otherwise hit on every snapshot poll
    $row = $pdo->prepare("SELECT v FROM _meta WHERE k='billing_last_run_ts' AND tenant_id IS NULL LIMIT 1");
    $row->execute();
    $lastTs = (int)($row->fetchColumn() ?: 0);
    if (time() - $lastTs < 30) return;

    // Catch-up loop: on each pass we bill all customers whose next_bill_at <= NOW()
    // and advance their next_bill_at by 1 month. Repeat until the set is empty
    // (i.e. nobody is overdue any more).
    $pass = 0;
    while ($pass < 24) {
        $pass++;
        $stmt = $pdo->prepare(
"UPDATE customers c
 JOIN tenants t ON t.id = c.tenant_id
 SET c.balance       = c.balance + c.package_amount,
     c.next_bill_at  = DATE_ADD(c.next_bill_at, INTERVAL 1 MONTH),
     c.last_billed_on = DATE_FORMAT(NOW(), '%Y-%m')
 WHERE c.active = 1
   AND t.status = 'active'
   AND c.is_recurring = 1
   AND c.package_amount > 0
   AND c.next_bill_at IS NOT NULL
   AND c.next_bill_at <= NOW()"
        );
        $stmt->execute();
        if ($stmt->rowCount() === 0) break;
    }

    // Update throttle marker (upsert by composite (tenant_id, k))
    $exists = $pdo->prepare("SELECT 1 FROM _meta WHERE k='billing_last_run_ts' AND tenant_id IS NULL LIMIT 1");
    $exists->execute();
    if ($exists->fetch()) {
        $pdo->prepare("UPDATE _meta SET v=? WHERE k='billing_last_run_ts' AND tenant_id IS NULL")
            ->execute([(string)time()]);
    } else {
        try { $pdo->prepare("INSERT INTO _meta (k, v, tenant_id) VALUES ('billing_last_run_ts', ?, NULL)")
            ->execute([(string)time()]); } catch (Exception $e) {}
    }

    // Daily hygiene: drop expired customer badges (e.g. "today" badge older than 24h)
    try { $pdo->exec("DELETE FROM customer_badges WHERE expires_at IS NOT NULL AND expires_at <= NOW()"); } catch (Exception $e) {}
}

// Verify (approve/reject) a single pending payment. Returns true if processed, false otherwise.
// All queries are scoped to $tid so an admin from another tenant can't approve a payment
// that doesn't belong to their business.
function apply_payment_verify(PDO $pdo, string $admin_id, string $pid, string $action, string $tid): bool {
    $pay = $pdo->prepare("SELECT * FROM payments WHERE id=? AND tenant_id=? AND status='pending'");
    $pay->execute([$pid, $tid]); $pay = $pay->fetch();
    if (!$pay) return false;
    if ($action === 'reject') {
        $pdo->prepare("UPDATE payments SET status='rejected',verified_by=?,verified_at=NOW() WHERE id=? AND tenant_id=?")
            ->execute([$admin_id, $pid, $tid]);
        return true;
    }
    // approve
    $pdo->prepare("UPDATE payments SET status='verified',verified_by=?,verified_at=NOW() WHERE id=? AND tenant_id=?")
        ->execute([$admin_id, $pid, $tid]);
    $cust = $pdo->prepare("SELECT balance, package_amount, is_recurring, next_bill_at FROM customers WHERE id=? AND tenant_id=?");
    $cust->execute([$pay['customer_id'], $tid]); $cust = $cust->fetch();
    if (!$cust) return true;
    // If the customer is overdue (next_bill_at <= NOW()), the employee saw
    // balance + package on screen — so the verify flow should fold the package
    // into balance and roll next_bill_at forward by one month.
    $overdue = (bool)$cust['is_recurring']
        && !empty($cust['next_bill_at'])
        && strtotime($cust['next_bill_at']) <= time();
    $display_bal = (float)$cust['balance'] + ($overdue ? (float)$cust['package_amount'] : 0);
    $paid    = (float)$pay['amount'];
    $new_bal = max(0, $display_bal - $paid);
    if ($overdue) {
        $pdo->prepare("UPDATE customers SET balance=?, next_bill_at=DATE_ADD(next_bill_at, INTERVAL 1 MONTH), last_billed_on=DATE_FORMAT(NOW(),'%Y-%m') WHERE id=? AND tenant_id=?")
            ->execute([$new_bal, $pay['customer_id'], $tid]);
    } else {
        $pdo->prepare("UPDATE customers SET balance=? WHERE id=? AND tenant_id=?")
            ->execute([$new_bal, $pay['customer_id'], $tid]);
    }
    return true;
}

try { auto_install($pdo); } catch (Exception $e) { /* ignore if already exists */ }

// ── Router ───────────────────────────────────────────────────
$action = $_GET['action'] ?? '';

try { switch ($action) {

// ════════════════════════════════════════════════════════════
// AUTH
// ════════════════════════════════════════════════════════════
case 'login': {
    $b  = body();
    $un = trim($b['username'] ?? '');
    $pw = (string)($b['password'] ?? '');
    if (!$un || !$pw) fail(400,'Username and password required');
    // Username is globally unique, so we look up by username alone — the tenant
    // is then read off the user row.
    $s  = $pdo->prepare("
        SELECT u.*, t.status AS tenant_status, t.name AS tenant_name, t.slug AS tenant_slug
        FROM users u
        LEFT JOIN tenants t ON t.id = u.tenant_id
        WHERE u.username=? AND u.active=1
        LIMIT 1
    ");
    $s->execute([$un]);
    $u = $s->fetch();
    if (!$u || !password_verify($pw, $u['password_hash'])) fail(401,'Invalid credentials');
    if (!empty($u['tenant_status']) && $u['tenant_status'] === 'suspended') {
        fail(403, 'Your business account has been suspended. Please contact support.');
    }
    $token = bin2hex(random_bytes(32));
    $exp   = date('Y-m-d H:i:s', time() + $config['session_ttl']);
    $pdo->prepare("INSERT INTO sessions (token,user_id,tenant_id,expires_at) VALUES (?,?,?,?)")
        ->execute([$token,$u['id'],$u['tenant_id'],$exp]);
    unset($u['password_hash']);
    if ($u['role'] === 'admin') { try { run_billing($pdo); } catch(Exception $e) {} }
    ok(['token'=>$token,'user'=>$u]);
}

case 'logout': {
    // Allow logout even if token is technically expired
    $hdr = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/Bearer\s+([a-f0-9]{64})/', $hdr, $m)) {
        $pdo->prepare("DELETE FROM sessions WHERE token=?")->execute([$m[1]]);
    }
    ok();
}

case 'change_password': {
    $me = need_auth($pdo);
    $b  = body();
    $old = $b['old_password'] ?? ''; $new = $b['new_password'] ?? '';
    if (!$old || !$new) fail(400,'Both passwords required');
    $row = $pdo->prepare("SELECT password_hash FROM users WHERE id=?"); $row->execute([$me['id']]); $row=$row->fetch();
    if (!$row || !password_verify($old,$row['password_hash'])) fail(400,'Old password incorrect');
    $pdo->prepare("UPDATE users SET password_hash=? WHERE id=?")->execute([password_hash($new,PASSWORD_DEFAULT),$me['id']]);
    ok();
}

// ════════════════════════════════════════════════════════════
// SNAPSHOT
// ════════════════════════════════════════════════════════════
case 'snapshot': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    if ($me['role'] === 'admin') { try { run_billing($pdo); } catch(Exception $e) {} }
    $today = today_ist();
    $ym    = date('Y-m'); // current month

    if ($me['role'] === 'admin') {
        // All active customers (this tenant only)
        $ym_now    = date('Y-m');
        $today_day = (int)date('d');
        $days_in_m = (int)date('t');
        $cs = $pdo->prepare("
            SELECT c.*,
                   CASE
                     WHEN c.is_recurring=1
                       AND c.next_bill_at IS NOT NULL
                       AND c.next_bill_at <= NOW()
                     THEN c.balance + c.package_amount
                     ELSE c.balance
                   END AS display_balance,
                   (SELECT GROUP_CONCAT(badge_code ORDER BY badge_code SEPARATOR ',')
                      FROM customer_badges
                      WHERE customer_id = c.id
                        AND (expires_at IS NULL OR expires_at > NOW())) AS badge_codes,
                   (SELECT COUNT(*) FROM customer_badges
                      WHERE customer_id = c.id
                        AND badge_code = 'today'
                        AND (expires_at IS NULL OR expires_at > NOW())) AS has_today
            FROM customers c
            WHERE c.tenant_id=? AND c.active=1
            AND c.id NOT IN (
                SELECT DISTINCT customer_id FROM reminders
                WHERE tenant_id=? AND status='pending'
                AND (verify_status='pending' OR (verify_status='approved' AND remind_date > CURDATE()))
            )
            ORDER BY has_today DESC, c.name
        ");
        $cs->execute([$tid, $tid]);
        $customers = $cs->fetchAll();

        // Pending payments (this tenant)
        $pp = $pdo->prepare("
            SELECT p.*, c.name AS customer_name, c.phone AS customer_phone,
                   c.maps_link AS customer_maps_link,
                   u.name AS collector_name
            FROM payments p
            JOIN customers c ON c.id=p.customer_id
            JOIN users u ON u.id=p.collector_id
            WHERE p.tenant_id=? AND p.status='pending'
            ORDER BY p.created_at DESC
        ");
        $pp->execute([$tid]);
        $pending_payments = $pp->fetchAll();

        // Employees (this tenant)
        $em = $pdo->prepare("SELECT id,name,username,phone,role,active,created_at FROM users WHERE tenant_id=? AND role='employee' ORDER BY name");
        $em->execute([$tid]);
        $employees = $em->fetchAll();

        // All reminders (pending) — both pending-verify and approved (this tenant)
        $rm = $pdo->prepare("
            SELECT r.*, c.name AS customer_name, c.phone AS customer_phone,
                   c.maps_link AS customer_maps_link,
                   u.name AS employee_name,
                   a.name AS assignee_name
            FROM reminders r
            JOIN customers c ON c.id=r.customer_id
            JOIN users u ON u.id=r.employee_id
            LEFT JOIN users a ON a.id=r.assigned_to
            WHERE r.tenant_id=? AND r.status='pending'
            ORDER BY FIELD(r.verify_status,'pending','approved'), r.remind_date ASC
        ");
        $rm->execute([$tid]);
        $reminders = $rm->fetchAll();

        // Verified payment history (this tenant)
        $hs = $pdo->prepare("
            SELECT p.*, c.name AS customer_name, c.phone AS customer_phone,
                   u.name AS collector_name
            FROM payments p
            JOIN customers c ON c.id=p.customer_id
            JOIN users u ON u.id=p.collector_id
            WHERE p.tenant_id=? AND p.status='verified'
            ORDER BY p.verified_at DESC LIMIT 500
        ");
        $hs->execute([$tid]);
        $history = $hs->fetchAll();

        // Monthly totals (this tenant) — overdue customers contribute (balance+package)
        $mt = $pdo->prepare(
            "SELECT COALESCE(SUM(
                CASE
                  WHEN is_recurring=1 AND next_bill_at IS NOT NULL AND next_bill_at <= NOW()
                  THEN balance + package_amount
                  ELSE balance
                END
             ),0) FROM customers WHERE tenant_id=? AND active=1"
        );
        $mt->execute([$tid]);
        $monthly_total = (float)$mt->fetchColumn();

        // Total package amount for this month (this tenant)
        $mp = $pdo->prepare("SELECT COALESCE(SUM(package_amount),0) FROM customers WHERE tenant_id=? AND active=1");
        $mp->execute([$tid]);
        $monthly_package = (float)$mp->fetchColumn();

        // Total opening balances still outstanding (this tenant)
        $to = $pdo->prepare("SELECT COALESCE(SUM(opening_balance),0) FROM customers WHERE tenant_id=? AND active=1 AND opening_balance>0");
        $to->execute([$tid]);
        $total_opening = (float)$to->fetchColumn();

        // Installations (this tenant)
        $ins = $pdo->prepare("
            SELECT i.*, u.name AS assigned_name, c.name AS created_by_name
            FROM installations i
            LEFT JOIN users u ON u.id = i.assigned_to
            LEFT JOIN users c ON c.id = i.created_by
            WHERE i.tenant_id=? AND i.status IN ('booked','installed')
            ORDER BY FIELD(i.status,'installed','booked'), i.created_at DESC
        ");
        $ins->execute([$tid]);
        $installations = $ins->fetchAll();

        // Predefined customer groups (this tenant)
        $gr = $pdo->prepare("SELECT id, name FROM customer_groups WHERE tenant_id=? ORDER BY name");
        $gr->execute([$tid]);
        $groups = $gr->fetchAll();

        // Pending attendance count (this tenant)
        $pa = $pdo->prepare("
            SELECT COUNT(*) FROM attendance a
            JOIN users u ON u.id = a.user_id
            WHERE u.tenant_id=? AND a.status='pending' AND a.punch_in IS NOT NULL
        ");
        $pa->execute([$tid]);
        $pending_attendance = (int)$pa->fetchColumn();

        // Per-tenant branding (business_name + PDF header info + logo)
        $branding = ['business_name'=>'','business_address'=>'','business_phone'=>'','business_email'=>'','business_tin'=>'','business_logo'=>''];
        $br = $pdo->prepare("SELECT k, v FROM _meta WHERE tenant_id=? AND k IN ('business_name','business_address','business_phone','business_email','business_tin','business_logo')");
        $br->execute([$tid]);
        foreach ($br->fetchAll() as $r) { $branding[$r['k']] = $r['v']; }
        $business_name = $branding['business_name'] ?: ($me['tenant_name'] ?? 'ISP Billing');
        $branding['business_name'] = $business_name;

        ok([
            'role'             => 'admin',
            'me'               => $me,
            'customers'        => $customers,
            'pending_payments' => $pending_payments,
            'employees'        => $employees,
            'reminders'        => $reminders,
            'history'          => $history,
            'installations'    => $installations,
            'groups'           => $groups,
            'business_name'    => $business_name,
            'branding'         => $branding,
            'pending_attendance' => $pending_attendance,
            'monthly_total'    => $monthly_total,
            'monthly_package'  => $monthly_package,
            'total_opening'    => $total_opening,
            'today'            => $today,
            'current_month'    => $ym,
        ]);
    } else {
        // Employee: customers with outstanding balance OR package due (this tenant only).
        // Employee snapshot tightens by tenant via the customer's tenant_id (since the
        // employee's tenant_id is enforced by need_auth → must match).
        $ym_now    = date('Y-m');
        $today_day = (int)date('d');
        $days_in_m = (int)date('t');
        $cs = $pdo->prepare("
            SELECT c.id, c.name, c.phone, c.address, c.maps_link, c.customer_group,
                   c.package_amount, c.opening_balance, c.balance,
                   c.last_billed_on, c.created_at, c.next_bill_at, c.bill_start_date,
                   c.db_power, c.mac_address, c.router_name, c.user_id_assigned,
                   CASE
                     WHEN c.is_recurring=1
                       AND c.next_bill_at IS NOT NULL
                       AND c.next_bill_at <= NOW()
                     THEN c.balance + c.package_amount
                     ELSE c.balance
                   END AS display_balance,
                   (SELECT GROUP_CONCAT(badge_code ORDER BY badge_code SEPARATOR ',')
                      FROM customer_badges
                      WHERE customer_id = c.id
                        AND (expires_at IS NULL OR expires_at > NOW())) AS badge_codes,
                   (SELECT COUNT(*) FROM customer_badges
                      WHERE customer_id = c.id
                        AND badge_code = 'today'
                        AND (expires_at IS NULL OR expires_at > NOW())) AS has_today
            FROM customers c
            WHERE c.tenant_id=? AND c.active=1
            AND (
                c.balance > 0
                OR (c.is_recurring=1 AND c.next_bill_at IS NOT NULL AND c.next_bill_at <= NOW())
            )
            AND c.id NOT IN (
                SELECT DISTINCT customer_id FROM payments WHERE tenant_id=? AND status='pending'
            )
            AND c.id NOT IN (
                SELECT DISTINCT customer_id FROM reminders
                WHERE tenant_id=? AND status='pending'
                AND (verify_status='pending' OR (verify_status='approved' AND remind_date > CURDATE()))
            )
            ORDER BY has_today DESC, c.name
        ");
        $cs->execute([$tid, $tid, $tid]);
        $customers = $cs->fetchAll();

        // My pending submissions (scoped by tenant + collector)
        $my_pending = $pdo->prepare("
            SELECT p.*, c.name AS customer_name, c.phone AS customer_phone
            FROM payments p JOIN customers c ON c.id=p.customer_id
            WHERE p.tenant_id=? AND p.collector_id=? AND p.status='pending'
            ORDER BY p.created_at DESC
        "); $my_pending->execute([$tid, $me['id']]); $my_pending=$my_pending->fetchAll();

        // My reminders (assigned to me, excluding rejected ones)
        $my_reminders = $pdo->prepare("
            SELECT r.*, c.name AS customer_name, c.phone AS customer_phone,
                   c.maps_link AS customer_maps_link,
                   c.balance, c.package_amount, c.opening_balance
            FROM reminders r JOIN customers c ON c.id=r.customer_id
            WHERE r.tenant_id=? AND r.assigned_to=? AND r.status='pending' AND r.verify_status!='rejected'
            ORDER BY FIELD(r.verify_status,'pending','approved'), r.remind_date ASC
        "); $my_reminders->execute([$tid, $me['id']]); $my_reminders=$my_reminders->fetchAll();

        // My assigned installations not yet verified/rejected
        $my_installations = $pdo->prepare("
            SELECT i.*, u.name AS assigned_name
            FROM installations i
            JOIN users u ON u.id = i.assigned_to
            WHERE i.tenant_id=? AND i.assigned_to = ? AND i.status IN ('booked','installed')
            ORDER BY FIELD(i.status,'booked','installed'), i.created_at DESC
        ");
        $my_installations->execute([$tid, $me['id']]);
        $my_installations = $my_installations->fetchAll();

        // Predefined customer groups (this tenant)
        $gr = $pdo->prepare("SELECT id, name FROM customer_groups WHERE tenant_id=? ORDER BY name");
        $gr->execute([$tid]);
        $groups = $gr->fetchAll();

        // Per-tenant branding (employees need this so PDFs they see use tenant branding)
        $branding = ['business_name'=>'','business_address'=>'','business_phone'=>'','business_email'=>'','business_tin'=>'','business_logo'=>''];
        $br = $pdo->prepare("SELECT k, v FROM _meta WHERE tenant_id=? AND k IN ('business_name','business_address','business_phone','business_email','business_tin','business_logo')");
        $br->execute([$tid]);
        foreach ($br->fetchAll() as $r) { $branding[$r['k']] = $r['v']; }
        $business_name = $branding['business_name'] ?: ($me['tenant_name'] ?? 'ISP Billing');
        $branding['business_name'] = $business_name;

        // My attendance for today (tenant-scoped just to be belt-and-braces)
        $today_att = $pdo->prepare("SELECT * FROM attendance WHERE user_id=? AND tenant_id=? AND date=?");
        $today_att->execute([$me['id'], $tid, $today]);
        $today_att = $today_att->fetch() ?: null;

        ok([
            'role'             => 'employee',
            'me'               => $me,
            'customers'        => $customers,
            'my_pending'       => $my_pending,
            'my_reminders'     => $my_reminders,
            'my_installations' => $my_installations,
            'groups'           => $groups,
            'business_name'    => $business_name,
            'branding'         => $branding,
            'today_attendance' => $today_att,
            'today'            => $today,
        ]);
    }
}

// ════════════════════════════════════════════════════════════
// CUSTOMERS
// ════════════════════════════════════════════════════════════
case 'customers.create': {
    $me = need_admin($pdo);
    $b  = body();
    $name    = trim($b['name'] ?? '');
    $phone   = trim($b['phone'] ?? '');
    $amt     = (float)($b['package_amount'] ?? 0);
    $opening = (float)($b['opening_balance'] ?? 0);
    $address = trim($b['address'] ?? '');
    $maps    = trim($b['maps_link'] ?? '');
    $group   = trim($b['customer_group'] ?? '');
    $is_rec  = isset($b['is_recurring']) ? (int)(bool)$b['is_recurring'] : 1;
    $bsd     = trim($b['bill_start_date'] ?? '');
    $nba     = normalize_next_bill((string)($b['next_bill_at'] ?? ''));
    $db_pw   = trim($b['db_power'] ?? '');
    $mac     = trim($b['mac_address'] ?? '');
    $router  = trim($b['router_name'] ?? '');
    $uidasg  = trim($b['user_id_assigned'] ?? '');
    if (!$name || !$phone || $amt <= 0) fail(400,'Name, phone and package amount required');
    if ($is_rec && $nba === '') fail(400, 'Next bill date and time required for recurring customers');
    $id = uid();
    $tid = $me['tenant_id'];
    // For recurring customers we now use next_bill_at as the source of truth.
    // It IS the moment of the very first auto-bill — admin sets it explicitly.
    // last_billed_on is left NULL so the customer can bill on next_bill_at without skipping.
    $pdo->prepare("INSERT INTO customers (id,tenant_id,name,phone,address,customer_group,maps_link,package_amount,opening_balance,balance,is_recurring,bill_start_date,next_bill_at,db_power,mac_address,router_name,user_id_assigned,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        ->execute([$id,$tid,$name,$phone,$address,$group?:null,$maps,$amt,$opening,$opening,$is_rec,$bsd?:null,$is_rec?$nba:null,$db_pw?:null,$mac?:null,$router?:null,$uidasg?:null,$me['id']]);
    $c=$pdo->prepare("SELECT * FROM customers WHERE id=? AND tenant_id=?"); $c->execute([$id,$tid]); $c=$c->fetch();
    ok(['customer'=>$c]);
}

case 'customers.update': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id = $b['id'] ?? ''; if (!$id) fail(400,'ID required');
    $name    = trim($b['name'] ?? '');
    $phone   = trim($b['phone'] ?? '');
    $amt     = (float)($b['package_amount'] ?? 0);
    $opening = (float)($b['opening_balance'] ?? 0);
    $address = trim($b['address'] ?? '');
    $maps    = trim($b['maps_link'] ?? '');
    $group   = trim($b['customer_group'] ?? '');
    $is_rec  = isset($b['is_recurring']) ? (int)(bool)$b['is_recurring'] : 1;
    $bsd     = trim($b['bill_start_date'] ?? '');
    $nba     = normalize_next_bill((string)($b['next_bill_at'] ?? ''));
    $db_pw   = trim($b['db_power'] ?? '');
    $mac     = trim($b['mac_address'] ?? '');
    $router  = trim($b['router_name'] ?? '');
    $uidasg  = trim($b['user_id_assigned'] ?? '');
    if (!$name || !$phone || $amt <= 0) fail(400,'Name, phone and amount required');
    if ($is_rec && $nba === '') fail(400, 'Next bill date and time required for recurring customers');
    if ($is_rec) {
        $pdo->prepare("UPDATE customers SET name=?,phone=?,address=?,customer_group=?,maps_link=?,package_amount=?,opening_balance=?,is_recurring=?,bill_start_date=?,next_bill_at=?,db_power=?,mac_address=?,router_name=?,user_id_assigned=?,updated_at=NOW() WHERE id=? AND tenant_id=?")
            ->execute([$name,$phone,$address,$group?:null,$maps,$amt,$opening,$is_rec,$bsd?:null,$nba,$db_pw?:null,$mac?:null,$router?:null,$uidasg?:null,$id,$tid]);
    } else {
        // One-time customer — clear next_bill_at so they're not auto-billed
        $pdo->prepare("UPDATE customers SET name=?,phone=?,address=?,customer_group=?,maps_link=?,package_amount=?,opening_balance=?,is_recurring=?,bill_start_date=?,next_bill_at=NULL,db_power=?,mac_address=?,router_name=?,user_id_assigned=?,updated_at=NOW() WHERE id=? AND tenant_id=?")
            ->execute([$name,$phone,$address,$group?:null,$maps,$amt,$opening,$is_rec,$bsd?:null,$db_pw?:null,$mac?:null,$router?:null,$uidasg?:null,$id,$tid]);
    }
    ok();
}

case 'customers.delete': {
    $me = need_admin($pdo);
    $b=body(); $id=$b['id']??''; if(!$id) fail(400,'ID required');
    $pdo->prepare("UPDATE customers SET active=0 WHERE id=? AND tenant_id=?")->execute([$id, $me['tenant_id']]);
    ok();
}

case 'billing.run_now': {
    // Force the recurring engine to run immediately, bypassing the 30s throttle.
    // Useful when admin just edited a next_bill_at and wants to see the bill apply.
    $me = need_admin($pdo);
    try {
        // Clear throttle so run_billing actually executes
        $pdo->prepare("UPDATE _meta SET v='0' WHERE k='billing_last_run_ts' AND tenant_id IS NULL")->execute();
    } catch (Exception $e) {}
    run_billing($pdo);
    ok();
}

case 'customers.toggle': {
    // Disable / re-enable a customer. Disabled = active=0 (not billed, not in lists)
    $me = need_admin($pdo);
    $b = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400, 'ID required');
    $pdo->prepare("UPDATE customers SET active=1-active WHERE id=? AND tenant_id=?")->execute([$id, $me['tenant_id']]);
    ok();
}

case 'settings.update': {
    // Per-tenant settings (business_name, branding fields, logo, etc.)
    $me = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    // Most keys are short text; logo is a base64 data URL up to ~150KB.
    $maxLen = [
        'business_name'    => 200,
        'business_address' => 500,
        'business_phone'   => 60,
        'business_email'   => 120,
        'business_tin'     => 60,
        'business_logo'    => 200000,  // base64 data URL
    ];
    foreach ($b as $k => $v) {
        if (!array_key_exists($k, $maxLen)) continue;
        // Logo can be empty (clearing) or a data:image URL; everything else is plain text
        $val = ($k === 'business_logo') ? (string)$v : trim((string)$v);
        if (mb_strlen($val) > $maxLen[$k]) fail(400, "$k too long");
        if ($k === 'business_logo' && $val !== '' && !preg_match('/^data:image\/(jpeg|jpg|png|webp);base64,/', $val)) {
            fail(400, 'Logo must be a JPEG/PNG/WEBP data URL');
        }
        if ($val === '') {
            $pdo->prepare("DELETE FROM _meta WHERE tenant_id=? AND k=?")->execute([$tid, $k]);
            continue;
        }
        $exists = $pdo->prepare("SELECT 1 FROM _meta WHERE tenant_id=? AND k=? LIMIT 1");
        $exists->execute([$tid, $k]);
        if ($exists->fetch()) {
            $pdo->prepare("UPDATE _meta SET v=? WHERE tenant_id=? AND k=?")->execute([$val, $tid, $k]);
        } else {
            $pdo->prepare("INSERT INTO _meta (tenant_id, k, v) VALUES (?,?,?)")->execute([$tid, $k, $val]);
        }
    }
    ok();
}

case 'customers.purge': {
    // Permanent delete (hard remove + cascading payments/reminders rows) — tenant-scoped
    $me = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400, 'ID required');
    $pdo->beginTransaction();
    try {
        $pdo->prepare("DELETE FROM payments       WHERE customer_id=? AND tenant_id=?")->execute([$id, $tid]);
        $pdo->prepare("DELETE FROM reminders      WHERE customer_id=? AND tenant_id=?")->execute([$id, $tid]);
        $pdo->prepare("DELETE FROM customer_badges WHERE customer_id=?")->execute([$id]); // badges follow the customer
        $pdo->prepare("DELETE FROM customers      WHERE id=? AND tenant_id=?")->execute([$id, $tid]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500, $e->getMessage());
    }
    ok();
}

case 'customers.disabled': {
    // List disabled (active=0) customers for Settings screen — tenant-scoped
    $me = need_admin($pdo);
    $rows = $pdo->prepare("
        SELECT id, name, phone, address, customer_group, package_amount, balance, opening_balance,
               last_billed_on, bill_start_date, created_at, updated_at
        FROM customers WHERE tenant_id=? AND active=0 ORDER BY name
    ");
    $rows->execute([$me['tenant_id']]);
    ok(['customers'=>$rows->fetchAll()]);
}

case 'installations.list': {
    // Filtered list of installations (admin). Supports status + date range. Tenant-scoped.
    $me = need_admin($pdo);
    $tid = $me['tenant_id'];
    $status = $_GET['status'] ?? 'all';
    $from   = $_GET['from']   ?? '';
    $to     = $_GET['to']     ?? '';
    $sql = "SELECT i.*, u.name AS assigned_name, c.name AS created_by_name,
                   cu.name AS converted_customer_name
            FROM installations i
            LEFT JOIN users u ON u.id = i.assigned_to
            LEFT JOIN users c ON c.id = i.created_by
            LEFT JOIN customers cu ON cu.id = i.customer_id
            WHERE i.tenant_id=?";
    $params = [$tid];
    if (in_array($status, ['booked','installed','verified','rejected'])) {
        $sql .= " AND i.status = ?"; $params[] = $status;
    } elseif ($status === 'active') {
        $sql .= " AND i.status IN ('booked','installed')";
    }
    if ($from) { $sql .= " AND DATE(i.created_at) >= ?"; $params[] = $from; }
    if ($to)   { $sql .= " AND DATE(i.created_at) <= ?"; $params[] = $to; }
    $sql .= " ORDER BY i.created_at DESC LIMIT 500";
    $stmt = $pdo->prepare($sql); $stmt->execute($params);
    ok(['installations'=>$stmt->fetchAll()]);
}

case 'customers.history': {
    $me = need_auth($pdo);
    $tid = $me['tenant_id'];
    $id = $_GET['id'] ?? ''; if(!$id) fail(400,'ID required');
    $c    = $pdo->prepare("SELECT * FROM customers WHERE id=? AND tenant_id=?"); $c->execute([$id, $tid]); $c=$c->fetch();
    if (!$c) fail(404, 'Customer not found');
    $pays = $pdo->prepare("SELECT p.*,u.name AS collector_name FROM payments p JOIN users u ON u.id=p.collector_id WHERE p.customer_id=? AND p.tenant_id=? ORDER BY p.pay_date DESC,p.created_at DESC LIMIT 50");
    $pays->execute([$id, $tid]); $pays=$pays->fetchAll();
    ok(['customer'=>$c,'payments'=>$pays]);
}

// ════════════════════════════════════════════════════════════
// PAYMENTS
// ════════════════════════════════════════════════════════════
case 'payments.submit': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $b   = body();
    $cid = $b['customer_id'] ?? '';
    $amt = (float)($b['amount'] ?? 0);
    $method = $b['method'] ?? 'cash';
    $note   = trim($b['note'] ?? '');
    if (!$cid || $amt <= 0) fail(400,'Customer and amount required');
    $c = $pdo->prepare("SELECT * FROM customers WHERE id=? AND tenant_id=? AND active=1");
    $c->execute([$cid, $tid]); $c=$c->fetch();
    if (!$c) fail(404,'Customer not found');
    // Check no pending payment already (in this tenant)
    $dup = $pdo->prepare("SELECT id FROM payments WHERE customer_id=? AND tenant_id=? AND status='pending'");
    $dup->execute([$cid, $tid]); $dup=$dup->fetch();
    if ($dup) fail(400,'A payment for this customer is already pending admin approval');
    $id = uid();
    $pdo->prepare("INSERT INTO payments (id,tenant_id,customer_id,collector_id,amount,method,note,pay_date) VALUES (?,?,?,?,?,?,?,?)")
        ->execute([$id,$tid,$cid,$me['id'],$amt,$method,$note,today_ist()]);
    // Mark reminder done
    $pdo->prepare("UPDATE reminders SET status='done' WHERE customer_id=? AND employee_id=? AND tenant_id=? AND status='pending'")->execute([$cid,$me['id'],$tid]);
    ok(['payment_id'=>$id]);
}

case 'payments.verify': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $pid    = $b['payment_id'] ?? '';
    $action2= $b['action'] ?? '';
    if (!$pid || !in_array($action2,['approve','reject'])) fail(400,'payment_id and action required');
    apply_payment_verify($pdo, $me['id'], $pid, $action2, $tid);
    ok();
}

case 'payments.verify_bulk': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $ids = $b['payment_ids'] ?? [];
    $action2 = $b['action'] ?? 'approve';
    if (!is_array($ids) || empty($ids)) fail(400,'payment_ids required');
    if (!in_array($action2,['approve','reject'])) fail(400,'invalid action');
    $count = 0;
    $pdo->beginTransaction();
    try {
        foreach ($ids as $pid) {
            if (apply_payment_verify($pdo, $me['id'], $pid, $action2, $tid)) $count++;
        }
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500, $e->getMessage());
    }
    ok(['count'=>$count]);
}


case 'customers.manual_bill': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id  = $b['id'] ?? '';
    $amt = (float)($b['amount'] ?? 0);
    if (!$id) fail(400,'Customer ID required');
    if ($amt <= 0) fail(400,'Amount must be positive');
    $pdo->prepare("UPDATE customers SET balance=balance+?,updated_at=NOW() WHERE id=? AND tenant_id=?")->execute([$amt,$id,$tid]);
    ok([],'Balance updated');
}

// Admin: filtered payment history
case 'payments.filtered': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $from   = $_GET['from'] ?? '';
    $to     = $_GET['to']   ?? today_ist();
    $emp_id = $_GET['emp_id'] ?? '';
    $w = ["p.tenant_id=?", "p.status='verified'"]; $p = [$tid];
    if ($from) { $w[] = "p.pay_date >= ?"; $p[] = $from; }
    if ($to)   { $w[] = "p.pay_date <= ?"; $p[] = $to; }
    if ($emp_id) { $w[] = "p.collector_id = ?"; $p[] = $emp_id; }
    $ws = implode(' AND ', $w);
    $rows = $pdo->prepare("SELECT p.*,c.name AS customer_name,c.phone AS customer_phone,u.name AS collector_name FROM payments p JOIN customers c ON c.id=p.customer_id JOIN users u ON u.id=p.collector_id WHERE $ws ORDER BY p.pay_date DESC,p.verified_at DESC");
    $rows->execute($p); $rows=$rows->fetchAll();
    $total = array_sum(array_column($rows,'amount'));
    ok(['payments'=>$rows,'total'=>$total]);
}

// ════════════════════════════════════════════════════════════
// REMINDERS
// ════════════════════════════════════════════════════════════
case 'reminders.set': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $b    = body();
    $cid  = $b['customer_id'] ?? '';
    $date = $b['remind_date'] ?? '';
    $note = trim($b['note'] ?? '');
    if (!$cid || !$date) fail(400,'customer_id and remind_date required');
    // Validate customer is in this tenant
    $oc = $pdo->prepare("SELECT 1 FROM customers WHERE id=? AND tenant_id=? LIMIT 1");
    $oc->execute([$cid, $tid]);
    if (!$oc->fetch()) fail(404, 'Customer not found');
    // Close any prior pending reminder for this customer/employee in this tenant
    $pdo->prepare("UPDATE reminders SET status='done' WHERE customer_id=? AND employee_id=? AND tenant_id=? AND status='pending'")->execute([$cid,$me['id'],$tid]);
    $vs = $me['role'] === 'admin' ? 'approved' : 'pending';
    $assignee = $b['assigned_to'] ?? $me['id'];
    $pdo->prepare("INSERT INTO reminders (tenant_id,customer_id,employee_id,assigned_to,remind_date,note,verify_status) VALUES (?,?,?,?,?,?,?)")
        ->execute([$tid,$cid,$me['id'],$assignee,$date,$note,$vs]);
    ok();
}

case 'reminders.done': {
    $me = need_auth($pdo);
    $b=body(); $id=(int)($b['id']??0);
    $pdo->prepare("UPDATE reminders SET status='done' WHERE id=? AND tenant_id=?")->execute([$id, $me['tenant_id']]);
    ok();
}

case 'reminders.verify': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id = (int)($b['id'] ?? 0);
    $action = $b['action'] ?? 'approve';
    if (!$id) fail(400,'id required');
    if (!in_array($action,['approve','reject'])) fail(400,'invalid action');
    if ($action === 'approve') {
        $pdo->prepare("UPDATE reminders SET verify_status='approved' WHERE id=? AND tenant_id=?")->execute([$id, $tid]);
    } else {
        $pdo->prepare("UPDATE reminders SET verify_status='rejected', status='done' WHERE id=? AND tenant_id=?")->execute([$id, $tid]);
    }
    ok();
}

case 'reminders.reassign': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id = (int)($b['id'] ?? 0);
    $to = $b['assigned_to'] ?? '';
    if (!$id || !$to) fail(400,'id and assigned_to required');
    $u = $pdo->prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND role='employee' AND active=1");
    $u->execute([$to, $tid]);
    if (!$u->fetch()) fail(400,'Invalid employee');
    $pdo->prepare("UPDATE reminders SET assigned_to=? WHERE id=? AND tenant_id=?")->execute([$to, $id, $tid]);
    ok();
}

// ════════════════════════════════════════════════════════════
// USERS
// ════════════════════════════════════════════════════════════
case 'users.create': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $name  = trim($b['name'] ?? '');
    $user  = trim($b['username'] ?? '');
    $pw    = $b['password'] ?? '';
    $phone = trim($b['phone'] ?? '');
    if (!$name||!$user||!$pw) fail(400,'Name, username and password required');
    // Username is GLOBALLY unique. If taken, suggest the next free variant.
    $dup = $pdo->prepare("SELECT id FROM users WHERE username=?");
    $dup->execute([$user]);
    if ($dup->fetch()) {
        ok(['error'=>'Username already taken','username_taken'=>true,'suggestion'=>suggest_username($pdo,$user)]);
    }
    $id=uid();
    $pdo->prepare("INSERT INTO users (id,tenant_id,name,username,password_hash,role,phone) VALUES (?,?,?,?,?,?,?)")
        ->execute([$id,$tid,$name,$user,password_hash($pw,PASSWORD_DEFAULT),'employee',$phone]);
    ok(['id'=>$id]);
}

case 'users.check_username': {
    // Admin-side lookup used by the "Add Employee" form to suggest a free name
    need_admin($pdo);
    $u = trim($_GET['username'] ?? '');
    if (!$u) fail(400, 'username required');
    $st = $pdo->prepare("SELECT 1 FROM users WHERE username=? LIMIT 1");
    $st->execute([$u]);
    $taken = (bool)$st->fetch();
    ok(['username'=>$u, 'taken'=>$taken, 'suggestion'=>$taken?suggest_username($pdo,$u):$u]);
}

case 'users.reset_password': {
    $me = need_admin($pdo);
    $b=body(); $id=$b['id']??''; $pw=$b['password']??'';
    if(!$id||!$pw) fail(400,'id and password required');
    $pdo->prepare("UPDATE users SET password_hash=? WHERE id=? AND tenant_id=?")
        ->execute([password_hash($pw,PASSWORD_DEFAULT),$id,$me['tenant_id']]);
    ok();
}

case 'users.toggle': {
    $me = need_admin($pdo);
    $b=body(); $id=$b['id']??'';
    $pdo->prepare("UPDATE users SET active=1-active WHERE id=? AND tenant_id=? AND role='employee'")
        ->execute([$id, $me['tenant_id']]);
    ok();
}

// ════════════════════════════════════════════════════════════
// INSTALLATIONS / NEW CONNECTION WORKFLOW
// ════════════════════════════════════════════════════════════
case 'installations.create': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $name    = trim($b['customer_name'] ?? '');
    $phone   = trim($b['phone'] ?? '');
    $address = trim($b['address'] ?? '');
    $maps    = trim($b['maps_link'] ?? '');
    $amount  = (float)($b['amount'] ?? 0);
    $monthly = (float)($b['monthly_amount'] ?? 0);
    $assignee= trim($b['assigned_to'] ?? '');
    $notes   = trim($b['notes'] ?? '');
    if (!$name || !$phone) fail(400,'Customer name and mobile number are required');
    if ($assignee) {
        $u = $pdo->prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND role='employee' AND active=1");
        $u->execute([$assignee, $tid]);
        if (!$u->fetch()) fail(400,'Invalid assignee');
    } else {
        $assignee = null;
    }
    $id = uid();
    $pdo->prepare("INSERT INTO installations (id,tenant_id,customer_name,phone,address,maps_link,amount,monthly_amount,assigned_to,notes,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        ->execute([$id,$tid,$name,$phone,$address?:null,$maps?:null,$amount,$monthly,$assignee,$notes?:null,$me['id']]);
    ok(['id'=>$id]);
}

case 'installations.complete': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id      = $b['id'] ?? '';
    $db_pw   = trim($b['db_power'] ?? '');
    $mac     = trim($b['mac_address'] ?? '');
    $router  = trim($b['router_name'] ?? '');
    $uidasg  = trim($b['user_id_assigned'] ?? '');
    // Allow employee to update name/phone/address/amounts in case of corrections
    $name    = trim($b['customer_name'] ?? '');
    $phone   = trim($b['phone'] ?? '');
    $address = trim($b['address'] ?? '');
    $amount  = (float)($b['amount'] ?? 0);
    $monthly = (float)($b['monthly_amount'] ?? 0);
    if (!$id) fail(400,'ID required');
    if (!$db_pw || !$mac || !$router || !$uidasg) fail(400,'All installation fields required');
    $row = $pdo->prepare("SELECT * FROM installations WHERE id=? AND tenant_id=?");
    $row->execute([$id, $tid]); $row = $row->fetch();
    if (!$row) fail(404,'Installation not found');
    if ($me['role'] !== 'admin' && $row['assigned_to'] !== $me['id']) fail(403,'Not your installation');
    if (!in_array($row['status'], ['booked','installed'])) fail(400,'Already finalized');
    $maps = trim($b['maps_link'] ?? ($row['maps_link']??''));
    $pdo->prepare("UPDATE installations SET customer_name=?,phone=?,address=?,maps_link=?,amount=?,monthly_amount=?,db_power=?,mac_address=?,router_name=?,user_id_assigned=?,status='installed',installed_at=NOW(),updated_at=NOW() WHERE id=? AND tenant_id=?")
        ->execute([$name?:$row['customer_name'], $phone?:$row['phone'], $address?:$row['address'], $maps?:null, $amount?:$row['amount'], $monthly?:$row['monthly_amount'], $db_pw, $mac, $router, $uidasg, $id, $tid]);
    ok();
}

case 'installations.update': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400,'ID required');
    $row = $pdo->prepare("SELECT * FROM installations WHERE id=? AND tenant_id=?");
    $row->execute([$id, $tid]); $row = $row->fetch();
    if (!$row) fail(404,'Installation not found');
    $name    = trim($b['customer_name'] ?? $row['customer_name']);
    $phone   = trim($b['phone'] ?? $row['phone']);
    $address = trim($b['address'] ?? ($row['address']??''));
    $amount  = isset($b['amount']) ? (float)$b['amount'] : (float)$row['amount'];
    $monthly = isset($b['monthly_amount']) ? (float)$b['monthly_amount'] : (float)$row['monthly_amount'];
    $assignee= trim($b['assigned_to'] ?? ($row['assigned_to']??''));
    $maps    = trim($b['maps_link'] ?? ($row['maps_link']??''));
    $db_pw   = trim($b['db_power'] ?? ($row['db_power']??''));
    $mac     = trim($b['mac_address'] ?? ($row['mac_address']??''));
    $router  = trim($b['router_name'] ?? ($row['router_name']??''));
    $uidasg  = trim($b['user_id_assigned'] ?? ($row['user_id_assigned']??''));
    if ($assignee) {
        $u = $pdo->prepare("SELECT id FROM users WHERE id=? AND tenant_id=? AND role='employee' AND active=1");
        $u->execute([$assignee, $tid]);
        if (!$u->fetch()) fail(400,'Invalid assignee');
    }
    $pdo->prepare("UPDATE installations SET customer_name=?,phone=?,address=?,maps_link=?,amount=?,monthly_amount=?,assigned_to=?,db_power=?,mac_address=?,router_name=?,user_id_assigned=?,updated_at=NOW() WHERE id=? AND tenant_id=?")
        ->execute([$name,$phone,$address,$maps?:null,$amount,$monthly,$assignee?:null,$db_pw?:null,$mac?:null,$router?:null,$uidasg?:null,$id,$tid]);
    ok();
}

case 'installations.verify': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400,'ID required');
    $row = $pdo->prepare("SELECT * FROM installations WHERE id=? AND tenant_id=?");
    $row->execute([$id, $tid]); $row = $row->fetch();
    if (!$row) fail(404,'Installation not found');
    if ($row['status'] === 'verified') fail(400,'Already verified');
    // Optional admin overrides on conversion
    $name    = trim($b['customer_name'] ?? $row['customer_name']);
    $phone   = trim($b['phone'] ?? $row['phone']);
    $address = trim($b['address'] ?? ($row['address']??''));
    $group   = trim($b['customer_group'] ?? '');
    // Default maps_link to the one captured at booking time if admin doesn't override
    $maps    = trim($b['maps_link'] ?? ($row['maps_link']??''));
    $monthly = (float)($b['monthly_amount'] ?? $row['monthly_amount']);
    // Setup amount IS the opening balance — same money. Use it unless admin overrides.
    $opening = isset($b['opening_balance']) ? (float)$b['opening_balance'] : (float)$row['amount'];
    $bsd     = trim($b['bill_start_date'] ?? '');
    $nba     = normalize_next_bill((string)($b['next_bill_at'] ?? ''));
    if ($monthly <= 0) fail(400,'Monthly amount must be positive');
    if ($nba === '') fail(400, 'Next bill date and time required');
    $cid = uid();
    $pdo->beginTransaction();
    try {
        $pdo->prepare("INSERT INTO customers (id,tenant_id,name,phone,address,customer_group,maps_link,package_amount,opening_balance,balance,is_recurring,bill_start_date,next_bill_at,db_power,mac_address,router_name,user_id_assigned,created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
            ->execute([$cid,$tid,$name,$phone,$address,$group?:null,$maps?:null,$monthly,$opening,$opening,1,$bsd?:null,$nba,$row['db_power'],$row['mac_address'],$row['router_name'],$row['user_id_assigned'],$me['id']]);
        $pdo->prepare("UPDATE installations SET status='verified',verified_at=NOW(),customer_id=? WHERE id=? AND tenant_id=?")
            ->execute([$cid,$id,$tid]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500,$e->getMessage());
    }
    ok(['customer_id'=>$cid]);
}

case 'installations.reject': {
    $me = need_admin($pdo);
    $b  = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400,'ID required');
    $pdo->prepare("UPDATE installations SET status='rejected',updated_at=NOW() WHERE id=? AND tenant_id=?")
        ->execute([$id, $me['tenant_id']]);
    ok();
}

case 'installations.delete': {
    $me = need_admin($pdo);
    $b  = body();
    $id = $b['id'] ?? '';
    if (!$id) fail(400,'ID required');
    $pdo->prepare("DELETE FROM installations WHERE id=? AND tenant_id=? AND status IN ('booked','rejected')")
        ->execute([$id, $me['tenant_id']]);
    ok();
}

// ════════════════════════════════════════════════════════════
// ATTENDANCE
// ════════════════════════════════════════════════════════════
case 'attendance.punch': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $today = today_ist();
    $row = $pdo->prepare("SELECT * FROM attendance WHERE user_id=? AND tenant_id=? AND date=?");
    $row->execute([$me['id'], $tid, $today]); $row = $row->fetch();
    if ($row && $row['punch_in']) fail(400, 'Already punched in today at '.date('h:i A', strtotime($row['punch_in'])));
    if ($row) {
        $pdo->prepare("UPDATE attendance SET punch_in=NOW(), status=IF(status='absent','pending',status) WHERE id=?")->execute([$row['id']]);
    } else {
        $pdo->prepare("INSERT INTO attendance (tenant_id, user_id, date, punch_in, status) VALUES (?, ?, ?, NOW(), 'pending')")
            ->execute([$tid, $me['id'], $today]);
    }
    ok(['punched_at'=>date('Y-m-d H:i:s')]);
}

case 'attendance.mark': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $user_id = $b['user_id'] ?? '';
    $date    = $b['date']    ?? '';
    $status  = $b['status']  ?? '';
    $note    = trim($b['note'] ?? '');
    $punch_time = trim($b['punch_time'] ?? '');
    if (!$user_id || !$date) fail(400, 'user_id and date required');
    if (!in_array($status, ['present','absent','holiday','pending'])) fail(400, 'invalid status');
    // Validate the user belongs to this tenant
    $u = $pdo->prepare("SELECT 1 FROM users WHERE id=? AND tenant_id=? LIMIT 1");
    $u->execute([$user_id, $tid]);
    if (!$u->fetch()) fail(404, 'Employee not found');
    $exists = $pdo->prepare("SELECT id FROM attendance WHERE user_id=? AND tenant_id=? AND date=?");
    $exists->execute([$user_id, $tid, $date]);
    if ($exists->fetch()) {
        $pdo->prepare("UPDATE attendance SET status=?, note=?, punch_time=?, approved_by=?, approved_at=NOW() WHERE user_id=? AND tenant_id=? AND date=?")
            ->execute([$status, $note?:null, $punch_time?:null, $me['id'], $user_id, $tid, $date]);
    } else {
        $pdo->prepare("INSERT INTO attendance (tenant_id, user_id, date, status, note, punch_time, approved_by, approved_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())")
            ->execute([$tid, $user_id, $date, $status, $note?:null, $punch_time?:null, $me['id']]);
    }
    ok();
}

case 'attendance.mark_holiday_all': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $date = $b['date'] ?? '';
    $note = trim($b['note'] ?? '');
    if (!$date) fail(400, 'date required');
    $emps = $pdo->prepare("SELECT id FROM users WHERE tenant_id=? AND role='employee' AND active=1");
    $emps->execute([$tid]); $emps = $emps->fetchAll();
    $count = 0;
    foreach ($emps as $e) {
        $exists = $pdo->prepare("SELECT id FROM attendance WHERE user_id=? AND tenant_id=? AND date=?");
        $exists->execute([$e['id'], $tid, $date]);
        if ($exists->fetch()) {
            $pdo->prepare("UPDATE attendance SET status='holiday', note=?, approved_by=?, approved_at=NOW() WHERE user_id=? AND tenant_id=? AND date=?")
                ->execute([$note?:null, $me['id'], $e['id'], $tid, $date]);
        } else {
            $pdo->prepare("INSERT INTO attendance (tenant_id, user_id, date, status, note, approved_by, approved_at) VALUES (?, ?, ?, 'holiday', ?, ?, NOW())")
                ->execute([$tid, $e['id'], $date, $note?:null, $me['id']]);
        }
        $count++;
    }
    ok(['count'=>$count]);
}

case 'attendance.month': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $user_id = $_GET['user_id'] ?? $me['id'];
    if ($me['role'] !== 'admin' && $user_id !== $me['id']) fail(403, 'Not allowed');
    // Validate target user is in this tenant (admin asking about an employee)
    $ck = $pdo->prepare("SELECT 1 FROM users WHERE id=? AND tenant_id=? LIMIT 1");
    $ck->execute([$user_id, $tid]);
    if (!$ck->fetch()) fail(404, 'User not found');
    $ym = $_GET['ym'] ?? date('Y-m');
    if (!preg_match('/^\d{4}-\d{2}$/', $ym)) fail(400, 'invalid ym');
    $start = $ym . '-01';
    $end   = date('Y-m-t', strtotime($start));
    $rows = $pdo->prepare("SELECT date, status, punch_in, punch_time, note, approved_at FROM attendance WHERE user_id=? AND tenant_id=? AND date BETWEEN ? AND ? ORDER BY date");
    $rows->execute([$user_id, $tid, $start, $end]);
    ok(['days'=>$rows->fetchAll(), 'today'=>today_ist()]);
}

case 'attendance.pending': {
    $me  = need_admin($pdo);
    $rows = $pdo->prepare("
        SELECT a.*, u.name AS user_name, u.username
        FROM attendance a
        JOIN users u ON u.id = a.user_id
        WHERE u.tenant_id=? AND a.status='pending' AND a.punch_in IS NOT NULL
        ORDER BY a.date DESC, a.punch_in DESC
    ");
    $rows->execute([$me['tenant_id']]);
    ok(['rows'=>$rows->fetchAll()]);
}

// ════════════════════════════════════════════════════════════
// LEDGER (Payroll)
// ════════════════════════════════════════════════════════════
case 'ledger.add': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $user_id = $b['user_id'] ?? '';
    $date    = $b['entry_date'] ?? today_ist();
    $type    = $b['type'] ?? '';
    $amount  = (float)($b['amount'] ?? 0);
    $note    = trim($b['note'] ?? '');
    if (!$user_id) fail(400, 'user_id required');
    if (!in_array($type, ['credit','debit'])) fail(400, 'type must be credit or debit');
    if ($amount <= 0) fail(400, 'amount must be > 0');
    $u = $pdo->prepare("SELECT id FROM users WHERE id=? AND tenant_id=?");
    $u->execute([$user_id, $tid]);
    if (!$u->fetch()) fail(400, 'invalid user');
    $pdo->prepare("INSERT INTO ledger (tenant_id, user_id, entry_date, type, amount, note, created_by) VALUES (?,?,?,?,?,?,?)")
        ->execute([$tid, $user_id, $date, $type, $amount, $note?:null, $me['id']]);
    ok();
}

case 'ledger.list': {
    $me  = need_auth($pdo);
    $tid = $me['tenant_id'];
    $user_id = $_GET['user_id'] ?? $me['id'];
    if ($me['role'] !== 'admin' && $user_id !== $me['id']) fail(403, 'Not allowed');
    // Validate target user is in this tenant
    $ck = $pdo->prepare("SELECT 1 FROM users WHERE id=? AND tenant_id=? LIMIT 1");
    $ck->execute([$user_id, $tid]);
    if (!$ck->fetch()) fail(404, 'User not found');
    $rows = $pdo->prepare("
        SELECT l.*, c.name AS created_by_name
        FROM ledger l LEFT JOIN users c ON c.id = l.created_by
        WHERE l.user_id=? AND l.tenant_id=? ORDER BY l.entry_date DESC, l.created_at DESC
    ");
    $rows->execute([$user_id, $tid]);
    $entries = $rows->fetchAll();
    $tot = $pdo->prepare("SELECT
        COALESCE(SUM(CASE WHEN type='credit' THEN amount ELSE 0 END),0) AS credit,
        COALESCE(SUM(CASE WHEN type='debit'  THEN amount ELSE 0 END),0) AS debit
        FROM ledger WHERE user_id=? AND tenant_id=?");
    $tot->execute([$user_id, $tid]); $tot = $tot->fetch();
    ok(['entries'=>$entries, 'credit'=>(float)$tot['credit'], 'debit'=>(float)$tot['debit']]);
}

case 'ledger.delete': {
    $me = need_admin($pdo);
    $b = body();
    $id = (int)($b['id'] ?? 0);
    if (!$id) fail(400, 'id required');
    $pdo->prepare("DELETE FROM ledger WHERE id=? AND tenant_id=?")->execute([$id, $me['tenant_id']]);
    ok();
}

// ════════════════════════════════════════════════════════════
// CUSTOMER GROUPS (predefined, per-tenant)
// ════════════════════════════════════════════════════════════
case 'groups.add': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $name = trim($b['name'] ?? '');
    if (!$name) fail(400, 'name required');
    if (mb_strlen($name) > 100) fail(400, 'name too long');
    try {
        $pdo->prepare("INSERT INTO customer_groups (tenant_id, name) VALUES (?,?)")->execute([$tid, $name]);
    } catch (Exception $e) {
        fail(400, 'Group already exists');
    }
    ok();
}

case 'groups.rename': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $id   = (int)($b['id'] ?? 0);
    $name = trim($b['name'] ?? '');
    if (!$id || !$name) fail(400, 'id and name required');
    $cur = $pdo->prepare("SELECT name FROM customer_groups WHERE id=? AND tenant_id=?");
    $cur->execute([$id, $tid]); $cur = $cur->fetch();
    if (!$cur) fail(404, 'Group not found');
    try {
        $pdo->beginTransaction();
        $pdo->prepare("UPDATE customer_groups SET name=? WHERE id=? AND tenant_id=?")->execute([$name, $id, $tid]);
        $pdo->prepare("UPDATE customers SET customer_group=? WHERE customer_group=? AND tenant_id=?")->execute([$name, $cur['name'], $tid]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(400, 'Rename failed (name in use?)');
    }
    ok();
}

// ════════════════════════════════════════════════════════════
// CUSTOMER BADGES (admin-set tags)
// ════════════════════════════════════════════════════════════
case 'customers.badge': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b  = body();
    $cid    = $b['customer_id'] ?? '';
    $code   = trim($b['badge_code'] ?? '');
    $action = $b['action'] ?? '';
    if (!$cid || !$code) fail(400, 'customer_id and badge_code required');
    if (!in_array($action, ['set','unset'], true)) fail(400, 'invalid action');
    if (!preg_match('/^[a-z_]{1,40}$/', $code)) fail(400, 'invalid badge code');
    // Validate the customer belongs to this tenant (prevents cross-tenant badge writes)
    $oc = $pdo->prepare("SELECT 1 FROM customers WHERE id=? AND tenant_id=? LIMIT 1");
    $oc->execute([$cid, $tid]);
    if (!$oc->fetch()) fail(404, 'Customer not found');

    if ($action === 'unset') {
        $pdo->prepare("DELETE FROM customer_badges WHERE customer_id=? AND badge_code=?")
            ->execute([$cid, $code]);
    } else {
        $expires = ($code === 'today') ? date('Y-m-d H:i:s', time() + 86400) : null;
        $pdo->prepare(
            "INSERT INTO customer_badges (tenant_id, customer_id, badge_code, set_by, expires_at)
             VALUES (?,?,?,?,?)
             ON DUPLICATE KEY UPDATE set_by=VALUES(set_by), set_at=NOW(), expires_at=VALUES(expires_at)"
        )->execute([$tid, $cid, $code, $me['id'], $expires]);
    }
    ok();
}

case 'groups.delete': {
    $me  = need_admin($pdo);
    $tid = $me['tenant_id'];
    $b = body();
    $id = (int)($b['id'] ?? 0);
    if (!$id) fail(400, 'id required');
    $cur = $pdo->prepare("SELECT name FROM customer_groups WHERE id=? AND tenant_id=?");
    $cur->execute([$id, $tid]); $cur = $cur->fetch();
    if (!$cur) ok();
    $pdo->beginTransaction();
    try {
        $pdo->prepare("UPDATE customers SET customer_group=NULL WHERE customer_group=? AND tenant_id=?")->execute([$cur['name'], $tid]);
        $pdo->prepare("DELETE FROM customer_groups WHERE id=? AND tenant_id=?")->execute([$id, $tid]);
        $pdo->commit();
    } catch (Exception $e) {
        $pdo->rollBack();
        fail(500, $e->getMessage());
    }
    ok();
}

default:
    fail(404,"Unknown action: $action");

}} catch (Exception $e) {
    http_response_code(500);
    echo json_encode(['error'=>$e->getMessage()]);
}
