-- DRAFT ONLY / NOT APPROVED / NOT EXECUTED. Target handmade_shop:3306.
-- Do NOT run as a single migration. Verify identity, restored backup, maintenance,
-- exact current metadata, duplicates/orphans and code prerequisites first.
-- MariaDB DDL auto-commits. No automatic DROP TABLE or data rollback is provided.
-- Preserve existing rows, users.role ENUM, passwords, secrets, TIMESTAMP and defaults.

-- Preflight SELECT examples: must return zero conflicting/orphan rows.
SELECT order_id,COUNT(*) FROM payments GROUP BY order_id HAVING COUNT(*)>1;
SELECT p.id FROM payments p LEFT JOIN orders o ON o.id=p.order_id WHERE o.id IS NULL;
SELECT id FROM payments WHERE amount<=0 OR (status='paid' AND paid_at IS NULL) OR (status<>'paid' AND paid_at IS NOT NULL);

-- Supporting compound keys for NEW scoped FKs. Existing keys are retained.
ALTER TABLE users ADD UNIQUE INDEX uq_p1_users_role (id,role);
ALTER TABLE custom_requests ADD UNIQUE INDEX uq_p1_request_owner (id,user_id);
ALTER TABLE design_samples ADD UNIQUE INDEX uq_p1_design_scope (id,custom_request_id);
ALTER TABLE quotations ADD UNIQUE INDEX uq_p1_quote_scope (id,custom_request_id);
ALTER TABLE orders ADD UNIQUE INDEX uq_p1_order_scope (id,custom_request_id);

-- Multi-payment additions: old rows remain NULL in all four new columns.
ALTER TABLE payments
 ADD COLUMN payment_stage ENUM('deposit','balance','full') NULL DEFAULT NULL,
 ADD COLUMN confirmed_by BIGINT NULL DEFAULT NULL,
 ADD COLUMN confirmation_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL DEFAULT NULL,
 ADD COLUMN confirmation_paid_before DECIMAL(12,2) NULL DEFAULT NULL;
ALTER TABLE payments ADD INDEX idx_p1_payments_order (order_id);
ALTER TABLE payments ADD UNIQUE INDEX uq_p1_payment_stage (order_id,payment_stage);
ALTER TABLE payments ADD UNIQUE INDEX uq_p1_payment_confirmation (confirmation_key);
-- Only AFTER indexes/backup/post-check and explicit approval: this changes cardinality.
ALTER TABLE payments DROP INDEX uq_payments_order;

-- NEW V2 tables; no copy of test records/IDs/AUTO_INCREMENT counters.
-- Actor role below is explicitly typed to match ORIGINAL users.role ENUM.
-- Requires repository appendEvent to write actor_user_role for human events.

