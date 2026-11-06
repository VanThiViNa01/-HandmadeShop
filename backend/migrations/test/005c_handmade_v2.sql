CREATE TABLE handmade_workflows (
 custom_request_id BIGINT NOT NULL PRIMARY KEY, customer_id INT NOT NULL,
 workflow_version INT NOT NULL CHECK(workflow_version=2), origin VARCHAR(40) NOT NULL CHECK(origin='new_ai_request'),
 phase VARCHAR(40) NOT NULL, revision BIGINT NOT NULL CHECK(revision>=0), initialized_at DATETIME(3) NOT NULL, updated_at DATETIME(3) NOT NULL,
 workflow_json JSON NOT NULL, evidence_json JSON NOT NULL, system_principals_json JSON NOT NULL,
 UNIQUE KEY uq_hw_owner(custom_request_id,customer_id),
 CONSTRAINT fk_hw_owner FOREIGN KEY(custom_request_id,customer_id) REFERENCES custom_requests(id,user_id),
 CONSTRAINT fk_hw_customer FOREIGN KEY(customer_id) REFERENCES users(id),
 CONSTRAINT ck_hw_checkpoint CHECK (
 JSON_TYPE(workflow_json)='OBJECT' AND JSON_TYPE(evidence_json)='OBJECT' AND JSON_TYPE(system_principals_json)='ARRAY'
 AND JSON_CONTAINS_PATH(workflow_json,'all','$.workflow_version','$.origin','$.custom_request_id','$.customer_id','$.phase','$.revision')=1
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.workflow_version'))='2'
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.origin'))=origin
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.custom_request_id'))=CAST(custom_request_id AS CHAR)
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.customer_id'))=CAST(customer_id AS CHAR)
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.phase'))=phase
 AND JSON_UNQUOTE(JSON_EXTRACT(workflow_json,'$.revision'))=CAST(revision AS CHAR))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE handmade_ai_batches (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL, workflow_version INT NOT NULL DEFAULT 2 CHECK(workflow_version=2),
 attempt_no INT NOT NULL CHECK(attempt_no>0), generation_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 prompt TEXT NOT NULL, status VARCHAR(20) NOT NULL CHECK(status IN ('generating','ready','failed')),
 provider VARCHAR(40) NOT NULL, model VARCHAR(80) NOT NULL, provider_request_id VARCHAR(150) NULL, error_code VARCHAR(60) NULL,
 is_demo TINYINT NOT NULL DEFAULT 0 CHECK(is_demo IN (0,1)), created_at DATETIME(3) NOT NULL, started_at DATETIME(3) NOT NULL, finished_at DATETIME(3) NULL,
 UNIQUE KEY uq_hb_attempt(custom_request_id,attempt_no), UNIQUE KEY uq_hb_generation(generation_key), UNIQUE KEY uq_hb_scope(custom_request_id,id),
 CONSTRAINT fk_hb_workflow FOREIGN KEY(custom_request_id) REFERENCES handmade_workflows(custom_request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE handmade_ai_options (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL, batch_id BIGINT NOT NULL,
 option_number INT NOT NULL CHECK(option_number BETWEEN 1 AND 3), image_url VARCHAR(500) NOT NULL, selected_at DATETIME(3) NULL,
 mime_type VARCHAR(60) NOT NULL, is_demo TINYINT NOT NULL DEFAULT 0 CHECK(is_demo IN (0,1)), created_at DATETIME(3) NOT NULL,
 UNIQUE KEY uq_ho_number(batch_id,option_number), UNIQUE KEY uq_ho_scope(custom_request_id,id),
 CONSTRAINT fk_ho_batch_scope FOREIGN KEY(custom_request_id,batch_id) REFERENCES handmade_ai_batches(custom_request_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE handmade_workflow_events (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL, customer_id INT NOT NULL, revision BIGINT NOT NULL CHECK(revision>0),
 event_type VARCHAR(40) NOT NULL, actor_kind VARCHAR(16) NOT NULL CHECK(actor_kind IN ('customer','admin','system')),
 actor_user_id INT NULL, system_actor_id VARCHAR(128) NULL, recorded_at DATETIME(3) NOT NULL,
 event_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL, evidence_json JSON NOT NULL,
 ai_option_id BIGINT NULL, selection_event_id BIGINT NULL, selection_event_type VARCHAR(40) NULL CHECK(selection_event_type IS NULL OR selection_event_type='SELECT_SAMPLE'),
 UNIQUE KEY uq_he_revision(custom_request_id,revision), UNIQUE KEY uq_he_key(event_key),
 UNIQUE KEY uq_he_approval(custom_request_id,id,event_type,ai_option_id), UNIQUE KEY uq_he_scope(custom_request_id,id),
 CONSTRAINT fk_he_workflow FOREIGN KEY(custom_request_id,customer_id) REFERENCES handmade_workflows(custom_request_id,customer_id),
 CONSTRAINT fk_he_actor_role FOREIGN KEY(actor_user_id,actor_kind) REFERENCES users(id,role),
 CONSTRAINT fk_he_option FOREIGN KEY(custom_request_id,ai_option_id) REFERENCES handmade_ai_options(custom_request_id,id),
 CONSTRAINT fk_he_selection FOREIGN KEY(custom_request_id,selection_event_id,selection_event_type,ai_option_id) REFERENCES handmade_workflow_events(custom_request_id,id,event_type,ai_option_id),
 CHECK(event_type<>'SELECT_SAMPLE' OR ai_option_id IS NOT NULL),
 CHECK(event_type NOT IN ('SHOP_APPROVE_SAMPLE','SHOP_REJECT_SAMPLE','SHOP_REQUEST_REVISION') OR (ai_option_id IS NOT NULL AND selection_event_id IS NOT NULL AND selection_event_type='SELECT_SAMPLE')),
 CHECK((actor_kind='system' AND actor_user_id IS NULL AND system_actor_id IS NOT NULL) OR (actor_kind IN ('customer','admin') AND actor_user_id IS NOT NULL AND system_actor_id IS NULL)),
 CHECK(actor_kind<>'customer' OR actor_user_id=customer_id),
 CHECK(JSON_TYPE(evidence_json)='OBJECT')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE handmade_proposals (
 id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY, custom_request_id BIGINT NOT NULL, workflow_version INT NOT NULL DEFAULT 2 CHECK(workflow_version=2),
 quotation_id BIGINT NOT NULL, quotation_version INT NOT NULL CHECK(quotation_version>0), design_sample_id BIGINT NOT NULL,
 ai_option_id BIGINT NOT NULL, approval_event_id BIGINT NOT NULL,
 approval_event_type VARCHAR(40) NOT NULL DEFAULT 'SHOP_APPROVE_SAMPLE' CHECK(approval_event_type='SHOP_APPROVE_SAMPLE'),
 completion_days INT NOT NULL CHECK(completion_days BETWEEN 1 AND 365),
 status VARCHAR(30) NOT NULL CHECK(status IN ('sent','revision_requested','superseded','confirmed')),
 confirmation_token CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 order_id BIGINT NULL, confirmed_at DATETIME(3) NULL, revision_note TEXT NULL, created_at DATETIME(3) NOT NULL,
 UNIQUE KEY uq_hp_version(custom_request_id,quotation_version), UNIQUE KEY uq_hp_quote(quotation_id), UNIQUE KEY uq_hp_order(order_id), UNIQUE KEY uq_hp_token(confirmation_token),
 CONSTRAINT fk_hp_workflow FOREIGN KEY(custom_request_id) REFERENCES handmade_workflows(custom_request_id),
 CONSTRAINT fk_hp_quote_scope FOREIGN KEY(quotation_id,custom_request_id) REFERENCES quotations(id,custom_request_id),
 CONSTRAINT fk_hp_sample FOREIGN KEY(design_sample_id,custom_request_id) REFERENCES design_samples(id,custom_request_id),
 CONSTRAINT fk_hp_option FOREIGN KEY(custom_request_id,ai_option_id) REFERENCES handmade_ai_options(custom_request_id,id),
 CONSTRAINT fk_hp_approval FOREIGN KEY(custom_request_id,approval_event_id,approval_event_type,ai_option_id) REFERENCES handmade_workflow_events(custom_request_id,id,event_type,ai_option_id),
 CONSTRAINT fk_hp_order_scope FOREIGN KEY(order_id,custom_request_id) REFERENCES orders(id,custom_request_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
