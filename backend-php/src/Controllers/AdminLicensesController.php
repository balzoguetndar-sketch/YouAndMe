<?php
// backend-php/src/Controllers/AdminLicensesController.php

require_once __DIR__ . '/../Database.php';
require_once __DIR__ . '/../Response.php';

class AdminLicensesController {
    private PDO $pdo;
    private array $config;

    public function __construct(array $config) {
        $this->config = $config;
        $this->pdo = Database::getConnection($config);
    }

    public function handle(): void {
        if (!$this->isAdminRequest()) {
            Response::error('Non autorisé.', 401);
        }

        $data = $this->getJsonInput();
        $action = strtolower(trim((string)($data['action'] ?? '')));
        $email = strtolower(trim((string)($data['email'] ?? '')));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            Response::error('Email invalide.', 400);
        }

        if ($action === 'reset_quota') {
            $this->resetQuota($email);
        }

        if ($action !== 'assign_license') {
            Response::error('Action de licence invalide.', 400);
        }

        $plans = [
            '7euro' => 'ad_supported',
            'ad_supported' => 'ad_supported',
            '12euro' => 'no_ads',
            'no_ads' => 'no_ads',
            '50euro' => 'supporter',
            'supporter' => 'supporter',
        ];
        $plan = strtolower(trim((string)($data['planType'] ?? $data['plan'] ?? '')));
        $licenseTier = $plans[$plan] ?? null;
        if ($licenseTier === null) {
            Response::error('Formule de licence invalide.', 400);
        }

        $paymentReference = trim((string)($data['paymentReference'] ?? ''));
        if ($paymentReference === '') {
            $paymentReference = 'admin-rectification-' . (int)round(microtime(true) * 1000);
        }
        if (strlen($paymentReference) > 100) {
            Response::error('Référence de paiement trop longue.', 400);
        }

