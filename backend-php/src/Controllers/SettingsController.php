<?php
// backend-php/src/Controllers/SettingsController.php

require_once __DIR__ . '/../Database.php';
require_once __DIR__ . '/../Response.php';
require_once __DIR__ . '/../Middleware/AuthMiddleware.php';

class SettingsController {
    private PDO $pdo;
    private AuthMiddleware $auth;
    private string $adminEmail;

    public function __construct(array $config) {
        $this->pdo = Database::getConnection($config);
        $this->auth = new AuthMiddleware($config);
        $this->adminEmail = strtolower(trim((string)($config['app']['admin_email'] ?? 'balzoguetndar@gmail.com')));
    }

    public function getRoomSettings(): void {
        $this->auth->authenticate();
        $stmt = $this->pdo->prepare('SELECT setting_value FROM room_settings WHERE setting_key = ?');
        $stmt->execute(['showPricing']);
        $value = $stmt->fetchColumn();

        Response::json(['showPricing' => $value === false ? true : $value === 'true']);
    }

    public function updateRoomSettings(): void {
        $user = $this->auth->authenticate();
        if (strtolower(trim((string)$user['email'])) !== $this->adminEmail) {
            Response::error('Accès refusé. Administrateur requis.', 403);
        }

        $data = json_decode((string)file_get_contents('php://input'), true);
        if (!is_array($data) || !is_bool($data['showPricing'] ?? null)) {
            Response::error('Réglage de salle invalide.', 400);
        }

        $stmt = $this->pdo->prepare('
            REPLACE INTO room_settings (setting_key, setting_value, updated_at)
            VALUES (?, ?, ?)
        ');
        $stmt->execute([
            'showPricing',
            $data['showPricing'] ? 'true' : 'false',
            date('Y-m-d H:i:s'),
        ]);

        Response::json(['success' => true]);
    }
}
