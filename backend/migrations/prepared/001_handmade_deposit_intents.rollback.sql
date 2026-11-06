-- MANUAL ROLLBACK ONLY. Never run automatically.
-- This intentionally refuses to drop the table if it contains any deposit/audit data.
DELIMITER //
CREATE PROCEDURE preflight_rollback_handmade_deposit_intents()
BEGIN
    DECLARE v_count BIGINT DEFAULT 0;
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'handmade_deposit_intents'
    ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Deposit intent table does not exist; nothing to roll back.';
    END IF;
    SELECT COUNT(*) INTO v_count FROM handmade_deposit_intents;
    IF v_count <> 0 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Table contains audit/business rows; use a forward fix and preserve all records.';
    END IF;
END//
DELIMITER ;
CALL preflight_rollback_handmade_deposit_intents();
DROP PROCEDURE preflight_rollback_handmade_deposit_intents;
DROP TABLE handmade_deposit_intents;