CREATE TABLE `handmade_workflows` (
  `custom_request_id` bigint(20) NOT NULL,
  `customer_id` int(11) NOT NULL,
  `workflow_version` int(11) NOT NULL CHECK (`workflow_version` = 2),
  `origin` varchar(40) NOT NULL CHECK (`origin` = 'new_ai_request'),
  `phase` varchar(40) NOT NULL,
  `revision` bigint(20) NOT NULL CHECK (`revision` >= 0),
  `initialized_at` datetime(3) NOT NULL,
  `updated_at` datetime(3) NOT NULL,
  `workflow_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`workflow_json`)),
  `evidence_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`evidence_json`)),
  `system_principals_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`system_principals_json`)),
  PRIMARY KEY (`custom_request_id`),
  UNIQUE KEY `uq_hw_owner` (`custom_request_id`,`customer_id`),
  KEY `fk_hw_customer` (`customer_id`),
  CONSTRAINT `fk_hw_customer` FOREIGN KEY (`customer_id`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_hw_owner` FOREIGN KEY (`custom_request_id`, `customer_id`) REFERENCES `custom_requests` (`id`, `user_id`),
  CONSTRAINT `ck_hw_checkpoint` CHECK (json_type(`workflow_json`) = 'OBJECT' and json_type(`evidence_json`) = 'OBJECT' and json_type(`system_principals_json`) = 'ARRAY' and json_contains_path(`workflow_json`,'all','$.workflow_version','$.origin','$.custom_request_id','$.customer_id','$.phase','$.revision') = 1 and json_unquote(json_extract(`workflow_json`,'$.workflow_version')) = '2' and convert(json_unquote(json_extract(`workflow_json`,'$.origin')) using utf8mb4) = `origin` and convert(json_unquote(json_extract(`workflow_json`,'$.custom_request_id')) using utf8mb4) = cast(`custom_request_id` as char charset utf8mb4) and convert(json_unquote(json_extract(`workflow_json`,'$.customer_id')) using utf8mb4) = cast(`customer_id` as char charset utf8mb4) and convert(json_unquote(json_extract(`workflow_json`,'$.phase')) using utf8mb4) = `phase` and convert(json_unquote(json_extract(`workflow_json`,'$.revision')) using utf8mb4) = cast(`revision` as char charset utf8mb4))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `handmade_ai_batches` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `custom_request_id` bigint(20) NOT NULL,
  `workflow_version` int(11) NOT NULL DEFAULT 2 CHECK (`workflow_version` = 2),
  `attempt_no` int(11) NOT NULL CHECK (`attempt_no` > 0),
  `generation_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `prompt` text NOT NULL,
  `status` varchar(20) NOT NULL CHECK (`status` in ('generating','ready','failed')),
  `provider` varchar(40) NOT NULL,
  `model` varchar(80) NOT NULL,
  `provider_request_id` varchar(150) DEFAULT NULL,
  `error_code` varchar(60) DEFAULT NULL,
  `is_demo` tinyint(4) NOT NULL DEFAULT 0 CHECK (`is_demo` in (0,1)),
  `created_at` datetime(3) NOT NULL,
  `started_at` datetime(3) NOT NULL,
  `finished_at` datetime(3) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_hb_attempt` (`custom_request_id`,`attempt_no`),
  UNIQUE KEY `uq_hb_generation` (`generation_key`),
  UNIQUE KEY `uq_hb_scope` (`custom_request_id`,`id`),
  CONSTRAINT `fk_hb_workflow` FOREIGN KEY (`custom_request_id`) REFERENCES `handmade_workflows` (`custom_request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `handmade_ai_options` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `custom_request_id` bigint(20) NOT NULL,
  `batch_id` bigint(20) NOT NULL,
  `option_number` int(11) NOT NULL CHECK (`option_number` between 1 and 3),
  `image_url` varchar(500) NOT NULL,
  `selected_at` datetime(3) DEFAULT NULL,
  `mime_type` varchar(60) NOT NULL,
  `is_demo` tinyint(4) NOT NULL DEFAULT 0 CHECK (`is_demo` in (0,1)),
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ho_number` (`batch_id`,`option_number`),
  UNIQUE KEY `uq_ho_scope` (`custom_request_id`,`id`),
  KEY `fk_ho_batch_scope` (`custom_request_id`,`batch_id`),
  CONSTRAINT `fk_ho_batch_scope` FOREIGN KEY (`custom_request_id`, `batch_id`) REFERENCES `handmade_ai_batches` (`custom_request_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `handmade_workflow_events` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `custom_request_id` bigint(20) NOT NULL,
  `customer_id` int(11) NOT NULL,
  `revision` bigint(20) NOT NULL CHECK (`revision` > 0),
  `event_type` varchar(40) NOT NULL,
  `actor_kind` varchar(16) NOT NULL CHECK (`actor_kind` in ('customer','admin','system')),
  `actor_user_id` int(11) DEFAULT NULL,
  `actor_user_role` enum('customer','admin') DEFAULT NULL,
  `system_actor_id` varchar(128) DEFAULT NULL,
  `recorded_at` datetime(3) NOT NULL,
  `event_key` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `evidence_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`evidence_json`)),
  `ai_option_id` bigint(20) DEFAULT NULL,
  `selection_event_id` bigint(20) DEFAULT NULL,
  `selection_event_type` varchar(40) DEFAULT NULL CHECK (`selection_event_type` is null or `selection_event_type` = 'SELECT_SAMPLE'),
  CONSTRAINT `ck_p1_human_role` CHECK ((actor_kind='system' AND actor_user_role IS NULL) OR (actor_kind IN ('customer','admin') AND actor_user_role IS NOT NULL AND actor_user_role=actor_kind)),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_he_revision` (`custom_request_id`,`revision`),
  UNIQUE KEY `uq_he_key` (`event_key`),
  UNIQUE KEY `uq_he_scope` (`custom_request_id`,`id`),
  UNIQUE KEY `uq_he_approval` (`custom_request_id`,`id`,`event_type`,`ai_option_id`),
  KEY `fk_he_workflow` (`custom_request_id`,`customer_id`),
  KEY `fk_he_actor_role` (`actor_user_id`,`actor_user_role`),
  KEY `fk_he_option` (`custom_request_id`,`ai_option_id`),
  KEY `fk_he_selection` (`custom_request_id`,`selection_event_id`,`selection_event_type`,`ai_option_id`),
  CONSTRAINT `fk_he_actor_role` FOREIGN KEY (`actor_user_id`, `actor_user_role`) REFERENCES `users` (`id`, `role`),
  CONSTRAINT `fk_he_option` FOREIGN KEY (`custom_request_id`, `ai_option_id`) REFERENCES `handmade_ai_options` (`custom_request_id`, `id`),
  CONSTRAINT `fk_he_selection` FOREIGN KEY (`custom_request_id`, `selection_event_id`, `selection_event_type`, `ai_option_id`) REFERENCES `handmade_workflow_events` (`custom_request_id`, `id`, `event_type`, `ai_option_id`),
  CONSTRAINT `fk_he_workflow` FOREIGN KEY (`custom_request_id`, `customer_id`) REFERENCES `handmade_workflows` (`custom_request_id`, `customer_id`),
  CONSTRAINT `CONSTRAINT_1` CHECK (`event_type` <> 'SELECT_SAMPLE' or `ai_option_id` is not null),
  CONSTRAINT `CONSTRAINT_2` CHECK (`event_type` not in ('SHOP_APPROVE_SAMPLE','SHOP_REJECT_SAMPLE','SHOP_REQUEST_REVISION') or `ai_option_id` is not null and `selection_event_id` is not null and `selection_event_type` = 'SELECT_SAMPLE'),
  CONSTRAINT `CONSTRAINT_3` CHECK (`actor_kind` = 'system' and `actor_user_id` is null and `system_actor_id` is not null or `actor_kind` in ('customer','admin') and `actor_user_id` is not null and `system_actor_id` is null),
  CONSTRAINT `CONSTRAINT_4` CHECK (`actor_kind` <> 'customer' or `actor_user_id` = `customer_id`),
  CONSTRAINT `CONSTRAINT_5` CHECK (json_type(`evidence_json`) = 'OBJECT'),
  CONSTRAINT `ck_shop_offer_actor` CHECK (`event_type` <> 'SHOP_OFFER_SAMPLE' or `actor_kind` = 'admin' and `actor_user_id` is not null and `ai_option_id` is not null and `selection_event_id` is null and `selection_event_type` is null)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `handmade_proposals` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `custom_request_id` bigint(20) NOT NULL,
  `workflow_version` int(11) NOT NULL DEFAULT 2 CHECK (`workflow_version` = 2),
  `quotation_id` bigint(20) NOT NULL,
  `quotation_version` int(11) NOT NULL CHECK (`quotation_version` > 0),
  `design_sample_id` bigint(20) NOT NULL,
  `ai_option_id` bigint(20) NOT NULL,
  `approval_event_id` bigint(20) NOT NULL,
  `approval_event_type` varchar(40) NOT NULL DEFAULT 'SHOP_APPROVE_SAMPLE' CHECK (`approval_event_type` in ('SHOP_APPROVE_SAMPLE','SHOP_OFFER_SAMPLE')),
  `completion_days` int(11) NOT NULL CHECK (`completion_days` between 1 and 365),
  `status` varchar(30) NOT NULL CHECK (`status` in ('sent','revision_requested','superseded','confirmed')),
  `confirmation_token` char(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `order_id` bigint(20) DEFAULT NULL,
  `confirmed_at` datetime(3) DEFAULT NULL,
  `revision_note` text DEFAULT NULL,
  `created_at` datetime(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_hp_version` (`custom_request_id`,`quotation_version`),
  UNIQUE KEY `uq_hp_quote` (`quotation_id`),
  UNIQUE KEY `uq_hp_token` (`confirmation_token`),
  UNIQUE KEY `uq_hp_order` (`order_id`),
  KEY `fk_hp_quote_scope` (`quotation_id`,`custom_request_id`),
  KEY `fk_hp_sample` (`design_sample_id`,`custom_request_id`),
  KEY `fk_hp_option` (`custom_request_id`,`ai_option_id`),
  KEY `fk_hp_approval` (`custom_request_id`,`approval_event_id`,`approval_event_type`,`ai_option_id`),
  KEY `fk_hp_order_scope` (`order_id`,`custom_request_id`),
  CONSTRAINT `fk_hp_approval` FOREIGN KEY (`custom_request_id`, `approval_event_id`, `approval_event_type`, `ai_option_id`) REFERENCES `handmade_workflow_events` (`custom_request_id`, `id`, `event_type`, `ai_option_id`),
  CONSTRAINT `fk_hp_option` FOREIGN KEY (`custom_request_id`, `ai_option_id`) REFERENCES `handmade_ai_options` (`custom_request_id`, `id`),
  CONSTRAINT `fk_hp_order_scope` FOREIGN KEY (`order_id`, `custom_request_id`) REFERENCES `orders` (`id`, `custom_request_id`),
  CONSTRAINT `fk_hp_quote_scope` FOREIGN KEY (`quotation_id`, `custom_request_id`) REFERENCES `quotations` (`id`, `custom_request_id`),
  CONSTRAINT `fk_hp_sample` FOREIGN KEY (`design_sample_id`, `custom_request_id`) REFERENCES `design_samples` (`id`, `custom_request_id`),
  CONSTRAINT `fk_hp_workflow` FOREIGN KEY (`custom_request_id`) REFERENCES `handmade_workflows` (`custom_request_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Idempotency: a migration runner MUST inspect columns/keys/FKs/CHECKs first,
-- skip exact matches, and STOP on partial/different definitions. This raw draft
-- intentionally has no unsafe DROP/recreate fallback and is NOT rerunnable blindly.
-- Rollback before any P1 business write: restore verified isolated rehearsal first.
-- After business writes: disable P1 and preserve audit/payment metadata; no blind
-- removal of new tables/columns or restoration over unrelated later sales.

-- FOLLOW-UP REVIEW 2026-10-30: NOT EXECUTED.
-- BLOCKER: UNIQUE(order_id,payment_stage) permits repeated NULL stages.
-- Consider preserving legacy uniqueness with an additional generated nullable
-- legacy_order_id (order_id only when payment_stage IS NULL) and UNIQUE.
-- This extra protection is a proposal ONLY; check MariaDB version, every writer,
-- COD guard and metadata migration runner before requesting approval.
-- confirmation_key remains nullable + globally UNIQUE + ascii_bin.
-- Preserve scoped FK/CHECK and human actor_user_role ENUM compatibility.
-- See updated PASS_FAIL report for code fixes and remaining rehearsal requirements.