        $this->assignLicense($email, $licenseTier, $paymentReference);
    }

    private function resetQuota(string $email): void {
        $driver = $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $stmt = $this->pdo->prepare('
                INSERT INTO user_usage (email, usage_count)
                VALUES (?, 0)
                ON CONFLICT(email) DO UPDATE SET
                    usage_count = 0,
                    updated_at = CURRENT_TIMESTAMP
            ');
        } else {
            $stmt = $this->pdo->prepare('
                INSERT INTO user_usage (email, usage_count)
                VALUES (?, 0)
                ON DUPLICATE KEY UPDATE
                    usage_count = 0,
                    updated_at = CURRENT_TIMESTAMP
            ');
        }
        $stmt->execute([$email]);

        Response::json([
            'success' => true,
            'email' => $email,
            'message' => "Quota remis à zéro pour $email. L’utilisateur peut maintenant reprendre normalement.",
        ]);
    }

    private function assignLicense(string $email, string $licenseTier, string $paymentReference): void {
        $stmt = $this->pdo->prepare('
            SELECT license_key, license_tier, licensed_until
            FROM user_usage
            WHERE email = ?
        ');
        $stmt->execute([$email]);
        $existingUsage = $stmt->fetch() ?: null;

        $now = new DateTimeImmutable('now', new DateTimeZone('UTC'));
        $expiresAt = null;
        $licensedUntil = null;

        if ($licenseTier !== 'supporter') {
            $expiresAt = $this->getNextAnnualExpiry($existingUsage, $now);
            $licensedUntil = $expiresAt->format('Y-m-d H:i:s');
            $licenseKey = 'manual-annual:' . $expiresAt->format('Y-m-d\TH:i:s.000\Z') . '|' . $paymentReference;
        } else {
            $licenseKey = 'manual-supporter:' . $paymentReference;
        }

        $advertisingEnabled = $licenseTier === 'ad_supported' ? 1 : 0;
        $updatedAt = $now->format('Y-m-d H:i:s');
        $driver = $this->pdo->getAttribute(PDO::ATTR_DRIVER_NAME);
        if ($driver === 'sqlite') {
            $sql = '
                INSERT INTO user_usage (
                    email, usage_count, has_license, license_key, license_tier,
                    license_status, licensed_until, quota_unlimited, advertising_enabled, updated_at
                ) VALUES (?, 0, 1, ?, ?, "active", ?, 1, ?, ?)
                ON CONFLICT(email) DO UPDATE SET
                    usage_count = excluded.usage_count,
                    has_license = excluded.has_license,
                    license_key = excluded.license_key,
                    license_tier = excluded.license_tier,
                    license_status = excluded.license_status,
                    licensed_until = excluded.licensed_until,
                    quota_unlimited = excluded.quota_unlimited,
                    advertising_enabled = excluded.advertising_enabled,
                    updated_at = excluded.updated_at
            ';
        } else {
            $sql = '
                INSERT INTO user_usage (
                    email, usage_count, has_license, license_key, license_tier,
                    license_status, licensed_until, quota_unlimited, advertising_enabled, updated_at
                ) VALUES (?, 0, 1, ?, ?, "active", ?, 1, ?, ?)
                ON DUPLICATE KEY UPDATE
                    usage_count = VALUES(usage_count),
                    has_license = VALUES(has_license),
                    license_key = VALUES(license_key),
                    license_tier = VALUES(license_tier),
                    license_status = VALUES(license_status),
                    licensed_until = VALUES(licensed_until),
                    quota_unlimited = VALUES(quota_unlimited),
                    advertising_enabled = VALUES(advertising_enabled),
                    updated_at = VALUES(updated_at)
            ';
        }
        $this->pdo->prepare($sql)->execute([
            $email,
            $licenseKey,
            $licenseTier,
            $licensedUntil,
            $advertisingEnabled,
            $updatedAt,
        ]);

        $planType = $licenseTier === 'ad_supported'
            ? '7euro'
            : ($licenseTier === 'no_ads' ? '12euro' : '50euro');
        $expiresAtIso = $expiresAt === null
            ? null
            : $expiresAt->format('Y-m-d\TH:i:s.000\Z');
        $message = $expiresAt === null
            ? 'Licence 50 € + (Soutien permanent à vie) activée.'
            : sprintf(
                'Licence %s activée jusqu’au %s.',
                $planType === '7euro' ? '7 € (avec pub)' : '12 € (sans pub)',
                $expiresAt->format('d/m/Y')
            );

        Response::json([
            'success' => true,
            'email' => $email,
            'plan' => $licenseTier,
            'planType' => $planType,
            'expiresAt' => $expiresAtIso,
            'message' => $message,
        ]);
    }

    private function getNextAnnualExpiry(?array $existingUsage, DateTimeImmutable $now): DateTimeImmutable {
        $previousExpiry = null;
        if ($existingUsage !== null) {
            if (
                in_array($existingUsage['license_tier'] ?? '', ['ad_supported', 'no_ads'], true)
                && !empty($existingUsage['licensed_until'])
            ) {
                $previousExpiry = new DateTimeImmutable(
                    (string)$existingUsage['licensed_until'],
                    new DateTimeZone('UTC')
                );
            }

            $licenseKey = (string)($existingUsage['license_key'] ?? '');
            if (preg_match('/^(?:stripe-annual:|manual-annual:)([^|]+)/', $licenseKey, $matches)) {
                $keyExpiry = new DateTimeImmutable($matches[1], new DateTimeZone('UTC'));
                if ($previousExpiry === null || $keyExpiry > $previousExpiry) {
                    $previousExpiry = $keyExpiry;
                }
            }
        }

        $startDate = $previousExpiry !== null && $previousExpiry > $now
            ? $previousExpiry
            : $now;

        return $startDate->modify('+1 year');
    }

    private function isAdminRequest(): bool {
        $token = $_COOKIE['yam_admin_session'] ?? '';
        if (!$token && preg_match('/^Bearer\s+(.+)$/i', $_SERVER['HTTP_AUTHORIZATION'] ?? '', $matches)) {
            $token = trim($matches[1]);
        }

        $parts = explode('.', $token);
        if (count($parts) !== 2) {
            return false;
        }

        [$payloadB64, $signatureB64] = $parts;
        $secret = $this->config['app']['secret_key']
            ?? '9e6f3b48c12a7d0e5f9182374bca5e6f1029384756abcdef0123456789abcdef';
        $key = "$secret:youandme-admin-session-v1";
        $expectedSignature = rtrim(
            strtr(base64_encode(hash_hmac('sha256', $payloadB64, $key, true)), '+/', '-_'),
            '='
        );
        if (!hash_equals($expectedSignature, $signatureB64)) {
            return false;
        }

        $payloadJson = base64_decode(strtr($payloadB64, '-_', '+/'));
        $payload = $payloadJson === false ? null : json_decode($payloadJson, true);
        $adminEmail = strtolower(trim((string)($this->config['app']['admin_email'] ?? 'balzoguetndar@gmail.com')));
        $expiry = (int)($payload['expiresAt'] ?? $payload['exp'] ?? 0);

        return is_array($payload)
            && strtolower(trim((string)($payload['email'] ?? ''))) === $adminEmail
            && $expiry > time();
    }

    private function getJsonInput(): array {
        $data = json_decode((string)file_get_contents('php://input'), true);
        return is_array($data) ? $data : [];
    }
}
