<?php
// backend-php/src/Controllers/BannersController.php

require_once __DIR__ . '/../Database.php';
require_once __DIR__ . '/../Response.php';
require_once __DIR__ . '/../Middleware/AuthMiddleware.php';

class BannersController {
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
     * GET /banners
     * Récupère les bannières actives pour l'affichage public
     */
    public function listPublic(): void {
        $stmt = $this->pdo->query('
            SELECT id, title, image_url, target_url, display_order
            FROM banners
            WHERE active = 1
              AND (COALESCE(amount_due, 0) <= 0 OR payment_status = \'paid\')
            ORDER BY display_order ASC, created_at DESC
        ');
        $banners = $stmt->fetchAll();

        Response::json(['banners' => $banners ?: []]);
    }

    /**
     * GET /admin/banners
     * Récupère toutes les bannières pour le panneau d'administration
     */
    public function listAdmin(): void {
        $this->requireAdmin();

        $stmt = $this->pdo->query('SELECT * FROM banners ORDER BY created_at DESC');
        $banners = $stmt->fetchAll();

        Response::json(['banners' => $banners ?: []]);
    }

    /**
     * POST /admin/banners
     */
    public function create(): void {
        $this->requireAdmin();

        $data = $this->getJsonInput();
        $title = trim((string)($data['title'] ?? ''));
        $imageUrl = trim((string)($data['image_url'] ?? ''));
        $targetUrl = trim((string)($data['target_url'] ?? ''));
        $advertiserEmail = strtolower(trim((string)($data['advertiser_email'] ?? '')));
        $durationType = trim((string)($data['duration_type'] ?? ''));
        $durationValue = filter_var($data['duration_value'] ?? null, FILTER_VALIDATE_INT);
        $amountDue = (float)($data['amount_due'] ?? 0.0);
        $durationTypes = ['day', 'week', 'month'];

        if (
            $title === ''
            || $imageUrl === ''
            || strlen($title) > 255
            || strlen($imageUrl) > 3_000_000
            || !filter_var($advertiserEmail, FILTER_VALIDATE_EMAIL)
            || !in_array($durationType, $durationTypes, true)
            || $durationValue === false
            || $durationValue < 1
            || $amountDue <= 0
        ) {
            Response::error('Informations de bannière invalides.', 400);
        }

        $domain = substr(strrchr($advertiserEmail, '@'), 1);
        if (!checkdnsrr($domain, 'MX') && !checkdnsrr($domain, 'A')) {
            Response::error('Le domaine de l’annonceur ne possède aucun serveur de messagerie valide.', 400);
        }

        $id = $this->generateUuid();
        $now = date('Y-m-d H:i:s');
        $stmt = $this->pdo->prepare('
            INSERT INTO banners (
                id, title, image_url, target_url, advertiser_email,
                duration_type, duration_value, active, payment_status,
                amount_due, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, "pending", ?, ?, ?)
        ');
        $stmt->execute([
            $id,
            $title,
            $imageUrl,
            $targetUrl ?: null,
            $advertiserEmail,
            $durationType,
            $durationValue,
            $amountDue,
            $now,
            $now,
        ]);

        Response::json(['success' => true, 'id' => $id]);
    }

    /**
     * PUT /admin/banners
     */
    public function update(): void {
        $this->requireAdmin();

        $data = $this->getJsonInput();
        $id = trim((string)($data['id'] ?? ''));

        if (empty($id)) {
            Response::error('Identifiant de la bannière requis.', 400);
        }

        $requestedActive = null;
        if (array_key_exists('active', $data)) {
            if (!is_bool($data['active']) && !in_array($data['active'], [0, 1, '0', '1'], true)) {
                Response::error('Statut de publication invalide.', 400);
            }
            $requestedActive = (bool)$data['active'];
        }

        $requestedPaymentStatus = null;
        if (array_key_exists('payment_status', $data)) {
            if (!in_array($data['payment_status'], ['paid', 'pending'], true)) {
                Response::error('Statut de paiement invalide.', 400);
            }
            $requestedPaymentStatus = $data['payment_status'];
        }

        $fields = [];
        $params = [];

        if (isset($data['title'])) {
            $fields[] = 'title = ?';
            $params[] = trim((string)$data['title']);
        }
        if (isset($data['image_url'])) {
            $fields[] = 'image_url = ?';
            $params[] = trim((string)$data['image_url']);
        }
        if (isset($data['target_url'])) {
            $fields[] = 'target_url = ?';
            $params[] = trim((string)$data['target_url']);
        }
        if ($requestedActive !== null || $requestedPaymentStatus !== null) {
            $stmt = $this->pdo->prepare('
                SELECT active, payment_status, amount_due
                FROM banners
                WHERE id = ?
            ');
            $stmt->execute([$id]);
            $banner = $stmt->fetch();

            if (!$banner) {
                Response::error('Bannière introuvable.', 404);
            }

            $currentActive = (int)$banner['active'] === 1;
            $nextActive = $requestedActive ?? $currentActive;
            $nextPaymentStatus = $requestedPaymentStatus ?? (string)$banner['payment_status'];
            $requiresPayment = (float)($banner['amount_due'] ?? 0) > 0;

            if ($requiresPayment && $nextActive && $nextPaymentStatus !== 'paid') {
                if ($requestedActive === true) {
                    Response::error('Le paiement doit être confirmé avant la mise en ligne.', 409);
                }
                $nextActive = false;
            }

            if ($requestedActive !== null || $nextActive !== $currentActive) {
                $fields[] = 'active = ?';
                $params[] = (int)$nextActive;
            }
            if ($requestedPaymentStatus !== null) {
                $fields[] = 'payment_status = ?';
                $params[] = $requestedPaymentStatus;
            }
        }

        if (empty($fields)) {
            Response::error('Aucun champ à mettre à jour.', 400);
        }

        $fields[] = 'updated_at = ?';
        $params[] = date('Y-m-d H:i:s');
        $params[] = $id;

        $sql = 'UPDATE banners SET ' . implode(', ', $fields) . ' WHERE id = ?';
        $stmt = $this->pdo->prepare($sql);
        $stmt->execute($params);

        Response::json(['success' => true]);
    }

    /**
     * DELETE /admin/banners
     */
    public function delete(): void {
        $this->requireAdmin();

        $data = $this->getJsonInput();
        $id = trim((string)($data['id'] ?? ''));

        if (empty($id)) {
            Response::error('Identifiant requis.', 400);
        }

        $stmt = $this->pdo->prepare('DELETE FROM banners WHERE id = ?');
        $stmt->execute([$id]);

        Response::json(['success' => true]);
    }

    private function requireAdmin(): array {
        $user = $this->auth->authenticate();
        if ($user['email'] !== $this->adminEmail) {
            Response::error('Accès refusé. Administrateur requis.', 403);
        }
        return $user;
    }

    private function getJsonInput(): array {
        $raw = file_get_contents('php://input');
        $data = json_decode($raw, true);
        return is_array($data) ? $data : [];
    }

    private function generateUuid(): string {
        $data = random_bytes(16);
        $data[6] = chr(ord($data[6]) & 0x0f | 0x40);
        $data[8] = chr(ord($data[8]) & 0x3f | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($data), 4));
    }
}

