-- PREPARED ONLY. Do not run without a separately approved deployment.
-- Preflight first: verify the target database, confirm users is InnoDB, users.id is signed INT,
-- and confirm password_reset_challenges does not already exist. Take and verify a current backup.
-- This migration adds one table only; it does not alter users or existing application data.

USE handmade_shop;

CREATE TABLE password_reset_challenges (
    email_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    user_id INT NULL,
    otp_salt CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    otp_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    failed_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    window_started_at DATETIME(3) NOT NULL,
    requests_in_window TINYINT UNSIGNED NOT NULL DEFAULT 0,
    resend_after DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    reset_token_salt CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL,
    reset_token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    reset_token_expires_at DATETIME(3) NULL,
    verified_at DATETIME(3) NULL,
    consumed_at DATETIME(3) NULL,
    updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (email_digest),
    KEY idx_password_reset_updated_at (updated_at),
    KEY idx_password_reset_user_id (user_id),
    CONSTRAINT fk_password_reset_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON UPDATE RESTRICT ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
