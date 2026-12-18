<?php
// backend-php/src/Controllers/LogsController.php

require_once __DIR__ . '/../Database.php';
require_once __DIR__ . '/../Response.php';
require_once __DIR__ . '/../Middleware/AuthMiddleware.php';

class LogsController {
    private const DEDUPE_WINDOW_SECONDS = 30;
    private const RETENTION_SECONDS = 48 * 60 * 60;

    private array $config;
    private PDO $pdo;
    private AuthMiddleware $auth;
    private string $adminEmail;

    public function __construct(array $config) {
        $this->config = $config;
        $this->pdo = Database::getConnection($config);
        $this->auth = new AuthMiddleware($config);
        $this->adminEmail = strtolower($config['app']['admin_email'] ?? 'balzoguetndar@gmail.com');
    }

    /**
     * POST /log-connection
     */
    public function logConnection(): void {
        $data = $this->getJsonInput();
        $user = $this->auth->authenticate();
        $callerEmail = strtolower(trim((string)$user['email']));
        $requestedEmail = strtolower(trim((string)($data['email'] ?? $data['caller'] ?? $callerEmail)));
        if ($requestedEmail !== $callerEmail) {
            Response::error('L’adresse ne correspond pas à la session authentifiée.', 403);
        }

        $calleeEmail = strtolower(trim((string)($data['callee'] ?? $data['target'] ?? '')));
        $status = trim((string)($data['status'] ?? 'connected'));
        $clientIp = $this->getClientIp();

        if (empty($calleeEmail)) {
            $calleeEmail = 'session';
        }

        // Déduplication dans la fenêtre des 30 dernières secondes
        $windowAgo = date('Y-m-d H:i:s', time() - self::DEDUPE_WINDOW_SECONDS);
        $stmtCheck = $this->pdo->prepare('
            SELECT id FROM connection_logs
            WHERE caller_email = ? AND callee_email = ? AND created_at >= ?
            LIMIT 1
        ');
        $stmtCheck->execute([$callerEmail, $calleeEmail, $windowAgo]);
        if ($stmtCheck->fetch()) {
            Response::json(['success' => true, 'deduped' => true]);
        }

        $stmt = $this->pdo->prepare('
            INSERT INTO connection_logs (caller_email, callee_email, status, ip_address, created_at)
            VALUES (?, ?, ?, ?, ?)
        ');
        $stmt->execute([$callerEmail, $calleeEmail, $status, $clientIp, date('Y-m-d H:i:s')]);

        Response::json(['success' => true]);
    }

    /**
     * GET /admin/logs
     */
    public function listAdmin(): void {
        $this->authorizeAdminAccess();

        $cutoff = date('Y-m-d H:i:s', time() - self::RETENTION_SECONDS);
        $this->deleteOlderThan($cutoff);

        $limit = min(500, max(10, (int)($_GET['limit'] ?? 100)));
        $stmt = $this->pdo->prepare('
            SELECT * FROM connection_logs
            WHERE created_at >= ?
            ORDER BY created_at DESC
            LIMIT ?
        ');
        $stmt->bindValue(1, $cutoff, PDO::PARAM_STR);
        $stmt->bindValue(2, $limit, PDO::PARAM_INT);
        $stmt->execute();
        $logs = $stmt->fetchAll();

        Response::json(['logs' => $logs ?: []]);
    }

    /**
     * DELETE ou POST /admin/logs
     */
    public function purgeAdmin(): void {
        $this->authorizeAdminAccess();

        $data = $this->getJsonInput();
        $action = $data['action'] ?? '';

        if ($action === 'deleteOne') {
            $logId = filter_var($data['id'] ?? null, FILTER_VALIDATE_INT);
            if ($logId === false || $logId < 1) {
                Response::error('Identifiant de log invalide.', 400);
            }

            $stmt = $this->pdo->prepare('DELETE FROM connection_logs WHERE id = ?');
            $stmt->execute([$logId]);
            Response::json(['success' => true, 'message' => 'Log supprimé avec succès.']);
        }

        if ($action === 'purge24h') {
            $cutoff = date('Y-m-d H:i:s', time() - 86400);
            $deleted = $this->deleteOlderThan($cutoff);
            Response::json(['success' => true, 'message' => "Logs de plus de 24 heures purgés : $deleted."]);
        }

        if ($action === 'purgeRange') {
            $startDate = $data['startDate'] ?? null;
            $endDate = $data['endDate'] ?? null;
            if (!is_string($startDate) || !is_string($endDate)) {
                Response::error('Dates requises.', 400);
            }

            $start = DateTimeImmutable::createFromFormat('!Y-m-d', $startDate);
            $startErrors = DateTimeImmutable::getLastErrors();
            $end = DateTimeImmutable::createFromFormat('!Y-m-d', $endDate);
            $endErrors = DateTimeImmutable::getLastErrors();
            if (
                !$start
                || !$end
                || ($startErrors !== false && ($startErrors['warning_count'] > 0 || $startErrors['error_count'] > 0))
                || ($endErrors !== false && ($endErrors['warning_count'] > 0 || $endErrors['error_count'] > 0))
                || $start > $end
            ) {
                Response::error('Période de dates invalide.', 400);
            }

            $startAt = $start->format('Y-m-d') . ' 00:00:00';
            $endAt = $end->format('Y-m-d') . ' 23:59:59';
            $stmt = $this->pdo->prepare('DELETE FROM connection_logs WHERE created_at >= ? AND created_at <= ?');
            $stmt->execute([$startAt, $endAt]);
            Response::json(['success' => true, 'message' => 'Logs de la période purgés.']);
        }

        if ($action === 'purgeAll' || isset($_GET['all'])) {
            $this->pdo->exec('DELETE FROM connection_logs');
            Response::json(['success' => true, 'message' => 'Tous les journaux de connexion ont été supprimés.']);
        }

        if ($action !== '') {
            Response::error('Action non reconnue.', 400);
        }

        $days = isset($_GET['days']) ? max(1, (int)$_GET['days']) : 2;
        $threshold = date('Y-m-d H:i:s', time() - ($days * 86400));
        $deleted = $this->deleteOlderThan($threshold);

        Response::json(['success' => true, 'message' => "Logs antérieurs à $days jours purgés : $deleted."]);
    }

    private function authorizeAdminAccess(): void {
        $clientIp = $_SERVER['REMOTE_ADDR'] ?? '';
        $isLocal = in_array($clientIp, ['127.0.0.1', '::1', 'localhost'], true) ||
                   preg_match('/^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/', $clientIp);

        if (!$isLocal) {
            $user = $this->auth->authenticate();
            if ($user['email'] !== $this->adminEmail) {
                Response::error('Accès refusé. Administrateur requis.', 403);
            }
        }
    }

    private function deleteOlderThan(string $cutoff): int {
        $stmt = $this->pdo->prepare('DELETE FROM connection_logs WHERE created_at < ?');
        $stmt->execute([$cutoff]);
        return $stmt->rowCount();
    }

    private function getClientIp(): string {
        $headers = ['HTTP_CF_CONNECTING_IP', 'HTTP_X_FORWARDED_FOR', 'REMOTE_ADDR'];
        foreach ($headers as $header) {
            if (!empty($_SERVER[$header])) {
                $ips = explode(',', $_SERVER[$header]);
                return trim($ips[0]);
            }
        }
        return '0.0.0.0';
    }

    private function getJsonInput(): array {
        $raw = file_get_contents('php://input');
        $data = json_decode($raw, true);
        return is_array($data) ? $data : [];
    }
}

