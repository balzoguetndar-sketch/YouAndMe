<?php
// backend-php/src/Controllers/FilesController.php

require_once __DIR__ . '/../Response.php';
require_once __DIR__ . '/../Middleware/AuthMiddleware.php';

class FilesController {
    private const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2 Mo

    private array $config;
    private AuthMiddleware $auth;

    public function __construct(array $config) {
        $this->config = $config;
        $this->auth = new AuthMiddleware($config);
    }

    /**
     * POST /collaboration/files
     */
    public function upload(): void {
        $user = $this->auth->authenticate();
        $senderEmail = $user['email'];

        if (empty($_FILES['file'])) {
            Response::error('Aucun fichier reçu.', 400);
        }

        $file = $_FILES['file'];
        if ($file['error'] !== UPLOAD_ERR_OK) {
            Response::error('Erreur lors du transfert du fichier.', 400);
        }

        if ($file['size'] > self::MAX_FILE_SIZE) {
            Response::error('Le fichier dépasse la taille maximale autorisée (2 Mo).', 400);
        }

        $targetEmail = strtolower(trim((string)($_POST['targetEmail'] ?? '')));
        if (empty($targetEmail)) {
            Response::error('Destinataire requis.', 400);
        }

        $targetEmail = strtolower(trim($targetEmail));
        if (!filter_var($targetEmail, FILTER_VALIDATE_EMAIL) || $targetEmail === strtolower($senderEmail)) {
            Response::error('Destinataire invalide.', 400);
        }

        $room = $this->getRoomFolder($senderEmail, $targetEmail);
        $dir = __DIR__ . '/../../storage/files/' . $room;
        if (!is_dir($dir)) {
            if (!mkdir($dir, 0755, true) && !is_dir($dir)) {
                Response::error('Impossible de préparer le stockage des fichiers.', 500);
            }
        }

        $origName = basename((string)$file['name']);
        $safeName = preg_replace('/[^a-zA-Z0-9_\-\.]/', '_', $origName) ?: 'fichier';
        $fileId = bin2hex(random_bytes(8));
        $destPath = $dir . '/' . $fileId . '_' . $safeName;

        if (!move_uploaded_file($file['tmp_name'], $destPath)) {
            Response::error('Impossible d’enregistrer le fichier.', 500);
        }

        $storedName = $fileId . '_' . $safeName;
        $downloadUrl = "/api/collaboration/files?peer=" . urlencode($targetEmail) . "&file=" . urlencode($storedName);

        Response::json([
            'success'     => true,
            'fileName'    => $safeName,
            'fileSize'    => $file['size'],
            'downloadUrl' => $downloadUrl,
        ]);
    }

    /**
     * GET /collaboration/files
     */
    public function download(): void {
        $user = $this->auth->authenticate();
        $userEmail = $user['email'];

        $peerEmail = strtolower(trim((string)($_GET['peer'] ?? '')));
        $fileName = basename((string)($_GET['file'] ?? ''));

        if (!filter_var($peerEmail, FILTER_VALIDATE_EMAIL) || $peerEmail === strtolower($userEmail) || empty($fileName)) {
            Response::error('Paramètres de téléchargement invalides.', 400);
        }

        $room = $this->getRoomFolder($userEmail, $peerEmail);
        $filePath = __DIR__ . '/../../storage/files/' . $room . '/' . $fileName;
        if (!file_exists($filePath)) {
            Response::error('Fichier introuvable ou expiré.', 404);
        }

        header('Content-Type: application/octet-stream');
        header('Content-Disposition: attachment; filename="' . addslashes($fileName) . '"');
        header('Content-Length: ' . filesize($filePath));
        readfile($filePath);
        exit();
    }

    public function list(): void {
        $user = $this->auth->authenticate();
        $userEmail = strtolower(trim((string)$user['email']));
        $peerEmail = strtolower(trim((string)($_GET['peer'] ?? '')));

        if (!filter_var($peerEmail, FILTER_VALIDATE_EMAIL) || $peerEmail === $userEmail) {
            Response::error('Interlocuteur invalide.', 400);
        }

        $room = $this->getRoomFolder($userEmail, $peerEmail);
        $dir = __DIR__ . '/../../storage/files/' . $room;
        $files = [];

        if (is_dir($dir)) {
            $entries = scandir($dir);
            if ($entries === false) {
                Response::error('Impossible de lire les fichiers partagés.', 500);
            }

            foreach ($entries as $entry) {
                if ($entry === '.' || $entry === '..' || !is_file($dir . '/' . $entry)) {
                    continue;
                }

                $filePath = $dir . '/' . $entry;
                $fileName = preg_replace('/^[a-f0-9]{16}_/', '', $entry) ?: $entry;
                $downloadUrl = '/api/collaboration/files?peer=' . urlencode($peerEmail) . '&file=' . urlencode($entry);
                $mime = mime_content_type($filePath);

                $files[] = [
                    'id' => $entry,
                    'name' => $fileName,
                    'path' => $entry,
                    'size' => filesize($filePath),
                    'contentType' => $mime ?: 'application/octet-stream',
                    'createdAt' => date(DATE_ATOM, (int)filemtime($filePath)),
                    'url' => $downloadUrl,
                    'downloadUrl' => $downloadUrl,
                ];
            }
        }

        usort($files, static fn(array $a, array $b): int => strcmp($b['createdAt'], $a['createdAt']));
        Response::json(['files' => $files]);
    }

    private function getRoomFolder(string $email1, string $email2): string {
        $k1 = hash('sha256', $email1);
        $k2 = hash('sha256', $email2);
        $keys = [$k1, $k2];
        sort($keys);
        return $keys[0] . '--' . $keys[1];
    }
}

